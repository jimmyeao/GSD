import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createVideoQueue, QueueCancelled } from '../src/services/videoQueue.js';

const tick = () => new Promise(r => setTimeout(r, 5));
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };

function harness(opts = {}) {
  const log = [];
  const q = createVideoQueue({
    ensure: async () => { log.push('ensure'); }, free: async () => { log.push('free'); }, holdMs: 60_000, ...opts,
  });
  return { q, log };
}

/** A job that preps until `prep` resolves, then does GPU work (needsComfy) and finishes. */
function job(q, log, name, { prep = Promise.resolve(), needsComfy = true, convId, userId } = {}) {
  const progress = [];
  const done = q.run({ label: name, convId, userId, onProgress: (m) => progress.push(m) }, async (gpu) => {
    log.push(`${name}:prep`);
    await prep;
    await gpu.comfy(async (ensureLocal) => {
      if (needsComfy) await ensureLocal();
      log.push(`${name}:gpu`);
    });
    log.push(`${name}:finish`);
    return name;
  });
  return { done, progress };
}

describe('videoQueue batching', () => {
  it('two renders share one ComfyUI window (one LLM stop/start)', async () => {
    const { q, log } = harness();
    const bPrep = deferred();
    const a = job(q, log, 'A');
    const b = job(q, log, 'B', { prep: bPrep.promise });
    await tick();
    // A is ready but B is still preparing: the window waits for B.
    assert.ok(!log.includes('A:gpu'), 'A waits for B to finish prep');
    bPrep.resolve();
    assert.deepEqual(await Promise.all([a.done, b.done]), ['A', 'B']);
    // Each slot refreshes the lease (ensure is a no-op once ComfyUI runs); every lease is freed
    // together only after both GPU phases — ComfyUI and the paused LLM cycle once.
    assert.equal(log.filter(x => x === 'ensure').length, 2);
    assert.equal(log.filter(x => x === 'free').length, 2);
    assert.ok(log.indexOf('A:gpu') < log.indexOf('free') && log.indexOf('B:gpu') < log.indexOf('free'), 'both GPU phases inside the window');
    assert.ok(log.lastIndexOf('ensure') < log.indexOf('free'), 'no free until the window closes');
    assert.equal(q.stats.windows, 1);
    assert.equal(q.stats.comfyStarts, 1);
  });

  it('fully cached renders never start ComfyUI', async () => {
    const { q, log } = harness();
    await Promise.all([job(q, log, 'A', { needsComfy: false }).done, job(q, log, 'B', { needsComfy: false }).done]);
    assert.ok(!log.includes('ensure') && !log.includes('free'));
  });

  it('stops waiting for a slow prep after holdMs', async () => {
    const { q, log } = harness({ holdMs: 20 });
    const never = deferred();
    const a = job(q, log, 'A');
    job(q, log, 'B', { prep: never.promise });
    assert.equal(await a.done, 'A');
    assert.ok(log.includes('A:gpu') && !log.includes('B:gpu'));
    never.resolve();
  });

  it('a failing GPU phase rejects only its own job', async () => {
    const { q, log } = harness();
    const bad = q.run({ label: 'bad' }, (gpu) => gpu.comfy(async (ensureLocal) => { await ensureLocal(); throw new Error('boom'); }));
    const good = job(q, log, 'G');
    await assert.rejects(bad, /boom/);
    assert.equal(await good.done, 'G');
    assert.equal(log.filter(x => x === 'ensure').length, log.filter(x => x === 'free').length, 'every ensure is freed');
  });

  it('exclusive GPU work runs outside a ComfyUI window', async () => {
    const { q, log } = harness();
    let windowOpen = false;
    const q2 = createVideoQueue({ ensure: async () => { windowOpen = true; }, free: async () => { windowOpen = false; } });
    const seen = [];
    await Promise.all([
      q2.run({}, async (gpu) => { await gpu.comfy(async (e) => { await e(); await tick(); }); await gpu.exclusive(async () => seen.push(windowOpen)); }),
      q2.run({}, async (gpu) => { await gpu.exclusive(async () => seen.push(windowOpen)); }),
    ]);
    assert.deepEqual(seen, [false, false]);
    assert.ok(log.length === 0 && q);
  });

  it('keeps a long window\'s ComfyUI lease fresh, and only while it holds one', async () => {
    let beats = 0;
    const { q, log } = harness({ touch: () => { beats++; }, heartbeatMs: 2 });
    await job(q, log, 'cached', { needsComfy: false }).done;
    await new Promise(r => setTimeout(r, 10));
    assert.equal(beats, 0);
    const q3 = createVideoQueue({ ensure: async () => {}, free: async () => {}, touch: () => { beats++; }, heartbeatMs: 2 });
    await q3.run({}, async (gpu) => gpu.comfy(async (e) => { await e(); await new Promise(r => setTimeout(r, 20)); }));
    const after = beats;
    assert.ok(after >= 2, `beats ${after}`);
    await new Promise(r => setTimeout(r, 10));
    assert.equal(beats, after); // stopped with the window
  });
});

describe('videoQueue admission, status and cancel', () => {
  it('runs at most maxActive jobs; the rest are queued with a position', async () => {
    const { q, log } = harness({ maxActive: 1 });
    const hold = deferred();
    const a = job(q, log, 'A', { prep: hold.promise, userId: 1, convId: 10 });
    const b = job(q, log, 'B', { userId: 2, convId: 20 });
    await tick();
    assert.ok(!log.includes('B:prep'));
    assert.match(b.progress.at(-1), /Queued — 1 video\(s\) ahead/);
    const s = q.status(2);
    assert.deepEqual(s.jobs.map(j => [j.label, j.state, j.position]), [['Another video', 'prep', null], ['B', 'queued', 1]]);
    assert.equal(s.jobs[0].convId, null, "other users' conversations are not exposed");
    hold.resolve();
    await Promise.all([a.done, b.done]);
  });

  it('cancels a queued job (owner only); a running one cannot be cancelled', async () => {
    const { q, log } = harness({ maxActive: 1 });
    const hold = deferred();
    const a = job(q, log, 'A', { prep: hold.promise, userId: 1, convId: 10 });
    const b = job(q, log, 'B', { userId: 1, convId: 11 });
    await tick();
    assert.equal(q.cancel(11, 2), false, 'not the owner');
    assert.equal(q.cancel(10, 1), false, 'already running');
    assert.equal(q.cancel(11, 1), true);
    await assert.rejects(b.done, (err) => err instanceof QueueCancelled && err.code === 'CANCELLED');
    hold.resolve();
    assert.equal(await a.done, 'A');
    assert.ok(!log.includes('B:prep'));
  });

  it('does not admit new prep while a ComfyUI window is open', async () => {
    const { q, log } = harness();
    const inGpu = deferred();
    const release = deferred();
    const a = q.run({}, async (gpu) => gpu.comfy(async (e) => { await e(); inGpu.resolve(); await release.promise; log.push('A:gpu-done'); }));
    await inGpu.promise;
    const b = job(q, log, 'B');
    await tick();
    assert.ok(!log.includes('B:prep'), 'B waits for the window to close');
    release.resolve();
    await Promise.all([a, b.done]);
    assert.ok(log.indexOf('A:gpu-done') < log.indexOf('B:prep'));
  });
});
