import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { normalizePlan, applyPresenterMode } from '../src/agents/explainer/planner.js';
import { applyPlanEdit } from '../src/agents/explainer/planEdit.js';
import { PRESENTER_ALL } from '../src/agents/explainer/session.js';
import { shortlist, applyDirection, adaptsCatalog, cleanImagePrompt, directPlan, FAMILIES } from '../src/agents/explainer/director.js';
import { buildIndexHtml, safeArea, SAFE_AREAS } from '../src/agents/explainer/timeline.js';
import { hostRuns, HOST_AREA } from '../src/agents/explainer/continuity.js';
import { opaqueBackdrop } from '../src/agents/explainer/sceneWriter.js';
import { targetFromBrief, estimateSeconds, offTarget, pacePlan } from '../src/agents/explainer/pacing.js';

const scene = (type, speech, extra = {}) => ({
  type, layout: type === 'title' ? 'title' : type === 'outro' ? 'cta' : 'bullets', speech, headline: `H ${speech.slice(0, 8)}`, bullets: [], steps: [], stat: null, compare: null,
  media: '', image_prompt: '', visual_idea: '', sfx: '', visual: { kind: 'layout', spec: {} }, ...extra,
});
const basePlan = () => ({
  title: 'TheiaCast Launch', style: 'midnight', palette: { bg: '#020617', text: '#f5f7ff', accent: '#ff6a00' }, font: 'Inter', music: { prompt: 'm' },
  presenter: { description: 'a man in a dark suit', gender: 'male', frame: 'circle' },
  scenes: [scene('title', ''), scene('presenter', 'Forty screens, twelve locations.'), scene('narrated', 'Design it, schedule it, push it.'), scene('narrated', 'See what is playing live on every screen.'), scene('outro', '')],
});

describe('presenter on every scene (in code, not the LLM)', () => {
  it('recognises the request in its usual phrasings', () => {
    for (const m of ['use the presenter in every scene', 'make sure every scene has a presenter', 'put the host on all scenes', 'keep the presenter throughout']) assert.ok(PRESENTER_ALL.test(m), m);
    assert.ok(!PRESENTER_ALL.test('make scene 3 shorter'));
  });
  it('mode "always" turns every speaking scene into a presenter scene, past the scene budget', () => {
    const raw = { ...basePlan(), presenter: { description: 'a man', gender: 'male', mode: 'always' } };
    const p = normalizePlan(raw, { presenter: true, maxPresenterScenes: 1 });
    assert.deepEqual(p.scenes.map(s => s.type), ['title', 'presenter', 'presenter', 'presenter', 'outro']);
    assert.equal(p.presenter.mode, 'always');
  });
  it('is a plan edit, and ticking one scene off ends "every scene"', () => {
    const all = applyPlanEdit(basePlan(), { presenterMode: 'always' });
    assert.deepEqual(all.scenes.map(s => s.type), ['title', 'presenter', 'presenter', 'presenter', 'outro']);
    const one = applyPlanEdit(all, { scenes: { 2: { type: 'narrated' } } });
    assert.equal(one.scenes[2].type, 'narrated');
    assert.equal(one.presenter.mode, 'scenes');
    assert.throws(() => applyPlanEdit(basePlan(), { scenes: { 0: { type: 'presenter' } } }), /narrated" and "presenter/);
    assert.throws(() => applyPlanEdit({ ...basePlan(), presenter: null }, { scenes: { 2: { type: 'presenter' } } }), /no presenter/);
  });
  it('applyPresenterMode is idempotent and leaves "scenes" mode alone', () => {
    const p = basePlan();
    assert.deepEqual(applyPresenterMode(p).scenes.map(s => s.type), basePlan().scenes.map(s => s.type));
    p.presenter.mode = 'always';
    const once = applyPresenterMode(p).scenes.map(s => s.type);
    assert.deepEqual(applyPresenterMode(p).scenes.map(s => s.type), once);
  });
});

describe('director', () => {
  const menu = [
    { name: 'fade-through', role: 'transition', native: 'crossfade', description: 'fade' },
    { name: 'whip-pan-cut', role: 'transition', native: 'whip', description: 'whip' },
    { name: 'iris-reveal', role: 'transition', native: 'iris', description: 'iris' },
    { name: 'light-leak', role: 'transition', native: 'leak', description: 'leak' },
    { name: 'per-word-rise', role: 'text', native: 'word-rise', description: 'words rise' },
    { name: 'count-up', role: 'data', description: 'a number counts up to its value', tags: ['data'] },
    { name: 'agent-cursor', role: 'demo', description: 'a cursor clicks through screens', tags: ['cursor'] },
    { name: 'logo-sting', role: 'logo', native: 'logo-sting', description: 'logo slams in' },
    { name: 'cta-lockup', role: 'cta', native: 'cta-lockup', description: 'cta' },
  ];
  it('shortlists catalogue items by role and by words shared with the scene', () => {
    const names = shortlist(scene('narrated', 'push it to every screen'), 2, 4, menu).map(m => m.name);
    assert.ok(names.includes('per-word-rise'));
    assert.ok(!names.includes('fade-through')); // transitions are listed separately
    assert.deepEqual(shortlist(scene('outro', ''), 4, 4, menu).map(m => m.name).slice(0, 1), ['cta-lockup']);
  });
  it('cleans the world prompt of text, brand names and people', () => {
    assert.equal(cleanImagePrompt('dark glass, "TheiaCast" logo text, a woman smiling, soft teal light', { title: 'TheiaCast Launch' }), 'dark glass, a smiling, soft teal light');
  });
  it('validates and enforces the direction', () => {
    const plan = basePlan();
    const blender = (t) => ({ kind: 'blender', spec: { template: 'text-3d', text: t, hdri: 'night' } });
    applyDirection({
      world: { prompt: 'brushed steel and dark glass, "TheiaCast" sign', ambient: 'aurora' }, motif: 'one screen that multiplies',
      scenes: [
        { transition: 'whip-pan-cut', items: ['logo-sting'] },
        { transition: 'whip-pan-cut', items: ['count-up', 'agent-cursor', 'per-word-rise'] },
        { transition: 'whip-pan-cut', visual: blender('One *dashboard*') },
        { transition: 'iris-reveal', visual: { kind: 'blender', spec: { template: 'text-3d', text: 'x', hdri: 'city' } } },
        { transition: 'nope', visual: blender('outro') },
      ],
    }, plan, menu, { available: ['layout', 'blender'] });
    assert.equal(plan.world.prompt, 'brushed steel and dark glass');
    assert.equal(plan.world.ambient, 'aurora');
    assert.equal(plan.direction.motif, 'one screen that multiplies');
    assert.equal(plan.scenes[0].effects.transition, ''); // never into the first scene
    assert.deepEqual(plan.scenes[1].effects.items, ['count-up', 'agent-cursor']); // max 2, adapted allowed on a plain middle scene
    assert.ok(FAMILIES.calm.includes(plan.scenes[2].effects.transition)); // midnight is calm: whip replaced
    assert.equal(plan.scenes[2].visual.kind, 'blender');
    assert.equal(plan.scenes[3].visual.spec.hdri, 'night'); // one lighting mood
    assert.equal(plan.scenes[4].visual.kind, 'layout'); // never on the outro
    assert.ok(adaptsCatalog(plan.scenes[1]));
    assert.ok(!adaptsCatalog(plan.scenes[2]));
  });
  it('directPlan never throws and keeps the plan on a bad reply', async () => {
    const plan = basePlan();
    const out = await directPlan({}, plan, { catalog: [], completeFn: async () => 'no json here' });
    assert.equal(out, plan);
    assert.equal(plan.world, undefined);
  });
});

describe('continuity in the composition', () => {
  const assets = [{}, { clipFile: 'assets/p1.mp4', clipDur: 4 }, { clipFile: 'assets/p2.mp4', clipDur: 4 }, { voiceFile: 'v.wav', voiceDur: 3 }, {}];
  const plan = () => {
    const p = basePlan();
    p.scenes[2].type = 'presenter';
    return p;
  };
  it('one world backdrop on its own track, no per-scene images', () => {
    const html = buildIndexHtml({ ...plan(), world: { prompt: 'x', ambient: 'aurora' } }, assets, { worldFile: 'assets/world-abc.png' });
    assert.match(html, /id="world" class="clip world" data-start="0" data-duration="[\d.]+" data-track-index="8"/);
    assert.match(html, /src="assets\/world-abc.png"/);
    assert.doesNotMatch(html, /id="kb-/);
    assert.match(html, /tl\.fromTo\("#world-cam"/);
  });
  it('the host circle: a ring per run, a cut (no fade) between presenter clips, a wider graphics area', () => {
    const html = buildIndexHtml(plan(), assets, {});
    assert.deepEqual(hostRuns(plan().scenes), [[1, 2]]);
    assert.match(html, /id="host-ring-0" class="clip host-ring"/);
    assert.match(html, /tl\.fromTo\("#presenter-1", \{ opacity: 0 \}/);
    assert.doesNotMatch(html, /tl\.fromTo\("#presenter-2", \{ opacity: 0 \}/);
    assert.equal(safeArea(plan().scenes[1], plan()), HOST_AREA);
    assert.ok(HOST_AREA.width > SAFE_AREAS.presenter.width + 400);
    assert.equal(safeArea(plan().scenes[1], { presenter: { frame: 'box' } }), SAFE_AREAS.presenter);
  });
  it('the logo stays in the corner between the title card and the outro', () => {
    const html = buildIndexHtml(plan(), assets, { logoFile: 'assets/logo.png' });
    const m = html.match(/id="logo-bug" class="clip logo-bug" data-start="([\d.]+)" data-duration="([\d.]+)"/);
    assert.ok(m);
    assert.equal(Number(m[1]), 3.5); // after the 3.5s title card
  });
  it('rejects an LLM scene that paints an opaque full-size background', () => {
    assert.ok(opaqueBackdrop('<style>#root{position:absolute;inset:0;background:#0b1020}</style>'));
    assert.ok(opaqueBackdrop('<style>.wrap{width:100%;height:100%;background:linear-gradient(#000,#111)}</style>'));
    assert.ok(!opaqueBackdrop('<style>#root{position:absolute;inset:0}.card{background:#222;width:400px}</style>'));
  });
});

describe('pacing', () => {
  it('reads the length from the brief', () => {
    assert.equal(targetFromBrief('Make a 60–75 second launch promo'), 68);
    assert.equal(targetFromBrief('about 90s please'), 90);
    assert.equal(targetFromBrief('a 2 minute explainer'), 120);
    assert.equal(targetFromBrief('a short video'), null);
  });
  it('estimates the length and rewrites the lines when it is far off', async () => {
    const plan = basePlan();
    assert.ok(estimateSeconds(plan) < 20);
    assert.ok(offTarget(plan, 60));
    const long = 'Every screen in every store now updates the moment you publish, so the menu, the offer and the message are always right';
    let asked;
    await pacePlan({}, plan, { target: 38, brief: 'screens stores updates menu offer message publish', completeFn: async (ep, m, msgs) => { asked = msgs[1].content; return JSON.stringify({ speech: [long, long, long] }); } });
    assert.match(asked, /need about \d+ words \(38 seconds\)/);
    assert.equal(plan.scenes[1].speech, long);
    assert.ok(!offTarget(plan, 38));
    // Within tolerance: no call at all.
    await pacePlan({}, plan, { target: estimateSeconds(plan), completeFn: () => assert.fail('called') });
  });
  it('keeps a line when the rewrite invents a number', async () => {
    const plan = basePlan();
    const before = plan.scenes[2].speech;
    await pacePlan({}, plan, { target: 60, brief: 'forty screens twelve locations', completeFn: async () => JSON.stringify({ speech: ['Forty screens, twelve locations.', 'Cut costs by 73% with 500 stores.', 'See it all.'] }) });
    assert.equal(plan.scenes[2].speech, before);
  });
});
