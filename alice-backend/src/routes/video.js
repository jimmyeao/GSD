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
 * Every /projects/:id route checks the conversation belongs to the caller;
 * ids are digits only and media names are a fixed allow-list, so no request
 * value ever becomes a path component.
 */

import { Router } from 'express';
import { join } from 'node:path';
import { expressAuth } from '../auth.js';
import { stmts } from '../db.js';
import { readProject, updateProjectPlan, isBusy } from '../agents/explainer/session.js';
import { validateExplainerOptions, EXPLAINERS_DIR } from '../agents/explainer/pipeline.js';
import { studioLink } from '../agents/explainer/studio.js';
import { STYLES, STYLE_IDS, resolveStyle } from '../agents/explainer/styles.js';
import { loadThemes, normalizeTheme } from '../agents/explainer/themes.js';
import { PlanEditError } from '../agents/explainer/planEdit.js';
import { startStudioAction } from '../services/explainerRunner.js';

const ID = /^\d{1,12}$/;
const MEDIA = { animatic: 'animatic.mp4', final: 'out.mp4' };
const MAX_MESSAGE = 2000;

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

const withMedia = (p) => ({
  ...p,
  media: Object.fromEntries(Object.entries(MEDIA).filter(([k]) => p.files[k]).map(([k]) => [k, `/api/video/projects/${p.convId}/media/${k}`])),
});

/**
 * @param {object} deps  injectable for tests
 */
export function createVideoRouter({
  auth = expressAuth, db = stmts, session = { readProject, updateProjectPlan, isBusy }, start = startStudioAction,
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

  router.get('/styles', (_req, res) => res.json(styleCatalog()));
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
      if (err instanceof PlanEditError) return res.status(400).json({ error: err.message });
      if (err.code === 'BUSY') return busy(res);
      if (err.code === 'STAGE') return res.status(409).json({ error: err.message });
      if (err.code === 'NOT_FOUND') return res.status(404).json({ error: err.message });
      console.error('[video] plan edit failed:', err);
      res.status(500).json({ error: 'could not save the edit' });
    }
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

  return router;
}

export default createVideoRouter();
