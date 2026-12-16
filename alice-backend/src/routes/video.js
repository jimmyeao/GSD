/**
 * Video Studio API (docs/video-studio-plan.md, Phase 3), mounted at /video
 * (browser: /api/video — NGINX strips /api).
 *
 * A richer view over the explainer chat sessions: a project IS a
 * conversation's explainer session (data/explainers/conv-<id>). Reads come
 * from session.readProject; edits go through session.updateProjectPlan;
 * revise / render / new project run the same chat turn the user could type
 * (services/explainerRunner.startStudioAction, saved to the conversation),
 * with progress pushed over Socket.IO (`video:progress`, `video:done`).
 *
 * Also: per-scene asset bin (regenerate / pick / upload — projectOps +
 * regenerate.js; GPU work goes through services/videoQueue.js), media
 * library uploads, frame-check fix/ignore, duplicate, delete (to trash),
 * and the render queue status / cancel.
 *
 * Every /projects/:id route checks the conversation belongs to the caller;
 * ids are digits only, media names are a fixed allow-list and asset names a
 * fixed pattern served with sendFile's `root`, so no request value can reach
 * outside the project.
 */

import { Router } from 'express';
import { join } from 'node:path';
import { expressAuth } from '../auth.js';
import { stmts } from '../db.js';
import * as projectOps from '../agents/explainer/projectOps.js';
import { validateExplainerOptions, validateImages, EXPLAINERS_DIR } from '../agents/explainer/pipeline.js';
import { studioLink } from '../agents/explainer/studio.js';
import { STYLES, STYLE_IDS, resolveStyle } from '../agents/explainer/styles.js';
import { loadThemes, normalizeTheme } from '../agents/explainer/themes.js';
import { PlanEditError } from '../agents/explainer/planEdit.js';
import { AssetBinError } from '../agents/explainer/assetBin.js';
import { RegenerateError } from '../agents/explainer/regenerate.js';
import { startStudioAction } from '../services/explainerRunner.js';
import { videoQueue } from '../services/videoQueue.js';

const ID = /^\d{1,12}$/;
const MEDIA = { animatic: 'animatic.mp4', final: 'out.mp4' };
const MAX_MESSAGE = 2000;
const ASSET = /^[a-z]+-[A-Za-z0-9-]{1,60}\.(png|jpe?g|webp|gif|mp4|wav|flac)$/;
const KINDS = ['background', 'presenter', 'voice'];
const CHECK_LABEL = { clipped: 'something is cut off', overlap: 'elements overlap', contrast: 'text is hard to read', empty: 'the frame looks empty', crowded: 'the frame is crowded', offbrand: 'it looks off-brand' };

/** Style presets + theme data for the style picker. */
export function styleCatalog() {
  const t = loadThemes();
  return {
    styles: STYLE_IDS.map(id => {
      const p = STYLES[id];
      return { id, label: p.label, mode: p.mode, description: p.description, colors: p.colors, accent: p.accentFallback, font: { display: p.font.display, body: p.font.body }, fontLocked: !!p.font.locked };
    }),
    palettes: t.palettes.map(p => ({ id: p.id, label: p.label, note: p.note, colors: p.colors })),
    fonts: t.fonts.map(f => ({ id: f.id, label: f.label, display: f.display, body: f.body, mood: f.mood })),
  };
}

/** What a style + theme + accent resolves to (the picker's live preview). */
export function stylePreview({ style, palette, fonts, accent }) {
  const theme = normalizeTheme({ palette, fonts }) ?? undefined;
  const st = resolveStyle({ style, theme, palette: /^#[0-9a-f]{6}$/i.test(accent ?? '') ? { accent } : {} });
  return { style: st.id, palette: st.palette, font: { display: st.font.display, body: st.font.body }, card: st.card, theme: theme ?? null };
}

const summary = (p) => ({
  convId: p.convId, title: p.title, stage: p.stage, busy: p.busy, updatedAt: p.updatedAt,
  style: p.plan?.style ?? null, theme: p.plan?.theme ?? null, scenes: p.plan?.scenes.length ?? 0,
  duration: p.slots?.length ? Math.round(p.slots.at(-1).start + p.slots.at(-1).duration) : null,
  files: p.files, animaticStale: p.animaticStale,
});

/** Project view + URLs for its videos and asset files (assets/x.png → …/asset/x.png). */
const withMedia = (p) => {
  const url = (file) => (file ? `/api/video/projects/${p.convId}/asset/${encodeURIComponent(file.replace(/^assets\//, ''))}` : null);
  return {
    ...p,
    media: Object.fromEntries(Object.entries(MEDIA).filter(([k]) => p.files[k]).map(([k]) => [k, `/api/video/projects/${p.convId}/media/${k}${p.fileTimes?.[k] ? `?v=${p.fileTimes[k]}` : ''}`])),
    images: (p.images ?? []).map(m => ({ ...m, url: url(m.file) })),
    generatedStills: (p.generatedStills ?? []).map(url),
    generatedSplitStills: (p.generatedSplitStills ?? []).map(url),
    presenter: p.presenter && { ...p.presenter, currentUrl: url(p.presenter.current), choices: (p.presenter.choices ?? []).map(file => ({ file, url: url(file) })) },
    bins: (p.bins ?? []).map(b => Object.fromEntries(Object.entries(b).map(([kind, e]) => [kind, e && {
      ...e, currentUrl: url(e.current), versions: e.versions.map(v => ({ ...v, url: url(v.file) })),
    }]))),
  };
};

/**
 * @param {object} deps  injectable for tests
 */
export function createVideoRouter({
  auth = expressAuth, db = stmts, session = projectOps, start = startStudioAction, queue = videoQueue,
  link = studioLink, validate = validateExplainerOptions, explainersDir = EXPLAINERS_DIR,
} = {}) {
  const router = Router();
  router.use(auth);

  /** The caller's project for :id → [project] or a sent error. */
  const owned = (req, res) => {
    const id = req.params.id;
    if (!ID.test(id ?? '')) { res.status(400).json({ error: 'invalid project id' }); return null; }
    if (!db.getConversation.get(Number(id), req.user.id)) { res.status(404).json({ error: 'not found' }); return null; }
    const p = session.readProject(id);
    if (!p) { res.status(404).json({ error: 'this conversation has no video project' }); return null; }
    return p;
  };
  const busy = (res) => res.status(409).json({ error: 'this video is busy with another step — try again when it finishes' });
  const needStage = (res, p, stage, what) => {
    if (p.stage === stage) return true;
    res.status(409).json({ error: `${what} needs the ${stage} stage (this video is at "${p.stage}")` });
    return false;
  };

  /** Map a projectOps error to a response. */
  const sendError = (res, err, what) => {
    if (err instanceof PlanEditError || err instanceof AssetBinError || err instanceof RegenerateError) return res.status(400).json({ error: err.message });
    if (err.code === 'BUSY') return busy(res);
    if (err.code === 'STAGE') return res.status(409).json({ error: err.message });
    if (err.code === 'NOT_FOUND') return res.status(404).json({ error: err.message });
    console.error(`[video] ${what} failed:`, err);
    return res.status(500).json({ error: `could not ${what}` });
  };
  /** Scene index from :n (0-based) on project p, or a sent 400. */
  const sceneOf = (req, res, p) => {
    const n = /^\d{1,3}$/.test(req.params.n) ? Number(req.params.n) : -1;
    if (!p.plan?.scenes[n]) { res.status(400).json({ error: 'no such scene' }); return null; }
    return n;
  };

  router.get('/styles', (_req, res) => res.json(styleCatalog()));
  router.get('/queue', (req, res) => res.json(queue.status(req.user.id)));
  router.get('/styles/preview', (req, res) => {
    const q = req.query;
    if (!STYLE_IDS.includes(q.style)) return res.status(400).json({ error: 'unknown style' });
    res.json(stylePreview({ style: q.style, palette: q.palette, fonts: q.fonts, accent: q.accent }));
  });

  router.get('/projects', (req, res) => {
    const list = [];
    for (const c of db.listUserConversationsForVideo.all(req.user.id)) {
      const p = session.readProject(c.id);
      if (p) list.push(summary(p));
    }
    res.json({ projects: list });
  });

  router.post('/projects', (req, res) => {
    const { brief, options = {}, images } = req.body ?? {};
    if (typeof brief !== 'string' || brief.trim().length < 10) return res.status(400).json({ error: 'brief must be at least 10 characters' });
    const { opts, error } = validate({ ...(options && typeof options === 'object' ? options : {}), brief, images });
    if (error) return res.status(400).json({ error });
    const title = brief.slice(0, 80).replace(/\n/g, ' ').trim();
    const convId = Number(db.insertConversation.run(req.user.id, title, 'ExplainerAgent').lastInsertRowid);
    start(req.user.id, convId, { kind: 'turn', message: brief, opts, images: opts.images });
    res.status(202).json({ convId });
  });

  router.get('/projects/:id', (req, res) => {
    const p = owned(req, res);
    if (p) res.json(withMedia(p));
  });

  router.patch('/projects/:id/plan', async (req, res) => {
    const p = owned(req, res);
    if (!p) return;
    try {
      res.json(withMedia(await session.updateProjectPlan(p.convId, req.body)));
    } catch (err) {
      sendError(res, err, 'save the edit');
    }
  });

  // ── asset bin ──────────────────────────────────────────────────────
  router.post('/projects/:id/scenes/:n/regenerate', (req, res) => {
    const p = owned(req, res);
    if (!p) return;
    const n = sceneOf(req, res, p);
    if (n === null) return;
    const kind = req.body?.asset;
    if (!KINDS.includes(kind)) return res.status(400).json({ error: `asset must be one of ${KINDS.join(', ')}` });
    if (!p.regenerable?.[n]?.[kind]) return res.status(400).json({ error: kind === 'presenter' ? 'presenter clips can be regenerated once the video has been rendered (it needs the presenter portrait)' : `scene ${n + 1} has no ${kind} to regenerate` });
    if (p.busy) return busy(res);
    start(req.user.id, p.convId, { kind: 'regenerate', scene: n, asset: kind });
    res.status(202).json({ started: 'regenerate' });
  });

  router.post('/projects/:id/scenes/:n/pick', async (req, res) => {
    const p = owned(req, res);
    if (!p) return;
    const n = sceneOf(req, res, p);
    if (n === null) return;
    const { asset, file } = req.body ?? {};
    if (!KINDS.includes(asset) || !(file === null || typeof file === 'string')) return res.status(400).json({ error: 'asset and file (or null) are required' });
    try { res.json(withMedia(await session.pickSceneAsset(p.convId, n, asset, file))); } catch (err) { sendError(res, err, 'pick that version'); }
  });

  router.post('/projects/:id/scenes/:n/upload', async (req, res) => {
    const p = owned(req, res);
    if (!p) return;
    const n = sceneOf(req, res, p);
    if (n === null) return;
    try { res.json(withMedia(await session.uploadSceneBackground(p.convId, n, req.body?.image))); } catch (err) { sendError(res, err, 'save the upload'); }
  });

  router.post('/projects/:id/images', (req, res) => {
    const p = owned(req, res);
    if (!p) return;
    const { list, error } = validateImages(req.body?.images);
    if (error || !list.length) return res.status(400).json({ error: error ?? 'images (non-empty array) required' });
    if (p.busy) return busy(res);
    if (p.stage === 'rendering') return res.status(409).json({ error: 'the full render is running — add images when it finishes' });
    start(req.user.id, p.convId, { kind: 'images', images: list });
    res.status(202).json({ started: 'images' });
  });

  // ── frame check: fix (a revision request) / ignore ─────────────────
  router.post('/projects/:id/critique', async (req, res) => {
    const p = owned(req, res);
    if (!p) return;
    const { scene, index, action } = req.body ?? {};
    if (!Number.isInteger(scene) || !Number.isInteger(index) || !['fix', 'ignore', 'unignore'].includes(action)) return res.status(400).json({ error: 'scene, index and action (fix | ignore | unignore) are required' });
    const issue = session.critiqueIssue(p, scene, index);
    if (!issue) return res.status(404).json({ error: 'no such frame-check note' });
    if (action !== 'fix') {
      try { return res.json(withMedia(await session.setCritiqueIgnored(p.convId, scene, index, action === 'ignore'))); } catch (err) { return sendError(res, err, 'update the note'); }
    }
    if (p.busy) return busy(res);
    if (!needStage(res, p, 'storyboard', 'Fixing a frame-check note')) return;
    const message = `Frame check on scene ${scene + 1}: ${CHECK_LABEL[issue.check] ?? issue.check} — ${String(issue.detail ?? '').slice(0, 300)}. Please fix that scene in the storyboard.`;
    start(req.user.id, p.convId, { kind: 'turn', message });
    res.status(202).json({ started: 'revise', message });
  });

  // ── duplicate / delete ─────────────────────────────────────────────
  router.post('/projects/:id/duplicate', async (req, res) => {
    const p = owned(req, res);
    if (!p) return;
    if (p.busy) return busy(res);
    const title = `${p.title} (copy)`.slice(0, 80);
    const convId = Number(db.insertConversation.run(req.user.id, title, 'ExplainerAgent').lastInsertRowid);
    try {
      const copy = await session.duplicateProject(p.convId, convId);
      db.insertMessage.run(convId, 'assistant', 'ExplainerAgent', `This is a copy of **${p.title}** — the same storyboard and media, ready for a variant. Edit it in the Video Studio, or tell me here what to change.`);
      res.status(201).json(withMedia(copy));
    } catch (err) {
      db.deleteConversation.run(convId, req.user.id);
      sendError(res, err, 'duplicate the video');
    }
  });

  // ── presenter portrait ─────────────────────────────────────────────
  router.post('/projects/:id/portraits', (req, res) => {
    const p = owned(req, res);
    if (!p) return;
    if (!p.presenter) return res.status(400).json({ error: 'this video has no presenter' });
    if (p.busy) return busy(res);
    start(req.user.id, p.convId, { kind: 'portraits' });
    res.status(202).json({ started: 'portraits' });
  });

  router.post('/projects/:id/portrait', async (req, res) => {
    const p = owned(req, res);
    if (!p) return;
    const file = req.body?.file;
    if (typeof file !== 'string' || !file) return res.status(400).json({ error: 'file is required' });
    if (p.busy) return busy(res);
    try { res.json(withMedia(await session.pickPortrait(p.convId, file))); } catch (err) { sendError(res, err, 'pick that portrait'); }
  });

  router.post('/projects/:id/reopen', async (req, res) => {
    const p = owned(req, res);
    if (!p) return;
    if (p.busy) return busy(res);
    try { res.json(withMedia(await session.reopenStoryboard(p.convId))); } catch (err) { sendError(res, err, 'reopen the storyboard'); }
  });

  router.post('/projects/:id/discard-edits', async (req, res) => {
    const p = owned(req, res);
    if (!p) return;
    if (p.busy) return busy(res);
    try { res.json(withMedia(await session.discardStudioEdits(p.convId))); } catch (err) { sendError(res, err, 'discard the Studio edits'); }
  });

  router.delete('/projects/:id', async (req, res) => {
    const p = owned(req, res);
    if (!p) return;
    try { res.json(await session.trashProject(p.convId)); } catch (err) { sendError(res, err, 'delete the video'); }
  });

  router.post('/projects/:id/queue/cancel', (req, res) => {
    const p = owned(req, res);
    if (!p) return;
    if (!queue.cancel(p.convId, req.user.id)) return res.status(409).json({ error: 'nothing queued for this video (a render that has started can\'t be cancelled)' });
    res.json({ cancelled: true });
  });

  router.post('/projects/:id/animatic', (req, res) => {
    const p = owned(req, res);
    if (!p) return;
    if (p.busy) return busy(res);
    if (!needStage(res, p, 'storyboard', 'A new animatic')) return;
    start(req.user.id, p.convId, { kind: 'animatic' });
    res.status(202).json({ started: 'animatic' });
  });

  router.post('/projects/:id/revise', (req, res) => {
    const p = owned(req, res);
    if (!p) return;
    const message = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
    if (!message || message.length > MAX_MESSAGE) return res.status(400).json({ error: `message must be 1-${MAX_MESSAGE} characters` });
    if (p.busy) return busy(res);
    start(req.user.id, p.convId, { kind: 'turn', message });
    res.status(202).json({ started: 'revise' });
  });

  router.post('/projects/:id/render', (req, res) => {
    const p = owned(req, res);
    if (!p) return;
    if (p.busy) return busy(res);
    if (!needStage(res, p, 'storyboard', 'The full render')) return;
    start(req.user.id, p.convId, { kind: 'turn', message: 'approve' });
    res.status(202).json({ started: 'render' });
  });

  router.get('/projects/:id/studio-link', (req, res) => {
    const p = owned(req, res);
    if (!p) return;
    if (!needStage(res, p, 'done', 'HyperFrames Studio')) return;
    res.json({ url: link(p.projectId, req.user.id) });
  });

  router.get('/projects/:id/media/:kind', (req, res) => {
    const p = owned(req, res);
    if (!p) return;
    const file = Object.hasOwn(MEDIA, req.params.kind) ? MEDIA[req.params.kind] : null;
    if (!file || !p.files[req.params.kind]) return res.status(404).json({ error: 'no such media' });
    res.sendFile(file, { root: join(explainersDir, p.projectId), dotfiles: 'deny', headers: { 'Cache-Control': 'private, no-cache' } });
  });

  // Asset files (bin versions, media library) — a fixed name pattern, served from the project's assets/ only.
  router.get('/projects/:id/asset/:name', (req, res) => {
    const p = owned(req, res);
    if (!p) return;
    if (!ASSET.test(req.params.name)) return res.status(400).json({ error: 'invalid asset name' });
    res.sendFile(req.params.name, { root: join(explainersDir, p.projectId, 'assets'), dotfiles: 'deny', headers: { 'Cache-Control': 'private, max-age=3600' } }, (err) => {
      if (err && !res.headersSent) res.status(404).json({ error: 'no such asset' });
    });
  });

  return router;
}

export default createVideoRouter();
