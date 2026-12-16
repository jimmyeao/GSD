import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { validateGenerated, cleanShot, genRootLayer, buildGeneratedHtml, prepareGenerated, GRADE_FILTER } from '../src/agents/explainer/visuals/generated.js';
import { stillFile, clipFile, clipSeconds, stillPrompt, motionPrompt, makeStill, makeClip, ensurePortrait, clipVoices } from '../src/agents/explainer/genMedia.js';
import { applyFilmFormat, filmFields, MAX_INSERTS, castOf } from '../src/agents/explainer/film.js';
import { normalizePlan, buildPlannerPrompt } from '../src/agents/explainer/planner.js';
import { buildIndexHtml, safeArea } from '../src/agents/explainer/timeline.js';
import { buildFlux2EditWorkflow } from '../src/agents/comfyClient.js';
import { validateExplainerOptions, EXPLAINERS_DIR } from '../src/agents/explainer/pipeline.js';
import { renderMinutes, storyboardMarkdown } from '../src/agents/explainer/session.js';
import '../src/agents/explainer/visuals/index.js';

const SHOT = 'the founder alone at a cluttered desk at 2am, lit by his laptop';

describe('generated shot spec', () => {
  it('cleans and defaults an untrusted spec', () => {
    const { spec } = validateGenerated({ shot: `**${SHOT}** with the text "BUY NOW" on a sign`, camera: 'zoom', grade: 'cold', ambience: 3, take: 42 });
    assert.equal(spec.shot, `${SHOT} with the on a sign`);
    assert.equal(spec.camera, 'push-in');
    assert.equal(spec.grade, 'cold');
    assert.equal(spec.ambience, 1);
    assert.equal(spec.take, 9);
    assert.equal(spec.cast, true);
  });

  it('falls back to the scene idea, and rejects a shot too short to film', () => {
    assert.equal(validateGenerated({}, { visual_idea: SHOT }).spec.shot, SHOT);
    assert.ok(validateGenerated({ shot: 'desk' }).error);
  });

  it('strips the brand name so the model cannot paint it', () => {
    assert.equal(cleanShot('a Vanturix banner over the stage', { title: 'Vanturix — Build Without Boundaries' }), 'a banner over the stage');
  });
});

describe('generated media cache keys', () => {
  const plan = { cast: { description: 'a man, 30s, glasses', gender: 'male' }, look: 'anamorphic, warm light' };
  const spec = validateGenerated({ shot: SHOT }).spec;

  it('a new take or portrait means a new still; the clip follows the still and the length', () => {
    const a = stillFile(spec, plan, 'assets/portrait-a.png', 1);
    assert.match(a, /^assets\/gen-[0-9a-f]{12}-still\.png$/);
    assert.notEqual(stillFile({ ...spec, take: 1 }, plan, 'assets/portrait-a.png', 1), a);
    assert.notEqual(stillFile(spec, plan, 'assets/portrait-b.png', 1), a);
    assert.equal(stillFile({ ...spec, cast: false }, plan, 'assets/portrait-b.png', 1), stillFile({ ...spec, cast: false }, plan, 'assets/portrait-a.png', 1));
    assert.notEqual(clipFile(a, spec, 6), clipFile(a, spec, 7));
    assert.equal(clipFile(a, spec, 6), clipFile(a, { ...spec, ambience: 0 }, 6)); // sound level is a mix setting
    assert.equal(clipSeconds(6), 6.4);
  });

  it('the still prompt keeps the cast and the look, and forbids text', () => {
    const p = stillPrompt(spec, plan);
    assert.match(p, /reference photo/);
    assert.match(p, /anamorphic, warm light/);
    assert.match(p, /No text/);
    assert.doesNotMatch(stillPrompt({ ...spec, cast: false }, plan), /reference photo/);
  });
});

describe('generated media generation', () => {
  const DIR = join(EXPLAINERS_DIR, 'conv-990000401');
  mkdirSync(join(DIR, 'assets'), { recursive: true });
  after(() => rmSync(DIR, { recursive: true, force: true }));
  const plan = { cast: { description: 'a man, 30s, glasses', gender: 'male' } };
  const spec = validateGenerated({ shot: SHOT }).spec;
  const fetchOut = async () => Buffer.from('BYTES');

  it('makes the portrait once, edits it into each cast still, and reuses files', async () => {
    let gpu = 0, edits = 0;
    const ensureGpu = async () => { gpu++; };
    const portrait = await ensurePortrait(DIR, plan, { seed: 3, ensureGpu, generate: async () => ({ filename: 'p.png' }), fetchOut });
    assert.match(portrait, /^assets\/portrait-[0-9a-f]{12}\.png$/);
    assert.equal(await ensurePortrait(DIR, plan, { seed: 3, generate: () => assert.fail('regenerated') }), portrait);
    const deps = { upload: async () => 'ref.png', edit: async (ep, prompt, refs) => { edits++; assert.deepEqual(refs, ['ref.png']); return { filename: 's.png' }; }, image: () => assert.fail('plain image for a cast shot'), fetchOut };
    const still = await makeStill(DIR, spec, plan, { portraitFile: portrait, seed: 3, ensureGpu, deps });
    assert.ok(existsSync(join(DIR, still)));
    assert.equal(await makeStill(DIR, spec, plan, { portraitFile: portrait, seed: 3, deps: { edit: () => assert.fail('re-made') } }), still);
    assert.equal(edits, 1);
    assert.equal(gpu, 2);
    const clip = await makeClip(DIR, still, spec, 6, { deps: { i2v: async (ep, prompt, img, t, secs) => { assert.equal(secs, 6.4); assert.match(img.dataUrl, /^data:image\/png;base64,/); return { filename: 'c.mp4' }; }, fetchOut, listen: async () => [{ text: 'Thank' }, { text: 'you.' }] } });
    assert.match(clip.clip, /^assets\/gen-[0-9a-f]{12}\.mp4$/);
    assert.equal(clip.clipSeconds, 6.4);
    assert.equal(clip.voices, false); // whisper's "Thank you." on applause isn't speech
  });

  it('asks LTX for no voices and mutes a clip whose sound still has speech (checked once)', async () => {
    assert.match(motionPrompt(spec), /nobody speaks/);
    assert.match(motionPrompt(spec), /keeps moving/);
    assert.match(motionPrompt({ ...spec, cast: true }), /main character does only what is described/);
    assert.doesNotMatch(motionPrompt({ ...spec, cast: false }), /main character/);
    const rel = 'assets/gen-cccccccccccc.mp4';
    let heard = 0;
    const listen = async () => { heard++; return 'we will hand it off to you'.split(' ').map(text => ({ text })); };
    assert.equal(await clipVoices(DIR, rel, { listen }), true);
    assert.equal(await clipVoices(DIR, rel, { listen }), true);
    assert.equal(heard, 1);
    const html = genRootLayer(3, { ...spec, ambience: 0.6 }, { clip: 'assets/gen-cccccccccccc.mp4', voices: true }, { start: 1 }, 6).html;
    assert.match(html, /data-has-audio="false" data-volume="0"/);
  });

  it('the storyboard stage makes only the still; the render adds the clip', async () => {
    const calls = [];
    const deps = { portrait: async () => 'assets/portrait-x.png', still: async () => { calls.push('still'); return 'assets/gen-aaaaaaaaaaaa-still.png'; }, clip: async () => { calls.push('clip'); return { clip: 'assets/gen-bbbbbbbbbbbb.mp4', clipSeconds: 6.4 }; } };
    const ctx = { dir: DIR, index: 1, spec, plan, duration: 6 };
    assert.deepEqual(await prepareGenerated({ ...ctx, stage: 'storyboard' }, deps), { still: 'assets/gen-aaaaaaaaaaaa-still.png', portraitFile: 'assets/portrait-x.png' });
    assert.equal((await prepareGenerated({ ...ctx, stage: 'render' }, deps)).clip, 'assets/gen-bbbbbbbbbbbb.mp4');
    assert.deepEqual(calls, ['still', 'still', 'clip']);
  });
});

describe('generated footage on the timeline', () => {
  const slot = { start: 4, duration: 6 };
  const spec = { ...validateGenerated({ shot: SHOT }).spec, grade: 'cold', ambience: 0.3 };

  it('plays the clip on the root timeline with its sound as ambience and the grade', () => {
    const { html, tweens } = genRootLayer(2, spec, { clip: 'assets/gen-aaaaaaaaaaaa.mp4', clipSeconds: 6.4 }, slot, 6.6, 0.6, 0.6);
    assert.match(html, /<video id="gen-2" class="clip gen"/);
    assert.match(html, /data-has-audio="true" data-volume="0.3"/);
    assert.ok(html.includes(GRADE_FILTER.cold));
    assert.match(html, /data-duration="6.4"/);
    assert.equal(tweens.length, 2); // fade in + fade out
    assert.match(html, /opacity: 0;/); // hidden until its fade-in (HyperFrames lint)
    assert.equal(genRootLayer(2, { ...spec, ambience: 0 }, { clip: 'assets/gen-aaaaaaaaaaaa.mp4' }, slot, 6.6).html.includes('data-has-audio="false"'), true);
  });

  it('shows the still with a camera move before the clip exists, and nothing unsafe', () => {
    const still = genRootLayer(1, spec, { still: 'assets/gen-aaaaaaaaaaaa-still.png' }, slot, 6.6);
    assert.match(still.html, /<img id="gen-img-1" src="assets\/gen-aaaaaaaaaaaa-still.png"/);
    assert.ok(still.tweens.some(t => t.includes('#gen-img-1')));
    assert.equal(genRootLayer(1, spec, { clip: '../../etc/passwd.mp4', still: 'x.png' }, slot, 6.6).html, '');
  });

  it('the overlay is a lower-third; a placeholder only while there is no footage', () => {
    const scene = { type: 'narrated', headline: 'Week *twelve*' };
    const ready = buildGeneratedHtml('scene-1', scene, spec, { canvas: { width: 1920, height: 1080 }, duration: 6, visualAsset: { still: 'assets/gen-aaaaaaaaaaaa-still.png' } });
    assert.match(ready, /Week twelve/);
    assert.doesNotMatch(ready, /Generated shot/);
    assert.match(buildGeneratedHtml('scene-1', scene, spec, { canvas: { width: 1920, height: 1080 }, duration: 6 }), /Generated shot/);
  });

  it('mounts generated scenes full-bleed and puts their media under the graphics', () => {
    const gen = { type: 'narrated', speech: 'It was late.', headline: 'Late', bullets: [], layout: 'statement', visual: { kind: 'generated', spec } };
    assert.deepEqual(safeArea(gen, {}), { x: 0, y: 0, width: 1920, height: 1080 });
    const plan = {
      title: 'T', palette: { bg: '#000000', text: '#ffffff', accent: '#4cc9f0' }, style: 'midnight', font: 'Inter',
      scenes: [{ type: 'title', headline: 'T', bullets: [], layout: 'title' }, gen, { type: 'outro', headline: 'Go', bullets: [], layout: 'cta' }],
    };
    const assets = [{}, { voiceFile: 'assets/v.wav', voiceDur: 2, visual: { clip: 'assets/gen-aaaaaaaaaaaa.mp4', clipSeconds: 4 } }, {}];
    const html = buildIndexHtml(plan, assets, {});
    assert.ok(html.indexOf('id="gen-1"') > 0 && html.indexOf('id="gen-1"') < html.indexOf('id="g-1"'));
    assert.match(html, /id="g-1" class="gfx" style="left: 0px; top: 0px; width: 1920px; height: 1080px;/);
  });
});

describe('film format', () => {
  const base = () => ({
    format: 'film', title: 'Vanturix — Build Without Boundaries', cast: { description: 'a man, 30s', gender: 'male' },
    scenes: [
      { type: 'title', headline: 'T', bullets: ['x'], layout: 'title', visual: { kind: 'layout', spec: {} } },
      { type: 'narrated', speech: 'I had one idea.', headline: 'Day one', bullets: ['a', 'b'], layout: 'bullets', visual_idea: SHOT, visual: { kind: 'layout', spec: {} } },
      { type: 'narrated', speech: 'Door one.', headline: 'Door one', layout: 'compare', compare: { left: ['x'] }, beat: 'outcome-a', bullets: [], visual: { kind: 'generated', spec: { shot: 'the founder on a stage to a bored half-empty room' } } },
      { type: 'narrated', speech: 'Door two.', headline: 'Door two', layout: 'statement', beat: 'outcome-b', bullets: [], visual: { kind: 'generated', spec: { shot: 'the founder on a stage to a cheering packed hall', grade: 'cold' } } }, // graded backwards by the model
      { type: 'narrated', speech: 'One dashboard.', headline: 'Today', media: 'img1', layout: 'showcase', bullets: ['x'], visual: { kind: 'layout', spec: {} } },
      { type: 'narrated', speech: 'Pipeline.', headline: 'Pipeline', media: 'img2', layout: 'showcase', bullets: [], visual: { kind: 'layout', spec: {} } },
      { type: 'narrated', speech: 'Security handled.', headline: 'Security', media: 'img3', layout: 'showcase', bullets: [], visual_idea: 'the founder relaxed, closing his laptop at sunset', visual: { kind: 'layout', spec: {} } },
      { type: 'outro', headline: 'Go', bullets: ['Visit'], layout: 'cta', visual: { kind: 'layout', spec: {} } },
    ],
  });

  it('turns every story scene into a shot, grades the outcomes, keeps two inserts and the bookends', () => {
    const p = applyFilmFormat(base());
    const kinds = p.scenes.map(s => s.visual.kind);
    assert.deepEqual(kinds, ['layout', 'generated', 'generated', 'generated', 'layout', 'layout', 'generated', 'layout']);
    assert.deepEqual(p.scenes[1].bullets, []);
    assert.equal(p.scenes[1].visual.spec.shot, SHOT);
    assert.equal(p.scenes[2].visual.spec.grade, 'cold');
    assert.equal(p.scenes[2].compare, null);
    assert.equal(p.scenes[3].visual.spec.grade, 'warm');
    assert.equal(p.scenes.filter(s => s.media).length, MAX_INSERTS);
    assert.deepEqual(p.scenes[0].bullets, ['x']);
    assert.deepEqual(applyFilmFormat(structuredClone(p)), p); // idempotent
  });

  it('leaves other formats alone; no cast means shots without the character', () => {
    const e = { ...base(), format: 'explainer' };
    assert.equal(applyFilmFormat(e).scenes[1].visual.kind, 'layout');
    const p = applyFilmFormat({ ...base(), cast: null });
    assert.equal(p.scenes[1].visual.spec.cast, false);
    assert.equal(castOf({ presenter: { description: 'p' }, cast: { description: 'c' } }).description, 'p');
  });

  it('normalizePlan keeps the film cast, look and beats', () => {
    const raw = {
      title: 'Vanturix', cast: { gender: 'male', description: 'geeky founder, 30s, glasses' }, look: 'anamorphic 35mm, warm practicals',
      scenes: [
        { type: 'narrated', speech: 'I had one idea.', headline: 'Day one', bullets: ['a'], layout: 'bullets', visual: { kind: 'generated', spec: { shot: SHOT, camera: 'handheld' } } },
        { type: 'narrated', speech: 'Door one.', headline: 'Door one', layout: 'compare', beat: 'outcome-a', visual: { kind: 'generated', spec: { shot: 'the founder on a stage to a bored room' } } },
      ],
    };
    const p = normalizePlan(raw, { presenter: false, maxPresenterScenes: 0, format: 'film' });
    assert.equal(p.format, 'film');
    assert.equal(p.cast.description, 'geeky founder, 30s, glasses');
    assert.equal(p.look, 'anamorphic 35mm, warm practicals');
    assert.equal(p.scenes[1].visual.spec.camera, 'handheld');
    assert.equal(p.scenes[2].beat, 'outcome-a');
    assert.equal(p.scenes[2].visual.spec.grade, 'cold');
    assert.equal(p.presenter, null);
    assert.equal(normalizePlan(raw, { presenter: false, maxPresenterScenes: 0 }).scenes[2].beat, undefined);
  });

  it('the planner prompt asks for shots only in film mode; the format is accepted', () => {
    const film = buildPlannerPrompt({ brief: 'a founder story', format: 'film', presenter: false, maxPresenterScenes: 0, targetSeconds: 60 })[0].content;
    assert.match(film, /FILM FORMAT/);
    assert.match(film, /documentary-style films/);
    assert.match(film, /must SHOW what the line says/);
    assert.doesNotMatch(buildPlannerPrompt({ brief: 'x', format: 'explainer', presenter: false, maxPresenterScenes: 0, targetSeconds: 60 })[0].content, /FILM FORMAT/);
    assert.equal(validateExplainerOptions({ brief: 'a founder story film', format: 'film' }).opts.format, 'film');
    assert.ok(validateExplainerOptions({ brief: 'a founder story film', format: 'opera' }).error);
  });

  it('the storyboard and the render estimate count the shots', () => {
    const p = applyFilmFormat(base());
    assert.equal(renderMinutes(p), 'about 20 minutes'); // 4 shots x 3 + 10, to the nearest 5
    const slots = p.scenes.map((_, i) => ({ start: i * 5, duration: 5 }));
    const md = storyboardMarkdown({ ...p, palette: { accent: '#4cc9f0' }, style: 'midnight', music: { prompt: 'm' } }, slots, { images: [] });
    assert.match(md, /🎬 generated shot \(cold\): the founder on a stage/);
    assert.match(md, /\*\*Film:\*\* generated footage throughout/);
  });
});

describe('Flux.2 reference edit workflow', () => {
  it('chains a ReferenceLatent per reference image onto the guided conditioning', () => {
    const wf = buildFlux2EditWorkflow('a shot', ['a.png', 'b.png'], { unetName: 'u', clipName: 'c', vaeName: 'v' }, { width: 1344, height: 768, seed: 5 });
    const refs = Object.values(wf).filter(n => n.class_type === 'ReferenceLatent');
    assert.equal(refs.length, 2);
    assert.deepEqual(refs[0].inputs.conditioning, ['5', 0]); // FluxGuidance
    assert.deepEqual(wf['6'].inputs.conditioning, ['25', 0]); // the guider gets the last reference
    assert.equal(wf['10'].inputs.width, 1344);
    assert.equal(wf['9'].inputs.noise_seed, 5);
    assert.throws(() => buildFlux2EditWorkflow('x', [], { unetName: 'u', clipName: 'c', vaeName: 'v' }));
  });
});
