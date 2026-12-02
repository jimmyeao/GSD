/**
 * "diagram" visual kind — a boxes-and-arrows diagram drawn on screen as the
 * narration names each part (docs/video-studio-plan.md, Phase 1b).
 *
 * The planner writes a small spec in our own schema (Excalidraw's JSON is
 * far too verbose for the local model); validate() cleans it, diagramLayout
 * places it, and it's drawn with Rough.js — the renderer Excalidraw itself
 * uses — as static SVG with a draw-on stroke per node and edge. Sketch
 * styles get the hand-drawn wobble; every other style the same diagram with
 * clean geometric lines in its own colours and fonts.
 *
 * Compose phase: nothing to prepare, so it works in the animatic too.
 */

import { shell, escRaw, revealTimes, r2 } from '../layouts.js';
import { resolveStyle, headCss, entrance } from '../styles.js';
import { SAFE_AREAS } from '../timeline.js';
import { roughSvg, roughness, seedOf, drawTween } from '../sketch.js';
import { layoutDiagram, LIMITS, LAYOUT_TYPES } from './diagramLayout.js';

const SHAPES = ['box', 'ellipse', 'diamond'];
const clean = (s, max) => {
  const t = String(s ?? '').replace(/[*<>]/g, '').replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max + 1).replace(/\s+\S*$/, '');
  return (cut.length >= max * 0.6 ? cut : t.slice(0, max)).trim();
};
const slug = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24);

/** Untrusted planner spec → clean spec, or { error }. */
export function validateDiagram(spec) {
  const rawNodes = Array.isArray(spec?.nodes) ? spec.nodes : [];
  const nodes = [];
  const lookup = new Map(); // id / label / 1-based index → node id
  for (const raw of rawNodes) {
    if (nodes.length >= LIMITS.nodes) break;
    const label = clean(typeof raw === 'string' ? raw : raw?.label ?? raw?.text ?? raw?.id, LIMITS.label);
    if (!label) continue;
    let id = slug(typeof raw === 'object' && raw?.id ? raw.id : label) || `n${nodes.length + 1}`;
    while (nodes.some(n => n.id === id)) id = `${id}-${nodes.length + 1}`;
    const shape = SHAPES.includes(raw?.shape) ? raw.shape : 'box';
    nodes.push({ id, label, shape });
    for (const key of [raw?.id, label, String(nodes.length)]) {
      const k = String(key ?? '').toLowerCase().trim();
      if (k && !lookup.has(k)) lookup.set(k, id);
    }
    lookup.set(id, id);
  }
  if (nodes.length < LIMITS.minNodes) return { error: `needs at least ${LIMITS.minNodes} labelled nodes` };
  const layout = LAYOUT_TYPES.includes(spec?.layout) ? spec.layout : 'flow';

  const resolve = (ref) => lookup.get(String(ref ?? '').toLowerCase().trim()) ?? lookup.get(slug(ref));
  const edges = [];
  for (const raw of Array.isArray(spec?.edges) ? spec.edges : []) {
    if (edges.length >= LIMITS.edges) break;
    const from = resolve(raw?.from), to = resolve(raw?.to);
    // Dangling, self and duplicate edges are dropped.
    if (!from || !to || from === to || edges.some(e => e.from === from && e.to === to)) continue;
    const label = clean(raw?.label, LIMITS.edgeLabel);
    edges.push(label ? { from, to, label } : { from, to });
  }
  if (!edges.length) {
    // No usable edges: the obvious reading of each layout.
    const ids = nodes.map(n => n.id);
    if (layout === 'hub') ids.slice(1).forEach(to => edges.push({ from: ids[0], to }));
    else ids.slice(1).forEach((to, i) => edges.push({ from: ids[i], to }));
    if (layout === 'cycle' && ids.length > 2) edges.push({ from: ids.at(-1), to: ids[0] });
  }
  return { spec: { layout, nodes, edges } };
}

/** Rough shape for a node box. */
function nodeShape(n, opts) {
  if (n.shape === 'ellipse') return { type: 'ellipse', args: [n.x + n.w / 2, n.y + n.h / 2, n.w, n.h], opts };
  if (n.shape === 'diamond') {
    const cx = n.x + n.w / 2, cy = n.y + n.h / 2;
    return { type: 'polygon', args: [[[cx, n.y], [n.x + n.w, cy], [cx, n.y + n.h], [n.x, cy]]], opts };
  }
  return { type: 'rectangle', args: [n.x, n.y, n.w, n.h], opts };
}

export function buildDiagramHtml(id, scene, spec, info) {
  const st = info.style ?? resolveStyle({ palette: info.palette });
  const canvas = info.canvas ?? SAFE_AREAS[scene.type] ?? SAFE_AREAS.narrated;
  const narrow = canvas.width < 1000;
  const headline = scene.headline ?? '';
  const headH = headline ? (narrow ? 150 : 130) : 0;
  const area = { width: canvas.width, height: canvas.height - headH };
  const geo = layoutDiagram(spec, area);
  const rough = roughness(st);
  const sketchy = !!st.card.rough;
  const ink = st.palette.text, accent = st.palette.accent;
  const nodeFill = sketchy ? { fill: `${accent}55`, fillStyle: 'hachure', hachureGap: 9, fillWeight: 1.6, hachureAngle: -41 } : { fill: st.card.bg === 'transparent' ? `${accent}18` : st.card.bg, fillStyle: 'solid' };
  const labelColor = !sketchy && st.card.text ? st.card.text : ink;

  const shapes = [];
  geo.nodes.forEach((n, k) => {
    const hub = spec.layout === 'hub' && k === 0;
    shapes.push({ group: `${id}-n${k}`, ...nodeShape(n, { seed: seedOf(`${id}-n${k}`), ...rough, stroke: hub ? accent : ink, strokeWidth: hub ? 4 : 3, ...nodeFill }) });
  });
  geo.edges.forEach((e, k) => {
    const line = e.c
      ? { type: 'path', args: [`M ${e.p0[0]} ${e.p0[1]} Q ${e.c[0]} ${e.c[1]} ${e.p2[0]} ${e.p2[1]}`] }
      : { type: 'line', args: [...e.p0, ...e.p2] };
    const opts = { seed: seedOf(`${id}-e${k}`), ...rough, stroke: accent, strokeWidth: 3.2 };
    shapes.push({ group: `${id}-e${k}`, ...line, opts });
    shapes.push({ group: `${id}-a${k}`, type: 'linearPath', args: [[e.head[0], e.p2, e.head[1]]], opts: { ...opts, seed: seedOf(`${id}-a${k}`) } });
  });
  const svg = roughSvg({ id: `${id}-svg`, width: area.width, height: area.height, shapes, style: `position: absolute; left: 0; top: ${headH}px; overflow: visible;` });

  const fs = geo.fontSize;
  const labels = geo.nodes.map((n, k) => `<div id="${id}-l${k}" class="${id}-lab" style="left: ${n.x}px; top: ${r2(n.y + headH)}px; width: ${n.w}px; height: ${n.h}px;">${escRaw(n.label)}</div>`).join('');
  const edgeLabels = geo.edges.map((e, k) => (e.label ? `<div id="${id}-el${k}" class="${id}-elab" style="left: ${e.lab[0]}px; top: ${r2(e.lab[1] + headH)}px;">${escRaw(e.label)}</div>` : '')).join('');
  const css = `
  #${id}-h { position: absolute; left: 0; top: 0; margin: 0; ${headCss(st, narrow ? 56 : 68)} max-width: ${canvas.width}px; }
  .${id}-lab { position: absolute; display: flex; align-items: center; justify-content: center; text-align: center; padding: 0 14px; box-sizing: border-box;
    font-family: "${st.font.body}", sans-serif; font-size: ${fs}px; font-weight: 600; line-height: 1.18; color: ${labelColor}; }
  .${id}-elab { position: absolute; transform: translate(-50%, -50%); padding: 2px 10px; font-size: ${Math.max(20, Math.round(fs * 0.7))}px; font-weight: 500;
    color: ${st.palette.muted}; background: ${st.palette.bg}; border-radius: 6px; white-space: nowrap; }`;
  const body = `${headline ? `<h1 id="${id}-h">${escRaw(headline.replace(/\*/g, ''))}</h1>` : ''}${svg}${labels}${edgeLabels}`;

  // Each node appears as the narration names it; an edge once both its ends are up.
  const dur = info.duration ?? 6;
  const ordered = geo.order.map(i => geo.nodes[i].label);
  const at = revealTimes(ordered, info.words ?? [], { firstAt: headline ? 0.7 : 0.3, gap: st.motion.stagger, latest: Math.max(0.3, dur - 1.4) });
  const shown = new Map(geo.order.map((i, k) => [geo.nodes[i].id, at[k]]));
  const latest = Math.max(0.4, dur - 0.6);
  const script = [headline ? entrance(st, `#${id}-h`, 0.15, { distance: 30 }) : ''];
  geo.order.forEach((i, k) => {
    script.push(drawTween(`#${id}-n${i}`, at[k], { dur: 0.6, fill: true }));
    script.push(`  tl.fromTo("#${id}-l${i}", { opacity: 0, y: 10 }, { opacity: 1, y: 0, duration: 0.4, ease: "power2.out" }, ${r2(at[k] + 0.25)});`);
  });
  geo.edges.forEach((e, k) => {
    const t = Math.min(latest, Math.max(shown.get(e.from), shown.get(e.to)) + 0.45);
    script.push(drawTween(`#${id}-e${k}`, t, { dur: 0.5 }));
    script.push(drawTween(`#${id}-a${k}`, Math.min(latest, t + 0.42), { dur: 0.2, ease: 'power1.out' }));
    if (e.label) script.push(`  tl.fromTo("#${id}-el${k}", { opacity: 0 }, { opacity: 1, duration: 0.3, ease: "power1.out" }, ${r2(Math.min(latest, t + 0.3))});`);
  });
  return shell(id, canvas, css, body, script.filter(Boolean).join('\n'), st);
}

export const diagramKind = {
  id: 'diagram',
  label: 'Diagram',
  phase: 'compose',
  available: () => true,
  plannerHint: 'a diagram drawn on screen — boxes joined by arrows, each part appearing as the narration names it; best for processes, how-it-works, architectures and cycles. The headline shows above it; bullets are not shown. spec: { "layout": "flow" | "cycle" | "hub", "nodes": [{ "id": string, "label": string (2-4 words) }] (2-7 nodes, in the order the speech mentions them), "edges": [{ "from": node id, "to": node id, "label"?: string (1-2 words) }] }',
  validate: (spec) => validateDiagram(spec),
  build: (compId, scene, spec, info) => buildDiagramHtml(compId, scene, spec, info),
};
