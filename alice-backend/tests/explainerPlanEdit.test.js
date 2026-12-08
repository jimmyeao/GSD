import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { applyPlanEdit, PlanEditError } from '../src/agents/explainer/planEdit.js';

const scene = (over) => ({ type: 'narrated', layout: 'bullets', stat: null, steps: [], compare: null, media: '', speech: 'Some words here.', headline: 'Head', bullets: ['A'], image_prompt: 'photo', visual_idea: '', sfx: '', visual: { kind: 'layout', spec: {} }, ...over });
const plan = () => ({
  title: 'T', style: 'midnight', palette: { bg: '#000000', text: '#ffffff', accent: '#4f8cff' },
  scenes: [scene({ type: 'title', layout: 'title', speech: '' }), scene({ headline: 'One' }), scene({ headline: 'Two', media: 'img1', layout: 'showcase', image_prompt: '' }), scene({ headline: 'Three' }), scene({ type: 'outro', layout: 'cta', speech: '' })],
});
const bad = (patch, re) => assert.throws(() => applyPlanEdit(plan(), patch), (e) => e instanceof PlanEditError && re.test(e.message));

describe('storyboard edits', () => {
  it('never mutates the original plan', () => {
    const p = plan();
    const before = structuredClone(p);
    applyPlanEdit(p, { title: 'New', scenes: { 1: { headline: 'Changed' } }, order: [0, 3, 1, 2, 4] });
    assert.deepEqual(p, before);
  });

  it('applies style, theme and accent with validation', () => {
    const p = applyPlanEdit(plan(), { style: 'sketch', theme: { palette: 'saas-general', fonts: null }, accent: '#AA3300' });
    assert.equal(p.style, 'sketch');
    assert.deepEqual(p.theme, { palette: 'saas-general', fonts: null });
    assert.equal(p.palette.accent, '#aa3300');
    assert.equal(applyPlanEdit(p, { theme: null }).theme, undefined);
    bad({ style: 'vaporwave' }, /unknown style/);
    bad({ theme: { palette: 'nope' } }, /unknown theme/);
    bad({ accent: 'red' }, /#rrggbb/);
  });

  it('holds scene text to the planner limits', () => {
    const long = Array.from({ length: 60 }, (_, i) => `w${i}`).join(' ');
    const p = applyPlanEdit(plan(), { scenes: { 1: { speech: long, headline: `${long}.`, bullets: ['a b c d e f g h', '', 'x', 'y', 'z'] } } });
    const s = p.scenes[1];
    assert.equal(s.speech.split(' ').length, 28);
    assert.equal(s.headline.split(' ').length, 7);
    assert.deepEqual(s.bullets.map(b => b.split(' ').length), [6, 1, 1]);
    bad({ scenes: { 1: { speech: '' } } }, /need speech/);
  });

  it('validates layouts and visuals per scene type', () => {
    assert.equal(applyPlanEdit(plan(), { scenes: { 1: { layout: 'steps' } } }).scenes[1].layout, 'steps');
    bad({ scenes: { 1: { layout: 'title' } } }, /unknown layout/);
    bad({ scenes: { 1: { layout: 'showcase' } } }, /needs an attached screenshot/);
    const d = applyPlanEdit(plan(), { scenes: { 3: { visual: { kind: 'diagram', spec: { nodes: ['In', 'Out'] } } } } }).scenes[3].visual;
    assert.equal(d.kind, 'diagram');
    bad({ scenes: { 3: { visual: { kind: 'diagram', spec: { nodes: ['one'] } } } } }, /visual: diagram: needs at least 2/);
    bad({ scenes: { 0: { visual: { kind: 'diagram', spec: {} } } } }, /standard layout/);
    bad({ scenes: { 2: { visual: { kind: 'diagram', spec: {} } } } }, /standard layout/);
    // a bookend's layout edit is ignored, not an error
    assert.equal(applyPlanEdit(plan(), { scenes: { 4: { layout: 'bullets' } } }).scenes[4].layout, 'cta');
  });

  it('reorders and drops middle scenes, keeping the bookends', () => {
    assert.deepEqual(applyPlanEdit(plan(), { order: [0, 3, 1, 4] }).scenes.map(s => s.headline), ['Head', 'Three', 'One', 'Head']);
    bad({ order: [1, 0, 2, 3, 4] }, /title stays first/);
    bad({ order: [0, 1, 1, 4] }, /distinct/);
    bad({ order: [0, 9, 4] }, /distinct/);
    bad({ order: [0, 4] }, /spoken scene/);
  });

  it('rejects malformed patches outright', () => {
    for (const p of [null, [], 'x']) bad(p, /must be an object/);
    bad({ scenes: [] }, /keyed by scene index/);
    bad({ scenes: { 7: {} } }, /no scene 7/);
    bad({ scenes: { 1: 'x' } }, /must be an object/);
    bad({ title: '   ' }, /must not be empty/);
  });
});

describe('scene media (media library)', () => {
  const library = [{ id: 'img1', kind: 'screenshot' }, { id: 'img2', kind: 'photo' }, { id: 'logo1', kind: 'logo' }];
  const edit = (patch) => applyPlanEdit(plan(), patch, { media: library });

  it('shows a library image on a narrated scene (showcase, no AI background)', () => {
    const steps = applyPlanEdit(plan(), { scenes: { 1: { layout: 'steps' } } });
    const s = applyPlanEdit(steps, { scenes: { 1: { media: 'img2' } } }, { media: library }).scenes[1];
    assert.throws(() => edit({ scenes: { 1: { media: 'img2', layout: 'steps' } } }), /Screenshot or Bullets/);
    assert.equal(s.media, 'img2');
    assert.equal(s.image_prompt, '');
    assert.equal(s.layout, 'showcase', 'like the planner: showcase unless it is already bullets');
    assert.equal(edit({ scenes: { 1: { media: 'img2' } } }).scenes[1].layout, 'bullets');
    assert.equal(s.visual.kind, 'layout');
  });

  it('clearing the image goes back to bullets and allows a background prompt', () => {
    const s = edit({ scenes: { 2: { media: '', image_prompt: 'calm office' } } }).scenes[2];
    assert.equal(s.media, '');
    assert.equal(s.layout, 'bullets');
    assert.equal(s.image_prompt, 'calm office');
  });

  it('rejects unknown ids, logos, non-narrated scenes and an image used twice', () => {
    const no = (patch, re) => assert.throws(() => edit(patch), (e) => e instanceof PlanEditError && re.test(e.message));
    no({ scenes: { 1: { media: 'img9' } } }, /unknown image/);
    no({ scenes: { 1: { media: 'logo1' } } }, /unknown image/);
    no({ scenes: { 0: { media: 'img2' } } }, /title and outro/);
    no({ scenes: { 1: { media: 'img1' } } }, /one scene only/);
    // Moving the image from scene 2 to scene 1 in one patch is fine.
    assert.equal(edit({ scenes: { 1: { media: 'img1' }, 2: { media: '' } } }).scenes[1].media, 'img1');
  });
});
