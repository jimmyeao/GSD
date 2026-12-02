/**
 * Hand-drawn primitives (Rough.js, MIT) baked to static inline SVG at
 * compose time — no runtime script, no randomness in the composition.
 *
 * Rough.js jitters every stroke from a seed; we derive the seed from the
 * element id (seedOf), so the same project always composes byte-identical
 * HTML and frames don't "boil". Every stroked path gets pathLength="1" and
 * a full dash offset, so a GSAP strokeDashoffset 1→0 tween draws it on
 * (drawTween) — the same pattern as the marker effect in effects.js.
 */

import rough from 'roughjs';

const gen = rough.generator();
const r1 = (n) => Math.round(n * 10) / 10;
const r2 = (n) => Math.round(n * 100) / 100;
const SHAPES = new Set(['rectangle', 'ellipse', 'circle', 'line', 'linearPath', 'polygon', 'curve', 'path']);

/** Stable 31-bit seed (FNV-1a) for an element id; never 0 (Rough treats 0 as "random"). */
export function seedOf(key) {
  let h = 0x811c9dc5;
  for (const c of String(key)) { h ^= c.codePointAt(0); h = Math.imul(h, 0x01000193); }
  return ((h >>> 0) % 0x7ffffffe) + 1;
}

/** Rough styling for a resolved style: wobbly for sketch styles, clean geometry otherwise. */
export function roughness(style) {
  return style?.card?.rough
    ? { roughness: 1.25, bowing: 1 }
    : { roughness: 0, bowing: 0, disableMultiStroke: true, disableMultiStrokeFill: true };
}

/**
 * One shape → path list, outline vs fill kept apart. `opts.seed` is required (determinism).
 * @param {{type: string, args: any[], opts: object}} shape
 * @returns {{d: string, kind: 's'|'f', stroke: string, strokeWidth: number, fill: string}[]}
 *   kind 's' = outline (drawn on), 'f' = fill (hachure strokes or solid; faded in)
 */
export function roughPaths({ type, args, opts }) {
  if (!SHAPES.has(type)) throw new Error(`unknown rough shape "${type}"`);
  if (!opts?.seed) throw new Error('rough shapes need a fixed seed');
  const drawable = gen[type](...args, opts);
  const o = drawable.options;
  return drawable.sets.map((set) => {
    const d = gen.opsToPath(set).replace(/-?\d+\.\d+(e-?\d+)?/g, m => String(r1(Number(m))));
    if (set.type === 'fillPath') return { d, kind: 'f', stroke: 'none', strokeWidth: 0, fill: o.fill };
    if (set.type === 'fillSketch') return { d, kind: 'f', stroke: o.fill, strokeWidth: o.fillWeight > 0 ? o.fillWeight : o.strokeWidth / 2, fill: 'none' };
    return { d, kind: 's', stroke: o.stroke, strokeWidth: o.strokeWidth, fill: 'none' };
  });
}

/**
 * Paths as SVG elements. Outlines get class `${cls}-s` and the draw-on dash;
 * fills get `${cls}-f` (drawTween fades them in).
 */
export function svgPaths(paths, { cls = 'rk', draw = true, nonScaling = false } = {}) {
  const ns = nonScaling ? ' vector-effect="non-scaling-stroke"' : '';
  return paths.map((p) => {
    const dash = p.kind === 's' && draw ? ' pathLength="1" stroke-dasharray="1" stroke-dashoffset="1"' : '';
    return `<path class="${cls}-${p.kind}" d="${p.d}" stroke="${p.stroke}" stroke-width="${r2(p.strokeWidth)}" fill="${p.fill}" stroke-linecap="round" stroke-linejoin="round"${ns}${dash}/>`;
  }).join('');
}

/**
 * A whole inline <svg> of rough shapes.
 * @param {{id?: string, cls?: string, width: number, height: number, shapes: object[], preserve?: string,
 *          nonScaling?: boolean, draw?: boolean, style?: string}} o
 */
export function roughSvg({ id, cls = 'rk', width, height, shapes, preserve, nonScaling = false, draw = true, style = '' }) {
  const body = shapes.map(s => (s.group
    ? `<g id="${s.group}">${svgPaths(roughPaths(s), { cls, draw, nonScaling })}</g>`
    : svgPaths(roughPaths(s), { cls, draw, nonScaling }))).join('');
  const attrs = [id ? `id="${id}"` : '', `class="${cls}"`, `width="${width}"`, `height="${height}"`, `viewBox="0 0 ${width} ${height}"`,
    preserve ? `preserveAspectRatio="${preserve}"` : '', style ? `style="${style}"` : ''].filter(Boolean).join(' ');
  return `<svg ${attrs}>${body}</svg>`;
}

/**
 * GSAP tween drawing the outline(s) under `sel` on; with `fill`, also fades
 * the shape's fill in (only pass it for filled shapes — a tween on a missing
 * target is a runtime warning in hyperframes check).
 */
export function drawTween(sel, at, { dur = 0.7, cls = 'rk', ease = 'power2.inOut', fill = false } = {}) {
  const draw = `  tl.fromTo("${sel} .${cls}-s", { strokeDashoffset: 1 }, { strokeDashoffset: 0, duration: ${r2(dur)}, ease: "${ease}" }, ${r2(at)});`;
  return fill ? `${draw}\n  tl.fromTo("${sel} .${cls}-f", { opacity: 0 }, { opacity: 1, duration: ${r2(dur * 0.6)}, ease: "power1.out" }, ${r2(at + dur * 0.5)});` : draw;
}
