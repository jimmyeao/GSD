import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { sampleTimes, normalizeCritique, critiquePrompt, critiqueVideo, critiqueActions, critiqueMarkdown, critiqueMode, parseConfirmed } from '../src/agents/explainer/critique.js';
import { critiqueCreativeScenes } from '../src/agents/explainer/pipeline.js';

const vision = { endpoint: 'http://vision.test', model: 'alice-vision' };
const plan = {
  palette: { bg: '#0b1020', text: '#f5f7ff', accent: '#4f8cff' },
  scenes: [
    { type: 'title', headline: 'Hello', bullets: [] },
    { type: 'narrated', headline: 'How it *works*', bullets: ['Fast setup'] },
    { type: 'narrated', headline: 'Flow', bullets: [], visual: { kind: 'diagram', spec: { layout: 'flow', nodes: [{ id: 'a', label: 'Ingest' }, { id: 'b', label: 'Report' }], edges: [] } } },
  ],
};
const slots = [{ start: 0, duration: 4 }, { start: 4, duration: 6 }, { start: 10, duration: 5 }];
/**
 * fetch mock: critique replies per scene index (parsed from the prompt);
 * verification questions get `confirm`. Records calls.
 */
function visionFetch(replies, calls = [], confirm = '{"confirmed": true}') {
  const reply = (r) => ({ ok: true, json: async () => ({ choices: [{ message: { content: r } }] }) });
  return async (url, init) => {
    const body = JSON.parse(init.body);
    const text = body.messages[0].content[0].text;
    if (text.startsWith('Look very carefully')) { calls.push({ verify: /claimed: "([^"]+)"/.exec(text)[1] }); return reply(confirm); }
    const scene = Number(/scene (\d+)/.exec(text)[1]) - 1;
    calls.push({ url, scene, images: body.messages[0].content.length - 1 });
    const r = replies[scene] ?? '{"issues": []}';
    if (r instanceof Error) throw r;
    return reply(r);
  };
}

let dir;
before(() => { dir = mkdtempSync(join(tmpdir(), 'critique-')); mkdirSync(join(dir, 'compositions')); });
after(() => rmSync(dir, { recursive: true, force: true }));
/** extract mock: writes tiny placeholder "frames" and records the times asked for. */
const fakeExtract = (log = []) => async (_video, times, outDir, prefix) => {
  log.push({ prefix, times });
  return times.map((_, k) => { const f = join(outDir, `${prefix}-${k}.jpg`); writeFileSync(f, 'jpg'); return f; });
};

describe('critique response normaliser', () => {
  it('reads fenced JSON, a bare array, and synonyms; drops unknown checks; dedupes and caps', () => {
    assert.deepEqual(normalizeCritique('```json\n{"issues":[{"check":"clipped","severity":"fix","detail":"Headline cut off at the right edge"}]}\n```'),
      [{ check: 'clipped', severity: 'fix', detail: 'Headline cut off at the right edge' }]);
    assert.deepEqual(normalizeCritique('[{"problem":"Text cut off at an edge","severity":"fix"}]').map(i => i.check), ['clipped']);
    const many = JSON.stringify({ issues: ['overlap', 'overlap', 'contrast', 'empty', 'crowded', 'offbrand', 'sparkles'].map(check => ({ check, severity: 'loud' })) });
    const out = normalizeCritique(many);
    assert.deepEqual(out.map(i => i.check), ['overlap', 'contrast', 'empty', 'crowded']);
    assert.ok(out.every(i => i.severity === 'note'));
  });
  it('strips markup from model text before it reaches chat markdown', () => {
    const [i] = normalizeCritique(JSON.stringify({ issues: [{ check: 'clipped', detail: 'Headline <img src=x onerror=alert(1)> cut [click](javascript:alert(1)) `x` **bold**' }] }));
    assert.doesNotMatch(i.detail, /[<>()[\]`*]/);
    assert.match(i.detail, /^Headline cut click javascript:alert 1 x bold$/);
  });
  it('garbage is no findings, not an error', () => {
    for (const r of ['', 'Looks great!', '{"issues": "none"}', null, '{broken']) assert.deepEqual(normalizeCritique(r), []);
  });
  it('tells the model what text to expect, including diagram labels and the presenter panel', () => {
    assert.match(critiquePrompt(plan.scenes[1], 1), /"How it works", "Fast setup"/);
    assert.match(critiquePrompt(plan.scenes[2], 2), /"Ingest", "Report"/);
    assert.match(critiquePrompt({ type: 'presenter', headline: 'H' }, 0), /presenter \(or a grey placeholder/);
  });
});

describe('critiqueVideo', () => {
  it('samples each scene after its entrances and collects findings per scene', async () => {
    assert.deepEqual(sampleTimes({ start: 4, duration: 6 }), [7.3, 9.4]);
    const calls = [], log = [];
    const res = await critiqueVideo('v.mp4', plan, slots, { dir, vision, extract: fakeExtract(log),
      fetchFn: visionFetch({ 1: '{"issues":[{"check":"overlap","severity":"fix","detail":"bullet covers headline"}]}' }, calls) });
    assert.deepEqual(log.map(l => l.prefix), ['scene-0', 'scene-1', 'scene-2']);
    assert.deepEqual(calls.map(c => c.images ?? 'verify'), [2, 2, 'verify', 2]);
    assert.deepEqual(res.findings, [{ scene: 1, issues: [{ check: 'overlap', severity: 'fix', detail: 'bullet covers headline', confirmed: true }] }]);
    assert.deepEqual(res.warnings, []);
  });
  it('stops at the first transport error with one warning (no N timeouts)', async () => {
    const calls = [];
    const res = await critiqueVideo('v.mp4', plan, slots, { dir, vision, extract: fakeExtract(), fetchFn: visionFetch({ 0: new Error('ECONNREFUSED') }, calls) });
    assert.equal(calls.length, 1);
    assert.equal(res.skipped, 3);
    assert.match(res.warnings[0], /frame check stopped: ECONNREFUSED/);
  });
  it('only checks the requested scenes, and is a no-op without a vision model', async () => {
    const log = [];
    await critiqueVideo('v.mp4', plan, slots, { dir, vision, only: [2], extract: fakeExtract(log), fetchFn: visionFetch({}) });
    assert.deepEqual(log.map(l => l.prefix), ['scene-2']);
    const none = await critiqueVideo('v.mp4', plan, slots, { dir, vision: null });
    assert.match(none.warnings[0], /no vision model/);
  });
});

describe('confirming objective claims', () => {
  it('only an explicit yes confirms', () => {
    assert.equal(parseConfirmed('{"confirmed": true}'), true);
    assert.equal(parseConfirmed('```json\n{"confirmed":false}\n```'), false);
    assert.equal(parseConfirmed('Yes, the headline is cut off.'), true);
    for (const r of ['', 'maybe', null, '{"confirmed": "yes"}']) assert.equal(parseConfirmed(r), false);
  });
  it('re-asks clipped/overlap claims only, keeping the answer', async () => {
    const calls = [];
    const res = await critiqueVideo('v.mp4', plan, slots, { dir, vision, only: [1], extract: fakeExtract(), fetchFn: visionFetch({
      1: '{"issues":[{"check":"clipped","severity":"fix","detail":"headline cut off"},{"check":"crowded","severity":"note","detail":"busy"}]}',
    }, calls, '{"confirmed": false}') });
    assert.deepEqual(calls.filter(c => c.verify).map(c => c.verify), ['headline cut off']);
    assert.deepEqual(res.findings[0].issues.map(i => [i.check, i.confirmed]), [['clipped', false], ['crowded', undefined]]);
  });
});

describe('acting on findings', () => {
  const findings = [
    { scene: 1, issues: [{ check: 'overlap', severity: 'fix', detail: 'covered', confirmed: true }] },
    { scene: 2, issues: [{ check: 'crowded', severity: 'note', detail: 'busy' }, { check: 'clipped', severity: 'fix', detail: 'not really', confirmed: false }] },
    { scene: 0, issues: [{ check: 'clipped', severity: 'fix', detail: 'cut', confirmed: true }] },
  ];
  it('reverts only LLM-written scenes with a confirmed fix; everything else is a note', () => {
    const sources = [{ index: 0, source: 'layout' }, { index: 1, source: 'llm' }, { index: 2, source: 'llm' }];
    const { revert, notes } = critiqueActions(findings, sources);
    assert.deepEqual(revert, [1]);
    assert.equal(notes.length, 4);
  });
  it('posts only confirmed objective issues (and nothing when clean)', () => {
    const md = critiqueMarkdown(findings);
    assert.match(md, /- Scene 2: covered \*\*\(fix\)\*\*/);
    assert.match(md, /- Scene 1: cut/);
    assert.doesNotMatch(md, /busy|not really/);
    assert.match(md, /can be wrong/);
    assert.equal(critiqueMarkdown([]), '');
    assert.equal(critiqueMarkdown([findings[1]]), '');
  });
  it('mode comes from EXPLAINER_CRITIQUE, defaulting to on', () => {
    const old = process.env.EXPLAINER_CRITIQUE;
    delete process.env.EXPLAINER_CRITIQUE; assert.equal(critiqueMode(), 'on');
    process.env.EXPLAINER_CRITIQUE = 'NOTES'; assert.equal(critiqueMode(), 'notes');
    process.env.EXPLAINER_CRITIQUE = 'bogus'; assert.equal(critiqueMode(), 'on');
    if (old === undefined) delete process.env.EXPLAINER_CRITIQUE; else process.env.EXPLAINER_CRITIQUE = old;
  });
});

describe('creative scenes: check, then fall back to the layout', () => {
  const assets = plan.scenes.map(() => ({ words: [] }));
  const llmHtml = '<template>LLM version</template>';
  const run = async (critique, sources) => {
    plan.scenes.forEach((_, i) => writeFileSync(join(dir, 'compositions', `scene-${i}.html`), llmHtml));
    const scenes = sources.map((source, index) => ({ index, source, rounds: 1 }));
    const warnings = [];
    const rendered = [];
    const findings = await critiqueCreativeScenes(dir, plan, assets, slots, scenes, {
      warnings, render: async (d, out, o) => { rendered.push(o); return out; }, critique,
    });
    return { scenes, warnings, findings, rendered };
  };

  it('a fix on an LLM scene rewrites that scene from the layout library', async () => {
    const asked = [];
    const { scenes, warnings, rendered } = await run(async (_v, _p, _s, o) => { asked.push(o.only); return { findings: [{ scene: 1, issues: [{ check: 'clipped', severity: 'fix', detail: 'headline cut off', confirmed: true }] }, { scene: 2, issues: [{ check: 'overlap', severity: 'fix', detail: 'unconfirmed', confirmed: false }] }], warnings: [] }; }, ['layout', 'llm', 'llm']);
    assert.deepEqual(asked, [[1, 2]]);
    assert.deepEqual(rendered, [{ quality: 'draft', fps: 12 }]);
    assert.equal(scenes[1].source, 'layout');
    assert.equal(scenes[2].source, 'llm');
    assert.match(readFileSync(join(dir, 'compositions', 'scene-1.html'), 'utf8'), /data-composition-id="scene-1"/);
    assert.equal(readFileSync(join(dir, 'compositions', 'scene-2.html'), 'utf8'), llmHtml);
    assert.match(warnings[0], /scene 2: frame check — headline cut off; standard layout used/);
  });

  it('skips the draft render when no scene was written by the LLM, and never throws', async () => {
    const none = await run(async () => { throw new Error('should not run'); }, ['layout', 'layout', 'layout']);
    assert.deepEqual(none.rendered, []);
    const broken = await run(async () => { throw new Error('vision down'); }, ['layout', 'llm', 'layout']);
    assert.match(broken.warnings[0], /frame check skipped: vision down/);
    assert.equal(broken.scenes[1].source, 'llm');
  });
});
