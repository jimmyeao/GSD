/**
 * One-scene media regeneration for the Video Studio asset bin (Phase 3):
 * a new background (Krea 2), presenter clip (LTX-2.3, new seed) or voice
 * take (VoxCPM2), or an uploaded replacement background. Each returns the
 * version to file in the bin ({kind, key, file, source, engine?}); the
 * caller files it and makes it the pick. GPU work goes through the render
 * queue (gpu.comfy) so it batches with full renders.
 */

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { config } from '../../config.js';
import { generateImage } from '../comfyClient.js';
import { voxcpmAvailable, voxcpmSpeak, voxcpmUnload } from '../../services/voxcpmClient.js';
import { remoteWorkerFor, resolveNeeds, workerModels } from '../../comfyWorkers.js';
import { TALKING_HEAD_NEEDS } from '../talkingHeadClient.js';
import { BACKGROUND_SUFFIX, fetchComfyOutput, voicePhase, presenterPhase, pickVoice, assetKey } from './assets.js';
import { loadLexicon, lexiconFor, applyPronunciations } from './pronounce.js';
import { binKeys } from './assetBin.js';
import { validateImages } from './pipeline.js';

export class RegenerateError extends Error {}
const fail = (msg) => { throw new RegenerateError(msg); };
const short = (buf) => createHash('sha1').update(buf).digest('hex').slice(0, 8);
const EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };

/** What scene i can regenerate (for the page's buttons and request validation). */
export function regenerable(plan, i, { portraitFile } = {}) {
  const keys = binKeys(plan, i);
  return {
    background: !!keys.background,
    presenter: !!keys.presenter && !!portraitFile,
    voice: !!keys.voice,
  };
}

async function newBackground(dir, plan, i, { gpu, onProgress, endpoint, generate }) {
  const prompt = `${plan.scenes[i].image_prompt}${BACKGROUND_SUFFIX}`;
  return gpu.comfy(async (ensureLocal) => {
    await ensureLocal();
    onProgress(`New background for scene ${i + 1} (Krea 2)…`);
    const buf = await fetchComfyOutput(endpoint, await generate(endpoint, prompt, '', 600_000, 'krea2', 'landscape'));
    const file = `assets/bg-${assetKey(prompt)}-${short(buf)}.png`;
    writeFileSync(join(dir, file), buf);
    return { file, source: 'regenerated' };
  });
}

async function newPresenterClip(dir, plan, ctx, i, { gpu, onProgress, voice, portraitFile, endpoint, pick }) {
  // Clip length comes from the line's voice read (cached from the animatic/render).
  const { assets, voiceRefFile } = await voicePhase(dir, plan, { voice, images: ctx.images ?? [], onProgress, pick });
  const seed = Math.floor(Math.random() * 2 ** 31);
  const on = (ep, ckpt, workerName) => presenterPhase(dir, plan, assets, { endpoint: ep, ckpt, workerName, portraitFile, voiceRefFile, seed, onProgress, only: [i] });
  // The laptop GPU when it has the models (no LLM pause), else the local one.
  const remote = await remoteWorkerFor(TALKING_HEAD_NEEDS);
  let failed = [i];
  if (remote) {
    const ckpt = resolveNeeds(TALKING_HEAD_NEEDS, await workerModels(remote.endpoint))[0];
    failed = await on(remote.endpoint, ckpt, remote.name).catch(() => [i]);
  }
  if (failed.length) failed = await gpu.comfy(async (ensureLocal) => { await ensureLocal(); return on(endpoint, undefined, 'local'); });
  if (failed.length) fail(`the presenter clip for scene ${i + 1} failed — see the progress log`);
  return { file: assets[i].clipFile, source: 'regenerated' };
}

async function newVoiceTake(dir, plan, i, { voice, onProgress, speak = voxcpmSpeak, available = voxcpmAvailable, unload = voxcpmUnload }) {
  const chosen = voice || pickVoice(plan.presenter);
  if (!(await available(chosen))) fail('New voice takes need VoxCPM2 on the laptop GPU, which isn\'t reachable right now (Kokoro reads a line the same way every time — reword it instead).');
  const spoken = applyPronunciations(plan.scenes[i].speech, lexiconFor(loadLexicon(plan.pronunciations), 'tts'));
  onProgress(`New voice take for scene ${i + 1} (VoxCPM2 · ${chosen})…`);
  try {
    const buf = await speak(spoken, chosen);
    const file = `assets/tts-${assetKey('voxcpm', chosen, spoken)}-${short(buf)}.wav`;
    writeFileSync(join(dir, file), buf);
    return { file, source: 'regenerated', engine: 'voxcpm' };
  } finally {
    await unload();
  }
}

/**
 * @param {'background'|'presenter'|'voice'} kind
 * @param {object} o  { gpu (render queue), voice, portraitFile, ctx, pick (assetBin.picker), onProgress } (+ injectable clients for tests)
 * @returns {Promise<{kind, key, file, source, engine?}>}
 */
export async function regenerateAsset(dir, plan, i, kind, { gpu, voice, portraitFile, ctx = {}, pick = () => null, onProgress = () => {}, endpoint = config.models.comfyui.endpoint, generate = generateImage, voiceClient = {} } = {}) {
  if (!plan.scenes[i]) fail(`no scene ${i + 1}`);
  const can = regenerable(plan, i, { portraitFile });
  if (!can[kind]) {
    fail(kind === 'presenter' && binKeys(plan, i).presenter ? 'The presenter needs a portrait first — render the video once, then regenerate single clips.' : `Scene ${i + 1} has no ${kind} to regenerate.`);
  }
  const key = binKeys(plan, i, voice)[kind];
  const v = kind === 'background' ? await newBackground(dir, plan, i, { gpu, onProgress, endpoint, generate })
    : kind === 'presenter' ? await newPresenterClip(dir, plan, ctx, i, { gpu, onProgress, voice, portraitFile, endpoint, pick })
      : await newVoiceTake(dir, plan, i, { voice, onProgress, ...voiceClient });
  return { kind, key, ...v };
}

/** An uploaded image as scene i's background ({name, dataUrl}, same limits as chat attachments). */
export function uploadBackground(dir, plan, i, image) {
  if (!plan.scenes[i]) fail(`no scene ${i + 1}`);
  const key = binKeys(plan, i).background;
  if (!key) fail(`Scene ${i + 1} doesn't use a generated background (title/outro, presenter and screenshot scenes don't).`);
  const { list, error } = validateImages([image]);
  if (error) fail(error);
  const mime = /^data:(image\/[a-z]+);/.exec(list[0].dataUrl)[1];
  const buf = Buffer.from(list[0].dataUrl.split(',')[1], 'base64');
  const file = `assets/upload-${createHash('sha1').update(buf).digest('hex').slice(0, 12)}.${EXT[mime]}`;
  writeFileSync(join(dir, file), buf);
  return { kind: 'background', key, file, source: 'upload' };
}
