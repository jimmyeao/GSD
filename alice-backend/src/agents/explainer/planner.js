/**
 * Explainer/promo planner — turns a brief into a validated scene plan.
 *
 * The LLM only proposes content (lines, headlines, image prompts, motion
 * ideas). Everything structural — scene count, presenter-scene budget, line
 * length, fonts, palette format — is enforced by normalizePlan() so a weak
 * or rambling local-model answer can't break the downstream pipeline.
 */

import { FILM, filmPromptRules, filmFields, applyFilmFormat, BEATS } from './film.js';
import { complete } from '../llmClient.js';
import { LAYOUTS } from './layouts.js';
import { cleanLexicon } from './pronounce.js';
import { findUnsupportedClaims, describeIssues, scrubClaims } from './grounding.js';
import { STYLES, STYLE_IDS, DEFAULT_STYLE, resolveStyle } from './styles.js';
import { shortlist, normalizeTheme } from './themes.js';
import { availableVisualKinds, normalizeVisual, plannerHints, DEFAULT_VISUAL } from './visuals/index.js';

export const ALLOWED_FONTS = ['Inter', 'Montserrat', 'Poppins', 'Roboto', 'Outfit', 'Playfair Display'];
export const SCENE_TYPES = ['title', 'presenter', 'narrated', 'outro'];
const MAX_SCENES = 10;
export const MAX_SPEECH_WORDS = 28; // ~10s of speech — ID-LoRA/LTX drift past that
const HEX = /^#[0-9a-f]{6}$/i;

const ANTI_SECOND_GUESS = 'Think briefly, draft once, and output that draft immediately as your final answer — do not reconsider, revise, or second-guess your draft once written.';

/**
 * The facts block every planning/revision/question prompt shares: brief,
 * fetched website text, attached images, and the user's answers.
 */
export function contextBlock({ brief, sourceText = '', images = [], answers = '', brand = null }) {
  const parts = [`Brief:\n${brief}`];
  if (sourceText) parts.push(`Source material (fetched from the links in the brief — the authoritative description of the product):\n${sourceText}`);
  if (images.length) {
    const label = (i) => (i.kind === 'video' ? 'video clip' : i.kind);
    parts.push(`Attached media (reference them by id):\n${images.map(i => `- ${i.id} (${label(i)}): ${i.description || i.name}`).join('\n')}`);
  }
  if (brand?.accent) parts.push(`Brand (captured from the website): accent colour ${brand.accent}${brand.colors?.length ? `; other site colours ${brand.colors.join(', ')}` : ''}${brand.font ? `; site font ${brand.font}` : ''}`);
  if (answers) parts.push(`The client's answers to your questions:\n${answers}`);
  return parts.join('\n\n');
}

export function buildPlannerPrompt({ brief, format, presenter, maxPresenterScenes, targetSeconds, sourceText, images = [], answers, brand = null, visualKinds = availableVisualKinds() }) {
  const shots = images.filter(i => i.kind !== 'logo');
  // Only advertise visual kinds beyond the standard layouts when one is installed.
  const visualHints = plannerHints(visualKinds);
  const visualKindIds = visualKinds.filter(k => k !== DEFAULT_VISUAL);
  const hasLogo = images.some(i => i.kind === 'logo');
  // Industry palettes / font pairings matched to the brief (themes.js); omitted when there's no theme data.
  const themes = shortlist(`${brief}\n${answers ?? ''}`);
  const offerTheme = themes.palettes.length + themes.fonts.length > 0;
  const film = format === FILM;
  const system = `You plan short ${film ? 'cinematic documentary-style films' : format === 'promo' ? 'product promo' : 'explainer'} videos. Output ONLY a JSON object, no prose, no code fences.

Schema:
{
  "title": string,
  "style": one of ${JSON.stringify(STYLE_IDS)},   // the video's visual style — see the list below
  "palette": { "bg": "#rrggbb", "text": "#rrggbb", "accent": "#rrggbb" },   // accent = the brand colour (the style sets background and text)
  "font": one of ${JSON.stringify(ALLOWED_FONTS)},${offerTheme ? `
  "theme": { "palette": ${themes.palettes.length ? `${themes.palettes.map(p => JSON.stringify(p.id)).join(' | ')} | null` : 'null'}, "fonts": ${themes.fonts.map(f => JSON.stringify(f.id)).join(' | ')} | null },   // optional: industry colours / a font pairing on top of the style` : ''}
  "presenter": ${presenter ? '{ "gender": "female" | "male", "description": string }  // one on-camera presenter: gender, age, hair, clothing, setting — used to generate their portrait AND pick their voice' : 'null'},
  "music": { "prompt": string },   // instrumental background bed: genre, instruments, mood, tempo
  "pronunciations": { "Word": "how it sounds" },  // only words the client has told you how to pronounce, e.g. {"Acme": "ack-mee"}; else {}
  "scenes": [
    {
      "type": "title" | "presenter" | "narrated" | "outro",
      "speech": string,             // exact words spoken in this scene, max ${MAX_SPEECH_WORDS} words; may be "" for title/outro
      "headline": string,           // short on-screen headline, max 7 words
      "bullets": [string],          // 0-3 short on-screen points, max 6 words each
      "layout": "bullets" | "stat" | "steps" | "compare" | "statement" | "showcase" | "title" | "cta",
      "media": string,              // narrated scenes only: id of an attached screenshot/photo to show in this scene, or ""${shots.length ? '' : ' (no images are attached — always "")'}
      "stat": { "from": number, "to": number, "prefix": string, "suffix": string, "label": string },   // layout "stat" only — a number that appears in the brief
      "steps": [string],            // layout "steps" only: 2-4 short steps
      "compare": { "left_title": string, "left": [string], "right_title": string, "right": [string] },  // layout "compare" only: before vs after
      "image_prompt": string,       // narrated scenes only: an atmospheric photo of a place, object or mood (e.g. "small warehouse office at dawn, parcels on shelves") — never screens, apps, dashboards, logos or text
      "visual_idea": string,        // one sentence: how the on-screen graphics should move/appear
      "sfx": string${visualHints ? `,                // optional transition sound, e.g. "soft whoosh", or ""
      "visual": { "kind": ${JSON.stringify([DEFAULT_VISUAL, ...visualKindIds]).replace(/,/g, ' | ')}, "spec": object }   // narrated/presenter scenes only — what fills the graphics area; default "${DEFAULT_VISUAL}"` : '                 // optional transition sound, e.g. "soft whoosh", or ""'}
    }
  ]
}

Rules:
- ${MAX_SCENES} scenes maximum; the video must run about ${targetSeconds} seconds — that is roughly ${Math.round(targetSeconds * 2.2)} words of speech in total across the scenes (~2.5 words per second, plus pauses).
- Start with a "title" scene and end with an "outro" scene (call to action).
- ${presenter ? `Use at most ${maxPresenterScenes} "presenter" scenes (the presenter speaks to camera); use "narrated" scenes (voiceover over a background image + graphics) for the rest.` : 'Do not use "presenter" scenes — use "narrated" scenes.'}
- Speech is conversational, concrete and benefit-led. No stage directions in speech.
- Layouts: "title" for the opening card (bullets[0] = optional subtitle), "cta" for the outro (bullets[0] = button text, e.g. "Start free trial"), and for the middle scenes vary between "bullets", "stat" (one striking number), "steps" (how it works), "compare" (before vs after) and "statement" (one bold sentence as the headline; wrap 1-3 key words in *asterisks* to highlight them). Don't use the same middle layout more than twice in a row.
- style — pick the one that best fits the brand, audience and tone (and follow the client if they ask for a look):
${STYLE_IDS.map(id => `  - "${id}": ${STYLES[id].description}`).join('\n')}
- palette.accent: the brand's main colour — use the captured brand accent if one is given — else one that suits the style.${offerTheme ? `
- theme (optional) — keeps the style's look but swaps its colours and/or fonts; use null for either to keep the style's own:${themes.palettes.length ? `
  palette (colours tuned for an industry; pick one only if it matches this business — then set palette.accent to "" unless a brand colour is known):
${themes.palettes.map(p => `  - "${p.id}": ${p.label}${p.note ? ` — ${p.note}` : ''}`).join('\n')}` : ''}
  fonts (headline + body pairing):
${themes.fonts.map(f => `  - "${f.id}": ${f.display} + ${f.body} — ${f.mood}`).join('\n')}` : ''}
- Stay factual: every number, price, feature, claim and call to action must come from the brief, the source material or the client's answers. Never invent statistics — only use the "stat" layout for a number that appears in them.
- Spell product, company and feature names exactly as they appear in the brief/source material (same capitalisation) — in speech too. If the client says how a word is pronounced, keep its normal spelling everywhere and add it to "pronunciations" instead.${shots.length ? `
- Attached screenshots/photos/video clips are the real product, and showing it is the point of the video: every narrated scene about a feature that appears in one of them must show it — set "media" to its id and use layout "showcase" (shown large beside the headline and bullets). Use each id at most once, and use as many of them as fit. A "video clip" is real footage of someone using that screen; it plays on from its start into the footage that follows, so pick the clip where the scene's story begins, and prefer it over a still screenshot of the same screen. Write that scene's speech and bullets about what the media shows (name the specific panels/controls visible, in the order they appear). Use AI background images only for scenes with nothing to show.` : ''}${hasLogo ? '\n- A logo is attached; it is placed on the title and outro cards automatically.' : ''}
- Headlines may wrap 1-3 key words in *asterisks* to highlight them.${visualHints ? `
- visual — "${DEFAULT_VISUAL}" uses the layout above; for a scene that is better shown another way, pick one of:
${visualHints}
  Most scenes stay "${DEFAULT_VISUAL}", but give 1-2 scenes of a video with 5+ scenes a different visual when one clearly fits what the scene says: a process, flow or cycle → "diagram"${visualKindIds.includes('three') ? '; layers of a system or "what\'s inside" → "three" exploded-view; 3-5 parallel benefits/features → "three" orbit-reveal; a brand moment when a logo is attached → "three" logo-extrude or particles-to-logo; a physical product shown in an attached photo → "three" product-turntable' : ''}${visualKindIds.includes('blender') ? '; one cinematic hero moment (the product reveal, the logo, or the key line of a launch) → "blender" product-hero, logo-3d or text-3d, and the parts of a system as a little 3D world → "blender" isometric-scene — at most one "blender" scene per video' : ''}${visualKindIds.includes('stock') ? '; real-world context the product lives in (the people, places or work it is for) → "stock" footage with a 2-5 word shot "query"' : ''}. Never on scenes showing media; never more than 2 per video.` : ''}
${film ? filmPromptRules({ shots: shots.length }) : ''}
${ANTI_SECOND_GUESS}`;
  return [
    { role: 'system', content: system },
    { role: 'user', content: contextBlock({ brief, sourceText, images, answers, brand }) },
  ];
}

// ── Clarifying questions ────────────────────────────────────────────────

export function buildQuestionsPrompt(ctx) {
  const system = `You are a video producer taking a brief for a short ${ctx.format === FILM ? 'cinematic documentary-style film' : ctx.format === 'promo' ? 'product promo' : 'explainer'} video (~${ctx.targetSeconds}s). Before writing the storyboard, ask the client the few questions whose answers would most change the video — only where the brief and source material don't already answer them. Typical gaps: target audience, the single key message, which features to focus on, tone, the call to action (and its URL/offer), and whether they want an on-camera presenter (and what they should look like).

Output ONLY JSON: {"summary": string, "questions": [string]}
- "summary": 1-2 sentences restating what the product is, in your own words, so the client can correct you.
- "questions": 2-5 short, specific questions. Each one may suggest a default in brackets, e.g. "Who is the audience? [small retail and hospitality businesses]".
${ANTI_SECOND_GUESS}`;
  return [{ role: 'system', content: system }, { role: 'user', content: contextBlock(ctx) }];
}

// Used when the model returns no usable questions — the client asked for a
// back-and-forth before every storyboard, so it never silently skips.
export const DEFAULT_QUESTIONS = [
  'Who is the video for? [prospective customers new to the product]',
  'What is the one thing viewers should remember?',
  'Which features should it focus on? [the 2-3 most distinctive]',
  'On-camera presenter or voiceover only? If a presenter, what should they look like?',
  'What should the call to action be (and the URL/offer)?',
];

/**
 * One question per entry — models sometimes pack several into one string.
 * Splits after each "?" (keeping any trailing "[suggested default]").
 */
export function splitQuestions(list) {
  return list.flatMap(q => str(q, 2000).split(/(?<=\?(?:\s*\[[^\]]*\])?)\s+(?=[^\s[])/))
    .map(q => q.trim()).filter(q => q.length > 3).map(q => q.slice(0, 300));
}

export async function askQuestions(llm, ctx, { completeFn = complete } = {}) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const reply = await completeFn(llm.endpoint, llm.model, buildQuestionsPrompt(ctx), { numPredict: 4000, temperature: 0.4, signal: AbortSignal.timeout(240_000) });
    const json = extractJson(reply);
    const questions = splitQuestions(Array.isArray(json?.questions) ? json.questions : []).slice(0, 5);
    if (questions.length) return { summary: str(json?.summary, 500), questions };
  }
  return { summary: '', questions: DEFAULT_QUESTIONS };
}

// ── Revisions ───────────────────────────────────────────────────────────

/**
 * Apply the client's storyboard feedback: same schema, full plan back.
 */
export async function revisePlan(llm, plan, feedback, ctx, { completeFn = complete } = {}) {
  // The presenter-scene budget is a default for the first draft. A revision
  // follows the client ("use the presenter on every scene"), so it is lifted here.
  ctx = { ...ctx, presenter: true, maxPresenterScenes: MAX_SCENES };
  const base = buildPlannerPrompt(ctx);
  const messages = [
    base[0],
    { role: 'user', content: `${base[1].content}\n\nCurrent storyboard (JSON):\n${JSON.stringify(plan)}\n\nThe client's feedback on it:\n${feedback}\n\nReturn the complete revised storyboard JSON (same schema). Change only what the feedback asks for; keep everything else as it is.` },
  ];
  let lastErr;
  for (let attempt = 0; attempt < 2; attempt++) {
    const reply = await completeFn(llm.endpoint, llm.model, messages, { numPredict: 8000, temperature: 0.4, noThink: attempt > 0, signal: AbortSignal.timeout(300_000) });
    try {
      const revised = await groundPlan(llm, normalizePlan(extractJson(reply), ctx), messages, reply, ctx, completeFn);
      revised.pronunciations = { ...(plan.pronunciations ?? {}), ...revised.pronunciations };
      return revised;
    } catch (err) {
      lastErr = err;
      // The local model sometimes answers in its own "video script" shape — say exactly what's wanted.
      messages.push({ role: 'assistant', content: reply || '(empty)' }, { role: 'user', content: `That was not a usable plan (${err.message}). Reply with ONLY the JSON object in the exact schema from my first message: top-level "title", "style", "palette", "music" and "scenes", where every scene has "type" ("title" | "narrated" | "presenter" | "outro"), "layout", "speech", "headline", "bullets" and the other scene fields. Not a script, storyboard table or any other format.` });
    }
  }
  throw new Error(`revision failed: ${lastErr.message}`);
}

/** Pull the first balanced JSON object out of an LLM reply. */
export function extractJson(text) {
  if (!text) return null;
  const cleaned = text.replace(/```(?:json)?/gi, '');
  const start = cleaned.indexOf('{');
  if (start < 0) return null;
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < cleaned.length; i++) {
    const c = cleaned[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
    } else if (c === '"') inStr = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) {
      try { return JSON.parse(cleaned.slice(start, i + 1)); } catch { return null; }
    }
  }
  return null;
}

function normalizeStat(st) {
  if (!st || typeof st !== 'object') return null;
  const num = (v) => (typeof v === 'number' ? v : parseFloat(String(v ?? '').replace(/[^0-9.\-]/g, '')));
  const to = num(st.to);
  if (!Number.isFinite(to)) return null;
  const from = Number.isFinite(num(st.from)) ? num(st.from) : 0;
  return { from, to, prefix: str(st.prefix, 6), suffix: str(st.suffix, 10), label: clampWords(str(st.label, 80), 8) };
}

/**
 * Drop a stat whose number doesn't appear in the brief — invented figures
 * are the worst failure for a product video. (No brief = no check, e.g.
 * replaying a saved plan.)
 */
export function groundedStat(stat, brief) {
  if (!stat || !brief) return stat;
  const nums = new Set((brief.replace(/,(?=\d{3})/g, '').match(/\d+(?:\.\d+)?/g) ?? []).map(Number));
  return nums.has(stat.to) ? stat : null;
}

function normalizeCompare(c) {
  if (!c || typeof c !== 'object') return null;
  const list = (a) => (Array.isArray(a) ? a : []).map(x => clampWords(str(x, 60), 6)).filter(Boolean).slice(0, 3);
  const out = { left_title: str(c.left_title, 30) || 'Before', left: list(c.left), right_title: str(c.right_title, 30) || 'After', right: list(c.right) };
  return out.left.length && out.right.length ? out : null;
}

// Emoji render as tiny inconsistent glyphs in the video — strip them from all planned text.
export const str = (v, max = 400) => (typeof v === 'string' ? v.replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu, '').replace(/\s+/g, ' ').trim().slice(0, max) : '');

export function clampWords(s, max) {
  const words = s.split(' ').filter(Boolean);
  return words.length <= max ? s : `${words.slice(0, max).join(' ').replace(/[,;:]$/, '')}.`;
}

/**
 * Validate + repair a raw plan. Throws only when nothing usable is left.
 * @param {object} raw
 * @param {{presenter: boolean, maxPresenterScenes: number}} opts
 */
export function normalizePlan(raw, { presenter, maxPresenterScenes, brief = '', sourceText = '', answers = '', images = [], visualKinds = availableVisualKinds(), format }) {
  const facts = [brief, sourceText, answers].join('\n');
  const mediaIds = new Set(images.filter(i => i.kind !== 'logo').map(i => i.id));
  const usedMedia = new Set();
  if (!raw || typeof raw !== 'object') throw new Error('plan is not an object');
  const palette = raw.palette ?? {};
  const plan = {
    title: str(raw.title, 120) || 'Untitled',
    palette: {
      bg: HEX.test(palette.bg) ? palette.bg : '#0b1020',
      text: HEX.test(palette.text) ? palette.text : '#f5f7ff',
      accent: HEX.test(palette.accent) ? palette.accent : '#4f8cff',
    },
    font: ALLOWED_FONTS.includes(raw.font) ? raw.font : 'Inter',
    style: STYLE_IDS.includes(raw.style) ? raw.style : DEFAULT_STYLE,
    theme: normalizeTheme(raw.theme),
    presenter: null,
    music: { prompt: str(raw.music?.prompt, 300) || 'modern corporate, light electronic, soft synth pads, steady beat, 100 BPM, instrumental' },
    pronunciations: cleanLexicon(raw.pronunciations),
    scenes: [],
  };
  // No brand colour but a theme palette: the theme's accent (as fitted to the style).
  if (!HEX.test(palette.accent) && plan.theme?.palette) plan.palette.accent = resolveStyle({ style: plan.style, theme: plan.theme }).palette.accent;
  if (!plan.theme) delete plan.theme;

  const wantPresenter = presenter && maxPresenterScenes > 0;
  let presenterDesc = str(raw.presenter?.description, 400);
  // Face and voice must agree: an ungendered description once produced a
  // male portrait speaking with the default female voice.
  const described = /\b(woman|female|lady|girl|she|her)\b/i.test(presenterDesc) ? 'female' : /\b(man|male|gentleman|guy|boy|he|his)\b/i.test(presenterDesc) ? 'male' : null;
  const presenterGender = ['female', 'male'].includes(raw.presenter?.gender) ? raw.presenter.gender : (described ?? 'female');
  if (presenterDesc && !described) presenterDesc = `${presenterGender === 'male' ? 'a man' : 'a woman'}, ${presenterDesc}`;
  let presenterCount = 0;
  // presenter.mode 'always': the host is on every speaking scene (done in code —
  // the local model doesn't reliably convert every scene when asked).
  const always = raw.presenter?.mode === 'always' && !!presenterDesc;

  for (const [rawIndex, s] of (Array.isArray(raw.scenes) ? raw.scenes : []).entries()) {
    if (plan.scenes.length >= MAX_SCENES) break;
    if (!s || typeof s !== 'object') continue;
    let type = SCENE_TYPES.includes(s.type) ? s.type : 'narrated';
    if (always && type === 'narrated') type = 'presenter';
    if (type === 'presenter' && !always && (!wantPresenter || !presenterDesc || presenterCount >= maxPresenterScenes)) type = 'narrated';
    const speech = clampWords(str(s.speech, 400), MAX_SPEECH_WORDS);
    // presenter/narrated scenes exist to carry speech — skip empty ones
    if ((type === 'presenter' || type === 'narrated') && !speech) continue;
    if (type === 'presenter') presenterCount++;
    plan.scenes.push({
      _src: rawIndex,
      type,
      layout: LAYOUTS.includes(s.layout) ? s.layout : '',
      stat: groundedStat(normalizeStat(s.stat), facts),
      steps: (Array.isArray(s.steps) ? s.steps : []).map(x => clampWords(str(x, 60), 6).replace(/\.$/, '')).filter(Boolean).slice(0, 4),
      compare: normalizeCompare(s.compare),
      speech,
      headline: clampWords(str(s.headline, 80), 7).replace(/\.$/, ''),
      bullets: (Array.isArray(s.bullets) ? s.bullets : []).map(b => clampWords(str(b, 60), 6).replace(/\.$/, '')).filter(Boolean).slice(0, 3),
      media: '',
      // Only an explicit prompt (the headline made junk like "Why Teams *Switch*, cinematic photo").
      image_prompt: str(s.image_prompt, 400),
      visual_idea: str(s.visual_idea, 240),
      sfx: str(s.sfx, 80),
      visual: normalizeVisual(s.visual, s, { available: visualKinds }),
      ...(format === FILM && BEATS.includes(s.beat) && { beat: s.beat }),
    });
  }

  // Attached media: each id at most once, only on narrated scenes; a scene
  // showing a screenshot needs no generated background.
  (Array.isArray(raw.scenes) ? raw.scenes : []).forEach((rs, k) => {
    const scene = plan.scenes.find(x => x._src === k);
    if (!scene || (scene.type !== 'narrated' && scene.type !== 'presenter') || !mediaIds.has(rs?.media) || usedMedia.has(rs.media)) return;
    usedMedia.add(rs.media);
    scene.media = rs.media;
    scene.image_prompt = '';
    if (!['showcase', 'bullets'].includes(scene.layout)) scene.layout = 'showcase';
  });
  for (const scene of plan.scenes) delete scene._src;

  // Title/CTA cards are bookends only. A trailing CTA scene IS the outro
  // (else a second, empty outro gets appended after it).
  const last = plan.scenes.at(-1);
  if (last && last.layout === 'cta' && last.type !== 'outro' && last.type !== 'presenter') last.type = 'outro';
  // A visual asked for on a bookend card ("open on the logo in 3D", "end on the
  // logo forming before the call to action") goes to the neighbouring middle
  // scene — bookend cards always keep their title/CTA layout.
  plan.scenes.forEach((sc, k) => {
    if ((sc.type !== 'title' && sc.type !== 'outro') || !sc.visual || sc.visual.kind === DEFAULT_VISUAL) return;
    const n = plan.scenes[sc.type === 'title' ? k + 1 : k - 1];
    if (n && (n.type === 'narrated' || n.type === 'presenter') && !n.media && (n.visual?.kind ?? DEFAULT_VISUAL) === DEFAULT_VISUAL) n.visual = sc.visual;
  });
  plan.scenes.forEach((sc, k) => {
    if (sc.type !== 'title' && sc.type !== 'outro' && (sc.layout === 'cta' || sc.layout === 'title')) sc.layout = 'bullets';
    if (sc.type === 'outro') { sc.layout = 'cta'; sc.image_prompt = ''; sc.media = ''; }
    if (sc.type === 'title' && k === 0) { sc.layout = 'title'; sc.image_prompt = ''; sc.media = ''; }
    // Bookend cards and scenes showing attached media keep the layout library.
    if (sc.type === 'title' || sc.type === 'outro' || sc.media) sc.visual = { kind: DEFAULT_VISUAL, spec: {} };
  });

  if (!plan.scenes.some(s => s.speech)) throw new Error('plan has no spoken scenes');
  if (plan.scenes[0].type !== 'title') plan.scenes.unshift({ type: 'title', layout: 'title', stat: null, steps: [], compare: null, media: '', speech: '', headline: plan.title, bullets: [], image_prompt: '', visual_idea: 'headline scales up and fades in', sfx: 'soft whoosh', visual: { kind: DEFAULT_VISUAL, spec: {} } });
  if (plan.scenes.at(-1).type !== 'outro') plan.scenes.push({ type: 'outro', layout: 'cta', stat: null, steps: [], compare: null, media: '', speech: '', headline: plan.title, bullets: [], image_prompt: '', visual_idea: 'headline fades in', sfx: '', visual: { kind: DEFAULT_VISUAL, spec: {} } });
  // A frame the plan already has (e.g. the current storyboard echoed back by a revision) is kept.
  const frame = ['box', 'circle'].includes(raw.presenter?.frame) && !CIRCLE.test(presenterDesc) ? { frame: raw.presenter.frame } : {};
  if (presenterCount > 0) plan.presenter = presenterFrame({ description: presenterDesc, gender: presenterGender, ...frame, ...(always && { mode: 'always' }) });
  if (format === FILM) applyFilmFormat(filmFields(raw, plan));
  return plan;
}

/**
 * presenter.mode 'always' → every speaking scene is a presenter scene;
 * 'scenes' (default) leaves the scene types alone. Idempotent.
 */
export function applyPresenterMode(plan) {
  if (plan.presenter?.mode !== 'always') return plan;
  for (const s of plan.scenes) if (s.type === 'narrated' && s.speech) s.type = 'presenter';
  return plan;
}

const CIRCLE = /\b(circle|circular)\b|\bround (frame|overlay|crop|bubble|mask|avatar|window)\b/i;

/**
 * How the presenter appears: frame 'box' (the style's panel) or 'circle'.
 * Asking for "a face in a circular overlay" in the description is a layout
 * request, not part of the person — left in, the portrait model PAINTS a
 * circle into the photo, which then sits in the rectangular panel. Those
 * clauses move to `frame` and leave the description. Idempotent.
 */
export function presenterFrame(presenter) {
  if (!presenter?.description || presenter.frame === 'box' || presenter.frame === 'circle') return presenter;
  const clauses = presenter.description.split(/\s*[,;]\s*/);
  const kept = clauses.filter(c => !CIRCLE.test(c));
  const circle = kept.length < clauses.length;
  return { ...presenter, description: (kept.join(', ') || presenter.description).slice(0, 400), frame: circle ? 'circle' : 'box' };
}

const TO_FEMALE = { man: 'woman', men: 'women', male: 'female', gentleman: 'woman', guy: 'woman', boy: 'girl', he: 'she', him: 'her', his: 'her', himself: 'herself', businessman: 'businesswoman', father: 'mother', husband: 'wife', mr: 'ms' };
const TO_MALE = { woman: 'man', women: 'men', female: 'male', lady: 'man', girl: 'boy', she: 'he', her: 'his', hers: 'his', herself: 'himself', businesswoman: 'businessman', mother: 'father', wife: 'husband', ms: 'mr', mrs: 'mr' };
const FACIAL_HAIR = /\b(beard|bearded|moustache|mustache|stubble|goatee)\b/i;

/**
 * The same presenter as a woman or a man: gendered words in the description
 * swap (facial hair goes for a woman) and `gender` (which picks the
 * narration voice, assets.pickVoice) follows. Unchanged if already that gender.
 */
export function presenterGender(presenter, gender) {
  if (!presenter?.description || presenter.gender === gender) return { ...presenter, gender };
  const map = gender === 'female' ? TO_FEMALE : TO_MALE;
  let d = presenter.description.split(/\s*[,;]\s*/).filter(c => gender === 'male' || !FACIAL_HAIR.test(c)).join(', ');
  d = d.replace(/\b[A-Za-z]+\b/g, (w) => {
    const to = map[w.toLowerCase()];
    return !to ? w : w[0] === w[0].toUpperCase() ? to[0].toUpperCase() + to.slice(1) : to;
  });
  const said = gender === 'female' ? /\b(woman|women|she|her|girl)\b/i : /\b(man|men|he|his|boy)\b/i;
  if (!said.test(d)) d = `${gender === 'female' ? 'a woman' : 'a man'}, ${d}`;
  return { ...presenter, description: d.slice(0, 400), gender };
}

/**
 * Ask the LLM for a plan, retrying once with the parse error if the first
 * answer isn't usable JSON.
 */
/**
 * Ask the planner to fix claims the facts don't support (prices, codes,
 * percentages, "free trial"…); scrub whatever it can't fix.
 */
export async function groundPlan(llm, plan, messages, reply, opts, completeFn = complete) {
  const facts = [opts.brief, opts.sourceText, opts.answers].filter(Boolean).join('\n');
  let issues = findUnsupportedClaims(plan, facts);
  if (!issues.length) return plan;
  messages.push({ role: 'assistant', content: reply }, { role: 'user', content: `These claims are NOT in the brief, source material or the client's answers — remove them, or replace them with facts that are:\n${describeIssues(issues)}\nReturn the complete corrected JSON.` });
  try {
    const fixed = normalizePlan(extractJson(await completeFn(llm.endpoint, llm.model, messages, { numPredict: 8000, temperature: 0.3, noThink: true, signal: AbortSignal.timeout(300_000) })), opts);
    plan = fixed;
    issues = findUnsupportedClaims(plan, facts);
  } catch { /* keep the original plan and scrub it */ }
  if (!issues.length) return plan;
  const scrubbed = normalizePlan(scrubClaims(plan, issues), opts);
  scrubbed.removedClaims = [...new Set(issues.map(x => x.claim))];
  if (plan.pronunciations) scrubbed.pronunciations = { ...plan.pronunciations, ...scrubbed.pronunciations };
  return scrubbed;
}

export async function planExplainer(llm, opts, { completeFn = complete } = {}) {
  const messages = buildPlannerPrompt(opts);
  let lastErr;
  for (let attempt = 0; attempt < 2; attempt++) {
    // Retry without reasoning: Qwen3.6 sometimes drafts the whole plan inside
    // its reasoning and hits the token cap before writing any content.
    const reply = await completeFn(llm.endpoint, llm.model, messages, { numPredict: 8000, temperature: 0.6, noThink: attempt > 0, signal: AbortSignal.timeout(300_000) });
    try {
      const plan = normalizePlan(extractJson(reply), opts);
      return await groundPlan(llm, plan, messages, reply, opts, completeFn);
    } catch (err) {
      lastErr = err;
      // The local model sometimes answers in its own "video script" shape — say exactly what's wanted.
      messages.push({ role: 'assistant', content: reply || '(empty)' }, { role: 'user', content: `That was not a usable plan (${err.message}). Reply with ONLY the JSON object in the exact schema from my first message: top-level "title", "style", "palette", "music" and "scenes", where every scene has "type" ("title" | "narrated" | "presenter" | "outro"), "layout", "speech", "headline", "bullets" and the other scene fields. Not a script, storyboard table or any other format.` });
    }
  }
  throw new Error(`planner failed: ${lastErr.message}`);
}
