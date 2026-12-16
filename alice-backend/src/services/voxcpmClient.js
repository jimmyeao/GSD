/**
 * Client for the VoxCPM2 TTS service on this box (DGX Spark): the
 * voxcpm-tts user service, ~/tts-ab/voxcpm_server.py in ~/voxcpm-env, port 5200): cloned voices that sounded clearly more
 * natural than Kokoro in a blind A/B (2026-10-09). Used for explainer
 * narration and the presenter's voice sample; Kokoro stays the fallback
 * and the engine for Alice's everyday spoken replies.
 *
 * VOXCPM_URL / VOXCPM_TOKEN come from alice-backend/.env. The service
 * shares unified memory with ComfyUI and the LLM, so callers unload() it after a batch.
 */

const URL_ = () => (process.env.VOXCPM_URL ?? '').replace(/\/$/, '');
const TOKEN = () => process.env.VOXCPM_TOKEN ?? '';

const authHeaders = () => ({ 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN()}` });

/** Is the service reachable and does it have this voice? */
export async function voxcpmAvailable(voice) {
  if (!URL_() || !TOKEN()) return false;
  try {
    const res = await fetch(`${URL_()}/health`, { signal: AbortSignal.timeout(3_000) });
    if (!res.ok) return false;
    const h = await res.json();
    return Array.isArray(h.voices) && h.voices.includes(voice);
  } catch {
    return false;
  }
}

/**
 * The voice's delivery style id ('' = plain clone). The service clones voices
 * with a refs/<voice>.style instruction in reference mode (a livelier read);
 * the id changes when the instruction does, so cached takes are re-recorded.
 */
export async function voxcpmStyle(voice) {
  if (!URL_()) return '';
  try {
    const res = await fetch(`${URL_()}/health`, { signal: AbortSignal.timeout(3_000) });
    const h = res.ok ? await res.json() : {};
    return typeof h.styled?.[voice] === 'string' ? h.styled[voice].replace(/[^0-9a-f]/g, '').slice(0, 16) : '';
  } catch {
    return '';
  }
}

/** Synthesize one line with a cloned voice. Returns a WAV buffer (48 kHz). */
export async function voxcpmSpeak(text, voice, { timeoutMs = 180_000 } = {}) {
  const res = await fetch(`${URL_()}/tts`, {
    method: 'POST', headers: authHeaders(), body: JSON.stringify({ text, voice }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    const msg = await res.text().catch(() => '');
    throw new Error(`VoxCPM2 ${res.status}: ${msg.slice(0, 200)}`);
  }
  return Buffer.from(await res.arrayBuffer());
}

/**
 * How long a cold model load may take. Normally ~20 s, but under memory
 * pressure (vLLM + other services on the shared unified memory) the kernel
 * compacts memory for every allocation and loads have taken up to ~14 min —
 * long enough that a 3-minute timeout silently swapped the cloned voice for Kokoro.
 */
export const VOXCPM_LOAD_TIMEOUT_MS = 20 * 60_000;

/** Is the model loaded right now? null = service unreachable. */
export async function voxcpmLoaded() {
  if (!URL_()) return null;
  try {
    const res = await fetch(`${URL_()}/health`, { signal: AbortSignal.timeout(3_000) });
    return res.ok ? !!(await res.json()).loaded : null;
  } catch {
    return null;
  }
}

/**
 * Make sure the model is loaded before a batch of lines, waiting up to
 * VOXCPM_LOAD_TIMEOUT_MS for a slow load (the server loads on the first
 * /tts request, so a short warm-up line triggers it). Throws if the
 * service is down or the load doesn't finish in time.
 */
export async function voxcpmWarm(voice, { onProgress = () => {}, timeoutMs = VOXCPM_LOAD_TIMEOUT_MS, speak = voxcpmSpeak, loaded = voxcpmLoaded, pollMs = 10_000 } = {}) {
  const state = await loaded();
  if (state === true) return;
  if (state === null) throw new Error('the VoxCPM2 service is not reachable');
  onProgress('Loading the VoxCPM2 voice model (can take a few minutes when memory is busy)…');
  const t0 = Date.now();
  try {
    await speak('Ready.', voice, { timeoutMs });
  } catch (err) {
    // Node's fetch drops a request after 5 min without response headers
    // ("fetch failed"), however long our own timeout is — while the server
    // keeps loading. So wait on /health until it reports the model loaded.
    for (;;) {
      const now = await loaded();
      if (now === true) break;
      if (now === null || Date.now() - t0 > timeoutMs) throw err;
      await new Promise(r => setTimeout(r, pollMs));
    }
  }
  const s = Math.round((Date.now() - t0) / 1000);
  onProgress(`VoxCPM2 voice model ready (${s} s)`);
}

/** Free its GPU memory for ComfyUI. Never throws. */
export async function voxcpmUnload() {
  try {
    await fetch(`${URL_()}/unload`, { method: 'POST', headers: authHeaders(), body: '{}', signal: AbortSignal.timeout(10_000) });
  } catch { /* service down = nothing loaded */ }
}
