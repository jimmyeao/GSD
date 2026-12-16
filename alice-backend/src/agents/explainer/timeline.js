/**
 * Deterministic HyperFrames composition builder for the explainer pipeline.
 *
 * Owns everything a local LLM tends to get wrong: absolute timing, media
 * placement, audio mixing, captions, and the root timeline. The LLM only
 * contributes per-scene *graphics* sub-compositions (compositions/scene-N.html,
 * transparent overlays) — and fallbackSceneHtml() below stands in for any
 * scene whose LLM version fails lint.
 *
 * Layout (1920x1080):
 *   track 0  per-scene background (image w/ Ken Burns, or palette gradient)
 *   track 1  presenter video panel (presenter scenes)
 *   track 2  scene graphics sub-composition (LLM or fallback)
 *   track 3  captions
 *   track 5+ audio: voiceover, sfx, music
 */

import { buildLayoutHtml } from './layouts.js';
import { resolveStyle, fontFaceCss } from './styles.js';
import { resolveFx, transitionTweens as fxTransition, transitionLayer, TRANSITION_CSS, overlayLayer } from './effects.js';
import { NATIVE } from './catalog.js';
import { worldOf, worldLayer, hostRings, logoBug, HOST_AREA, HOST_CIRCLE } from './continuity.js';
import { visualKind, visualOf, isFullBleed } from './visuals/registry.js';

export const W = 1920;
export const H = 1080;
const VOICE_LEAD = 0.3;     // voiceover starts this far into its scene
const TAIL = 0.6;           // breathing room after the last word
const CAPTION_MAX_WORDS = 5;
const CAPTION_GAP = 0.35;

// Presenter panel: the ID-LoRA clip (1280x704) scaled into the right side,
// leaving the left ~45% for headline/bullets.
export const PRESENTER_BOX = { right: 80, top: 230, width: 1040, height: 572 };
// presenter.frame 'circle': the host circle (continuity.js), beside a wider graphics area.
export const PRESENTER_CIRCLE = HOST_CIRCLE;
// Safe text regions handed to the scene writer, by scene type.
// Each scene's graphics sub-composition is MOUNTED at exactly this box (its
// canvas is the safe area), so LLM output physically can't cover the
// presenter panel or the caption band — no instruction-following needed.
export const SAFE_AREAS = {
  presenter: { x: 100, y: 180, width: 660, height: 640 }, // ends 40px before PRESENTER_BOX (x 800)
  narrated: { x: 120, y: 120, width: 1680, height: 760 },
  title: { x: 160, y: 160, width: 1600, height: 720 },
  outro: { x: 160, y: 160, width: 1600, height: 720 },
};
/** The graphics area a scene is mounted at (the circle host leaves more room than the panel). */
export function safeArea(scene, plan) {
  if (isFullBleed(scene)) return { x: 0, y: 0, width: W, height: H }; // generated footage: overlay over the whole frame
  if (scene.type === 'presenter' && plan?.presenter?.frame === 'circle') return HOST_AREA;
  return SAFE_AREAS[scene.type] ?? SAFE_AREAS.narrated;
}

// Bottom band reserved for captions — scene graphics must stay above it.
export const CAPTION_BAND = { bottom: 60, height: 120 };

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const r2 = (n) => Math.round(n * 100) / 100;

/**
 * Scene length from its real assets.
 * @param {object} scene  plan scene
 * @param {{voiceDur?: number, clipDur?: number}} a
 */
export function sceneDuration(scene, a = {}) {
  if (scene.type === 'presenter' && a.clipDur) return r2(a.clipDur);
  if (a.voiceDur) return r2(VOICE_LEAD + a.voiceDur + TAIL);
  return scene.type === 'outro' ? 4 : 3.5;
}

/** Assign absolute start/duration to each scene. */
export function layoutTimeline(scenes, assets) {
  let t = 0;
  return scenes.map((scene, i) => {
    const duration = sceneDuration(scene, assets[i]);
    const slot = { index: i, start: r2(t), duration };
    t += duration;
    return slot;
  });
}

/**
 * Caption words = the SCRIPT's words (exact spelling of names), timed by
 * whisper. ASR misspells brand names ("TheiaCast" → "TheaCast",
 * "ThayerCast"), so its text is only used to align: LCS over normalized
 * tokens maps script words to recognised words; unmatched script words are
 * interpolated between matched neighbours. With no transcript, words are
 * spread evenly over `duration` (used by the draft animatic).
 */
export function alignScriptWords(script, asrWords = [], duration = 0) {
  const tokens = String(script ?? '').split(/\s+/).filter(Boolean);
  if (!tokens.length) return [];
  const norm = (w) => w.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!asrWords.length) {
    const step = (duration || tokens.length * 0.4) / tokens.length;
    return tokens.map((text, i) => ({ text, start: r2(i * step), end: r2((i + 1) * step - 0.02) }));
  }
  const a = tokens.map(norm), b = asrWords.map(w => norm(w.text));
  const n = a.length, m = b.length;
  const dp = Array.from({ length: n + 1 }, () => new Int16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
    dp[i][j] = a[i] && a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  }
  const match = new Array(n).fill(-1);
  for (let i = 0, j = 0; i < n && j < m;) {
    if (a[i] && a[i] === b[j]) { match[i++] = j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) i++;
    else j++;
  }
  const first = asrWords[0].start, last = asrWords.at(-1).end;
  const out = tokens.map((text, i) => (match[i] >= 0 ? { text, start: asrWords[match[i]].start, end: asrWords[match[i]].end } : { text, start: null, end: null }));
  for (let i = 0; i < n; i++) {
    if (out[i].start !== null) continue;
    let k = i; while (k < n && out[k].start === null) k++;
    const from = i > 0 ? out[i - 1].end : first;
    const to = k < n ? out[k].start : last;
    const step = Math.max(0.05, (to - from) / (k - i));
    for (let q = i; q < k; q++) { out[q].start = r2(from + (q - i) * step); out[q].end = r2(from + (q - i + 1) * step - 0.02); }
    i = k - 1;
  }
  return out;
}

/**
 * Group word timings into caption chunks (scene-local seconds in, absolute out).
 * Breaks on CAPTION_MAX_WORDS, a pause > CAPTION_GAP, or sentence end.
 */
export function captionChunks(words, offset, sceneEnd) {
  const chunks = [];
  let cur = [];
  const flush = () => { if (cur.length) chunks.push(cur); cur = []; };
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (cur.length && (cur.length >= CAPTION_MAX_WORDS || w.start - cur.at(-1).end > CAPTION_GAP)) flush();
    cur.push(w);
    if (/[.!?]$/.test(w.text)) flush();
  }
  flush();
  return chunks.map((c, i) => {
    const start = r2(offset + c[0].start);
    const next = chunks[i + 1] ? offset + chunks[i + 1][0].start : Math.min(offset + c.at(-1).end + 0.4, sceneEnd);
    return { text: c.map(w => w.text).join(' '), start, duration: r2(Math.max(0.3, next - start)) };
  });
}

/**
 * Graphics layer for a scene from the layout library (layouts.js) — the
 * default renderer, and the fallback for any LLM-written scene that fails
 * checks. Same file contract as LLM output: <template>, root id = compId,
 * one paused timeline at window.__timelines[compId].
 */
export function fallbackSceneHtml(compId, scene, { style, palette, font, duration, words, mediaFile, mediaSize, mediaFocus, mediaVideo, logoFile, canvas = SAFE_AREAS[scene.type] ?? SAFE_AREAS.narrated }) {
  return buildLayoutHtml(compId, scene, { style, palette, font, duration, words, canvas, mediaFile, mediaSize, mediaFocus, mediaVideo, logoFile });
}

// ── Per-scene background ─────────────────────────────────────────────
// The world (continuity.js) is the backdrop for the whole video; a scene only
// has its own image when one was picked/uploaded for it in the Studio. The
// per-scene layer (#bgw-<i>, untimed, inside the timed .bg clip) still carries
// the transitions for such images.

function backgroundHtml(i, scene, slot, a, clipDuration) {
  const base = `id="bg-${i}" class="clip bg" data-start="${slot.start}" data-duration="${clipDuration}" data-track-index="0"`;
  const inner = a.imageFile
    ? `<div id="kb-${i}" class="kb"><img id="img-${i}" src="${esc(a.imageFile)}" alt="" /></div><div class="shade"></div>`
    : '';
  return `<div ${base}><div id="bgw-${i}" class="bgw">${inner}</div></div>`;
}

// Graphics entrance matched to the transition (the world camera makes the same move).
function graphicsEntrance(type, i, t, D) {
  switch (type) {
    case 'whip': return `tl.fromTo("#g-${i}", { opacity: 0, x: 260, filter: "blur(16px)" }, { opacity: 1, x: 0, filter: "blur(0px)", duration: ${r2(D * 0.8)}, ease: "power3.out" }, ${r2(t + D * 0.2)});`;
    case 'push': case 'wipe': return `tl.fromTo("#g-${i}", { opacity: 0, x: 140 }, { opacity: 1, x: 0, duration: ${D}, ease: "power3.out" }, ${t});`;
    case 'slideup': return `tl.fromTo("#g-${i}", { opacity: 0, y: 90 }, { opacity: 1, y: 0, duration: ${D}, ease: "power3.out" }, ${t});`;
    case 'zoom': return `tl.fromTo("#g-${i}", { opacity: 0, filter: "blur(10px)" }, { opacity: 1, filter: "blur(0px)", duration: ${D}, ease: "expo.out" }, ${t});`;
    default: return `tl.fromTo("#g-${i}", { opacity: 0, y: 24 }, { opacity: 1, y: 0, duration: ${D}, ease: "power2.out" }, ${t});`;
  }
}

/**
 * Scene-to-scene transition tweens (entering scene i at slot.start).
 * The previous scene's background/graphics stay on screen for `dur` (their
 * clips are extended), so the new scene can be revealed over them.
 */
function sceneTransition(i, slot, st, scene, prevScene) {
  if (i === 0) return [];
  const t = r2(slot.start), D = r2(st.transition.dur), prev = i - 1;
  const type = resolveFx(scene.effects).transition ?? st.transition.type;
  const out = [`tl.to("#g-${prev}", { opacity: 0, duration: ${r2(D * 0.6)}, ease: "power1.in" }, ${t});`];
  out.push(...fxTransition(type, { i, prev, t, D, W, H }));
  out.push(graphicsEntrance(type, i, t, D));
  // Presenter to presenter: a straight cut inside the same frame (one continuous host).
  if (scene.type === 'presenter' && prevScene?.type !== 'presenter') out.push(`tl.fromTo("#presenter-${i}", { opacity: 0 }, { opacity: 1, duration: ${D}, ease: "power1.out" }, ${t});`);
  return out;
}

function panelBorder(st) {
  switch (st.panel.border) {
    case 'accent': return `3px solid ${st.palette.accent}55`;
    case 'hairline': return '1px solid rgba(0,0,0,0.2)';
    case 'thick': return '6px solid #000000';
    case 'glow': return `2px solid ${st.palette.accent}`;
    default: return 'none';
  }
}

/**
 * Build the root index.html.
 * @param {object} plan     normalized plan (plan.style picks the preset)
 * @param {object[]} assets per scene: { voiceFile, voiceDur, clipFile, clipDur, imageFile, sfxFile, words }
 * @param {{musicFile?: string, portraitFile?: string}} global
 *   portraitFile is only used by the draft animatic's presenter placeholder.
 */
export function buildIndexHtml(plan, assets, { musicFile, portraitFile, worldFile = null, logoFile = null, scripts = [] } = {}) {
  const st = resolveStyle(plan);
  const slots = layoutTimeline(plan.scenes, assets);
  const total = r2(slots.at(-1).start + slots.at(-1).duration);
  const T = st.transition.dur;
  const parts = [];
  const tweens = [];
  const captions = [];
  const round = plan.presenter?.frame === 'circle' ? ' circle' : '';
  const transitions = plan.scenes.map((s, i) => (i ? resolveFx(s.effects).transition ?? st.transition.type : null));
  const world = worldLayer(worldOf(plan, st), worldFile ? esc(worldFile) : null, slots, transitions, st);
  parts.push(world.html);
  tweens.push(...world.tweens);
  const rings = round ? hostRings(plan.scenes, slots, st) : { parts: [], tweens: [], css: '' };
  const bug = logoBug(logoFile ? esc(logoFile) : null, plan.scenes, slots);

  plan.scenes.forEach((scene, i) => {
    const slot = slots[i];
    const a = assets[i] ?? {};
    // Stay on screen through the next scene's entrance transition.
    const held = i < plan.scenes.length - 1 ? r2(slot.duration + T) : slot.duration;
    parts.push(backgroundHtml(i, scene, slot, a, held));
    if (a.imageFile) tweens.push(`tl.fromTo("#kb-${i}", { scale: 1.0 }, { scale: 1.08, duration: ${held}, ease: "none" }, ${slot.start});`);
    // Root-timeline media of the scene's visual kind (generated footage + its ambience).
    const kind = visualKind(visualOf(scene).kind);
    if (kind?.rootLayer) {
      // Fades out over a non-footage next scene; under the next shot's fade-in it just holds.
      const fadeOut = i < plan.scenes.length - 1 && !isFullBleed(plan.scenes[i + 1]) ? T : 0;
      const layer = kind.rootLayer(i, visualOf(scene).spec, a.visual, slot, held, i ? T : 0.4, fadeOut);
      if (layer.html) { parts.push(layer.html); tweens.push(...layer.tweens); }
    }
    if (i > 0) {
      const layer = transitionLayer(resolveFx(scene.effects).transition ?? st.transition.type, i, slot.start, T);
      if (layer) parts.push(layer);
    }
    if (scene.type === 'presenter' && a.clipFile) {
      parts.push(`<video id="presenter-${i}" class="clip presenter${round}" src="${esc(a.clipFile)}" playsinline data-has-audio="true" data-volume="1" data-start="${slot.start}" data-duration="${slot.duration}" data-track-index="1"></video>`);
    } else if (scene.type === 'presenter') {
      // Draft animatic: presenter clip not generated yet.
      const inner = portraitFile
        ? `<img id="pph-img-${i}" src="${esc(portraitFile)}" alt="" />`
        : `<div class="pph-card"><div class="pph-head"></div><div class="pph-body"></div><div class="pph-label"><div class="pph-tag">PRESENTER</div><div>${esc(plan.presenter?.description ?? '').slice(0, 140)}</div></div></div>`;
      parts.push(`<div id="presenter-${i}" class="clip presenter pph${round}" data-start="${slot.start}" data-duration="${slot.duration}" data-track-index="1">${inner}</div>`);
    }
    const area = safeArea(scene, plan);
    parts.push(`<div id="g-${i}" class="gfx" style="left: ${area.x}px; top: ${area.y}px; width: ${area.width}px; height: ${area.height}px;" data-composition-id="scene-${i}" data-composition-src="compositions/scene-${i}.html" data-start="${slot.start}" data-duration="${held}" data-track-index="2" data-width="${area.width}" data-height="${area.height}"></div>`);
    tweens.push(...sceneTransition(i, slot, st, scene, plan.scenes[i - 1]));
    // HyperFrames motion grammar: "the camera is an actor" / "nothing ever fully
    // stops" — a slow continuous push on every scene's graphics (and presenter),
    // so a scene never freezes once its entrances finish.
    tweens.push(`tl.fromTo("#g-${i}", { scale: 1 }, { scale: 1.03, duration: ${held}, ease: "none" }, ${slot.start});`);
    // (Not the host circle: its clips cut into each other, so a push would jump at every cut.)
    if (scene.type === 'presenter' && !round) tweens.push(`tl.fromTo("#presenter-${i}", { scale: 1 }, { scale: 1.025, duration: ${slot.duration}, ease: "none" }, ${slot.start});`);

    const speechOffset = scene.type === 'presenter' ? slot.start : slot.start + VOICE_LEAD;
    if (a.voiceFile) {
      parts.push(`<audio id="vo-${i}" src="${esc(a.voiceFile)}" data-start="${r2(speechOffset)}" data-duration="${r2(a.voiceDur)}" data-volume="1" data-track-index="5"></audio>`);
    }
    if (a.sfxFile) {
      parts.push(`<audio id="sfx-${i}" src="${esc(a.sfxFile)}" data-start="${slot.start}" data-duration="${r2(Math.min(2, slot.duration))}" data-volume="0.5" data-track-index="6"></audio>`);
    }
    if (a.words?.length) captions.push(...captionChunks(a.words, speechOffset, slot.start + slot.duration));
  });

  captions.forEach((c, k) => {
    parts.push(`<div id="cap-${k}" class="clip caption" data-start="${c.start}" data-duration="${c.duration}" data-track-index="3"><span>${esc(c.text)}</span></div>`);
  });
  parts.push(...rings.parts);
  tweens.push(...rings.tweens);
  if (bug.html) { parts.push(bug.html); tweens.push(...bug.tweens); }
  // Whole-video overlay chosen by the effects review (vignette / grain).
  const overlay = overlayLayer(NATIVE[plan.effects?.overlay]?.id, total);
  if (overlay.html) { parts.push(overlay.html); tweens.push(...overlay.tweens); }
  if (musicFile) {
    parts.push(`<audio id="music" src="${esc(musicFile)}" data-start="0" data-duration="${total}" data-volume="0.16" data-track-index="7"></audio>`);
  }

  const pal = st.palette, cap = st.caption;
  const shade = st.imageShade === 'light'
    ? `linear-gradient(90deg, ${pal.bg}f0 0%, ${pal.bg}b3 55%, ${pal.bg}cc 100%)`
    : 'linear-gradient(90deg, rgba(0,0,0,0.78) 0%, rgba(0,0,0,0.5) 60%, rgba(0,0,0,0.62) 100%)';
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=${W}, height=${H}" />
<title>${esc(plan.title)}</title>
<script src="assets/gsap.min.js"></script>
${scripts.filter(src => /^assets\/[\w.-]+\.js$/.test(src)).map(src => `<script src="${src}"></script>\n`).join('')}<style>
${fontFaceCss(st)}
  body { margin: 0; background: ${pal.bg}; }
  #root { position: relative; width: 100%; height: 100%; overflow: hidden; background: ${pal.bg}; font-family: "${st.font.body}", sans-serif; }
  .bg { position: absolute; inset: 0; overflow: hidden; }
  .bgw { position: absolute; inset: 0; overflow: hidden; }
  .fill { position: absolute; inset: 0; }
  .rule { position: absolute; top: 0; bottom: 0; width: 2px; opacity: 0.55; }
  .block { position: absolute; width: 820px; height: 820px; transform: rotate(-12deg); }
  .block2 { position: absolute; width: 520px; height: 520px; transform: rotate(14deg); }
  .gridlines { position: absolute; inset: -120px 0 0 0; background-size: 60px 60px; }
  .blob { position: absolute; width: 900px; height: 900px; border-radius: 50%; filter: blur(120px); }
  .spot { position: absolute; width: 1400px; height: 1400px; border-radius: 50%; }
  .dots { position: absolute; inset: -40px; background-size: 38px 38px; }
${TRANSITION_CSS}
${overlay.css}
  .kb { position: absolute; inset: 0; }
  .kb img { width: 100%; height: 100%; object-fit: cover; display: block; filter: blur(6px) saturate(0.85); transform: scale(1.04); }
  .shade { position: absolute; inset: 0; background: ${shade}; }
  .gen { position: absolute; inset: 0; overflow: hidden; background: #000; }
  .gen img, video.gen { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
  .gen.gen-l { left: 0; right: auto; width: 50%; } .gen.gen-r { left: 50%; right: auto; width: 50%; }
  .presenter { position: absolute; right: ${PRESENTER_BOX.right}px; top: ${PRESENTER_BOX.top}px; width: ${PRESENTER_BOX.width}px; height: ${PRESENTER_BOX.height}px;
    object-fit: cover; border-radius: ${st.panel.radius}px; box-shadow: ${st.panel.shadow}; border: ${panelBorder(st)}; }
${rings.css}
${world.css}
${bug.css}
  .gfx { position: absolute; overflow: hidden; }
  .pph { overflow: hidden; background: #20242e; }
  .pph img { width: 100%; height: 100%; object-fit: cover; display: block; }
  .pph-card { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; color: #9aa3b5; }
  .pph-head { width: 150px; height: 150px; border-radius: 50%; background: #3a4150; }
  .pph-body { width: 300px; height: 130px; border-radius: 150px 150px 0 0; background: #3a4150; margin-top: 14px; }
  .pph-tag { font-weight: 800; letter-spacing: 0.2em; margin-bottom: 8px; color: #c9d1e3; }
  .pph-label { margin-top: 22px; font-size: 24px; text-align: center; max-width: 820px; line-height: 1.35; letter-spacing: 0.02em; }
  .caption { position: absolute; left: 0; right: 0; bottom: ${CAPTION_BAND.bottom}px; display: flex; justify-content: center; }
  .caption span { background: ${cap.bg}; color: ${cap.color}; font-size: ${cap.size ?? 44}px;${cap.shadow ? ` text-shadow: ${cap.shadow};` : ''} font-weight: ${cap.weight}; padding: 12px 28px; border-radius: ${cap.radius}px; text-transform: ${cap.transform}; border: ${cap.border}; }
</style>
</head>
<body>
<div id="root" data-composition-id="main" data-start="0" data-width="${W}" data-height="${H}" data-duration="${total}">
${parts.join('\n')}
</div>
<script>
  const tl = gsap.timeline({ paused: true });
  ${tweens.join('\n  ')}
  window.__timelines["main"] = tl;
</script>
</body>
</html>
`;
}
