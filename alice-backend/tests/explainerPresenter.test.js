import { describe, it, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { presenterFrame, presenterGender, revisePlan } from '../src/agents/explainer/planner.js';
import { applyPlanEdit } from '../src/agents/explainer/planEdit.js';
import { buildIndexHtml } from '../src/agents/explainer/timeline.js';
import { buildS2VWorkflow, s2vFrames, S2V_FILES } from '../src/agents/lipSyncClient.js';
import { lipSyncClip, refinishClip, parseSpeechEnd, clipFilter, LEAD, TAIL, HOLD } from '../src/agents/explainer/lipSync.js';
import { EXPLAINERS_DIR } from '../src/agents/explainer/pipeline.js';
import { readProject, generatePortraitOptions, pickPortrait } from '../src/agents/explainer/projectOps.js';
import { pickedPortrait, presenterMinutes } from '../src/agents/explainer/session.js';
import { AssetBinError } from '../src/agents/explainer/assetBin.js';

describe('presenter frame', () => {
  it('moves a circle request out of the description (the portrait model would paint it)', () => {
    const p = presenterFrame({ description: 'a man, British narrator, wearing a dark suit, face in a circular overlay on every scene', gender: 'male' });
    assert.equal(p.frame, 'circle');
    assert.equal(p.description, 'a man, British narrator, wearing a dark suit');
    assert.deepEqual(presenterFrame(p), p); // idempotent
  });
  it('leaves people with round glasses alone', () => {
    const p = presenterFrame({ description: 'a woman, round glasses, red jumper' });
    assert.equal(p.frame, 'box');
    assert.equal(p.description, 'a woman, round glasses, red jumper');
  });
  it('can be switched in a plan edit', () => {
    const plan = { title: 'T', presenter: { description: 'a man, in a circle' }, scenes: [] };
    assert.deepEqual(applyPlanEdit(plan, { presenterFrame: 'box' }).presenter, { description: 'a man', frame: 'box' });
    assert.throws(() => applyPlanEdit(plan, { presenterFrame: 'hexagon' }), /box" or "circle/);
    assert.throws(() => applyPlanEdit({ ...plan, presenter: null }, { presenterFrame: 'circle' }), /no presenter/);
  });
  it('a circle frame renders the presenter as a round crop', () => {
    const plan = {
      title: 'T', palette: { bg: '#000000', text: '#ffffff', accent: '#ff0066' }, font: 'Inter', presenter: { description: 'a man', frame: 'circle' },
      scenes: [{ type: 'title', speech: '', headline: 'Hi', bullets: [] }, { type: 'presenter', speech: 'Hello.', headline: 'P', bullets: [] }],
    };
    const html = buildIndexHtml(plan, [{}, { clipFile: 'assets/p1.mp4', clipDur: 4 }]);
    assert.match(html, /class="clip presenter circle"/);
    assert.match(html, /\.presenter\.circle \{[^}]*border-radius: 50%/);
    assert.doesNotMatch(buildIndexHtml({ ...plan, presenter: { description: 'a man', frame: 'box' } }, [{}, { clipFile: 'assets/p1.mp4', clipDur: 4 }]), /presenter circle/);
  });
});

describe('presenter gender and presenter-scene revisions', () => {
  it('switches the presenter between a woman and a man', () => {
    const man = { description: 'a man, British narrator, short beard, wearing his dark suit', gender: 'male', frame: 'circle' };
    const woman = presenterGender(man, 'female');
    assert.deepEqual(woman, { description: 'a woman, British narrator, wearing her dark suit', gender: 'female', frame: 'circle' });
    assert.deepEqual(presenterGender(woman, 'male'), { description: 'a man, British narrator, wearing his dark suit', gender: 'male', frame: 'circle' });
    assert.equal(presenterGender({ description: 'British narrator in a grey jumper', gender: 'male' }, 'female').description, 'a woman, British narrator in a grey jumper');
    assert.deepEqual(presenterGender(man, 'male'), man); // already a man
  });
  it('is a plan edit', () => {
    const plan = { title: 'T', presenter: { description: 'a man', gender: 'male', frame: 'box' }, scenes: [] };
    assert.deepEqual(applyPlanEdit(plan, { presenterGender: 'female' }).presenter, { description: 'a woman', gender: 'female', frame: 'box' });
    assert.throws(() => applyPlanEdit(plan, { presenterGender: 'robot' }), /female" or "male/);
    assert.throws(() => applyPlanEdit({ ...plan, presenter: null }, { presenterGender: 'male' }), /no presenter/);
  });

  const scene = (type, speech) => ({ type, layout: type === 'title' ? 'title' : type === 'outro' ? 'cta' : 'statement', speech, headline: 'One dashboard', bullets: [], image_prompt: '', visual: { kind: 'layout', spec: {} } });
  const plan = {
    title: 'Demo', style: 'midnight', palette: { accent: '#4f8cff' }, music: { prompt: 'm' }, presenter: { description: 'a man', gender: 'male', frame: 'circle' },
    scenes: [scene('title', ''), scene('presenter', 'One dashboard.'), scene('narrated', 'Every screen.'), scene('narrated', 'One place.'), scene('narrated', 'Start today.'), scene('outro', '')],
  };
  it('a revision can put the presenter on every scene, past the first draft\'s budget, keeping the frame', async () => {
    let prompt;
    const all = { ...plan, scenes: plan.scenes.map(s => (s.type === 'narrated' ? { ...s, type: 'presenter' } : s)) };
    const revised = await revisePlan({}, plan, 'use the presenter on every scene', { brief: 'One dashboard. Every screen. One place. Start today.', presenter: true, maxPresenterScenes: 2 },
      { completeFn: async (ep, m, messages) => { prompt = messages[1].content; return JSON.stringify(all); } });
    assert.deepEqual(revised.scenes.map(s => s.type), ['title', 'presenter', 'presenter', 'presenter', 'presenter', 'outro']);
    assert.equal(revised.presenter.frame, 'circle');
    assert.doesNotMatch(prompt, /at most 2 "presenter"/);
  });
  it('estimates the render time from the presenter lines', () => {
    assert.equal(presenterMinutes(plan), 'about 15 minutes');
    const long = { scenes: Array.from({ length: 7 }, () => scene('presenter', 'word '.repeat(20))) };
    assert.match(presenterMinutes(long), /hours$/);
  });
});

describe('lip-synced presenter clips (Wan2.2 S2V)', () => {
  it('builds the approved S2V graph, with our audio muxed back in', () => {
    const g = buildS2VWorkflow('a man speaks', 'p.png', 'a.wav', { seconds: 5, seed: 3 });
    assert.equal(s2vFrames(5), 81);
    assert.equal(g[11].inputs.length, 81);
    assert.equal(g[1].inputs.unet_name, S2V_FILES.unet);
    assert.deepEqual(g[12].inputs.cfg, 4);
    assert.equal(g[12].inputs.steps, 20);
    assert.equal(g[12].inputs.seed, 3);
    assert.deepEqual(g[14].inputs.audio, ['5', 0]); // the supplied recording, not generated audio
    assert.equal(g[5].inputs.audio, 'a.wav');
  });

  const DIR = join(EXPLAINERS_DIR, 'conv-990000301');
  beforeEach(() => {
    rmSync(DIR, { recursive: true, force: true });
    mkdirSync(join(DIR, 'assets'), { recursive: true });
    writeFileSync(join(DIR, 'assets', 'tts-x.wav'), 'WAV');
    writeFileSync(join(DIR, 'assets', 'portrait-x.png'), 'PNG');
  });
  after(() => rmSync(DIR, { recursive: true, force: true }));

  it('pads the narration, drives the portrait with it and re-encodes the result', async () => {
    const calls = [];
    const exec = async (bin, args) => {
      calls.push(args);
      writeFileSync(args.at(-1), 'OUT'); // ffmpeg writes its last argument
    };
    let sent;
    const rel = await lipSyncClip(DIR, 'assets/presenter-abc.mp4', {
      portraitFile: 'assets/portrait-x.png', ttsFile: 'assets/tts-x.wav', description: 'a man', seed: 9, endpoint: 'http://comfy',
      exec, probe: async () => 3.5, speechEnd: async () => 2.9, generate: async (ep, o) => { sent = o; return { filename: 'f.mp4' }; }, fetchOutput: async () => Buffer.from('RAW'),
    });
    assert.equal(rel, 'assets/presenter-abc.mp4');
    assert.ok(calls[0].includes(join(DIR, 'assets', 'tts-x.wav')));
    assert.ok(calls[0].join(' ').includes(`adelay=${LEAD * 1000}`) && calls[0].join(' ').includes(`apad=pad_dur=${TAIL}`));
    assert.equal(sent.seconds, 3.5);
    assert.equal(sent.seed, 9);
    assert.match(sent.audio.dataUrl, /^data:audio\/wav;base64,/);
    assert.match(sent.prompt, /^a man speaks directly to the camera/);
    assert.ok(calls[1].some(a => a.startsWith('trim=start_frame=1,setpts=PTS-STARTPTS,tpad=start=1:start_mode=clone,fps=25,')));
    // Frames after the last word (+HOLD) are held, to the clip's full length.
    assert.ok(calls[1].some(a => a.endsWith(`trim=end=${(2.9 + HOLD).toFixed(3)},tpad=stop_mode=clone:stop_duration=${(3.5 - 2.9 - HOLD).toFixed(3)}`)));
    assert.match(sent.prompt, /falls silent, mouth closed/);
    assert.equal(readFileSync(join(DIR, rel), 'utf8'), 'OUT');
    // Cached: a second call does no work.
    calls.length = 0;
    await lipSyncClip(DIR, rel, { exec, generate: () => assert.fail('regenerated') });
    assert.equal(calls.length, 0);
  });
});

describe('lip-sync tail hold', () => {
  it('finds where speech ends from silencedetect output', () => {
    const log = 'silence_start: 0\nsilence_end: 0.34 | x\nsilence_start: 1.5\nsilence_end: 2.2 | x\nsilence_start: 5.18\nsilence_end: 6.13 | x';
    assert.equal(parseSpeechEnd(log, 6.13), 5.18);
    assert.equal(parseSpeechEnd('silence_start: 0\nsilence_end: 0.3\nsilence_start: 4.2', 6), 4.2); // open at EOF
    assert.equal(parseSpeechEnd('silence_start: 0\nsilence_end: 0.3\nsilence_start: 2\nsilence_end: 2.4', 6), null); // speech to the end
    assert.equal(parseSpeechEnd('', 6), null);
  });

  it('leaves the filter alone when there is no tail to hold', () => {
    assert.equal(clipFilter(null, 5), 'trim=start_frame=1,setpts=PTS-STARTPTS,tpad=start=1:start_mode=clone,fps=25');
    assert.equal(clipFilter(5, 5.02), clipFilter(null, 5));
  });

  it('re-finishes a clip from its kept raw output, without regenerating', async () => {
    const DIR = join(EXPLAINERS_DIR, 'conv-990000303');
    rmSync(DIR, { recursive: true, force: true });
    const work = join(DIR, '.work', 'presenter-q');
    mkdirSync(work, { recursive: true });
    mkdirSync(join(DIR, 'assets'), { recursive: true });
    assert.equal(await refinishClip(DIR, 'assets/presenter-q.mp4', { exec: assert.fail }), false);
    writeFileSync(join(work, 'raw.mp4'), 'RAW');
    writeFileSync(join(work, 'line.wav'), 'WAV');
    const calls = [];
    const ok = await refinishClip(DIR, 'assets/presenter-q.mp4', { exec: async (b, a) => calls.push(a), probe: async () => 6, speechEnd: async () => 5 });
    assert.equal(ok, true);
    assert.equal(calls[0].at(-1), join(DIR, 'assets', 'presenter-q.mp4'));
    assert.ok(calls[0].some(a => a.includes('tpad=stop_mode=clone:stop_duration=0.700')));
    rmSync(DIR, { recursive: true, force: true });
  });
});

describe('presenter portrait options', () => {
  const ID = 990000302;
  const DIR = join(EXPLAINERS_DIR, `conv-${ID}`);
  const AUTO = 'assets/portrait-aaaaaaaaaaaa.png';
  const make = (over = {}) => {
    rmSync(DIR, { recursive: true, force: true });
    mkdirSync(join(DIR, 'assets'), { recursive: true });
    writeFileSync(join(DIR, AUTO), 'P0');
    const scene = { type: 'presenter', layout: 'bullets', speech: 'Hi.', headline: 'H', bullets: [], visual: { kind: 'layout', spec: {} } };
    writeFileSync(join(DIR, 'state.json'), JSON.stringify({
      stage: 'done', opts: {}, brief: 'b', seed: 1, renders: 1, ctx: { images: [] }, portraitFile: AUTO,
      plan: { title: 'Demo', style: 'midnight', palette: { accent: '#4f8cff' }, music: { prompt: 'm' }, presenter: { description: 'a man, face in a circle', gender: 'male' }, scenes: [scene] },
      ...over,
    }));
  };
  const state = () => JSON.parse(readFileSync(join(DIR, 'state.json'), 'utf8'));
  const ui = () => { const said = []; return { said, userId: 1, say: (m) => said.push(m), progress: () => {} }; };
  beforeEach(() => make());
  after(() => rmSync(DIR, { recursive: true, force: true }));

  it('the project view shows the frame, the portrait in use and the options', () => {
    const p = readProject(ID).presenter;
    assert.equal(p.frame, 'circle');
    assert.equal(p.description, 'a man');
    assert.equal(p.current, AUTO);
    assert.equal(p.picked, false);
    assert.deepEqual(p.choices, [AUTO]);
  });

  it('generates options through the render queue, then a pick is used for every clip', async () => {
    const queued = [];
    const queue = { run: async (job, fn) => { queued.push(job.label); return fn({ comfy: async (f) => f(async () => {}) }); } };
    const files = ['assets/portrait-bbbbbbbbbbbb-11111111.png', 'assets/portrait-bbbbbbbbbbbb-22222222.png'];
    const u = ui();
    await generatePortraitOptions(ID, u, {
      queue, make: async (dir, plan) => { assert.equal(plan.presenter.description, 'a man'); for (const f of files) writeFileSync(join(dir, f), 'P'); return files; },
    });
    assert.deepEqual(queued, ['Demo — presenter portraits']);
    assert.match(u.said[0], /2 presenter portrait options/);
    assert.deepEqual(readProject(ID).presenter.choices, [AUTO, ...files]);
    assert.equal(state().stage, 'done'); // generating options changes nothing yet

    await assert.rejects(pickPortrait(ID, 'assets/portrait-cccccccccccc.png'), AssetBinError);
    await assert.rejects(pickPortrait(ID, '../../secret.png'), AssetBinError);
    const v = await pickPortrait(ID, files[1]);
    assert.equal(v.presenter.current, files[1]);
    assert.equal(v.presenter.picked, true);
    const s = state();
    assert.equal(s.stage, 'storyboard'); // reopened for the next render
    assert.equal(s.portraitFile, files[1]);
    assert.equal(s.animaticStale, true);
    assert.equal(pickedPortrait(s), files[1]);
    // A different person (new description) drops the pick.
    assert.equal(pickedPortrait({ ...s, plan: { ...s.plan, presenter: { description: 'a woman' } } }), null);
  });

  it('a pick is refused over HyperFrames Studio hand edits', async () => {
    make({ handEdited: true });
    await assert.rejects(pickPortrait(ID, AUTO), /hand edits/);
  });
});
