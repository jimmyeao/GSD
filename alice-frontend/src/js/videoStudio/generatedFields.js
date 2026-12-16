/**
 * Storyboard editor fields for a "generated" (AI footage) scene: the shot,
 * whether the founder/cast is in it, camera, grade, ambience, and a re-roll
 * of its still, and an optional split screen (a second shot for the right
 * half — two futures side by side). The server validates the spec
 * (visuals/generated.js).
 */

import { el } from './dom.js';

const CAMERAS = [['push-in', 'Slow push-in'], ['pan', 'Pan'], ['handheld', 'Handheld'], ['static', 'Static'], ['orbit', 'Orbit']];
const GRADES = [['none', 'Natural'], ['cold', 'Cold / flat (the worse outcome)'], ['warm', 'Warm / bright (the better outcome)']];

const field = (label, input, hint) => el('label', { class: 'vs-field' }, el('span', { class: 'vs-field-label' }, label), input, hint ? el('span', { class: 'vs-hint' }, hint) : null);
const select = (opts, value, ro) => el('select', { class: 'vs-input', disabled: ro }, opts.map(([v, label]) => el('option', { value: v, selected: v === value }, label)));

/**
 * @param {object} spec  current spec
 * @param {(spec: object) => void} onChange
 * @param {{ ro: boolean, still?: string, still2?: string, rerender: () => void }} o  still/still2 = URLs of the current stills (left/right half)
 * @returns {HTMLElement[]}
 */
export function generatedFields(spec, onChange, { ro, still, still2, rerender }) {
  let cur = { cast: true, camera: 'push-in', grade: 'none', ambience: 0.6, ...spec };
  const update = (patch) => { cur = { ...cur, ...patch }; onChange(cur); };
  const shot = el('textarea', { class: 'vs-input', rows: 3, disabled: ro, value: cur.shot ?? '', placeholder: 'Who is in frame, where, doing what, and the light — e.g. "the founder alone at his desk at 2am, lit by his laptop"' });
  shot.addEventListener('input', () => update({ shot: shot.value }));
  const cast = el('input', { type: 'checkbox', checked: cur.cast !== false, disabled: ro });
  cast.addEventListener('change', () => update({ cast: cast.checked }));
  const camera = select(CAMERAS, cur.camera, ro);
  camera.addEventListener('change', () => update({ camera: camera.value }));
  const grade = select(GRADES, cur.grade, ro);
  grade.addEventListener('change', () => update({ grade: grade.value }));
  const amb = el('input', { type: 'range', min: 0, max: 100, step: 5, value: Math.round((cur.ambience ?? 0.6) * 100), disabled: ro });
  const ambLabel = el('span', { class: 'vs-hint' }, amb.value === '0' ? 'muted' : `${amb.value}%`);
  amb.addEventListener('input', () => { ambLabel.textContent = amb.value === '0' ? 'muted' : `${amb.value}%`; update({ ambience: Number(amb.value) / 100 }); });
  const splitOn = el('input', { type: 'checkbox', checked: !!cur.split, disabled: ro });
  const splitShot = el('textarea', { class: 'vs-input', rows: 3, disabled: ro, value: cur.split?.shot ?? '', placeholder: 'The other future from the same moment — e.g. "the founder steps through the stage door alone, smiling"' });
  const splitCast = el('input', { type: 'checkbox', checked: cur.split?.cast !== false, disabled: ro });
  const splitGrade = select(GRADES, cur.split?.grade ?? 'warm', ro);
  const splitBox = el('div', { class: 'vs-subfields' },
    field('Right-half shot', splitShot, 'The left half is the shot above (the worse path); this is the better one. Both start from the same moment.'),
    el('div', { class: 'vs-cols' }, el('label', { class: 'vs-row' }, splitCast, el('span', {}, 'Main character in this half')), field('Grade', splitGrade)));
  splitBox.hidden = !cur.split;
  const setSplit = () => update({ split: splitOn.checked ? { shot: splitShot.value, cast: splitCast.checked, grade: splitGrade.value } : null });
  splitOn.addEventListener('change', () => {
    splitBox.hidden = !splitOn.checked;
    if (splitOn.checked && cur.grade === 'none') { cur.grade = 'cold'; grade.value = 'cold'; }
    setSplit();
  });
  splitShot.addEventListener('input', setSplit);
  splitCast.addEventListener('change', setSplit);
  splitGrade.addEventListener('change', setSplit);
  const reroll = el('button', { class: 'vs-btn', disabled: ro, title: 'Make a new still for this shot (save, then rebuild the animatic)' }, 'Re-roll still');
  reroll.addEventListener('click', () => { update({ take: ((cur.take ?? 0) + 1) % 10 }); rerender(); });
  return [
    ...(still || still2 ? [el('div', { class: 'vs-row' }, ...[still, still2].filter(Boolean).map(src => el('img', { class: 'vs-scene-media', src, alt: 'Generated still', loading: 'lazy', style: still2 ? 'width: 49%' : '' })))] : []),
    field('Shot', shot, 'Made into a still for the storyboard, then animated in the full render. No text or brand names.'),
    el('label', { class: 'vs-row' }, cast, el('span', {}, 'Main character in shot (keeps their face)')),
    el('div', { class: 'vs-cols' }, field('Camera', camera), field('Grade', grade)),
    field('Clip sound (ambience)', el('div', { class: 'vs-row' }, amb, ambLabel), 'the generated clip\'s own sound, under the voiceover'),
    el('label', { class: 'vs-row' }, splitOn, el('span', {}, 'Split screen — two futures side by side')),
    splitBox,
    el('div', { class: 'vs-row' }, reroll, el('span', { class: 'vs-hint' }, cur.take ? `take ${cur.take + 1}` : still ? 'current still' : 'still made when the animatic is built')),
  ];
}
