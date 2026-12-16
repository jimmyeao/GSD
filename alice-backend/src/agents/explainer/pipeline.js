/**
 * Explainer / product-promo video pipeline (HyperFrames + Alice's local models).
 *
 * Stages (each reusable; session.js drives them conversationally, the REST
 * one-shot runs them back to back):
 *   prepareContext  fetch the brief's links + classify attached images      [no GPU]
 *   (planner.js)    questions → plan → revisions                             [LLM up]
 *   makeAnimatic    draft render: real voice + layouts + attached media,
 *                   placeholders for presenter/backgrounds — ~1 min, no GPU
 *   produceVideo    voice → one ComfyUI session on this box (portrait, backgrounds,
 *                   ID-LoRA presenter clips, music, sfx) → whisper-timed
 *                   captions → compose → check → render                    [LLM stopped during ComfyUI]
 *
 * Project dirs live under data/explainers/<id>/ (plan.json, assets.json,
 * index.html, compositions/, assets/, out.mp4) so a result can be
 * re-rendered (recomposeExplainer) or opened in HyperFrames Studio. Asset
 * files are content-hashed (assets.js), so re-runs reuse unchanged media.
 */

import { mkdirSync, copyFileSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join, dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from '../../config.js';
import { videoQueue } from '../../services/videoQueue.js';
import { LLMUnavailableError, complete } from '../llmClient.js';
import { planExplainer, presenterFrame, applyPresenterMode } from './planner.js';
import { voicePhase, comfyPhase, presenterPhase, worldImageFile } from './assets.js';
import { adaptsCatalog } from './director.js';
import { focusPhase } from './focus.js';
import { captureSite, harvestCapture } from './capture.js';
import { layoutTimeline, buildIndexHtml, alignScriptWords, safeArea } from './timeline.js';
import { buildSceneHtml, runVisualPhase, migratePlan, visualScripts, phaseKinds } from './visuals/index.js';
import { writeScenes } from './sceneWriter.js';
import { critiqueVideo, critiqueActions, critiqueMode } from './critique.js';
import { researchBrief, describeImages, extractUrls } from './research.js';
import { resolveStyle, FONT_FILES } from './styles.js';
import { assertRuntime, checkProject, renderProject, transcribe, GSAP_JS } from './hyperframesCli.js';

// Bundled fonts (styles.FONT_FILES) copied into every project.
const FONT_DIR = fileURLToPath(new URL('../../../data/fonts/', import.meta.url));
// Page scripts for visual kinds (three.js bundle — scripts/build-three-vendor.mjs).
const VENDOR_DIR = fileURLToPath(new URL('../../../data/vendor/', import.meta.url));
const VENDOR_SCRIPTS = ['three.hf.min.js'];

export const EXPLAINERS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'data', 'explainers');
const LLM_WAIT_MS = 8 * 60_000; // vllm-laguna cold restart after a ComfyUI session
const MAX_IMAGES = 8;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const IMAGE_MIME = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

/** Ask ComfyUI to drop its cached models (keeps running; the next job reloads what it needs). Never throws. */
export async function freeComfyModels(endpoint, fetchFn = fetch) {
  try {
    await fetchFn(`${endpoint}/free`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ unload_models: true, free_memory: true }), signal: AbortSignal.timeout(30_000) });
  } catch { /* not running = nothing cached */ }
}

/** LLM used for planning/revisions/scene HTML. Overridable for model A/B tests. */
export function explainerLLM() {
  return { endpoint: config.models.coder.endpoint, model: process.env.EXPLAINER_LLM_MODEL || config.models.coder.model };
}

/**
 * Run an LLM-dependent step, waiting out the window where vllm-laguna is
 * stopped/restarting around ComfyUI work.
 */
export async function withLLM(fn, { onProgress = () => {}, waitMs = LLM_WAIT_MS, pollMs = 15_000 } = {}) {
  const deadline = Date.now() + waitMs;
  let announced = false;
  for (;;) {
    try {
      return await fn();
    } catch (err) {
      const transient = err instanceof LLMUnavailableError || /LLM API (5\d\d|404)/.test(err.message);
      if (!transient || Date.now() > deadline) throw err;
      if (!announced) { onProgress('Waiting for the LLM to come back up…'); announced = true; }
      await sleep(pollMs);
    }
  }
}

/** Attached images: [{name, dataUrl}] of png/jpeg/webp/gif, ≤ MAX_IMAGES, ≤ 10MB each. */
export function validateImages(images) {
  if (images === undefined || images === null) return { list: [] };
  if (!Array.isArray(images)) return { error: 'images must be an array of {name, dataUrl}' };
  if (images.length > MAX_IMAGES) return { error: `at most ${MAX_IMAGES} images` };
  const list = [];
  for (const img of images) {
    const m = /^data:(image\/[a-z]+);base64,/.exec(img?.dataUrl ?? '');
    if (!m || !IMAGE_MIME[m[1]] || typeof img.name !== 'string') return { error: 'each image must be {name, dataUrl} with a png/jpeg/webp/gif data URL' };
    if (img.dataUrl.length * 0.75 > MAX_IMAGE_BYTES) return { error: `image ${img.name} is over 10MB` };
    list.push({ name: img.name.replace(/[^\w.\- ]+/g, '_').slice(0, 80), dataUrl: img.dataUrl });
  }
  return { list };
}

/**
 * Validate + default explainer options from an untrusted caller (REST body
 * or chat socket payload). Returns { opts } or { error }.
 */
export function validateExplainerOptions(raw = {}) {
  const { brief, format = 'explainer', presenter = true, maxPresenterScenes = 2, targetSeconds = 45, creative = false, voice } = raw;
  if (!brief || typeof brief !== 'string' || brief.trim().length < 10) return { error: 'brief (string, at least 10 characters) is required' };
  if (!['explainer', 'promo', 'film'].includes(format)) return { error: 'format must be "explainer", "promo" or "film"' };
  const maxP = Number(maxPresenterScenes);
  if (!Number.isInteger(maxP) || maxP < 0 || maxP > 3) return { error: 'maxPresenterScenes must be an integer 0-3' };
  const target = Number(targetSeconds);
  if (!Number.isFinite(target) || target < 15 || target > 120) return { error: 'targetSeconds must be between 15 and 120' };
  if (voice !== undefined && voice !== null && voice !== '' && !/^[a-z]{2}_[a-z]+$/.test(voice)) return { error: 'voice must be a Kokoro voice id, e.g. bf_alice' };
  const images = validateImages(raw.images);
  if (images.error) return { error: images.error };
  return { opts: { brief: brief.trim().slice(0, 4000), format, presenter: !!presenter, maxPresenterScenes: maxP, targetSeconds: target, creative: !!creative, voice: voice || undefined, images: images.list } };
}

export function projectDir(id) {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(String(id))) throw new Error('invalid project id');
  const dir = resolve(EXPLAINERS_DIR, id);
  if (!dir.startsWith(resolve(EXPLAINERS_DIR) + sep)) throw new Error('invalid project path');
  mkdirSync(join(dir, 'assets'), { recursive: true });
  mkdirSync(join(dir, 'compositions'), { recursive: true });
  mkdirSync(join(dir, '.work'), { recursive: true });
  copyFileSync(GSAP_JS, join(dir, 'assets/gsap.min.js'));
  mkdirSync(join(dir, 'assets/fonts'), { recursive: true });
  for (const { file } of Object.values(FONT_FILES).flat()) {
    if (existsSync(join(FONT_DIR, file))) copyFileSync(join(FONT_DIR, file), join(dir, 'assets/fonts', file));
  }
  for (const file of VENDOR_SCRIPTS) {
    if (existsSync(join(VENDOR_DIR, file))) copyFileSync(join(VENDOR_DIR, file), join(dir, 'assets', file));
  }
  return dir;
}

/**
 * Save attachments into the project and classify them (logo/screenshot/photo).
 * @param {object[]} existing  previously-added images (ids continue from them)
 */
export async function addImages(dir, images, existing = []) {
  const saved = images.map((img, k) => {
    const id = `img${existing.length + k + 1}`;
    const mime = /^data:(image\/[a-z]+);/.exec(img.dataUrl)[1];
    const file = `assets/media-${id}.${IMAGE_MIME[mime]}`;
    writeFileSync(join(dir, file), Buffer.from(img.dataUrl.split(',')[1], 'base64'));
    return { id, name: img.name, dataUrl: img.dataUrl, file };
  });
  const vision = { endpoint: config.models.vision.endpoint, model: config.models.vision.model, apiKey: config.llmGatewayKey };
  const described = await describeImages(saved, vision);
  return saved.map((img, k) => ({ id: img.id, name: img.name, file: img.file, kind: described[k].kind, description: described[k].description }));
}

/**
 * Everything the planner should know beyond the brief itself.
 * @returns {Promise<{brief, sourceText, sources, images}>}
 */
export async function prepareContext(dir, { brief, images = [] }, onProgress = () => {}) {
  const ctx = { brief, sourceText: '', sources: [], images: [] };
  const research = await researchBrief(brief);
  if (research.sources.length) onProgress(`Read ${research.sources.length} page(s): ${research.sources.join(', ')}`);
  for (const e of research.errors) onProgress(`⚠ ${e}`);
  ctx.sourceText = research.text;
  ctx.sources = research.sources;
  if (images.length) {
    onProgress(`Looking at ${images.length} attached image(s)…`);
    ctx.images = await addImages(dir, images);
  }
  const url = research.sources.length ? extractUrls(brief)[0] : null;
  if (url) await addSiteCapture(dir, ctx, url, onProgress);
  return ctx;
}

const MAX_MEDIA = 12;

/** Product images, logo, brand tokens and demo-video clips from the public site. Best-effort. */
async function addSiteCapture(dir, ctx, url, onProgress) {
  try {
    onProgress(`Capturing ${url} (screens, brand, demo videos)…`);
    await captureSite(url, join(dir, '.capture'));
    const site = await harvestCapture(join(dir, '.capture'), dir);
    const room = Math.max(0, MAX_MEDIA - ctx.images.length);
    // Uploads come first; the site only adds a logo if none was attached.
    const hasLogo = ctx.images.some(i => i.kind === 'logo');
    const added = (await addImages(dir, site.images.slice(0, room), ctx.images)).filter(i => !(hasLogo && i.kind === 'logo'));
    ctx.images.push(...added);
    const clips = site.clips.slice(0, Math.max(0, MAX_MEDIA - ctx.images.length));
    const vision = { endpoint: config.models.vision.endpoint, model: config.models.vision.model, apiKey: config.llmGatewayKey };
    const described = await describeImages(clips.map((c, k) => ({
      id: `vid${k + 1}`, name: c.name, dataUrl: `data:image/png;base64,${readFileSync(join(dir, c.poster)).toString('base64')}`,
    })), vision);
    clips.forEach((c, k) => ctx.images.push({
      id: `vid${k + 1}`, name: c.name, kind: 'video', file: c.file, start: c.start, end: c.end, videoDuration: c.videoDuration, poster: c.poster, endFrame: c.endFrame,
      description: `real footage (${(c.end - c.start).toFixed(1)}s) of ${described[k].description || c.context || 'the product'}`,
    }));
    ctx.brand = site.brand;
    onProgress(`Captured the site: ${added.length} image(s), ${clips.length} demo-video clip(s)${site.brand?.accent ? `, brand colour ${site.brand.accent}` : ''}`);
  } catch (err) {
    onProgress(`⚠ site capture skipped (${err.message.slice(0, 120)})`);
  }
}

/** Older saved plans → the current shape (visual kinds, presenter frame and mode). */
export function preparePlan(plan) {
  migratePlan(plan);
  if (plan.presenter) plan.presenter = presenterFrame(plan.presenter);
  return applyPresenterMode(plan);
}

const logoOf = (ctx) => ctx.images?.find(i => i.kind === 'logo')?.file;

function writeComposition(dir, plan, assets, { musicFile, portraitFile, logoFile, worldFile, onWarning }) {
  const slots = layoutTimeline(plan.scenes, assets);
  const style = resolveStyle(plan);
  // Project metadata HyperFrames Studio shows (name) and uses (asset paths).
  writeFileSync(join(dir, 'meta.json'), JSON.stringify({ id: dir.split('/').pop(), name: plan.title }, null, 2));
  if (!existsSync(join(dir, 'hyperframes.json'))) {
    writeFileSync(join(dir, 'hyperframes.json'), JSON.stringify({ paths: { blocks: 'compositions', components: 'compositions/components', assets: 'assets' }, media: { autoProxy: true } }, null, 2));
  }
  writeFileSync(join(dir, 'index.html'), buildIndexHtml(plan, assets, { musicFile, portraitFile, logoFile, worldFile, scripts: visualScripts(plan) }));
  plan.scenes.forEach((_, i) => writeTemplateScene(dir, plan, assets, slots, i, { style, logoFile, onWarning }));
  return slots;
}

/** Write scene i's graphics from its visual kind (layout library by default). */
function writeTemplateScene(dir, plan, assets, slots, i, { style = resolveStyle(plan), logoFile, onWarning } = {}) {
  const scene = plan.scenes[i];
  writeFileSync(join(dir, 'compositions', `scene-${i}.html`), buildSceneHtml(`scene-${i}`, scene, {
    style, palette: plan.palette, font: plan.font, duration: slots[i].duration, words: assets[i].words ?? [],
    mediaFile: assets[i].mediaFile, mediaSize: assets[i].mediaSize, mediaFocus: assets[i].mediaFocus, mediaVideo: assets[i].mediaVideo,
    logoFile: (scene.type === 'title' || scene.type === 'outro') ? logoFile : undefined,
    canvas: safeArea(scene, plan), visualAsset: assets[i].visual,
  }, { onWarning }));
}

/**
 * Frame check of the LLM-written (creative) scenes on a quick draft render:
 * a scene with a "fix" finding goes back to its template. Mutates `scenes`.
 * (render/critique are injectable for tests.)
 * @returns {Promise<object[]>} findings (for report.json)
 */
export async function critiqueCreativeScenes(dir, plan, assets, slots, scenes, { logoFile, warnings, onProgress = () => {}, render = renderProject, critique = critiqueVideo }) {
  const only = scenes.filter(s => s.source === 'llm').map(s => s.index);
  if (!only.length || critiqueMode() !== 'on') return [];
  try {
    onProgress('Draft render for the frame check…');
    const draft = await render(dir, join(dir, '.work', 'precheck.mp4'), { quality: 'draft', fps: 12 });
    const crit = await critique(draft, plan, slots, { dir, only, palette: resolveStyle(plan).palette, onProgress });
    const { revert } = critiqueActions(crit.findings, scenes);
    for (const i of revert) {
      const issue = crit.findings.find(f => f.scene === i).issues.find(x => x.severity === 'fix' && x.confirmed);
      writeTemplateScene(dir, plan, assets, slots, i, { logoFile, onWarning: (w) => warnings.push(w) });
      scenes[i] = { ...scenes[i], source: 'layout', critique: issue.detail };
      warnings.push(`scene ${i + 1}: frame check — ${issue.detail}; standard layout used`);
    }
    warnings.push(...crit.warnings);
    return crit.findings;
  } catch (err) {
    warnings.push(`frame check skipped: ${err.message}`);
    return [];
  }
}

/**
 * Draft animatic for storyboard review: Kokoro voice, real layouts, attached
 * screenshots/logo, placeholders for presenter clips + AI backgrounds. No GPU.
 * @returns {Promise<{file, slots, assets, voice, engine}>}
 */
export async function makeAnimatic(dir, plan, ctx, { voice, portraitFile, pick = () => null, seed, queue = videoQueue, userId, convId } = {}, onProgress = () => {}) {
  preparePlan(plan);
  const { assets, voice: chosen, engine } = await voicePhase(dir, plan, { voice, images: ctx.images, onProgress, pick });
  await focusPhase(dir, plan, assets, { onProgress });
  for (const [i, scene] of plan.scenes.entries()) {
    const a = assets[i];
    if (scene.type === 'presenter') { a.clipDur = a.clipSeconds; a.voiceFile = a.ttsFile; a.voiceDur = a.ttsDur; }
    if (a.ttsDur) a.words = alignScriptWords(scene.speech, [], a.ttsDur);
    // A background picked/uploaded for this scene in the Studio shows over the world.
    if (!a.mediaFile) { const bg = pick('background', i); if (bg) a.imageFile = bg; }
  }
  // The world image shows in the draft once a render has made it.
  const world = worldImageFile(plan);
  // CPU-made visuals appear in the animatic; GPU ones render as placeholders.
  const durations = layoutTimeline(plan.scenes, assets).map(s => s.duration);
  for (const w of await runVisualPhase('cpu', dir, plan, assets, { onProgress, images: ctx.images, durations })) onProgress(`⚠ ${w}`);
  // Generated footage: its stills are made now (one short GPU window — the LLM
  // pauses for it), so the look is approved before the long render.
  if (phaseKinds(plan, 'gpu').includes('generated')) {
    const stills = await queue.run({ label: `${plan.title} (storyboard stills)`, userId, convId, onProgress }, (gpu) =>
      storyboardStills(dir, plan, assets, { gpu, images: ctx.images, durations, portraitFile, seed, onProgress }));
    portraitFile = stills.portraitFile ?? portraitFile;
  }
  const slots = writeComposition(dir, plan, assets, { portraitFile, logoFile: logoOf(ctx), worldFile: world && existsSync(join(dir, world)) ? world : null, onWarning: (w) => onProgress(`⚠ ${w}`) });
  onProgress('Rendering storyboard animatic…');
  const file = await renderProject(dir, join(dir, 'animatic.mp4'), { quality: 'draft', fps: 24 });
  return { file, slots, assets, voice: chosen, engine, portraitFile };
}

/** The storyboard's GPU window: only the generated-footage stills (and the cast portrait they need). */
async function storyboardStills(dir, plan, assets, { gpu, images, durations, portraitFile, seed, onProgress }) {
  const only = { ...plan, scenes: plan.scenes.map(s => (s.visual?.kind === 'generated' ? s : { ...s, visual: { kind: 'layout', spec: {} } })) };
  const warnings = await gpu.comfy(async (ensureLocal) => {
    let ready = null;
    const ensureGpu = () => (ready ??= (async () => {
      onProgress('Pausing the LLM while the shots\' stills are made…');
      await ensureLocal();
    })());
    return runVisualPhase('gpu', dir, only, assets, { onProgress, images, durations, ensureGpu, stage: 'storyboard', portraitFile, seed });
  });
  for (const w of warnings) onProgress(`⚠ ${w}`);
  // A still that failed demoted its scene in the copy — carry that over.
  only.scenes.forEach((s, i) => { if (s.visual?.rejected) plan.scenes[i].visual = s.visual; });
  return { portraitFile: assets.find(a => a.visual?.portraitFile)?.visual.portraitFile ?? null };
}

/**
 * Full render of an approved plan, through the process-wide render queue
 * (services/videoQueue.js) so concurrent renders share one ComfyUI session.
 * @param {object} o  { voice, seed, creative, pick (assetBin.picker), portraitFile (picked portrait), userId, convId (queue status), queue }
 * @returns {Promise<{file, warnings, scenes, portraitFile, assets, voice, engine}>}
 */
export async function produceVideo(dir, plan, ctx, o = {}, onProgress = () => {}) {
  const queue = o.queue ?? videoQueue;
  return queue.run({ label: plan.title, userId: o.userId, convId: o.convId, onProgress }, (gpu) => renderVideo(dir, plan, ctx, { ...o, gpu }, onProgress));
}

async function renderVideo(dir, plan, ctx, { voice, seed, creative = false, gpu, pick = () => null, portraitFile = null }, onProgress) {
  preparePlan(plan);
  const { assets, voiceRefFile, voice: chosen, engine } = await voicePhase(dir, plan, { voice, images: ctx.images, onProgress, pick });
  // Before ComfyUI starts: the vision model needs ~15 GB (cached after the animatic).
  await focusPhase(dir, plan, assets, { onProgress });

  // Media — timeline length is known up front (presenter clips are sized
  // from their Kokoro reads), so the music bed can be generated to length.
  const estimate = layoutTimeline(plan.scenes, assets.map(a => ({ ...a, clipDur: a.clipSeconds })));
  const musicSeconds = estimate.at(-1).start + estimate.at(-1).duration;
  // Everything renders on this box (DGX Spark): presenter clips run in the
  // same ComfyUI session as the images and music, in the render queue's GPU window.
  let durations;
  const media = await gpu.comfy(async (ensureLocal) => {
    const m = await comfyPhase(dir, plan, assets, {
      endpoint: config.models.comfyui.endpoint, ensureLocal, voiceRefFile, musicSeconds, seed, onProgress, pick, presenters: true, portraitFile,
    });
    // GPU visual kinds (Blender clips, Hunyuan3D models) run in this same slot,
    // where the LLM is paused: vLLM died with a CUDA illegal-memory-access while
    // a Blender render shared the GPU with live inference (2026-12-02), so they
    // must never overlap. A kind calls ensureGpu() only before real GPU work —
    // fully cached clips never pause the LLM. Scene lengths are final now.
    durations = layoutTimeline(plan.scenes, assets).map(s => s.duration);
    let ready = null;
    const ensureGpu = () => (ready ??= (async () => {
      onProgress('Pausing the LLM while footage / 3D clips render on the GPU…');
      await ensureLocal();
      await freeComfyModels(config.models.comfyui.endpoint); // their memory goes to Blender / Hunyuan3D
    })());
    m.warnings.push(...await runVisualPhase('gpu', dir, plan, assets, { onProgress, images: ctx.images, durations, ensureGpu, stage: 'render', portraitFile: m.portraitFile ?? portraitFile, seed }));
    return m;
  });
  media.warnings.push(...await runVisualPhase('cpu', dir, plan, assets, { onProgress, images: ctx.images, durations }));

  // Captions (CPU, while the LLM restarts): script words, whisper timing.
  onProgress('Timing captions…');
  for (const [i, a] of assets.entries()) {
    const spoken = a.clipFile ?? a.voiceFile;
    if (!spoken) continue;
    const work = join(dir, '.work', `tr-${i}`);
    mkdirSync(work, { recursive: true });
    const name = spoken.split('/').pop();
    copyFileSync(join(dir, spoken), join(work, name));
    a.words = alignScriptWords(plan.scenes[i].speech, await transcribe(work, name), a.clipDur ?? a.voiceDur);
  }

  writeFileSync(join(dir, 'plan.json'), JSON.stringify(plan, null, 2));
  writeFileSync(join(dir, 'assets.json'), JSON.stringify({ assets, musicFile: media.musicFile, logoFile: logoOf(ctx), worldFile: media.worldFile }, null, 2));
  const slots = writeComposition(dir, plan, assets, { musicFile: media.musicFile, logoFile: logoOf(ctx), worldFile: media.worldFile, onWarning: (w) => media.warnings.push(w) });
  let scenes = plan.scenes.map((_, i) => ({ index: i, source: 'layout', rounds: 0 }));
  let critique = [];
  // Qwen writes a scene's graphics in creative mode, or when the director gave
  // it a catalogue component to adapt (only real source can make those).
  const written = plan.scenes.map((s, i) => creative || adaptsCatalog(s)).map((w, i) => (w ? i : -1)).filter(i => i >= 0);
  if (written.length) {
    // ComfyUI just finished, so vllm-laguna is still restarting — wait for a
    // real answer first, or every scene's first attempt fails at once.
    onProgress('Waiting for the LLM to write scene graphics…');
    await withLLM(async () => {
      const llm = explainerLLM();
      await complete(llm.endpoint, llm.model, [{ role: 'user', content: 'Reply with OK.' }], { numPredict: 200, signal: AbortSignal.timeout(60_000) });
    }, { onProgress });
    const logoFile = logoOf(ctx);
    const sceneInfo = slots.map((s, i) => ({
      duration: s.duration, words: assets[i].words ?? [], mediaFile: assets[i].mediaFile, mediaSize: assets[i].mediaSize, mediaFocus: assets[i].mediaFocus, mediaVideo: assets[i].mediaVideo,
      logoFile: (plan.scenes[i].type === 'title' || plan.scenes[i].type === 'outro') ? logoFile : undefined,
      visualAsset: assets[i].visual, canvas: safeArea(plan.scenes[i], plan),
    }));
    scenes = await withLLM(() => writeScenes(dir, plan, sceneInfo, { llm: explainerLLM(), check: checkProject, slots, onProgress, only: written }), { onProgress });
    scenes = scenes.map(s => ({ ...s, source: s.source === 'fallback' ? 'layout' : 'llm' }));
    critique = await critiqueCreativeScenes(dir, plan, assets, slots, scenes, { logoFile, warnings: media.warnings, onProgress });
  }

  onProgress('Checking composition…');
  const final = await checkProject(dir);
  if (!final.ok) media.warnings.push(`check: ${final.findings.map(f => f.code).join(', ')}`);
  onProgress('Rendering video…');
  const file = await renderProject(dir, join(dir, 'out.mp4'));
  writeFileSync(join(dir, 'report.json'), JSON.stringify({ scenes, warnings: media.warnings, check: final.findings, critique }, null, 2));
  return { file, warnings: media.warnings, scenes, portraitFile: media.portraitFile, assets, voice: chosen, engine };
}

/**
 * REST one-shot (no storyboard round-trip): context → plan → full render.
 * @returns {Promise<{file, dir, plan, warnings, scenes}>}
 */
export async function runExplainerPipeline(id, opts, onProgress = () => {}) {
  assertRuntime();
  const dir = projectDir(id);
  const ctx = await prepareContext(dir, opts, onProgress);
  onProgress('Planning scenes…');
  const plan = await withLLM(() => planExplainer(explainerLLM(), { ...opts, ...ctx }), { onProgress });
  writeFileSync(join(dir, 'plan.json'), JSON.stringify(plan, null, 2));
  onProgress(`Plan: "${plan.title}" — ${plan.scenes.length} scenes (${plan.scenes.map(s => s.type).join(', ')})`);
  const seed = Math.floor(Math.random() * 2 ** 31);
  const out = await produceVideo(dir, plan, ctx, { voice: opts.voice, seed, creative: opts.creative }, onProgress);
  return { ...out, dir, plan };
}

/**
 * Re-compose and re-render an existing project from its saved plan.json +
 * assets.json — no media regeneration. Useful after layout/timeline fixes
 * or hand-edits to plan.json (headlines, bullets, layouts, palette).
 */
export async function recomposeExplainer(id, onProgress = () => {}) {
  const dir = projectDir(id);
  const plan = migratePlan(JSON.parse(readFileSync(join(dir, 'plan.json'), 'utf8')));
  if (plan.presenter) plan.presenter = presenterFrame(plan.presenter);
  // (No presenter mode here: recomposing can't make presenter clips.)
  const { assets, musicFile, logoFile, worldFile } = JSON.parse(readFileSync(join(dir, 'assets.json'), 'utf8'));
  const usable = (f) => (f && existsSync(join(dir, f)) ? f : undefined);
  writeComposition(dir, plan, assets, { musicFile, logoFile: usable(logoFile), worldFile: usable(worldFile) });
  onProgress('Rendering video…');
  return renderProject(dir, join(dir, 'out.mp4'));
}
