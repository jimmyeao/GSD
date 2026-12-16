/**
 * Video Studio page operations (routes/video.js, docs/video-studio-plan.md
 * Phase 3). The page is another view over the chat's explainer session:
 * same state.json, same lock (session.withProjectLock), same storyboard /
 * animatic code — so the chat and the page can't disagree.
 *
 * Errors carry a code the route maps to a status: BUSY / NOT_FOUND / STAGE,
 * or are PlanEditError / AssetBinError / RegenerateError (bad input → 400).
 */

import { stillFile } from './genMedia.js';
import { shotHalves } from './visuals/generated.js';
import { existsSync, statSync, cpSync, renameSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { load, save, isBusy, checkConv, withProjectLock, showStoryboard, hasStudioEdits, compositionMtime, pickedPortrait } from './session.js';
import { EXPLAINERS_DIR, projectDir, addImages, validateImages } from './pipeline.js';
import { assertRuntime } from './hyperframesCli.js';
import { applyPlanEdit, PlanEditError } from './planEdit.js';
import { sceneBins, addVersion, setPick, picker, binKeys, BIN_KINDS, AssetBinError } from './assetBin.js';
import { regenerateAsset, uploadBackground, regenerable } from './regenerate.js';
import { newPortraits, portraitChoices, addPortraitChoices } from './portraits.js';
import { presenterFrame } from './planner.js';
import { videoQueue } from '../../services/videoQueue.js';
import { availableVisualKinds, visualOf } from './visuals/index.js';
import { stockCredit } from './visuals/stock.js';

export { isBusy };

const stageError = (msg) => Object.assign(new Error(msg), { code: 'STAGE' });
const mediaLibrary = (state) => (state.ctx?.images ?? []).map(({ id, name, kind, description, file, poster }) => ({ id, name, kind, description, file: kind === 'video' ? poster : file }));

/** Read-only view of a project (null when the conversation has none). Never creates files. */
export function readProject(convId) {
  const id = checkConv(convId);
  const dir = join(EXPLAINERS_DIR, id);
  if (!existsSync(join(dir, 'state.json'))) return null;
  const state = load(dir);
  const has = (f) => existsSync(join(dir, f));
  const mtime = (f) => (has(f) ? Math.round(statSync(join(dir, f)).mtimeMs) : 0);
  const o = state.opts ?? {};
  const plan = state.plan ?? null;
  return {
    convId: Number(convId), projectId: id, stage: state.stage, busy: isBusy(convId),
    title: plan?.title ?? String(state.brief ?? '').slice(0, 80), brief: state.brief ?? '',
    plan, slots: state.slots ?? null, critique: state.critique ?? null,
    animaticStale: !!state.animaticStale, handEdited: !!hasStudioEdits(dir, state), duplicatedFrom: state.duplicatedFrom ?? null,
    opts: { format: o.format, presenter: !!o.presenter, creative: !!o.creative, targetSeconds: o.targetSeconds, voice: o.voice ?? null },
    files: { animatic: has('animatic.mp4'), final: has('out.mp4') },
    fileTimes: { animatic: mtime('animatic.mp4'), final: mtime('out.mp4') }, // cache-busting for the player
    images: mediaLibrary(state),
    bins: plan ? sceneBins(state.assetBin, plan, dir, o.voice) : [],
    regenerable: plan ? plan.scenes.map((_, i) => regenerable(plan, i, { portraitFile: state.portraitFile })) : [],
    presenter: presenterView(state, dir),
    visualKinds: availableVisualKinds(),
    stockCredits: plan ? plan.scenes.map(s => (visualOf(s).kind === 'stock' ? stockCredit(dir, visualOf(s).spec) : null)) : [],
    // [left/only half, right half (split screens)] per scene — the file if it exists yet.
    ...Object.fromEntries(['generatedStills', 'generatedSplitStills'].map((key, k) => [key, plan ? plan.scenes.map(s => {
      if (visualOf(s).kind !== 'generated') return null;
      const half = shotHalves(visualOf(s).spec)[k];
      const f = half && stillFile(half, plan, state.portraitFile, state.seed);
      return f && has(f) ? f : null;
    }) : []])),
    updatedAt: statSync(join(dir, 'state.json')).mtimeMs,
  };
}

/** The presenter panel: frame, the portrait in use and the generated options. */
function presenterView(state, dir) {
  if (!state.plan?.presenter) return null;
  const p = presenterFrame(state.plan.presenter);
  const picked = pickedPortrait(state);
  const current = picked ?? (state.portraitFile && existsSync(join(dir, state.portraitFile)) ? state.portraitFile : null);
  return {
    description: p.description, gender: p.gender ?? null, frame: p.frame, mode: p.mode === 'always' ? 'always' : 'scenes',
    scenes: state.plan.scenes.filter(s => s.type === 'presenter').length, current, picked: !!picked, choices: portraitChoices(state, dir),
  };
}

// readProject() reports busy=true while the caller holds the lock; report the state after the change instead.
const view = (convId) => { const v = readProject(convId); return v && { ...v, busy: false }; };

/**
 * Asset-bin changes apply to the next render. On a finished video they
 * reopen the storyboard (like a chat revision) — unless that would throw
 * away hand edits made in HyperFrames Studio.
 */
function reopenForAssets(dir, state, what = 'media', { discardStudioEdits = false } = {}) {
  if (state.stage === 'storyboard') return;
  if (state.stage !== 'done') throw stageError(`${what} can be changed at the storyboard or after the render (this video is: ${state.stage})`);
  if (discardStudioEdits) state.handEdited = false; // the next render rebuilds the composition from the plan
  else if (hasStudioEdits(dir, state)) throw stageError('this video has hand edits from HyperFrames Studio, and this change would replace them. Use "Render my edits" to keep them, or "Duplicate to try changes" to experiment on a copy.');
  state.stage = 'storyboard';
}

/**
 * Apply a storyboard/style edit (planEdit.applyPlanEdit). On a finished video
 * it reopens the storyboard (like media changes); discardStudioEdits: true
 * allows that even over HyperFrames Studio hand edits. The animatic is marked
 * stale; rebuildStoryboard() renders a fresh one.
 */
export async function updateProjectPlan(convId, { discardStudioEdits = false, ...patch } = {}) {
  return withProjectLock(convId, async (dir, state) => {
    const plan = applyPlanEdit(state.plan, patch, { media: state.ctx?.images ?? [] }); // validate before reopening
    reopenForAssets(dir, state, 'the storyboard', { discardStudioEdits: discardStudioEdits === true });
    // A different presenter (e.g. switched to a woman) needs a new portrait.
    if (plan.presenter?.description !== state.plan.presenter?.description) state.portraitFile = null;
    state.plan = plan;
    state.animaticStale = true;
    save(dir, state);
    return view(convId);
  });
}

/**
 * Throw away HyperFrames Studio hand edits: the video goes back to the
 * storyboard and the next render rebuilds every scene from the plan.
 */
export async function discardStudioEdits(convId) {
  return withProjectLock(convId, async (dir, state) => {
    if (state.stage !== 'done') throw stageError(`only a finished video has Studio edits to discard (this video is: ${state.stage})`);
    state.handEdited = false;
    state.composedAt = compositionMtime(dir); // today's files are the baseline until the re-render overwrites them
    state.stage = 'storyboard';
    state.animaticStale = true;
    save(dir, state);
    return view(convId);
  });
}

/**
 * Send a finished video back to the storyboard (animatic + full render become
 * available again). Refused while it has Studio hand edits — discarding those
 * is a separate, explicit choice (discardStudioEdits).
 */
export async function reopenStoryboard(convId) {
  return withProjectLock(convId, async (dir, state) => {
    reopenForAssets(dir, state, 'the storyboard');
    state.animaticStale = true;
    save(dir, state);
    return view(convId);
  });
}

/** Rebuild the draft animatic from the current plan (ui as for handleExplainerTurn). */
export async function rebuildStoryboard(convId, ui) {
  return withProjectLock(convId, async (dir, state) => {
    if (state.stage !== 'storyboard') throw stageError(`a new animatic needs the storyboard stage (stage: ${state.stage})`);
    assertRuntime();
    projectDir(checkConv(convId)); // refresh gsap/fonts in the project
    await showStoryboard(dir, state, ui, (m) => ui.progress(m));
  });
}

const checkScene = (state, i, kind) => {
  if (!state.plan?.scenes[i]) throw new AssetBinError(`no scene ${Number(i) + 1}`);
  if (!BIN_KINDS.includes(kind)) throw new AssetBinError(`unknown media kind "${String(kind).slice(0, 20)}"`);
};

/**
 * Make a new version of scene i's background / presenter clip / voice take
 * (GPU work queued with the renders) and pick it. ui: {progress, say, userId}.
 */
export async function regenerateSceneAsset(convId, i, kind, ui, { queue = videoQueue, regenerate = regenerateAsset } = {}) {
  return withProjectLock(convId, async (dir, state) => {
    checkScene(state, i, kind);
    reopenForAssets(dir, state);
    const o = {
      voice: state.opts?.voice, portraitFile: state.portraitFile, ctx: state.ctx, pick: picker(state.assetBin, state.plan, dir),
      onProgress: (m) => ui.progress(m),
    };
    const v = kind === 'voice'
      ? await regenerate(dir, state.plan, i, kind, o) // VoxCPM2 service — no ComfyUI, so not queued
      : await queue.run({ label: `${state.plan.title} — scene ${i + 1} ${kind}`, userId: ui.userId, convId: Number(convId), onProgress: o.onProgress },
        (gpu) => regenerate(dir, state.plan, i, kind, { ...o, gpu }));
    addVersion(state.assetBin ??= {}, kind, v.key, v, { pick: true });
    state.animaticStale = true;
    save(dir, state);
    ui.say(`New ${kind === 'voice' ? 'voice take' : kind} for scene ${i + 1} is in its asset bin and picked — ${kind === 'background' ? 'rebuild the animatic to see it, or ' : ''}it's used in the next render.`);
    return view(convId);
  });
}

/** Pick a listed version for scene i (file null = back to automatic). */
export async function pickSceneAsset(convId, i, kind, file) {
  return withProjectLock(convId, async (dir, state) => {
    checkScene(state, i, kind);
    const key = binKeys(state.plan, i, state.opts?.voice)[kind];
    if (!key) throw new AssetBinError(`scene ${i + 1} has no ${kind}`);
    reopenForAssets(dir, state);
    setPick(state.assetBin ??= {}, kind, key, file);
    state.animaticStale = true;
    save(dir, state);
    return view(convId);
  });
}

/** An uploaded image ({name, dataUrl}) as scene i's background; picked. */
export async function uploadSceneBackground(convId, i, image) {
  return withProjectLock(convId, async (dir, state) => {
    checkScene(state, i, 'background');
    reopenForAssets(dir, state);
    const v = uploadBackground(dir, state.plan, i, image);
    addVersion(state.assetBin ??= {}, 'background', v.key, v, { pick: true });
    state.animaticStale = true;
    save(dir, state);
    return view(convId);
  });
}

/** Add images to the project's media library (classified by the vision model, as in chat). */
export async function addProjectImages(convId, images, ui) {
  const { list, error } = validateImages(images);
  if (error || !list.length) throw new PlanEditError(error ?? 'no images');
  return withProjectLock(convId, async (dir, state) => {
    if (state.stage === 'rendering') throw stageError('the full render is running — add images when it finishes');
    if (!state.ctx) throw stageError('the brief is still being read — try again in a moment');
    ui.progress(`Looking at ${list.length} new image(s)…`);
    state.ctx.images = [...state.ctx.images, ...await addImages(dir, list, state.ctx.images)];
    save(dir, state);
    ui.say(`Added ${list.length} image(s) to this video's media: ${state.ctx.images.slice(-list.length).map(m => `${m.name} (${m.kind})`).join(', ')}. Pick one on a scene in the Video Studio, or ask for it here (e.g. "show my new screenshot in scene 3").`);
    return view(convId);
  });
}

/** Ignore / un-ignore one frame-check note (hidden from the list; nothing else changes). */
export async function setCritiqueIgnored(convId, scene, index, ignored) {
  return withProjectLock(convId, async (dir, state) => {
    const issue = state.critique?.findings?.find(f => f.scene === scene)?.issues?.[index];
    if (!issue) throw new AssetBinError('no such frame-check note');
    issue.ignored = !!ignored;
    save(dir, state);
    return view(convId);
  });
}

/** The frame-check note, for the "fix" action (sent as a revision message). */
export function critiqueIssue(project, scene, index) {
  return project.critique?.findings?.find(f => f.scene === scene)?.issues?.[index] ?? null;
}

const SKIP_COPY = new Set(['.work', '.capture', 'out.mp4', 'state.json']);

/**
 * Copy a project into another conversation (variants). The copy starts at
 * the storyboard with the same plan, media and presenter seed; the final
 * video and Studio hand edits are not copied.
 */
export async function duplicateProject(convId, newConvId) {
  const target = join(EXPLAINERS_DIR, checkConv(newConvId));
  if (existsSync(target)) throw new Error('target project already exists');
  return withProjectLock(convId, async (dir, state) => {
    cpSync(dir, target, { recursive: true, filter: (src) => !SKIP_COPY.has(src.slice(dir.length + 1)) });
    const copy = structuredClone(state);
    for (const k of ['handEdited', 'composedAt', 'lastEdit', 'renders']) delete copy[k];
    if (copy.plan) {
      copy.stage = 'storyboard';
      copy.plan.title = `${copy.plan.title} (copy)`.slice(0, 120);
      copy.animaticStale = !existsSync(join(target, 'animatic.mp4'));
    }
    copy.duplicatedFrom = Number(convId);
    save(target, copy);
    return view(newConvId);
  });
}

/** Move a project to data/explainers/.trash/ (the conversation and its chat history stay). */
export async function trashProject(convId) {
  return withProjectLock(convId, async (dir, state) => {
    if (state.stage === 'rendering') throw stageError('the full render is running — delete it when it finishes');
    const trash = join(EXPLAINERS_DIR, '.trash');
    mkdirSync(trash, { recursive: true });
    renameSync(dir, join(trash, `${checkConv(convId)}-${Date.now()}`));
    return { trashed: Number(convId) };
  });
}

/** Generate presenter portrait options (Krea 2, queued with the renders); they're listed, not picked. */
export async function generatePortraitOptions(convId, ui, { queue = videoQueue, make = newPortraits } = {}) {
  return withProjectLock(convId, async (dir, state) => {
    if (!state.plan?.presenter) throw new AssetBinError('this video has no presenter');
    if (state.stage === 'rendering') throw stageError('the full render is running — try again when it finishes');
    const plan = { ...state.plan, presenter: presenterFrame(state.plan.presenter) };
    const files = await queue.run({ label: `${plan.title} — presenter portraits`, userId: ui.userId, convId: Number(convId), onProgress: (m) => ui.progress(m) },
      (gpu) => make(dir, plan, { gpu, onProgress: (m) => ui.progress(m) }));
    state.plan.presenter = plan.presenter; // the frame request moves out of the description (see presenterFrame)
    addPortraitChoices(state, files);
    save(dir, state);
    ui.say(`${files.length} presenter portrait options are ready — pick one on the Video page (Presenter panel). It's used for every presenter clip in the next render.`);
    return view(convId);
  });
}

/** Use one of the listed portraits for every presenter clip (next render). */
export async function pickPortrait(convId, file) {
  return withProjectLock(convId, async (dir, state) => {
    if (!state.plan?.presenter) throw new AssetBinError('this video has no presenter');
    state.plan.presenter = presenterFrame(state.plan.presenter);
    if (!portraitChoices(state, dir).includes(file)) throw new AssetBinError('that portrait is not one of this video\'s options');
    reopenForAssets(dir, state, 'the presenter');
    state.portraitPick = { file, description: state.plan.presenter.description };
    state.portraitFile = file;
    state.animaticStale = true;
    save(dir, state);
    return view(convId);
  });
}
