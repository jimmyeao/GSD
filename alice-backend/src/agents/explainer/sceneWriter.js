/**
 * LLM-written scene graphics for the explainer pipeline.
 *
 * Each scene gets its own HyperFrames sub-composition (a transparent
 * overlay: headline, bullets, shapes, motion), mounted at its scene's safe
 * area. The model writes the whole file; we gate it with cheap static checks
 * + `hyperframes check` (lint, runtime console errors, layout overlap/
 * overflow, contrast — in a real browser), feed the exact findings back for
 * up to MAX_FIX_ROUNDS repairs, and fall back to the
 * deterministic template (timeline.js fallbackSceneHtml) for any scene that
 * still fails — so a weak generation can only make a scene plainer, never
 * break the render.
 *
 * All scenes are generated concurrently (vLLM batches them); one `check`
 * per round then covers every candidate scene at once.
 */

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { complete } from '../llmClient.js';
import { ALLOWED_FONTS } from './planner.js';
import { SAFE_AREAS } from './timeline.js';
import { buildSceneHtml, isLayoutScene } from './visuals/index.js';
import { loadCatalog, itemSource } from './catalog.js';
import { resolveStyle, RENDER_FONTS } from './styles.js';
import { designRulesBlock, designLint } from './designRules.js';

const MAX_FIX_ROUNDS = 2;
const ANTI_SECOND_GUESS = 'Think briefly, write the file once, and output it immediately — do not reconsider, revise, or second-guess it once written.';

const RULES = `You write ONE HyperFrames sub-composition file: a transparent motion-graphics overlay for one scene of a video. Your canvas is CANVAS_W x CANVAS_H pixels (it is placed in a safe region of the 1920x1080 frame for you). Output ONLY the HTML file, no prose, no code fences.

Exact file shape (everything inside <template>):
<!doctype html>
<html><head><meta charset="UTF-8" /></head>
<body><template>
<style>
  #root { position: absolute; inset: 0; }   /* style the root by #root, never by class */
  /* your styles: give elements ids like COMP_ID-title, COMP_ID-b1 and select them by
     those ids (#COMP_ID-title) or by classes. NO element has the id "COMP_ID" itself,
     so never write selectors like "#COMP_ID .x". */
</style>
<div id="root" data-composition-id="COMP_ID" data-width="CANVAS_W" data-height="CANVAS_H">
  <!-- your markup -->
</div>
<script>
  const tl = gsap.timeline({ paused: true });
  // your tweens, positioned with absolute times in seconds (third argument)
  window.__timelines["COMP_ID"] = tl;
</script>
</template></body></html>

Hard rules (violations are rejected):
- gsap is already loaded. Build exactly one paused timeline and register it as shown. No other scripts, no imports.
- Every tween starts within the scene duration; the last tween ends before it.
- Set initial states in the tween (gsap.fromTo / from), never with a CSS transform on the same property.
- Center with flexbox or inset, not translate(-50%,-50%).
- No <img>, <video>, <audio>, <iframe>, <canvas>, no url(), no http links — text, divs, inline SVG and CSS gradients only.
- No Math.random, Date, setTimeout, setInterval, requestAnimationFrame, repeat: -1.
- Core gsap only: NO plugins (no text: tweens, SplitText, TextPlugin, ScrambleText, MotionPath, DrawSVG, registerPlugin). To animate words, wrap each word in its own <span> and tween the spans — keep a real space between the word spans (…</span> <span…) or give them margin-right: 0.25em, otherwise the words render run together. For a counting number, tween a plain object and write Math.round(value) into textContent in onUpdate.
- Text blocks must never overlap each other: give each block its own position (stack them with flexbox column + gap, or distinct top values).
- No <br>. Elements you transform must be block or inline-block.
- No emoji or emoticons anywhere. For icons, draw simple shapes with divs/CSS or inline SVG.
- Every #id you use in CSS or in gsap selectors must exist on an element in your markup.
- font-family must be the given font (plus a generic fallback). No other named fonts.
- Background stays transparent (the video/image underneath must show through).
- Keep everything inside the CANVAS_W x CANVAS_H canvas; text must wrap within it (set max-width), never overflow.
- Text must be large and readable: headlines 64-120px, body 36-52px, in the palette's text colour (accent only for highlighted words) — never white on a light background.
- Motion grammar (HyperFrames): entrances ease out (power2.out / power3.out), exits ease in; stagger sibling entrances 0.08-0.12s apart with 0.4-0.6s durations so they overlap; combine properties only when they tell one story (rise + fade, not rise + rotate + scale + blur); let one key element land with a small overshoot (back.out); after the entrances, nothing fully stops — keep a gentle idle (1-2% scale breathing or a slow drift) running until the scene ends.
${ANTI_SECOND_GUESS}`;

/**
 * The scene's reviewed catalogue effects as prompt text: a description for
 * each, plus the real registry source of non-native items to adapt.
 * @param {{name, description, source?}[]} notes
 */
export function effectsBlock(notes) {
  if (!notes?.length) return '';
  const lines = notes.map(n => `- ${n.name}: ${n.description}`).join('\n');
  const refs = notes.filter(n => n.source).map(n => `--- reference: ${n.name} (HyperFrames catalogue source) ---\n${n.source}`).join('\n\n');
  return `
Effects chosen for this scene from the HyperFrames catalogue — build them into your scene:
${lines}${refs ? `
Below is the real source of the catalogue effect(s). Adapt the motion technique (structure, timing, easing, layering) to THIS scene's content, ids, palette and font. Do not copy its demo text, its colours or fonts, its external scripts/URLs, or any <img>/<canvas>; it is a reference, not a file to paste.
${refs}` : ''}`;
}

/** Look up descriptions (and sources for non-native items) for a scene's effects. */
export async function effectNotes(effects, { catalog, source = itemSource } = {}) {
  const names = (effects?.items ?? []).filter(Boolean);
  if (!names.length) return [];
  const items = catalog ?? await loadCatalog();
  const { NATIVE } = await import('./catalog.js');
  const out = [];
  for (const name of names) {
    const item = items.find(x => x.name === name);
    if (!item) continue;
    const src = NATIVE[name] ? '' : await source(name).catch(() => '');
    out.push({ name, description: String(item.description ?? '').slice(0, 220), ...(src ? { source: src } : {}) });
  }
  return out;
}

export function buildScenePrompt(compId, scene, { palette, font, duration, words, logoFile, effects, canvas, flow }) {
  const area = canvas ?? SAFE_AREAS[scene.type] ?? SAFE_AREAS.narrated;
  const cues = (words ?? []).slice(0, 60).map(w => `${w.start.toFixed(2)}s "${w.text}"`).join(', ');
  const context = {
    title: 'a full-screen title card over the video\'s shared backdrop',
    outro: 'the closing call-to-action card over the video\'s shared backdrop',
    narrated: 'a voiceover scene over the video\'s shared backdrop',
    presenter: area.width > 900 ? 'graphics beside the presenter, who is in a circle to the right of your canvas' : 'a narrow text column beside the presenter, who is on camera to the right — keep it compact and left-aligned',
  }[scene.type];
  const user = `COMP_ID: ${compId}
Scene type: ${scene.type} (${context})
Duration: ${duration.toFixed(2)} seconds
Canvas: ${area.width} x ${area.height}
Font: "${font}"
Palette: text ${palette.text}, accent ${palette.accent}, background ${palette.bg}
Headline: ${scene.headline || '(none)'}
Bullets: ${scene.bullets.length ? scene.bullets.map(b => `"${b}"`).join(', ') : '(none)'}
Motion idea: ${scene.visual_idea || 'clean, confident entrances'}${flow ? `
Flow: ${flow} — the scene should feel like the next shot of one film, not a new slide.` : ''}
${cues ? `Spoken word timings (scene-local) — reveal each bullet near the word it relates to: ${cues}` : ''}${logoFile ? `
Brand logo: include it as <img id="${compId}-logo" src="${logoFile}" alt=""> — the only image allowed. Give it a CSS height of 90-140px with width auto (never stretch it), place it prominently above or beside the headline, and animate it in.` : ''}${effectsBlock(effects)}`;
  const system = `${RULES.replaceAll('COMP_ID', compId).replaceAll('CANVAS_W', String(area.width)).replaceAll('CANVAS_H', String(area.height))}\n\n${designRulesBlock()}`;
  return [{ role: 'system', content: system }, { role: 'user', content: user }];
}

/** Strip fences/prose around the file the model returned. */
export function extractHtml(reply) {
  if (!reply) return '';
  const text = reply.replace(/```(?:html)?/gi, '');
  const start = text.search(/<!doctype html|<html/i);
  const end = text.toLowerCase().lastIndexOf('</html>');
  return start >= 0 && end > start ? text.slice(start, end + 7).trim() : '';
}

/**
 * Cheap pre-check rules that lint/check don't (reliably) enforce.
 * Returns a list of human-readable problems ([] = pass).
 */
/**
 * Every tl.to/from/fromTo needs an absolute start time (its last argument)
 * inside the scene: without one gsap chains tweens back to back — a title
 * scene once played its headline 3 s late, over the next scene.
 * Returns problem strings.
 */
export function timingProblems(js, duration) {
  const out = [];
  const re = /\btl\.(to|from|fromTo)\(/g;
  let m;
  while ((m = re.exec(js))) {
    let depth = 1, i = re.lastIndex, inStr = null;
    for (; i < js.length && depth; i++) {
      const c = js[i];
      if (inStr) { if (c === inStr && js[i - 1] !== '\\') inStr = null; continue; }
      if (c === '"' || c === "'" || c === '`') inStr = c;
      else if (c === '(' || c === '[' || c === '{') depth++;
      else if (c === ')' || c === ']' || c === '}') depth--;
    }
    const call = js.slice(m.index, i);
    const pos = /\}\s*,\s*(-?[\d.]+)\s*\)$/.exec(call);
    const sel = /\(\s*(["'`][^"'`]*["'`])/.exec(call)?.[1] ?? 'a tween';
    if (/\bdelay\s*:/.test(call)) out.push(`${sel}: don't use delay — put the start time (seconds) as the tween's last argument`);
    else if (!pos) out.push(`${sel}: every tween needs its absolute start time in seconds as the last argument, e.g. tl.fromTo(sel, {…}, {…}, 0.4)`);
    else if (duration && Number(pos[1]) >= duration - 0.2) out.push(`${sel}: starts at ${pos[1]}s, but the scene is only ${duration.toFixed(2)}s long`);
    if (out.length >= 4) break;
  }
  return out;
}

/**
 * Lint an LLM-written scene file. `design` (a resolveStyle() result) also runs
 * the design rules (designRules.designLint) — only for freshly written creative
 * scenes, since the layout library deliberately uses some of what they ban.
 */
export function staticCheck(html, compId, font, scene = null, { logoFile, allowImgSrc = [], duration, design } = {}) {
  const problems = [];
  if (!html) return ['no HTML file found in the reply'];
  if (scene) {
    // Every piece of planned on-screen text must actually be in the file.
    // Inline tags (span/strong/em/b/i) add no space: word spans with nothing between them really do
    // render as "Neverworryabout…", so that text must not count as present. Block tags separate words.
    const visible = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<\/?(span|strong|em|b|i|mark)\b[^>]*>/gi, '').replace(/<[^>]+>/g, ' ')
      .replace(/&amp;/g, '&').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ').toLowerCase();
    const missing = [scene.headline?.replace(/\*/g, ''), ...(scene.bullets ?? [])]
      .filter(Boolean).filter(t => !visible.includes(t.toLowerCase().replace(/\s+/g, ' ').trim()));
    if (missing.length) problems.push(`missing on-screen text (must appear verbatim as visible text): ${missing.map(t => `"${t}"`).join(', ')}`);
  }
  if (!/<template>[\s\S]*<\/template>/i.test(html)) problems.push('everything must be inside <template>…</template>');
  if (!html.includes(`data-composition-id="${compId}"`)) problems.push(`root must have data-composition-id="${compId}"`);
  if (!new RegExp(`window\\.__timelines\\[["']${compId}["']\\]\\s*=`).test(html)) problems.push(`register the timeline as window.__timelines["${compId}"] = tl`);
  // The brand logo is the one image allowed (title/outro), and then required.
  const logoTag = logoFile ? new RegExp(`<img\\b[^>]*\\bsrc=["']${logoFile.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["'][^>]*>`, 'gi') : null;
  if (logoTag && !logoTag.test(html)) problems.push(`include the logo exactly as <img id="${compId}-logo" src="${logoFile}" alt=""> (sized with CSS, never stretched)`);
  // allowImgSrc: images the file already had (a direct edit of a screenshot scene keeps its screenshot).
  const allowed = new Set([...allowImgSrc, ...(logoFile ? [logoFile] : [])]);
  const stripped = html.replace(/<img\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi, (tag, src) => (allowed.has(src) ? '' : tag));
  if (/<(img|video|audio|iframe|canvas)\b/i.test(stripped)) problems.push(allowed.size ? `no <img>/<video>/<audio>/<iframe>/<canvas> elements other than ${[...allowed].map(a => `<img src="${a}">`).join(', ')}` : 'no <img>/<video>/<audio>/<iframe>/<canvas> elements');
  // The one allowed url(): a bundled project font (styles.fontFaceCss), as the layout library writes it.
  const noFontFaces = html.replace(/@font-face\s*\{[^}]*url\("assets\/fonts\/[\w.-]+\.woff2"\)[^}]*\}/g, '');
  if (/url\(|https?:\/\//i.test(noFontFaces)) problems.push('no url() or http(s) links');
  if (/Math\.random|Date\.now|new Date|setTimeout|setInterval|requestAnimationFrame|repeat:\s*-1/.test(html)) problems.push('no Math.random/Date/timers/infinite repeats');
  if (/<br\b/i.test(html)) problems.push('no <br>');
  if (opaqueBackdrop(html)) problems.push('the scene background must stay transparent: no background colour/gradient on #root or on a full-size container (the shared backdrop shows through) — give only small cards/panels a background');
  problems.push(...timingProblems((html.match(/<script[\s\S]*?<\/script>/gi) ?? []).join('\n'), duration));
  if (/\p{Extended_Pictographic}/u.test(html)) problems.push('no emoji — draw icons with CSS shapes or inline SVG');
  // Selectors pointing at ids that don't exist silently style/animate nothing
  // (a real scene targeted "#scene-6 .headline" → all text rendered unstyled).
  const markup = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ');
  // (?<![\w-]) so data-composition-id="…" doesn't count as an element id
  const ids = new Set([...markup.matchAll(/(?<![\w-])id=["']([^"']+)["']/g)].map(m => m[1]));
  const css = (html.match(/<style[\s\S]*?<\/style>/gi) ?? []).join(' ').replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/#[0-9a-f]{3,8}\b(?=\s*[;,)}!\s])/gi, ' ');
  const js = (html.match(/<script[\s\S]*?<\/script>/gi) ?? []).join(' ');
  const referenced = new Set([
    ...[...css.matchAll(/#([A-Za-z_][\w-]*)/g)].map(m => m[1]),
    ...[...js.matchAll(/["'`]#([A-Za-z_][\w-]*)/g)].map(m => m[1]),
    ...[...js.matchAll(/getElementById\(\s*["'`]([^"'`]+)["'`]/g)].map(m => m[1]),
  ]);
  const missing = [...referenced].filter(id => !ids.has(id));
  if (missing.length) problems.push(`these ids are used in CSS/JS but no element has them: ${missing.map(m => `#${m}`).join(', ')}${missing.includes(compId) ? ` — nothing has id "${compId}"; style elements by their own ids or classes` : ''}`);
  if (/<script[^>]+src=/i.test(html)) problems.push('no external scripts');
  if (/registerPlugin|SplitText|TextPlugin|ScrambleText|MotionPath|DrawSVG|MorphSVG|\btext\s*:\s*["'`{]/.test(html)) problems.push('no gsap plugins (no text: tweens) — wrap words in spans, or tween a plain object and set textContent in onUpdate');
  for (const m of html.matchAll(/font-family\s*:\s*([^;}"]*(?:"[^"]*"[^;}"]*)*)/gi)) {
    for (const f of m[1].split(',').map(s => s.trim().replace(/^['"]|['"]$/g, ''))) {
      if (f && !/^(sans-serif|serif|monospace|system-ui|inherit)$/i.test(f) && f !== font && !ALLOWED_FONTS.includes(f) && !RENDER_FONTS.includes(f)) {
        problems.push(`font "${f}" is not allowed — use "${font}"`);
      }
    }
  }
  if (design) problems.push(...designLint(html, { style: design }));
  return problems;
}

/** A full-canvas element with a solid/gradient background (an LLM-written CTA once painted an opaque box over the backdrop). */
export function opaqueBackdrop(html) {
  const css = (html.match(/<style[\s\S]*?<\/style>/gi) ?? []).join(' ').replace(/\/\*[\s\S]*?\*\//g, ' ');
  for (const [, sel, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const bg = body.match(/background(?:-color|-image)?\s*:\s*([^;]+)/i)?.[1]?.trim() ?? '';
    if (!bg || /^(transparent|none|inherit|initial)$/i.test(bg) || /rgba\([^)]*,\s*0(\.0+)?\s*\)|#[0-9a-f]{6}00\b/i.test(bg) && !/gradient/i.test(bg)) continue;
    const full = /#root\b/.test(sel) || /(^|;)\s*inset\s*:\s*0(px)?\s*(;|$)/i.test(body) || (/width\s*:\s*100%/i.test(body) && /height\s*:\s*100%/i.test(body));
    if (full) return true;
  }
  return false;
}

/**
 * Does a check finding belong to scene i? By source file when it names a
 * scene file; otherwise (runtime console messages report the root file) by
 * the sample time falling inside the scene's slot.
 */
export function belongsTo(f, i, slots) {
  const m = /scene-(\d+)\.html$/.exec(f.sourceFile ?? '');
  // Contrast is only a defect mid-scene: text fading in/out during a transition always samples low.
  if (m && f.code === 'contrast_aa_failure' && Number.isFinite(f.time) && slots?.[i]) {
    return Number(m[1]) === i && f.time >= slots[i].start + 1.2 && f.time <= slots[i].start + slots[i].duration - 0.3;
  }
  if (m) return Number(m[1]) === i;
  if (f.stage !== 'runtime' || !Number.isFinite(f.time) || !slots?.[i]) return false;
  return f.time >= slots[i].start && f.time < slots[i].start + slots[i].duration;
}

function fixMessage(problems) {
  return `That file was rejected:\n${problems.map(p => `- ${p}`).join('\n')}\nReturn the complete corrected file only.`;
}

/**
 * Write compositions/scene-N.html for every scene.
 * @param {string} projectDir
 * @param {object} plan
 * @param {{duration:number, words?:object[], mediaFile?:string, logoFile?:string}[]} sceneInfo per scene
 * @param {{llm:{endpoint,model}, check:(dir)=>Promise<{findings}>, slots:{start,duration}[], onProgress?:fn, completeFn?:fn}} deps
 * @returns {Promise<{index:number, source:'llm'|'fallback', rounds:number}[]>}
 */
/** One line of context for scene i: the motif and what comes before/after it. */
export function flowLine(plan, i) {
  const h = (k) => plan.scenes[k]?.headline?.replace(/\*/g, '');
  return [plan.direction?.motif && `the video's recurring motif is "${plan.direction.motif}"`,
    i > 0 && h(i - 1) && `it follows "${h(i - 1)}"`, h(i + 1) && `and leads into "${h(i + 1)}"`].filter(Boolean).join('; ');
}

export async function writeScenes(projectDir, plan, sceneInfo, { llm, check, slots, onProgress = () => {}, completeFn = complete, only = null }) {
  const { palette, font } = plan;
  const style = resolveStyle(plan);
  // Reviewed catalogue effects for the scenes Qwen writes (descriptions + real sources).
  const notes = await Promise.all(plan.scenes.map((scene, i) => (sceneInfo[i].mediaFile ? [] : effectNotes(scene.effects).catch(() => []))));
  const states = plan.scenes.map((scene, i) => ({
    index: i, compId: `scene-${i}`, scene, rounds: 0, done: false, source: 'fallback',
    messages: buildScenePrompt(`scene-${i}`, scene, { palette, font, duration: sceneInfo[i].duration, words: sceneInfo[i].words, logoFile: sceneInfo[i].logoFile, effects: notes[i], canvas: sceneInfo[i].canvas, flow: flowLine(plan, i) }),
    html: '',
  }));
  const file = (s) => join(projectDir, 'compositions', `${s.compId}.html`);
  const fallback = (s) => {
    const { duration, words, mediaFile, mediaSize, mediaFocus, mediaVideo, logoFile, visualAsset, canvas = SAFE_AREAS[s.scene.type] ?? SAFE_AREAS.narrated } = sceneInfo[s.index];
    return buildSceneHtml(s.compId, s.scene, { style, palette, font, duration, words, mediaFile, mediaSize, mediaFocus, mediaVideo, logoFile, canvas, visualAsset });
  };
  const ask = async (s) => {
    try {
      const reply = await completeFn(llm.endpoint, llm.model, s.messages, { numPredict: 12_000, temperature: 0.5, signal: AbortSignal.timeout(420_000) });
      s.messages.push({ role: 'assistant', content: reply || '(empty)' });
      s.html = extractHtml(reply);
    } catch (err) {
      s.html = '';
      s.llmError = err.message;
    }
  };

  // Every scene starts as the template, so the project always checks/renders.
  for (const s of states) writeFileSync(file(s), fallback(s));

  // Scenes showing an attached screenshot keep the showcase template: the
  // LLM never sees the image, so its version would drop the screenshot.
  // Scenes with their own visual kind (diagram, 3D, …) are never rewritten.
  let pending = states.filter(s => !sceneInfo[s.index].mediaFile && isLayoutScene(s.scene) && (!only || only.includes(s.index)));
  for (let round = 0; round <= MAX_FIX_ROUNDS && pending.length; round++) {
    onProgress(round === 0 ? `Writing graphics for ${pending.length} scene(s)…` : `Fixing ${pending.length} scene(s) (round ${round})…`);
    await Promise.all(pending.map(ask));

    const next = [];
    const candidates = [];
    for (const s of pending) {
      s.rounds = round + 1;
      s.problems = staticCheck(s.html, s.compId, font, s.scene, { logoFile: sceneInfo[s.index].logoFile, duration: sceneInfo[s.index].duration, design: style });
      if (s.problems.length) writeFileSync(file(s), fallback(s));
      else { writeFileSync(file(s), s.html); candidates.push(s); }
    }
    // One browser check per round covers every candidate scene at once.
    if (candidates.length) {
      const { findings } = await check(projectDir);
      for (const s of candidates) {
        s.problems = findings.filter(f => belongsTo(f, s.index, slots)).map(f => `${f.code}: ${f.message}${f.text ? ` [text: "${f.text}"]` : ''}${f.fixHint ? ` (fix: ${f.fixHint})` : ''}`);
      }
    }
    for (const s of pending) {
      if (s.problems.length) {
        writeFileSync(file(s), fallback(s));
        if (s.llmError) {
          // Transient LLM failure (e.g. still restarting after ComfyUI) —
          // ask again next round with the same messages, not a fix request.
          delete s.llmError;
          next.push(s);
        } else {
          s.messages.push({ role: 'user', content: fixMessage(s.problems) });
          next.push(s);
        }
      } else {
        s.done = true;
        s.source = 'llm';
      }
    }
    pending = next;
  }
  // Last problems kept for report.json, so a scene that fell back explains why.
  return states.map(s => ({ index: s.index, source: s.source, rounds: s.rounds, ...(s.source !== 'llm' && s.problems?.length ? { problems: s.problems.slice(0, 5).map(p => String(p).slice(0, 200)) } : {}) }));
}
