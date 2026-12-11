/**
 * Animatic / final video player with clickable scene markers and the
 * frame-check notes (critiquePanel.js) linked to their scenes.
 */

import { el, fmtTime } from './dom.js';
import { renderCritique } from './critiquePanel.js';

/**
 * @param {object} project  GET /projects/:id
 * @param {{onCritique(scene, index, action) → Promise}} h
 * @returns {HTMLElement}
 */
export function renderPreview(project, { onCritique } = {}) {
  const sources = Object.entries(project.media ?? {}); // [['animatic', url], ['final', url]]
  const wrap = el('div', { class: 'vs-preview' });
  if (!sources.length) {
    wrap.append(el('div', { class: 'vs-video-empty' }, project.stage === 'questions' ? 'Answer the questions (Revise box) to get a storyboard.' : 'No video yet.'));
    return wrap;
  }
  const video = el('video', { class: 'vs-video', controls: true, preload: 'metadata' });
  // While the storyboard is open, the final video is the previous render — show the animatic (the current draft) first.
  const draft = project.stage !== 'done';
  let current = sources.find(([k]) => k === (draft ? 'animatic' : 'final')) ?? sources[0];
  const tabs = el('div', { class: 'vs-tabs' });
  const pick = ([kind, url]) => {
    current = [kind, url];
    video.src = url;
    for (const b of tabs.children) b.classList.toggle('active', b.dataset.kind === kind);
  };
  for (const s of sources) tabs.append(el('button', { class: 'vs-tab', 'data-kind': s[0], onclick: () => pick(s) }, s[0] === 'final' ? (draft ? 'Previous render' : 'Final video') : 'Animatic (draft)'));
  pick(current);

  // Scene markers come from the animatic's timing; the final video can differ slightly (presenter clips).
  const slots = project.slots ?? [];
  const seek = (i) => {
    if (!slots[i]) return;
    video.currentTime = slots[i].start + 0.05;
    video.play().catch(() => {});
  };
  const markers = el('div', { class: 'vs-markers' }, slots.map((s, i) => el('button', {
    class: 'vs-marker', onclick: () => seek(i), title: project.plan?.scenes[i]?.headline ?? '',
  }, `${i + 1} · ${fmtTime(s.start)}`)));

  wrap.append(...[
    sources.length > 1 ? tabs : null,
    draft && project.files?.final ? el('div', { class: 'vs-hint' }, '"Previous render" is the last full video — it shows the old style and storyboard until you render again.') : null,
    project.animaticStale ? el('div', { class: 'vs-banner' }, 'The storyboard was edited after this animatic — rebuild it to see the changes.') : null,
    video, markers,
    el('h4', {}, 'Frame check'),
    renderCritique(project, {
      seek, onAction: onCritique, canEdit: !project.busy,
      canFix: project.stage === 'storyboard' && !project.busy,
    }),
  ].filter(Boolean)); // native append() would print null as "null"
  return wrap;
}
