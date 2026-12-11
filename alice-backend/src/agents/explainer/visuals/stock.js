/**
 * "stock" visual kind — a real-footage b-roll clip from a royalty-free
 * library (Pexels / Pixabay, see stockSearch.js), searched by a short
 * query and played in the scene's graphics area under its headline, tinted
 * towards the video's palette so it sits in the same visual world.
 *
 * Phase cpu: the clip is searched and downloaded for the animatic already
 * (network only, no GPU) and cached in the project by query, so the full
 * render reuses it. spec.skip steps to the next-best result ("another clip").
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { shell, escRaw, r2 } from '../layouts.js';
import { resolveStyle, headCss, entrance } from '../styles.js';
import { SAFE_AREAS } from '../timeline.js';
import { stockProviders, findStockClip, downloadClip } from './stockSearch.js';

const MAX_QUERY = 60;
const MAX_SKIP = 9;

/** Untrusted spec → clean spec, or { error }. */
export function validateStock(spec, scene = {}) {
  const raw = String(spec?.query ?? scene.visual_idea ?? scene.headline ?? '');
  let query = raw.replace(/\*/g, '').replace(/[^\p{L}\p{N}\s-]/gu, ' ').replace(/\s+/g, ' ').trim();
  if (query.length > MAX_QUERY) query = query.slice(0, MAX_QUERY).replace(/\s+\S*$/, '');
  if (query.length < 2) return { error: 'stock needs a short search "query" (e.g. "server room lights")' };
  const skip = Math.min(MAX_SKIP, Math.max(0, Math.floor(Number(spec?.skip) || 0)));
  return { spec: { query, ...(skip ? { skip } : {}) } };
}

/** Where the clip goes: the graphics canvas minus the headline. */
export function stockBox(scene, canvas = SAFE_AREAS[scene.type] ?? SAFE_AREAS.narrated) {
  const headH = scene.headline ? (canvas.width < 1000 ? 150 : 130) : 0;
  return { width: canvas.width, height: canvas.height - headH, headH };
}

const ASSET = /^assets\/stock-[0-9a-f]{12}\.mp4$/;

const cacheKey = (spec) => createHash('sha1').update(JSON.stringify([spec.query.toLowerCase(), spec.skip ?? 0])).digest('hex').slice(0, 12);

/** The credit of a scene's cached clip (null until it has been fetched). */
export function stockCredit(dir, spec) {
  if (!spec?.query) return null;
  try { return JSON.parse(readFileSync(join(dir, `assets/stock-${cacheKey(spec)}.json`), 'utf8')).credit ?? null; } catch { return null; }
}

/**
 * @param {object} ctx  registry prepare ctx
 * @param {object} [deps]  { find, download } — injectable for tests
 */
export async function prepareStock(ctx, deps = {}) {
  const { dir, index, spec, duration, onProgress = () => {} } = ctx;
  const { find = findStockClip, download = downloadClip } = deps;
  const key = cacheKey(spec);
  const clip = `assets/stock-${key}.mp4`;
  const meta = join(dir, `assets/stock-${key}.json`);
  if (existsSync(join(dir, clip)) && existsSync(meta)) return JSON.parse(readFileSync(meta, 'utf8'));
  onProgress(`Scene ${index + 1}: finding stock footage for "${spec.query}"…`);
  const found = await find(spec.query, { minSeconds: (duration ?? 6) + 0.5, skip: spec.skip ?? 0 });
  await download(found, join(dir, clip));
  const out = {
    clip, clipSeconds: r2(found.duration),
    credit: { provider: found.provider, author: String(found.author).slice(0, 80), page: String(found.page).slice(0, 300), id: found.id },
  };
  writeFileSync(meta, JSON.stringify(out, null, 2));
  onProgress(`Scene ${index + 1}: stock clip from ${found.provider === 'pexels' ? 'Pexels' : 'Pixabay'}${found.author ? ` (by ${found.author})` : ''}`);
  return out;
}

export function buildStockHtml(id, scene, spec, info) {
  const st = info.style ?? resolveStyle({ palette: info.palette });
  const canvas = info.canvas ?? SAFE_AREAS[scene.type] ?? SAFE_AREAS.narrated;
  const narrow = canvas.width < 1000;
  const box = stockBox(scene, canvas);
  const asset = info.visualAsset ?? {};
  const dur = info.duration ?? 6;
  const clip = ASSET.test(asset.clip ?? '') ? asset.clip : null;
  const hex = (c, fallback) => (/^#[0-9a-f]{6}$/i.test(c ?? '') ? c : fallback);
  const head = box.headH ? `<h1 id="${id}-h">${escRaw(scene.headline.replace(/\*/g, ''))}</h1>` : '';
  const media = clip
    ? `<div id="${id}-frame"><video id="${id}-vid" src="${escRaw(clip)}" muted playsinline data-has-audio="false" data-volume="0" data-start="0" data-duration="${r2(Math.min(dur, asset.clipSeconds || dur))}" data-track-index="0"></video><div id="${id}-tint"></div></div>`
    : `<div id="${id}-ph"><span>Stock footage: ${escRaw(spec.query)}</span></div>`;
  const css = `
  #${id}-h { position: absolute; left: 0; top: 0; margin: 0; ${headCss(st, narrow ? 56 : 68)} max-width: ${canvas.width}px; }
  #${id}-frame { position: absolute; left: 0; top: ${box.headH}px; width: ${box.width}px; height: ${box.height}px; border-radius: 18px; overflow: hidden; }
  #${id}-vid { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
  #${id}-tint { position: absolute; inset: 0; background: linear-gradient(160deg, ${hex(st.palette.accent, '#4f8cff')}26, transparent 45%, ${hex(st.palette.bg, '#000000')}66); }
  #${id}-ph { position: absolute; left: 0; top: ${box.headH}px; width: ${box.width}px; height: ${box.height}px; display: flex; align-items: center; justify-content: center;
    border: 2px dashed ${st.palette.muted}; border-radius: 18px; box-sizing: border-box; color: ${st.palette.muted}; font-family: "${st.font.body}", sans-serif; font-size: ${narrow ? 22 : 28}px; }`;
  const script = [
    box.headH ? entrance(st, `#${id}-h`, 0.15, { distance: 30 }) : '',
    clip
      ? `  tl.fromTo("#${id}-frame", { opacity: 0 }, { opacity: 1, duration: 0.5 }, 0.1);\n  tl.fromTo("#${id}-vid", { scale: 1.08 }, { scale: 1, duration: ${r2(Math.max(1, dur))}, ease: "none" }, 0);`
      : `  tl.fromTo("#${id}-ph", { opacity: 0 }, { opacity: 1, duration: 0.4 }, 0.1);`,
  ];
  return shell(id, canvas, css, `${head}${media}`, script.filter(Boolean).join('\n'), st);
}

export const stockKind = {
  id: 'stock',
  label: 'Stock footage',
  phase: 'cpu',
  available: () => stockProviders().length > 0,
  plannerHint: 'a real-footage b-roll clip from a royalty-free library, under the headline — good for real-world context (people at work, cities, data centres, nature) where a diagram would be abstract. spec: { "query": 2-5 plain English words describing the shot, e.g. "server room blue lights" (no brand names, no text, avoid identifiable faces and logos) }',
  validate: (spec, scene) => validateStock(spec, scene),
  prepare: (ctx) => prepareStock(ctx),
  build: (compId, scene, spec, info) => buildStockHtml(compId, scene, spec, info),
};
