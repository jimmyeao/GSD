/**
 * The "film" format — a documentary-style story told in generated footage
 * (visuals/generated.js) with first-person voiceover; on-screen text is only
 * lower-thirds, the title/CTA cards and captions.
 *
 * The planner is asked for shots, but the structure is enforced HERE, in
 * code: the local model ignores structural asks ("every scene is footage")
 * and falls back to bullet/compare cards, which is how a film brief ended up
 * as text slides (conv-225).
 */

import { validateGenerated, cleanShot } from './visuals/generated.js';

export const FILM = 'film';
export const MAX_INSERTS = 2; // screenshot "product insert" scenes a film may keep
export const BEATS = ['outcome-a', 'outcome-b'];

/** The person every cast shot keeps (the presenter if there is one, else the film's lead). */
export const castOf = (plan) => plan?.presenter ?? plan?.cast ?? null;

/** Extra schema + rules for the planner prompt. */
export function filmPromptRules({ shots = 0 } = {}) {
  return `
FILM FORMAT — this is a short cinematic documentary-style film, not a slide deck:
- Add top-level "cast": { "gender": "female" | "male", "description": string } — the main character who appears on screen (age, face, hair, glasses, clothing). Every shot with them keeps this exact person.
- Add top-level "look": string — the cinematography for every shot: lens, light, colour and mood (e.g. "anamorphic 35mm, low warm practical light, teal shadows, shallow depth of field, subtle grain").
- Every scene between the title and the outro is ONE generated shot: "visual": { "kind": "generated", "spec": { "shot": string, "cast": boolean, "camera": "push-in" | "pan" | "handheld" | "static" | "orbit", "grade": "none" | "cold" | "warm" } }.
  "shot" is one concrete sentence a camera could film: who is in frame, where, doing what, and the light (e.g. "the founder alone at a cluttered desk at 2am, lit by his laptop, rubbing his eyes"). The shot must SHOW what the line says: every person, crowd or thing the "speech" puts in the scene is in frame (a line about "my company behind me" → his team standing behind him). Give an action that keeps going for the whole shot (cheering, clapping, typing, walking), not a single change that is over in a second. Say who does what: when people react to the character (applause, cheering), the character receives it — "he stands still, smiling, as the crowd applauds him" — or the model has him join in. Never text, screens with words, brand names or logos in a shot.
- Tell it as a story with a beginning, a turn and an ending: show, don't list. "speech" is the voiceover — first person when it is the character's story.
- Write the voiceover like a TV advert: natural, conversational, short sentences someone would actually say out loud. No labels or signposts ("Path one:", "Option two:", "Step 3"), no lists, no feature names read out; let the pictures do the explaining. A scene can have a very short line, or none at all, and still work.
- "headline" is a short documentary lower-third (2-5 words, e.g. "Week twelve", "The other door"); "bullets" stay empty; no "stat", "steps" or "compare".
- When the story has alternative outcomes (a "sliding doors" moment, before/after, two futures), give each outcome its OWN scene, back to back, with "beat": "outcome-a" for the worse one and "beat": "outcome-b" for the better one.
- The moment the story splits (the "sliding doors" fork) can be ONE split-screen scene: two futures from the same instant side by side — "spec": { "shot": the left half, the worse path, "grade": "cold", "split": { "shot": the right half, the better path, "cast": boolean, "grade": "warm" } }. Both halves start from the same moment and then diverge (e.g. left: the team pulls him back from the stage door; right: he steps through it alone). Use at most one split screen.${shots ? `
- At most ${MAX_INSERTS} scenes may show an attached screenshot instead (set "media", layout "showcase") — only where seeing the real product matters most; every other scene is a shot.` : ''}`;
}

/**
 * A film cuts like an advert: soft dissolves only (the cinema style's slow
 * crossfade), no flashes, whip-pans or light leaks, no per-scene text effects;
 * a light film grain over the whole video.
 */
export function filmEffects(plan) {
  if (plan?.format !== FILM) return plan;
  for (const scene of plan.scenes) scene.effects = { transition: '', items: [] };
  plan.effects = { overlay: 'grain' };
  return plan;
}

/** Shot spec for a scene that didn't come with one. */
function shotFor(scene) {
  const own = scene.visual?.kind === 'generated' ? scene.visual.spec : null;
  const shot = own?.shot ?? scene.visual?.spec?.shot ?? scene.visual_idea ?? scene.image_prompt ?? '';
  return { ...(own ?? {}), shot: shot.length >= 12 ? shot : `A cinematic documentary shot: ${scene.speech}` };
}

/**
 * Enforce the film structure on a normalized plan. Mutates and returns it.
 * Idempotent (runs after normalizePlan, plan edits and before every build).
 */
export function applyFilmFormat(plan) {
  if (plan?.format !== FILM) return plan;
  const cast = castOf(plan);
  let inserts = 0;
  for (const scene of plan.scenes) {
    if (scene.type === 'title' || scene.type === 'outro') continue;
    if (scene.media && inserts < MAX_INSERTS) { inserts++; continue; }
    scene.media = '';
    if (scene.type === 'presenter') continue; // a lip-synced moment the client asked for
    const raw = shotFor(scene);
    if (!cast) raw.cast = false; // no character defined → nobody to keep consistent
    // The outcome grades are structural (the model picked them backwards on conv-226).
    if (scene.beat === 'outcome-a') raw.grade = 'cold';
    if (scene.beat === 'outcome-b') raw.grade = 'warm';
    const v = validateGenerated({ ...raw, shot: cleanShot(raw.shot, plan) }, scene, plan);
    scene.visual = v.spec ? { kind: 'generated', spec: v.spec } : scene.visual;
    scene.layout = 'statement';
    scene.bullets = [];
    scene.stat = null;
    scene.steps = [];
    scene.compare = null;
    scene.image_prompt = '';
  }
  return filmEffects(plan);
}

/** Film-only plan fields from the planner's raw JSON (cast, look, beats). */
export function filmFields(raw, plan) {
  const s = (v, n) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
  const desc = s(raw?.cast?.description, 400) || s(raw?.presenter?.description, 400);
  if (desc) plan.cast = { description: desc, gender: ['female', 'male'].includes(raw?.cast?.gender ?? raw?.presenter?.gender) ? (raw.cast?.gender ?? raw.presenter.gender) : (/\b(woman|female|she|her)\b/i.test(desc) ? 'female' : 'male') };
  plan.look = s(raw?.look, 240);
  plan.format = FILM;
  plan.style = 'cinema'; // no ornaments, quiet type, slow dissolves (styles.js) — the user can still restyle
  return plan;
}
