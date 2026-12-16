/**
 * Media generation for the explainer pipeline, using Alice's own models:
 *   voice      VoxCPM2 cloned voice (voxcpm-tts service, Kokoro fallback) —
 *              narration + a ~5s voice sample the presenter clips clone
 *   portrait   Krea 2 — one presenter image (or the one picked in the
 *              Video Studio from generated options), reused for every clip
 *   images     Krea 2 — narrated-scene backgrounds (skipped for scenes
 *              showing an attached screenshot)
 *   presenter  Wan2.2 S2V — talking-head clips lip-synced to the scene's
 *              narration (lipSync.js); EXPLAINER_PRESENTER_ENGINE=ltx uses
 *              LTX-2.3 ID-LoRA instead (speaks in a clone of the voice sample)
 *   music      ACE-Step 1.5 — instrumental bed sized to the final timeline
 *   sfx        Stable Audio 3 — transition sounds
 *
 * Every output is named by a hash of its inputs (assets/<kind>-<hash>.ext)
 * and reused if it already exists, so storyboard revisions and re-renders
 * only regenerate what actually changed.
 *
 * Split into phases because the LLM and ComfyUI can't run at once on this
 * box (comfyManager stops vllm-laguna for ComfyUI jobs):
 *   voicePhase()  — no GPU; also all the storyboard animatic needs
 *   comfyPhase()  — one ComfyUI session, ordered to minimise model swaps
 * Every generation is best-effort: a failed presenter clip demotes its
 * scene to narrated (its Kokoro read already exists), a failed image falls
 * back to a gradient background, missing music/sfx are simply omitted.
 */

import { writeFileSync, readFileSync, existsSync, unlinkSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { textToSpeech } from '../../services/ttsService.js';
import { voxcpmAvailable, voxcpmSpeak, voxcpmUnload, voxcpmStyle, voxcpmWarm } from '../../services/voxcpmClient.js';
import { generateImage } from '../comfyClient.js';
import { generateTalkingHead } from '../talkingHeadClient.js';
import { lipSyncClip } from './lipSync.js';
import { generateMusic, generateSfx } from '../musicClient.js';
import { probeDuration, transcribe } from './hyperframesCli.js';
import { loadLexicon, lexiconFor, applyPronunciations, wordsToCheck, mispronunciation } from './pronounce.js';

const DATA_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'data');
const VOICE_SAMPLE_TEXT = 'This is a short sample of my natural speaking voice, recorded for reference.';
const MAX_CLIP_SECONDS = 12;
// Krea 2 happily renders fake UI, gibberish text and real brand logos when a
// prompt mentions dashboards/apps — fatal behind on-screen text. Backgrounds
// are atmosphere only.
export const BACKGROUND_SUFFIX = ', atmospheric background photograph, soft focus, shallow depth of field, no text, no letters, no numbers, no logos, no user interface, no screens';
const PRESENTER_SOUNDS = 'Clear, warm, confident voice, moderate volume, close to the microphone. Quiet room tone.';

/** Kokoro voice for the presenter/narrator when the caller didn't pick one. */
export function pickVoice(presenter) {
  if (presenter?.gender) return presenter.gender === 'male' ? 'bm_george' : 'bf_alice';
  const d = typeof presenter === 'string' ? presenter : (presenter?.description ?? '');
  return /\b(man|male|he|his|him|guy|gentleman|father|boy)\b/i.test(d) ? 'bm_george' : 'bf_alice';
}

/** Presenter clip length from the Kokoro read of the same line (+ breathing room). */
export function clipSecondsFor(ttsSeconds) {
  return Math.min(MAX_CLIP_SECONDS, Math.max(3, Math.round((ttsSeconds + 1.0) * 10) / 10));
}

export function portraitPrompt(description) {
  return `${description}, looking directly at the camera with a warm, friendly expression, medium close-up from the chest up, centered, soft studio lighting, shallow depth of field, photorealistic`;
}

export function presenterVisual(description) {
  return `A static medium close-up of ${description}. They look directly at the camera and speak clearly and warmly, their mouth moving naturally with the words, with small natural head movements and an occasional light hand gesture at chest height. The camera stays completely still.`;
}

export const assetKey = (...parts) => createHash('sha1').update(JSON.stringify(parts)).digest('hex').slice(0, 12);
/** Where a narrated scene's generated background is cached (by prompt). */
export const backgroundFile = (imagePrompt) => `assets/bg-${assetKey(`${imagePrompt}${BACKGROUND_SUFFIX}`)}.png`;
/** The video's one backdrop image (plan.world.prompt, continuity.js), or null for the style's ambient look. */
export const worldImageFile = (plan) => (plan.world?.prompt ? `assets/world-${assetKey(`${plan.world.prompt}${BACKGROUND_SUFFIX}`)}.png` : null);
const dataUrl = (buf, mime) => `data:${mime};base64,${buf.toString('base64')}`;

export async function fetchComfyOutput(endpoint, out) {
  const url = `${endpoint}/view?filename=${encodeURIComponent(out.filename)}&subfolder=${encodeURIComponent(out.subfolder ?? '')}&type=${encodeURIComponent(out.type ?? 'output')}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(120_000) });
  if (!res.ok) throw new Error(`ComfyUI /view ${res.status} for ${out.filename}`);
  return Buffer.from(await res.arrayBuffer());
}

/** The video/audio pollers also cache a copy under data/ — don't let those pile up. */
function dropCache(kind, filename) {
  try { unlinkSync(join(DATA_DIR, kind, filename)); } catch { /* not cached */ }
}

/**
 * Phase 1 (no GPU): Kokoro for every spoken line + the voice sample, and
 * attached-media wiring. Returns per-scene assets:
 *   { ttsFile, ttsDur, voiceFile?, voiceDur?, clipSeconds?, mediaFile? }
 */
export async function voicePhase(dir, plan, { voice, images = [], onProgress = () => {}, engine: forced, pick = () => null, style: styleFn = voxcpmStyle, warm: warmFn = voxcpmWarm } = {}) {
  const chosen = voice || pickVoice(plan.presenter ?? plan.cast);
  // One engine per video (never a mix of voices): VoxCPM2 (local service)
  // when it's reachable and has this voice cloned, else Kokoro.
  const engine = forced ?? ((await voxcpmAvailable(chosen)) ? 'voxcpm' : 'kokoro');
  // VoxCPM delivery style (refs/<voice>.style): part of the cache key, so a new style re-records.
  const style = engine === 'voxcpm' ? await styleFn(chosen) : '';
  const vkey = (...parts) => (style ? assetKey(engine, chosen, ...parts, `style:${style}`) : assetKey(engine, chosen, ...parts));
  // VoxCPM2: wait for its model load (minutes under memory pressure) before the
  // first line that needs recording, rather than timing out into Kokoro.
  let warm = null;
  const speak = engine === 'voxcpm'
    ? async (text) => { await (warm ??= warmFn(chosen, { onProgress })); return voxcpmSpeak(text, chosen); }
    : (text) => textToSpeech(text, { voice: chosen });
  // Both engines read the Kokoro-style respellings correctly (verified by ear).
  const lexicon = loadLexicon(plan.pronunciations);
  const ttsLex = lexiconFor(lexicon, 'tts');
  const presenterLex = lexiconFor(lexicon, 'presenter');
  const assets = plan.scenes.map(() => ({}));
  onProgress(`Recording voiceover (${engine === 'voxcpm' ? `VoxCPM2 · ${chosen} clone` : `Kokoro · ${chosen}`})…`);
  try {
    for (const [i, scene] of plan.scenes.entries()) {
      const a = assets[i];
      const media = scene.media ? images.find(img => img.id === scene.media) : null;
      if (media) a.mediaFile = media.file;
      // Site demo-video clip: the scene plays that range of real footage.
      if (media?.kind === 'video') a.mediaVideo = { start: media.start, end: media.end, total: media.videoDuration, poster: media.poster, endFrame: media.endFrame };
      if (!scene.speech) continue;
      // Audio uses the respelled line; captions/on-screen text keep scene.speech.
      a.spoken = applyPronunciations(scene.speech, ttsLex);
      if (scene.type === 'presenter') a.presenterSpoken = applyPronunciations(scene.speech, presenterLex);
      // Kokoro keys stay as before, so existing projects keep their cache.
      const key = engine === 'kokoro' ? assetKey(chosen, a.spoken) : vkey(a.spoken);
      // A take picked in the Studio asset bin (same line, voice and engine) wins.
      const picked = pick('voice', i, { voice: chosen, engine });
      const rel = picked ?? `assets/tts-${key}.wav`;
      if (!picked && !existsSync(join(dir, rel))) {
        // VoxCPM2 varies take to take; lines with a lexicon word are checked by ear-proxy.
        const checks = engine === 'voxcpm' ? wordsToCheck(scene.speech, lexicon) : [];
        // Re-takes cycle through the lexicon's alternative respellings.
        const takeText = (take) => (take === 1 ? a.spoken : applyPronunciations(scene.speech, lexiconFor(lexicon, 'tts', take - 1)));
        writeFileSync(join(dir, rel), await speakChecked(dir, (take) => speak(takeText(take)), checks, `scene ${i + 1}`, onProgress));
      }
      a.ttsFile = rel;
      a.ttsDur = await probeDuration(join(dir, rel));
      if (scene.type === 'presenter') a.clipSeconds = clipSecondsFor(a.ttsDur);
      else { a.voiceFile = rel; a.voiceDur = a.ttsDur; }
    }
    limitVideoClips(assets, images);
    let voiceRefFile = null;
    if (plan.scenes.some(s => s.type === 'presenter')) {
      // The presenter's LTX clips clone THIS sample, so it uses the same engine.
      voiceRefFile = `assets/voiceref-${engine === 'kokoro' ? assetKey(chosen) : vkey()}.wav`;
      if (!existsSync(join(dir, voiceRefFile))) writeFileSync(join(dir, voiceRefFile), await speak(VOICE_SAMPLE_TEXT));
    }
    return { assets, voice: chosen, voiceRefFile, engine };
  } catch (err) {
    if (engine !== 'voxcpm') throw err;
    onProgress(`⚠ VoxCPM2 failed (${err.message}) — re-recording every line with Kokoro so the voice stays consistent`);
    return voicePhase(dir, plan, { voice, images, onProgress, engine: 'kokoro', pick });
  } finally {
    // Free VoxCPM2's memory before any ComfyUI work.
    if (engine === 'voxcpm') await voxcpmUnload();
  }
}

/** Demote a presenter scene to narrated, reusing its Kokoro read. */
function demote(plan, assets, i) {
  plan.scenes[i].type = 'narrated';
  assets[i].voiceFile = assets[i].ttsFile;
  assets[i].voiceDur = assets[i].ttsDur;
  delete assets[i].clipFile;
}

// A remote worker that hasn't answered for this long is treated as gone
// (its clips are retried locally) rather than waiting out the 30 min timeout.
const WORKER_UNREACHABLE_MS = 180_000;

const MAX_TAKES = 4;
const SAID_RIGHT = 0.15; // mispronunciation() score: verified takes ~0.1, wrong ones ~0.4

/**
 * Record a line; if it contains lexicon words, transcribe each take and
 * re-record (up to MAX_TAKES) until every one of them is heard right,
 * keeping the closest take. Returns the WAV buffer.
 */
export async function speakChecked(dir, speakFn, checks, label, onProgress = () => {}, { transcribeFn = transcribe, maxTakes = MAX_TAKES, ext = 'wav' } = {}) {
  if (!checks.length) return speakFn(1);
  let best = null;
  for (let take = 1; take <= maxTakes; take++) {
    const buf = await speakFn(take);
    const work = join(dir, '.work', `say-${createHash('sha1').update(buf).digest('hex').slice(0, 10)}`);
    mkdirSync(work, { recursive: true });
    writeFileSync(join(work, `take.${ext}`), buf);
    const heard = (await transcribeFn(work, `take.${ext}`)).map(w => w.text);
    const score = Math.max(...checks.map(c => mispronunciation(heard, c)));
    if (!best || score < best.score) best = { buf, score, take };
    if (score <= SAID_RIGHT) break;
    onProgress(`Re-recording ${label}: "${checks.map(c => c.word).join('", "')}" was heard as "${heard.join(' ').slice(0, 80)}"…`);
  }
  if (best.score > SAID_RIGHT) onProgress(`⚠ ${label}: "${checks.map(c => c.word).join('", "')}" still not clear after ${maxTakes} takes — kept the closest`);
  return best.buf;
}

/**
 * A demo-video clip plays on past its own end (see showcase.js) — but not
 * into footage another scene shows: stop at the next clip of the same video
 * used elsewhere, and hold that point's frame. Exported for tests.
 */
export function limitVideoClips(assets, images) {
  const clips = images.filter(m => m.kind === 'video');
  for (const a of assets) {
    if (!a.mediaVideo) continue;
    const { start } = a.mediaVideo;
    const later = assets.filter(o => o !== a && o.mediaFile === a.mediaFile && o.mediaVideo?.start > start).map(o => o.mediaVideo.start);
    const limit = later.length ? Math.min(...later) : (a.mediaVideo.total ?? a.mediaVideo.end);
    const last = clips.filter(c => c.file === a.mediaFile && c.end <= limit + 0.01).sort((x, y) => y.end - x.end)[0];
    a.mediaVideo = { ...a.mediaVideo, limit, ...(last?.endFrame ? { endFrame: last.endFrame } : {}) };
  }
}

/** Generate (or reuse) one ComfyUI output at `rel`. */
async function cached(dir, rel, make) {
  if (existsSync(join(dir, rel))) return rel;
  writeFileSync(join(dir, rel), await make());
  return rel;
}

// 's2v' (default): Wan2.2 S2V lip-synced to the narration — one voice for the whole video.
// 'ltx': LTX-2.3 ID-LoRA, which speaks the line in a clone of the voice sample.
export const PRESENTER_ENGINE = process.env.EXPLAINER_PRESENTER_ENGINE === 'ltx' ? 'ltx' : 's2v';

/**
 * Presenter clips (Wan2.2 S2V, or LTX-2.3 ID-LoRA) on one worker. Mutates assets
 * (clipFile/clipDur). Returns the scene indexes that failed, so the caller
 * can retry them elsewhere (e.g. a remote worker went away mid-batch).
 */
export async function presenterPhase(dir, plan, assets, { endpoint, ckpt, workerName = 'local', portraitFile, voiceRefFile, seed, onProgress = () => {}, only, pick = () => null, engine = PRESENTER_ENGINE }) {
  const failed = [];
  const portrait = { name: `portrait-${seed}.png`, dataUrl: dataUrl(readFileSync(join(dir, portraitFile)), 'image/png') };
  // LTX clones this sample; S2V uses each scene's own voice take instead.
  const voiceRef = engine === 'ltx' ? { name: `voiceref-${seed}.wav`, dataUrl: dataUrl(readFileSync(join(dir, voiceRefFile)), 'audio/wav') } : null;
  const live = (only ?? plan.scenes.map((s, i) => (s.type === 'presenter' ? i : -1))).filter(i => i >= 0 && plan.scenes[i].type === 'presenter');
  const lexicon = loadLexicon(plan.pronunciations);
  for (const [k, i] of live.entries()) {
    const scene = plan.scenes[i];
    // Same cache key on every worker: a clip is a clip, wherever it was made.
    const picked = pick('presenter', i);
    if (picked) {
      onProgress(`Presenter clip ${k + 1}/${live.length} (your picked take)`);
      assets[i].clipFile = picked;
      assets[i].clipDur = await probeDuration(join(dir, picked));
      continue;
    }
    const s2v = engine === 's2v';
    const rel = s2v
      ? `assets/presenter-${assetKey('s2v', assets[i].ttsFile, portraitFile, plan.presenter.description, seed)}.mp4`
      : `assets/presenter-${assetKey(assets[i].presenterSpoken, plan.presenter.description, assets[i].clipSeconds, seed, voiceRefFile)}.mp4`;
    onProgress(existsSync(join(dir, rel)) ? `Presenter clip ${k + 1}/${live.length} (unchanged, reused)` : `Presenter clip ${k + 1}/${live.length} (${assets[i].clipSeconds}s${s2v ? ', lip-synced to the narration' : ''}) on ${workerName}…`);
    try {
      if (s2v) {
        // Driven by the scene's own voice take, so it sounds like every other scene.
        assets[i].clipFile = await lipSyncClip(dir, rel, { portraitFile, ttsFile: assets[i].ttsFile, description: plan.presenter.description, seed, endpoint, onProgress, fetchOutput: fetchComfyOutput });
        assets[i].clipDur = await probeDuration(join(dir, assets[i].clipFile));
        continue;
      }
      // LTX generates the speech itself, so check the brand name here too
      // (one retry with the next seed — each take is ~2 min).
      const checks = wordsToCheck(scene.speech, lexicon);
      assets[i].clipFile = await cached(dir, rel, () => speakChecked(dir, async (take) => {
        const out = await generateTalkingHead(endpoint, {
          portrait, voiceRef, visual: presenterVisual(plan.presenter.description),
          speech: assets[i].presenterSpoken, sounds: PRESENTER_SOUNDS, seconds: assets[i].clipSeconds, seed: seed + take - 1, ckpt,
          ...(workerName !== 'local' ? { unreachableMs: WORKER_UNREACHABLE_MS } : {}),
        });
        const buf = await fetchComfyOutput(endpoint, out);
        dropCache('videos', out.filename);
        return buf;
      }, checks, `presenter clip ${k + 1}`, onProgress, { maxTakes: 2, ext: 'mp4' }));
      assets[i].clipDur = await probeDuration(join(dir, assets[i].clipFile));
    } catch (err) {
      onProgress(`⚠ presenter clip for scene ${i + 1} failed on ${workerName} (${err.message})`);
      failed.push(i);
      // A dead worker would fail every remaining clip slowly — hand them all back now.
      if (err.workerDown) { failed.push(...live.slice(k + 1)); break; }
    }
  }
  return failed;
}

/**
 * Phase 2: everything ComfyUI except (optionally) presenter clips.
 * The local GPU is only started (ensureLocal) if something here actually
 * needs generating — fully cached revisions never pause the LLM.
 * Mutates `assets` (imageFile, clipFile, clipDur, sfxFile) and may demote
 * presenter scenes in `plan`.
 * @param {number} musicSeconds  final timeline length (known before this phase)
 * @param {(portraitFile:string)=>void} onPortrait  called once the portrait exists (remote presenter clips start then)
 * @param {boolean} presenters  also make presenter clips here (local GPU)
 * @param {string} portraitFile  the portrait picked in the Video Studio (else one is generated)
 * @returns {{musicFile?: string, portraitFile?: string, warnings: string[]}}
 */
export async function comfyPhase(dir, plan, assets, { endpoint, ensureLocal = async () => {}, voiceRefFile, musicSeconds, seed, onProgress = () => {}, presenters = true, onPortrait = () => {}, pick = () => null, portraitFile: chosen = null }) {
  const warnings = [];
  const warn = (msg) => { warnings.push(msg); onProgress(`⚠ ${msg}`); };
  const presenterIdx = () => plan.scenes.map((s, i) => (s.type === 'presenter' ? i : -1)).filter(i => i >= 0);
  const make = async (fn) => { await ensureLocal(); return fn(); };

  // ── Krea 2: portrait + the world backdrop ───────────────────────────
  let portraitFile;
  if (presenterIdx().length) {
    onProgress(chosen ? 'Presenter portrait (your pick)' : 'Presenter portrait…');
    try {
      portraitFile = chosen && existsSync(join(dir, chosen)) ? chosen : await cached(dir, `assets/portrait-${assetKey(plan.presenter.description, seed)}.png`, () => make(async () =>
        fetchComfyOutput(endpoint, await generateImage(endpoint, portraitPrompt(plan.presenter.description), '', 600_000, 'krea2', 'landscape'))));
      onPortrait(portraitFile);
    } catch (err) {
      warn(`presenter portrait failed (${err.message}) — presenter scenes become narrated`);
      presenterIdx().forEach(i => demote(plan, assets, i));
    }
  }
  // One world backdrop for the whole video (continuity.js), not an unrelated
  // image per scene. A background picked/uploaded for a scene still shows.
  plan.scenes.forEach((s, i) => { const picked = !assets[i].mediaFile && pick('background', i); if (picked) assets[i].imageFile = picked; });
  let worldFile = null;
  if (worldImageFile(plan)) {
    onProgress('World backdrop…');
    try {
      worldFile = await cached(dir, worldImageFile(plan), () => make(async () =>
        fetchComfyOutput(endpoint, await generateImage(endpoint, `${plan.world.prompt}${BACKGROUND_SUFFIX}`, '', 600_000, 'krea2', 'landscape'))));
    } catch (err) {
      warn(`world backdrop failed (${err.message}) — using the style's ambient backdrop`);
    }
  }

  // ── LTX-2.3 ID-LoRA presenter clips, when they're made locally ───────
  if (presenters && portraitFile) {
    await ensureLocal();
    const failed = await presenterPhase(dir, plan, assets, { endpoint, portraitFile, voiceRefFile, seed, onProgress, pick });
    for (const i of failed) { warn(`presenter clip for scene ${i + 1} failed — narrating it instead`); demote(plan, assets, i); }
  }

  // ── ACE-Step: music bed ─────────────────────────────────────────────
  let musicFile;
  const seconds = Math.ceil(musicSeconds) + 1;
  onProgress(`Music bed (${seconds}s)…`);
  try {
    musicFile = await cached(dir, `assets/music-${assetKey(plan.music.prompt, seconds)}.flac`, () => make(async () => {
      const out = await generateMusic(endpoint, plan.music.prompt, '', seconds, 600_000);
      const buf = await fetchComfyOutput(endpoint, out);
      dropCache('audio', out.filename);
      return buf;
    }));
  } catch (err) {
    warn(`music failed (${err.message}) — no music bed`);
  }

  // ── Stable Audio 3: transition sfx ──────────────────────────────────
  for (const [i, scene] of plan.scenes.entries()) {
    if (!scene.sfx) continue;
    try {
      assets[i].sfxFile = await cached(dir, `assets/sfx-${assetKey(scene.sfx)}.flac`, () => make(async () => {
        onProgress(`Sound effect "${scene.sfx}"…`);
        const out = await generateSfx(endpoint, `${scene.sfx}, clean, short, no music`, 1.5, 300_000);
        const buf = await fetchComfyOutput(endpoint, out);
        dropCache('audio', out.filename);
        return buf;
      }));
    } catch (err) {
      warn(`sound effect "${scene.sfx}" failed (${err.message})`);
    }
  }

  return { musicFile, portraitFile, worldFile, warnings, demote: (i) => demote(plan, assets, i) };
}
