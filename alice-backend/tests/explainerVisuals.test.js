import { describe, it, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  registerVisual, unregisterVisual, visualKind, visualKinds, availableVisualKinds, normalizeVisual, visualOf,
  isLayoutScene, migratePlan, phaseKinds, buildSceneHtml, runVisualPhase, plannerHints, DEFAULT_VISUAL,
} from '../src/agents/explainer/visuals/index.js';
import { fallbackSceneHtml } from '../src/agents/explainer/timeline.js';
import { normalizePlan, buildPlannerPrompt } from '../src/agents/explainer/planner.js';
import { sceneWriters } from '../src/agents/explainer/effectsReview.js';
import { writeScenes } from '../src/agents/explainer/sceneWriter.js';

const info = { palette: { bg: '#000000', text: '#ffffff', accent: '#ff0066' }, font: 'Inter', duration: 5, words: [] };
const narrated = (over = {}) => ({ type: 'narrated', headline: 'Big idea', bullets: ['Fast setup'], speech: 'Hello there.', ...over });

/** A mock kind; every hook is overridable and records its calls. */
function fakeKind(over = {}) {
  const calls = { validate: [], prepare: [], build: [] };
  const def = {
    id: 'fake', label: 'Fake', phase: 'compose', available: () => true, plannerHint: 'a fake visual for tests',
    validate: (spec, scene) => { calls.validate.push({ spec, scene }); return spec.bad ? { error: 'bad spec' } : { spec: { n: Number(spec.n) || 1 } }; },
    build: (compId, scene, spec, inf) => { calls.build.push({ compId, spec, inf }); return `<fake id="${compId}" n="${spec.n}"></fake>`; },
    ...over,
  };
  return { def, calls };
}

// These tests exercise the registry itself, so start from layout alone
// (built-in kinds such as diagram are tested in their own files).
for (const id of visualKinds()) unregisterVisual(id);
afterEach(() => { for (const id of visualKinds()) unregisterVisual(id); });

describe('visual kind registry', () => {
  it('always has the built-in layout kind, which cannot be removed', () => {
    assert.ok(visualKind(DEFAULT_VISUAL));
    unregisterVisual(DEFAULT_VISUAL);
    assert.deepEqual(availableVisualKinds(), [DEFAULT_VISUAL]);
  });

  it('enforces the kind contract', () => {
    const { def } = fakeKind();
    assert.throws(() => registerVisual({ ...def, id: 'Bad Id' }), /id must match/);
    assert.throws(() => registerVisual({ ...def, phase: 'later' }), /phase must be/);
    assert.throws(() => registerVisual({ ...def, build: undefined }), /build\(\) is required/);
    assert.throws(() => registerVisual({ ...def, phase: 'gpu' }), /needs prepare\(\)/);
    registerVisual(def);
    assert.throws(() => registerVisual(def), /already registered/);
  });

  it('only lists kinds whose runtime probe passes (a throwing probe = unavailable)', () => {
    registerVisual(fakeKind({ id: 'yes' }).def);
    registerVisual(fakeKind({ id: 'no', available: () => false }).def);
    registerVisual(fakeKind({ id: 'boom', available: () => { throw new Error('probe'); } }).def);
    assert.deepEqual(availableVisualKinds(), [DEFAULT_VISUAL, 'yes']);
  });
});

describe('normalizeVisual', () => {
  it('defaults to layout', () => {
    assert.deepEqual(normalizeVisual(undefined, narrated()), { kind: DEFAULT_VISUAL, spec: {} });
    assert.deepEqual(normalizeVisual({ kind: 'layout', spec: { x: 1 } }, narrated()), { kind: DEFAULT_VISUAL, spec: {} });
  });
  it('rejects unknown and unavailable kinds, saying why', () => {
    assert.match(normalizeVisual({ kind: 'hologram' }, narrated()).rejected, /unknown visual kind/);
    registerVisual(fakeKind().def);
    const v = normalizeVisual({ kind: 'fake', spec: {} }, narrated(), { available: [DEFAULT_VISUAL] });
    assert.equal(v.kind, DEFAULT_VISUAL);
    assert.match(v.rejected, /not available/);
  });
  it("keeps a valid spec as cleaned by the kind's validate()", () => {
    const { def, calls } = fakeKind();
    registerVisual(def);
    assert.deepEqual(normalizeVisual({ kind: 'fake', spec: { n: '3', junk: true } }, narrated()), { kind: 'fake', spec: { n: 3 } });
    assert.equal(calls.validate.length, 1);
    assert.deepEqual(normalizeVisual('fake', narrated()), { kind: 'fake', spec: { n: 1 } }); // bare kind string
  });
  it('falls back to layout when validate() errors or throws', () => {
    registerVisual(fakeKind().def);
    assert.match(normalizeVisual({ kind: 'fake', spec: { bad: 1 } }, narrated()).rejected, /fake: bad spec/);
    unregisterVisual('fake');
    registerVisual(fakeKind({ validate: () => { throw new Error('kaboom'); } }).def);
    assert.match(normalizeVisual({ kind: 'fake' }, narrated()).rejected, /kaboom/);
  });
});

describe('plan migration', () => {
  it('gives every scene of an old plan an explicit layout visual, idempotently', () => {
    const plan = { scenes: [narrated(), { type: 'title' }, narrated({ visual: { kind: 'fake', spec: { n: 2 } } })] };
    migratePlan(plan);
    assert.deepEqual(plan.scenes.map(s => s.visual.kind), ['layout', 'layout', 'fake']);
    assert.deepEqual(migratePlan(structuredClone(plan)), plan);
  });
  it('renders scenes whose kind is no longer installed as layout', () => {
    const scene = narrated({ visual: { kind: 'uninstalled', spec: {} } });
    assert.equal(visualOf(scene).kind, DEFAULT_VISUAL);
    assert.ok(isLayoutScene(scene));
  });
});

describe('buildSceneHtml', () => {
  it('layout scenes are byte-identical to the layout library output', () => {
    assert.equal(buildSceneHtml('scene-1', narrated(), info), fallbackSceneHtml('scene-1', narrated(), info));
  });
  it('dispatches to the scene kind with its spec and the shared info', () => {
    const { def, calls } = fakeKind();
    registerVisual(def);
    const html = buildSceneHtml('scene-2', narrated({ visual: { kind: 'fake', spec: { n: 4 } } }), { ...info, visualAsset: { file: 'assets/x.webm' } });
    assert.equal(html, '<fake id="scene-2" n="4"></fake>');
    assert.equal(calls.build[0].inf.visualAsset.file, 'assets/x.webm');
  });
  it('falls back to the layout (with a warning) when a kind throws', () => {
    registerVisual(fakeKind({ build: () => { throw new Error('no GL'); } }).def);
    const warnings = [];
    const html = buildSceneHtml('scene-3', narrated({ visual: { kind: 'fake', spec: {} } }), info, { onWarning: w => warnings.push(w) });
    assert.equal(html, fallbackSceneHtml('scene-3', narrated(), info));
    assert.match(warnings[0], /scene-3: fake visual failed \(no GL\)/);
  });
});

describe('runVisualPhase', () => {
  const plan = () => ({ scenes: [narrated(), narrated({ visual: { kind: 'gpuk', spec: { n: 1 } } }), narrated({ visual: { kind: 'cpuk', spec: { n: 2 } } })] });

  it('prepares only the scenes whose kind is in that phase, storing the result as assets[i].visual', async () => {
    const seen = [];
    registerVisual(fakeKind({ id: 'gpuk', phase: 'gpu', prepare: async ({ index, spec }) => { seen.push(['gpu', index, spec.n]); return { file: `assets/v${index}.webm` }; } }).def);
    registerVisual(fakeKind({ id: 'cpuk', phase: 'cpu', prepare: async ({ index }) => { seen.push(['cpu', index]); } }).def);
    const p = plan();
    const assets = [{}, {}, {}];
    assert.deepEqual(phaseKinds(p, 'gpu'), ['gpuk']);
    assert.deepEqual(await runVisualPhase('gpu', '/tmp/x', p, assets), []);
    assert.deepEqual(seen, [['gpu', 1, 1]]);
    assert.deepEqual(assets[1].visual, { file: 'assets/v1.webm' });
    assert.equal(assets[2].visual, undefined);
  });

  it('demotes a scene whose prepare() fails to layout and reports it', async () => {
    registerVisual(fakeKind({ id: 'gpuk', phase: 'gpu', prepare: async () => { throw new Error('blender exited 1'); } }).def);
    registerVisual(fakeKind({ id: 'cpuk', phase: 'cpu', prepare: async () => {} }).def);
    const p = plan();
    const warnings = await runVisualPhase('gpu', '/tmp/x', p, [{}, { visual: { stale: true } }, {}]);
    assert.match(warnings[0], /scene 2: Fake failed \(blender exited 1\)/);
    assert.equal(p.scenes[1].visual.kind, DEFAULT_VISUAL);
    assert.match(p.scenes[1].visual.rejected, /gpuk failed/);
  });
});

describe('planner integration', () => {
  const opts = { presenter: false, maxPresenterScenes: 0 };
  const raw = (visual) => ({ title: 'T', scenes: [
    { type: 'title', headline: 'T', visual },
    { type: 'narrated', speech: 'One thing.', headline: 'A', visual },
    { type: 'outro', headline: 'Go', bullets: ['Try it'], visual },
  ] });

  it('plans without a visual field get layout everywhere', () => {
    const p = normalizePlan(raw(undefined), opts);
    assert.ok(p.scenes.every(s => s.visual.kind === DEFAULT_VISUAL));
  });
  it('keeps an available kind on middle scenes but never on title/outro bookends', () => {
    registerVisual(fakeKind().def);
    const p = normalizePlan(raw({ kind: 'fake', spec: { n: 5 } }), opts);
    assert.deepEqual(p.scenes.map(s => s.visual.kind), ['layout', 'fake', 'layout']);
    assert.deepEqual(p.scenes[1].visual.spec, { n: 5 });
  });
  it('drops a kind that is not available to this planner call', () => {
    registerVisual(fakeKind().def);
    const p = normalizePlan(raw({ kind: 'fake' }), { ...opts, visualKinds: [DEFAULT_VISUAL] });
    assert.equal(p.scenes[1].visual.kind, DEFAULT_VISUAL);
  });
  it('only advertises the visual field when a non-layout kind is available', () => {
    const base = { brief: 'b', format: 'explainer', presenter: false, maxPresenterScenes: 0, targetSeconds: 30 };
    const plain = buildPlannerPrompt({ ...base })[0].content;
    assert.doesNotMatch(plain, /"visual"/);
    assert.equal(plannerHints(), '');
    registerVisual(fakeKind().def);
    const rich = buildPlannerPrompt({ ...base })[0].content;
    assert.match(rich, /"visual": \{ "kind": \["layout" \| "fake"\]/);
    assert.match(rich, /- "fake": a fake visual for tests/);
  });
});

describe('creative mode leaves non-layout visuals alone', () => {
  let dir;
  before(() => { dir = mkdtempSync(join(tmpdir(), 'visuals-')); mkdirSync(join(dir, 'compositions')); });
  after(() => rmSync(dir, { recursive: true, force: true }));

  it('sceneWriters marks them as template', () => {
    registerVisual(fakeKind().def);
    const plan = { scenes: [narrated(), narrated({ visual: { kind: 'fake', spec: { n: 1 } } })] };
    assert.deepEqual(sceneWriters(plan, true), ['custom', 'template']);
  });

  it('writeScenes never sends them to the LLM and writes the kind HTML', async () => {
    registerVisual(fakeKind().def);
    const plan = { palette: info.palette, font: 'Inter', scenes: [narrated({ visual: { kind: 'fake', spec: { n: 7 } } })] };
    let asked = 0;
    const res = await writeScenes(dir, plan, [{ duration: 4 }], {
      llm: { endpoint: 'e', model: 'm' }, slots: [{ start: 0, duration: 4 }],
      check: async () => ({ ok: true, findings: [] }), completeFn: async () => { asked++; return ''; },
    });
    assert.equal(asked, 0);
    assert.equal(res[0].source, 'fallback');
    assert.equal(readFileSync(join(dir, 'compositions', 'scene-0.html'), 'utf8'), '<fake id="scene-0" n="7"></fake>');
  });
});
