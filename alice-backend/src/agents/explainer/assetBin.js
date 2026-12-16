/**
 * Asset bin (Video Studio, Phase 3): every generated or uploaded version of
 * a scene's background, presenter clip and voice take, and which one the
 * user picked.
 *
 * Versions are filed by CONTENT, not scene index — the background under its
 * prompt, the presenter clip and voice take under their line — the same way
 * the media cache is content-hashed. So a pick follows its scene through
 * reorders and LLM revisions that keep the line, and quietly stops applying
 * once the prompt/line changes (the old versions stay listed under the old
 * content, and come back if the text does).
 *
 *   state.assetBin = { background: { <key>: { versions: [{file, at, source, engine?}], pick } }, presenter: {…}, voice: {…} }
 * source: 'auto' (made by an animatic/render), 'regenerated', 'upload'.
 * A pick of null means "whatever the pipeline makes" (the newest auto one).
 */

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { assetKey, BACKGROUND_SUFFIX, pickVoice } from './assets.js';

export const BIN_KINDS = ['background', 'presenter', 'voice'];
const MAX_VERSIONS = 12;
const FILE = /^assets\/[a-z]+-[A-Za-z0-9-]{4,60}\.(png|jpe?g|webp|gif|mp4|wav|flac)$/;

export class AssetBinError extends Error {}

/** The content key each of scene i's generated media is filed under (null = the scene has none of that kind). */
export function binKeys(plan, i, voice) {
  const s = plan.scenes[i];
  const chosen = voice || pickVoice(plan.presenter ?? plan.cast);
  return {
    background: s.type === 'narrated' && s.image_prompt && !s.media ? assetKey('bg', `${s.image_prompt}${BACKGROUND_SUFFIX}`) : null,
    presenter: s.type === 'presenter' && s.speech && plan.presenter ? assetKey('presenter', s.speech, plan.presenter.description) : null,
    // Presenter scenes speak through their clip; a new take only matters for narrated lines.
    voice: s.type === 'narrated' && s.speech ? assetKey('voice', s.speech, chosen) : null,
  };
}

const slot = (bin, kind, key, create) => {
  if (!BIN_KINDS.includes(kind) || !key) return null;
  if (!create) return bin?.[kind]?.[key] ?? null;
  bin[kind] ??= {};
  return (bin[kind][key] ??= { versions: [], pick: null });
};

/**
 * File a version (deduped by file). `pick` makes it the scene's choice.
 * Mutates `bin`. Oldest unpicked versions drop off past MAX_VERSIONS (files stay on disk).
 */
export function addVersion(bin, kind, key, { file, source = 'auto', engine }, { pick = false, now = Date.now() } = {}) {
  if (!FILE.test(file ?? '')) throw new AssetBinError(`not an asset file: ${String(file).slice(0, 60)}`);
  const e = slot(bin, kind, key, true);
  if (!e) throw new AssetBinError(`scene has no ${kind}`);
  if (!e.versions.some(v => v.file === file)) e.versions.push({ file, at: now, source, ...(engine ? { engine } : {}) });
  if (pick) e.pick = file;
  while (e.versions.length > MAX_VERSIONS) {
    const drop = e.versions.findIndex(v => v.file !== e.pick);
    e.versions.splice(drop, 1);
  }
  return e;
}

/** Pick one of the listed versions (null = back to automatic). Mutates `bin`. */
export function setPick(bin, kind, key, file) {
  const e = slot(bin, kind, key, false);
  if (file === null) { if (e) e.pick = null; return e; }
  if (!e?.versions.some(v => v.file === file)) throw new AssetBinError('that version is not in this scene\'s asset bin');
  e.pick = file;
  return e;
}

/**
 * The pipeline's `pick(kind, i, {voice, engine})` hook: the picked file for
 * scene i, or null (generate/reuse as usual). A voice take only applies to
 * the engine that recorded it — a video never mixes voices.
 */
export function picker(bin, plan, dir) {
  return (kind, i, { voice, engine } = {}) => {
    const e = slot(bin, kind, binKeys(plan, i, voice)[kind], false);
    const v = e?.pick ? e.versions.find(x => x.file === e.pick) : null;
    if (!v || (kind === 'voice' && v.engine !== engine)) return null;
    return existsSync(join(dir, v.file)) ? v.file : null;
  };
}

/** After an animatic/render: file what the pipeline used, so it shows in the bin. Mutates `bin`. */
export function recordUsed(bin, plan, assets, { voice, engine } = {}) {
  plan.scenes.forEach((_, i) => {
    const keys = binKeys(plan, i, voice);
    const a = assets[i] ?? {};
    if (keys.background && a.imageFile) addVersion(bin, 'background', keys.background, { file: a.imageFile });
    if (keys.presenter && a.clipFile) addVersion(bin, 'presenter', keys.presenter, { file: a.clipFile });
    if (keys.voice && a.ttsFile) addVersion(bin, 'voice', keys.voice, { file: a.ttsFile, engine });
  });
  return bin;
}

/**
 * Per-scene view for the page: [{ background|presenter|voice: {key, versions, current, picked} | null }].
 * `current` is the pick, else the newest automatic version.
 */
export function sceneBins(bin, plan, dir, voice) {
  return plan.scenes.map((_, i) => {
    const keys = binKeys(plan, i, voice);
    return Object.fromEntries(BIN_KINDS.map((kind) => {
      if (!keys[kind]) return [kind, null];
      const e = slot(bin, kind, keys[kind], false);
      const versions = (e?.versions ?? []).filter(v => existsSync(join(dir, v.file)));
      const auto = versions.filter(v => v.source === 'auto').at(-1);
      return [kind, { key: keys[kind], versions, picked: e?.pick ?? null, current: e?.pick ?? auto?.file ?? null }];
    }));
  });
}
