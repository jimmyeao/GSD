/**
 * Presenter clips lip-synced to the narration (Wan2.2 S2V, lipSyncClient.js).
 *
 * The scene's own voice take (the same VoxCPM2/Kokoro read every other
 * scene uses) is padded with a little silence, so the presenter starts and
 * ends with a closed mouth, and drives the portrait. The clip keeps that
 * audio, so presenter scenes sound exactly like the narrated ones.
 *
 * S2V keeps animating the mouth through that trailing silence (it opens again
 * as if starting a new word just before the cut), so the clip's frames after
 * the last word are a held, closed-mouth frame.
 */

import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { generateLipSync } from '../lipSyncClient.js';
import { FFMPEG, probeDuration } from './hyperframesCli.js';

const run = promisify(execFile);
export const LEAD = 0.3; // seconds of silence before the line (VOICE_LEAD-like breathing room)
export const TAIL = 0.7; // and after it; LEAD + TAIL = clipSecondsFor's +1.0 s
const OUT_FPS = 25;
export const HOLD = 0.3; // seconds of live frames after the last word (mouth settles closed)

/** Parse ffmpeg silencedetect output: where speech ends, or null when it runs to the end. */
export function parseSpeechEnd(log, duration) {
  const starts = [...log.matchAll(/silence_start: ([\d.]+)/g)].map(m => Number(m[1]));
  const ends = [...log.matchAll(/silence_end: ([\d.]+)/g)].map(m => Number(m[1]));
  if (!starts.length) return null;
  const last = starts.at(-1);
  // The trailing silence is open (no end) or ends at EOF.
  const trailing = ends.length < starts.length || ends.at(-1) >= duration - 0.05;
  return trailing && last > 0 ? last : null;
}

async function speechEndOf(ffmpeg, file, duration) {
  const { stderr } = await run(ffmpeg, ['-v', 'info', '-i', file, '-af', 'silencedetect=n=-40dB:d=0.15', '-f', 'null', '-']);
  return parseSpeechEnd(stderr, duration);
}

/** The video filter: first-frame swap, 25 fps, then a held frame from `cut` (s) onwards. */
export function clipFilter(cut, total) {
  const base = `trim=start_frame=1,setpts=PTS-STARTPTS,tpad=start=1:start_mode=clone,fps=${OUT_FPS}`;
  if (!(cut > 0) || !(total > cut + 0.04)) return base;
  return `${base},trim=end=${cut.toFixed(3)},tpad=stop_mode=clone:stop_duration=${(total - cut).toFixed(3)}`;
}

export const lipSyncPrompt = (description) =>
  `${description} speaks directly to the camera, clearly and warmly, with natural lip movements, small natural head movements and calm hands. After the last word he falls silent, mouth closed, with a slight smile. The camera stays completely still.`;

/**
 * Make (or reuse) the clip at `rel`.
 * @param {object} o  { portraitFile, ttsFile, description, seed, endpoint, onProgress } (+ injectable generate, fetchOutput, ffmpeg, exec, probe, speechEnd)
 * @returns {Promise<string>} rel
 */
export async function lipSyncClip(dir, rel, { portraitFile, ttsFile, description, seed, endpoint, onProgress = () => {}, generate = generateLipSync, fetchOutput, ffmpeg = FFMPEG, exec = run, probe = probeDuration, speechEnd = (f, d) => speechEndOf(ffmpeg, f, d) }) {
  if (existsSync(join(dir, rel))) return rel;
  const work = join(dir, '.work', rel.replace(/^assets\//, '').replace(/\.mp4$/, ''));
  mkdirSync(work, { recursive: true });
  const padded = join(work, 'line.wav');
  await exec(ffmpeg, ['-y', '-v', 'error', '-i', join(dir, ttsFile), '-af', `adelay=${LEAD * 1000}:all=1,apad=pad_dur=${TAIL}`, '-ar', '44100', padded]);
  const seconds = await probe(padded);
  const out = await generate(endpoint, {
    portrait: { name: `portrait-${seed}.png`, dataUrl: `data:image/png;base64,${readFileSync(join(dir, portraitFile)).toString('base64')}` },
    audio: { name: `line-${seed}-${Date.now()}.wav`, dataUrl: `data:audio/wav;base64,${readFileSync(padded).toString('base64')}` },
    prompt: lipSyncPrompt(description), seconds, seed, onProgress,
  });
  const raw = join(work, 'raw.mp4');
  writeFileSync(raw, await fetchOutput(endpoint, out));
  const end = await speechEnd(padded, seconds).catch(() => null);
  await exec(ffmpeg, finishArgs(raw, join(dir, rel), end == null ? null : end + HOLD, await probe(raw)));
  return rel;
}

// S2V's first frame is over-sharp (a flash on cut-in): swap it for a copy of the
// second, keeping every later frame in place against the audio (dropping frames
// shifted lip sync on the GRACE video). Then 16 → 25 fps H.264, audio untouched,
// and the frames after the last word held still.
const finishArgs = (src, dest, cut, total) =>
  ['-y', '-v', 'error', '-i', src, '-vf', clipFilter(cut, total), '-c:v', 'libx264', '-crf', '17', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', dest];

/**
 * Re-finish an existing clip from its kept raw S2V output (no regeneration).
 * @returns {Promise<boolean>} false when the raw output or line audio is missing
 */
export async function refinishClip(dir, rel, { ffmpeg = FFMPEG, exec = run, probe = probeDuration, speechEnd = (f, d) => speechEndOf(ffmpeg, f, d) } = {}) {
  const work = join(dir, '.work', rel.replace(/^assets\//, '').replace(/\.mp4$/, ''));
  const raw = join(work, 'raw.mp4'), padded = join(work, 'line.wav');
  if (!existsSync(raw) || !existsSync(padded)) return false;
  const seconds = await probe(padded);
  const end = await speechEnd(padded, seconds).catch(() => null);
  await exec(ffmpeg, finishArgs(raw, join(dir, rel), end == null ? null : end + HOLD, await probe(raw)));
  return true;
}
