/**
 * Animatic / final video player with clickable scene markers and the
 * frame-check notes (Phase 2c critique) placed on their scenes.
 */

import { el, fmtTime } from './dom.js';

const CHECK_LABEL = { clipped: 'Cut off', overlap: 'Overlap', contrast: 'Contrast', empty: 'Empty', crowded: 'Crowded', offbrand: 'Off-brand' };

function critiqueList(project, seek) {
  const findings = project.critique?.findings ?? [];
  const issues = findings.flatMap(f => f.issues.map(i => ({ scene: f.scene, ...i })));
  if (!issues.length) return el('div', { class: 'vs-muted' }, project.critique ? 'Frame check found nothing to fix.' : 'No frame check yet.');
  // Confirmed objective problems first; the rest are the model's unverified opinions.
  issues.sort((a, b) => Number(!!b.confirmed) - Number(!!a.confirmed));
  return el('ul', { class: 'vs-critique' }, issues.map(i => el('li', { class: i.confirmed ? 'vs-issue' : 'vs-note' },
    el('button', { class: 'vs-link', onclick: () => seek(i.scene) }, `Scene ${i.scene + 1}`),
    el('span', { class: 'vs-tag' }, CHECK_LABEL[i.check] ?? i.check),
    el('span', {}, i.detail),
    i.confirmed ? null : el('span', { class: 'vs-muted' }, ' (unverified)'))));
}

/**
 * @param {object} project  GET /projects/:id
 * @returns {HTMLElement}
 */
export function renderPreview(project) {
  const sources = Object.entries(project.media ?? {}); // [['animatic', url], ['final', url]]
  const wrap = el('div', { class: 'vs-preview' });
  if (!sources.length) {
    wrap.append(el('div', { class: 'vs-video-empty' }, project.stage === 'questions' ? 'Answer the questions (Revise box) to get a storyboard.' : 'No video yet.'));
    return wrap;
  }
  const video = el('video', { class: 'vs-video', controls: true, preload: 'metadata' });
  let current = sources.find(([k]) => k === 'final') ?? sources[0];
  const tabs = el('div', { class: 'vs-tabs' });
  const pick = ([kind, url]) => {
    current = [kind, url];
    video.src = url;
    for (const b of tabs.children) b.classList.toggle('active', b.dataset.kind === kind);
  };
  for (const s of sources) tabs.append(el('button', { class: 'vs-tab', 'data-kind': s[0], onclick: () => pick(s) }, s[0] === 'final' ? 'Final video' : 'Animatic (draft)'));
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

  wrap.append(
    sources.length > 1 ? tabs : null,
    project.animaticStale ? el('div', { class: 'vs-banner' }, 'The storyboard was edited after this animatic — rebuild it to see the changes.') : null,
    video, markers,
    el('h4', {}, 'Frame check'),
    critiqueList(project, seek),
  );
  return wrap;
}
