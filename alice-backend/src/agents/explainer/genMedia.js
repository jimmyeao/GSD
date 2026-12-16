/**
 * Generated footage for the "generated" scene kind (visuals/generated.js):
 *
 *   still  Flux.2 Dev reference edit with the presenter's portrait (so the
 *          founder keeps his face from shot to shot), or plain Krea 2 for
 *          shots without him.
 *   clip   LTX image-to-video from that still (1920x1080 @ 24 fps, with the
 *          model's own sound, used as low ambience under the voiceover).
 *
 * Every file is content-addressed, so re-running a storyboard or render
 * reuses what exists; `take` (0-9) asks for a fresh still.
 */

import { existsSync, readFileSync, writeFileSync, unlinkSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from '../../config.js';
import { generateImage, generateImageEdit } from '../comfyClient.js';
import { uploadMediaToComfy, generateLTXI2V } from '../videoClient.js';
import { assetKey, fetchComfyOutput, portraitPrompt } from './assets.js';
import { transcribe } from './hyperframesCli.js';

const DATA_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'data');
export const STILL_SIZE = { width: 1344, height: 768 };
export const CLIP_PAD = 0.4; // seconds of footage past the scene's end (transitions overlap it)
const MAX_CLIP = 15;
// LTX makes its own soundtrack and, unprompted, fills it with mumbled made-up
// speech — under the voiceover that sounds like the narrator's voice changing.
const NO_VOICES = 'Sound: only the natural ambient sound of the place; nobody speaks, no voices, no dialogue, no singing, no music.';
const SPEECH_WORDS = 4; // whisper hears "Thank you." in plain applause — fewer words than this is noise
// A split-screen half shows only the centre of the frame.
const HALF = ' Framed for one half of a split screen: the subject in the centre third, nothing important near the left or right edges.';
const NO_TEXT = 'No text, no letters, no captions, no logos, no watermark; plain unbranded laptops, phones and screens; no readable writing anywhere.';

/** The full image prompt for a shot (the video's look is appended so every shot matches). */
export function stillPrompt(spec, plan) {
  const cast = plan?.presenter ?? plan?.cast;
  const her = cast?.gender === 'female';
  const who = spec.cast && cast?.description ? ` The ${her ? 'woman' : 'man'} is the person in the reference photo — keep ${her ? 'her' : 'his'} face, hair, glasses and clothes exactly.` : '';
  const look = plan?.look ? ` Look: ${plan.look}.` : '';
  return `Cinematic documentary film still, 16:9. ${spec.shot}.${who}${look}${spec.half ? HALF : ''} Natural skin, real light, anamorphic lens, shallow depth of field, subtle film grain. ${NO_TEXT}`;
}

const CAMERA = {
  'push-in': 'The camera slowly pushes in.',
  pan: 'The camera pans slowly sideways.',
  handheld: 'Subtle handheld camera, documentary style.',
  static: 'The camera stays still.',
  orbit: 'The camera slowly arcs around the subject.',
};

/** The motion prompt LTX animates the still with. */
export function motionPrompt(spec) {
  // "Everyone keeps moving" alone made the founder clap along with his own ovation (conv-226).
  const lead = spec.cast ? ' The main character does only what is described above, nothing else.' : '';
  return `${spec.shot}. ${CAMERA[spec.camera] ?? CAMERA['push-in']} Everyone in frame keeps moving naturally for the whole shot — no one freezes.${lead} Realistic motion, cinematic documentary footage.${spec.half ? HALF : ''} ${NO_VOICES} ${NO_TEXT}`;
}

export const stillFile = (spec, plan, portraitFile, seed) =>
  `assets/gen-${assetKey('still', stillPrompt(spec, plan), spec.cast ? portraitFile ?? '' : '', seed ?? 0, spec.take ?? 0)}-still.png`;

export const clipFile = (still, spec, seconds) =>
  `assets/gen-${assetKey('clip', still, motionPrompt(spec), seconds)}.mp4`;

export const clipSeconds = (duration) => Math.min(MAX_CLIP, Math.round(((duration ?? 6) + CLIP_PAD) * 10) / 10);

const dataUrl = (file, mime) => `data:${mime};base64,${readFileSync(file).toString('base64')}`;

/**
 * The portrait cast stills are drawn from — the picked one, else the same
 * Krea portrait the presenter phase makes (same cache name, so it's shared).
 */
export async function ensurePortrait(dir, plan, { chosen = null, seed, ensureGpu = async () => {}, endpoint = config.models.comfyui.endpoint, onProgress = () => {}, generate = generateImage, fetchOut = fetchComfyOutput } = {}) {
  if (chosen && existsSync(join(dir, chosen))) return chosen;
  const cast = plan?.presenter ?? plan?.cast;
  if (!cast?.description) return null;
  const rel = `assets/portrait-${assetKey(cast.description, seed)}.png`;
  if (existsSync(join(dir, rel))) return rel;
  await ensureGpu();
  onProgress('Founder portrait (the face every shot keeps)…');
  writeFileSync(join(dir, rel), await fetchOut(endpoint, await generate(endpoint, portraitPrompt(cast.description), '', 600_000, 'krea2', 'landscape')));
  return rel;
}

/** Make (or reuse) a shot's still. */
export async function makeStill(dir, spec, plan, { portraitFile, seed, ensureGpu = async () => {}, endpoint = config.models.comfyui.endpoint, deps = {} } = {}) {
  const { edit = generateImageEdit, image = generateImage, upload = uploadMediaToComfy, fetchOut = fetchComfyOutput } = deps;
  const rel = stillFile(spec, plan, portraitFile, seed);
  if (existsSync(join(dir, rel))) return rel;
  await ensureGpu();
  const prompt = stillPrompt(spec, plan);
  let out;
  if (spec.cast && portraitFile && existsSync(join(dir, portraitFile))) {
    const ref = await upload(endpoint, dataUrl(join(dir, portraitFile), 'image/png'), `cast-${portraitFile.split('/').pop()}`);
    out = await edit(endpoint, prompt, [ref], { ...STILL_SIZE, seed: Number(seed ?? 0) + (spec.take ?? 0) });
  } else {
    out = await image(endpoint, prompt, '', 600_000, 'krea2', 'custom', false, STILL_SIZE);
  }
  writeFileSync(join(dir, rel), await fetchOut(endpoint, out));
  return rel;
}

/**
 * Does a clip's own sound contain speech? (whisper, CPU) The answer is cached
 * next to the clip; speech means the clip plays muted (voices: true).
 */
export async function clipVoices(dir, rel, { listen = transcribe } = {}) {
  const note = join(dir, rel.replace(/\.mp4$/, '.voices.json'));
  if (existsSync(note)) {
    try { return !!JSON.parse(readFileSync(note, 'utf8')).voices; } catch { /* re-check */ }
  }
  const work = join(dir, '.work', rel.split('/').pop().replace(/\.mp4$/, ''));
  mkdirSync(work, { recursive: true });
  const words = await listen(work, join(dir, rel)).catch(() => []);
  const voices = words.length >= SPEECH_WORDS;
  writeFileSync(note, JSON.stringify({ voices, heard: words.map(w => w.text).join(' ').slice(0, 300) }));
  return voices;
}

/** Make (or reuse) a shot's clip from its still. */
export async function makeClip(dir, still, spec, duration, { ensureGpu = async () => {}, endpoint = config.models.comfyui.endpoint, onProgress = () => {}, deps = {} } = {}) {
  const { i2v = generateLTXI2V, fetchOut = fetchComfyOutput, listen = transcribe } = deps;
  const seconds = clipSeconds(duration);
  const rel = clipFile(still, spec, seconds);
  if (!existsSync(join(dir, rel))) {
    await ensureGpu();
    const out = await i2v(endpoint, motionPrompt(spec), { name: still.split('/').pop(), dataUrl: dataUrl(join(dir, still), 'image/png') }, 3_600_000, seconds, 1280, 720, onProgress);
    writeFileSync(join(dir, rel), await fetchOut(endpoint, out));
    // The video poller also caches a copy under data/videos — don't let those pile up.
    try { unlinkSync(join(DATA_DIR, 'videos', out.filename)); } catch { /* not cached */ }
  }
  return { clip: rel, clipSeconds: seconds, voices: await clipVoices(dir, rel, { listen }) };
}
