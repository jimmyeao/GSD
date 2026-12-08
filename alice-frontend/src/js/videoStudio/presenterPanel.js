/**
 * Presenter tab: woman or man (also picks the narration voice), how the
 * presenter is framed (the style's panel, or a circle) and which portrait every presenter clip uses — generate a few
 * Krea 2 options, then pick one. Both apply to the next render.
 */

import { el, errorText } from './dom.js';

/**
 * @param {object} project  GET /projects/:id (project.presenter set)
 * @param {{onGender: (gender) => Promise<void>, onMode: (mode) => Promise<void>, onFrame: (frame) => Promise<void>, onGenerate: () => Promise<void>, onPick: (file) => Promise<void>}} h
 */
export function renderPresenterPanel(project, { onGender, onMode, onFrame, onGenerate, onPick }) {
  const pr = project.presenter;
  const editable = (project.stage === 'storyboard' || project.stage === 'done') && !project.busy;
  const status = el('span', { class: 'vs-status' });
  const act = (fn) => async () => {
    status.textContent = '';
    try { await fn(); } catch (err) { status.textContent = errorText(err); }
  };
  const round = pr.frame === 'circle';
  const frameBtn = (frame, label) => el('button', {
    class: `vs-btn${pr.frame === frame ? ' active' : ''}`, disabled: !editable || pr.frame === frame,
    onclick: act(() => onFrame(frame)),
  }, label);

  const gender = pr.gender ?? 'female';
  const genderBtn = (g, label) => el('button', {
    class: `vs-btn${gender === g ? ' active' : ''}`, disabled: !editable || gender === g,
    title: 'Changes the portrait and the narration voice (needs new portrait options)', onclick: act(() => onGender(g)),
  }, label);

  const modeBtn = (mode, label) => el('button', {
    class: `vs-btn${(pr.mode ?? 'scenes') === mode ? ' active' : ''}`, disabled: !editable || (pr.mode ?? 'scenes') === mode,
    title: mode === 'always' ? 'One continuous host on every speaking scene (~3-4 GPU min per second of speech)' : 'Only the scenes ticked "Presenter" in the storyboard',
    onclick: act(() => onMode(mode)),
  }, label);

  const current = pr.currentUrl
    ? el('img', { class: `vs-portrait-main${round ? ' round' : ''}`, src: pr.currentUrl, alt: 'Presenter portrait' })
    : el('div', { class: 'vs-asset-empty' }, 'No portrait yet — generate options below, or one is made in the full render');

  const choices = pr.choices.length
    ? el('div', { class: 'vs-portrait-grid' }, pr.choices.map(c => el('button', {
      class: `vs-portrait${c.file === pr.current ? ' active' : ''}`, disabled: !editable || c.file === pr.current,
      title: c.file === pr.current ? 'In use' : 'Use this presenter', onclick: act(() => onPick(c.file)),
    }, el('img', { src: c.url, alt: '', loading: 'lazy', class: round ? 'round' : '' }))))
    : null;

  return el('div', { class: 'vs-presenter' },
    el('div', { class: 'vs-field-label' }, 'Presenter'),
    el('div', { class: 'vs-row' }, genderBtn('female', 'Woman'), genderBtn('male', 'Man')),
    el('div', { class: 'vs-field-label' }, 'Scenes', el('span', { class: 'vs-hint' }, ` · on ${pr.scenes ?? 0} scene(s)`)),
    el('div', { class: 'vs-row' }, modeBtn('always', 'Every scene'), modeBtn('scenes', 'Chosen scenes')),
    el('div', { class: 'vs-field-label' }, 'Frame'),
    el('div', { class: 'vs-row' }, frameBtn('box', 'Panel'), frameBtn('circle', 'Host circle')),
    el('div', { class: 'vs-field-label' }, 'Portrait', el('span', { class: 'vs-hint' }, pr.picked ? ' · your pick' : pr.current ? ' · made by the pipeline' : '')),
    current,
    el('div', { class: 'vs-hint' }, pr.description),
    choices,
    el('div', { class: 'vs-row' },
      el('button', { class: 'vs-btn', disabled: !editable, title: 'Four new Krea 2 portraits (GPU, ~1 min each; queued with renders)', onclick: act(onGenerate) },
        pr.choices.length ? 'Generate more options' : 'Generate options'),
      status),
    el('div', { class: 'vs-hint' }, 'Presenter clips are lip-synced to the narration, so they use the same voice as the rest of the video. Changes apply to the next render.'));
}
