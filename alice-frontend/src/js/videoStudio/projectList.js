/**
 * Project grid (open / duplicate / delete) + "new video" form with optional
 * images. A project is an explainer conversation; creating one here starts
 * the same flow as typing the brief in chat (research → clarifying
 * questions, answered in the chat or via Revise).
 */

import { el, clear, errorText, STAGES, readImages, filePicker } from './dom.js';
import { videoApi } from './api.js';

function card(p, { onOpen, onChanged }) {
  const when = new Date(p.updatedAt).toLocaleString();
  const status = el('span', { class: 'vs-status' });
  const tool = (label, title, fn) => el('button', {
    class: 'vs-btn vs-small', title, disabled: p.busy,
    onclick: async (ev) => {
      ev.stopPropagation();
      ev.currentTarget.disabled = true;
      try { await fn(); } catch (err) { status.textContent = errorText(err); ev.currentTarget.disabled = false; }
    },
  }, label);
  const tools = el('div', { class: 'vs-card-tools' },
    tool('Duplicate', 'Copy the storyboard and media into a new video (for variants)', async () => { const copy = await videoApi.duplicate(p.convId); onChanged(copy.convId); }),
    tool('Delete', 'Move this video to the trash (the chat conversation stays)', async () => {
      if (!window.confirm(`Delete "${p.title || 'Untitled'}"? The project moves to the server's trash folder; the chat conversation stays.`)) return;
      await videoApi.remove(p.convId);
      onChanged(null);
    }),
    status);
  const open = () => onOpen(p.convId);
  return el('div', { class: 'vs-card', role: 'button', tabindex: '0', title: p.title, onclick: open, onkeydown: (ev) => { if (ev.target === ev.currentTarget && (ev.key === 'Enter' || ev.key === ' ')) { ev.preventDefault(); open(); } } },
    el('div', { class: 'vs-card-title' }, p.title || 'Untitled'),
    el('div', { class: 'vs-card-meta' },
      el('span', { class: `vs-stage vs-stage-${p.stage}` }, p.busy ? 'Working…' : (STAGES[p.stage] ?? p.stage)),
      p.style ? el('span', {}, p.style) : null,
      p.scenes ? el('span', {}, `${p.scenes} scenes`) : null,
      p.duration ? el('span', {}, `~${p.duration}s`) : null),
    el('div', { class: 'vs-card-when' }, when),
    p.animaticStale ? el('div', { class: 'vs-card-flag' }, 'Edited — animatic out of date') : null,
    tools);
}

function newForm(onCreated) {
  const brief = el('textarea', { class: 'vs-input', rows: 4, placeholder: 'What is the video about? Product, audience, key points, links…' });
  const format = el('select', { class: 'vs-input' }, el('option', { value: 'explainer' }, 'Explainer'), el('option', { value: 'promo' }, 'Promo'), el('option', { value: 'film' }, 'Film (generated footage)'));
  const seconds = el('input', { class: 'vs-input vs-narrow', type: 'number', min: 15, max: 120, value: 45 });
  const presenter = el('input', { type: 'checkbox', checked: true });
  const creative = el('input', { type: 'checkbox' });
  const status = el('div', { class: 'vs-status' });
  let images = [];
  const attached = el('span', { class: 'vs-hint' });
  const picker = filePicker(async (files) => {
    try {
      images = await readImages(files);
      attached.textContent = images.map(i => i.name).join(', ');
    } catch (err) { images = []; attached.textContent = errorText(err); }
  }, { multiple: true });
  const attach = el('button', { class: 'vs-btn', onclick: () => picker.click(), title: 'Logo, screenshots or photos (up to 8, 7 MB together)' }, 'Attach images…');
  const go = el('button', { class: 'vs-btn vs-primary' }, 'Start storyboard');
  go.addEventListener('click', async () => {
    go.disabled = true;
    status.textContent = 'Starting…';
    try {
      const { convId } = await videoApi.create(brief.value.trim(), {
        format: format.value, targetSeconds: Number(seconds.value), presenter: presenter.checked, creative: creative.checked,
      }, images);
      status.textContent = '';
      brief.value = '';
      images = [];
      attached.textContent = '';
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
    el('div', { class: 'vs-row' }, picker, attach, attached),
    el('div', { class: 'vs-row' }, go, status),
    el('p', { class: 'vs-hint' }, 'Questions about the brief appear in that video\'s conversation and in its progress log here. More images can be added to a video later.'));
}

/**
 * @param {HTMLElement} root
 * @param {{onOpen: (convId:number, opts?: {created?: boolean}) => void, onChanged: (convId:number|null) => void}} handlers
 */
export async function renderProjectList(root, { onOpen, onChanged }) {
  clear(root);
  const grid = el('div', { class: 'vs-grid' }, el('div', { class: 'vs-muted' }, 'Loading…'));
  root.append(el('div', { class: 'vs-list' }, newForm(onOpen), el('h3', {}, 'Your videos'), grid));
  try {
    const { projects } = await videoApi.list();
    clear(grid);
    if (!projects.length) grid.append(el('div', { class: 'vs-muted' }, 'No videos yet — start one above, or ask the Explainer agent in chat.'));
    for (const p of projects) grid.append(card(p, { onOpen, onChanged }));
  } catch (err) {
    clear(grid).append(el('div', { class: 'vs-error' }, errorText(err)));
  }
}
