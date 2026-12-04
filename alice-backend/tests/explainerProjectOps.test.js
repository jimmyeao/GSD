import { describe, it, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { EXPLAINERS_DIR } from '../src/agents/explainer/pipeline.js';
import {
  readProject, pickSceneAsset, uploadSceneBackground, regenerateSceneAsset, duplicateProject, trashProject, setCritiqueIgnored,
  updateProjectPlan, discardStudioEdits, reopenStoryboard,
} from '../src/agents/explainer/projectOps.js';
import { binKeys, AssetBinError } from '../src/agents/explainer/assetBin.js';
import { RegenerateError } from '../src/agents/explainer/regenerate.js';

// Real project dirs under data/explainers with ids no conversation will reach.
const SRC = 990000101;
const COPY = 990000102;
const dirOf = (id) => join(EXPLAINERS_DIR, `conv-${id}`);
const PNG = `data:image/png;base64,${Buffer.from('fake-png-bytes').toString('base64')}`;

const scene = (over) => ({ type: 'narrated', layout: 'bullets', stat: null, steps: [], compare: null, media: '', speech: 'Words here.', headline: 'H', bullets: [], image_prompt: 'misty forest', visual_idea: '', sfx: '', visual: { kind: 'layout', spec: {} }, ...over });
function makeProject(id, over = {}) {
  const dir = dirOf(id);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, 'assets'), { recursive: true });
  mkdirSync(join(dir, '.work'), { recursive: true });
  writeFileSync(join(dir, 'animatic.mp4'), 'A');
  writeFileSync(join(dir, 'out.mp4'), 'F');
  writeFileSync(join(dir, '.work', 'tmp'), 'W');
  const plan = {
    title: 'Demo', style: 'midnight', palette: { accent: '#4f8cff' }, presenter: null, music: { prompt: 'm' },
    scenes: [scene({ type: 'title', layout: 'title', speech: '', image_prompt: '' }), scene({}), scene({ type: 'outro', layout: 'cta', speech: '', image_prompt: '' })],
  };
  const state = {
    stage: 'storyboard', opts: { voice: 'bf_alice' }, brief: 'b', plan, seed: 1, renders: 1,
    ctx: { brief: 'b', sourceText: '', sources: [], images: [{ id: 'img1', name: 'shot.png', kind: 'screenshot', file: 'assets/media-img1.png', description: 'd' }] },
    critique: { stage: 'storyboard', findings: [{ scene: 1, issues: [{ check: 'clipped', severity: 'fix', detail: 'cut', confirmed: true }] }] },
    ...over,
  };
  writeFileSync(join(dir, 'state.json'), JSON.stringify(state));
  return dir;
}
const state = (id) => JSON.parse(readFileSync(join(dirOf(id), 'state.json'), 'utf8'));
const ui = () => { const said = []; return { said, userId: 1, say: (m) => said.push(m), progress: () => {} }; };

beforeEach(() => { makeProject(SRC); rmSync(dirOf(COPY), { recursive: true, force: true }); });
after(() => {
  for (const id of [SRC, COPY]) rmSync(dirOf(id), { recursive: true, force: true });
  const trash = join(EXPLAINERS_DIR, '.trash');
  if (existsSync(trash)) for (const d of readdirSync(trash)) if (d.startsWith(`conv-${SRC}-`)) rmSync(join(trash, d), { recursive: true, force: true });
});

describe('project view', () => {
  it('includes the media library, per-scene bins and what can be regenerated', () => {
    const p = readProject(SRC);
    assert.deepEqual(p.images.map(i => i.id), ['img1']);
    assert.equal(p.bins.length, 3);
    assert.ok(p.bins[1].background && p.bins[1].voice);
    assert.deepEqual(p.regenerable[1], { background: true, presenter: false, voice: true });
    assert.equal(readProject(990000199), null);
  });
});

describe('asset bin operations', () => {
  it('upload → filed, picked, animatic marked stale', async () => {
    const p = await uploadSceneBackground(SRC, 1, { name: 'bg.png', dataUrl: PNG });
    assert.equal(p.bins[1].background.versions[0].source, 'upload');
    assert.match(p.bins[1].background.current, /^assets\/upload-[0-9a-f]{12}\.png$/);
    assert.ok(existsSync(join(dirOf(SRC), p.bins[1].background.current)));
    assert.equal(p.animaticStale, true);
    await assert.rejects(uploadSceneBackground(SRC, 0, { name: 'bg.png', dataUrl: PNG }), RegenerateError, 'title card has no background');
    await assert.rejects(uploadSceneBackground(SRC, 1, { name: 'x', dataUrl: 'data:text/html;base64,PGI+' }), RegenerateError);
  });

  it('pick → back to automatic; unlisted files are refused', async () => {
    const up = await uploadSceneBackground(SRC, 1, { name: 'bg.png', dataUrl: PNG });
    const file = up.bins[1].background.current;
    assert.equal((await pickSceneAsset(SRC, 1, 'background', null)).bins[1].background.picked, null);
    assert.equal((await pickSceneAsset(SRC, 1, 'background', file)).bins[1].background.picked, file);
    await assert.rejects(pickSceneAsset(SRC, 1, 'background', 'assets/bg-notinthebin0.png'), AssetBinError);
    await assert.rejects(pickSceneAsset(SRC, 1, 'music', null), AssetBinError);
  });

  it('on a finished video, an asset change reopens the storyboard — unless Studio hand edits would be lost', async () => {
    makeProject(SRC, { stage: 'done' });
    await uploadSceneBackground(SRC, 1, { name: 'bg.png', dataUrl: PNG });
    assert.equal(state(SRC).stage, 'storyboard');
    makeProject(SRC, { stage: 'done', handEdited: true });
    await assert.rejects(uploadSceneBackground(SRC, 1, { name: 'bg.png', dataUrl: PNG }), (e) => e.code === 'STAGE' && /hand edits/.test(e.message));
    makeProject(SRC, { stage: 'rendering' });
    await assert.rejects(pickSceneAsset(SRC, 1, 'background', null), (e) => e.code === 'STAGE');
  });

  it('a style edit on a finished video reopens the storyboard — unless Studio hand edits would be lost', async () => {
    makeProject(SRC, { stage: 'done' });
    await updateProjectPlan(SRC, { style: 'neon' });
    assert.equal(state(SRC).stage, 'storyboard');
    assert.equal(state(SRC).plan.style, 'neon');
    assert.equal(readProject(SRC).handEdited, false);
    assert.equal(typeof readProject(SRC).fileTimes.animatic, 'number');
    makeProject(SRC, { stage: 'done', handEdited: true });
    assert.equal(readProject(SRC).handEdited, true);
    await assert.rejects(updateProjectPlan(SRC, { style: 'neon' }), (e) => e.code === 'STAGE' && /hand edits/.test(e.message) && /Render my edits/.test(e.message));
    assert.equal(state(SRC).stage, 'done');
    await updateProjectPlan(SRC, { style: 'neon', discardStudioEdits: true });
    assert.equal(state(SRC).stage, 'storyboard');
    assert.equal(state(SRC).handEdited, false);
    assert.equal(state(SRC).plan.style, 'neon');
    makeProject(SRC, { stage: 'rendering' });
    await assert.rejects(updateProjectPlan(SRC, { style: 'neon' }), (e) => e.code === 'STAGE');
  });

  it('a finished video can go back to the storyboard — not over Studio hand edits', async () => {
    makeProject(SRC, { stage: 'done' });
    const v = await reopenStoryboard(SRC);
    assert.equal(v.stage, 'storyboard');
    assert.equal(state(SRC).animaticStale, true);
    makeProject(SRC, { stage: 'done', handEdited: true });
    await assert.rejects(reopenStoryboard(SRC), (e) => e.code === 'STAGE' && /hand edits/.test(e.message));
    makeProject(SRC, { stage: 'rendering' });
    await assert.rejects(reopenStoryboard(SRC), (e) => e.code === 'STAGE');
  });

  it('discarding Studio edits reopens the storyboard and clears the hand-edit flag', async () => {
    makeProject(SRC, { stage: 'done', handEdited: true });
    const v = await discardStudioEdits(SRC);
    assert.equal(v.stage, 'storyboard');
    assert.equal(v.handEdited, false);
    assert.equal(state(SRC).animaticStale, true);
    await updateProjectPlan(SRC, { style: 'neon' }); // edits work again
    assert.equal(state(SRC).plan.style, 'neon');
    await assert.rejects(discardStudioEdits(SRC), (e) => e.code === 'STAGE');
  });

  it('regenerate runs GPU kinds through the render queue and picks the result', async () => {
    const runs = [];
    const queue = { run: (meta, fn) => { runs.push(meta); return fn({ comfy: (f) => f(async () => {}) }); } };
    const regenerate = async (dir, plan, i, kind, o) => {
      writeFileSync(join(dir, 'assets', 'bg-aaaaaaaaaaaa-1234abcd.png'), 'x');
      assert.ok(kind === 'voice' ? !o.gpu : o.gpu, 'GPU handle only for queued kinds');
      return { kind, key: binKeys(plan, i, o.voice)[kind], file: kind === 'voice' ? 'assets/tts-bbbbbbbbbbbb-5678abcd.wav' : 'assets/bg-aaaaaaaaaaaa-1234abcd.png', source: 'regenerated', ...(kind === 'voice' ? { engine: 'voxcpm' } : {}) };
    };
    const u = ui();
    let p = await regenerateSceneAsset(SRC, 1, 'background', u, { queue, regenerate });
    assert.equal(runs.length, 1);
    assert.equal(runs[0].convId, SRC);
    assert.equal(p.bins[1].background.current, 'assets/bg-aaaaaaaaaaaa-1234abcd.png');
    assert.match(u.said[0], /New background for scene 2/);
    writeFileSync(join(dirOf(SRC), 'assets', 'tts-bbbbbbbbbbbb-5678abcd.wav'), 'x');
    p = await regenerateSceneAsset(SRC, 1, 'voice', ui(), { queue, regenerate });
    assert.equal(runs.length, 1, 'voice takes are not queued');
    assert.equal(p.bins[1].voice.versions[0].engine, 'voxcpm');
  });
});

describe('frame-check notes', () => {
  it('ignore / unignore one note', async () => {
    assert.equal((await setCritiqueIgnored(SRC, 1, 0, true)).critique.findings[0].issues[0].ignored, true);
    assert.equal((await setCritiqueIgnored(SRC, 1, 0, false)).critique.findings[0].issues[0].ignored, false);
    await assert.rejects(setCritiqueIgnored(SRC, 1, 5, true), AssetBinError);
  });
});

describe('duplicate and delete', () => {
  it('duplicate copies plan + media into the new conversation, without the final video, work files or Studio state', async () => {
    makeProject(SRC, { stage: 'done', handEdited: true, composedAt: 5 });
    writeFileSync(join(dirOf(SRC), 'assets', 'bg-aaaaaaaaaaaa.png'), 'x');
    const copy = await duplicateProject(SRC, COPY);
    assert.equal(copy.stage, 'storyboard');
    assert.equal(copy.title, 'Demo (copy)');
    assert.equal(copy.duplicatedFrom, SRC);
    assert.equal(copy.handEdited, false);
    assert.ok(existsSync(join(dirOf(COPY), 'assets', 'bg-aaaaaaaaaaaa.png')));
    assert.ok(existsSync(join(dirOf(COPY), 'animatic.mp4')));
    assert.ok(!existsSync(join(dirOf(COPY), 'out.mp4')) && !existsSync(join(dirOf(COPY), '.work')));
    assert.equal(state(SRC).stage, 'done', 'the original is untouched');
    await assert.rejects(duplicateProject(SRC, COPY), /already exists/);
  });

  it('delete moves the project to the trash', async () => {
    assert.deepEqual(await trashProject(SRC), { trashed: SRC });
    assert.equal(readProject(SRC), null);
    assert.ok(readdirSync(join(EXPLAINERS_DIR, '.trash')).some(d => d.startsWith(`conv-${SRC}-`)));
  });
});
