/**
 * Presenter clips lip-synced to the narration (Wan2.2 S2V, lipSyncClient.js).
 *
 * The scene's own voice take (the same VoxCPM2/Kokoro read every other
 * scene uses) is padded with a little silence, so the presenter starts and
 * ends with a closed mouth, and drives the portrait. The clip keeps that
 * audio, so presenter scenes sound exactly like the narrated ones.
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

export const lipSyncPrompt = (description) =>
  `${description} speaks directly to the camera, clearly and warmly, with natural lip movements, small natural head movements and calm hands. The camera stays completely still.`;

/**
 * Make (or reuse) the clip at `rel`.
 * @param {object} o  { portraitFile, ttsFile, description, seed, endpoint, onProgress } (+ injectable generate, fetchOutput, ffmpeg, exec, probe)
 * @returns {Promise<string>} rel
 */
export async function lipSyncClip(dir, rel, { portraitFile, ttsFile, description, seed, endpoint, onProgress = () => {}, generate = generateLipSync, fetchOutput, ffmpeg = FFMPEG, exec = run, probe = probeDuration }) {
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
  // S2V's first frame is over-sharp (a flash on cut-in): swap it for a copy of the
  // second, keeping every later frame in place against the audio (dropping frames
  // shifted lip sync on the GRACE video). Then 16 → 25 fps H.264, audio untouched.
  await exec(ffmpeg, ['-y', '-v', 'error', '-i', raw, '-vf', `trim=start_frame=1,setpts=PTS-STARTPTS,tpad=start=1:start_mode=clone,fps=${OUT_FPS}`, '-c:v', 'libx264', '-crf', '17', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', join(dir, rel)]);
  return rel;
}
