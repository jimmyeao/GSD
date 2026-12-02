/**
 * Geometry for the "diagram" visual kind: a validated spec (nodes + edges +
 * layout) → node boxes, edge paths and a reveal order inside a W×H area.
 * Pure and deterministic; drawing is diagram.js's job.
 *
 *   flow  — layered left→right (top→bottom in a narrow area); rank = longest
 *           path from a source; back edges curve around
 *   cycle — nodes round an ellipse, clockwise from the top; edges arc outward
 *   hub   — first node in the centre, the rest round it
 */

export const LIMITS = { minNodes: 2, nodes: 7, edges: 10, label: 32, edgeLabel: 20 };
export const LAYOUT_TYPES = ['flow', 'cycle', 'hub'];

const r1 = (n) => Math.round(n * 10) / 10;
const ARROW = 18;
const LABEL_GAP = 34;

/** Greedy word wrap → line count for `cpl` characters per line. */
export function wrapLines(label, cpl) {
  let lines = 1, cur = 0;
  for (const w of String(label).split(/\s+/).filter(Boolean)) {
    const len = Math.min(w.length, cpl);
    if (cur && cur + 1 + len > cpl) { lines++; cur = len; } else cur += (cur ? 1 : 0) + len;
  }
  return lines;
}

/** Largest font size (px) at which every label fits its box in ≤ 3 lines. */
export function fitFont(labels, w, h, { max = 44, min = 20, charW = 0.5, lineH = 1.18 } = {}) {
  for (let fs = max; fs > min; fs -= 2) {
    const cpl = Math.max(4, Math.floor((w * 0.86) / (fs * charW)));
    if (labels.every(l => { const n = wrapLines(l, cpl); return n <= 3 && n * fs * lineH <= h * 0.82; })) return fs;
  }
  return min;
}

/** Longest-path ranks; edges against the DFS order count as back edges. */
function ranks(nodes, edges) {
  const idx = new Map(nodes.map((n, i) => [n.id, i]));
  const out = nodes.map(() => []);
  edges.forEach((e, k) => out[idx.get(e.from)].push([idx.get(e.to), k]));
  const state = nodes.map(() => 0), back = new Set(), topo = [];
  const visit = (u) => {
    state[u] = 1;
    for (const [v, k] of out[u]) {
      if (state[v] === 1) back.add(k);
      else if (state[v] === 0) visit(v);
    }
    state[u] = 2;
    topo.push(u);
  };
  nodes.forEach((_, u) => { if (!state[u]) visit(u); });
  topo.reverse();
  const rank = nodes.map(() => 0);
  for (const u of topo) for (const [v, k] of out[u]) if (!back.has(k)) rank[v] = Math.max(rank[v], rank[u] + 1);
  return { rank, back };
}

/** Point where the ray from a node's centre towards (tx,ty) leaves its shape (+ gap). */
function boundary(n, tx, ty, gap = 8) {
  const cx = n.x + n.w / 2, cy = n.y + n.h / 2;
  const dx = tx - cx, dy = ty - cy;
  const len = Math.hypot(dx, dy) || 1;
  const a = n.w / 2, b = n.h / 2;
  let t;
  if (n.shape === 'ellipse') t = 1 / Math.sqrt((dx / a) ** 2 + (dy / b) ** 2);
  else if (n.shape === 'diamond') t = 1 / (Math.abs(dx) / a + Math.abs(dy) / b);
  else t = Math.min(Math.abs(dx) > 0 ? a / Math.abs(dx) : Infinity, Math.abs(dy) > 0 ? b / Math.abs(dy) : Infinity);
  const k = t + gap / len;
  return [r1(cx + dx * k), r1(cy + dy * k)];
}

const centre = (n) => [n.x + n.w / 2, n.y + n.h / 2];

/** Edge geometry: straight, or a quadratic bending by `bend` (fraction of length, + = left of travel). */
function edgeGeom(a, b, bend = 0) {
  const [ax, ay] = centre(a), [bx, by] = centre(b);
  const len = Math.hypot(bx - ax, by - ay) || 1;
  const nx = -(by - ay) / len, ny = (bx - ax) / len;
  const c = [r1((ax + bx) / 2 + nx * bend * len), r1((ay + by) / 2 + ny * bend * len)];
  const p0 = boundary(a, ...(bend ? c : [bx, by]));
  const p2 = boundary(b, ...(bend ? c : [ax, ay]), 8 + ARROW * 0.2);
  const from = bend ? c : p0; // arrowhead direction
  const ang = Math.atan2(p2[1] - from[1], p2[0] - from[0]);
  const head = [-1, 1].map(s => [r1(p2[0] - ARROW * Math.cos(ang + s * 0.5)), r1(p2[1] - ARROW * Math.sin(ang + s * 0.5))]);
  const mid = bend ? [0.25 * p0[0] + 0.5 * c[0] + 0.25 * p2[0], 0.25 * p0[1] + 0.5 * c[1] + 0.25 * p2[1]] : [(p0[0] + p2[0]) / 2, (p0[1] + p2[1]) / 2];
  // Edge label sits beside the line, not on it: on the bulge side of a
  // curve, else on the upper side (left of a vertical edge).
  let side = bend ? Math.sign(bend) : (ny < 0 || (ny === 0 && nx < 0) ? 1 : -1);
  if (!bend && Math.abs(ny) < 0.2) side = nx < 0 ? 1 : -1;
  const lab = [r1(mid[0] + nx * side * LABEL_GAP), r1(mid[1] + ny * side * LABEL_GAP)];
  return { p0, p2, c: bend ? c : null, head, mid: [r1(mid[0]), r1(mid[1])], lab };
}

function place(n, cx, cy, w, h) {
  return { ...n, x: r1(cx - w / 2), y: r1(cy - h / 2), w: r1(w), h: r1(h) };
}

function flow(nodes, edges, W, H) {
  const { rank, back } = ranks(nodes, edges);
  const R = Math.max(...rank) + 1;
  const cols = Array.from({ length: R }, () => []);
  nodes.forEach((n, i) => cols[rank[i]].push(i));
  const per = Math.max(...cols.map(c => c.length));
  // Box size for each direction; take the direction with the more legible
  // boxes (judged against a ~2.4:1 label box), ties going left→right.
  const sizeFor = (horizontal) => {
    const [along, across] = horizontal ? [W, H] : [H, W];
    const cell = along / R, lane = across / per;
    const bw = horizontal ? Math.min(400, cell * 0.66) : Math.min(520, lane * 0.8);
    const bh = horizontal ? Math.min(200, lane * 0.6) : Math.min(150, cell * 0.55);
    return { horizontal, along, across, cell, bw, bh, score: Math.min(bw / 2.4, bh) };
  };
  const [h, v] = [sizeFor(true), sizeFor(false)];
  const { horizontal, across, cell, bw, bh } = h.score >= v.score * 0.9 ? h : v;
  const placed = nodes.map((n, i) => {
    const k = cols[rank[i]].indexOf(i), cnt = cols[rank[i]].length;
    const a = cell * (rank[i] + 0.5), b = across * (k + 0.5) / cnt;
    return place(n, horizontal ? a : b, horizontal ? b : a, bw, bh);
  });
  const order = cols.flat();
  const geo = edges.map((e, k) => {
    const a = placed.find(n => n.id === e.from), b = placed.find(n => n.id === e.to);
    const sameLane = Math.abs(centre(a)[horizontal ? 1 : 0] - centre(b)[horizontal ? 1 : 0]) < 1;
    const skip = Math.abs(rank[nodes.indexOf(nodes.find(n => n.id === e.to))] - rank[nodes.indexOf(nodes.find(n => n.id === e.from))]) > 1;
    // Back edges and edges that would cut through a middle node curve round.
    const bend = back.has(k) ? 0.35 : sameLane && skip ? -0.3 : 0;
    return { ...e, ...edgeGeom(a, b, bend) };
  });
  return { nodes: placed, edges: geo, order };
}

function ring(nodes, edges, W, H, hub) {
  const n = nodes.length;
  const outer = hub ? n - 1 : n;
  const narrow = W < 900;
  let bw = Math.min(340, W * (narrow ? 0.34 : outer > 4 ? 0.2 : 0.23)), bh = Math.min(140, H * (outer > 4 ? 0.17 : 0.19));
  if (hub) {
    // Ring nodes must clear the (1.15x) hub with a 40px gap: rx ≥ 0.575·hub + 0.5·node + 40.
    bw = Math.min(bw, (W / 2 - 50) / 1.575);
    bh = Math.min(bh, (H / 2 - 50) / 1.575);
  }
  const rx = W / 2 - bw / 2 - 10, ry = H / 2 - bh / 2 - 10;
  const placed = nodes.map((node, i) => {
    if (hub && i === 0) return place(node, W / 2, H / 2, bw * 1.15, bh * 1.15);
    const k = hub ? i - 1 : i;
    const ang = -Math.PI / 2 + (2 * Math.PI * k) / outer + (hub && outer === 2 ? Math.PI / 2 : 0);
    return place(node, W / 2 + rx * Math.cos(ang), H / 2 + ry * Math.sin(ang), bw, bh);
  });
  const geo = edges.map((e) => {
    const a = placed.find(x => x.id === e.from), b = placed.find(x => x.id === e.to);
    // Cycle edges arc outward (clockwise travel on screen: outward is to the right of travel → negative bend).
    const touchesHub = hub && (e.from === nodes[0].id || e.to === nodes[0].id);
    return { ...e, ...edgeGeom(a, b, touchesHub ? 0 : -0.18) };
  });
  return { nodes: placed, edges: geo, order: nodes.map((_, i) => i) };
}

/**
 * @param {{layout: string, nodes: {id,label,shape}[], edges: {from,to,label?}[]}} spec  validated spec
 * @param {{width: number, height: number}} area
 * @returns {{nodes: object[], edges: object[], order: number[], fontSize: number}}
 *   order = node indices in reveal order
 */
export function layoutDiagram(spec, { width, height }) {
  const pad = 24;
  const W = width - 2 * pad, H = height - 2 * pad;
  const res = spec.layout === 'flow' ? flow(spec.nodes, spec.edges, W, H) : ring(spec.nodes, spec.edges, W, H, spec.layout === 'hub');
  const shift = (p) => (p ? [r1(p[0] + pad), r1(p[1] + pad)] : p);
  res.nodes = res.nodes.map(n => ({ ...n, x: r1(n.x + pad), y: r1(n.y + pad) }));
  res.edges = res.edges.map(e => ({ ...e, p0: shift(e.p0), p2: shift(e.p2), c: shift(e.c), mid: shift(e.mid), lab: shift(e.lab), head: e.head.map(shift) }));
  const minW = Math.min(...res.nodes.map(n => n.w)), minH = Math.min(...res.nodes.map(n => n.h));
  res.fontSize = fitFont(res.nodes.map(n => n.label), minW, minH);
  return res;
}
