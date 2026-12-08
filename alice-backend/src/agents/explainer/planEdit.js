/**
 * Storyboard edits from the Video Studio page (docs/video-studio-plan.md,
 * Phase 3): an untrusted patch → a new plan, held to the same limits the
 * planner's normalizePlan enforces, so a hand-edited plan is never one the
 * pipeline couldn't have produced.
 *
 * Patch shape (every field optional):
 *   { title, style, theme: {palette, fonts} | null, accent: "#rrggbb",
 *     presenterFrame: "box" | "circle", presenterGender: "female" | "male",
 *     presenterMode: "always" | "scenes",   // on every speaking scene, or the ones marked
 *     scenes[i].type: "narrated" | "presenter" (speaking scenes)
 *     order: [scene indices]          // reorder / drop middle scenes
 *     scenes: { "<index>": { speech, headline, bullets, layout, steps, stat,
 *                            compare, image_prompt, visual, media } } }
 * media: id of an image in the project's media library (narrated scenes,
 * each id once) or "" — same rules the planner applies.
 * Scene indices in `scenes` refer to the plan BEFORE `order` is applied.
 * Title and outro stay first and last, and keep their layouts.
 */

import { str, clampWords, MAX_SPEECH_WORDS, presenterFrame, presenterGender, applyPresenterMode } from './planner.js';
import { LAYOUTS } from './layouts.js';
import { STYLE_IDS } from './styles.js';
import { normalizeTheme } from './themes.js';
import { normalizeVisual, DEFAULT_VISUAL } from './visuals/index.js';

const HEX = /^#[0-9a-f]{6}$/i;
const MIDDLE_LAYOUTS = LAYOUTS.filter(l => l !== 'title' && l !== 'cta');

export class PlanEditError extends Error {}
const fail = (msg) => { throw new PlanEditError(msg); };

const items = (v, max, words) => (Array.isArray(v) ? v : []).map(x => clampWords(str(x, 60), words).replace(/\.$/, '')).filter(Boolean).slice(0, max);

function editScene(scene, p, library) {
  const out = structuredClone(scene);
  const bookend = scene.type === 'title' || scene.type === 'outro';
  if ('type' in p && p.type !== scene.type) {
    // The presenter on/off for one speaking scene.
    if (bookend || !['narrated', 'presenter'].includes(p.type)) fail('a scene can switch between "narrated" and "presenter" only');
    out.type = p.type;
  }
  if ('media' in p && (p.media ?? '') !== (scene.media ?? '')) {
    const id = p.media ? String(p.media) : '';
    if (bookend) fail('title and outro cards cannot show an image');
    if (id && !library.some(m => m.id === id && m.kind !== 'logo')) fail(`unknown image "${id.slice(0, 20)}"`);
    out.media = id;
    delete out.focus; // zoom targets belonged to the old image
    if (id) {
      out.image_prompt = '';
      if (!['showcase', 'bullets'].includes(out.layout)) out.layout = 'showcase';
      out.visual = { kind: DEFAULT_VISUAL, spec: {} };
    } else if (out.layout === 'showcase') out.layout = 'bullets';
  }
  if ('speech' in p) {
    out.speech = clampWords(str(p.speech, 400), MAX_SPEECH_WORDS);
    if (!out.speech && (scene.type === 'narrated' || scene.type === 'presenter')) fail('narrated and presenter scenes need speech');
  }
  if ('headline' in p) out.headline = clampWords(str(p.headline, 80), 7).replace(/\.$/, '');
  if ('bullets' in p) out.bullets = items(p.bullets, 3, 6);
  if ('steps' in p) out.steps = items(p.steps, 4, 6);
  if ('image_prompt' in p && !bookend && !out.media) out.image_prompt = str(p.image_prompt, 400);
  if ('layout' in p && !bookend) {
    if (!MIDDLE_LAYOUTS.includes(p.layout)) fail(`unknown layout "${String(p.layout).slice(0, 30)}"`);
    if (p.layout === 'showcase' && !out.media) fail('showcase needs an attached screenshot');
    if (out.media && !['showcase', 'bullets'].includes(p.layout)) fail('a scene showing an image uses the Screenshot or Bullets layout');
    out.layout = p.layout;
  }
  if ('stat' in p) {
    const s = p.stat;
    out.stat = s && Number.isFinite(Number(s.to))
      ? { from: Number.isFinite(Number(s.from)) ? Number(s.from) : 0, to: Number(s.to), prefix: str(s.prefix, 4), suffix: str(s.suffix, 6), label: clampWords(str(s.label, 60), 10) }
      : null;
  }
  if ('compare' in p) {
    const c = p.compare;
    out.compare = c ? { left_title: str(c.left_title, 30) || 'Before', left: items(c.left, 3, 6), right_title: str(c.right_title, 30) || 'After', right: items(c.right, 3, 6) } : null;
  }
  if ('visual' in p) {
    if (bookend || out.media) { if (p.visual?.kind && p.visual.kind !== DEFAULT_VISUAL) fail('title, outro and screenshot scenes use the standard layout'); }
    else {
      const v = normalizeVisual(p.visual, out);
      if (v.rejected) fail(`visual: ${v.rejected}`);
      out.visual = v;
    }
  }
  return out;
}

/**
 * @param {object} plan   normalized plan (not mutated)
 * @param {object} patch  untrusted
 * @param {{media?: object[]}} [o]  the project's media library (state.ctx.images)
 * @returns {object} new plan
 * @throws {PlanEditError} on anything invalid (nothing is applied)
 */
export function applyPlanEdit(plan, patch, { media = [] } = {}) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) fail('patch must be an object');
  const next = structuredClone(plan);
  if ('title' in patch) next.title = str(patch.title, 120) || fail('title must not be empty');
  if ('style' in patch) next.style = STYLE_IDS.includes(patch.style) ? patch.style : fail(`unknown style "${String(patch.style).slice(0, 30)}"`);
  if ('theme' in patch) {
    const t = patch.theme === null ? null : normalizeTheme(patch.theme);
    if (patch.theme !== null && !t) fail('unknown theme');
    if (t) next.theme = t; else delete next.theme;
  }
  if ('accent' in patch) {
    if (!HEX.test(patch.accent ?? '')) fail('accent must be #rrggbb');
    next.palette = { ...next.palette, accent: patch.accent.toLowerCase() };
  }
  if ('presenterFrame' in patch) {
    if (!next.presenter) fail('this video has no presenter');
    if (!['box', 'circle'].includes(patch.presenterFrame)) fail('presenterFrame must be "box" or "circle"');
    next.presenter = { ...presenterFrame(next.presenter), frame: patch.presenterFrame };
  }
  if ('presenterGender' in patch) {
    if (!next.presenter) fail('this video has no presenter');
    if (!['female', 'male'].includes(patch.presenterGender)) fail('presenterGender must be "female" or "male"');
    next.presenter = presenterGender(presenterFrame(next.presenter), patch.presenterGender);
  }
  if ('scenes' in patch) {
    if (!patch.scenes || typeof patch.scenes !== 'object' || Array.isArray(patch.scenes)) fail('scenes must be an object keyed by scene index');
    for (const [k, p] of Object.entries(patch.scenes)) {
      const i = Number(k);
      if (!Number.isInteger(i) || !plan.scenes[i]) fail(`no scene ${k}`);
      if (!p || typeof p !== 'object') fail(`scene ${k}: edit must be an object`);
      next.scenes[i] = editScene(plan.scenes[i], p, media);
    }
    const shown = next.scenes.map(s => s.media).filter(Boolean);
    if (new Set(shown).size !== shown.length) fail('each image can be shown in one scene only');
  }
  if ('presenterMode' in patch) {
    if (!next.presenter) fail('this video has no presenter');
    if (!['always', 'scenes'].includes(patch.presenterMode)) fail('presenterMode must be "always" or "scenes"');
    next.presenter = { ...next.presenter, mode: patch.presenterMode };
    applyPresenterMode(next);
  }
  if (next.scenes.some(s => s.type === 'presenter') && !next.presenter) fail('this video has no presenter — describe one first (e.g. in chat)');
  // Switching one scene off ends "on every scene".
  if (next.presenter?.mode === 'always' && next.scenes.some(s => s.type === 'narrated' && s.speech)) next.presenter = { ...next.presenter, mode: 'scenes' };
  if ('order' in patch) {
    const o = patch.order;
    const n = plan.scenes.length;
    if (!Array.isArray(o) || !o.every(i => Number.isInteger(i) && i >= 0 && i < n) || new Set(o).size !== o.length) fail('order must list distinct scene indices');
    if (o[0] !== 0 || o.at(-1) !== n - 1) fail('the title stays first and the outro last');
    const scenes = o.map(i => next.scenes[i]);
    if (!scenes.some(s => s.speech)) fail('the video needs at least one spoken scene');
    next.scenes = scenes;
  }
  return next;
}
