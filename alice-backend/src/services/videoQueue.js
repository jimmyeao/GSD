/**
 * Process-wide video render queue (docs/video-studio-plan.md, Phase 3).
 *
 * The LLM (vllm-laguna) and ComfyUI can't share the GPU: comfyManager stops
 * the LLM when ComfyUI starts and brings it back (a ~7 min cold load) when
 * ComfyUI is freed. Two renders that each start and free ComfyUI cost two
 * LLM restarts; this queue batches their GPU phases into one ComfyUI
 * "window" instead.
 *
 *   queued ──admit──▶ prep ──gpu.comfy()──▶ ready ──window──▶ gpu ──▶ finish
 *
 * - At most `maxActive` jobs run at once; the rest wait (position reported).
 * - prep (voice, focus — the vision model needs memory ComfyUI would hold)
 *   never runs while a window is open: no job is admitted during one.
 * - A window opens when a job is ready and no other job is still preparing
 *   (or the first ready job has waited `holdMs`), runs every ready job's
 *   GPU phase one after another (fewer model swaps than interleaving), and
 *   starts ComfyUI only if one of them actually has uncached work.
 * - gpu.exclusive(fn): GPU work that needs ComfyUI stopped (Blender visual
 *   kinds) — runs between windows.
 * Only queued jobs can be cancelled; a running render finishes.
 */

import { ensureComfyRunning, freeComfyMemory, touchComfyLease } from '../comfyManager.js';

const MAX_ACTIVE = Math.max(1, Number(process.env.VIDEO_QUEUE_MAX) || 2);
const HOLD_MS = 5 * 60_000;
const HEARTBEAT_MS = 60_000; // refresh the window's ComfyUI lease (comfyManager's watchdog calls 10 min stale)

export class QueueCancelled extends Error {
  constructor() { super('cancelled — removed from the render queue'); this.code = 'CANCELLED'; }
}

/**
 * @param {object} [o]
 * @param {() => Promise<void>} [o.ensure]  start ComfyUI (pauses the LLM)
 * @param {() => Promise<void>} [o.free]    release ComfyUI (one call per ensure)
 * @param {() => void} [o.touch]            keep an open window's lease fresh
 */
export function createVideoQueue({ ensure = ensureComfyRunning, free = freeComfyMemory, touch = touchComfyLease, heartbeatMs = HEARTBEAT_MS, maxActive = MAX_ACTIVE, holdMs = HOLD_MS, now = Date.now } = {}) {
  const jobs = [];        // unfinished jobs, submit order
  const ready = [];       // { job, fn, resolve, reject, at } waiting for a ComfyUI window
  const exclusive = [];   // { job, fn, resolve, reject }
  let busy = false;       // a window or an exclusive task holds the GPU
  let holdTimer = null;
  let seq = 0;
  const stats = { windows: 0, comfyStarts: 0 };

  const active = () => jobs.filter(j => j.state !== 'queued');
  const queued = () => jobs.filter(j => j.state === 'queued');

  function announcePositions() {
    queued().forEach((j, k) => {
      if (j.announced === k) return;
      j.announced = k;
      j.onProgress(`Queued — ${Math.max(1, active().length + k)} video(s) ahead in the render queue`);
    });
  }

  function pump() {
    if (!busy) {
      for (let next = queued()[0]; next && active().length < maxActive; next = queued()[0]) {
        next.state = 'prep';
        next.startedAt = now();
        next.admit();
      }
    }
    announcePositions();
    if (busy) return;
    if (exclusive.length) { runExclusive(exclusive.shift()); return; }
    if (!ready.length) return;
    const waited = now() - ready[0].at;
    if (jobs.some(j => j.state === 'prep') && waited < holdMs) {
      clearTimeout(holdTimer);
      holdTimer = setTimeout(pump, holdMs - waited);
      return;
    }
    openWindow();
  }

  async function openWindow() {
    busy = true;
    clearTimeout(holdTimer);
    stats.windows += 1;
    let leases = 0;   // ensure() calls to match with free() when the window closes
    let started = false;
    const beat = setInterval(() => { if (leases) touch(); }, heartbeatMs);
    beat.unref?.();
    try {
      while (ready.length) {
        const r = ready.shift();
        r.job.state = 'gpu';
        if (ready.length || started) r.job.onProgress('GPU phase (sharing one ComfyUI session with other queued videos)…');
        // One ensure() per job slot that needs ComfyUI: it only launches the
        // first time (comfyManager is single-flight and a no-op when running),
        // and later slots refresh the lease so comfyManager's watchdog never
        // sees a long batched window as a leaked one. All are freed together
        // at the end, so ComfyUI (and the paused LLM) cycle once per window.
        let up = null;
        const ensureLocal = () => (up ??= (leases++, started || stats.comfyStarts++, ensure()).then(() => { started = true; }, (err) => { up = null; throw err; }));
        try { r.resolve(await r.fn(ensureLocal)); } catch (err) { r.reject(err); }
        if (r.job.state === 'gpu') r.job.state = 'finish';
      }
    } finally {
      clearInterval(beat);
      for (let k = 0; k < leases; k++) await Promise.resolve(free()).catch(() => {});
      busy = false;
      pump();
    }
  }

  async function runExclusive(x) {
    busy = true;
    try { x.resolve(await x.fn()); } catch (err) { x.reject(err); } finally { busy = false; pump(); }
  }

  /**
   * Run one render job. `fn(gpu)` does the work; it calls
   *   gpu.comfy(async (ensureLocal) => …)  for ComfyUI work (call ensureLocal() before generating anything)
   *   gpu.exclusive(async () => …)         for GPU work that needs ComfyUI stopped
   * @param {{label?: string, userId?: number, convId?: number, onProgress?: (msg:string)=>void}} meta
   */
  function run(meta, fn) {
    const job = {
      id: ++seq, label: meta.label ?? 'Video', userId: meta.userId ?? null, convId: meta.convId ?? null,
      state: 'queued', queuedAt: now(), startedAt: null, announced: null, onProgress: meta.onProgress ?? (() => {}),
    };
    const admitted = new Promise((resolve, reject) => { job.admit = resolve; job.cancel = reject; });
    jobs.push(job);
    pump();
    const gpu = {
      comfy: (f) => new Promise((resolve, reject) => { job.state = 'ready'; ready.push({ job, fn: f, resolve, reject, at: now() }); pump(); }),
      exclusive: (f) => new Promise((resolve, reject) => { exclusive.push({ job, fn: f, resolve, reject }); pump(); }),
    };
    return (async () => {
      try {
        await admitted;
        return await fn(gpu);
      } finally {
        jobs.splice(jobs.indexOf(job), 1);
        pump();
      }
    })();
  }

  /** Cancel a queued (not yet started) job of this user's conversation. */
  function cancel(convId, userId) {
    const job = queued().find(j => j.convId === convId && j.userId === userId);
    if (!job) return false;
    job.state = 'cancelled';
    jobs.splice(jobs.indexOf(job), 1);
    job.cancel(new QueueCancelled());
    pump();
    return true;
  }

  /** Queue status; other users' jobs are shown without their titles. */
  function status(userId) {
    let position = 0;
    return {
      maxActive,
      jobs: jobs.map((j) => {
        const own = j.userId != null && j.userId === userId;
        return {
          own, convId: own ? j.convId : null, label: own ? j.label : 'Another video', state: j.state,
          position: j.state === 'queued' ? ++position : null, queuedAt: j.queuedAt, startedAt: j.startedAt,
        };
      }),
    };
  }

  return { run, cancel, status, stats };
}

export const videoQueue = createVideoQueue();
