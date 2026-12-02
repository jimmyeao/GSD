import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { binKeys, addVersion, setPick, picker, recordUsed, sceneBins, AssetBinError } from '../src/agents/explainer/assetBin.js';

const plan = () => ({
  presenter: { description: 'a woman in a blue blazer', gender: 'female' },
  scenes: [
    { type: 'title', speech: '', image_prompt: '', media: '' },
    { type: 'narrated', speech: 'Line one.', image_prompt: 'misty forest', media: '' },
    { type: 'presenter', speech: 'Hello there.', image_prompt: '', media: '' },
    { type: 'narrated', speech: 'Line three.', image_prompt: '', media: 'img1' },
  ],
});

let dir;
before(() => {
  dir = mkdtempSync(join(tmpdir(), 'asset-bin-'));
  mkdirSync(join(dir, 'assets'));
  for (const f of ['bg-aaaaaaaaaaaa.png', 'bg-aaaaaaaaaaaa-1234abcd.png', 'tts-bbbbbbbbbbbb.wav', 'tts-bbbbbbbbbbbb-5678abcd.wav', 'presenter-cccccccccccc.mp4']) writeFileSync(join(dir, 'assets', f), 'x');
});
after(() => rmSync(dir, { recursive: true, force: true }));

describe('asset bin keys', () => {
  it('files media by content: which kinds each scene has', () => {
    const k = binKeys(plan(), 1);
    assert.ok(k.background && k.voice && !k.presenter);
    const p = binKeys(plan(), 2);
    assert.ok(p.presenter && !p.voice && !p.background, 'presenter lines speak through their clip');
    assert.deepEqual(binKeys(plan(), 0), { background: null, presenter: null, voice: null });
    assert.equal(binKeys(plan(), 3).background, null, 'screenshot scenes have no generated background');
  });

  it('keys follow the content, not the scene index', () => {
    const p = plan();
    const before = binKeys(p, 1).background;
    p.scenes.splice(1, 0, { type: 'narrated', speech: 'New.', image_prompt: 'beach', media: '' });
    assert.equal(binKeys(p, 2).background, before);
    p.scenes[2].image_prompt = 'snowy forest';
    assert.notEqual(binKeys(p, 2).background, before);
  });
});

describe('versions and picks', () => {
  it('adds versions (deduped), validates files, caps the history', () => {
    const bin = {};
    addVersion(bin, 'background', 'k', { file: 'assets/bg-aaaaaaaaaaaa.png' });
    addVersion(bin, 'background', 'k', { file: 'assets/bg-aaaaaaaaaaaa.png' });
    assert.equal(bin.background.k.versions.length, 1);
    assert.throws(() => addVersion(bin, 'background', 'k', { file: '../etc/passwd' }), AssetBinError);
    assert.throws(() => addVersion(bin, 'background', 'k', { file: 'assets/../../x.png' }), AssetBinError);
    addVersion(bin, 'background', 'k', { file: 'assets/bg-pickedpicked.png' }, { pick: true });
    for (let n = 0; n < 15; n++) addVersion(bin, 'background', 'k', { file: `assets/bg-${String(n).padStart(12, '0')}.png` });
    assert.equal(bin.background.k.versions.length, 12);
    assert.ok(bin.background.k.versions.some(v => v.file === 'assets/bg-pickedpicked.png'), 'the pick is never dropped');
  });

  it('only listed versions can be picked; null goes back to automatic', () => {
    const bin = {};
    addVersion(bin, 'voice', 'k', { file: 'assets/tts-bbbbbbbbbbbb.wav', engine: 'kokoro' });
    assert.throws(() => setPick(bin, 'voice', 'k', 'assets/tts-elsewhere00.wav'), AssetBinError);
    setPick(bin, 'voice', 'k', 'assets/tts-bbbbbbbbbbbb.wav');
    assert.equal(bin.voice.k.pick, 'assets/tts-bbbbbbbbbbbb.wav');
    setPick(bin, 'voice', 'k', null);
    assert.equal(bin.voice.k.pick, null);
  });

  it('picker: the pipeline gets the picked file — voice only for the same engine, never a missing file', () => {
    const p = plan();
    const bin = {};
    const keys = binKeys(p, 1);
    addVersion(bin, 'background', keys.background, { file: 'assets/bg-aaaaaaaaaaaa-1234abcd.png', source: 'regenerated' }, { pick: true });
    addVersion(bin, 'voice', keys.voice, { file: 'assets/tts-bbbbbbbbbbbb-5678abcd.wav', source: 'regenerated', engine: 'voxcpm' }, { pick: true });
    const pick = picker(bin, p, dir);
    assert.equal(pick('background', 1), 'assets/bg-aaaaaaaaaaaa-1234abcd.png');
    assert.equal(pick('voice', 1, { engine: 'voxcpm' }), 'assets/tts-bbbbbbbbbbbb-5678abcd.wav');
    assert.equal(pick('voice', 1, { engine: 'kokoro' }), null, 'a VoxCPM take is not mixed into a Kokoro video');
    assert.equal(pick('background', 0), null);
    addVersion(bin, 'presenter', binKeys(p, 2).presenter, { file: 'assets/presenter-gone00000000.mp4' }, { pick: true });
    assert.equal(pick('presenter', 2), null, 'deleted file → generate as usual');
    p.scenes[1].image_prompt = 'something else';
    assert.equal(picker(bin, p, dir)('background', 1), null, 'pick stops applying when the prompt changes');
  });

  it('recordUsed + sceneBins: the render output shows as the current version until something is picked', () => {
    const p = plan();
    const bin = {};
    recordUsed(bin, p, [{}, { imageFile: 'assets/bg-aaaaaaaaaaaa.png', ttsFile: 'assets/tts-bbbbbbbbbbbb.wav' }, { clipFile: 'assets/presenter-cccccccccccc.mp4' }, {}], { engine: 'kokoro' });
    let view = sceneBins(bin, p, dir);
    assert.equal(view[0].background, null);
    assert.equal(view[1].background.current, 'assets/bg-aaaaaaaaaaaa.png');
    assert.equal(view[1].voice.versions[0].engine, 'kokoro');
    assert.equal(view[2].presenter.current, 'assets/presenter-cccccccccccc.mp4');
    addVersion(bin, 'background', binKeys(p, 1).background, { file: 'assets/bg-aaaaaaaaaaaa-1234abcd.png', source: 'upload' }, { pick: true });
    view = sceneBins(bin, p, dir);
    assert.equal(view[1].background.current, 'assets/bg-aaaaaaaaaaaa-1234abcd.png');
    assert.equal(view[1].background.versions.length, 2);
  });
});
