/**
 * Video length, held in code: the brief's own "60–75 seconds" wins over the
 * form default, and a storyboard more than ~15% off the target gets one
 * focused rewrite of its spoken lines (the planner prompt alone gave 51 s
 * for a 60–75 s brief).
 */

import { complete } from '../llmClient.js';
import { extractJson, str, clampWords, MAX_SPEECH_WORDS } from './planner.js';
import { findUnsupportedClaims } from './grounding.js';

const WPS = 2.5;            // speech rate the planner writes for
const PAD = 0.9;            // per spoken scene: lead-in + tail (timeline.js VOICE_LEAD + TAIL)
const CARD = { title: 3.5, outro: 4 };
const TOLERANCE = 0.15;

/** Seconds asked for in the brief ("60–75 seconds", "90s", "2 minutes"), or null. */
export function targetFromBrief(brief) {
  const t = String(brief ?? '');
  const range = t.match(/(\d{2,3})\s*(?:–|—|-|to)\s*(\d{2,3})\s*(?:s\b|secs?\b|seconds?\b)/i);
  if (range) return clampTarget((Number(range[1]) + Number(range[2])) / 2);
  const secs = t.match(/(\d{2,3})\s*(?:-\s*)?(?:s\b|secs?\b|seconds?\b)/i);
  if (secs) return clampTarget(Number(secs[1]));
  const mins = t.match(/(\d+(?:\.\d+)?)\s*(?:-\s*)?(?:mins?\b|minutes?\b)/i);
  if (mins) return clampTarget(Number(mins[1]) * 60);
  return null;
}
const clampTarget = (s) => Math.max(15, Math.min(180, Math.round(s)));

const wordCount = (s) => String(s ?? '').split(/\s+/).filter(Boolean).length;

/** Estimated length of a plan before any audio exists. */
export function estimateSeconds(plan) {
  return Math.round(plan.scenes.reduce((t, s) => t + (s.speech ? wordCount(s.speech) / WPS + PAD : CARD[s.type] ?? 3.5), 0) * 10) / 10;
}

/** Words of speech the spoken scenes need in total to hit `target` seconds. */
export function wordsFor(plan, target) {
  const fixed = plan.scenes.reduce((t, s) => t + (s.speech ? PAD : CARD[s.type] ?? 3.5), 0);
  return Math.max(0, Math.round((target - fixed) * WPS));
}

export const offTarget = (plan, target) => !!target && Math.abs(estimateSeconds(plan) - target) > target * TOLERANCE;

/**
 * One rewrite of the spoken lines toward `target` seconds (same scenes,
 * meaning and facts). Never throws; returns the plan (mutated).
 */
export async function pacePlan(llm, plan, { target, brief = '', sourceText = '', answers = '', completeFn = complete } = {}) {
  if (!offTarget(plan, target)) return plan;
  const spoken = plan.scenes.map((s, i) => ({ i, s })).filter(x => x.s.speech);
  const need = wordsFor(plan, target);
  const per = Math.min(MAX_SPEECH_WORDS, Math.max(6, Math.round(need / Math.max(1, spoken.length))));
  const now = spoken.reduce((t, x) => t + wordCount(x.s.speech), 0);
  const messages = [
    { role: 'system', content: `You edit the voiceover of a short video so it runs the right length. Output ONLY JSON: {"speech": [string, ...]} — one line per numbered scene, same order. Keep each scene's meaning, facts and names; ${need > now ? 'expand with concrete, benefit-led detail from the brief (no new claims, numbers or features)' : 'tighten without losing the key point'}. About ${per} words per line, never more than ${MAX_SPEECH_WORDS}. Conversational, no stage directions. Think briefly and answer once.` },
    { role: 'user', content: `The lines total ${now} words; they need about ${need} words (${target} seconds).\n\nBrief:\n${String(brief).slice(0, 2500)}\n\nLines:\n${spoken.map((x, k) => `${k + 1}. [${x.s.headline}] ${x.s.speech}`).join('\n')}` },
  ];
  try {
    const raw = extractJson(await completeFn(llm.endpoint, llm.model, messages, { numPredict: 3000, temperature: 0.4, noThink: true, signal: AbortSignal.timeout(180_000) }));
    const lines = Array.isArray(raw?.speech) ? raw.speech : [];
    if (lines.length !== spoken.length) throw new Error(`got ${lines.length} lines for ${spoken.length} scenes`);
    const facts = [brief, sourceText, answers].join('\n');
    spoken.forEach((x, k) => {
      const line = clampWords(str(lines[k], 400), MAX_SPEECH_WORDS);
      if (!line) return;
      // A rewrite that invents a claim keeps the original line.
      const trial = { ...x.s, speech: line };
      if (findUnsupportedClaims({ scenes: [trial] }, facts).length > findUnsupportedClaims({ scenes: [x.s] }, facts).length) return;
      x.s.speech = line;
    });
  } catch (err) {
    console.warn(`[explainer] pacing skipped: ${err.message}`);
  }
  return plan;
}
