/**
 * Project grid + "new video" form. A project is an explainer conversation;
 * creating one here starts the same flow as typing the brief in chat
 * (research → clarifying questions, answered in the chat or via Revise).
 */

import { el, clear, errorText, STAGES } from './dom.js';
import { videoApi } from './api.js';

function card(p, onOpen) {
  const when = new Date(p.updatedAt).toLocaleString();
  return el('button', { class: 'vs-card', onclick: () => onOpen(p.convId), title: p.title },
    el('div', { class: 'vs-card-title' }, p.title || 'Untitled'),
    el('div', { class: 'vs-card-meta' },
      el('span', { class: `vs-stage vs-stage-${p.stage}` }, p.busy ? 'Working…' : (STAGES[p.stage] ?? p.stage)),
      p.style ? el('span', {}, p.style) : null,
      p.scenes ? el('span', {}, `${p.scenes} scenes`) : null,
      p.duration ? el('span', {}, `~${p.duration}s`) : null),
    el('div', { class: 'vs-card-when' }, when),
    p.animaticStale ? el('div', { class: 'vs-card-flag' }, 'Edited — animatic out of date') : null);
}

function newForm(onCreated) {
  const brief = el('textarea', { class: 'vs-input', rows: 4, placeholder: 'What is the video about? Product, audience, key points, links…' });
  const format = el('select', { class: 'vs-input' }, el('option', { value: 'explainer' }, 'Explainer'), el('option', { value: 'promo' }, 'Promo'));
  const seconds = el('input', { class: 'vs-input vs-narrow', type: 'number', min: 15, max: 120, value: 45 });
  const presenter = el('input', { type: 'checkbox', checked: true });
  const creative = el('input', { type: 'checkbox' });
  const status = el('div', { class: 'vs-status' });
  const go = el('button', { class: 'vs-btn vs-primary' }, 'Start storyboard');
  go.addEventListener('click', async () => {
    go.disabled = true;
    status.textContent = 'Starting…';
    try {
      const { convId } = await videoApi.create(brief.value.trim(), {
        format: format.value, targetSeconds: Number(seconds.value), presenter: presenter.checked, creative: creative.checked,
      });
      status.textContent = '';
      brief.value = '';
      onCreated(convId, { created: true });
    } catch (err) {
      status.textContent = errorText(err);
    } finally {
      go.disabled = false;
    }
  });
  return el('div', { class: 'vs-new' },
    el('h3', {}, 'New video'),
    brief,
    el('div', { class: 'vs-row' },
      el('label', {}, 'Format ', format),
      el('label', {}, 'Length (s) ', seconds),
      el('label', {}, presenter, ' Presenter'),
      el('label', { title: 'The LLM writes custom scene graphics (slower)' }, creative, ' Creative scenes')),
    el('div', { class: 'vs-row' }, go, status),
    el('p', { class: 'vs-hint' }, 'Attach a logo or screenshots from the chat for now. Questions about the brief appear in that video\'s conversation and in its progress log here.'));
}

/**
 * @param {HTMLElement} root
 * @param {{onOpen: (convId:number, opts?: {created?: boolean}) => void}} handlers
 */
export async function renderProjectList(root, { onOpen }) {
  clear(root);
  const grid = el('div', { class: 'vs-grid' }, el('div', { class: 'vs-muted' }, 'Loading…'));
  root.append(el('div', { class: 'vs-list' }, newForm(onOpen), el('h3', {}, 'Your videos'), grid));
  try {
    const { projects } = await videoApi.list();
    clear(grid);
    if (!projects.length) grid.append(el('div', { class: 'vs-muted' }, 'No videos yet — start one above, or ask the Explainer agent in chat.'));
    for (const p of projects) grid.append(card(p, onOpen));
  } catch (err) {
    clear(grid).append(el('div', { class: 'vs-error' }, errorText(err)));
  }
}
