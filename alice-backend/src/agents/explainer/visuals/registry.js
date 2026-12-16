/**
 * Scene visual kinds — the pluggable "what fills this scene's graphics area"
 * layer of the explainer pipeline (docs/video-studio-plan.md, Phase 0).
 *
 * Every scene carries `visual: { kind, spec }`. "layout" (the code-owned
 * layout library) is the default and the universal fallback; other kinds
 * (diagram, three, blender, manim, clip…) register themselves here and are
 * only offered to the planner when their runtime is available.
 *
 * A kind is:
 *   {
 *     id:          string                         unique, [a-z][a-z0-9-]*
 *     label:       string                         shown in the storyboard / Studio page
 *     phase:       'compose' | 'cpu' | 'gpu'      when its assets are made:
 *                    compose = nothing to prepare, HTML only
 *                    cpu     = prepare() runs on CPU (also for the animatic)
 *                    gpu     = prepare() needs the GPU — runs in the full
 *                              render's media window, after ComfyUI is freed
 *     phases?:     string[]                       extra/other phases prepare() runs in (e.g.
 *                    ['cpu', 'gpu'] — cpu for the animatic, gpu in the full
 *                    render); prepare gets ctx.phase. Default [phase].
 *     scripts?:    string[]                       page scripts the composition needs
 *                    (project-relative, e.g. "assets/three.hf.min.js"),
 *                    loaded by index.html only when a scene uses the kind
 *     available(): boolean                        runtime present? (cheap, sync)
 *     plannerHint: string                         one line for the planner prompt
 *     validate(spec, scene): { spec } | { error } untrusted LLM spec → clean spec
 *     prepare?(ctx): Promise<object|void>         makes assets; result merged into assets[i].visual
 *                    ctx: { dir, index, scene, spec, asset, images, phase, plan, duration, ensureGpu, onProgress,
 *                           stage ('storyboard' | 'render'), portraitFile, seed }
 *                    ensureGpu(): call right before real GPU work in the gpu phase — the
 *                    pipeline pauses the LLM and frees ComfyUI's models for it
 *                    (duration: the scene's length in seconds when known — the full render)
 *     build(compId, scene, spec, info): string    scene sub-composition HTML
 *     fullBleed?:  boolean                        mounted over the whole frame (not a safe area)
 *     rootLayer?(i, spec, asset, slot, held, fadeIn): { html, tweens }
 *                    media placed on the ROOT timeline under the scene's graphics
 *                    (HyperFrames mixes audio from root media only)
 *   }
 * build() gets the same `info` as the layout library (style, palette, font,
 * duration, words, media*, logoFile, canvas…) plus `visualAsset` — whatever
 * prepare() returned, or undefined (e.g. in the animatic, before GPU work),
 * in which case it must render a placeholder.
 */

export const DEFAULT_VISUAL = 'layout';
const PHASES = ['compose', 'cpu', 'gpu'];
const ID = /^[a-z][a-z0-9-]{0,31}$/;
const KINDS = new Map();

const layoutVisual = () => ({ kind: DEFAULT_VISUAL, spec: {} });

export function registerVisual(def) {
  if (!def || typeof def !== 'object') throw new TypeError('visual kind must be an object');
  if (!ID.test(def.id ?? '')) throw new TypeError(`visual kind id must match ${ID}`);
  if (!PHASES.includes(def.phase)) throw new TypeError(`visual kind ${def.id}: phase must be one of ${PHASES.join(', ')}`);
  for (const fn of ['available', 'validate', 'build']) {
    if (typeof def[fn] !== 'function') throw new TypeError(`visual kind ${def.id}: ${fn}() is required`);
  }
  const phases = def.phases ?? [def.phase];
  if (!Array.isArray(phases) || !phases.length || !phases.every(p => PHASES.includes(p))) throw new TypeError(`visual kind ${def.id}: phases must be a list of ${PHASES.join(', ')}`);
  if (phases.some(p => p !== 'compose') && typeof def.prepare !== 'function') throw new TypeError(`visual kind ${def.id}: phase "${phases.find(p => p !== 'compose')}" needs prepare()`);
  if (KINDS.has(def.id)) throw new Error(`visual kind ${def.id} is already registered`);
  KINDS.set(def.id, Object.freeze({ label: def.id, plannerHint: '', scripts: [], ...def, phases }));
}

/** Tests only — the built-in layout kind can't be removed. */
export function unregisterVisual(id) {
  if (id !== DEFAULT_VISUAL) KINDS.delete(id);
}

export const visualKind = (id) => KINDS.get(id);
export const visualKinds = () => [...KINDS.keys()];

/** Kinds whose runtime is present right now. A probe that throws counts as unavailable. */
export function availableVisualKinds() {
  return [...KINDS.values()].filter((k) => {
    try { return !!k.available(); } catch { return false; }
  }).map(k => k.id);
}

/**
 * Untrusted `visual` from the planner → a renderable one. Anything unknown,
 * unavailable or invalid becomes "layout" (with `rejected` saying why, so
 * the storyboard can show it).
 */
export function normalizeVisual(raw, scene, { available = availableVisualKinds() } = {}) {
  const kind = typeof raw === 'string' ? raw : raw?.kind;
  if (!kind || kind === DEFAULT_VISUAL) return layoutVisual();
  const def = KINDS.get(kind);
  if (!def) return { ...layoutVisual(), rejected: `unknown visual kind "${String(kind).slice(0, 40)}"` };
  if (!available.includes(kind)) return { ...layoutVisual(), rejected: `${kind} is not available on this server` };
  let res;
  try {
    res = def.validate(raw?.spec && typeof raw.spec === 'object' ? raw.spec : {}, scene);
  } catch (err) {
    res = { error: err.message };
  }
  if (!res || res.error || !res.spec) return { ...layoutVisual(), rejected: `${kind}: ${res?.error ?? 'invalid spec'}` };
  return { kind, spec: res.spec };
}

/** The visual to render for a scene (old plans have none → layout). */
export function visualOf(scene) {
  const v = scene?.visual;
  return v && KINDS.has(v.kind) ? v : layoutVisual();
}

/** Does this scene's visual cover the whole frame (generated footage)? */
export const isFullBleed = (scene) => !!KINDS.get(visualOf(scene).kind)?.fullBleed;

export const isLayoutScene = (scene) => visualOf(scene).kind === DEFAULT_VISUAL;

/** Give every scene of a pre-visual-kinds plan an explicit visual. Mutates and returns plan. */
export function migratePlan(plan) {
  for (const scene of plan?.scenes ?? []) {
    if (!scene.visual || typeof scene.visual !== 'object' || !scene.visual.kind) scene.visual = layoutVisual();
  }
  return plan;
}

/** Kinds used by this plan that need the given phase. */
export function phaseKinds(plan, phase) {
  return [...new Set((plan?.scenes ?? []).map(s => visualOf(s).kind))].filter(id => KINDS.get(id).phases.includes(phase));
}

/** Page scripts the plan's visual kinds need (index.html loads them after GSAP). */
export function visualScripts(plan) {
  const kinds = new Set((plan?.scenes ?? []).map(s => visualOf(s).kind));
  return [...new Set([...kinds].flatMap(id => KINDS.get(id).scripts))];
}

/**
 * Scene graphics HTML for any kind. A non-layout kind that throws falls back
 * to the layout library so a project always composes.
 */
export function buildSceneHtml(compId, scene, info, { onWarning = () => {} } = {}) {
  const v = visualOf(scene);
  if (v.kind !== DEFAULT_VISUAL) {
    try {
      return KINDS.get(v.kind).build(compId, scene, v.spec, info);
    } catch (err) {
      onWarning(`${compId}: ${v.kind} visual failed (${err.message}) — standard layout used`);
    }
  }
  return KINDS.get(DEFAULT_VISUAL).build(compId, scene, {}, info);
}

/**
 * Run prepare() for every scene whose kind belongs to `phase`. A failure
 * demotes that scene to "layout" (plan is mutated) and becomes a warning.
 * @returns {Promise<string[]>} warnings
 */
export async function runVisualPhase(phase, dir, plan, assets, { onProgress = () => {}, images = [], durations = [], ensureGpu = async () => {}, stage = 'render', portraitFile = null, seed } = {}) {
  const warnings = [];
  for (const [i, scene] of plan.scenes.entries()) {
    const v = visualOf(scene);
    const def = KINDS.get(v.kind);
    if (!def.phases.includes(phase) || !def.prepare) continue;
    onProgress(`Scene ${i + 1}: preparing ${def.label}…`);
    try {
      const out = await def.prepare({ dir, index: i, scene, spec: v.spec, asset: assets[i], images, phase, plan, duration: durations[i], ensureGpu, onProgress, stage, portraitFile, seed });
      if (out) assets[i].visual = { ...(assets[i].visual ?? {}), ...out };
    } catch (err) {
      warnings.push(`scene ${i + 1}: ${def.label} failed (${err.message}) — standard layout used`);
      scene.visual = { ...layoutVisual(), rejected: `${v.kind} failed: ${err.message}`.slice(0, 200) };
      delete assets[i].visual;
    }
  }
  return warnings;
}

/** Planner prompt lines for the non-layout kinds on offer ('' when none). */
export function plannerHints(available = availableVisualKinds()) {
  return available.filter(id => id !== DEFAULT_VISUAL && KINDS.has(id))
    .map(id => `  - "${id}": ${KINDS.get(id).plannerHint || KINDS.get(id).label}`).join('\n');
}
