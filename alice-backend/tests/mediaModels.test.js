import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { friendlyName, comfyModelFiles, mediaAgentModels, _resetDiskCache } from '../src/services/mediaModels.js';
import { VIDEO_MODEL_FILES } from '../src/agents/videoClient.js';
import { ACE_STEP_UNET, STABLE_AUDIO_CKPT } from '../src/agents/musicClient.js';

const FILES = {
  unet: ['acestep_v1.5_xl_turbo_bf16.safetensors', 'ernie-image-turbo.safetensors', 'flux2_dev_fp8mixed.safetensors', 'krea2_turbo_bf16.safetensors'],
  checkpoints: ['ltx-2.3-22b-dev.safetensors', 'stable_audio_3_medium.safetensors'],
};
const NONE = { auto: null, flux2: null, krea2: null };

describe('mediaModels — ComfyUI model names come from the files, not labels', () => {
  it('derives readable names, including versions it has never seen', () => {
    const cases = {
      'ltx-2.5-22b-distilled-transformer-comfy-int8-convrot.safetensors': 'LTX-2.5',
      'ltx-3.0-30b-distilled.safetensors': 'LTX-3.0',
      'minimax_h3_fl2va_pruned_int8_convrot.safetensors': 'MiniMax H3',
      'minimax_h4_fl2va.safetensors': 'MiniMax H4',
      'acestep_v1.5_xl_turbo_bf16.safetensors': 'ACE-Step 1.5 XL Turbo',
      'stable_audio_3_medium.safetensors': 'Stable Audio 3 Medium',
      'flux2_dev_fp8mixed.safetensors': 'Flux.2 Dev',
      'krea2_turbo_bf16.safetensors': 'Krea 2 Turbo',
      'ernie-image-turbo.safetensors': 'ERNIE Image Turbo',
      'wan2.2_s2v_14B_fp8_scaled.safetensors': 'Wan2.2 S2V',
      'v1-5-pruned-emaonly-fp16.safetensors': 'SD 1.5',
      'brand_new_model_v3_fp8_scaled.safetensors': 'brand new model v3',
    };
    for (const [file, name] of Object.entries(cases)) assert.equal(friendlyName(file), name, file);
    assert.equal(friendlyName(null), null);
  });

  it('names each media agent from the files its workflow loads', () => {
    const m = mediaAgentModels({ name: 'Qwen4-35B-A3B-NVFP4' }, { files: FILES, detected: NONE });
    assert.equal(m.VideoAgent.options.h3.id, VIDEO_MODEL_FILES.h3);
    assert.equal(m.VideoAgent.options.ltx.id, VIDEO_MODEL_FILES.ltx);
    assert.equal(m.VideoAgent.model, friendlyName(VIDEO_MODEL_FILES.h3), 'default selection is H3');
    assert.equal(m.MusicAgent.id, ACE_STEP_UNET);
    assert.equal(m.SfxAgent.id, STABLE_AUDIO_CKPT);
    assert.match(m.ExplainerAgent.model, /^Qwen4-35B-A3B-NVFP4 \+ LTX-/);
    assert.match(m.ExplainerAgent.detail, /Plans with Qwen4.*Krea 2 Turbo.*Flux\.2 Dev.*Wan2\.2 S2V/);
  });

  it('image models follow what is installed, and prefer what comfyClient actually detected', () => {
    const disk = mediaAgentModels(null, { files: FILES, detected: NONE }).ImageAgent;
    assert.deepEqual(disk.options.auto, { model: 'ERNIE Image Turbo', id: 'ernie-image-turbo.safetensors' });
    assert.equal(disk.options.flux2.model, 'Flux.2 Dev');

    const swapped = { unet: ['krea3_turbo_bf16.safetensors'], checkpoints: ['v1-5-pruned-emaonly-fp16.safetensors'] };
    const after = mediaAgentModels(null, { files: swapped, detected: NONE }).ImageAgent.options;
    assert.equal(after.auto.model, 'SD 1.5', 'no ERNIE file -> SD checkpoint, as comfyClient would pick');
    assert.equal(after.flux2.model, 'Not installed');

    const live = mediaAgentModels(null, { files: FILES, detected: { auto: 'ernie-image-turbo-v2.safetensors', flux2: null, krea2: null } });
    assert.equal(live.ImageAgent.options.auto.id, 'ernie-image-turbo-v2.safetensors');
    assert.equal(mediaAgentModels(null, { files: FILES, detected: NONE }).ExplainerAgent.model.split(' + ')[0], 'LLM unavailable');
  });

  it('reads ComfyUI model folders (skipping placeholders) and caches them for a minute', () => {
    _resetDiskCache();
    let t = 0, reads = 0;
    const list = dir => { reads++; return dir.endsWith('checkpoints') ? ['put_checkpoints_here', 'b.safetensors'] : dir.endsWith('unet') ? [] : ['a.safetensors']; };
    const files = comfyModelFiles({ dir: '/c', now: () => t, list });
    assert.deepEqual(files, { unet: ['a.safetensors'], checkpoints: ['b.safetensors'] });
    t += 30_000; comfyModelFiles({ dir: '/c', now: () => t, list }); assert.equal(reads, 3);
    t += 31_000; comfyModelFiles({ dir: '/c', now: () => t, list }); assert.equal(reads, 6);
    _resetDiskCache();
  });
});
