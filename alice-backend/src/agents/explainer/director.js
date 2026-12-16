/**
 * The director: one pass over the WHOLE storyboard that makes it a single
 * piece (it replaces the per-scene effects review as the creative pass).
 *
 * The LLM sees every scene at once, the visual add-ons on offer (Blender,
 * three.js, diagrams) and, per scene, a short list of HyperFrames catalogue
 * items that fit it (not the 24k-char menu). It returns a small JSON
 * direction:
 *   world     one backdrop for the whole video (continuity.js)
 *   motif     the idea/object that recurs, handed to the scene writer
 *   scenes    per scene: transition, catalogue items, an optional better
 *             visual (kind + spec)
 * Code then enforces what the local model doesn't do reliably: valid specs,
 * limits on slow 3D, one transition family, one Blender lighting mood, and
 * which scenes Qwen must write (an adapted catalogue item needs its source).
 */

import { complete } from '../llmClient.js';
import { loadCatalog, curate, NATIVE } from './catalog.js';
import { STYLES } from './styles.js';
import { normalizeEffects } from './effectsReview.js';
import { normalizeVisual, availableVisualKinds, plannerHints, visualOf, isLayoutScene, DEFAULT_VISUAL } from './visuals/index.js';
import { AMBIENTS } from './continuity.js';
import { filmEffects } from './film.js';

const SHORTLIST = 8;
const MAX_BLENDER = 2;   // GPU minutes each
const ENERGETIC = new Set(['boldpop', 'neon', 'techgrid']);
export const FAMILIES = {
  calm: ['fade-through', 'iris-reveal', 'light-leak', 'directional-wipe', 'zoom-through-transition'],
  energetic: ['whip-pan-cut', 'zoom-through-transition', 'flash-through-white', 'page-slide', 'light-leak'],
};

// Which catalogue roles suit a scene, best first.
function rolesFor(scene, i, last) {
  if (i === 0) return ['logo', 'text'];
  if (i === last) return ['cta', 'logo', 'text'];
  if (scene.media) return ['callout', 'demo'];
  switch (scene.layout) {
    case 'stat': return ['data', 'text'];
    case 'steps': return ['demo', 'data', 'text'];
    case 'compare': return ['demo', 'data', 'text'];
    case 'bullets': return ['text', 'demo', 'data'];
    default: return ['text', 'demo'];
  }
}

const words = (s) => String(s ?? '').toLowerCase().match(/[a-z]{4,}/g) ?? [];

/** A few catalogue items that fit scene i: role first, then words shared with the scene. */
export function shortlist(scene, i, last, menu, k = SHORTLIST) {
  const roles = rolesFor(scene, i, last);
  const text = new Set(words(`${scene.headline} ${scene.speech} ${(scene.bullets ?? []).join(' ')}`));
  const seen = new Set();
  return menu
    .filter(m => roles.includes(m.role) && m.role !== 'transition' && m.role !== 'overlay')
    .filter(m => !m.native || (!seen.has(m.native) && seen.add(m.native)))
    .map(m => ({ m, score: (roles.length - roles.indexOf(m.role)) * 10 + words(`${m.name} ${m.description} ${(m.tags ?? []).join(' ')}`).filter(w => text.has(w)).length + (m.native ? 1 : 0) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, k)
    .map(x => x.m);
}

/** Does Qwen have to write this scene (an adapted catalogue item needs its real source)? */
export function adaptsCatalog(scene) {
  return !scene.media && isLayoutScene(scene) && (scene.effects?.items ?? []).some(n => !NATIVE[n]);
}

/** An image prompt that can't paint text, brand names or people into the world. */
export function cleanImagePrompt(prompt, plan) {
  const brand = (plan.title ?? '').split(/\s+/).filter(w => /[A-Z].*[A-Z]|^[A-Z][a-z]+[A-Z]/.test(w) || w.length > 3).map(w => w.replace(/[^\w]/g, '')).filter(Boolean);
  let p = String(prompt ?? '')
    .replace(/["“][^"”]*["”]|'[^']{2,}'/g, ' ')
    .replace(/\*/g, '')
    .replace(/\b(text|logos?|letters?|words?|typography|captions?|titles?|signs?|screens?|monitors?|people|person|man|woman|men|women|faces?|crowd)\b/gi, ' ');
  for (const b of brand) p = p.replace(new RegExp(`\\b${b.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'gi'), ' ');
  return p.replace(/\s+([,.])/g, '$1').replace(/(,\s*){2,}/g, ', ').replace(/\s{2,}/g, ' ').replace(/^[\s,]+|[\s,]+$/g, '').slice(0, 300);
}

export function buildDirectorPrompt(plan, menu, { creative = false, feedback = '', previous = null, available = availableVisualKinds() } = {}) {
  const last = plan.scenes.length - 1;
  const family = ENERGETIC.has(plan.style) ? 'energetic' : 'calm';
  const hints = plannerHints(available);
  const system = `You are the director of a short product video built with HyperFrames. The storyboard is written; your job is to make it flow as ONE piece instead of a run of separate slides. Output ONLY JSON, no prose:
{"world": {"prompt": string, "ambient": ${AMBIENTS.map(a => `"${a}"`).join(' | ')}}, "motif": string, "overlay": "" | "vignette" | "grain-overlay",
 "scenes": [{"transition": string, "items": [string], "visual": null | {"kind": string, "spec": object}, "why": string}]}   // one entry per scene, in order

How to direct it:
- world: every scene sits in the same place. "prompt" describes ONE atmospheric backdrop photo for the whole video — a material, light and space that suits the brand (e.g. "dark glass and brushed steel, soft teal rim light, deep shadows, shallow depth of field"). No people, no text, no screens, no logos, no brand names. "" = use the style's own abstract backdrop. "ambient" = the abstract backdrop's motion when there is no photo.
- motif: one object or idea that recurs and develops across the scenes (e.g. "a single screen that multiplies, then links up, then becomes the dashboard"), so each scene picks up where the last one left off.
- visual: give a scene a better visual where it helps the story (null = keep the current one). Available add-ons:
${hints || '  (none — keep the standard layouts)'}
  Use them where depth or a diagram genuinely explains something; consecutive scenes may continue the same 3D world. At most ${MAX_BLENDER} Blender scenes. Never on the first or last scene, or on scenes showing a screenshot.
- transition: how the scene is entered (scene 1: ""). This video's family is ${family}: ${FAMILIES[family].join(', ')}. Vary them, never the same twice in a row.
- items: at most 2 catalogue items per scene, by exact name, from that scene's list below. Items marked [native] always work; others are adapted from their real source code, so pick one only where it clearly fits the content.
- why: a few words on how the scene connects to the one before.
${previous ? '- Keep the current direction unless the client feedback asks for a change or the scene changed.\n' : ''}- Think briefly and answer once.`;
  const scenes = plan.scenes.map((s, i) => {
    const v = visualOf(s);
    const list = shortlist(s, i, last, menu).map(m => `${m.name}${m.native ? ' [native]' : ''}: ${m.description.slice(0, 90)}`).join('; ');
    return `${i + 1}. ${s.type} | ${s.layout}${v.kind !== DEFAULT_VISUAL ? ` | visual ${v.kind}${v.spec?.template ? ` ${v.spec.template}` : ''}` : ''}${s.media ? ' | shows a screenshot' : ''}
   "${s.headline}" — ${s.speech || '(no speech)'}
   catalogue: ${list || '(none)'}`;
  }).join('\n');
  const user = `Video: "${plan.title}" — style "${plan.style}" (${STYLES[plan.style]?.description ?? ''}), accent ${plan.palette?.accent}${creative ? ' — creative mode (every plain scene is written from scratch)' : ''}
${scenes}${previous ? `\n\nCurrent direction:\n${JSON.stringify(previous)}` : ''}${feedback ? `\n\nClient feedback: ${feedback}` : ''}`;
  return [{ role: 'system', content: system }, { role: 'user', content: user }];
}

function parseJson(reply) {
  const t = String(reply ?? '').replace(/```(?:json)?/gi, '');
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  try { return JSON.parse(t.slice(a, b + 1)); } catch { return null; }
}

/**
 * Validate a raw direction and apply it to the plan (mutates and returns it).
 * Visual changes go through normalizeVisual; slow/odd choices are refused.
 */
export function applyDirection(raw, plan, menu, { creative = false, available = availableVisualKinds() } = {}) {
  const last = plan.scenes.length - 1;
  const rs = Array.isArray(raw?.scenes) ? raw.scenes : [];
  // 1. Visuals (before effects: a scene that becomes 3D can't take adapted items).
  let blender = plan.scenes.filter(s => visualOf(s).kind === 'blender').length;
  plan.scenes.forEach((s, i) => {
    const v = rs[i]?.visual;
    if (!v || typeof v !== 'object' || i === 0 || i === last || s.media) return;
    if (plan.format === 'film' && visualOf(s).kind === 'generated' && v.kind !== 'generated') return; // a film's shots stay footage
    if (v.kind === visualOf(s).kind && JSON.stringify(v.spec ?? {}) === JSON.stringify(visualOf(s).spec ?? {})) return;
    const next = normalizeVisual(v, s, { available });
    if (next.rejected) return;
    if (next.kind === 'blender' && visualOf(s).kind !== 'blender' && blender >= MAX_BLENDER) return;
    if (next.kind === 'blender' && visualOf(s).kind !== 'blender') blender++;
    if (next.kind !== 'blender' && visualOf(s).kind === 'blender') blender--;
    s.visual = next;
  });
  // One lighting mood for every Blender scene, so the 3D reads as one world.
  const hdri = plan.scenes.map(s => visualOf(s)).find(v => v.kind === 'blender' && v.spec?.hdri)?.spec.hdri;
  if (hdri) for (const s of plan.scenes) if (visualOf(s).kind === 'blender') s.visual = { ...s.visual, spec: { ...s.visual.spec, hdri } };

  // 2. Effects: adapted items only on plain middle scenes (Qwen writes those);
  //    bookends keep their templates (an LLM-written CTA once painted an opaque box).
  const writers = plan.scenes.map((s, i) => (i > 0 && i < last && !s.media && isLayoutScene(s) ? 'custom' : 'template'));
  const fx = normalizeEffects(raw, plan, menu, { creative, writers });
  // One transition family per video.
  const family = FAMILIES[ENERGETIC.has(plan.style) ? 'energetic' : 'calm'];
  let prev = null;
  fx.scenes.forEach((f, i) => {
    if (i === 0) return;
    if (f.transition && !family.includes(f.transition)) f.transition = family.find(n => NATIVE[n]?.id !== prev) ?? '';
    if (f.transition && NATIVE[f.transition]?.id === prev) f.transition = family.find(n => NATIVE[n]?.id !== prev) ?? f.transition;
    prev = f.transition ? NATIVE[f.transition]?.id : null;
  });
  plan.scenes.forEach((s, i) => { s.effects = fx.scenes[i]; });
  plan.effects = { overlay: fx.overlay };
  filmEffects(plan); // a film keeps its soft dissolves

  // 3. World + motif.
  const w = raw?.world ?? {};
  plan.world = { prompt: cleanImagePrompt(w.prompt, plan), ambient: AMBIENTS.includes(w.ambient) ? w.ambient : 'gradient' };
  plan.direction = { motif: String(raw?.motif ?? '').slice(0, 240) };
  return plan;
}

/** The current direction in the shape the prompt shows back (for revisions). */
export function currentDirection(plan) {
  if (!plan?.scenes?.some(s => s.effects) && !plan?.world) return null;
  return {
    world: plan.world ?? null, motif: plan.direction?.motif ?? '', overlay: plan.effects?.overlay ?? '',
    scenes: plan.scenes.map(s => ({ headline: s.headline, ...(s.effects ?? {}), visual: visualOf(s).kind })),
  };
}

/**
 * Direct the plan. Never throws: on failure the plan keeps its current
 * effects and world.
 */
export async function directPlan(llm, plan, { creative = false, feedback = '', previous = null, completeFn = complete, catalog, available } = {}) {
  try {
    const menu = curate(catalog ?? await loadCatalog());
    const reply = await completeFn(llm.endpoint, llm.model, buildDirectorPrompt(plan, menu, { creative, feedback, previous, available }),
      { numPredict: 6000, temperature: 0.5, noThink: true, signal: AbortSignal.timeout(240_000) });
    const raw = parseJson(reply);
    if (!raw) throw new Error('no JSON in the reply');
    applyDirection(raw, plan, menu, { creative, available });
  } catch (err) {
    console.warn(`[explainer] director skipped: ${err.message}`);
  }
  return plan;
}
