import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DESIGN_RULES, designLint, CONTENT_LIMITS } from '../src/agents/explainer/designRules.js';
import { LAYOUTS, buildLayoutHtml, layoutFits } from '../src/agents/explainer/layouts.js';
import { STYLE_IDS, resolveStyle } from '../src/agents/explainer/styles.js';
import { staticCheck, buildScenePrompt } from '../src/agents/explainer/sceneWriter.js';

const midnight = resolveStyle({ style: 'midnight' });
/** A clean LLM-style scene; `css` / `body` / `js` extend it. */
const sceneFile = ({ css = '', body = '', js = '' } = {}) => `<template><style>
  #s-h { font-size: 88px; color: #f5f7ff; }
  #s-b { font-size: 40px; }
${css}
</style><div id="root" data-composition-id="s"><h1 id="s-h">Ship faster</h1><div id="s-b">Fast setup</div>${body}</div>
<script>const tl = gsap.timeline({ paused: true });
  tl.fromTo("#s-h", { opacity: 0 }, { opacity: 1, duration: 0.6 }, 0.2);
  tl.fromTo("#s-b", { opacity: 0 }, { opacity: 1, duration: 0.4 }, 0.9);
${js}
  window.__timelines["s"] = tl;</script></template>`;

describe('design rules', () => {
  it('has ~20 concrete rules', () => {
    assert.ok(DESIGN_RULES.length >= 18 && DESIGN_RULES.length <= 24);
  });

  it('a clean scene passes', () => {
    assert.deepEqual(designLint(sceneFile(), { style: midnight }), []);
  });

  const cases = {
    'tiny text': [{ css: '#s-b { font-size: 16px; }' }, /too small/],
    'too many sizes': [{ css: '.a { font-size: 30px; } .b { font-size: 50px; } .c { font-size: 60px; } .d { font-size: 70px; }' }, /too many text sizes/],
    'wall of text': [{ body: `<p>${'word '.repeat(45)}</p>` }, /too much on-screen text/],
    'tight tracking': [{ css: '#s-h { letter-spacing: -0.08em; }' }, /too tight/],
    'gradient text': [{ css: '#s-h { background: linear-gradient(red, blue); -webkit-background-clip: text; background-clip: text; }' }, /gradient-filled text/],
    glass: [{ css: '.card { backdrop-filter: blur(12px); }' }, /glass/],
    'side stripe': [{ css: '.card { border-left: 6px solid #ff0066; padding: 20px; }' }, /side-stripe/],
    'hard shadow': [{ css: '.card { box-shadow: 8px 8px 0 #000000; }' }, /hard offset/],
    'invisible text': [{ css: '.note { color: #0d1222; }' }, /unreadable on the #0b1020/],
    'everything at once': [{ js: [1, 2, 3, 4, 5, 6].map(k => `  tl.fromTo("#s-x${k}", { opacity: 0 }, { opacity: 1, duration: 0.4 }, 1.5);`).join('\n') }, /same instant \(1\.5s\)/],
  };
  for (const [name, [parts, re]] of Object.entries(cases)) {
    it(`flags ${name}`, () => {
      const problems = designLint(sceneFile(parts), { style: midnight });
      assert.ok(problems.some(p => re.test(p)), problems.join(' | ') || '(nothing flagged)');
    });
  }

  it("allows what a style is made of (Bold Pop's block shadows, text on its own background, glyph borders)", () => {
    assert.deepEqual(designLint(sceneFile({ css: '.card { box-shadow: 10px 10px 0 #ffd400; }' }), { style: resolveStyle({ style: 'boldpop' }) }), []);
    assert.deepEqual(designLint(sceneFile({ css: '.btn { background: #ffd400; color: #111111; }' }), { style: midnight }), []);
    assert.deepEqual(designLint(sceneFile({ css: '.chev { border-right: 3px solid #4f8cff; border-top: 3px solid #4f8cff; }' }), { style: midnight }), []);
  });

  it('the layout library itself passes in every style', () => {
    const scene = (layout) => ({ type: 'narrated', layout, headline: 'Big *idea* here', bullets: ['Fast setup', 'Live data'], steps: ['Connect', 'Pick', 'Share'],
      stat: { from: 0, to: 87, suffix: '%', label: 'less time' }, compare: { left_title: 'Before', left: ['Hours'], right_title: 'After', right: ['One click'] } });
    for (const id of STYLE_IDS) {
      const style = resolveStyle({ style: id });
      for (const layout of LAYOUTS.filter(l => l !== 'showcase')) {
        assert.deepEqual(designLint(buildLayoutHtml('scene-1', scene(layout), { style, duration: 6, canvas: { width: 1680, height: 760 } }), { style }), [], `${id}/${layout}`);
      }
    }
  });
});

describe('design rules in the pipeline', () => {
  it('the creative scene writer is told the rules', () => {
    const [system] = buildScenePrompt('scene-1', { type: 'narrated', headline: 'H', bullets: [] }, { palette: midnight.palette, font: 'Inter', duration: 5, words: [] });
    assert.match(system.content, /Design rules \(follow all of them\):/);
    assert.match(system.content, /One focal point/);
  });

  it('staticCheck runs the design lint only when asked (fresh creative scenes)', () => {
    const html = sceneFile({ css: '#s-b { font-size: 14px; }' });
    assert.ok(!staticCheck(html, 's', 'Inter').some(p => /too small/.test(p)));
    assert.ok(staticCheck(html, 's', 'Inter', null, { design: midnight }).some(p => /too small/.test(p)));
  });

  it('layouts that would turn into a wall of text are not used', () => {
    const long = Array.from({ length: CONTENT_LIMITS.statementWords + 1 }, () => 'word').join(' ');
    assert.ok(!layoutFits('statement', { headline: long, bullets: [] }));
    assert.ok(layoutFits('statement', { headline: 'Spend time on *decisions*', bullets: [] }));
    assert.ok(!layoutFits('stat', { stat: { to: 5, label: 'a label that goes on and on far longer than any stat label should' } }));
  });
});
