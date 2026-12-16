/**
 * Storyboard editor: one card per scene (script, on-screen text, layout,
 * visual kind incl. the diagram editor, which media-library image it shows),
 * drag / arrow reorder and drop middle scenes, and each scene's asset bin.
 * Edits collect into one patch for PATCH /projects/:id/plan, which the
 * backend validates with the planner's limits (planEdit.js).
 */

import { el, lines, fmtTime } from './dom.js';
import { renderAssetBin } from './assetBin.js';
import { generatedFields } from './generatedFields.js';

const THREE_TEMPLATES = {
  'orbit-reveal': 'Floating panels (key points)', 'exploded-view': 'Exploded layers (what\'s inside)',
  'logo-extrude': 'Logo in 3D', 'particles-to-logo': 'Particles form the logo', 'product-turntable': 'Product on a turntable (3D model from a photo)',
};
const LOGO_TEMPLATES = ['logo-extrude', 'particles-to-logo'];
const BLENDER_TEMPLATES = { 'product-hero': 'Product hero shot (3D model from a photo)', 'logo-3d': 'Logo in 3D', 'text-3d': 'Headline in 3D type', 'isometric-scene': 'Isometric diorama (parts of a system / steps)' };
// "Label | img3" lines ⇄ isometric items (the image becomes that part's 3D model).
const itemsToText = (items = []) => items.map(it => (it.image ? `${it.label} | ${it.image}` : it.label)).join('\n');
const textToItems = (text) => lines(text).map(l => { const [label, image] = l.split(/\s*\|\s*/); return image ? { label, image } : { label }; });
const HDRIS = { studio: 'Studio', city: 'City', sunset: 'Sunset', night: 'Night', interior: 'Interior' };
const LAYOUTS = { bullets: 'Bullets', steps: 'Steps', stat: 'Big number', compare: 'Before / after', statement: 'Statement', showcase: 'Screenshot' };
const MAX_SPEECH_WORDS = 28;
const words = (s) => String(s ?? '').split(/\s+/).filter(Boolean).length;

/** "A -> B : label" lines ⇄ diagram edges (nodes are referenced by label). */
const edgesToText = (spec) => (spec.edges ?? []).map(e => {
  const label = (id) => spec.nodes.find(n => n.id === id)?.label ?? id;
  return `${label(e.from)} -> ${label(e.to)}${e.label ? ` : ${e.label}` : ''}`;
}).join('\n');
const textToEdges = (text) => lines(text).map(l => {
  const [pair, label] = l.split(/\s*:\s*/, 2);
  const [from, to] = pair.split(/\s*->\s*/);
  return to ? { from, to, ...(label ? { label } : {}) } : null;
}).filter(Boolean);

/** Mirror of planEdit's rule for a changed `media`, so the card shows what the save will do. */
function applyMediaRule(s, e) {
  if ((e.media ?? '') === (s.media ?? '')) return e;
  if (e.media) return { ...e, image_prompt: '', layout: ['showcase', 'bullets'].includes(e.layout) ? e.layout : 'showcase', visual: { kind: 'layout', spec: {} } };
  return { ...e, layout: e.layout === 'showcase' ? 'bullets' : e.layout };
}

function field(label, input, hint) {
  return el('label', { class: 'vs-field' }, el('span', { class: 'vs-field-label' }, label), input, hint ? el('span', { class: 'vs-hint' }, hint) : null);
}

/**
 * @param {object} project  GET /projects/:id
 * @param {{onSave: (patch) => Promise<void>, assets: {regenerate, pick, upload}}} handlers
 */
export function renderStoryboard(project, { onSave, assets }) {
  const plan = project.plan;
  const editable = (project.stage === 'storyboard' || project.stage === 'done') && !project.busy;
  const assetsChangeable = ['storyboard', 'done'].includes(project.stage) && !project.busy;
  const library = (project.images ?? []).filter(m => m.kind !== 'logo');
  const stockOn = (project.visualKinds ?? []).includes('stock');
  let order = plan.scenes.map((_, i) => i);
  const edits = {}; // original scene index → field edits
  const dirty = () => { saveBtn.disabled = !editable; status.textContent = editable ? 'Unsaved changes' : ''; };
  const set = (i, key, value) => { (edits[i] ??= {})[key] = value; dirty(); };

  const list = el('div', { class: 'vs-scenes' });
  const status = el('span', { class: 'vs-status' });
  const saveBtn = el('button', { class: 'vs-btn vs-primary', disabled: true }, 'Save storyboard');
  saveBtn.addEventListener('click', async () => {
    const patch = {};
    if (Object.keys(edits).length) patch.scenes = edits;
    if (order.some((v, k) => v !== k)) patch.order = order;
    saveBtn.disabled = true;
    status.textContent = 'Saving…';
    try { await onSave(patch); } catch (err) { saveBtn.disabled = false; status.textContent = err.message; }
  });

  let dragFrom = null;
  const isDirty = () => Object.keys(edits).length > 0 || order.some((v, k) => v !== k);

  function sceneCard(i, pos) {
    const s = plan.scenes[i];
    const e = applyMediaRule(s, { ...s, ...(edits[i] ?? {}) });
    const bookend = s.type === 'title' || s.type === 'outro';
    const slot = project.slots?.[i];
    const body = el('div', { class: 'vs-scene-body' });
    const ro = !editable;

    const speech = el('textarea', { class: 'vs-input', rows: 3, disabled: ro, value: e.speech ?? '' });
    const count = el('span', { class: 'vs-hint' });
    const countWords = () => { const n = words(speech.value); count.textContent = `${n}/${MAX_SPEECH_WORDS} words`; count.classList.toggle('vs-over', n > MAX_SPEECH_WORDS); };
    speech.addEventListener('input', () => { countWords(); set(i, 'speech', speech.value); });
    countWords();
    // Bookends may speak too (e.g. an outro tagline); empty means a silent card.
    body.append(field(bookend ? 'Voiceover (optional)' : 'Voiceover', speech, count));

    if (!bookend && plan.presenter) {
      // Presenter on/off for this scene (lip-synced to its voiceover in the full render).
      const on = el('input', { type: 'checkbox', disabled: ro, checked: e.type === 'presenter' });
      on.addEventListener('change', () => { set(i, 'type', on.checked ? 'presenter' : 'narrated'); rerender(); });
      body.append(el('label', { class: 'vs-check' }, on, ' Presenter on this scene', el('span', { class: 'vs-hint' }, ' — lip-synced in the host circle; ~3-4 GPU min per second of speech')));
    }

    const headline = el('input', { class: 'vs-input', disabled: ro, value: e.headline ?? '' });
    headline.addEventListener('input', () => set(i, 'headline', headline.value));
    body.append(field('Headline', headline, 'wrap a word in *asterisks* to highlight it'));

    if (!bookend && library.length) {
      // Each image can be shown in one scene only.
      const taken = new Set(order.filter(k => k !== i).map(k => (edits[k] && 'media' in edits[k] ? edits[k].media : plan.scenes[k].media)).filter(Boolean));
      const shows = el('select', { class: 'vs-input', disabled: ro },
        el('option', { value: '', selected: !e.media }, 'No image (the video\'s backdrop)'),
        library.map(m => el('option', { value: m.id, selected: e.media === m.id, disabled: taken.has(m.id) }, `${m.name} — ${m.kind}${taken.has(m.id) ? ' (used in another scene)' : ''}`)));
      shows.addEventListener('change', () => {
        const ed = (edits[i] ??= {});
        ed.media = shows.value;
        // The backend picks the layout for a newly shown image (as the planner does).
        for (const k of ['layout', 'visual', 'image_prompt']) delete ed[k];
        dirty();
        rerender();
      });
      const shown = library.find(m => m.id === e.media);
      body.append(field('Shows', shows, shown ? null : 'pick a screenshot / photo from this video\'s media'));
      if (shown?.url) body.append(el('img', { class: 'vs-scene-media', src: shown.url, alt: shown.name, loading: 'lazy' }));
    }

    const visualKind = e.visual?.kind ?? 'layout';
    if (!bookend && !e.media) {
      const kind = el('select', { class: 'vs-input', disabled: ro },
        el('option', { value: 'layout', selected: visualKind === 'layout' }, 'Standard layout'),
        el('option', { value: 'diagram', selected: visualKind === 'diagram' }, 'Diagram'),
        el('option', { value: 'three', selected: visualKind === 'three' }, '3D'),
        el('option', { value: 'blender', selected: visualKind === 'blender' }, 'Cinematic 3D clip (Blender)'),
        stockOn || visualKind === 'stock' ? el('option', { value: 'stock', selected: visualKind === 'stock' }, 'Stock footage (real video)') : null,
        el('option', { value: 'generated', selected: visualKind === 'generated' }, 'Generated footage (AI video)'));
      kind.addEventListener('change', () => {
        const points = (e.steps?.length ? e.steps : e.bullets).slice(0, 5);
        set(i, 'visual', kind.value === 'diagram'
          ? { kind: 'diagram', spec: { layout: 'flow', nodes: points.slice(0, 4).map(label => ({ label })) } }
          : kind.value === 'three' ? { kind: 'three', spec: { template: 'orbit-reveal', items: points.length >= 2 ? points : ['First point', 'Second point'] } }
            : kind.value === 'blender' ? { kind: 'blender', spec: { template: 'text-3d', hdri: 'studio' } }
              : kind.value === 'stock' ? { kind: 'stock', spec: { query: String(e.headline ?? '').replace(/\*/g, '').slice(0, 60) } }
              : kind.value === 'generated' ? { kind: 'generated', spec: { shot: String(e.visual_idea || e.speech || '').slice(0, 300), cast: true, camera: 'push-in', grade: 'none', ambience: 0.6 } }
              : { kind: 'layout', spec: {} });
        rerender();
      });
      body.append(field('Graphics', kind));
    }

    if (visualKind === 'generated') body.append(...generatedFields(e.visual.spec ?? {}, (spec) => set(i, 'visual', { kind: 'generated', spec }), { ro, still: project.generatedStills?.[i], still2: project.generatedSplitStills?.[i], rerender }));
    else if (visualKind === 'stock') {
      const spec = e.visual.spec ?? {};
      const query = el('input', { class: 'vs-input', disabled: ro, value: spec.query ?? '', placeholder: 'e.g. server room blue lights' });
      const another = el('button', { class: 'vs-btn', disabled: ro, title: 'Use the next search result instead (save, then rebuild the animatic)' }, 'Another clip');
      query.addEventListener('input', () => set(i, 'visual', { kind: 'stock', spec: { query: query.value } }));
      another.addEventListener('click', () => { set(i, 'visual', { kind: 'stock', spec: { query: query.value, skip: ((spec.skip ?? 0) + 1) % 10 } }); rerender(); });
      const credit = project.stockCredits?.[i];
      body.append(field('Footage search', query, '2-5 words describing the shot; no brand names. Fetched when the animatic is built'),
        el('div', { class: 'vs-row' }, another, credit
          ? el('span', { class: 'vs-hint' }, 'Video by ', el('a', { href: /^https:\/\//.test(credit.page ?? '') ? credit.page : undefined, target: '_blank', rel: 'noopener noreferrer' }, credit.author || 'unknown'), ` on ${credit.provider === 'pexels' ? 'Pexels' : 'Pixabay'}`)
          : el('span', { class: 'vs-hint' }, spec.skip ? `result ${spec.skip + 1}` : 'not fetched yet')));
    } else if (visualKind === 'blender') {
      const spec = e.visual.spec ?? {};
      const hasLogo = (project.images ?? []).some(m => m.kind === 'logo');
      const photos = library.filter(m => m.kind !== 'video');
      const tpl = el('select', { class: 'vs-input', disabled: ro }, Object.entries(BLENDER_TEMPLATES).map(([k, v]) => el('option', {
        value: k, selected: spec.template === k, disabled: (k === 'logo-3d' && !hasLogo) || (k === 'product-hero' && !photos.length),
      }, `${v}${k === 'logo-3d' && !hasLogo ? ' — attach a logo first' : ''}${k === 'product-hero' && !photos.length ? ' — add a photo first' : ''}`)));
      const hdri = el('select', { class: 'vs-input', disabled: ro }, Object.entries(HDRIS).map(([k, v]) => el('option', { value: k, selected: (spec.hdri ?? 'studio') === k }, v)));
      const text = el('input', { class: 'vs-input', disabled: ro, value: spec.text ?? e.headline ?? '' });
      const photo = el('select', { class: 'vs-input', disabled: ro }, photos.map(m => el('option', { value: m.id, selected: spec.image === m.id }, `${m.name} — ${m.kind}`)));
      const parts = el('textarea', { class: 'vs-input', rows: 4, disabled: ro, value: itemsToText(spec.items ?? (e.steps?.length ? e.steps : e.bullets).map(label => ({ label }))) });
      const update = () => {
        const t = tpl.value;
        set(i, 'visual', { kind: 'blender', spec: { template: t, hdri: hdri.value, ...(t === 'text-3d' ? { text: text.value } : {}), ...(t === 'product-hero' ? { image: photo.value || photos[0]?.id } : {}), ...(t === 'isometric-scene' ? { items: textToItems(parts.value) } : {}) } });
      };
      tpl.addEventListener('change', () => { update(); rerender(); });
      for (const x of [hdri, photo]) x.addEventListener('change', update);
      text.addEventListener('input', update);
      parts.addEventListener('input', update);
      body.append(field('Blender template', tpl, 'the animatic shows one rendered frame; the clip (~2 min per scene on the GPU) is made in the full render'),
        field('Lighting', hdri));
      if (spec.template === 'text-3d') body.append(field('3D text', text, 'up to 48 characters; *asterisks* mark accent words'));
      if (spec.template === 'product-hero') body.append(field('Product photo', photo, 'a clear photo on a plain background makes the best 3D model'));
      if (spec.template === 'logo-3d') body.append(el('div', { class: 'vs-hint' }, 'Uses the logo attached to this video.'));
      if (spec.template === 'isometric-scene') body.append(field('Parts (one per line, in speaking order)', parts, `2-5, a few words each; "Label | ${photos[0]?.id ?? 'img1'}" makes that part a 3D model of the photo (up to 2)`));
    } else if (visualKind === 'three') {
      const spec = e.visual.spec ?? {};
      const hasLogo = (project.images ?? []).some(m => m.kind === 'logo');
      const photos = library.filter(m => m.kind !== 'video');
      const tpl = el('select', { class: 'vs-input', disabled: ro }, Object.entries(THREE_TEMPLATES).map(([k, v]) => el('option', {
        value: k, selected: spec.template === k, disabled: (LOGO_TEMPLATES.includes(k) && !hasLogo) || (k === 'product-turntable' && !photos.length),
      }, `${v}${LOGO_TEMPLATES.includes(k) && !hasLogo ? ' — attach a logo first' : ''}${k === 'product-turntable' && !photos.length ? ' — add a photo first' : ''}`)));
      const items = el('textarea', { class: 'vs-input', rows: 4, disabled: ro, value: (spec.items ?? []).join('\n') });
      const photo = el('select', { class: 'vs-input', disabled: ro }, photos.map(m => el('option', { value: m.id, selected: spec.image === m.id }, `${m.name} — ${m.kind}`)));
      const update = () => {
        const t = tpl.value;
        set(i, 'visual', { kind: 'three', spec: { template: t, ...(['orbit-reveal', 'exploded-view'].includes(t) ? { items: lines(items.value) } : {}), ...(t === 'product-turntable' ? { image: photo.value || photos[0]?.id } : {}) } });
      };
      tpl.addEventListener('change', () => { update(); rerender(); });
      items.addEventListener('input', update);
      photo.addEventListener('change', update);
      body.append(field('3D template', tpl, 'rendered live in the animatic; product models are made in the full render (Hunyuan3D, ~3 min)'));
      if (['orbit-reveal', 'exploded-view'].includes(spec.template)) body.append(field(spec.template === 'exploded-view' ? 'Layers (one per line, top first)' : 'Panels (one per line, in speaking order)', items, '2-5, a few words each'));
      if (spec.template === 'product-turntable') body.append(field('Product photo', photo, 'a clear photo of the product on a plain background works best'));
      if (LOGO_TEMPLATES.includes(spec.template)) body.append(el('div', { class: 'vs-hint' }, 'Uses the logo attached to this video (traced into a 3D outline).'));
    } else if (visualKind === 'diagram') {
      const spec = e.visual.spec ?? {};
      const dl = el('select', { class: 'vs-input', disabled: ro }, ['flow', 'cycle', 'hub'].map(v => el('option', { value: v, selected: spec.layout === v }, v)));
      const nodes = el('textarea', { class: 'vs-input', rows: 4, disabled: ro, value: (spec.nodes ?? []).map(n => n.label).join('\n') });
      const edges = el('textarea', { class: 'vs-input', rows: 3, disabled: ro, value: edgesToText({ nodes: spec.nodes ?? [], edges: spec.edges ?? [] }) });
      const update = () => set(i, 'visual', { kind: 'diagram', spec: { layout: dl.value, nodes: lines(nodes.value).map(label => ({ label })), edges: textToEdges(edges.value) } });
      for (const x of [dl, nodes, edges]) x.addEventListener('input', update);
      dl.addEventListener('change', update);
      body.append(field('Diagram layout', dl, 'flow = left to right, cycle = a loop, hub = first box in the middle'),
        field('Boxes (one per line, in speaking order)', nodes, '2-7 boxes, a few words each'),
        field('Arrows', edges, 'one per line: Box A -> Box B : optional label (empty = connect in order)'));
    } else if (!bookend) {
      const layout = el('select', { class: 'vs-input', disabled: ro },
        Object.entries(LAYOUTS).filter(([k]) => (e.media ? ['showcase', 'bullets'].includes(k) : k !== 'showcase')).map(([k, v]) => el('option', { value: k, selected: e.layout === k }, v)));
      layout.addEventListener('change', () => { set(i, 'layout', layout.value); rerender(); });
      body.append(field('Layout', layout));
      if (e.layout === 'steps') {
        const steps = el('textarea', { class: 'vs-input', rows: 3, disabled: ro, value: (e.steps ?? []).join('\n') });
        steps.addEventListener('input', () => set(i, 'steps', lines(steps.value)));
        body.append(field('Steps (one per line)', steps, 'up to 4'));
      } else if (e.layout === 'stat') {
        const st = e.stat ?? {};
        const to = el('input', { class: 'vs-input vs-narrow', type: 'number', disabled: ro, value: st.to ?? '' });
        const suffix = el('input', { class: 'vs-input vs-narrow', disabled: ro, value: st.suffix ?? '' });
        const label = el('input', { class: 'vs-input', disabled: ro, value: st.label ?? '' });
        const upd = () => set(i, 'stat', to.value === '' ? null : { from: 0, to: Number(to.value), prefix: st.prefix ?? '', suffix: suffix.value, label: label.value });
        for (const x of [to, suffix, label]) x.addEventListener('input', upd);
        body.append(el('div', { class: 'vs-row' }, field('Number', to), field('Suffix', suffix)), field('Label', label, 'must come from the brief — never invented'));
      } else if (e.layout === 'compare') {
        const c = e.compare ?? {};
        const lt = el('input', { class: 'vs-input', disabled: ro, value: c.left_title ?? 'Before' });
        const l = el('textarea', { class: 'vs-input', rows: 2, disabled: ro, value: (c.left ?? []).join('\n') });
        const rt = el('input', { class: 'vs-input', disabled: ro, value: c.right_title ?? 'After' });
        const r = el('textarea', { class: 'vs-input', rows: 2, disabled: ro, value: (c.right ?? []).join('\n') });
        const upd = () => set(i, 'compare', { left_title: lt.value, left: lines(l.value), right_title: rt.value, right: lines(r.value) });
        for (const x of [lt, l, rt, r]) x.addEventListener('input', upd);
        body.append(el('div', { class: 'vs-cols' }, el('div', {}, field('Left title', lt), field('Left points', l)), el('div', {}, field('Right title', rt), field('Right points', r))));
      }
    }
    if (!['diagram', 'three', 'blender', 'generated'].includes(visualKind) && !['steps', 'stat', 'compare', 'statement'].includes(e.layout)) {
      const bullets = el('textarea', { class: 'vs-input', rows: 2, disabled: ro, value: (e.bullets ?? []).join('\n') });
      bullets.addEventListener('input', () => set(i, 'bullets', lines(bullets.value)));
      body.append(field(bookend ? (s.type === 'outro' ? 'Button text / subline (one per line)' : 'Subtitle') : 'Bullets (one per line)', bullets, bookend ? null : 'up to 3, a few words each'));
    }
    if (!bookend && !e.media && visualKind !== 'generated') {
      const img = el('textarea', { class: 'vs-input', rows: 2, disabled: ro, value: e.image_prompt ?? '' });
      img.addEventListener('input', () => set(i, 'image_prompt', img.value));
      body.append(field('Own background (optional)', img, 'every scene shares the video\'s world backdrop; regenerate one in the asset bin below to give this scene its own'));
    }
    // Asset bin: what's saved on the server (unsaved text edits start a new bin when saved).
    if (assets) body.append(renderAssetBin(project, i, { ...assets, canChange: assetsChangeable, dirty: isDirty }) ?? '');

    const middle = pos > 0 && pos < order.length - 1;
    const move = (d) => { const j = pos + d; if (j < 1 || j > order.length - 2) return; [order[pos], order[j]] = [order[j], order[pos]]; dirty(); rerender(); };
    const tools = el('div', { class: 'vs-scene-tools' },
      middle && editable ? el('button', { class: 'vs-icon', title: 'Move up', onclick: () => move(-1), disabled: pos <= 1 }, '↑') : null,
      middle && editable ? el('button', { class: 'vs-icon', title: 'Move down', onclick: () => move(1), disabled: pos >= order.length - 2 }, '↓') : null,
      middle && editable ? el('button', { class: 'vs-icon', title: 'Remove scene', onclick: () => { order.splice(pos, 1); dirty(); rerender(); } }, '✕') : null);
    const card = el('section', { class: `vs-scene vs-scene-${s.type}` },
      el('header', { class: 'vs-scene-head' },
        middle && editable ? el('span', { class: 'vs-grip', title: 'Drag to reorder', draggable: 'true' }, '⠿') : null,
        el('span', { class: 'vs-scene-num' }, String(pos + 1)),
        el('span', { class: 'vs-tag' }, e.type),
        slot ? el('span', { class: 'vs-muted' }, `${fmtTime(slot.start)} · ${slot.duration.toFixed(1)}s`) : null,
        e.media ? el('span', { class: 'vs-tag' }, 'image') : null,
        e.visual?.rejected ? el('span', { class: 'vs-warn', title: e.visual.rejected }, 'visual fell back') : null,
        tools),
      body);
    if (middle && editable) {
      // Drag by the grip; drop anywhere on another middle card.
      const grip = card.querySelector('.vs-grip');
      grip.addEventListener('dragstart', (ev) => { dragFrom = pos; ev.dataTransfer?.setData('text/plain', String(pos)); card.classList.add('vs-dragging'); });
      grip.addEventListener('dragend', () => { dragFrom = null; card.classList.remove('vs-dragging'); });
      card.addEventListener('dragover', (ev) => { if (dragFrom !== null && dragFrom !== pos) { ev.preventDefault(); card.classList.add('vs-drop'); } });
      card.addEventListener('dragleave', () => card.classList.remove('vs-drop'));
      card.addEventListener('drop', (ev) => {
        ev.preventDefault();
        card.classList.remove('vs-drop');
        if (dragFrom === null || dragFrom === pos) return;
        const [moved] = order.splice(dragFrom, 1);
        order.splice(pos, 0, moved);
        dragFrom = null;
        dirty();
        rerender();
      });
    }
    return card;
  }

  function rerender() {
    list.replaceChildren(...order.map((i, pos) => sceneCard(i, pos)));
  }
  rerender();

  return el('div', { class: 'vs-storyboard' },
    editable ? null : el('div', { class: 'vs-banner' }, project.busy ? 'Working on this video — editing is paused.' : `The storyboard can be edited at the storyboard stage or after the render (this video is: ${project.stage}).`),
    list,
    el('div', { class: 'vs-sticky' }, saveBtn, status));
}
