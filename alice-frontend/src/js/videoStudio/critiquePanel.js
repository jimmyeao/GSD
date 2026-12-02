/**
 * Frame-check notes (Phase 2c critique) with actions: "Fix" sends the note to
 * the storyboard reviser as a revision request (same as typing it in the
 * chat); "Ignore" hides it. Confirmed objective problems come first; the rest
 * are the vision model's unverified opinions.
 */

import { el, errorText } from './dom.js';

const CHECK_LABEL = { clipped: 'Cut off', overlap: 'Overlap', contrast: 'Contrast', empty: 'Empty', crowded: 'Crowded', offbrand: 'Off-brand' };

/**
 * @param {object} project
 * @param {{seek(scene), onAction(scene, index, action) → Promise, canFix: boolean, canEdit: boolean}} h
 */
export function renderCritique(project, { seek, onAction, canFix, canEdit }) {
  const findings = project.critique?.findings ?? [];
  // Keep each note's position in its scene's list — the backend addresses notes by (scene, index).
  const issues = findings.flatMap(f => f.issues.map((x, index) => ({ scene: f.scene, index, ...x })));
  if (!issues.length) return el('div', { class: 'vs-muted' }, project.critique ? 'Frame check found nothing to fix.' : 'No frame check yet.');
  issues.sort((a, b) => Number(!!b.confirmed) - Number(!!a.confirmed));
  const status = el('div', { class: 'vs-status' });
  const act = (i, action) => async (ev) => {
    ev.currentTarget.disabled = true;
    status.textContent = action === 'fix' ? 'Sent to the storyboard reviser…' : '';
    try { await onAction(i.scene, i.index, action); } catch (err) { status.textContent = errorText(err); ev.currentTarget.disabled = false; }
  };
  const row = (i) => el('li', { class: i.ignored ? 'vs-ignored' : i.confirmed ? 'vs-issue' : 'vs-note' },
    el('button', { class: 'vs-link', onclick: () => seek(i.scene) }, `Scene ${i.scene + 1}`),
    el('span', { class: 'vs-tag' }, CHECK_LABEL[i.check] ?? i.check),
    el('span', {}, i.detail),
    i.confirmed ? null : el('span', { class: 'vs-muted' }, ' (unverified)'),
    el('span', { class: 'vs-critique-tools' },
      !i.ignored && canFix ? el('button', { class: 'vs-btn vs-small', title: 'Ask the reviser to fix this scene', onclick: act(i, 'fix') }, 'Fix') : null,
      canEdit ? el('button', { class: 'vs-btn vs-small', onclick: act(i, i.ignored ? 'unignore' : 'ignore') }, i.ignored ? 'Restore' : 'Ignore') : null));
  const open = issues.filter(i => !i.ignored);
  const ignored = issues.filter(i => i.ignored);
  return el('div', {},
    open.length ? el('ul', { class: 'vs-critique' }, open.map(row)) : el('div', { class: 'vs-muted' }, 'All notes ignored.'),
    ignored.length ? el('details', { class: 'vs-ignored-list' }, el('summary', {}, `${ignored.length} ignored`), el('ul', { class: 'vs-critique' }, ignored.map(row))) : null,
    status);
}
