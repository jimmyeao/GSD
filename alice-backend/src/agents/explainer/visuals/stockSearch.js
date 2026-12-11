/**
 * Royalty-free stock footage search + download for the "stock" visual kind.
 *
 * Providers (each enabled by its own free API key in alice-backend/.env):
 *   PEXELS_API_KEY   https://www.pexels.com/api/       (Pexels License)
 *   PIXABAY_API_KEY  https://pixabay.com/api/docs/     (Pixabay Content License)
 * Both licences allow commercial use without attribution; both APIs ask
 * that results credit the provider and creator, so every clip keeps a
 * credit record. Clips are downloaded once and kept with the project (the
 * APIs forbid hotlinking and bulk downloads; Pixabay asks for 24 h caching
 * of search results — the cached clip is reused for good).
 *
 * Downloads only come from the providers' own HTTPS CDNs (no SSRF through a
 * crafted API response) and are capped in size.
 */

import { writeFileSync, renameSync } from 'node:fs';

export const PROVIDERS = ['pexels', 'pixabay'];
const HOSTS = {
  pexels: ['videos.pexels.com', 'player.vimeo.com'],
  pixabay: ['cdn.pixabay.com'],
};
const MAX_BYTES = 150 * 1024 * 1024;
const MAX_WIDTH = 1920; // never pull 4K: the clip fills at most a 1920-wide frame
const SEARCH_TIMEOUT = 20_000;
const DOWNLOAD_TIMEOUT = 180_000;

const keyFor = (provider, env = process.env) => String(env[provider === 'pexels' ? 'PEXELS_API_KEY' : 'PIXABAY_API_KEY'] ?? '').trim();

/** Providers with a key configured, in preference order. */
export const stockProviders = (env = process.env) => PROVIDERS.filter(p => keyFor(p, env));

/** Pick the rendition closest to 1920 wide without going over (the smallest one if all are bigger). */
function bestFile(files) {
  const ok = files.filter(f => f.url && f.width > 0);
  const fits = ok.filter(f => f.width <= MAX_WIDTH).sort((a, b) => b.width - a.width);
  return fits[0] ?? ok.sort((a, b) => a.width - b.width)[0] ?? null;
}

/** Pexels / Pixabay API JSON → [{ provider, id, duration, width, height, file, author, page }]. */
export function parsePexels(json) {
  return (json?.videos ?? []).map((v) => {
    const f = bestFile((v.video_files ?? []).filter(x => x.file_type === 'video/mp4').map(x => ({ url: x.link, width: x.width, height: x.height })));
    return f && { provider: 'pexels', id: String(v.id), duration: Number(v.duration) || 0, width: f.width, height: f.height, file: f.url, author: v.user?.name ?? '', page: v.url ?? '' };
  }).filter(Boolean);
}

export function parsePixabay(json) {
  return (json?.hits ?? []).map((h) => {
    const f = bestFile(['large', 'medium', 'small'].map(k => h.videos?.[k]).filter(Boolean).map(x => ({ url: x.url, width: x.width, height: x.height })));
    return f && { provider: 'pixabay', id: String(h.id), duration: Number(h.duration) || 0, width: f.width, height: f.height, file: f.url, author: h.user ?? '', page: h.pageURL ?? '' };
  }).filter(Boolean);
}

/**
 * Landscape HD clips first, then ones long enough for the scene; `skip`
 * steps through the alternatives ("try another clip").
 */
export function rankClips(clips, { minSeconds = 0, skip = 0 } = {}) {
  const score = (c) => (c.width >= c.height ? 0 : 4) + (c.width >= 1280 ? 0 : 2) + (c.duration >= minSeconds ? 0 : 1);
  const ranked = [...clips].sort((a, b) => score(a) - score(b) || b.duration - a.duration);
  return ranked.length ? ranked[skip % ranked.length] : null;
}

async function searchOne(provider, query, { fetchFn, env }) {
  const key = keyFor(provider, env);
  const q = encodeURIComponent(query);
  const res = provider === 'pexels'
    ? await fetchFn(`https://api.pexels.com/videos/search?query=${q}&per_page=15&orientation=landscape&size=medium`, { headers: { Authorization: key }, signal: AbortSignal.timeout(SEARCH_TIMEOUT) })
    : await fetchFn(`https://pixabay.com/api/videos/?key=${encodeURIComponent(key)}&q=${q}&per_page=15&safesearch=true&video_type=film`, { signal: AbortSignal.timeout(SEARCH_TIMEOUT) });
  if (!res.ok) throw new Error(`${provider} search failed (HTTP ${res.status})`);
  const json = await res.json();
  return provider === 'pexels' ? parsePexels(json) : parsePixabay(json);
}

/**
 * Search the configured providers in order; the first with results wins.
 * @returns {Promise<object>} the chosen clip
 */
export async function findStockClip(query, { minSeconds = 0, skip = 0, fetchFn = fetch, env = process.env } = {}) {
  const providers = stockProviders(env);
  if (!providers.length) throw new Error('no stock footage key is set (PEXELS_API_KEY or PIXABAY_API_KEY)');
  const errors = [];
  for (const provider of providers) {
    try {
      const clip = rankClips(await searchOne(provider, query, { fetchFn, env }), { minSeconds, skip });
      if (clip) return clip;
    } catch (err) {
      errors.push(err.message);
    }
  }
  throw new Error(errors.length ? errors.join('; ') : `no stock footage found for "${query}"`);
}

/** True when `url` is HTTPS on one of the provider's own CDN hosts. */
export function allowedClipUrl(provider, url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && (HOSTS[provider] ?? []).includes(u.hostname);
  } catch {
    return false;
  }
}

/** Download the clip to `dest` (atomically, size-capped). */
export async function downloadClip(clip, dest, { fetchFn = fetch } = {}) {
  if (!allowedClipUrl(clip.provider, clip.file)) throw new Error(`refusing to download a clip from outside ${clip.provider}'s CDN`);
  const res = await fetchFn(clip.file, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT) });
  if (!res.ok) throw new Error(`clip download failed (HTTP ${res.status})`);
  if (res.url && !allowedClipUrl(clip.provider, res.url)) throw new Error('clip download was redirected off the provider\'s CDN');
  if (Number(res.headers?.get?.('content-length') ?? 0) > MAX_BYTES) throw new Error('clip is too large');
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > MAX_BYTES) throw new Error('clip is too large');
  if (buf.length < 1024) throw new Error('clip download was empty');
  writeFileSync(`${dest}.part`, buf);
  renameSync(`${dest}.part`, dest);
}
