/**
 * Names the ComfyUI models each media agent really loads, for the UI badges.
 *
 * Nothing here is a hand-written label: names are derived from the model
 * files the workflows reference (constants exported by the clients) or detect
 * (the same filename patterns comfyClient.js matches, checked against the
 * ComfyUI models folders). Swap a model file in a client, or install a new
 * one, and the UI follows — no list to keep in sync.
 */
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { IMAGE_MODEL_PATTERNS, detectedImageModels } from '../agents/comfyClient.js';
import { VIDEO_MODEL_FILES } from '../agents/videoClient.js';
import { ACE_STEP_UNET, STABLE_AUDIO_CKPT } from '../agents/musicClient.js';
import { S2V_FILES } from '../agents/lipSyncClient.js';

const DISK_CACHE_MS = 60_000;
const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
const word = (file, re, label) => (re.test(file) ? ` ${label}` : '');

/** Family rules: [match, (match, file) => display name]. Versions come from the filename. */
const FAMILIES = [
  [/ltx[-_]?(\d+(?:\.\d+)*)/i, m => `LTX-${m[1]}`],
  [/minimax[-_]?h(\d+)/i, m => `MiniMax H${m[1]}`],
  [/ace[-_]?step[-_]?v?(\d+(?:\.\d+)*)/i, (m, f) => `ACE-Step ${m[1]}${word(f, /[-_]xl[-_.]/i, 'XL')}${word(f, /turbo/i, 'Turbo')}`],
  [/stable[-_]audio[-_](\d+(?:\.\d+)*)(?:[-_](small|medium|large))?/i, m => `Stable Audio ${m[1]}${m[2] ? ` ${cap(m[2].toLowerCase())}` : ''}`],
  [/flux[-_.]?(\d+)/i, (m, f) => `Flux.${m[1]}${word(f, /dev/i, 'Dev')}${word(f, /schnell/i, 'Schnell')}${word(f, /klein/i, 'Klein')}`],
  [/krea[-_]?(\d+)/i, (m, f) => `Krea ${m[1]}${word(f, /turbo/i, 'Turbo')}`],
  [/ernie/i, (_m, f) => `ERNIE Image${word(f, /turbo/i, 'Turbo')}`],
  [/wan[-_]?(\d+(?:\.\d+)*)/i, (m, f) => `Wan${m[1]}${word(f, /s2v/i, 'S2V')}${word(f, /i2v/i, 'I2V')}`],
  [/^v(\d)-(\d)/i, m => `SD ${m[1]}.${m[2]}`],
  [/hunyuan[-_]?video[-_]?(\d+(?:\.\d+)*)/i, m => `HunyuanVideo ${m[1]}`],
];
// Precision/packaging tokens that say nothing about which model it is.
const NOISE = /^(bf16|fp16|fp32|fp8\w*|fp4\w*|nvfp4|int8|int4|convrot|scaled|pruned|comfy|emaonly|mixed|safetensors|gguf|ckpt)$/i;

/** "ltx-2.5-22b-distilled-…-int8-convrot.safetensors" -> "LTX-2.5". */
export function friendlyName(file) {
  if (!file) return null;
  const base = String(file).split('/').pop();
  for (const [re, name] of FAMILIES) {
    const m = base.match(re);
    if (m) return name(m, base);
  }
  return base.replace(/\.(safetensors|gguf|ckpt|pth|bin)$/i, '')
    .split(/[-_\s]+/).filter(t => t && !NOISE.test(t)).join(' ') || base;
}

let disk = { at: 0, files: null };

/** Model files ComfyUI can load, read from its models folders (cached). */
export function comfyModelFiles({ dir = process.env.COMFYUI_DIR ?? '/home/jimmy/ComfyUI', now = Date.now, list = readdirSync } = {}) {
  if (disk.files && now() - disk.at < DISK_CACHE_MS) return disk.files;
  const read = sub => { try { return list(join(dir, 'models', sub)).filter(f => !f.startsWith('put_')).sort(); } catch { return []; } };
  disk = { at: now(), files: { unet: [...read('diffusion_models'), ...read('unet')].sort(), checkpoints: read('checkpoints') } };
  return disk.files;
}

const entry = file => (file ? { model: friendlyName(file), id: file } : { model: 'Not installed', id: null });

/** Same choice comfyClient makes: what it detected, else the file its pattern would pick. */
function imageOptions(files, detected) {
  const find = re => files.unet.find(f => re.test(f)) ?? null;
  return {
    auto: entry(detected.auto ?? find(IMAGE_MODEL_PATTERNS.ernie) ?? files.checkpoints[0] ?? null),
    flux2: entry(detected.flux2 ?? find(IMAGE_MODEL_PATTERNS.flux2)),
    krea2: entry(detected.krea2 ?? find(IMAGE_MODEL_PATTERNS.krea2)),
  };
}

const opt = (options, key) => ({ ...options[key] });

/**
 * Display info for every ComfyUI-backed agent. `planner` is the LLM the
 * explainer plans and writes with ({name}|null from agentModels).
 */
export function mediaAgentModels(planner, { files = comfyModelFiles(), detected = detectedImageModels() } = {}) {
  const image = imageOptions(files, detected);
  const video = { h3: entry(VIDEO_MODEL_FILES.h3), ltx: entry(VIDEO_MODEL_FILES.ltx) };
  const base = { slot: 'comfyui', backend: 'ComfyUI' };
  const footage = video.ltx.model, stills = image.krea2.model, lipSync = friendlyName(S2V_FILES.unet);
  const plannerName = planner?.name ?? 'LLM unavailable';
  return {
    ImageAgent: { ...base, ...opt(image, 'auto'), options: image, selected: 'auto' },
    VideoAgent: { ...base, ...opt(video, 'h3'), options: video, selected: 'h3' },
    MusicAgent: { ...base, ...entry(ACE_STEP_UNET) },
    SfxAgent: { ...base, ...entry(STABLE_AUDIO_CKPT) },
    ExplainerAgent: {
      ...base,
      model: `${plannerName} + ${footage}`,
      id: null,
      detail: `Plans with ${plannerName}; stills ${stills} / ${image.flux2.model}; footage ${footage}; lip sync ${lipSync}; voice VoxCPM`,
    },
  };
}

export function _resetDiskCache() { disk = { at: 0, files: null }; }
