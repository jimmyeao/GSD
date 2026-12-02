/**
 * Explainer themes: industry colour palettes and font pairings layered over
 * a style preset (docs/video-studio-plan.md, Phase 2a).
 *
 * The data (config/video-styles.json) comes from ui-ux-pro-max (MIT, see
 * its _notice; regenerate with scripts/import-video-styles.mjs). A preset
 * still owns the *look* — motion, markers, cards, backgrounds — while a
 * theme swaps its colours and/or fonts. The planner picks from a short
 * list matched to the brief (shortlist), so the prompt stays small.
 *
 * Colours are fitted to the preset's mode: a light preset uses the
 * palette's background/foreground as-is; a dark preset uses its foreground
 * as the ground and its background as the text. Every result is contrast
 * checked; anything unreadable keeps the preset's own colours.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const FILE = fileURLToPath(new URL('../../../config/video-styles.json', import.meta.url));
let cache = null;

/** @returns {{palettes: object[], fonts: object[]}} */
export function loadThemes(file = FILE) {
  if (cache && cache.file === file) return cache.data;
  let data;
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8'));
    data = { palettes: Array.isArray(raw.palettes) ? raw.palettes : [], fonts: Array.isArray(raw.fonts) ? raw.fonts : [] };
  } catch {
    data = { palettes: [], fonts: [] }; // no theme data → presets only
  }
  cache = { file, data };
  return data;
}

export const paletteById = (id) => loadThemes().palettes.find(p => p.id === id);
export const fontsById = (id) => loadThemes().fonts.find(f => f.id === id);

const STOP = new Set(['the', 'and', 'for', 'with', 'our', 'your', 'that', 'this', 'from', 'about', 'video', 'explainer', 'make', 'minute', 'minutes', 'product', 'show', 'how', 'what', 'new']);
const tokens = (s) => String(s ?? '').toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length > 2 && !STOP.has(w));

/** Rank entries by keyword overlap with the brief (label words count double). */
function rank(list, brief, n) {
  const words = new Set(tokens(brief));
  const scored = list.map((e, i) => {
    const label = tokens(e.label);
    const score = label.filter(w => words.has(w)).length * 2 + (e.keywords ?? []).filter(w => words.has(w)).length;
    return { e, score, i };
  });
  return scored.filter(s => s.score > 0).sort((a, b) => b.score - a.score || a.i - b.i).slice(0, n).map(s => s.e);
}

/**
 * Palettes and font pairings to offer the planner for this brief.
 * Palettes: best keyword matches (none when nothing matches — the preset's
 * colours are then the right default). Fonts: matches, else the first few.
 */
export function shortlist(brief, { palettes = 5, fonts = 4 } = {}) {
  const t = loadThemes();
  const f = rank(t.fonts, brief, fonts);
  return { palettes: rank(t.palettes, brief, palettes), fonts: f.length ? f : t.fonts.slice(0, fonts) };
}

// ── colour fitting ────────────────────────────────────────────────────────
function lum(hex) {
  const v = hex.replace('#', '');
  const [r, g, b] = [0, 2, 4].map(i => parseInt(v.slice(i, i + 2), 16) / 255)
    .map(c => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export function contrast(a, b) {
  const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m);
  return (x + 0.05) / (y + 0.05);
}
/** Mix two #rrggbb colours (t = share of b). */
export function mix(a, b, t) {
  const p = (h) => [0, 2, 4].map(i => parseInt(h.slice(1 + i, 3 + i), 16));
  const [x, y] = [p(a), p(b)];
  return `#${x.map((v, i) => Math.round(v + (y[i] - v) * t).toString(16).padStart(2, '0')).join('')}`;
}
const rgba = (hex, a) => `rgba(${[0, 2, 4].map(i => parseInt(hex.slice(1 + i, 3 + i), 16)).join(',')},${a})`;

export const TEXT_MIN = 7;   // body text on the ground (WCAG AAA — video is watched at a distance)
export const ACCENT_MIN = 3; // accent on the ground (large text / shapes)

/**
 * Colours for a preset of `mode` from a theme palette, or null when the
 * palette can't be made readable in that mode.
 * @returns {{colors: {bg, bg2, text, muted}, accentFallback: string} | null}
 */
export function fitPalette(palette, mode) {
  const c = palette?.colors;
  if (!c) return null;
  const dark = mode === 'dark';
  const paletteDark = lum(c.background) < lum(c.foreground);
  let bg, text, bg2;
  if (dark === paletteDark) {
    // Same mode: use the palette as designed.
    [bg, text] = [c.background, c.foreground];
    bg2 = mix(c.background, c.muted, dark ? 0.5 : 0.8);
  } else if (dark) {
    // Light palette in a dark preset: its ink becomes the ground, deepened so glows read.
    [bg, text] = [mix(c.foreground, '#000000', 0.55), c.background];
    bg2 = mix(bg, c.foreground, 0.6);
  } else {
    // Dark palette in a light preset: its text colour becomes the paper.
    [bg, text] = [c.foreground, c.background];
    bg2 = mix(c.foreground, c.muted, 0.15);
  }
  if (contrast(text, bg) < TEXT_MIN) return null;
  const accent = [c.accent, c.primary, c.secondary].find(a => contrast(a, bg) >= ACCENT_MIN);
  if (!accent) return null;
  return { colors: { bg, bg2, text, muted: rgba(text, 0.72) }, accentFallback: accent };
}

/**
 * A preset with a theme applied (a shallow copy; the preset is not mutated).
 * @param {object} preset  STYLES entry
 * @param {{palette?: string, fonts?: string}} theme  ids from the plan
 */
export function applyTheme(preset, theme) {
  if (!theme) return preset;
  let out = preset;
  const fitted = theme.palette && fitPalette(paletteById(theme.palette), preset.mode);
  if (fitted) out = { ...out, ...fitted };
  const pair = theme.fonts && !preset.font.locked && fontsById(theme.fonts);
  if (pair) out = { ...out, font: { ...out.font, display: pair.display, body: pair.body } };
  return out;
}

/** Validate the planner's theme choice: known ids or null. */
export function normalizeTheme(raw) {
  const palette = typeof raw?.palette === 'string' && paletteById(raw.palette) ? raw.palette : null;
  const fonts = typeof raw?.fonts === 'string' && fontsById(raw.fonts) ? raw.fonts : null;
  return palette || fonts ? { palette, fonts } : null;
}
