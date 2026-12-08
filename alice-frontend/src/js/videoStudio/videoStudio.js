/**
 * Video Studio view (header "Video" button) — docs/video-studio-plan.md, Phase 3.
 * A richer view over the explainer chat sessions: the project list, and per
 * project the preview + frame check (fix / ignore), the media library, the
 * storyboard editor with per-scene asset bins, the style picker, the render
 * queue panel and the actions (rebuild animatic, revise, render, duplicate,
 * open HyperFrames Studio).
 * Long steps run on the server; their progress arrives over Socket.IO
 * (`videoProgress` / `videoDone`) to every open tab.
 */

import { el, clear, errorText, STAGES, readImages, filePicker } from './dom.js';
import { videoApi } from './api.js';
import { renderProjectList } from './projectList.js';
import { renderPreview } from './previewPlayer.js';
import { renderStoryboard } from './storyboard.js';
import { renderStylePicker } from './stylePicker.js';
import { renderPresenterPanel } from './presenterPanel.js';
import { renderQueuePanel } from './renderPanel.js';

const LOG_LINES = 200;

export class VideoStudio {
  constructor(container, socketClient) {
    this.container = container;
    this.client = socketClient;
    this.convId = null;
    this.project = null;
    this.tab = 'storyboard';
    this.logs = new Map(); // convId → recent progress lines
    this.visible = false;
  }

  init() {
    this.root = el('div', { class: 'video-studio' });
    this.container.append(this.root);
    this.client?.on('videoProgress', ({ convId, text }) => this._progress(convId, text));
    this.client?.on('videoDone', ({ convId, ok, error }) => this._done(convId, ok, error));
  }

  setVisible(visible) {
    const wasHidden = !this.visible;
    this.visible = visible;
    if (visible && wasHidden) this.convId ? this.open(this.convId) : this.showList();
  }

  showList() {
    this.convId = null;
    this.project = null;
    renderProjectList(clear(this.root), {
      onOpen: (id, { created } = {}) => {
        if (created) this.logs.set(id, ['> Starting — researching the brief…\n']);
        this.open(id);
      },
      onChanged: (id) => (id ? this.open(id) : this.showList()),
    });
  }

  async open(convId) {
    this.convId = convId;
    try {
      this.project = await videoApi.get(convId);
    } catch (err) {
      // A brand-new project has no state.json until research starts — show the log meanwhile.
      if (err?.status === 404 && this.logs.has(convId)) this.project = null;
      else { this._fatal(errorText(err)); return; }
    }
    this._render();
  }

  // ── rendering ──────────────────────────────────────────────────────────
  _render() {
    const p = this.project;
    const back = el('button', { class: 'vs-btn', onclick: () => this.showList() }, '← Videos');
    if (!p) {
      clear(this.root).append(el('div', { class: 'vs-top' }, back, el('h2', {}, 'Starting…')), this._logPanel());
      return;
    }
    const top = el('div', { class: 'vs-top' }, back,
      el('h2', { title: p.brief }, p.title || 'Untitled'),
      el('span', { class: `vs-stage vs-stage-${p.stage}` }, p.busy ? 'Working…' : (STAGES[p.stage] ?? p.stage)),
      el('div', { class: 'spacer' }), this._actions(p));
    if (this.tab === 'presenter' && !p.presenter) this.tab = 'storyboard';
    const tabs = el('div', { class: 'vs-tabs' }, [['storyboard', 'Storyboard'], ['style', 'Style'], p.presenter ? ['presenter', 'Presenter'] : null].filter(Boolean).map(([k, label]) =>
      el('button', { class: `vs-tab${this.tab === k ? ' active' : ''}`, onclick: () => { this.tab = k; this._render(); } }, label)));
    // Calls that return the updated project re-render in place; background steps (202) log and reload.
    const update = async (call) => {
      this.project = await call.catch((err) => { throw new Error(errorText(err)); });
      this._render();
    };
    const step = async (call, note) => {
      await call.catch((err) => { throw new Error(errorText(err)); });
      this._progress(p.convId, `> ${note}…\n`);
      await this.open(p.convId);
    };
    const edit = (patch) => update(videoApi.editPlan(p.convId, patch));
    const assets = {
      regenerate: (i, kind) => step(videoApi.regenerate(p.convId, i, kind), `Regenerating scene ${i + 1}'s ${kind}`),
      pick: (i, kind, file) => update(videoApi.pick(p.convId, i, kind, file)),
      upload: (i, image) => update(videoApi.uploadBackground(p.convId, i, image)),
    };
    const onCritique = (scene, index, action) => (action === 'fix'
      ? step(videoApi.critique(p.convId, scene, index, action), `Fixing the frame-check note on scene ${scene + 1}`)
      : update(videoApi.critique(p.convId, scene, index, action)));
    const pane = !p.plan
      ? el('div', { class: 'vs-muted' }, 'No storyboard yet — answer the questions in the Revise box (or in the chat).')
      : this.tab === 'style' ? renderStylePicker(p, { onApply: edit })
        : this.tab === 'presenter' ? renderPresenterPanel(p, {
          onGender: (gender) => edit({ presenterGender: gender }),
          onMode: (mode) => edit({ presenterMode: mode }),
          onFrame: (frame) => edit({ presenterFrame: frame }),
          onGenerate: () => step(videoApi.portraits(p.convId), 'Generating presenter portrait options'),
          onPick: (file) => update(videoApi.pickPortrait(p.convId, file)),
        })
          : renderStoryboard(p, { onSave: edit, assets });
    const queue = p.stage === 'rendering' || p.busy ? renderQueuePanel(p, { onCancelled: () => this.open(p.convId) }) : null;
    clear(this.root).append(top, el('div', { class: 'vs-body' },
      el('div', { class: 'vs-left' }, queue, this._handEdits(p), renderPreview(p, { onCritique }), this._mediaPanel(p, step), this._revise(p), this._logPanel()),
      el('div', { class: 'vs-right' }, tabs, pane)));
  }

  /** Rendered video with HyperFrames Studio hand edits: keep them (render as-is) or experiment on a copy. */
  _handEdits(p) {
    if (p.stage !== 'done' || !p.handEdited) return null;
    const busy = (ev) => { ev.currentTarget.disabled = true; };
    return el('div', { class: 'vs-banner' },
      el('div', {}, 'This video includes hand edits from HyperFrames Studio. Keep them with "Render my edits" (after more Studio changes), or discard them to change the style, storyboard or media and render again.'),
      el('div', { class: 'vs-row' },
        el('button', {
          class: 'vs-btn vs-primary', disabled: p.busy, title: 'Render the video exactly as edited in HyperFrames Studio',
          onclick: async (ev) => {
            busy(ev);
            try { await videoApi.revise(p.convId, 'render my edits'); this._progress(p.convId, '> Rendering your Studio edits…\n'); await this.open(p.convId); } catch (err) { this._toast(errorText(err)); ev.currentTarget.disabled = false; }
          },
        }, 'Render my edits'),
        el('button', {
          class: 'vs-btn', disabled: p.busy, title: 'Go back to the storyboard; the next render rebuilds every scene and drops the Studio edits',
          onclick: async (ev) => {
            if (!window.confirm('Discard the HyperFrames Studio edits? The video goes back to the storyboard and the next render rebuilds every scene without them.')) return;
            busy(ev);
            try { this.project = await videoApi.discardEdits(p.convId); this._progress(p.convId, '> Studio edits discarded — the storyboard is open again.\n'); this._render(); } catch (err) { this._toast(errorText(err)); ev.currentTarget.disabled = false; }
          },
        }, 'Discard Studio edits'),
        el('button', {
          class: 'vs-btn', disabled: p.busy, title: 'Copy the storyboard and media into a new video; this one keeps its Studio edits',
          onclick: async (ev) => {
            busy(ev);
            try { const copy = await videoApi.duplicate(p.convId); await this.open(copy.convId); } catch (err) { this._toast(errorText(err)); ev.currentTarget.disabled = false; }
          },
        }, 'Duplicate to try changes')));
  }

  /** The video's media library (attached / captured images) + upload more. */
  _mediaPanel(p, step) {
    const images = (p.images ?? []).filter(m => m.url);
    const status = el('span', { class: 'vs-status' });
    const input = filePicker(async (files) => {
      status.textContent = 'Reading…';
      try {
        const list = await readImages(files);
        status.textContent = '';
        await step(videoApi.addImages(p.convId, list), `Adding ${list.length} image(s) to the media library`);
      } catch (err) { status.textContent = errorText(err); }
    }, { multiple: true });
    const canAdd = !p.busy && p.stage !== 'rendering' && p.stage !== 'new';
    return el('details', { class: 'vs-media', open: images.length > 0 && images.length <= 8 },
      el('summary', {}, `Media library (${images.length})`),
      el('div', { class: 'vs-media-grid' }, images.map(m => el('figure', { class: 'vs-media-item', title: m.description || m.name },
        el('img', { src: m.url, alt: m.name, loading: 'lazy' }),
        el('figcaption', {}, `${m.id} · ${m.kind}`)))),
      el('div', { class: 'vs-row' }, input,
        el('button', { class: 'vs-btn', disabled: !canAdd, onclick: () => input.click(), title: 'PNG, JPEG, WebP or GIF — up to 8 at a time, 7 MB together' }, 'Add images…'),
        el('span', { class: 'vs-hint' }, 'then pick one under a scene\'s "Shows", or ask in Revise'), status));
  }

  _actions(p) {
    const run = (label, fn, { confirm: ask } = {}) => el('button', {
      class: 'vs-btn', disabled: p.busy,
      onclick: async (ev) => {
        if (ask && !window.confirm(ask)) return;
        ev.currentTarget.disabled = true;
        try { await fn(); this._progress(p.convId, `> ${label}…\n`); await this.open(p.convId); } catch (err) { this._toast(errorText(err)); ev.currentTarget.disabled = false; }
      },
    }, label);
    const out = [];
    if (p.stage === 'storyboard') {
      out.push(run('Rebuild animatic', () => videoApi.animatic(p.convId)));
      out.push(el('button', {
        class: 'vs-btn vs-primary', disabled: p.busy,
        onclick: async (ev) => {
          if (!window.confirm('Render the full video? This uses the GPU for several minutes (AI backgrounds, presenter, music).')) return;
          ev.currentTarget.disabled = true;
          try { await videoApi.render(p.convId); this._progress(p.convId, '> Full render started…\n'); await this.open(p.convId); } catch (err) { this._toast(errorText(err)); ev.currentTarget.disabled = false; }
        },
      }, 'Render video'));
    }
    if (p.plan) {
      out.push(el('button', {
        class: 'vs-btn', disabled: p.busy, title: 'Copy the storyboard and media into a new video (for variants)',
        onclick: async (ev) => {
          ev.currentTarget.disabled = true;
          try { const copy = await videoApi.duplicate(p.convId); await this.open(copy.convId); } catch (err) { this._toast(errorText(err)); ev.currentTarget.disabled = false; }
        },
      }, 'Duplicate'));
    }
    if (p.stage === 'done' && !p.handEdited) {
      out.push(el('button', {
        class: 'vs-btn', disabled: p.busy, title: 'Reopen the storyboard to rebuild the animatic or render the video again (picks up style changes and improvements)',
        onclick: async (ev) => {
          ev.currentTarget.disabled = true;
          try { this.project = await videoApi.reopen(p.convId); this._progress(p.convId, '> Storyboard reopened — rebuild the animatic or render again.\n'); this._render(); } catch (err) { this._toast(errorText(err)); ev.currentTarget.disabled = false; }
        },
      }, 'Back to storyboard'));
    }
    if (p.stage === 'done') {
      out.push(el('button', {
        class: 'vs-btn',
        onclick: async () => {
          try { const { url } = await videoApi.studioLink(p.convId); window.open(url, '_blank', 'noopener'); } catch (err) { this._toast(errorText(err)); }
        },
      }, 'Open in HyperFrames Studio'));
    } else if (p.stage === 'rendering') {
      out.push(el('button', { class: 'vs-btn', disabled: true, title: 'HyperFrames Studio opens when the render finishes' }, 'Open in HyperFrames Studio'));
      out.push(el('span', { class: 'vs-hint' }, 'Studio is available when the render finishes.'));
    }
    return el('div', { class: 'vs-actions' }, out);
  }

  _revise(p) {
    const box = el('textarea', { class: 'vs-input', rows: 2, placeholder: p.stage === 'questions' ? 'Answer the questions (or "use defaults")…' : 'Ask for a change, e.g. "make scene 3 a diagram" or "shorter, friendlier script"…' });
    const send = el('button', { class: 'vs-btn', disabled: p.busy }, p.stage === 'questions' ? 'Send answers' : 'Revise');
    send.addEventListener('click', async () => {
      const message = box.value.trim();
      if (!message) return;
      send.disabled = true;
      try { await videoApi.revise(p.convId, message); box.value = ''; this._progress(p.convId, `> You: ${message}\n`); await this.open(p.convId); } catch (err) { this._toast(errorText(err)); send.disabled = false; }
    });
    const held = p.stage === 'done' && p.handEdited
      ? el('div', { class: 'vs-hint' }, 'Revisions are held back while the video has Studio edits — discard them first (or add "anyway" to your message).') : null;
    return el('div', { class: 'vs-revise' }, box, send, held, el('div', { class: 'vs-hint' }, 'Same as messaging the video\'s chat — the reply is posted there too.'));
  }

  _logPanel() {
    const lines = this.logs.get(this.convId) ?? [];
    this.logEl = el('pre', { class: 'vs-log' }, lines.join(''));
    const wrap = el('details', { class: 'vs-log-wrap', open: lines.length > 0 }, el('summary', {}, 'Progress'), this.logEl);
    queueMicrotask(() => { this.logEl.scrollTop = this.logEl.scrollHeight; });
    return wrap;
  }

  // ── live updates ──────────────────────────────────────────────────────
  _progress(convId, text) {
    const buf = this.logs.get(convId) ?? [];
    buf.push(text);
    if (buf.length > LOG_LINES) buf.splice(0, buf.length - LOG_LINES);
    this.logs.set(convId, buf);
    if (convId === this.convId && this.logEl) {
      this.logEl.textContent = buf.join('');
      this.logEl.parentElement.open = true;
      this.logEl.scrollTop = this.logEl.scrollHeight;
    }
  }

  _done(convId, ok, error) {
    if (!ok) this._progress(convId, `\n✖ ${error}\n`);
    if (!this.visible) return;
    if (convId === this.convId) this.open(convId);
    else if (this.convId === null) this.showList();
  }

  _toast(message) {
    const t = el('div', { class: 'vs-toast' }, message);
    this.root.append(t);
    setTimeout(() => t.remove(), 6000);
  }

  _fatal(message) {
    clear(this.root).append(el('div', { class: 'vs-top' }, el('button', { class: 'vs-btn', onclick: () => this.showList() }, '← Videos')), el('div', { class: 'vs-error' }, message));
  }
}
