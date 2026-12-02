/**
 * Style picker: preset gallery, industry palette + font pairing (themes),
 * brand accent, and a live preview card drawn from what the backend
 * actually resolves (GET /styles/preview — same resolveStyle as the render).
 */

import { el, clear, errorText } from './dom.js';
import { videoApi } from './api.js';

let catalogCache = null;
const catalog = async () => (catalogCache ??= await videoApi.styles());

// The page already loads Inter from Google Fonts; load each previewed family the same way, once.
const loadedFonts = new Set(['Inter']);
function loadFont(family) {
  if (!family || loadedFonts.has(family) || !/^[A-Za-z0-9 ]{2,40}$/.test(family)) return;
  loadedFonts.add(family);
  document.head.append(el('link', { rel: 'stylesheet', href: `https://fonts.googleapis.com/css2?family=${encodeURIComponent(family).replace(/%20/g, '+')}:wght@400;700&display=swap` }));
}

const swatch = (colors) => el('span', { class: 'vs-swatch' }, colors.map(c => el('i', { style: { background: c } })));

function previewCard(p) {
  loadFont(p.font.display);
  loadFont(p.font.body);
  const { bg, bg2, text, muted, accent, onAccent } = p.palette;
  const head = `"${p.font.display}", sans-serif`, body = `"${p.font.body}", sans-serif`;
  const card = p.card ?? {};
  return el('div', { class: 'vs-style-preview', style: { background: `linear-gradient(160deg, ${bg} 0%, ${bg2} 100%)`, color: text } },
    el('div', { class: 'vs-pv-head', style: { fontFamily: head } }, 'Reports that ', el('span', { style: { color: accent } }, 'write themselves')),
    el('div', { class: 'vs-pv-row' },
      el('div', { class: 'vs-pv-card', style: { background: card.bg === 'transparent' ? 'transparent' : card.bg, border: card.rough ? `2px solid ${text}` : card.border, borderRadius: `${card.radius ?? 12}px`, fontFamily: body, color: card.text ?? text } },
        el('span', { class: 'vs-pv-num', style: { background: accent, color: onAccent } }, '1'), 'Connect your data'),
      el('div', { class: 'vs-pv-body', style: { fontFamily: body, color: muted } }, 'Live numbers, every morning.')),
    el('span', { class: 'vs-pv-btn', style: { background: accent, color: onAccent, fontFamily: head } }, 'Start free'),
    el('div', { class: 'vs-pv-fonts', style: { color: muted } }, `${p.font.display} / ${p.font.body} · accent ${accent}`));
}

/**
 * @param {object} project  GET /projects/:id
 * @param {{onApply: (patch) => Promise<void>}} handlers
 */
export function renderStylePicker(project, { onApply }) {
  const plan = project.plan;
  const editable = (project.stage === 'storyboard' || project.stage === 'done') && !project.busy;
  const state = { style: plan.style, palette: plan.theme?.palette ?? '', fonts: plan.theme?.fonts ?? '', accent: plan.palette?.accent ?? '' };
  const root = el('div', { class: 'vs-style' }, el('div', { class: 'vs-muted' }, 'Loading styles…'));

  catalog().then((cat) => {
    const preview = el('div', { class: 'vs-pv-wrap' });
    let seq = 0;
    const refresh = async () => {
      const mine = ++seq;
      try {
        const p = await videoApi.preview(state);
        if (mine === seq) clear(preview).append(previewCard(p));
      } catch (err) { if (mine === seq) clear(preview).append(el('div', { class: 'vs-error' }, errorText(err))); }
    };

    const styles = el('div', { class: 'vs-style-grid' });
    const drawStyles = () => styles.replaceChildren(...cat.styles.map(s => el('button', {
      class: `vs-style-card${s.id === state.style ? ' active' : ''}`, disabled: !editable, title: s.description,
      onclick: () => { state.style = s.id; drawStyles(); fontsSel.disabled = !editable || s.fontLocked; refresh(); },
    }, swatch([s.colors.bg, s.colors.bg2, s.accent, s.colors.text]), el('b', {}, s.label), el('span', { class: 'vs-muted' }, s.mode))));
    drawStyles();

    const search = el('input', { class: 'vs-input', placeholder: 'Search industries (e.g. fintech, spa, saas)…', disabled: !editable });
    const palettes = el('div', { class: 'vs-palettes' });
    const drawPalettes = () => {
      const q = search.value.trim().toLowerCase();
      const hits = cat.palettes.filter(p => !q || p.label.toLowerCase().includes(q) || (p.note ?? '').toLowerCase().includes(q)).slice(0, 40);
      const opt = (p) => el('button', {
        class: `vs-palette${(p?.id ?? '') === state.palette ? ' active' : ''}`, disabled: !editable,
        onclick: () => { state.palette = p?.id ?? ''; drawPalettes(); refresh(); },
      }, p ? swatch([p.colors.background, p.colors.foreground, p.colors.primary, p.colors.accent]) : swatch([]), p ? p.label : 'Style\'s own colours');
      const chosen = cat.palettes.find(p => p.id === state.palette);
      palettes.replaceChildren(opt(null), ...(chosen && !hits.includes(chosen) ? [opt(chosen)] : []), ...hits.map(opt));
    };
    search.addEventListener('input', drawPalettes);
    drawPalettes();

    const fontsSel = el('select', { class: 'vs-input', disabled: !editable || cat.styles.find(s => s.id === state.style)?.fontLocked },
      el('option', { value: '' }, 'Style\'s own fonts'),
      cat.fonts.map(f => el('option', { value: f.id, selected: f.id === state.fonts }, `${f.display} + ${f.body} — ${f.label}`)));
    fontsSel.addEventListener('change', () => { state.fonts = fontsSel.value; refresh(); });

    const accent = el('input', { type: 'color', class: 'vs-color', value: /^#[0-9a-f]{6}$/i.test(state.accent) ? state.accent : '#4f8cff', disabled: !editable });
    accent.addEventListener('input', () => { state.accent = accent.value; refresh(); });

    const status = el('span', { class: 'vs-status' });
    const apply = el('button', { class: 'vs-btn vs-primary', disabled: !editable }, 'Apply style');
    const save = async (discardStudioEdits) => {
      apply.disabled = true;
      status.replaceChildren('Saving…');
      const theme = state.palette || state.fonts ? { palette: state.palette || null, fonts: state.fonts || null } : null;
      try {
        await onApply({ style: state.style, theme, ...(/^#[0-9a-f]{6}$/i.test(state.accent) ? { accent: state.accent } : {}), ...(discardStudioEdits ? { discardStudioEdits: true } : {}) });
      } catch (err) {
        apply.disabled = false;
        const msg = errorText(err);
        // Restyling rebuilds the composition from the storyboard, so hand edits made in HyperFrames Studio would be lost — let the user choose.
        status.replaceChildren(/hand edits/i.test(msg) && !discardStudioEdits
          ? el('span', {}, 'This video has hand edits from HyperFrames Studio — a new style replaces them. ',
            el('button', { class: 'vs-btn', onclick: () => save(true) }, 'Apply anyway (discard Studio edits)'))
          : msg);
      }
    };
    apply.addEventListener('click', () => save(false));

    clear(root).append(...[
      editable ? null : el('div', { class: 'vs-banner' }, project.busy ? 'Working on this video — editing is paused.' : `The style can be changed at the storyboard stage or after the render (this video is: ${project.stage}).`),
      project.stage === 'done' && editable ? el('div', { class: 'vs-hint' }, 'Applying a style reopens the storyboard — render again to see it in the video.') : null,
      el('div', { class: 'vs-style-cols' },
        el('div', {},
          el('h4', {}, 'Look'), styles,
          el('h4', {}, 'Industry colours'), search, palettes,
          el('h4', {}, 'Fonts'), fontsSel,
          el('h4', {}, 'Brand accent'), el('div', { class: 'vs-row' }, accent, el('span', { class: 'vs-hint' }, 'kept when it\'s readable on the background'))),
        el('div', {}, el('h4', {}, 'Preview'), preview, el('div', { class: 'vs-row' }, apply, status))),
    ].filter(Boolean));
    refresh();
  }).catch((err) => clear(root).append(el('div', { class: 'vs-error' }, errorText(err))));
  return root;
}
