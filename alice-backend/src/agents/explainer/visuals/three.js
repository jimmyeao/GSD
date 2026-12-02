/**
 * "three" visual kind — 3D scene graphics with three.js (docs/video-studio-plan.md, Phase 4).
 *
 * Templates, not free-form code (threeTemplates.js):
 *   orbit-reveal       2-5 floating panels; each lights up as the narration names it
 *   exploded-view      2-5 stacked layers separating, each labelled (architectures, "what's inside")
 *   logo-extrude       the attached logo traced to vector outlines and extruded with a bevel
 *   particles-to-logo  particles swirling into the logo's silhouette
 *   product-turntable  an attached product photo → Hunyuan3D-2.1 model on a turntable
 *                      (the photo on a swivelling card until the model exists, e.g. in the animatic)
 *
 * Determinism: every frame is a pure function of the scene time, which only
 * the paused GSAP timeline sets — HyperFrames seeks it per frame (verified:
 * two renders give bit-identical frames). Labels are HTML projected from 3D
 * points, so they use the style's fonts and stay crisp.
 *
 * Phases: cpu (logo tracing, resolving the photo — also for the animatic)
 * and gpu (Hunyuan3D, run by the render queue while ComfyUI is stopped).
 */

import { existsSync, readFileSync, copyFileSync, mkdirSync } from 'node:fs';
import { freemem } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { shell, escRaw, revealTimes } from '../layouts.js';
import { resolveStyle, headCss, entrance } from '../styles.js';
import { contrast } from '../themes.js';
import { SAFE_AREAS } from '../timeline.js';
import { seedOf } from '../sketch.js';
import { THREE_TEMPLATES, threeScript } from './threeTemplates.js';
import { traceLogo } from './logoShape.js';

const VENDOR = fileURLToPath(new URL('../../../../data/vendor/three.hf.min.js', import.meta.url));
const LABELLED = ['orbit-reveal', 'exploded-view'];
const LOGO = ['logo-extrude', 'particles-to-logo'];
const MAX_LABEL = 32;

const clean = (s) => {
  const t = String(s ?? '').replace(/[*<>]/g, '').replace(/\s+/g, ' ').trim();
  if (t.length <= MAX_LABEL) return t;
  const cut = t.slice(0, MAX_LABEL + 1).replace(/\s+\S*$/, '').trim(); // at a word boundary when there is one
  return (cut.length <= MAX_LABEL && cut ? cut : t.slice(0, MAX_LABEL)).trim();
};

/** Untrusted planner spec → clean spec, or { error }. */
export function validateThree(spec, scene = {}) {
  const template = THREE_TEMPLATES.includes(spec?.template) ? spec.template : null;
  if (!template) return { error: `template must be one of ${THREE_TEMPLATES.join(', ')}` };
  const out = { template };
  if (LABELLED.includes(template)) {
    const raw = [spec.items, scene.steps, scene.bullets].find(a => Array.isArray(a) && a.length >= 2) ?? [];
    out.items = raw.map(clean).filter(Boolean).slice(0, 5);
    if (out.items.length < 2) return { error: `${template} needs 2-5 short items` };
  }
  if (template === 'product-turntable') {
    if (!/^img\d{1,3}$/.test(String(spec.image ?? ''))) return { error: 'product-turntable needs "image": the id of an attached product photo' };
    out.image = spec.image;
  }
  return { spec: out };
}

// ── prepare ────────────────────────────────────────────────────────────

const inProject = (dir, rel) => {
  const p = resolve(dir, rel);
  if (!p.startsWith(resolve(dir) + sep)) throw new Error('media path outside the project');
  return p;
};

// Hunyuan3D-2.1 shares unified memory with the running LLM. Measured on this
// box (2026-12-02): MemAvailable fell 42 → 10.4 GB during one run (~32 GB
// peak, texture stage). Never start it without that plus headroom — the
// product turns as a photo card instead.
const MIN_FREE_GB = Number(process.env.HUNYUAN3D_MIN_FREE_GB) || 40;
/** Available memory in GB (MemAvailable, which counts reclaimable cache; os.freemem() does not). */
export function availableGb() {
  try {
    const kb = Number(/MemAvailable:\s+(\d+)/.exec(readFileSync('/proc/meminfo', 'utf8'))?.[1]);
    if (kb) return kb / 1048576;
  } catch { /* not Linux */ }
  return freemem() / 1073741824;
}

const hunyuanReady = async () => {
  const { CONDA_BIN, HUNYUAN3D_DIR } = await import('../../hunyuan3dWorker.js');
  return existsSync(CONDA_BIN) && existsSync(join(HUNYUAN3D_DIR, 'generate_3d_asset.py'));
};

/**
 * @param {object} ctx  { dir, spec, images, phase, onProgress }
 * @param {object} [deps]  injectable for tests: { trace, make3d, hunyuan }
 */
export async function prepareThree({ dir, spec, images = [], phase, onProgress = () => {} }, deps = {}) {
  const { trace = traceLogo, make3d, hunyuan = hunyuanReady, memGb = availableGb } = deps;
  if (LOGO.includes(spec.template)) {
    if (phase !== 'cpu') return null;
    const logo = images.find(i => i.kind === 'logo');
    if (!logo) throw new Error('no logo is attached to this video');
    onProgress('Tracing the logo for 3D…');
    const t = await trace(inProject(dir, logo.file));
    return { shapes: t.shapes, points: t.points, logoColor: t.color, aspect: t.aspect };
  }
  if (spec.template === 'product-turntable') {
    const photo = images.find(i => i.id === spec.image && i.kind !== 'video');
    if (!photo) throw new Error(`image ${spec.image} is not attached to this video`);
    const key = createHash('sha1').update(readFileSync(inProject(dir, photo.file))).digest('hex').slice(0, 12);
    const glb = `assets/model-${key}.glb`;
    const have = existsSync(join(dir, glb));
    if (phase === 'cpu') return { photo: photo.file, ...(have ? { glb } : {}) };
    if (have) return { photo: photo.file, glb };
    // Only a real photo makes a usable model (a screenshot or logo becomes a slab) — those stay a card.
    if (photo.kind !== 'photo') return { photo: photo.file };
    if (!(await hunyuan())) { onProgress('⚠ Hunyuan3D is not installed — the product turns as a photo card'); return { photo: photo.file }; }
    const free = memGb();
    if (free < MIN_FREE_GB) {
      onProgress(`⚠ only ${free.toFixed(0)} GB memory free (Hunyuan3D needs ${MIN_FREE_GB}) — the product turns as a photo card this time`);
      return { photo: photo.file };
    }
    onProgress('Making a 3D model of the product (Hunyuan3D-2.1, ~3 min)…');
    const work = join(dir, '.work', `model-${key}`);
    mkdirSync(work, { recursive: true });
    const run = make3d ?? (await import('../../hunyuan3dWorker.js')).run3DWorker;
    await run(inProject(dir, photo.file), work, 'model');
    copyFileSync(join(work, 'model.glb'), join(dir, glb));
    return { photo: photo.file, glb };
  }
  return null;
}

// ── build ──────────────────────────────────────────────────────────────

const ASSET = /^assets\/[\w.-]+\.(png|jpe?g|webp|gif|glb)$/;

/** Logo colour that stays visible on the video's background (else the style's text colour). */
function visibleColor(color, st) {
  if (/^#[0-9a-f]{6}$/i.test(color ?? '') && contrast(color, st.palette.bg) >= 2.2) return color;
  return st.palette.text;
}

export function buildThreeHtml(id, scene, spec, info) {
  const st = info.style ?? resolveStyle({ palette: info.palette });
  const canvas = info.canvas ?? SAFE_AREAS[scene.type] ?? SAFE_AREAS.narrated;
  const narrow = canvas.width < 1000;
  const asset = info.visualAsset ?? {};
  if (LOGO.includes(spec.template) && !asset.shapes) throw new Error('the logo has not been traced');
  const headline = scene.headline ?? '';
  const headH = headline ? (narrow ? 150 : 130) : 0;
  const W = canvas.width, H = canvas.height - headH;
  const dur = info.duration ?? 6;
  const items = spec.items ?? [];
  const at = items.length ? revealTimes(items, info.words ?? [], { firstAt: headline ? 0.8 : 0.4, gap: st.motion.stagger, latest: Math.max(0.4, dur - 1.2) }) : [];
  // Panel / pedestal colour: the style's card colour when it is a solid one, else a neutral for the mode.
  const card = /^#[0-9a-f]{6}$/i.test(st.card.bg ?? '') ? st.card.bg : (st.mode === 'light' ? '#ffffff' : '#1a2130');
  const data = {
    id, W, H, top: headH, dur, seed: seedOf(id), items, at,
    pal: { text: st.palette.text, muted: st.palette.muted, accent: st.palette.accent, bg: st.palette.bg, card, light: st.mode === 'light' },
    ...(LOGO.includes(spec.template) ? { shapes: asset.shapes, points: asset.points, aspect: asset.aspect ?? 1, logoColor: visibleColor(asset.logoColor, st) } : {}),
    ...(spec.template === 'product-turntable' ? { glb: ASSET.test(asset.glb ?? '') ? asset.glb : null, photo: ASSET.test(asset.photo ?? '') ? asset.photo : null } : {}),
  };
  const fs = narrow ? 24 : 30;
  const css = `
  #${id}-h { position: absolute; left: 0; top: 0; margin: 0; ${headCss(st, narrow ? 56 : 68)} max-width: ${W}px; }
  #${id}-cv { position: absolute; left: 0; top: ${headH}px; width: ${W}px; height: ${H}px; }
  .${id}-lab { position: absolute; left: 0; top: 0; opacity: 0; text-align: center; font-family: "${st.font.body}", sans-serif; font-size: ${fs}px; font-weight: 600; line-height: 1.2; color: ${st.palette.text}; pointer-events: none;${st.mode === 'light' ? '' : ' text-shadow: 0 1px 10px rgba(0,0,0,0.6);'} }
  .${id}-lab b { display: block; font-family: "${st.font.display}", sans-serif; color: ${st.palette.accent}; font-size: 0.8em; margin-bottom: 4px; }
  .${id}-side { text-align: left; white-space: nowrap; padding-left: 14px; border-left: 3px solid ${st.palette.accent}; }`;
  const side = spec.template === 'exploded-view';
  const labels = items.map((t, k) => `<div class="${id}-lab${side ? ` ${id}-side` : ''}">${side ? '' : `<b>${k + 1}</b>`}${escRaw(t)}</div>`).join('');
  const body = `${headline ? `<h1 id="${id}-h">${escRaw(headline.replace(/\*/g, ''))}</h1>` : ''}<canvas id="${id}-cv" width="${W}" height="${H}"></canvas>${labels}`;
  const script = [headline ? entrance(st, `#${id}-h`, 0.15, { distance: 30 }) : '', threeScript(spec.template, data)];
  return shell(id, canvas, css, body, script.filter(Boolean).join('\n'), st);
}

export const threeKind = {
  id: 'three',
  label: '3D',
  phase: 'cpu',
  phases: ['cpu', 'gpu'],
  scripts: ['assets/three.hf.min.js'],
  available: () => existsSync(VENDOR),
  plannerHint: 'real-time 3D graphics (use for at most 1-2 scenes, where depth adds something). The headline shows above it; bullets are not shown. spec: { "template": "orbit-reveal" (2-5 key points as floating panels that light up as they are said) | "exploded-view" (2-5 layers of a system or product separating, top layer first — architectures, "what\'s inside") | "logo-extrude" (the attached logo in 3D — only if a logo is attached) | "particles-to-logo" (particles forming the attached logo — only if a logo is attached) | "product-turntable" (an attached product PHOTO turned into a 3D model on a turntable), "items"?: [2-5 short labels, 2-4 words each, in speaking order] (orbit-reveal, exploded-view), "image"?: id of the attached product photo (product-turntable) }',
  validate: (spec, scene) => validateThree(spec, scene),
  prepare: (ctx) => prepareThree(ctx),
  build: (compId, scene, spec, info) => buildThreeHtml(compId, scene, spec, info),
};
