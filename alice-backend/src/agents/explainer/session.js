/**
 * Conversational explainer production — the chat ExplainerAgent's state
 * machine, one session per conversation (state persisted in the project dir
 * data/explainers/conv-<convId>/state.json, so it survives restarts).
 *
 *   (new) ──brief──▶ questions ──answers──▶ storyboard ⇄ (feedback → revise)
 *                                              │ "approve"
 *                                              ▼
 *                                          rendering ──▶ done ──feedback──▶ storyboard …
 *
 * - New brief: read its links, classify attachments, ask the few questions
 *   that matter (skipped if the LLM has none).
 * - Storyboard: scene table + a ~1 min draft animatic (real voice/layouts/
 *   attached media; presenter + AI backgrounds as placeholders).
 * - Approve → full render. Later feedback revises the plan again; unchanged
 *   media is reused (content-hashed assets).
 */

import { readFileSync, writeFileSync, existsSync, statSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { askQuestions, planExplainer, revisePlan, applyPresenterMode } from './planner.js';
import { projectDir, prepareContext, addImages, makeAnimatic, produceVideo, withLLM, explainerLLM, EXPLAINERS_DIR } from './pipeline.js';
import { critiqueVideo, critiqueMarkdown, critiqueMode } from './critique.js';
import { resolveStyle } from './styles.js';
import { assertRuntime, renderProject } from './hyperframesCli.js';
import { parseStudioPrompt, applyDirectEdit, studioInstruction } from './directEdit.js';
import { FOCUS_REQUEST, applyFocusEdit } from './focusEdit.js';
import { checkProject } from './hyperframesCli.js';
import { layoutTimeline } from './timeline.js';
import { STYLES, STYLE_IDS } from './styles.js';
import { directPlan, currentDirection } from './director.js';
import { targetFromBrief, pacePlan } from './pacing.js';
import { migratePlan, visualOf } from './visuals/index.js';
import { picker, recordUsed } from './assetBin.js';

const APPROVE = /^\s*(approve[d]?|go( ahead)?|render( it)?|looks good|lgtm|yes[,.!]?\s*(render|go|do it|approve)?|ship it|perfect|do it|make it|ok(ay)?[,.!]?\s*(go|render)?)\s*[.!]*\s*$/i;
const RENDER_EDITS = /\b(render|use|keep) (my |the )?(studio |manual )?edits\b|\brender (the )?studio( version)?\b|\brender (it )?as[- ]is\b/i;
// Messages about the whole video still go to a storyboard revision, even right after a direct edit.
const REVISION_WORDS = /\b(storyboard|style|re-?plan|voice(over)?|music|presenter|script|all scenes|every scene|whole video|start over|new scene|add a scene|remove (the )?scene)\b/i;
// "use the presenter on every scene" — done in code (presenter.mode), the local model ignores it.
export const PRESENTER_ALL = /\b(presenter|host|avatar|talking head)\b.*\b(every|all|each)( of the| the)? scenes?\b|\b(every|all|each)( of the| the)? scenes?\b.*\b(presenter|host|avatar|talking head)\b|\b(presenter|host)\b.*\bthroughout\b/i;
const OPEN_STUDIO = /^\s*(please\s+)?(open|edit|launch|show|give me)(\s+(it|this|the video))?\s+(in\s+)?(the\s+)?(an?\s+)?(new\s+)?(hyperframes\s+)?(studio|editor|edit link|studio link|editor link)(\s+link)?(\s+again)?\s*(please)?\s*[.!?]*\s*$|^\s*(studio|editor)\s*[.!?]*\s*$/i;
const OVERRIDE_EDITS = /\banyway\b|\bdiscard (my )?edits\b/i;
const SKIP_QUESTIONS = /^\s*(use (your )?defaults?|go with (your )?defaults?|skip|no questions|just do it)\b/i;
const locks = new Set();

export const isApproval = (text) => APPROVE.test(text);

export function load(dir) {
  const f = join(dir, 'state.json');
  if (!existsSync(f)) return null;
  const state = JSON.parse(readFileSync(f, 'utf8'));
  if (state?.plan) migratePlan(state.plan);
  return state;
}
export function save(dir, state) {
  writeFileSync(join(dir, 'state.json'), JSON.stringify(state, null, 2));
}

/** Newest mtime of the files Studio edits (composition HTML). */
/**
 * The presenter portrait picked in the Video Studio, while it still matches
 * the plan's presenter description (a new description means a new person).
 */
export function pickedPortrait(state) {
  const p = state.portraitPick;
  return p?.file && state.plan?.presenter && p.description === state.plan.presenter.description ? p.file : null;
}

export function compositionMtime(dir) {
  const comps = join(dir, 'compositions');
  const files = [join(dir, 'index.html'), ...(existsSync(comps) ? readdirSync(comps) : []).filter(f => f.endsWith('.html')).map(f => join(dir, 'compositions', f))];
  return Math.max(0, ...files.filter(existsSync).map(f => statSync(f).mtimeMs));
}
export const hasStudioEdits = (dir, state) => !!state.handEdited || (state.composedAt && compositionMtime(dir) > state.composedAt + 2000);

/** Chat commands — these must never be mistaken for a new video brief. */
const isCommand = (m) => OPEN_STUDIO.test(m) || RENDER_EDITS.test(m) || APPROVE.test(m) || !!parseStudioPrompt(m);

/**
 * Conversations from before the conversational flow (2026-10-05) rendered
 * into a random-UUID project and kept no session state. Adopt that project
 * as this conversation's session so Studio/edits/revisions work there too.
 * @param {string|null} legacyDirName  data/explainers/<uuid> found via the conversation's asset
 */
export function adoptLegacyProject(convId, legacyDirName) {
  if (!legacyDirName || !/^[0-9a-f-]{36}$/.test(legacyDirName)) return null;
  const legacy = join(EXPLAINERS_DIR, legacyDirName);
  if (!existsSync(join(legacy, 'plan.json')) || !existsSync(join(legacy, 'out.mp4'))) return null;
  const target = join(EXPLAINERS_DIR, `conv-${convId}`);
  if (existsSync(join(target, 'out.mp4'))) return null;
  rmSync(target, { recursive: true, force: true }); // only ever a stub (no video) at this point
  renameSync(legacy, target);
  const plan = JSON.parse(readFileSync(join(target, 'plan.json'), 'utf8'));
  for (const s of plan.scenes) { s.media ??= ''; s.layout ??= ''; }
  const state = {
    stage: 'done', adoptedFrom: legacyDirName,
    opts: { format: 'explainer', presenter: plan.scenes.some(s => s.type === 'presenter'), maxPresenterScenes: 3, targetSeconds: 45, creative: false },
    brief: plan.title, ctx: { brief: plan.title, sourceText: '', sources: [], images: [] },
    plan, answers: '', seed: Math.floor(Math.random() * 2 ** 31), renders: 1, composedAt: compositionMtime(target),
  };
  writeFileSync(join(target, 'state.json'), JSON.stringify(state, null, 2));
  return state;
}

// GPU minutes per generated-footage shot (LTX I2V: 150 s for a 6.4 s 1080p clip on the Spark, 2026-12-11) — still included.
export const FOOTAGE_MINUTES = 3;

/**
 * Rough full-render time: lip-synced presenter clips (~3.5 GPU min per second
 * of speech, LEAD+TAIL padded) plus generated-footage shots.
 */
export function renderMinutes(plan) {
  const secs = plan.scenes.filter(s => s.type === 'presenter').reduce((t, s) => t + (s.speech ?? '').split(/\s+/).filter(Boolean).length / 2.5 + 1, 0);
  const shots = plan.scenes.reduce((n, s) => n + (s.visual?.kind === 'generated' ? (s.visual.spec?.split ? 2 : 1) : 0), 0);
  const mins = Math.round((secs * 3.5 + shots * FOOTAGE_MINUTES + 10) / 5) * 5;
  return mins >= 90 ? `about ${Math.round(mins / 30) / 2} hours` : `about ${mins} minutes`;
}
export const presenterMinutes = renderMinutes;

const cell = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ').trim() || '—';

/** Scene-by-scene storyboard as a markdown table. */
export function storyboardMarkdown(plan, slots, ctx) {
  const total = slots.length ? slots.at(-1).start + slots.at(-1).duration : 0;
  const mediaName = (id) => ctx.images?.find(i => i.id === id)?.name ?? id;
  const rows = plan.scenes.map((s, i) => {
    const v = visualOf(s);
    const graphics = v.kind === 'three' ? `🧊 3D ${v.spec.template.replace(/-/g, ' ')}${v.spec.items ? `: ${v.spec.items.join(' · ')}` : ''}`
      : v.kind === 'blender' ? `🎬 Blender ${v.spec.template.replace(/-/g, ' ')}${v.spec.text ? `: ${v.spec.text.replace(/\*/g, '')}` : ''} (rendered in the full video)`
      : v.kind === 'stock' ? `🎞 stock footage: ${v.spec.query}`
      : v.kind === 'generated' && v.spec.split ? `🎬 split screen: left (${v.spec.grade}) ${v.spec.shot} │ right (${v.spec.split.grade}) ${v.spec.split.shot}`
      : v.kind === 'generated' ? `🎬 generated shot${v.spec.grade !== 'none' ? ` (${v.spec.grade})` : ''}: ${v.spec.shot}`
      : v.kind === 'diagram' ? `diagram (${v.spec.layout}): ${(v.spec.nodes ?? []).map(n => n.label).join(' → ')}`
      : s.media ? (ctx.images?.find(i => i.id === s.media)?.kind === 'video' ? `🎬 site demo footage: ${mediaName(s.media)}` : `🖼 ${String(mediaName(s.media)).startsWith('site: ') ? 'from the website' : 'your image'}: ${String(mediaName(s.media)).replace(/^site: /, '')}`)
      : s.type === 'title' || s.type === 'outro' ? `${s.type} card`
      : `${s.layout || 'standard'} layout`;
    const visual = s.type === 'presenter' ? `🎤 presenter + ${graphics}` : graphics;
    const onScreen = [s.headline, ...(s.layout === 'steps' && s.steps.length ? s.steps : s.bullets)].filter(Boolean).join(' · ');
    const fx = [s.effects?.transition && `→ ${s.effects.transition}`, ...(s.effects?.items ?? [])].filter(Boolean).join(', ');
    return `| ${i + 1} | ${slots[i].start.toFixed(1)}s | ${cell(s.layout || s.type)} | ${cell(onScreen)} | ${cell(visual)} | ${cell(fx)} | ${cell(s.speech)} |`;
  });
  const lines = [
    `### Storyboard — ${plan.title}`,
    `~${Math.round(total)}s · ${plan.scenes.length} scenes · style **${STYLES[plan.style]?.label ?? plan.style}** (${STYLES[plan.style]?.description ?? ''}) · accent ${plan.palette.accent}`,
    `_Styles: ${STYLE_IDS.map(id => STYLES[id].label).join(', ')} — say e.g. "make it Editorial" to switch._`,
    ...(plan.format === 'film' && plan.cast ? [`**Film:** generated footage throughout (full render ${renderMinutes(plan)}) · cast: ${plan.cast.description}${plan.look ? ` · look: ${plan.look}` : ''}`] : []),
    plan.presenter ? `**Presenter:** ${plan.presenter.description} (${plan.presenter.gender ?? 'female'} voice; ${plan.presenter.mode === 'always' ? 'on every speaking scene' : `${plan.scenes.filter(s => s.type === 'presenter').length} lip-synced scene(s)`}, full render ${presenterMinutes(plan)})` : '**Presenter:** none (voiceover only)',
    ...(plan.removedClaims?.length ? [`⚠ Removed claims not found in the brief or website: ${plan.removedClaims.map(c => `"${c}"`).join(', ')} — tell me if any of them are real and I'll put them back.`] : []),
    `**World:** ${plan.world?.prompt ? `one backdrop for the whole video — ${plan.world.prompt}` : `the style's own backdrop (${plan.world?.ambient ?? 'gradient'})`}${plan.direction?.motif ? ` · **Motif:** ${plan.direction.motif}` : ''}`,
    `**Music:** ${plan.music.prompt}`,
    ...(plan.scenes.some(s => s.effects) ? [`**Effects** (picked from the HyperFrames catalogue${plan.effects?.overlay ? `; whole video: ${plan.effects.overlay}` : ''}) — say e.g. "use a light leak into scene 4" to change them.`] : []),
    '',
    '| # | At | Layout | On screen | Visual | Effects | Voiceover |',
    '|---|---|---|---|---|---|---|',
    ...rows,
  ];
  return lines.join('\n');
}

/**
 * Handle one chat turn for the explainer session in `convId`.
 * @param {object} turn  { convId, message, images: [{name,dataUrl}], opts (validated, first turn only) }
 * @param {object} ui    { say(markdown), progress(msg), saveVideo(file, title) → url, studioLink?(projectId) → url,
 *                         legacyProject?() → old one-shot project dir name for this conversation, or null }
 */
export async function handleExplainerTurn({ convId, message, images = [], opts }, ui) {
  assertRuntime();
  // convId is a DB row id; anything else must never become a path component.
  if (!/^\d{1,12}$/.test(String(convId))) throw new Error('invalid conversation id');
  const id = `conv-${convId}`;
  if (locks.has(id)) {
    ui.say('I\'m still working on the previous step for this video — I\'ll post here when it\'s done.');
    return;
  }
  locks.add(id);
  try {
    let dir = projectDir(id);
    let state = load(dir);
    // A stub left by a command mistaken for a brief (before this guard existed).
    if (state?.stage === 'questions' && isCommand(state.brief)) { rmSync(join(dir, 'state.json')); state = null; }
    if (!state && ui.legacyProject) {
      state = adoptLegacyProject(convId, ui.legacyProject());
      if (state) dir = projectDir(id);
    }
    const llm = explainerLLM();
    const progress = (m) => ui.progress(m);

    // ── New session: research + questions ───────────────────────────
    if (!state && isCommand(message)) {
      ui.say('There\'s no video in this conversation yet. Describe the video you want — the product, audience, key points, and any links — and attach a logo or screenshots if you have them.');
      return;
    }
    if (!state) {
      state = { stage: 'new', opts: { ...opts, images: undefined }, brief: message, ctx: null, plan: null, answers: '', seed: Math.floor(Math.random() * 2 ** 31), renders: 0 };
      state.ctx = await prepareContext(dir, { brief: message, images }, progress);
      const planCtx = { ...state.opts, ...state.ctx };
      const { summary, questions } = await withLLM(() => askQuestions(llm, planCtx), { onProgress: progress });
      if (questions.length) {
        state.stage = 'questions';
        state.questions = questions;
        save(dir, state);
        ui.say(`${summary ? `**My understanding:** ${summary}\n\n` : ''}A few questions before I storyboard it:\n\n${questions.map((q, i) => `${i + 1}. ${q}`).join('\n')}\n\nAnswer any you like (anything you skip, I'll use the suggestion in brackets) — or reply **use defaults**.`);
        return;
      }
      state.stage = 'questions'; // fall through straight to the storyboard
      message = '';
    }

    // New attachments can arrive on any turn.
    if (images.length) {
      progress(`Looking at ${images.length} new image(s)…`);
      state.ctx.images = [...state.ctx.images, ...await addImages(dir, images, state.ctx.images)];
    }

    if (state.stage === 'rendering') {
      ui.say('The full render is already running for this video — it will appear here when it finishes.');
      return;
    }

    // The brief's own "60–75 seconds" wins over the form's default length.
    const planCtx = () => ({ ...state.opts, ...state.ctx, answers: state.answers, targetSeconds: targetFromBrief(`${state.brief}\n${state.answers ?? ''}`) ?? state.opts.targetSeconds });
    const pace = () => withLLM(() => pacePlan(llm, state.plan, { target: planCtx().targetSeconds, brief: state.brief, sourceText: state.ctx?.sourceText, answers: state.answers }), { onProgress: progress });

    // ── Fresh Studio link on request (links expire after 10 min) ─────
    if (OPEN_STUDIO.test(message)) {
      if (state.stage !== 'done') {
        ui.say('Studio opens on the finished video. Approve the storyboard first — once it has rendered, say **open studio** to edit it.');
      } else {
        ui.say(studioLine(id, ui).trim() || 'Studio is not available on this server.');
      }
      return;
    }

    // ── Plain-text follow-up to the edit just made ("now move it outside the
    // image"): another direct edit of that scene, not a storyboard revision.
    const last = state.lastEdit;
    if (state.stage === 'done' && last && !parseStudioPrompt(message) && Date.now() - last.at < 2 * 3600_000
      && !REVISION_WORDS.test(message) && !OVERRIDE_EDITS.test(message)) {
      message = `${message}\n\n(This is a follow-up to the previous edit of this scene, which was: "${last.instruction.slice(0, 400)}". Adjust the result of that edit as asked.)\n\nFile: ${last.file}`;
    }

    // ── Studio "Copy prompt" pasted here: Alice edits the file directly ──
    if (parseStudioPrompt(message)) {
      if (state.stage !== 'done') {
        ui.say('Direct edits work on the finished video. Approve the storyboard first; once it has rendered you can paste prompts from Studio here.');
        return;
      }
      const { assets } = JSON.parse(readFileSync(join(dir, 'assets.json'), 'utf8'));
      const slots = layoutTimeline(state.plan.scenes, assets);
      const target = parseStudioPrompt(message);
      const instruction = studioInstruction(message);
      // "Zoom in / highlight X, then Y" on a screenshot or footage scene: the vision-guided camera does it.
      if (target.scene != null && assets[target.scene]?.mediaFile && FOCUS_REQUEST.test(instruction)) {
        progress(`Finding what to highlight in scene ${target.scene + 1}…`);
        const fx = await withLLM(() => applyFocusEdit(dir, state.plan, target.scene, instruction, { llm, check: checkProject }), { onProgress: progress });
        if (fx.ok) {
          progress(`Zooming to ${fx.found.map(t => `"${t}"`).join(' → ')} — rendering…`);
          const file = await renderProject(dir, join(dir, 'out.mp4'));
          state.composedAt = compositionMtime(dir);
          save(dir, state);
          const url = await ui.saveVideo(file, state.plan.title);
          const missed = fx.targets.filter(t => !fx.found.includes(t));
          ui.say(`Done — scene ${target.scene + 1} now zooms to ${fx.found.map(t => `**${t}**`).join(', then ')}, each highlighted as the narration reaches it, then pulls back out.${missed.length ? ` I couldn't find ${missed.map(t => `"${t}"`).join(', ')} on that screen.` : ''}\n\n[Download video](${url})\n\n<video controls width="640" src="${url}"></video>`);
          return;
        }
        progress(`⚠ ${fx.message} — trying a direct edit instead…`);
      }
      progress(`Editing ${target.file}${target.retargeted ? ` (scene ${target.scene + 1})` : ''}…`);
      const res = await withLLM(() => applyDirectEdit(dir, state.plan, slots, message, { llm }), { onProgress: progress });
      if (!res.ok) {
        ui.say(`I couldn't make that edit cleanly — the result kept failing checks, so I left **${res.file}** unchanged:\n\n${res.problems.slice(0, 4).map(p => `- ${p}`).join('\n')}\n\nTry rewording the request, or make this one by hand in Studio.`);
        return;
      }
      progress('Edit passed checks — rendering…');
      const file = await renderProject(dir, join(dir, 'out.mp4'));
      state.handEdited = true;
      state.composedAt = compositionMtime(dir);
      state.lastEdit = { file: res.file, instruction: instruction.split('\n\n(This is a follow-up')[0], at: Date.now() };
      save(dir, state);
      const url = await ui.saveVideo(file, state.plan.title);
      ui.say(`Done — edited **${res.file}**${res.attempts > 1 ? ' (second attempt)' : ''}. If Studio is open it has already reloaded the change.\n\n[Download video](${url})\n\n<video controls width="640" src="${url}"></video>`);
      return;
    }

    // ── Render the project exactly as edited in Studio ──────────────
    if (state.stage === 'done' && RENDER_EDITS.test(message)) {
      progress('Rendering your Studio edits…');
      const file = await renderProject(dir, join(dir, 'out.mp4'));
      state.handEdited = hasStudioEdits(dir, state); // only real Studio edits keep the composition locked
      state.composedAt = compositionMtime(dir);
      save(dir, state);
      const url = await ui.saveVideo(file, state.plan.title);
      ui.say(`**${state.plan.title}** — rendered with your Studio edits.\n\n[Download video](${url})\n\n<video controls width="640" src="${url}"></video>${studioLine(id, ui)}`);
      return;
    }
    if (state.stage === 'done' && hasStudioEdits(dir, state) && !OVERRIDE_EDITS.test(message)) {
      ui.say('You\'ve edited this video in Studio. Revising the storyboard would rebuild the composition and **replace those edits**.\n\nReply **render my edits** to render what you have in Studio, or repeat your request with the word **anyway** to revise the storyboard (and lose the Studio edits). In the Video page, **Discard Studio edits** does the same and reopens the storyboard.');
      return;
    }

    // ── Answers → first storyboard ──────────────────────────────────
    if (state.stage === 'questions') {
      state.answers = message && !SKIP_QUESTIONS.test(message) ? message : 'No answers — use your suggested defaults.';
      progress('Writing the storyboard…');
      state.plan = await withLLM(() => planExplainer(llm, planCtx()), { onProgress: progress });
      progress('Checking the length…');
      state.plan = await pace();
      if (state.plan.presenter && PRESENTER_ALL.test(`${state.brief}\n${state.answers}`)) {
        state.plan.presenter.mode = 'always';
        applyPresenterMode(state.plan);
      }
      progress('Directing the whole video (world, motif, add-ons, HyperFrames catalogue)…');
      state.plan = await withLLM(() => directPlan(llm, state.plan, { creative: !!state.opts.creative }), { onProgress: progress });
      return await showStoryboard(dir, state, ui, progress);
    }

    // ── Storyboard / done: approve or revise ────────────────────────
    if (state.stage === 'storyboard' && isApproval(message)) {
      state.stage = 'rendering';
      save(dir, state);
      const withPresenter = state.plan.scenes.some(s => s.type === 'presenter');
      const shots = state.plan.scenes.filter(s => s.visual?.kind === 'generated').length;
      const why = [withPresenter && 'lip-synced presenter clips take ~3-4 min per second of speech', shots && `${shots} generated shot(s) take ~${FOOTAGE_MINUTES} min each`].filter(Boolean).join(' and ');
      ui.say(`Approved — rendering the full video now (${why ? `${why}, so allow ${renderMinutes(state.plan)}` : 'about 4-6 minutes'}).\n\n`);
      try {
        const out = await produceVideo(dir, structuredClone(state.plan), state.ctx, {
          voice: state.opts.voice, seed: state.seed, creative: state.opts.creative,
          pick: picker(state.assetBin, state.plan, dir), portraitFile: pickedPortrait(state), userId: ui.userId, convId: Number(convId),
        }, progress);
        recordUsed(state.assetBin ??= {}, state.plan, out.assets, { voice: out.voice, engine: out.engine });
        state.stage = 'done';
        state.renders += 1;
        state.portraitFile = out.portraitFile;
        state.composedAt = compositionMtime(dir);
        save(dir, state);
        const url = await ui.saveVideo(out.file, state.plan.title);
        const warn = out.warnings.length ? `\n\n_Notes: ${out.warnings.join('; ')}_` : '';
        ui.say(`\n**${state.plan.title}** is ready.${warn}\n\n[Download video](${url})\n\n<video controls width="640" src="${url}"></video>${studioLine(id, ui)}\n\nWant changes? Tell me what to adjust and I'll update the storyboard — unchanged scenes are reused.`);
      } catch (err) {
        state.stage = 'storyboard';
        save(dir, state);
        throw err;
      }
      return;
    }

    state.handEdited = false; // a revision rebuilds the composition from the plan
    // "Presenter on every scene" alone needs no LLM at all.
    const allScenes = state.plan.presenter && PRESENTER_ALL.test(message);
    if (allScenes) state.plan.presenter.mode = 'always';
    if (allScenes && message.split(/\s+/).length <= 14) {
      applyPresenterMode(state.plan);
      state.animaticStale = true;
      // A plan from before the director (no world yet) gets paced and directed once.
      if (!state.plan.world) {
        state.plan = await pace();
        progress('Directing the whole video (world, motif, add-ons, HyperFrames catalogue)…');
        state.plan = await withLLM(() => directPlan(llm, state.plan, { creative: !!state.opts.creative }), { onProgress: progress });
      }
      ui.say(`The presenter is now on every speaking scene (${state.plan.scenes.filter(s => s.type === 'presenter').length}) — one continuous host. You can switch scenes off again on the Video page.\n\n`);
      return await showStoryboard(dir, state, ui, progress);
    }
    progress('Revising the storyboard…');
    const previous = currentDirection(state.plan);
    const before = { world: state.plan.world, direction: state.plan.direction, mode: state.plan.presenter?.mode };
    const focusByMedia = new Map(state.plan.scenes.filter(s => s.media && s.focus?.length).map(s => [s.media, s.focus]));
    const presenterBefore = state.plan.presenter?.description;
    state.plan = await withLLM(() => revisePlan(llm, state.plan, message, planCtx()), { onProgress: progress });
    if (state.plan.presenter?.description !== presenterBefore) state.portraitFile = null; // a new presenter needs a new portrait
    // What the revision's plan JSON doesn't carry: the world, motif and presenter mode.
    if (before.world && !state.plan.world) state.plan.world = before.world;
    if (before.direction && !state.plan.direction) state.plan.direction = before.direction;
    if (state.plan.presenter && before.mode && !state.plan.presenter.mode) state.plan.presenter.mode = before.mode;
    applyPresenterMode(state.plan);
    // Keep "zoom to X, then Y" targets on scenes that still show the same media.
    for (const s of state.plan.scenes) if (s.media && focusByMedia.has(s.media)) s.focus = focusByMedia.get(s.media);
    state.plan = await pace();
    // Re-direct: keeps the earlier direction unless the feedback (e.g. "use a light leak into scene 4") changes it.
    progress('Directing the whole video…');
    state.plan = await withLLM(() => directPlan(llm, state.plan, { creative: !!state.opts.creative, feedback: message, previous }), { onProgress: progress });
    return await showStoryboard(dir, state, ui, progress);
  } finally {
    locks.delete(id);
  }
}

function studioLine(projectId, ui) {
  if (!ui.studioLink) return '';
  try {
    return `\n\n✏️ [Open in HyperFrames Studio](${ui.studioLink(projectId)}) — fine-tune text, timing and animation on the timeline (link valid 10 minutes), then reply **render my edits**.`;
  } catch { return ''; }
}

export async function showStoryboard(dir, state, ui, progress) {
  const anim = await makeAnimatic(dir, state.plan, state.ctx, {
    voice: state.opts.voice, portraitFile: state.portraitFile, pick: picker(state.assetBin, state.plan, dir),
    seed: state.seed, userId: ui.userId, convId: Number(dir.split('conv-').pop()) || undefined,
  }, progress);
  if (anim.portraitFile && !state.portraitFile) state.portraitFile = anim.portraitFile; // the film's cast portrait
  recordUsed(state.assetBin ??= {}, state.plan, anim.assets, { voice: anim.voice, engine: anim.engine });
  state.stage = 'storyboard';
  state.slots = anim.slots; // scene markers for the Studio page player
  state.animaticStale = false;
  save(dir, state);
  const url = await ui.saveVideo(anim.file, `Storyboard: ${state.plan.title}`);
  ui.say(`${storyboardMarkdown(state.plan, anim.slots, state.ctx)}\n\n**Animatic** (draft: real voiceover and layouts${state.plan.presenter && !state.portraitFile ? '; presenter shown as a placeholder' : ''}; AI backgrounds only where already generated):\n\n<video controls width="640" src="${url}"></video>\n\nReply **approve** to render the full video, or tell me what to change.`);
  // Frame check of the animatic (advisory notes; posted after the storyboard so it isn't held up).
  if (critiqueMode() !== 'off') {
    const crit = await critiqueVideo(anim.file, state.plan, anim.slots, { dir, palette: resolveStyle(state.plan).palette, budgetMs: 150_000, onProgress: progress });
    state.critique = { stage: 'storyboard', findings: crit.findings };
    save(dir, state);
    const md = critiqueMarkdown(crit.findings, crit.findings.length ? crit.warnings : []);
    if (md) ui.say(md);
  }
}

// ── Shared with the Video Studio page (projectOps.js) ───────────────────

export const checkConv = (convId) => {
  if (!/^\d{1,12}$/.test(String(convId))) throw new Error('invalid conversation id');
  return `conv-${convId}`;
};

/** Is a chat turn or page action running for this project? */
export const isBusy = (convId) => locks.has(checkConv(convId));

/**
 * Run fn(dir, state) holding the conversation's session lock (the same one
 * chat turns take). @throws Error with code BUSY / NOT_FOUND
 */
export async function withProjectLock(convId, fn) {
  const id = checkConv(convId);
  if (locks.has(id)) { const e = new Error('this video is busy with another step'); e.code = 'BUSY'; throw e; }
  locks.add(id);
  try {
    const dir = join(EXPLAINERS_DIR, id);
    const state = existsSync(join(dir, 'state.json')) ? load(dir) : null;
    if (!state) { const e = new Error('no video project in this conversation'); e.code = 'NOT_FOUND'; throw e; }
    return await fn(dir, state);
  } finally {
    locks.delete(id);
  }
}
