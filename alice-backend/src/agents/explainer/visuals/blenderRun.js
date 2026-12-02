/**
 * Headless Blender runner for the "blender" visual kind (Phase 5).
 *
 *   blender -b --factory-startup -P blender/render.py -- <spec.json> <outDir>
 *
 * Own process group (detached) so a timeout or cancel kills Blender and
 * anything it spawned; success needs exit 0 AND the script's ALICE_RENDER_OK
 * line (Blender exits 0 after many Python errors). Always sets
 * CYCLES_CUDA_NO_INTEGRATED=1: GB10 reports itself as an integrated GPU and
 * Cycles then runs ~25× slower from host-mapped memory (our local patch).
 */

import { spawn, execFile } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { FFMPEG } from '../hyperframesCli.js';

export const BLENDER_BIN = process.env.BLENDER_BIN ?? join(homedir(), 'opt/blender-5.3/blender');
export const RENDER_SCRIPT = fileURLToPath(new URL('../../../../blender/render.py', import.meta.url));
export const TEMPLATE_DIR = fileURLToPath(new URL('../../../../blender/templates/', import.meta.url));
const OK = 'ALICE_RENDER_OK';

export const blenderAvailable = () => existsSync(BLENDER_BIN) && existsSync(RENDER_SCRIPT);

// Detached (own process group) so a timeout kills Blender's whole tree — but that
// also lets a render outlive Node if it dies (found 2026-12-02: an orphaned
// render kept the GPU busy). Kill whatever is still running when Node exits.
// (Under systemd a service stop/restart kills the whole cgroup anyway.)
const live = new Set();
process.on('exit', () => {
  for (const pid of live) { try { process.kill(-pid, 'SIGKILL'); } catch { /* gone */ } }
});

/**
 * Run one render. Resolves with the output tail; rejects on non-zero exit,
 * a missing OK marker, timeout or abort (the process group is killed).
 * @param {{timeoutMs?: number, signal?: AbortSignal, spawnFn?: Function, bin?: string, env?: object}} [o]  env: extra variables (e.g. CUDA_VISIBLE_DEVICES='' for CPU stills)
 */
export function runBlender(specFile, outDir, { timeoutMs = 20 * 60_000, signal, spawnFn = spawn, bin = BLENDER_BIN, env = {} } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new Error('Blender render cancelled')); return; }
    const child = spawnFn(bin, ['-b', '--factory-startup', '-noaudio', '-P', RENDER_SCRIPT, '--', specFile, outDir], {
      detached: true, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, CYCLES_CUDA_NO_INTEGRATED: '1', ...env },
    });
    if (child.pid) live.add(child.pid);
    let out = '';
    const keep = (d) => { out = (out + d).slice(-20_000); };
    child.stdout?.on('data', keep);
    child.stderr?.on('data', keep);
    let why = null;
    const kill = (reason) => {
      why ??= reason;
      try { process.kill(-child.pid, 'SIGKILL'); } catch { try { child.kill('SIGKILL'); } catch { /* gone */ } }
    };
    const timer = setTimeout(() => kill(`timed out after ${Math.round(timeoutMs / 1000)} s`), timeoutMs);
    const onAbort = () => kill('cancelled');
    signal?.addEventListener('abort', onAbort, { once: true });
    child.on('error', (err) => { clearTimeout(timer); reject(new Error(`could not start Blender: ${err.message}`)); });
    child.on('close', (code) => {
      live.delete(child.pid);
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (why) return reject(new Error(`Blender render ${why}`));
      if (code !== 0 || !out.includes(OK)) {
        const errs = out.split('\n').filter(l => /error|traceback|exception/i.test(l)).slice(-6).join('\n');
        return reject(new Error(`Blender render failed (exit ${code}): ${(errs || out.slice(-600)).trim()}`));
      }
      resolve(out.slice(-2000));
    });
  });
}

/** PNG sequence (f_0001.png …) → VP9 WebM with alpha (Chromium plays it transparently). */
export function encodeAlphaWebm(framesDir, fps, outFile, { execFileFn = execFile, ffmpeg = FFMPEG } = {}) {
  const frames = readdirSync(framesDir).filter(f => /^f_\d{4}\.png$/.test(f)).length;
  if (!frames) return Promise.reject(new Error('Blender wrote no frames'));
  return new Promise((resolve, reject) => {
    execFileFn(ffmpeg, ['-v', 'error', '-y', '-framerate', String(fps), '-i', join(framesDir, 'f_%04d.png'),
      '-c:v', 'libvpx-vp9', '-pix_fmt', 'yuva420p', '-b:v', '0', '-crf', '28', '-row-mt', '1', '-deadline', 'good', '-cpu-used', '4', '-auto-alt-ref', '0', outFile],
    { timeout: 600_000 }, (err, _o, stderr) => (err ? reject(new Error(`encoding the Blender clip failed: ${String(stderr || err.message).slice(-300)}`)) : resolve({ file: outFile, frames })));
  });
}
