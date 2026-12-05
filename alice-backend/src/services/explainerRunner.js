/**
 * Runs explainer session steps for a user — the one place chat turns
 * (server.js, Socket.IO) and Video Studio actions (routes/video.js, REST)
 * meet the session (agents/explainer/session.js). Whatever started it, a
 * step's output is saved to the conversation as an assistant message, so
 * the chat history and the Studio page never disagree.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { stmts } from '../db.js';
import { handleExplainerTurn } from '../agents/explainer/session.js';
import { rebuildStoryboard, regenerateSceneAsset, addProjectImages, generatePortraitOptions } from '../agents/explainer/projectOps.js';
import { EXPLAINERS_DIR } from '../agents/explainer/pipeline.js';
import { studioLink } from '../agents/explainer/studio.js';
import { saveAsset, assetUrl } from './assetStore.js';
import { emitToUser } from './userEvents.js';

const AGENT = 'ExplainerAgent';

/** The session `ui` for user/conversation; text goes to onText and is collected. */
function explainerUi(userId, convId, { onText = () => {}, onProgress = () => {} }) {
  let full = '';
  const say = (t) => { full += t; onText(t); };
  const ui = {
    userId,
    say: (md) => say(`${md}\n`),
    progress: (msg) => { say(`> ${msg}\n`); onProgress(msg); },
    studioLink: (projectId) => studioLink(projectId, userId),
    // Pre-session explainer runs saved their video as explainer_<8 hex of project uuid>.mp4
    legacyProject: () => {
      const row = stmts.listConversationAssets.all(convId).find(a => /^explainer_[0-9a-f]{8}\.mp4$/.test(a.filename));
      if (!row) return null;
      const prefix = row.filename.slice(10, 18);
      return readdirSync(EXPLAINERS_DIR).find(d => d.startsWith(`${prefix}-`) && /^[0-9a-f-]{36}$/.test(d)) ?? null;
    },
    saveVideo: async (file, title) => {
      const filename = `${title.startsWith('Storyboard') ? 'storyboard' : 'explainer'}_${convId}_${Date.now()}.mp4`;
      return assetUrl(null, saveAsset(userId, convId, 'video', filename, readFileSync(file), title.slice(0, 80)));
    },
  };
  return { ui, text: () => full };
}

function persist(convId, text) {
  if (!convId || !text) return;
  stmts.insertMessage.run(convId, 'assistant', AGENT, text);
  stmts.touchConversation.run(convId);
}

/**
 * One chat turn (message from the user) for the explainer session.
 * Saves the assistant output even when the turn fails, then rethrows.
 */
export async function runExplainerTurn({ userId, convId, message, images = [], opts }, sinks = {}) {
  const { ui, text } = explainerUi(userId, convId, sinks);
  try {
    await handleExplainerTurn({ convId, message, images, opts }, ui);
  } finally {
    persist(convId, text());
  }
}

/**
 * A Video Studio action, run in the background with progress pushed to the
 * user's sockets: `video:progress` {convId, text} while it runs, then
 * `video:done` {convId, ok, error?}.
 *   { kind: 'turn', message, opts?, images? }  — same as typing `message` in the chat (saved as a user message)
 *   { kind: 'animatic' }                       — rebuild the storyboard animatic from the edited plan
 *   { kind: 'regenerate', scene, asset }       — new background / presenter clip / voice take for one scene
 *   { kind: 'images', images }                 — add images to the project's media library
 *   { kind: 'portraits' }                      — generate presenter portrait options
 */
const STEPS = {
  animatic: (convId, ui) => rebuildStoryboard(convId, ui),
  regenerate: (convId, ui, a) => regenerateSceneAsset(convId, a.scene, a.asset, ui),
  images: (convId, ui, a) => addProjectImages(convId, a.images, ui),
  portraits: (convId, ui) => generatePortraitOptions(convId, ui),
};

export function startStudioAction(userId, convId, action) {
  const sinks = { onText: (text) => emitToUser(userId, 'video:progress', { convId, text }) };
  const run = async () => {
    if (action.kind === 'turn') {
      stmts.insertMessage.run(convId, 'user', null, action.message);
      await runExplainerTurn({ userId, convId, message: action.message, images: action.images ?? [], opts: action.opts }, sinks);
    } else if (STEPS[action.kind]) {
      const { ui, text } = explainerUi(userId, convId, sinks);
      try { await STEPS[action.kind](convId, ui, action); } finally { persist(convId, text()); }
    } else {
      throw new Error(`unknown studio action ${action.kind}`);
    }
  };
  return run().then(
    () => emitToUser(userId, 'video:done', { convId, ok: true }),
    (err) => {
      console.error(`[video] ${action.kind} for conversation ${convId} failed:`, err);
      emitToUser(userId, 'video:done', { convId, ok: false, error: err.message });
    },
  );
}
