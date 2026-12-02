import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { seedOf, roughPaths, roughSvg, drawTween } from '../src/agents/explainer/sketch.js';
import { resolveStyle, fontFaceCss, FONT_FILES, STYLE_IDS, STYLE_FONTS } from '../src/agents/explainer/styles.js';
import { LAYOUTS, buildLayoutHtml } from '../src/agents/explainer/layouts.js';
import { staticCheck } from '../src/agents/explainer/sceneWriter.js';
import { buildIndexHtml } from '../src/agents/explainer/timeline.js';

const FONT_DIR = fileURLToPath(new URL('../data/fonts/', import.meta.url));
const sketch = resolveStyle({ style: 'sketch', palette: { accent: '#e8590c' } });
const scene = (over = {}) => ({ type: 'narrated', headline: 'Big *idea* here', bullets: ['Fast setup', 'Live data'], steps: ['Connect', 'Pick', 'Share'],
  stat: { from: 0, to: 87, prefix: '', suffix: '%', label: 'less time' },
  compare: { left_title: 'Before', left: ['Hours'], right_title: 'After', right: ['One click'] }, ...over });
const ctx = { style: sketch, duration: 6, canvas: { width: 1680, height: 760 }, mediaFile: 'assets/shot.png', mediaSize: { width: 1600, height: 1000 } };

describe('rough primitives', () => {
  const rect = (seed) => ({ type: 'rectangle', args: [0, 0, 200, 100], opts: { seed, roughness: 1.3 } });

  it('seeds are stable, non-zero and differ per id', () => {
    assert.equal(seedOf('scene-1-c0'), seedOf('scene-1-c0'));
    assert.notEqual(seedOf('scene-1-c0'), seedOf('scene-1-c1'));
    assert.ok(seedOf('') > 0);
  });

  it('a fixed seed gives byte-identical paths; another seed a different wobble', () => {
    assert.deepEqual(roughPaths(rect(7)), roughPaths(rect(7)));
    assert.notEqual(roughPaths(rect(7))[0].d, roughPaths(rect(8))[0].d);
  });

  it('refuses an unseeded (random) shape and unknown shapes', () => {
    assert.throws(() => roughPaths({ type: 'rectangle', args: [0, 0, 10, 10], opts: {} }), /fixed seed/);
    assert.throws(() => roughPaths({ type: 'blob', args: [], opts: { seed: 1 } }), /unknown rough shape/);
  });

  it('keeps coordinates short and separates outlines (drawn on) from fills (faded in)', () => {
    const svg = roughSvg({ id: 'x', width: 200, height: 100, shapes: [{ ...rect(3), opts: { seed: 3, fill: '#ff0000', fillStyle: 'hachure' } }] });
    assert.doesNotMatch(svg, /\d\.\d{2,}/);
    assert.match(svg, /class="rk-s"[^>]*pathLength="1" stroke-dasharray="1" stroke-dashoffset="1"/);
    assert.match(svg, /class="rk-f"[^>]*stroke="#ff0000"/);
    assert.doesNotMatch(svg.match(/<path class="rk-f"[^>]*>/)[0], /pathLength/);
  });

  it('only tweens the fill when asked (a missing target is a hyperframes runtime warning)', () => {
    assert.doesNotMatch(drawTween('#a', 1), /rk-f/);
    assert.match(drawTween('#a', 1, { fill: true }), /tl\.fromTo\("#a \.rk-f"/);
  });
});

describe('sketch style', () => {
  it('is a selectable preset with bundled fonts that exist on disk', () => {
    assert.ok(STYLE_IDS.includes('sketch'));
    assert.ok(STYLE_FONTS.includes('Caveat') && STYLE_FONTS.includes('Kalam'));
    for (const { file } of Object.values(FONT_FILES).flat()) assert.ok(existsSync(FONT_DIR + file), file);
    const css = fontFaceCss(sketch);
    assert.match(css, /@font-face \{ font-family: "Caveat"; src: url\("assets\/fonts\/caveat\.woff2"\)/);
    assert.match(css, /font-family: "Kalam"[^}]*font-weight: 700/);
    assert.equal(fontFaceCss(resolveStyle({ style: 'midnight' })), '');
  });

  for (const layout of LAYOUTS) {
    it(`${layout}: passes the scene lint and is deterministic`, () => {
      // showcase needs an attached screenshot (other layouts with one become showcase)
      const sc = scene(layout === 'showcase' ? { layout, media: 'img1' } : { layout });
      const html = buildLayoutHtml('scene-2', sc, ctx);
      assert.equal(html, buildLayoutHtml('scene-2', sc, ctx));
      assert.deepEqual(staticCheck(html, 'scene-2', 'Kalam', null, { duration: 6, allowImgSrc: [ctx.mediaFile] }), []);
      assert.match(html, /@font-face \{ font-family: "Caveat"/);
    });
  }

  it('draws rough card outlines (and the accent outline on the compare winner)', () => {
    const steps = buildLayoutHtml('scene-2', scene({ layout: 'steps' }), ctx);
    assert.equal(steps.match(/<svg id="scene-2-c\d-rk"/g).length, 3);
    assert.match(steps, /tl\.fromTo\("#scene-2-c2-rk \.rk-s"/);
    const cmp = buildLayoutHtml('scene-2', scene({ layout: 'compare' }), ctx);
    assert.match(cmp, /<svg id="scene-2-r-rk"[^>]*>.*?stroke="#e8590c"/);
    assert.doesNotMatch(cmp, /outline: 3px solid/);
  });

  it('highlights with a marker stroke and leaves other presets unchanged', () => {
    assert.match(buildLayoutHtml('scene-2', scene({ layout: 'bullets' }), ctx), /\.accent \{ background: linear-gradient/);
    const plain = buildLayoutHtml('scene-2', scene({ layout: 'steps' }), { ...ctx, style: resolveStyle({ style: 'midnight' }) });
    assert.doesNotMatch(plain, /<svg|@font-face/);
  });

  it('root composition declares the fonts and the dot-paper background', () => {
    const html = buildIndexHtml({ title: 'T', style: 'sketch', palette: { accent: '#e8590c' }, scenes: [scene({ type: 'title' }), scene()] }, [{}, {}]);
    assert.match(html, /@font-face \{ font-family: "Kalam"/);
    assert.match(html, /class="dots"/);
  });

  it('the scene lint still rejects any other url()', () => {
    const html = buildLayoutHtml('scene-2', scene({ layout: 'bullets' }), ctx).replace('</style>', '#scene-2-h { background: url("x.png"); }\n</style>');
    assert.ok(staticCheck(html, 'scene-2', 'Kalam', null, {}).includes('no url() or http(s) links'));
  });
});
