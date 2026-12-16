import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { validateGenerated, genRootLayer, buildGeneratedHtml, prepareGenerated, shotHalves, GRADE_FILTER } from '../src/agents/explainer/visuals/generated.js';
import { stillFile, stillPrompt, motionPrompt } from '../src/agents/explainer/genMedia.js';
import { renderMinutes, storyboardMarkdown } from '../src/agents/explainer/session.js';
import { filmPromptRules } from '../src/agents/explainer/film.js';
import '../src/agents/explainer/visuals/index.js';

const LEFT = 'the founder pulled back from the stage door by his team, under flat light';
const RIGHT = 'the founder stepping through the stage door alone, smiling into warm light';
const plan = { cast: { description: 'a man, 30s, glasses', gender: 'male' } };

describe('split-screen generated scenes', () => {
  it('validates the right half and defaults the grades to cold | warm', () => {
    const { spec } = validateGenerated({ shot: LEFT, split: { shot: RIGHT } });
    assert.equal(spec.grade, 'cold');
    assert.deepEqual(spec.split, { shot: RIGHT, cast: true, grade: 'warm' });
    assert.ok(validateGenerated({ shot: LEFT, split: { shot: 'x' } }).error);
    assert.equal(validateGenerated({ shot: LEFT, split: null }).spec.split, undefined);
  });

  it('makes each half its own still, framed for half the frame; a plain shot is unchanged', () => {
    const { spec } = validateGenerated({ shot: LEFT, split: { shot: RIGHT, cast: false } });
    const [l, r] = shotHalves(spec);
    assert.equal(l.shot, LEFT);
    assert.equal(r.shot, RIGHT);
    assert.equal(r.cast, false);
    assert.equal(r.grade, 'warm');
    assert.match(stillPrompt(l, plan), /half of a split screen/);
    assert.match(motionPrompt(r), /half of a split screen/);
    assert.notEqual(stillFile(l, plan, 'p.png', 1), stillFile(r, plan, 'p.png', 1));
    const plain = validateGenerated({ shot: LEFT }).spec;
    assert.deepEqual(shotHalves(plain), [plain]);
    assert.doesNotMatch(stillPrompt(plain, plan), /split screen/);
  });

  it('prepares both halves (stills at storyboard, clips at render)', async () => {
    const { spec } = validateGenerated({ shot: LEFT, split: { shot: RIGHT } });
    const calls = [];
    const deps = {
      portrait: async () => 'assets/portrait-x.png',
      still: async (dir, half) => { calls.push(`still:${half.shot === RIGHT ? 'r' : 'l'}`); return half.shot === RIGHT ? 'assets/gen-bbbbbbbbbbbb-still.png' : 'assets/gen-aaaaaaaaaaaa-still.png'; },
      clip: async (dir, still) => { calls.push('clip'); return { clip: still.replace('-still.png', '.mp4'), clipSeconds: 6.4, voices: false }; },
    };
    const ctx = { dir: '/x', index: 3, spec, plan, duration: 6 };
    const sb = await prepareGenerated({ ...ctx, stage: 'storyboard' }, deps);
    assert.equal(sb.still2, 'assets/gen-bbbbbbbbbbbb-still.png');
    assert.equal(sb.clip, undefined);
    const full = await prepareGenerated({ ...ctx, stage: 'render' }, deps);
    assert.equal(full.clip, 'assets/gen-aaaaaaaaaaaa.mp4');
    assert.equal(full.clip2, 'assets/gen-bbbbbbbbbbbb.mp4');
    assert.deepEqual(calls, ['still:l', 'still:r', 'still:l', 'clip', 'still:r', 'clip']);
  });

  it('lays the halves side by side: left audible and cold, right muted, warm and wiped in', () => {
    const { spec } = validateGenerated({ shot: LEFT, split: { shot: RIGHT } });
    const asset = { clip: 'assets/gen-aaaaaaaaaaaa.mp4', clip2: 'assets/gen-bbbbbbbbbbbb.mp4', clipSeconds: 6.4 };
    const { html, tweens } = genRootLayer(3, spec, asset, { start: 10 }, 6.6, 0.6, 0);
    assert.match(html, /<video id="gen-3" class="clip gen gen-l"[^>]*data-has-audio="true"/);
    assert.match(html, /<video id="gen-3-r" class="clip gen gen-r"[^>]*data-has-audio="false"/);
    assert.ok(html.includes(GRADE_FILTER.cold) && html.includes(GRADE_FILTER.warm));
    assert.ok(tweens.some(t => t.includes('#gen-3-r') && t.includes('clipPath')));
    // Only the left half's still exists yet → a plain layer
    assert.doesNotMatch(genRootLayer(3, spec, { still: 'assets/gen-aaaaaaaaaaaa-still.png' }, { start: 10 }, 6.6).html, /gen-r/);
  });

  it('draws the divider, labels the storyboard row and counts both halves in the estimate', () => {
    const { spec } = validateGenerated({ shot: LEFT, split: { shot: RIGHT } });
    const info = { duration: 6, visualAsset: { still: 'assets/gen-aaaaaaaaaaaa-still.png' } };
    assert.match(buildGeneratedHtml('scene-3', { headline: 'Two futures' }, spec, info), /id="scene-3-div"/);
    assert.doesNotMatch(buildGeneratedHtml('scene-3', { headline: 'x' }, validateGenerated({ shot: LEFT }).spec, info), /-div"/);
    const p = { palette: { accent: '#4cc9f0' }, style: 'midnight', music: { prompt: 'm' }, scenes: [{ type: 'narrated', layout: 'statement', bullets: [], steps: [], speech: 'Two futures.', headline: 'Two futures', visual: { kind: 'generated', spec } }] };
    assert.match(storyboardMarkdown(p, [{ start: 0, duration: 6 }], {}), /split screen/);
    const plain = { ...p.scenes[0], visual: { kind: 'generated', spec: { shot: LEFT } } };
    assert.equal(renderMinutes(p), renderMinutes({ scenes: [plain, plain] })); // a split screen costs two shots
    assert.match(filmPromptRules(), /split-screen scene/);
  });
});
