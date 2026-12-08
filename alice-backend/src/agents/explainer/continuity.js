/**
 * What carries across scenes, so a video reads as one piece rather than a
 * run of separate slides (the conv-223 lesson: every scene had its own
 * unrelated AI background and the presenter popped in and out).
 *
 *   world     ONE backdrop for the whole video on a persistent root track —
 *             a single Krea image (plan.world.prompt) or the style's
 *             ambient decoration — with a camera that travels through it:
 *             each scene entrance is a camera move matched to the transition.
 *   host      presenter.frame 'circle': a fixed host circle beside the
 *             graphics; consecutive presenter clips cut inside it, so the
 *             presenter reads as one continuous host.
 *   logo bug  the brand logo in a corner from the end of the title card to
 *             the outro.
 */

const r2 = (n) => Math.round(n * 100) / 100;
export const W = 1920;
export const H = 1080;

// Host circle (presenter.frame 'circle'): right of the graphics, centred on them.
export const HOST_CIRCLE = { right: 110, top: 300, size: 440 };
export const HOST_AREA = { x: 120, y: 120, width: W - HOST_CIRCLE.right - HOST_CIRCLE.size - 70 - 120, height: 760 };

export const AMBIENTS = ['gradient', 'aurora', 'grid', 'grain'];

/** The plan's world, with defaults (no prompt = the style's own decoration). */
export function worldOf(plan, st) {
  const w = plan.world ?? {};
  return {
    prompt: typeof w.prompt === 'string' ? w.prompt.slice(0, 400) : '',
    ambient: AMBIENTS.includes(w.ambient) ? w.ambient : null,
    decor: st.background,
  };
}

// ── Style decoration (also the world's look when there is no image) ─────

export function decorHtml(i, scene, st, kind = st.background) {
  const a = st.palette.accent, bg = st.palette.bg, bg2 = st.palette.bg2;
  const side = typeof i === 'number' && i % 2 === 1 ? 'left' : 'right';
  // Presenter scenes keep the big block behind the panel (right), off the text column.
  const blockSide = scene.type === 'presenter' ? 'right' : side;
  const n = typeof i === 'number' ? i : 0;
  switch (kind) {
    case 'paper':
      return `<div class="fill" style="background: radial-gradient(ellipse at ${side === 'right' ? '85% 10%' : '15% 10%'}, #ffffff99 0%, transparent 55%), linear-gradient(180deg, ${bg} 0%, ${bg2} 100%);"></div>
<div id="bgx-${i}-0" class="rule" style="${side}: 90px; background: ${a};"></div>`;
    case 'blocks':
      return `<div class="fill" style="background: ${bg};"></div>
<div id="bgx-${i}-0" class="block" style="${blockSide}: -520px; top: ${n % 3 === 0 ? -480 : 560}px; background: ${a};"></div>
<div id="bgx-${i}-1" class="block2" style="${blockSide === 'right' ? 'left' : 'right'}: -330px; bottom: -360px; background: ${bg2}; border: 6px solid ${a}55;"></div>`;
    case 'grid':
      return `<div class="fill" style="background: radial-gradient(circle at 70% 30%, ${a}22 0%, transparent 50%), ${bg};"></div>
<div id="bgx-${i}-0" class="gridlines" style="background-image: linear-gradient(${a}1f 1px, transparent 1px), linear-gradient(90deg, ${a}1f 1px, transparent 1px);"></div>`;
    case 'aurora':
      return `<div class="fill" style="background: ${bg};"></div>
<div id="bgx-${i}-0" class="blob" style="${side}: -120px; top: -160px; background: ${a}55;"></div>
<div id="bgx-${i}-1" class="blob" style="${side === 'right' ? 'left' : 'right'}: -200px; bottom: -260px; background: ${bg2};"></div>`;
    case 'dotpaper':
      return `<div class="fill" style="background: radial-gradient(ellipse at ${side === 'right' ? '80% 15%' : '20% 15%'}, #ffffffcc 0%, transparent 60%), ${bg};"></div>
<div id="bgx-${i}-0" class="dots" style="background-image: radial-gradient(${st.palette.text}24 1.7px, transparent 2.2px);"></div>`;
    case 'spotlight':
      return `<div class="fill" style="background: linear-gradient(160deg, ${bg2} 0%, ${bg} 70%);"></div>
<div id="bgx-${i}-0" class="spot" style="background: radial-gradient(circle, ${a}55 0%, transparent 60%);"></div>`;
    case 'grain':
      return `<div class="fill" style="background: radial-gradient(ellipse at 60% 35%, ${a}26 0%, transparent 60%), linear-gradient(160deg, ${bg2} 0%, ${bg} 75%);"></div>`;
    default: // gradient — one fixed angle (it used to turn 47° per scene)
      return `<div class="fill" style="background: radial-gradient(circle at ${scene.type === 'presenter' ? '75% 50%' : '50% 40%'}, ${a}33 0%, transparent 55%), linear-gradient(135deg, ${bg} 0%, ${bg2} 100%);"></div>`;
  }
}

/** Ambient motion for decoration (global time). */
export function decorTweens(i, slot, st, kind = st.background) {
  const t = slot.start, d = slot.duration;
  const odd = typeof i === 'number' && i % 2 === 1;
  switch (kind) {
    case 'paper': return [`tl.fromTo("#bgx-${i}-0", { scaleY: 0, transformOrigin: "top center" }, { scaleY: 1, duration: 1.2, ease: "power2.inOut" }, ${r2(t + 0.1)});`];
    case 'blocks': return [
      `tl.fromTo("#bgx-${i}-0", { rotation: -18, xPercent: ${odd ? -40 : 40} }, { rotation: -12, xPercent: 0, duration: 0.6, ease: "back.out(1.4)" }, ${r2(t)});`,
      `tl.fromTo("#bgx-${i}-1", { rotation: 20, scale: 0.6 }, { rotation: 14, scale: 1, duration: 0.7, ease: "back.out(1.6)" }, ${r2(t + 0.1)});`];
    case 'grid': return [`tl.fromTo("#bgx-${i}-0", { backgroundPosition: "0px 0px" }, { backgroundPosition: "0px ${Math.round(Math.min(d, 60) * 24)}px", duration: ${d}, ease: "none" }, ${t});`];
    case 'aurora': return [
      `tl.fromTo("#bgx-${i}-0", { x: 0, y: 0 }, { x: ${odd ? 80 : -80}, y: 60, duration: ${d}, ease: "sine.inOut" }, ${t});`,
      `tl.fromTo("#bgx-${i}-1", { x: 0, y: 0 }, { x: ${odd ? -60 : 60}, y: -40, duration: ${d}, ease: "sine.inOut" }, ${t});`];
    case 'dotpaper': return [`tl.fromTo("#bgx-${i}-0", { x: 0, y: 0 }, { x: ${odd ? 18 : -18}, y: -12, duration: ${d}, ease: "sine.inOut" }, ${t});`];
    case 'spotlight': return [`tl.fromTo("#bgx-${i}-0", { x: ${odd ? 900 : -300}, y: -100 }, { x: ${odd ? -300 : 900}, y: 200, duration: ${d}, ease: "sine.inOut" }, ${t});`];
    default: return [];
  }
}

// ── World backdrop ─────────────────────────────────────────────────────

// Camera poses the world travels between, one per scene (looping).
const POSES = [
  { scale: 1.06, x: 0, y: 0 }, { scale: 1.12, x: -60, y: -20 }, { scale: 1.09, x: 50, y: 18 },
  { scale: 1.15, x: -30, y: 30 }, { scale: 1.1, x: 70, y: -24 }, { scale: 1.13, x: -70, y: 10 },
];
const MOVE = { whip: { dur: 0.55, ease: 'power3.inOut', blur: 18, dx: 220 }, zoom: { dur: 0.7, ease: 'expo.inOut', blur: 6, dScale: 0.12 }, push: { dur: 0.7, ease: 'power3.inOut', dx: 160 }, wipe: { dur: 0.8, ease: 'power2.inOut', dx: 110 }, slideup: { dur: 0.8, ease: 'power2.inOut', dy: 90 } };

/**
 * The persistent world layer.
 * @param {{prompt, ambient, decor}} world  worldOf()
 * @param {string|null} imageFile  the world image (null: ambient decoration)
 * @param {{start, duration}[]} slots
 * @param {string[]} transitions  native transition id per scene (null for the first)
 */
export function worldLayer(world, imageFile, slots, transitions, st) {
  const total = r2(slots.at(-1).start + slots.at(-1).duration);
  const kind = world.ambient ?? world.decor;
  const inner = imageFile
    ? `<img src="${imageFile.replace(/"/g, '')}" alt="" />`
    : decorHtml('w', { type: 'narrated' }, st, kind);
  const html = `<div id="world" class="clip world" data-start="0" data-duration="${total}" data-track-index="8"><div id="world-cam" class="world-cam">${inner}</div>${imageFile ? '<div class="world-shade"></div>' : ''}</div>`;
  const tweens = imageFile ? [] : decorTweens('w', { start: 0, duration: total }, st, kind);
  // The camera: settle on each scene's pose with a move matched to its transition,
  // then keep drifting (nothing ever fully stops). fromTo everywhere: renders seek.
  const fmt = (p) => `{ scale: ${r2(p.scale)}, x: ${Math.round(p.x)}, y: ${Math.round(p.y)} }`;
  let cur = { ...POSES[0] };
  const go = (to, dur, ease, at) => { tweens.push(`tl.fromTo("#world-cam", ${fmt(cur)}, { ...${fmt(to)}, duration: ${r2(dur)}, ease: "${ease}" }, ${r2(at)});`); cur = to; };
  slots.forEach((slot, i) => {
    const pose = POSES[i % POSES.length];
    const m = MOVE[transitions[i]] ?? { dur: 1.1, ease: 'sine.inOut' };
    const t = Math.max(0, slot.start - (i ? m.dur * 0.4 : 0));
    if (i > 0) {
      const via = { scale: pose.scale + (m.dScale ?? 0), x: pose.x + (m.dx ? (pose.x >= cur.x ? m.dx : -m.dx) : 0), y: pose.y + (m.dy ?? 0) };
      if (m.blur) tweens.push(`tl.fromTo("#world-cam", { filter: "blur(0px)" }, { filter: "blur(${m.blur}px)", duration: ${r2(m.dur / 2)}, ease: "power2.in", yoyo: true, repeat: 1 }, ${r2(t)});`);
      go(via, m.dur * 0.6, m.ease, t);
      go(pose, m.dur * 0.4, 'power2.out', t + m.dur * 0.6);
    } else {
      cur = { ...pose };
    }
    const settle = t + (i ? m.dur : 0);
    // Drift until the next scene's move begins (no overlapping camera tweens).
    const next = slots[i + 1] ? slots[i + 1].start - (MOVE[transitions[i + 1]] ?? { dur: 1.1 }).dur * 0.4 : slot.start + slot.duration;
    const drift = next - settle;
    if (drift > 0.2) go({ scale: pose.scale + 0.025, x: pose.x + (i % 2 ? 14 : -14), y: pose.y }, drift, 'none', settle);
  });
  const shade = st.imageShade === 'light'
    ? `linear-gradient(90deg, ${st.palette.bg}e6 0%, ${st.palette.bg}a6 60%, ${st.palette.bg}bf 100%)`
    : 'linear-gradient(90deg, rgba(0,0,0,0.72) 0%, rgba(0,0,0,0.48) 60%, rgba(0,0,0,0.58) 100%)';
  const css = `
  .world { position: absolute; inset: 0; overflow: hidden; }
  .world-cam { position: absolute; inset: -6%; }
  .world-cam img { width: 100%; height: 100%; object-fit: cover; display: block; filter: blur(3px) saturate(0.9); }
  .world-shade { position: absolute; inset: 0; background: ${shade}; }`;
  return { html, css, tweens };
}

// ── Host circle ────────────────────────────────────────────────────────

/** Runs of consecutive presenter scenes ([[first, last], …]) — the host's ring spans each run. */
export function hostRuns(scenes) {
  const runs = [];
  scenes.forEach((s, i) => {
    if (s.type !== 'presenter') return;
    if (runs.length && runs.at(-1)[1] === i - 1) runs.at(-1)[1] = i; else runs.push([i, i]);
  });
  return runs;
}

/** A ring around the host circle for each run, so the frame never blinks between clips. */
export function hostRings(scenes, slots, st) {
  const parts = [], tweens = [];
  hostRuns(scenes).forEach(([a, b], k) => {
    const start = slots[a].start, end = r2(slots[b].start + slots[b].duration);
    parts.push(`<div id="host-ring-${k}" class="clip host-ring" data-start="${start}" data-duration="${r2(end - start)}" data-track-index="10"></div>`);
    tweens.push(`tl.fromTo("#host-ring-${k}", { opacity: 0, scale: 0.92 }, { opacity: 1, scale: 1, duration: 0.6, ease: "power3.out" }, ${start});`);
  });
  const c = HOST_CIRCLE, a = st.palette.accent;
  const css = `
  .presenter.circle { right: ${c.right}px; top: ${c.top}px; width: ${c.size}px; height: ${c.size}px; border-radius: 50%; border: none; box-shadow: none; }
  .host-ring { position: absolute; right: ${c.right - 10}px; top: ${c.top - 10}px; width: ${c.size + 20}px; height: ${c.size + 20}px; border-radius: 50%; box-sizing: border-box;
    border: 4px solid ${a}; box-shadow: 0 0 40px ${a}55, 0 18px 60px rgba(0,0,0,0.45); pointer-events: none; }`;
  return { parts, tweens, css };
}

// ── Logo bug ───────────────────────────────────────────────────────────

/** The logo in the top-right corner between the title card and the outro. */
export function logoBug(logoFile, scenes, slots) {
  if (!logoFile || scenes.length < 3) return { html: '', css: '', tweens: [] };
  const first = scenes[0].type === 'title' ? 1 : 0;
  const last = scenes.at(-1).type === 'outro' ? scenes.length - 2 : scenes.length - 1;
  if (last < first) return { html: '', css: '', tweens: [] };
  const start = slots[first].start, end = r2(slots[last].start + slots[last].duration);
  return {
    html: `<div id="logo-bug" class="clip logo-bug" data-start="${start}" data-duration="${r2(end - start)}" data-track-index="11"><img src="${logoFile.replace(/"/g, '')}" alt="" /></div>`,
    css: `
  .logo-bug { position: absolute; right: 56px; top: 44px; height: 54px; opacity: 0.92; }
  .logo-bug img { height: 100%; width: auto; display: block; filter: drop-shadow(0 4px 14px rgba(0,0,0,0.35)); }`,
    tweens: [`tl.fromTo("#logo-bug", { opacity: 0, y: -14 }, { opacity: 0.92, y: 0, duration: 0.6, ease: "power3.out" }, ${r2(start + 0.2)});`],
  };
}
