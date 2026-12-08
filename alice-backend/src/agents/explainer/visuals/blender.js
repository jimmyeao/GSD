/**
 * "blender" visual kind — a cinematic 3D clip rendered headless in Blender
 * (docs/video-studio-plan.md, Phase 5). Templates, not free-form bpy
 * (alice-backend/blender/templates/):
 *   product-hero  an attached product photo → Hunyuan3D model on a lit pedestal,
 *                 slow orbit (the photo on a card when there is no model)
 *   logo-3d       the attached logo, traced (logoShape.js) and extruded with a bevel
 *   text-3d       the headline as 3D type, *highlighted* words in the accent colour
 *   isometric-scene  2-5 labelled elements on a platform (isometric camera), rising in
 *                 as the narration names them, joined by glowing connectors; an element
 *                 with an attached photo becomes its Hunyuan3D model
 *
 * Phases: cpu → one still frame for the animatic, with Cycles on the CPU
 * (~3 s; never touches the GPU while the LLM may be serving); gpu → the full
 * clip with EEVEE, RGBA PNG sequence → VP9 WebM with alpha, played over the
 * style's background — only after ctx.ensureGpu(), i.e. with the LLM paused
 * (a Blender render next to live vLLM inference preceded a vLLM crash). Clips and stills are content-hashed by every
 * input (spec, size, length, colours, model, template source).
 */

import { existsSync, readFileSync, writeFileSync, mkdirSync, rmSync, copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { shell, escRaw, r2, revealTimes } from '../layouts.js';
import { resolveStyle, headCss, entrance } from '../styles.js';
import { SAFE_AREAS, alignScriptWords, safeArea } from '../timeline.js';
import { traceLogo } from './logoShape.js';
import { inProject, productPhoto, ensureProductModel, availableGb } from './productModel.js';
import { visibleColor } from './three.js';
import { runBlender, encodeAlphaWebm, blenderAvailable, RENDER_SCRIPT, TEMPLATE_DIR } from './blenderRun.js';

export const BLENDER_TEMPLATES = ['product-hero', 'logo-3d', 'text-3d', 'isometric-scene'];
const MAX_ITEM_MODELS = 2; // each Hunyuan3D model is ~4 min and ~32 GB
const HDRIS = ['studio', 'city', 'sunset', 'night', 'interior', 'sunrise', 'courtyard', 'forest'];
const FPS = 30;
const MAX_TEXT = 64; // text_3d.py wraps anything past ~26 characters onto two lines
const MIN_FREE_GB = 6; // EEVEE + the clip's frames
const FONTS = {
  sans: ['/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf', '/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf'],
  serif: ['/usr/share/fonts/truetype/liberation/LiberationSerif-Bold.ttf', '/usr/share/fonts/truetype/dejavu/DejaVuSerif-Bold.ttf'],
};
const SERIF = /playfair|serif|garamond|lora|merriweather|georgia|dm serif|libre baskerville|cormorant/i;

/** Untrusted planner spec → clean spec, or { error }. */
export function validateBlender(spec, scene = {}) {
  const template = BLENDER_TEMPLATES.includes(spec?.template) ? spec.template : null;
  if (!template) return { error: `template must be one of ${BLENDER_TEMPLATES.join(', ')}` };
  const out = { template, hdri: HDRIS.includes(spec.hdri) ? spec.hdri : 'studio', quality: spec.quality === 'hero' ? 'hero' : 'standard' };
  if (template === 'product-hero') {
    if (!/^img\d{1,3}$/.test(String(spec.image ?? ''))) return { error: 'product-hero needs "image": the id of an attached product photo' };
    out.image = spec.image;
  }
  if (template === 'isometric-scene') {
    const raw = [spec.items, scene.steps, scene.bullets].find(a => Array.isArray(a) && a.length >= 2) ?? [];
    let models = 0;
    out.items = raw.slice(0, 5).map((it) => {
      const label = String(typeof it === 'string' ? it : it?.label ?? '').replace(/[*<>\n\r]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 28);
      const image = typeof it === 'object' && /^img\d{1,3}$/.test(String(it?.image ?? '')) && models < MAX_ITEM_MODELS ? (models++, it.image) : null;
      return label ? { label, ...(image ? { image } : {}) } : null;
    }).filter(Boolean);
    if (out.items.length < 2) return { error: 'isometric-scene needs 2-5 labelled items' };
  }
  if (template === 'text-3d') {
    const text = String(spec.text ?? scene.headline ?? '').replace(/[<>\n\r]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!text.replace(/\*/g, '')) return { error: 'text-3d needs text (or a headline)' };
    out.text = text.length > MAX_TEXT ? text.slice(0, MAX_TEXT).replace(/\s+\S*$/, '') : text;
  }
  return { spec: out };
}

/** Where the clip goes in the scene: the graphics canvas minus the HTML headline (text-3d is its own headline). */
export function clipBox(scene, spec, canvas = SAFE_AREAS[scene.type] ?? SAFE_AREAS.narrated) {
  const headH = spec.template !== 'text-3d' && scene.headline ? (canvas.width < 1000 ? 150 : 130) : 0;
  // Even dimensions for the encoder.
  return { width: canvas.width - (canvas.width % 2), height: (canvas.height - headH) - ((canvas.height - headH) % 2), headH };
}

let templateHash = null;
const sourceHash = () => (templateHash ??= createHash('sha1').update(['common.py', 'render.py'].map(f => readFileSync(join(RENDER_SCRIPT, '..', f), 'utf8')).join('')
  + BLENDER_TEMPLATES.map(t => readFileSync(join(TEMPLATE_DIR, `${t.replace(/-/g, '_')}.py`), 'utf8')).join('')).digest('hex').slice(0, 8));

/** The JSON spec render.py gets (paths absolute), and its cache key. */
export function renderSpec({ dir, scene, spec, plan, duration, inputs }) {
  const st = resolveStyle(plan ?? {});
  // The plan-aware area: beside the host circle a presenter scene has ~1190px, not the panel layout's 660.
  const box = clipBox(scene, spec, safeArea(scene, plan));
  const frames = Math.max(1, Math.ceil(((duration ?? 6) + 0.3) * FPS));
  const card = /^#[0-9a-f]{6}$/i.test(st.card.bg ?? '') ? st.card.bg : (st.mode === 'light' ? '#ffffff' : '#1a2130');
  const colors = { accent: st.palette.accent, text: st.palette.text, card, logo: visibleColor(inputs.logoColor, st) };
  const font = (SERIF.test(st.font.display) ? FONTS.serif : FONTS.sans).find(existsSync) ?? null;
  const hero = spec.quality === 'hero';
  const json = {
    template: spec.template, width: box.width, height: box.height, fps: FPS, frames,
    engine: hero ? 'cycles' : 'eevee', samples: hero ? 48 : 32, hdri: spec.hdri, colors,
    ...(spec.template === 'text-3d' ? { text: spec.text, font } : {}),
    ...(spec.template === 'isometric-scene' ? {
      font,
      items: spec.items.map((it, k) => ({ label: it.label, ...(inputs.models?.[k] ? { glb: inProject(dir, inputs.models[k]) } : {}) })),
      // Each element rises in as the narration names it (evenly spaced without word timings).
      reveal: revealTimes(spec.items.map(it => it.label), inputs.words ?? [], { firstAt: 0.5, gap: 0.6, latest: Math.max(0.6, (duration ?? 6) - 1.5) }).map(t => Math.max(1, Math.round(t * FPS))),
    } : {}),
    ...(inputs.shapes ? { shapes: inputs.shapes, aspect: inputs.aspect } : {}),
    ...(inputs.glb ? { glb: inProject(dir, inputs.glb) } : {}),
    ...(inputs.photo && !inputs.glb ? { photo: inProject(dir, inputs.photo) } : {}),
  };
  // Cache key: project-relative inputs (absolute paths differ between project copies).
  const keyed = { ...json, glb: inputs.glb ?? null, photo: inputs.photo ?? null, items: json.items?.map((it, k) => ({ label: it.label, glb: inputs.models?.[k] ?? null })), src: sourceHash() };
  const key = createHash('sha1').update(JSON.stringify(keyed)).digest('hex').slice(0, 12);
  return { json, key, frames };
}

async function inputsFor(ctx, deps) {
  const { dir, spec, images, phase, asset, onProgress } = ctx;
  if (spec.template === 'logo-3d') {
    const logo = images.find(i => i.kind === 'logo');
    if (!logo) throw new Error('no logo is attached to this video');
    const t = await (deps.trace ?? traceLogo)(inProject(dir, logo.file));
    return { shapes: t.shapes, aspect: t.aspect, logoColor: t.color };
  }
  if (spec.template === 'isometric-scene') {
    const models = [];
    for (const [k, it] of spec.items.entries()) {
      if (!it.image) continue;
      if (phase === 'cpu') {
        const { glb, have } = productPhoto(dir, images, it.image);
        if (have) models[k] = glb;
      } else {
        models[k] = (await ensureProductModel(dir, images, it.image, { onProgress, ensureGpu: ctx.ensureGpu }, deps)).glb;
      }
    }
    // Word timings from the script and the voice length — the same estimate the animatic
    // uses (the full render's whisper timings come after the GPU phase).
    const len = asset?.voiceDur ?? asset?.clipDur ?? asset?.ttsDur;
    return { models, words: len ? alignScriptWords(ctx.scene.speech ?? '', [], len) : [] };
  }
  if (spec.template === 'product-hero') {
    if (phase === 'cpu') {
      const { photo, glb, have } = productPhoto(dir, images, spec.image);
      return { photo: photo.file, ...(have ? { glb } : {}) };
    }
    return ensureProductModel(dir, images, spec.image, { onProgress, ensureGpu: ctx.ensureGpu }, deps);
  }
  return {};
}

/**
 * @param {object} ctx  registry prepare ctx: { dir, index, scene, spec, images, phase, plan, duration, onProgress }
 * @param {object} [deps]  injectable for tests: { run, encode, trace, make3d, hunyuan, memGb }
 */
export async function prepareBlender(ctx, deps = {}) {
  const { dir, index, scene, spec, phase, onProgress = () => {} } = ctx;
  const { run = runBlender, encode = encodeAlphaWebm, memGb = availableGb } = deps;
  const inputs = await inputsFor({ ...ctx, images: ctx.images ?? [] }, deps);
  const { json, key, frames } = renderSpec({ ...ctx, inputs });
  const clip = `assets/blender-${key}.webm`;
  const still = `assets/blender-${key}-still.png`;
  const done = (extra = {}) => ({ ...(existsSync(join(dir, still)) ? { still } : {}), ...(existsSync(join(dir, clip)) ? { clip, clipSeconds: r2(frames / FPS) } : {}), ...extra });
  if (existsSync(join(dir, clip))) return done();
  const work = join(dir, '.work', `blender-${key}${phase === 'cpu' ? '-still' : ''}`);
  rmSync(work, { recursive: true, force: true });
  mkdirSync(work, { recursive: true });
  const specFile = join(work, 'spec.json');
  if (phase === 'cpu') {
    if (existsSync(join(dir, still))) return done();
    onProgress(`Scene ${index + 1}: Blender preview frame…`);
    // Cycles on the CPU (24 spp, denoised): the preview never touches the GPU.
    writeFileSync(specFile, JSON.stringify({ ...json, engine: 'cycles-cpu', samples: 24, still: Math.max(1, Math.round(frames * 0.6)) }));
    reportFit(await run(specFile, work, { timeoutMs: 180_000, env: { CUDA_VISIBLE_DEVICES: '' } }), index, onProgress);
    copyFileSync(join(work, 'still.png'), join(dir, still));
    return done();
  }
  await (ctx.ensureGpu ?? (async () => {}))(); // LLM paused, ComfyUI's models freed
  if (memGb() < MIN_FREE_GB) throw new Error(`only ${memGb().toFixed(0)} GB memory free — not enough for a Blender render`);
  onProgress(`Scene ${index + 1}: rendering the Blender clip (${frames} frames, ${json.engine === 'cycles' ? 'Cycles' : 'EEVEE'})…`);
  writeFileSync(specFile, JSON.stringify(json));
  const t0 = Date.now();
  reportFit(await run(specFile, work, { timeoutMs: Math.max(180_000, frames * (json.engine === 'cycles' ? 8_000 : 3_000)) }), index, onProgress);
  await encode(work, FPS, join(dir, clip));
  onProgress(`Scene ${index + 1}: Blender clip done in ${Math.round((Date.now() - t0) / 1000)} s`);
  rmSync(work, { recursive: true, force: true });
  return done();
}

/** Report render.py's frame guard ("ALICE_FIT zoom=0.870 clipped=0"). */
export function reportFit(out, index, onProgress) {
  const m = /ALICE_FIT zoom=([\d.]+) clipped=(\d)/.exec(String(out ?? ''));
  if (!m) return null;
  const fit = { zoom: Number(m[1]), clipped: m[2] === '1' };
  if (fit.clipped) onProgress(`⚠ Scene ${index + 1}: the 3D clip still touches the frame edge after zooming out — try fewer or shorter items`);
  else if (fit.zoom < 0.999) onProgress(`Scene ${index + 1}: widened the 3D camera (×${fit.zoom.toFixed(2)}) to keep everything in frame`);
  return fit;
}

// ── build ──────────────────────────────────────────────────────────────

const ASSET = /^assets\/blender-[0-9a-f]{12}(-still\.png|\.webm)$/;

export function buildBlenderHtml(id, scene, spec, info) {
  const st = info.style ?? resolveStyle({ palette: info.palette });
  const canvas = info.canvas ?? SAFE_AREAS[scene.type] ?? SAFE_AREAS.narrated;
  const narrow = canvas.width < 1000;
  const box = clipBox(scene, spec, canvas);
  const asset = info.visualAsset ?? {};
  const dur = info.duration ?? 6;
  const clip = ASSET.test(asset.clip ?? '') ? asset.clip : null;
  const still = ASSET.test(asset.still ?? '') ? asset.still : null;
  const head = box.headH ? `<h1 id="${id}-h">${escRaw(scene.headline.replace(/\*/g, ''))}</h1>` : '';
  const media = clip
    ? `<video id="${id}-vid" src="${escRaw(clip)}" muted playsinline data-has-audio="false" data-volume="0" data-start="0" data-duration="${r2(Math.min(dur, asset.clipSeconds ?? dur))}" data-track-index="0"></video>`
    : still
      ? `<img id="${id}-still" src="${escRaw(still)}" alt="" />`
      : `<div id="${id}-ph"><span>3D clip (Blender) — rendered in the full video</span></div>`;
  const css = `
  #${id}-h { position: absolute; left: 0; top: 0; margin: 0; ${headCss(st, narrow ? 56 : 68)} max-width: ${canvas.width}px; }
  #${id}-vid, #${id}-still { position: absolute; left: 0; top: ${box.headH}px; width: ${box.width}px; height: ${box.height}px; object-fit: contain; }
  #${id}-ph { position: absolute; left: 0; top: ${box.headH}px; width: ${box.width}px; height: ${box.height}px; display: flex; align-items: center; justify-content: center;
    border: 2px dashed ${st.palette.muted}; border-radius: 18px; box-sizing: border-box; color: ${st.palette.muted}; font-family: "${st.font.body}", sans-serif; font-size: ${narrow ? 22 : 28}px; }`;
  const script = [
    box.headH ? entrance(st, `#${id}-h`, 0.15, { distance: 30 }) : '',
    // The still stands in for motion in the animatic: a slow push.
    still && !clip ? `  tl.fromTo("#${id}-still", { scale: 1 }, { scale: 1.05, duration: ${r2(Math.max(1, dur))}, ease: "none" }, 0);` : '',
    !clip && !still ? `  tl.fromTo("#${id}-ph", { opacity: 0 }, { opacity: 1, duration: 0.4 }, 0.1);` : '',
  ];
  return shell(id, canvas, css, `${head}${media}`, script.filter(Boolean).join('\n'), st);
}

export const blenderKind = {
  id: 'blender',
  label: 'Blender 3D clip',
  phase: 'gpu',
  phases: ['cpu', 'gpu'],
  available: () => blenderAvailable(),
  plannerHint: 'a cinematic, photoreal 3D clip rendered in Blender — slower to make, so use it at most once per video, for a hero moment. The headline shows above it, except text-3d (which IS the headline, in 3D). spec: { "template": "product-hero" (an attached product PHOTO as a 3D model on a lit pedestal) | "logo-3d" (the attached logo extruded in 3D — only if a logo is attached) | "text-3d" (the headline as 3D type; *asterisks* mark accent words) | "isometric-scene" (2-5 parts of a system or steps of a workflow as a little 3D diorama, each rising in as it is named), "image"?: id of the attached product photo (product-hero), "items"?: [2-5 short labels in speaking order, or {"label", "image"} to show an attached product photo as that part] (isometric-scene), "hdri"?: "studio" | "city" | "sunset" | "night" | "interior" (lighting mood) }',
  validate: (spec, scene) => validateBlender(spec, scene),
  prepare: (ctx) => prepareBlender(ctx),
  build: (compId, scene, spec, info) => buildBlenderHtml(compId, scene, spec, info),
};
