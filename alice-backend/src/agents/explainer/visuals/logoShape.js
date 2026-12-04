/**
 * Raster logo → vector outlines (for three.js ExtrudeGeometry) and particle
 * targets, for the "three" visual kind's logo templates. No image library:
 * ffmpeg decodes to raw RGBA, then:
 *   mask      the logo's pixels — alpha where the image has transparency,
 *             else "differs from the border colour" (logos on white/flat bg)
 *   contours  pixel-crack boundary tracing (inside always on the left), so
 *             outer loops and holes come out with opposite winding
 *   simplify  Chaikin smoothing of the staircase + Ramer–Douglas–Peucker
 * Output is normalised: centred on 0,0, y up, longest side = 2.
 * Deterministic (no randomness beyond a seeded sampler).
 */

import { execFile } from 'node:child_process';
import imageSize from 'image-size';
import { FFMPEG } from '../hyperframesCli.js';

const MAX_SIDE = 320;         // first pass: find where the logo is
const CROP_SIDE = 640;        // second pass: the logo's own box at this size
const MATTE_SIDE = 1600;      // the smooth (anti-aliased) logo image for the final frame
const MIN_LOOP_AREA = 0.0002; // outer loops, of the image area — drops specks but keeps i-dots and full stops
const MIN_HOLE_AREA = 0.00004; // holes (letter counters are small)
const MAX_POINTS = 2400;      // across all loops, after simplification

/** Decode an image to RGBA at most `maxSide` px on its longest side. */
export function decodeImage(file, maxSide = MAX_SIDE, { ffmpeg = FFMPEG, crop } = {}) {
  const dim = imageSize(file);
  if (!dim.width || !dim.height) return Promise.reject(new Error('unreadable image'));
  // crop: {x, y, w, h} as fractions of the image
  const c = crop ? {
    x: Math.floor(crop.x * dim.width), y: Math.floor(crop.y * dim.height),
    w: Math.max(2, Math.ceil(crop.w * dim.width)), h: Math.max(2, Math.ceil(crop.h * dim.height)),
  } : null;
  const width = c ? c.w : dim.width, height = c ? c.h : dim.height;
  const k = Math.min(crop ? 4 : 1, maxSide / Math.max(width, height));
  const w = Math.max(2, Math.round(width * k)), h = Math.max(2, Math.round(height * k));
  const vf = `${c ? `crop=${c.w}:${c.h}:${c.x}:${c.y},` : ''}scale=${w}:${h}:flags=${k > 1 ? 'lanczos' : 'area'},format=rgba`;
  return new Promise((resolve, reject) => {
    execFile(ffmpeg, ['-v', 'error', '-i', file, '-vf', vf, '-frames:v', '1', '-f', 'rawvideo', '-'],
      { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024, timeout: 30_000 }, (err, stdout) => {
        if (err) return reject(new Error(`ffmpeg could not decode the logo: ${String(err.message).slice(0, 160)}`));
        if (stdout.length !== w * h * 4) return reject(new Error('unexpected decoded size'));
        resolve({ data: stdout, width: w, height: h });
      });
  });
}

/** Median border colour of an RGBA image (the background of an opaque logo). */
function medOf(data, w, h) {
  const border = [];
  const px = (i) => [data[i * 4], data[i * 4 + 1], data[i * 4 + 2]];
  for (let x = 0; x < w; x++) border.push(px(x), px((h - 1) * w + x));
  for (let y = 0; y < h; y++) border.push(px(y * w), px(y * w + w - 1));
  return [0, 1, 2].map(c => border.map(p => p[c]).sort((a, b) => a - b)[border.length >> 1]);
}

/**
 * Anti-aliased logo matte: white RGB + soft alpha (source alpha, or a ramp on
 * the distance from the background colour), cropped to `bbox` (fractions) so
 * it lines up with samplePoints / maskToShapes' normalised frame.
 */
export function logoMatte({ data, width: w, height: h }, bg, bbox) {
  const x0 = Math.max(0, Math.floor(bbox.x * w)), y0 = Math.max(0, Math.floor(bbox.y * h));
  const x1 = Math.min(w, Math.ceil((bbox.x + bbox.w) * w)), y1 = Math.min(h, Math.ceil((bbox.y + bbox.h) * h));
  const mw = Math.max(1, x1 - x0), mh = Math.max(1, y1 - y0);
  const rgba = Buffer.alloc(mw * mh * 4, 255);
  for (let y = 0; y < mh; y++) {
    for (let x = 0; x < mw; x++) {
      const i = ((y + y0) * w + x + x0) * 4;
      let a;
      if (!bg) a = data[i + 3];
      else {
        const d = Math.abs(data[i] - bg[0]) + Math.abs(data[i + 1] - bg[1]) + Math.abs(data[i + 2] - bg[2]);
        a = Math.round(255 * Math.min(1, Math.max(0, (d - 40) / 110)));
      }
      rgba[(y * mw + x) * 4 + 3] = a;
    }
  }
  return { rgba, width: mw, height: mh };
}

/** Raw RGBA → PNG file (ffmpeg). */
export function writePng({ rgba, width, height }, file, { ffmpeg = FFMPEG } = {}) {
  return new Promise((resolve, reject) => {
    const p = execFile(ffmpeg, ['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${width}x${height}`, '-i', '-', '-frames:v', '1', file],
      { timeout: 30_000 }, (err) => (err ? reject(new Error(`could not write the logo matte: ${String(err.message).slice(0, 160)}`)) : resolve(file)));
    p.stdin.end(rgba);
  });
}

/** Logo pixels → Uint8Array mask (1 = logo) + the logo's average colour. */
export function logoMask({ data, width: w, height: h }) {
  const px = (i) => [data[i * 4], data[i * 4 + 1], data[i * 4 + 2], data[i * 4 + 3]];
  let transparent = 0;
  for (let i = 0; i < w * h; i++) if (data[i * 4 + 3] < 128) transparent++;
  const mask = new Uint8Array(w * h);
  if (transparent > w * h * 0.05) {
    for (let i = 0; i < w * h; i++) mask[i] = data[i * 4 + 3] >= 128 ? 1 : 0;
  } else {
    // Opaque image: background = median border colour; logo = clearly different.
    const border = [];
    for (let x = 0; x < w; x++) border.push(px(x), px((h - 1) * w + x));
    for (let y = 0; y < h; y++) border.push(px(y * w), px(y * w + w - 1));
    const med = [0, 1, 2].map(c => border.map(p => p[c]).sort((a, b) => a - b)[border.length >> 1]);
    for (let i = 0; i < w * h; i++) {
      const p = px(i);
      const d = Math.abs(p[0] - med[0]) + Math.abs(p[1] - med[1]) + Math.abs(p[2] - med[2]);
      mask[i] = d > 90 ? 1 : 0;
    }
  }
  let n = 0;
  const sum = [0, 0, 0];
  let x0 = w, x1 = 0, y0 = h, y1 = 0;
  for (let i = 0; i < w * h; i++) {
    if (!mask[i]) continue;
    n++;
    for (let c = 0; c < 3; c++) sum[c] += data[i * 4 + c];
    const x = i % w, y = (i / w) | 0;
    x0 = Math.min(x0, x); x1 = Math.max(x1, x + 1); y0 = Math.min(y0, y); y1 = Math.max(y1, y + 1);
  }
  const hex = (v) => Math.round(v).toString(16).padStart(2, '0');
  return {
    mask, width: w, height: h, bg: transparent > w * h * 0.05 ? null : medOf(data, w, h), coverage: n / (w * h), color: n ? `#${sum.map(v => hex(v / n)).join('')}` : null,
    bbox: n ? { x: x0 / w, y: y0 / h, w: (x1 - x0) / w, h: (y1 - y0) / h } : null,
  };
}

const signedArea = (pts) => {
  let a = 0;
  for (let i = 0; i < pts.length; i++) { const [x1, y1] = pts[i], [x2, y2] = pts[(i + 1) % pts.length]; a += x1 * y2 - x2 * y1; }
  return a / 2;
};

/**
 * Boundary loops of the mask along pixel edges, as closed point lists in
 * pixel-corner coordinates. Logo on the left of every directed edge (in
 * y-down space): outer loops get one winding sign, holes the other.
 */
export function traceContours(mask, w, h) {
  const at = (x, y) => (x >= 0 && y >= 0 && x < w && y < h ? mask[y * w + x] : 0);
  const out = new Map(); // "x,y" → [[x2,y2], …] directed edges leaving that corner
  const add = (x1, y1, x2, y2) => { const k = `${x1},${y1}`; if (!out.has(k)) out.set(k, []); out.get(k).push([x2, y2]); };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!at(x, y)) continue;
      if (!at(x, y - 1)) add(x + 1, y, x, y);         // top edge, right→left
      if (!at(x - 1, y)) add(x, y, x, y + 1);         // left edge, down
      if (!at(x, y + 1)) add(x, y + 1, x + 1, y + 1); // bottom edge, left→right
      if (!at(x + 1, y)) add(x + 1, y + 1, x + 1, y); // right edge, up
    }
  }
  const loops = [];
  for (const start of [...out.keys()].sort()) {
    while (out.get(start)?.length) {
      const loop = [start.split(',').map(Number)];
      let cur = start;
      for (let guard = 0; guard < w * h * 4; guard++) {
        const next = out.get(cur).shift();
        if (!out.get(cur).length) out.delete(cur);
        const key = `${next[0]},${next[1]}`;
        if (key === start) break;
        loop.push(next);
        cur = key;
        if (!out.has(cur)) break; // malformed (can't happen on a closed boundary)
      }
      loops.push(loop);
    }
  }
  return loops;
}

function chaikin(pts) {
  const r = [];
  for (let i = 0; i < pts.length; i++) {
    const [x1, y1] = pts[i], [x2, y2] = pts[(i + 1) % pts.length];
    r.push([0.75 * x1 + 0.25 * x2, 0.75 * y1 + 0.25 * y2], [0.25 * x1 + 0.75 * x2, 0.25 * y1 + 0.75 * y2]);
  }
  return r;
}

function rdp(pts, eps) {
  if (pts.length < 3) return pts;
  const [ax, ay] = pts[0], [bx, by] = pts.at(-1);
  const len = Math.hypot(bx - ax, by - ay) || 1;
  let worst = 0, idx = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const d = Math.abs((bx - ax) * (ay - pts[i][1]) - (ax - pts[i][0]) * (by - ay)) / len;
    if (d > worst) { worst = d; idx = i; }
  }
  if (worst <= eps) return [pts[0], pts.at(-1)];
  return [...rdp(pts.slice(0, idx + 1), eps).slice(0, -1), ...rdp(pts.slice(idx), eps)];
}

/** Closed loop simplification (split at the farthest point so RDP sees two open halves). */
function simplifyLoop(pts, eps) {
  const s = chaikin(chaikin(pts));
  let far = 0, best = -1;
  s.forEach(([x, y], i) => { const d = (x - s[0][0]) ** 2 + (y - s[0][1]) ** 2; if (d > best) { best = d; far = i; } });
  const a = rdp(s.slice(0, far + 1), eps), b = rdp([...s.slice(far), s[0]], eps);
  return [...a.slice(0, -1), ...b.slice(0, -1)];
}

function inside([x, y], poly) {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}

/**
 * Mask → shapes [{ outer: [[x,y]…], holes: [[[x,y]…]…] }], normalised
 * (centre 0,0, y up, longest side 2). Throws if nothing usable is found.
 */
export function maskToShapes({ mask, width: w, height: h }) {
  let loops = traceContours(mask, w, h)
    .map(l => ({ pts: l, area: signedArea(l) }))
    .filter(l => (l.area < 0 ? -l.area >= MIN_LOOP_AREA * w * h : l.area >= MIN_HOLE_AREA * w * h));
  if (!loops.some(l => l.area < 0)) throw new Error('no logo shape found (is the logo a flat image on a plain background?)');
  // Coarser simplification for very detailed logos, to stay under MAX_POINTS.
  let eps = 0.6, simple;
  for (;;) {
    simple = loops.map(l => ({ ...l, pts: simplifyLoop(l.pts, eps) })).filter(l => l.pts.length >= 3);
    if (simple.reduce((n, l) => n + l.pts.length, 0) <= MAX_POINTS || eps > 6) break;
    eps *= 1.6;
  }
  loops = simple;
  // With logo-on-the-left tracing in y-down space, outer loops have negative area.
  const outers = loops.filter(l => l.area < 0).sort((a, b) => a.area - b.area);
  const holes = loops.filter(l => l.area > 0);
  const shapes = outers.map(o => ({ outer: o.pts, holes: [], area: -o.area }));
  for (const hole of holes) {
    // The smallest outer loop containing the hole owns it.
    const owner = shapes.filter(s => inside(hole.pts[0], s.outer)).sort((a, b) => a.area - b.area)[0];
    if (owner) owner.holes.push(hole.pts);
  }
  const all = shapes.flatMap(s => s.outer);
  const xs = all.map(p => p[0]), ys = all.map(p => p[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const k = 2 / Math.max(x1 - x0, y1 - y0, 1e-6);
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  const norm = (pts) => pts.map(([x, y]) => [Math.round((x - cx) * k * 1e4) / 1e4, Math.round(-(y - cy) * k * 1e4) / 1e4]);
  return {
    shapes: shapes.map(s => ({ outer: norm(s.outer), holes: s.holes.map(norm) })),
    aspect: (x1 - x0) / Math.max(y1 - y0, 1e-6),
  };
}

/** Seeded PRNG (mulberry32). */
export function prng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Up to `n` points inside the mask, normalised like maskToShapes (deterministic). */
export function samplePoints({ mask, width: w, height: h }, n = 6000, seed = 7) {
  const cells = [];
  for (let i = 0; i < w * h; i++) if (mask[i]) cells.push(i);
  if (!cells.length) throw new Error('empty logo mask');
  const rnd = prng(seed);
  // Seeded shuffle, so a subset is spread evenly (a raster-order stride bands into rows).
  for (let i = cells.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [cells[i], cells[j]] = [cells[j], cells[i]]; }
  let x0 = w, x1 = 0, y0 = h, y1 = 0;
  for (const i of cells) { const x = i % w, y = (i / w) | 0; x0 = Math.min(x0, x); x1 = Math.max(x1, x + 1); y0 = Math.min(y0, y); y1 = Math.max(y1, y + 1); }
  // Stratified: one random pixel per grid bin first (even density — reads as a
  // clean shape instead of random clumps), then fill up from the rest.
  const g = Math.max(1, Math.sqrt(cells.length / n));
  const seen = new Set(), first = [], rest = [];
  for (const i of cells) {
    const bin = Math.floor((i % w) / g) + Math.floor(((i / w) | 0) / g) * (w + 1);
    if (seen.has(bin)) rest.push(i); else { seen.add(bin); first.push(i); }
  }
  const k = 2 / Math.max(x1 - x0, y1 - y0);
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  const pts = [];
  for (const i of first.concat(rest).slice(0, n)) {
    const x = (i % w) + rnd(), y = ((i / w) | 0) + rnd();
    pts.push(Math.round((x - cx) * k * 1e3) / 1e3, Math.round(-(y - cy) * k * 1e3) / 1e3);
  }
  return pts; // flat [x0, y0, x1, y1, …]
}

/** Everything the logo templates need from a logo file. */
export async function traceLogo(file, opts = {}) {
  let m = logoMask(await decodeImage(file, MAX_SIDE, opts));
  if (m.coverage < 0.005 || m.coverage > 0.97) throw new Error('could not separate the logo from its background');
  // Second pass on the logo's own box (plus a margin) for detail: letter counters, thin strokes.
  const pad = 0.02;
  const b = m.bbox;
  const crop = { x: Math.max(0, b.x - pad), y: Math.max(0, b.y - pad) };
  crop.w = Math.min(1 - crop.x, b.w + 2 * pad);
  crop.h = Math.min(1 - crop.y, b.h + 2 * pad);
  const fine = logoMask(await decodeImage(file, CROP_SIDE, { ...opts, crop }));
  let matteCrop = null;
  if (fine.coverage > 0.003) { m = fine; matteCrop = crop; }
  const { shapes, aspect } = maskToShapes(m);
  // The matte: same crop decoded large (lanczos), so its edges stay smooth on screen.
  const big = await decodeImage(file, MATTE_SIDE, { ...opts, ...(matteCrop ? { crop: matteCrop } : {}) });
  const matte = logoMatte(big, m.bg, m.bbox);
  return { shapes, aspect, points: samplePoints(m), color: m.color, matte };
}
