/**
 * Design rules for explainer scene graphics (docs/video-studio-plan.md, 2b).
 *
 * Distilled and adapted for 1080p video from two MIT/Apache-2.0 sources,
 * reworded and with web-only rules dropped:
 *   - Taste Skill (Leonxlnx/taste-skill, MIT): one focal point per screen,
 *     one system (card / radius / button), equal edges, no captions that
 *     explain a visual, no invented figures, no blinking or looping motion.
 *   - Impeccable (pbakaus/impeccable, Apache-2.0, "craft floor" and
 *     cognitive-load rubric): ≤ 4 items per group, obvious type-scale steps,
 *     tracking floor, contrast floor, no gradient text / glass decoration /
 *     side-stripe borders / hard offset shadows / eyebrow labels, one
 *     authored motion moment rather than one identical entrance everywhere.
 *
 * DESIGN_RULES is prompt text for the creative scene writer. designLint()
 * checks the mechanically checkable ones on a scene's HTML; its problems
 * join staticCheck's, so a creative scene that breaks them gets one fix
 * round and then falls back to the layout library.
 */

import { contrast } from './styles.js';

export const DESIGN_RULES = [
  'One focal point: the headline or one hero element is clearly the most important thing on screen.',
  'Obvious hierarchy: at most 3 text sizes, each step clearly bigger than the next (e.g. 96 / 56 / 36px).',
  'Text is at least 28px; nothing smaller than 24px anywhere (it is watched on phones and TVs).',
  'Keep on-screen text short: at most about 25 words in the scene; the voiceover carries the detail.',
  'Group at most 4 items (bullets, cards, steps) — split or cut the rest.',
  'Align to one left edge (or one centre line); equal margins left and right; nothing hangs off to one side.',
  'One system: one card style, one corner radius, one button look in the scene.',
  'Never nest cards inside cards.',
  'Text contrast at least 4.5:1 against what is behind it; large display text at least 3:1.',
  'Letter-spacing no tighter than -0.04em.',
  'No gradient-filled text — emphasis comes from size, weight or the accent colour.',
  'No glassmorphism or blur as decoration, and no coloured glow halos unless the style is neon.',
  'No coloured bar down one side of a box (side-stripe border) — use a full border or a tint.',
  'No hard offset block shadows (box-shadow: 8px 8px 0) unless the style is Bold Pop.',
  'No small "eyebrow" label above the headline; the headline speaks for itself.',
  'No captions under a visual that explain or label it.',
  'Motion: one authored focal entrance (0.5–0.8s, ease-out); supporting elements enter quietly and quickly.',
  'Stagger siblings by 0.08–0.2s; never start more than 4 elements at the same instant.',
  'Nothing blinks, flashes repeatedly or loops; after its entrance an element stays still or drifts slowly.',
  'Never invent numbers, quotes, logos or customer names — use only what the scene gives you.',
];

/** Prompt block for the scene writer. */
export const designRulesBlock = () => `Design rules (follow all of them):\n${DESIGN_RULES.map(r => `- ${r}`).join('\n')}`;

const MIN_PX = 24;
const MAX_SIZES = 4;          // distinct text sizes (one headroom over the rule's 3)
const MAX_WORDS = 40;         // visible words (headroom over the rule's ~25)
const MAX_SAME_START = 5;     // tweens starting at one instant (headroom over 4)

/** CSS of a scene file (style blocks + inline style attributes). */
function cssOf(html) {
  const blocks = (html.match(/<style[\s\S]*?<\/style>/gi) ?? []).join('\n');
  const inline = [...html.matchAll(/\sstyle="([^"]*)"/g)].map(m => m[1]).join(';\n');
  return `${blocks}\n${inline}`.replace(/\/\*[\s\S]*?\*\//g, ' ');
}

/** Declaration lists, one per CSS rule or inline style attribute. */
function declBlocks(html) {
  const css = (html.match(/<style[\s\S]*?<\/style>/gi) ?? []).join('\n').replace(/<\/?style>/gi, '').replace(/\/\*[\s\S]*?\*\//g, ' ');
  return [...[...css.matchAll(/\{([^{}]*)\}/g)].map(m => m[1]), ...[...html.matchAll(/\sstyle="([^"]*)"/g)].map(m => m[1])];
}

/** Visible text (no tags, scripts or styles). */
export function visibleText(html) {
  return html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ')
    .replace(/&[a-z#0-9]+;/gi, ' ').replace(/\s+/g, ' ').trim();
}

/** Start times of every tl.to/from/fromTo whose position is a literal number. */
function tweenStarts(js) {
  return [...js.matchAll(/\btl\.(?:to|from|fromTo)\([^;]*?,\s*(-?\d+(?:\.\d+)?)\s*\)\s*;/g)].map(m => Number(m[1]));
}

/**
 * Mechanical design checks for an LLM-written scene.
 * @param {string} html
 * @param {{style?: object}} opts  style = resolveStyle() result (palette + preset id)
 * @returns {string[]} problems, phrased as instructions
 */
export function designLint(html, { style } = {}) {
  const out = [];
  const css = cssOf(html);
  const sizes = [...css.matchAll(/font-size\s*:\s*(\d+(?:\.\d+)?)px/gi)].map(m => Number(m[1]));
  const tiny = [...new Set(sizes.filter(n => n < MIN_PX))];
  if (tiny.length) out.push(`text is too small to read in a video (${tiny.map(n => `${n}px`).join(', ')}) — use at least ${MIN_PX}px, ideally 28px+`);
  const distinct = [...new Set(sizes.filter(n => n >= MIN_PX))];
  if (distinct.length > MAX_SIZES) out.push(`too many text sizes (${distinct.sort((a, b) => b - a).map(n => `${n}px`).join(', ')}) — use at most 3 clearly different sizes`);
  const words = visibleText(html).split(' ').filter(w => /\w/.test(w)).length;
  if (words > MAX_WORDS) out.push(`too much on-screen text (${words} words) — keep it to about 25; the voiceover carries the detail`);
  for (const m of css.matchAll(/letter-spacing\s*:\s*(-?\d*\.?\d+)em/gi)) {
    if (Number(m[1]) < -0.04) { out.push(`letter-spacing ${m[1]}em is too tight — no tighter than -0.04em`); break; }
  }
  if (/background-clip\s*:\s*text/i.test(css)) out.push('no gradient-filled text (background-clip: text) — emphasise with size, weight or the accent colour');
  if (/backdrop-filter\s*:/i.test(css)) out.push('no glass / backdrop blur decoration');
  // A stripe = a thick left/right border with no other border on that rule
  // (one-sided borders that draw a chevron or tick glyph have a top/bottom too).
  const blocks = declBlocks(html);
  if (blocks.some(b => /border-(left|right)\s*:\s*([3-9]|\d{2,})px\s+solid/i.test(b) && !/(^|[\s;])border(-top|-bottom)?\s*:/i.test(b))) {
    out.push('no coloured bar down one side of a box (side-stripe border) — use a full border or a tint');
  }
  if (style?.id !== 'boldpop' && /box-shadow\s*:\s*-?\d+px\s+-?\d+px\s+0(px)?\s/i.test(css)) {
    out.push('no hard offset block shadows (zero blur) — use a soft shadow or none');
  }
  // Text colours that vanish into the video's ground.
  const bg = style?.palette?.bg;
  if (/^#[0-9a-f]{6}$/i.test(bg ?? '')) {
    // Only rules without their own background (text on a button/badge is judged against that), and
    // only colours that fail on every surface the file paints too (text inside a card styled elsewhere).
    const surfaces = [bg, ...[...css.matchAll(/background(?:-color)?\s*:\s*(#[0-9a-f]{6})\b/gi)].map(m => m[1])];
    const bad = new Set();
    for (const b of blocks.filter(x => !/background/i.test(x))) {
      for (const m of b.matchAll(/(?:^|[\s;])color\s*:\s*(#[0-9a-f]{6})\b/gi)) {
        if (surfaces.every(sf => contrast(m[1], sf) < 3)) bad.add(m[1].toLowerCase());
      }
    }
    if (bad.size) out.push(`text colour ${[...bad].join(', ')} is unreadable on the ${bg} background — use the palette's text or accent colour`);
  }
  const js = (html.match(/<script[\s\S]*?<\/script>/gi) ?? []).join('\n');
  const counts = new Map();
  for (const t of tweenStarts(js)) counts.set(t, (counts.get(t) ?? 0) + 1);
  const crowded = [...counts].filter(([, n]) => n > MAX_SAME_START).map(([t]) => t);
  if (crowded.length) out.push(`too many elements start moving at the same instant (${crowded.map(t => `${t}s`).join(', ')}) — stagger siblings by 0.08–0.2s, at most 4 at once`);
  return out;
}

/**
 * Content limits the layout library can't fix by itself (layouts.layoutFits):
 * a layout that would overflow or turn into a wall of text isn't used.
 */
export const CONTENT_LIMITS = { statementWords: 14, statLabelWords: 10 };
export const wordCount = (s) => String(s ?? '').replace(/\*/g, '').split(/\s+/).filter(Boolean).length;
