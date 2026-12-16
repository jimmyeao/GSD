/**
 * "generated" visual kind — AI-generated, full-bleed documentary footage
 * (genMedia.js): a still per shot (the founder kept consistent from his
 * portrait) animated with LTX image-to-video. The Film format makes every
 * story scene one of these.
 *
 * Phase gpu, in two stages:
 *   storyboard  only the still (the animatic shows it with a camera move, so
 *               the look is approved before the long render)
 *   render      the still (cached) + the clip, sized to the final scene length
 *
 * The footage itself sits on the ROOT timeline (rootLayer, like the presenter
 * clip) — HyperFrames mixes audio from root media only, and the clip's own
 * sound plays as low ambience. The scene composition holds just the overlay:
 * a documentary lower-third and a bottom shade so captions stay readable.
 *
 * Split screen (spec.split = { shot, cast, grade }): two futures from one
 * moment, side by side — the left half is the main shot (the worse path,
 * cold), the right half the split shot (the better path, warm), wiped in
 * from the centre behind a divider. Each half is its own still + clip.
 */

import { shell, escRaw, r2 } from '../layouts.js';
import { resolveStyle } from '../styles.js';
import { makeStill, makeClip, ensurePortrait } from '../genMedia.js';

export const CAMERAS = ['push-in', 'pan', 'handheld', 'static', 'orbit'];
export const GRADES = ['none', 'cold', 'warm'];
const MAX_SHOT = 300;
const MAX_TAKE = 9;
const ASSET = /^assets\/gen-[0-9a-f]{12}(-still\.png|\.mp4)$/;
const W = 1920, H = 1080;

/** A shot prompt that can't paint quoted text, markdown or the brand name. */
export function cleanShot(text, plan) {
  const brand = String(plan?.title ?? '').split(/[\s—–-]+/)[0].replace(/[^\p{L}\p{N}]/gu, '');
  let s = String(text ?? '').replace(/["“][^"”]*["”]/g, ' ').replace(/[*_`#<>{}[\]]/g, ' ');
  if (brand.length > 2) s = s.replace(new RegExp(`\\b${brand}\\b`, 'gi'), ' ');
  s = s.replace(/\b(text|logos?|captions?|typography|lettering|subtitles?)\b/gi, ' ').replace(/\s+([,.])/g, '$1').replace(/\s{2,}/g, ' ').trim();
  if (s.length > MAX_SHOT) s = s.slice(0, MAX_SHOT).replace(/\s+\S*$/, '');
  return s.replace(/[\s,.;]+$/, '');
}

/** Untrusted spec → clean spec, or { error }. */
export function validateGenerated(spec, scene = {}, plan = null) {
  const shot = cleanShot(spec?.shot ?? scene.visual_idea ?? scene.headline, plan);
  if (shot.length < 12) return { error: 'generated needs a "shot": who/what is in frame, where, doing what' };
  const pick = (v, list, d) => (list.includes(v) ? v : d);
  const amb = Number(spec?.ambience);
  const split = spec?.split && typeof spec.split === 'object' ? cleanShot(spec.split.shot, plan) : '';
  if (spec?.split && split.length < 12) return { error: 'a split screen needs a "split.shot" for its right half' };
  return {
    spec: {
      shot,
      cast: spec?.cast === undefined ? true : !!spec.cast,
      camera: pick(spec?.camera, CAMERAS, 'push-in'),
      grade: pick(spec?.grade, GRADES, split ? 'cold' : 'none'),
      ambience: Number.isFinite(amb) ? Math.round(Math.min(1, Math.max(0, amb)) * 100) / 100 : 0.6, // LTX ambience is quiet (~-39 dB mean)
      take: Math.min(MAX_TAKE, Math.max(0, Math.floor(Number(spec?.take) || 0))),
      ...(split ? { split: { shot: split, cast: spec.split.cast === undefined ? true : !!spec.split.cast, grade: pick(spec.split.grade, GRADES, 'warm') } } : {}),
    },
  };
}

/**
 * The shot(s) a spec is made of: itself, or its two split-screen halves
 * (each framed for half the frame; `half` changes their prompts and files).
 */
export function shotHalves(spec) {
  if (!spec?.split) return [spec];
  const { split, ...main } = spec;
  return [{ ...main, half: true }, { ...main, ...split, half: true }];
}

export const GRADE_FILTER = {
  none: 'none',
  cold: 'saturate(0.4) contrast(0.92) brightness(0.86) hue-rotate(-10deg)',
  warm: 'saturate(1.12) sepia(0.12) contrast(1.05) brightness(1.03)',
};

// Ken Burns move per camera, for the still (animatic) — the clip moves by itself.
const STILL_MOVE = {
  'push-in': ['{ scale: 1.0 }', '{ scale: 1.1 }'],
  pan: ['{ scale: 1.08, x: -50 }', '{ scale: 1.08, x: 50 }'],
  handheld: ['{ scale: 1.06, x: -10, y: 6 }', '{ scale: 1.08, x: 12, y: -6 }'],
  static: ['{ scale: 1.02 }', '{ scale: 1.03 }'],
  orbit: ['{ scale: 1.1, x: 40, rotation: 0.6 }', '{ scale: 1.04, x: -40, rotation: -0.6 }'],
};

/**
 * Root-timeline media for scene i: the clip (with its ambience), else the
 * still with a camera move, else nothing (the world shows, plus the overlay's
 * placeholder label).
 * @returns {{ html: string, tweens: string[] }}
 */
export function genRootLayer(i, spec, asset = {}, slot, held, fadeIn = 0, fadeOut = 0, side = '') {
  if (spec.split) {
    // Right half: muted (two audible clips may not overlap on one track), wiped in from the centre.
    const [l, r] = shotHalves(spec);
    const left = genRootLayer(i, l, asset, slot, held, fadeIn, fadeOut, 'gen-l');
    const right = genRootLayer(`${i}-r`, { ...r, ambience: 0 }, { still: asset.still2, clip: asset.clip2, clipSeconds: asset.clipSeconds }, slot, held, 0, fadeOut, 'gen-r');
    if (!right.html) return left;
    right.tweens.push(`tl.fromTo("#gen-${i}-r", { clipPath: "inset(0% 100% 0% 0%)" }, { clipPath: "inset(0% 0% 0% 0%)", duration: 0.9, ease: "power3.inOut" }, ${r2(slot.start + 0.5)});`);
    return { html: `${left.html}\n${right.html}`, tweens: [...left.tweens, ...right.tweens] };
  }
  const clip = ASSET.test(asset.clip ?? '') && asset.clip.endsWith('.mp4') ? asset.clip : null;
  const still = ASSET.test(asset.still ?? '') && asset.still.endsWith('.png') ? asset.still : null;
  if (!clip && !still) return { html: '', tweens: [] };
  const filter = GRADE_FILTER[spec.grade] ?? 'none';
  const base = `id="gen-${i}" class="clip gen${side ? ` ${side}` : ''}" data-start="${slot.start}" data-duration="${held}" data-track-index="1" style="filter: ${filter};${fadeIn || side === 'gen-r' ? ' opacity: 0;' : ''}"`;
  const tweens = [];
  if (side === 'gen-r') tweens.push(`tl.set("#gen-${i}", { opacity: 1 }, ${slot.start});`);
  if (fadeIn) tweens.push(`tl.fromTo("#gen-${i}", { opacity: 0 }, { opacity: 1, duration: ${r2(fadeIn)}, ease: "power1.out" }, ${slot.start});`);
  if (fadeOut) tweens.push(`tl.to("#gen-${i}", { opacity: 0, duration: ${r2(fadeOut)}, ease: "power1.in" }, ${r2(held - fadeOut + slot.start)});`);
  if (clip) {
    // A clip whose own sound has speech in it plays muted (genMedia clipVoices).
    const vol = asset.voices || side === 'gen-r' ? 0 : Math.min(1, Math.max(0, Number(spec.ambience) || 0));
    const dur = r2(Math.min(held, asset.clipSeconds || held));
    return { html: `<video ${base.replace(`data-duration="${held}"`, `data-duration="${dur}"`)} src="${escRaw(clip)}" playsinline data-has-audio="${vol > 0}" data-volume="${vol}"></video>`, tweens };
  }
  const [from, to] = STILL_MOVE[spec.camera] ?? STILL_MOVE['push-in'];
  tweens.push(`tl.fromTo("#gen-img-${i}", ${from}, { ...${to}, duration: ${r2(held)}, ease: "none" }, ${slot.start});`);
  return { html: `<div ${base}><img id="gen-img-${i}" src="${escRaw(still)}" alt="" /></div>`, tweens };
}


/** Scene overlay: bottom shade + lower-third headline (+ a label while there's no footage yet). */
export function buildGeneratedHtml(id, scene, spec, info) {
  const st = info.style ?? resolveStyle({ palette: info.palette });
  const canvas = info.canvas ?? { width: W, height: H };
  const asset = info.visualAsset ?? {};
  const dur = info.duration ?? 6;
  const pending = !ASSET.test(asset.clip ?? '') && !ASSET.test(asset.still ?? '');
  const split = !!spec.split && !pending;
  // Quiet (cinema) style: no lower-thirds — the footage and the voiceover carry it.
  const head = st.quiet ? '' : String(scene.headline ?? '').replace(/\*/g, '').trim();
  const hex = (c, d) => (/^#[0-9a-f]{6}$/i.test(c ?? '') ? c : d);
  const accent = hex(st.palette.accent, '#4cc9f0');
  const html = `<div id="${id}-shade"></div>${split ? `<div id="${id}-div"></div>` : ''}${head ? `<div id="${id}-lt"><div id="${id}-rule"></div><div id="${id}-h">${escRaw(head)}</div></div>` : ''}${pending ? `<div id="${id}-ph"><span>🎬 Generated shot</span><p>${escRaw(spec.shot)}</p></div>` : ''}`;
  const css = `
  #${id}-shade { position: absolute; left: 0; right: 0; bottom: 0; height: 46%; background: linear-gradient(0deg, rgba(0,0,0,0.72), rgba(0,0,0,0.28) 55%, transparent); }
  #${id}-lt { position: absolute; left: 120px; bottom: 230px; display: flex; align-items: center; gap: 22px; }
  #${id}-rule { width: 6px; height: 64px; background: ${accent}; border-radius: 3px; }
  #${id}-h { font-family: "${st.font.display}", sans-serif; font-weight: 700; font-size: 52px; letter-spacing: 0.01em; color: #ffffff; text-shadow: 0 2px 18px rgba(0,0,0,0.6); max-width: ${canvas.width - 400}px; }
  #${id}-ph { position: absolute; left: 50%; top: 38%; transform: translate(-50%, -50%); width: 1100px; padding: 36px 44px; box-sizing: border-box; border: 2px dashed rgba(255,255,255,0.5); border-radius: 18px;
    background: rgba(0,0,0,0.45); color: #ffffff; font-family: "${st.font.body}", sans-serif; text-align: center; }
  #${id}-div { position: absolute; left: ${canvas.width / 2 - 3}px; top: 0; width: 6px; height: 100%; background: #ffffff; box-shadow: 0 0 24px rgba(255,255,255,0.55); transform-origin: 50% 50%; }
  #${id}-ph span { font-size: 30px; font-weight: 700; } #${id}-ph p { margin: 14px 0 0; font-size: 24px; line-height: 1.4; opacity: 0.85; }`;
  const out = r2(Math.max(1.2, dur - 0.7));
  const script = [
    `  tl.fromTo("#${id}-shade", { opacity: 0 }, { opacity: 1, duration: 0.6 }, 0);`,
    head ? `  tl.fromTo("#${id}-rule", { scaleY: 0 }, { scaleY: 1, duration: 0.45, ease: "power3.out" }, 0.35);\n  tl.fromTo("#${id}-h", { opacity: 0, x: -24 }, { opacity: 1, x: 0, duration: 0.6, ease: "power3.out" }, 0.45);\n  tl.to("#${id}-lt", { opacity: 0, duration: 0.5 }, ${out});` : '',
    split ? `  tl.fromTo("#${id}-div", { scaleY: 0 }, { scaleY: 1, duration: 0.5, ease: "power3.out" }, 0.1);` : '',
    pending ? `  tl.fromTo("#${id}-ph", { opacity: 0 }, { opacity: 1, duration: 0.4 }, 0.1);` : '',
  ];
  return shell(id, canvas, css, html, script.filter(Boolean).join('\n'), st);
}

/**
 * @param {object} ctx  registry prepare ctx (+ stage, portraitFile, seed)
 * @param {object} [deps]  { still, clip, portrait } — injectable for tests
 */
export async function prepareGenerated(ctx, deps = {}) {
  const { dir, index, spec, plan, duration, stage = 'render', ensureGpu, onProgress = () => {}, seed } = ctx;
  const { still: stillFn = makeStill, clip: clipFn = makeClip, portrait = ensurePortrait } = deps;
  const halves = shotHalves(spec);
  const portraitFile = halves.some(h => h.cast) ? await portrait(dir, plan, { chosen: ctx.portraitFile, seed, ensureGpu, onProgress }) : null;
  const out = { portraitFile };
  for (const [k, half] of halves.entries()) {
    const n = k ? '2' : '';
    const pf = half.cast ? portraitFile : null;
    onProgress(`Scene ${index + 1}: still for "${half.shot.slice(0, 60)}"${halves.length > 1 ? ` (${k ? 'right' : 'left'} half)` : ''}…`);
    out[`still${n}`] = await stillFn(dir, half, plan, { portraitFile: pf, seed, ensureGpu });
    if (stage === 'storyboard') continue;
    onProgress(`Scene ${index + 1}: animating the shot (${r2(duration ?? 6)}s)…`);
    const c = await clipFn(dir, out[`still${n}`], half, duration, { ensureGpu, onProgress });
    Object.assign(out, k ? { clip2: c.clip, voices2: c.voices } : c);
  }
  return out;
}

export const generatedKind = {
  id: 'generated',
  label: 'Generated footage',
  phase: 'gpu',
  fullBleed: true,
  available: () => true,
  plannerHint: 'AI-generated cinematic footage filling the whole frame (the headline becomes a lower-third) — for story moments: people, places, actions. spec: { "shot": one sentence of who/what is in frame, where, doing what, and the light (no text, no brand names), "cast": true if the presenter/founder is in the shot, "camera": "push-in" | "pan" | "handheld" | "static" | "orbit", "grade": "none" | "cold" | "warm" }',
  validate: (spec, scene) => validateGenerated(spec, scene),
  prepare: (ctx) => prepareGenerated(ctx),
  build: (compId, scene, spec, info) => buildGeneratedHtml(compId, scene, spec, info),
  rootLayer: (...args) => genRootLayer(...args),
};
