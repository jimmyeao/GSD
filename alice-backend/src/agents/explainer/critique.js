/**
 * Frame critique (docs/video-studio-plan.md, Phase 2c — Impeccable's
 * "look at the rendered result" approach): sample frames from a rendered
 * video, ask the vision model (alice-vision) to check each scene against a
 * short checklist, and turn its answers into per-scene findings.
 *
 * A small local vision model is noisy — on a clean 11-scene test video it
 * raised a note on 10 scenes and one false "clipped" fix — so only objective
 * claims (clipped / overlap) that survive a second yes/no question are
 * shown with the storyboard, and only those can act: a confirmed `fix` puts
 * an LLM-written creative scene back on its known-good layout
 * (critiqueActions). The rest is kept in the report.
 * Every failure degrades to "no critique"; it never blocks a render.
 */

import { readFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { config } from '../../config.js';
import { extractFrames } from './hyperframesCli.js';
import { visualOf } from './visuals/index.js';

export const CHECKS = {
  overlap: 'elements overlap or cover each other\'s text',
  clipped: 'text is cut off at the edge of the frame or of its box',
  contrast: 'text is hard to read against what is behind it',
  empty: 'the graphics are missing or the frame is mostly empty',
  crowded: 'too much text or too many elements at once to take in',
  offbrand: 'colours clash with the video\'s palette',
};
const SEVERITIES = ['fix', 'note'];
/**
 * Checks a viewer can verify geometrically. Only these are posted with the
 * storyboard or can revert a scene, and only after a second, focused
 * question confirms them — the rest (crowded / empty / contrast / off-brand)
 * were mostly noise in testing and are kept for the report only.
 */
export const OBJECTIVE = ['clipped', 'overlap'];
const MAX_ISSUES = 4;

/**
 * EXPLAINER_CRITIQUE: "on" (default) = check the storyboard animatic and,
 * in creative mode, the LLM-written scenes before the final render;
 * "notes" = storyboard only; "off" = never.
 */
export function critiqueMode() {
  const m = String(process.env.EXPLAINER_CRITIQUE ?? 'on').toLowerCase();
  return ['on', 'notes', 'off'].includes(m) ? m : 'on';
}

/** The vision model config (null when none is configured). */
export function visionClient() {
  const v = config.models?.vision;
  return v?.endpoint && v?.model ? { endpoint: v.endpoint, model: v.model, apiKey: config.llmGatewayKey } : null;
}

/** When to sample a scene: after its entrances have played (≈55% and 90% in). */
export function sampleTimes(slot, n = 2) {
  const fr = n === 1 ? [0.7] : [0.55, 0.9];
  const last = slot.start + Math.max(0.1, slot.duration - 0.15);
  return fr.map(f => Math.round(Math.min(last, slot.start + slot.duration * f) * 100) / 100);
}

/** The on-screen text a scene is meant to show (for "is it cut off / covered" checks). */
function intendedText(scene) {
  const v = visualOf(scene);
  const parts = [scene.headline?.replace(/\*/g, '')];
  if (v.kind === 'diagram') parts.push(...(v.spec.nodes ?? []).map(n => n.label));
  else parts.push(...(scene.bullets ?? []));
  return parts.filter(Boolean).map(t => `"${t}"`).join(', ') || '(none)';
}

export function critiquePrompt(scene, index, palette = {}) {
  const presenter = scene.type === 'presenter' ? ' The right side holds the on-camera presenter (or a grey placeholder for them) — that is expected.' : '';
  return `These frames are from scene ${index + 1} of a 1920x1080 explainer video (shown smaller).${presenter} Captions in a band at the bottom are expected.
Intended on-screen text: ${intendedText(scene)}
Palette: background ${palette.bg ?? 'n/a'}, text ${palette.text ?? 'n/a'}, accent ${palette.accent ?? 'n/a'}.
Check ONLY for these problems:
${Object.entries(CHECKS).map(([k, d]) => `- "${k}": ${d}`).join('\n')}
Report only problems you can clearly see. If nothing is wrong, reply {"issues": []}.
Use severity "fix" only for something every viewer would notice (text unreadable, cut off or covered); otherwise "note".
Reply with ONLY JSON: {"issues": [{"check": one of ${JSON.stringify(Object.keys(CHECKS))}, "severity": "fix" | "note", "detail": "what and where, under 20 words"}]}`;
}

/**
 * Model text → plain text safe to drop into chat markdown (rendered as HTML
 * by the frontend): no tags, markdown/link syntax or control characters.
 */
export function plainText(v, max = 160) {
  return String(v ?? '').replace(/<[^>]*>/g, ' ').replace(/[<>&`*_~#|\\[\]()!{}]/g, ' ').replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ').trim().slice(0, max);
}

/** Untrusted model reply → clean issue list (unknown checks dropped, ≤ MAX_ISSUES, one per check). */
export function normalizeCritique(reply) {
  const text = String(reply ?? '').replace(/```(?:json)?/gi, '');
  let parsed = null;
  // Try whichever shape starts first (a bare array of objects also contains "{…}").
  const shapes = [['{', '}'], ['[', ']']].sort((x, y) => ((text.indexOf(x[0]) + 1 || Infinity) - (text.indexOf(y[0]) + 1 || Infinity)));
  for (const [open, close] of shapes) {
    const a = text.indexOf(open), b = text.lastIndexOf(close);
    if (a < 0 || b <= a) continue;
    try { parsed = JSON.parse(text.slice(a, b + 1)); break; } catch { /* try the other shape */ }
  }
  const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.issues) ? parsed.issues : [];
  const out = [];
  for (const raw of list) {
    const name = String(raw?.check ?? raw?.problem ?? '').toLowerCase();
    const check = Object.keys(CHECKS).find(k => name === k || name.includes(k) || (k === 'clipped' && /cut off|clip/.test(name)) || (k === 'overlap' && /overlap|cover/.test(name)));
    if (!check || out.some(i => i.check === check)) continue;
    const severity = SEVERITIES.includes(raw?.severity) ? raw.severity : 'note';
    out.push({ check, severity, detail: plainText(raw?.detail ?? raw?.problem ?? CHECKS[check]) || CHECKS[check] });
    if (out.length >= MAX_ISSUES) break;
  }
  return out;
}

async function ask(vision, text, images, { fetchFn = fetch, timeoutMs, maxTokens = 400 }) {
  const res = await fetchFn(`${vision.endpoint}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(vision.apiKey ? { Authorization: `Bearer ${vision.apiKey}` } : {}) },
    signal: AbortSignal.timeout(timeoutMs),
    body: JSON.stringify({ model: vision.model, max_tokens: maxTokens, temperature: 0.1, messages: [{ role: 'user', content: [{ type: 'text', text }, ...images] }] }),
  });
  if (!res.ok) throw new Error(`vision model HTTP ${res.status}`);
  return (await res.json()).choices?.[0]?.message?.content ?? '';
}

export const verifyPrompt = (issue) => `Look very carefully at these video frames. A reviewer claimed: "${issue.detail}" (${CHECKS[issue.check]}).
Is that claim clearly true in these frames? Only say true if you can point at the exact text or element. Reply with ONLY JSON: {"confirmed": true | false}`;

/** Did the model confirm the claim? Anything but an explicit true is "no". */
export function parseConfirmed(reply) {
  const m = /"?confirmed"?\s*:\s*(true|false)/i.exec(String(reply ?? ''));
  return m ? m[1].toLowerCase() === 'true' : /^\s*yes\b/i.test(String(reply ?? ''));
}

/**
 * Ask the vision model about one scene's frames; objective claims are
 * re-asked as a yes/no question and kept with `confirmed`. Throws on
 * transport errors.
 */
export async function critiqueScene(frames, scene, index, { vision, palette, fetchFn = fetch, timeoutMs = 180_000 }) {
  const images = frames.map(f => ({ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${readFileSync(f).toString('base64')}` } }));
  const issues = normalizeCritique(await ask(vision, critiquePrompt(scene, index, palette), images, { fetchFn, timeoutMs }));
  for (const issue of issues) {
    if (OBJECTIVE.includes(issue.check)) issue.confirmed = parseConfirmed(await ask(vision, verifyPrompt(issue), images, { fetchFn, timeoutMs, maxTokens: 40 }));
  }
  return issues;
}

/**
 * Critique a rendered video scene by scene.
 * @param {string} video   rendered mp4
 * @param {object} plan    normalized plan
 * @param {{start:number, duration:number}[]} slots
 * @param {{dir: string, vision?: object, palette?: object, only?: number[], budgetMs?: number,
 *          fetchFn?: Function, extract?: Function, onProgress?: Function}} o
 * @returns {Promise<{findings: {scene: number, issues: object[]}[], warnings: string[], skipped: number}>}
 */
export async function critiqueVideo(video, plan, slots, { dir, vision = visionClient(), palette = plan.palette, only, budgetMs = 240_000, fetchFn, extract = extractFrames, onProgress = () => {} }) {
  const findings = [], warnings = [];
  if (!vision) return { findings, warnings: ['frame check skipped: no vision model configured'], skipped: plan.scenes.length };
  const outDir = join(dir, '.work', 'critique');
  mkdirSync(outDir, { recursive: true });
  const indices = (only ?? plan.scenes.map((_, i) => i)).filter(i => slots[i]);
  const deadline = Date.now() + budgetMs;
  let skipped = 0;
  for (const [k, i] of indices.entries()) {
    if (Date.now() > deadline) { skipped = indices.length - k; warnings.push(`frame check: time budget used up, ${skipped} scene(s) not checked`); break; }
    onProgress(`Checking frames of scene ${i + 1}…`);
    try {
      const frames = await extract(video, sampleTimes(slots[i]), outDir, `scene-${i}`);
      if (!frames.length) continue;
      const issues = await critiqueScene(frames, plan.scenes[i], i, { vision, palette, fetchFn, timeoutMs: Math.max(10_000, Math.min(180_000, deadline - Date.now())) });
      if (issues.length) findings.push({ scene: i, issues });
    } catch (err) {
      // Model down or unreachable: one warning, stop (don't time out N times).
      skipped = indices.length - k;
      warnings.push(`frame check stopped: ${err.message}`);
      break;
    }
  }
  return { findings, warnings, skipped };
}

/**
 * What to do about findings: `revert` = creative (LLM-written) scenes with a
 * confirmed `fix` issue, to be put back on their layout; every issue is also a note.
 * @param {{scene:number, issues:object[]}[]} findings
 * @param {{index:number, source:string}[]} sources  per scene: 'llm' | 'layout'
 */
export function critiqueActions(findings, sources = []) {
  const revert = [];
  const notes = [];
  for (const f of findings) {
    const llm = sources.find(s => s.index === f.scene)?.source === 'llm';
    if (llm && f.issues.some(i => i.severity === 'fix' && i.confirmed)) revert.push(f.scene);
    for (const i of f.issues) notes.push({ scene: f.scene, ...i });
  }
  return { revert, notes };
}

/** Storyboard message block: confirmed objective issues only ('' when there are none). */
export function critiqueMarkdown(findings, warnings = []) {
  const lines = findings.flatMap(f => f.issues.filter(i => i.confirmed).map(i => `- Scene ${f.scene + 1}: ${i.detail}${i.severity === 'fix' ? ' **(fix)**' : ''}`));
  if (!lines.length) return warnings.length ? `_Frame check: ${warnings.join('; ')}_` : '';
  return `**Frame check** (automatic, from the vision model — it can be wrong; tell me what to change if you agree):\n${lines.join('\n')}${warnings.length ? `\n\n_${warnings.join('; ')}_` : ''}`;
}
