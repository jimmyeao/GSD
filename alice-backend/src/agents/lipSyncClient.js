/**
 * Audio-driven presenter clips: Wan2.2 S2V (speech-to-video) in ComfyUI.
 *
 * Unlike LTX-2.3 ID-LoRA (talkingHeadClient.js), which says the line in a
 * voice of its own, S2V animates the portrait to a SUPPLIED recording, so
 * presenter scenes keep the narrator's exact voice. The supplied audio is
 * muxed back into the output unchanged.
 *
 * Settings are the ones the user approved for lip sync on the GRACE video
 * (2026-11-11): fp8 14B model, 20 steps, CFG 4, no frame dropped at the
 * start (dropping frames shifted the video against the audio).
 */

import { uploadMediaToComfy, queueWorkflow, pollForVideo } from './videoClient.js';

export const S2V_FPS = 16;
export const S2V_FILES = {
  unet: 'wan2.2_s2v_14B_fp8_scaled.safetensors',
  clip: 'umt5_xxl_fp8_e4m3fn_scaled.safetensors',
  vae: 'wan_2.1_vae.safetensors',
  audio: 'wav2vec2_large_english_fp16.safetensors',
};
const NEGATIVE = 'blurry, static, overexposed, low quality, jpeg artifacts, deformed face, extra fingers, bad hands, mouth closed while speaking, subtitles, text, watermark, camera movement, zoom';

/** S2V frame count for `seconds` of audio (4n+1 frames, as the model needs). */
export const s2vFrames = (seconds) => Math.ceil((seconds * S2V_FPS) / 4) * 4 + 1;

export function buildS2VWorkflow(prompt, imageName, audioName, { seconds, width = 832, height = 480, seed = 7, steps = 20, cfg = 4 }) {
  return {
    1: { class_type: 'UNETLoader', inputs: { unet_name: S2V_FILES.unet, weight_dtype: 'default' } },
    2: { class_type: 'CLIPLoader', inputs: { clip_name: S2V_FILES.clip, type: 'wan', device: 'default' } },
    3: { class_type: 'VAELoader', inputs: { vae_name: S2V_FILES.vae } },
    4: { class_type: 'AudioEncoderLoader', inputs: { audio_encoder_name: S2V_FILES.audio } },
    5: { class_type: 'LoadAudio', inputs: { audio: audioName } },
    6: { class_type: 'AudioEncoderEncode', inputs: { audio_encoder: ['4', 0], audio: ['5', 0] } },
    7: { class_type: 'LoadImage', inputs: { image: imageName } },
    8: { class_type: 'CLIPTextEncode', inputs: { text: prompt, clip: ['2', 0] } },
    9: { class_type: 'CLIPTextEncode', inputs: { text: NEGATIVE, clip: ['2', 0] } },
    10: { class_type: 'ModelSamplingSD3', inputs: { model: ['1', 0], shift: 8 } },
    11: {
      class_type: 'WanSoundImageToVideo',
      inputs: { positive: ['8', 0], negative: ['9', 0], vae: ['3', 0], width, height, length: s2vFrames(seconds), batch_size: 1, audio_encoder_output: ['6', 0], ref_image: ['7', 0] },
    },
    12: { class_type: 'KSampler', inputs: { model: ['10', 0], seed, steps, cfg, sampler_name: 'uni_pc', scheduler: 'simple', positive: ['11', 0], negative: ['11', 1], latent_image: ['11', 2], denoise: 1 } },
    13: { class_type: 'VAEDecode', inputs: { samples: ['12', 0], vae: ['3', 0] } },
    14: { class_type: 'CreateVideo', inputs: { images: ['13', 0], fps: S2V_FPS, audio: ['5', 0] } },
    15: { class_type: 'SaveVideo', inputs: { video: ['14', 0], filename_prefix: 'alice_lipsync', format: 'auto', codec: 'auto' } },
  };
}

/**
 * One lip-synced presenter clip.
 * @param {object} o  portrait {name,dataUrl}, audio {name,dataUrl} (WAV), prompt, seconds (audio length), width, height, seed, timeoutMs, onProgress
 * @returns {Promise<{filename, subfolder, type}>}
 */
export async function generateLipSync(endpoint, { portrait, audio, prompt, seconds, width, height, seed, timeoutMs = 2_400_000, onProgress }) {
  const imageName = await uploadMediaToComfy(endpoint, portrait.dataUrl, portrait.name);
  const audioName = await uploadMediaToComfy(endpoint, audio.dataUrl, audio.name);
  const workflow = buildS2VWorkflow(prompt, imageName, audioName, { seconds, width, height, ...(seed !== undefined ? { seed } : {}) });
  const clientId = `alice-lipsync-${Date.now()}`;
  const promptId = await queueWorkflow(endpoint, workflow, clientId);
  console.log(`[lipSync] queued: ${promptId} (${seconds.toFixed(1)}s, ${s2vFrames(seconds)} frames)`);
  return pollForVideo(endpoint, clientId, promptId, timeoutMs, onProgress);
}
