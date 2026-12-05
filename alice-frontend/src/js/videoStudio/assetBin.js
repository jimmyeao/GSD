/**
 * Per-scene asset bin (inside each storyboard card): the scene's generated
 * background / presenter clip / voice take, every earlier version (pick one,
 * or "Auto" = whatever the next render makes), regenerate, and upload a
 * replacement background. Versions are filed by the scene's prompt / line on
 * the backend (assetBin.js), so editing that text starts a fresh bin.
 */

import { el, filePicker, readImages, errorText } from './dom.js';

const KIND_LABEL = { background: 'AI background', presenter: 'Presenter clip', voice: 'Voice take' };
const SOURCE_LABEL = { auto: 'made by the pipeline', regenerated: 'regenerated', upload: 'your upload' };
const REGEN_HINT = {
  background: 'New Krea 2 image (GPU, ~1 min; queued with renders)',
  presenter: 'New lip-synced take with another seed (GPU, several minutes)',
  voice: 'New VoxCPM2 take',
};

function preview(kind, url, { small = false } = {}) {
  if (!url) return el('div', { class: `vs-asset-empty${small ? ' small' : ''}` }, small ? '—' : 'Not generated yet — made in the full render');
  if (kind === 'background') return el('img', { class: small ? 'vs-asset-thumb' : 'vs-asset-img', src: url, alt: '', loading: 'lazy' });
  if (kind === 'presenter') return el('video', { class: small ? 'vs-asset-thumb' : 'vs-asset-img', src: url, preload: 'metadata', controls: !small, muted: small });
  return el('audio', { src: url, controls: true, preload: 'none', class: 'vs-asset-audio' });
}

const when = (t) => (t ? new Date(t).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' }) : '');

/**
 * @param {object} project
 * @param {number} i  scene index in the saved plan
 * @param {{regenerate(i, kind), pick(i, kind, file|null), upload(i, image), canChange: boolean, dirty: () => boolean}} h
 * @returns {HTMLElement|null}
 */
export function renderAssetBin(project, i, h) {
  const bin = project.bins?.[i] ?? {};
  const can = project.regenerable?.[i] ?? {};
  const kinds = Object.keys(KIND_LABEL).filter(k => bin[k]);
  if (!kinds.length) return null;
  const status = el('span', { class: 'vs-status' });
  // Asset changes reload the project — don't silently drop unsaved storyboard edits.
  const guard = (fn) => async () => {
    if (h.dirty() && !window.confirm('You have unsaved storyboard changes — they will be lost. Continue?')) return;
    status.textContent = '';
    try { await fn(); } catch (err) { status.textContent = errorText(err); }
  };

  const sections = kinds.map((kind) => {
    const e = bin[kind];
    const current = e.versions.find(v => v.file === e.current);
    const strip = el('div', { class: 'vs-versions' },
      el('button', {
        class: `vs-version vs-version-auto${e.picked ? '' : ' active'}`, disabled: !h.canChange || !e.picked, title: 'Use whatever the next render makes',
        onclick: guard(() => h.pick(i, kind, null)),
      }, 'Auto'),
      [...e.versions].reverse().map(v => el('button', {
        class: `vs-version${v.file === e.picked ? ' active' : ''}`, disabled: !h.canChange || v.file === e.picked,
        title: `${SOURCE_LABEL[v.source] ?? v.source}${v.engine ? ` · ${v.engine}` : ''} · ${when(v.at)}`,
        onclick: guard(() => h.pick(i, kind, v.file)),
      }, kind === 'voice' ? `${v.source === 'auto' ? 'take' : v.source === 'upload' ? 'upload' : 'new take'}${v.engine ? ` (${v.engine})` : ''}` : preview(kind, v.url, { small: true }))));
    const tools = el('div', { class: 'vs-row' },
      can[kind] ? el('button', { class: 'vs-btn', disabled: !h.canChange, title: REGEN_HINT[kind], onclick: guard(() => h.regenerate(i, kind)) }, 'Regenerate') : null,
      kind === 'presenter' && !can.presenter ? el('span', { class: 'vs-hint' }, 'single clips can be regenerated after the first full render') : null,
      kind === 'background' ? (() => {
        const input = filePicker(async (files) => {
          status.textContent = 'Uploading…';
          try { const [image] = await readImages(files); await h.upload(i, image); } catch (err) { status.textContent = errorText(err); }
        });
        return [input, el('button', { class: 'vs-btn', disabled: !h.canChange, onclick: guard(async () => input.click()) }, 'Upload image')];
      })() : null,
      status);
    return el('div', { class: 'vs-asset' },
      el('div', { class: 'vs-field-label' }, KIND_LABEL[kind], current ? el('span', { class: 'vs-hint' }, ` · ${e.picked ? 'picked' : 'auto'} · ${SOURCE_LABEL[current.source] ?? current.source}`) : null),
      preview(kind, e.currentUrl),
      e.versions.length ? strip : null,
      tools);
  });

  return el('details', { class: 'vs-bin', open: kinds.some(k => bin[k].versions.length) },
    el('summary', {}, 'Media', el('span', { class: 'vs-hint' }, ` · ${kinds.map(k => `${KIND_LABEL[k].toLowerCase()} (${bin[k].versions.length})`).join(', ')}`)),
    sections);
}
