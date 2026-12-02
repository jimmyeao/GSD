/**
 * Render queue panel: where this video is in the process-wide render queue
 * (services/videoQueue.js — GPU phases of concurrent videos share one
 * ComfyUI session), how long it has been running, and cancel while it is
 * still waiting. Polls GET /queue while it is on screen.
 */

import { el, errorText, fmtTime } from './dom.js';
import { videoApi } from './api.js';

const POLL_MS = 4000;
const STATE_LABEL = {
  queued: 'Waiting in the render queue',
  prep: 'Preparing — voiceover and camera focus',
  ready: 'Waiting to share a GPU session with other videos',
  gpu: 'On the GPU — images, presenter clips, music',
  finish: 'Finishing — captions, scene graphics, final render',
};

/**
 * @param {object} project
 * @param {{onCancelled: () => void}} h
 * @returns {HTMLElement}
 */
export function renderQueuePanel(project, { onCancelled }) {
  const body = el('div', { class: 'vs-queue-body' }, el('span', { class: 'vs-muted' }, 'Checking the render queue…'));
  const panel = el('div', { class: 'vs-queue' }, el('h4', {}, 'Render queue'), body);

  const draw = ({ jobs = [], maxActive }) => {
    const mine = jobs.find(j => j.own && j.convId === project.convId);
    const others = jobs.filter(j => j !== mine);
    const rows = [];
    if (mine) {
      const since = mine.startedAt ?? mine.queuedAt;
      rows.push(el('div', { class: 'vs-row' },
        el('span', { class: `vs-stage vs-q-${mine.state}` }, mine.state === 'queued' ? `#${mine.position} in line` : mine.state),
        el('span', {}, STATE_LABEL[mine.state] ?? mine.state),
        el('span', { class: 'vs-muted' }, fmtTime((Date.now() - since) / 1000)),
        mine.state === 'queued' ? el('button', {
          class: 'vs-btn vs-small',
          onclick: async (ev) => {
            ev.currentTarget.disabled = true;
            try { await videoApi.cancelQueued(project.convId); onCancelled(); } catch (err) { body.append(el('div', { class: 'vs-error' }, errorText(err))); }
          },
        }, 'Cancel') : null));
    } else {
      rows.push(el('div', { class: 'vs-muted' }, project.stage === 'rendering' ? 'Not in the GPU queue right now (voice, captions or the final render are CPU work).' : 'Nothing queued for this video.'));
    }
    if (others.length) rows.push(el('div', { class: 'vs-hint' }, `${others.length} other job(s) in the queue · up to ${maxActive} run at once`));
    body.replaceChildren(...rows);
  };

  let timer = null;
  const poll = async () => {
    if (timer !== null && !panel.isConnected) return; // panel left the page — stop polling
    const hidden = panel.isConnected && panel.closest('[hidden]'); // Video view not showing — just wait
    if (!hidden) {
      try { draw(await videoApi.queue()); } catch (err) { body.replaceChildren(el('div', { class: 'vs-error' }, errorText(err))); }
    }
    timer = setTimeout(poll, POLL_MS);
  };
  poll();
  return panel;
}
