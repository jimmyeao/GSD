/**
 * Presenter portrait options for the Video Studio: generate a few Krea 2
 * candidates from the presenter description, then the user picks one and
 * every presenter clip uses it (state.portraitPick, session.pickedPortrait).
 * GPU work goes through the render queue (gpu.comfy), like regenerate.js.
 */

import { writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { config } from '../../config.js';
import { generateImage } from '../comfyClient.js';
import { fetchComfyOutput, portraitPrompt, assetKey } from './assets.js';

export const PORTRAIT_OPTIONS = 4;
const MAX_KEPT = 12;
const PORTRAIT_FILE = /^assets\/portrait-[0-9a-f]{12}(-[0-9a-f]{8})?\.png$/;

/** Generate n new candidates (random seeds) → their files. */
export async function newPortraits(dir, plan, { gpu, n = PORTRAIT_OPTIONS, onProgress = () => {}, endpoint = config.models.comfyui.endpoint, generate = generateImage }) {
  const description = plan.presenter.description;
  return gpu.comfy(async (ensureLocal) => {
    await ensureLocal();
    const files = [];
    for (let k = 0; k < n; k++) {
      onProgress(`Presenter portrait option ${k + 1}/${n} (Krea 2)…`);
      const buf = await fetchComfyOutput(endpoint, await generate(endpoint, portraitPrompt(description), '', 600_000, 'krea2', 'landscape'));
      const file = `assets/portrait-${assetKey(description)}-${createHash('sha1').update(buf).digest('hex').slice(0, 8)}.png`;
      writeFileSync(join(dir, file), buf);
      files.push(file);
    }
    return files;
  });
}

/** The candidates for the current presenter description (newest last), plus the portrait in use. */
export function portraitChoices(state, dir) {
  const description = state.plan?.presenter?.description;
  if (!description) return [];
  const listed = (state.portraitChoices ?? []).filter(c => c.description === description).map(c => c.file);
  const inUse = state.portraitFile && !listed.includes(state.portraitFile) ? [state.portraitFile] : [];
  return [...inUse, ...listed].filter(f => PORTRAIT_FILE.test(f) && existsSync(join(dir, f)));
}

/** File new candidates in state (keeps the newest MAX_KEPT per description). */
export function addPortraitChoices(state, files) {
  const description = state.plan.presenter.description;
  const others = (state.portraitChoices ?? []).filter(c => c.description !== description);
  const mine = [...(state.portraitChoices ?? []).filter(c => c.description === description), ...files.map(file => ({ file, description }))];
  state.portraitChoices = [...others, ...mine.slice(-MAX_KEPT)];
}
