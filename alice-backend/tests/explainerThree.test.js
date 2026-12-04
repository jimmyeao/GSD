import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { validateThree, buildThreeHtml, prepareThree, threeKind } from '../src/agents/explainer/visuals/three.js';
import { THREE_TEMPLATES, threeScript } from '../src/agents/explainer/visuals/threeTemplates.js';
import { traceLogo, samplePoints, logoMask, maskToShapes, logoMatte } from '../src/agents/explainer/visuals/logoShape.js';
import { normalizeVisual, visualScripts, phaseKinds, availableVisualKinds } from '../src/agents/explainer/visuals/index.js';
import { buildIndexHtml } from '../src/agents/explainer/timeline.js';
import { FFMPEG, NODE22, HYPERFRAMES_CLI_ARGS, hyperframesEnv } from '../src/agents/explainer/hyperframesCli.js';
import { resolveStyle } from '../src/agents/explainer/styles.js';

const scene = (over) => ({ type: 'narrated', layout: 'bullets', headline: 'How it *works*', speech: 'One two three.', bullets: ['A', 'B'], steps: [], media: '', image_prompt: '', ...over });
const HAS_FFMPEG = existsSync(FFMPEG);

let dir;
before(() => { dir = mkdtempSync(join(tmpdir(), 'three-')); mkdirSync(join(dir, 'assets')); });
after(() => rmSync(dir, { recursive: true, force: true }));

describe('three spec validation', () => {
  it('knows its templates', () => {
    assert.deepEqual(THREE_TEMPLATES.sort(), ['exploded-view', 'logo-extrude', 'orbit-reveal', 'particles-to-logo', 'product-turntable']);
    assert.match(validateThree({ template: 'spinny' }).error, /template must be one of/);
  });
  it('labelled templates take 2-5 clean items, falling back to the scene steps/bullets', () => {
    assert.deepEqual(validateThree({ template: 'orbit-reveal', items: ['<b>Fast</b>', 'Safe', 'Cheap', 'Open', 'Local', 'Sixth'] }).spec.items, ['bFast/b', 'Safe', 'Cheap', 'Open', 'Local']);
    assert.deepEqual(validateThree({ template: 'exploded-view' }, scene({ steps: ['UI', 'API', 'DB'] })).spec.items, ['UI', 'API', 'DB']);
    assert.match(validateThree({ template: 'orbit-reveal', items: ['only'] }, scene({ bullets: [] })).error, /2-5/);
    assert.ok(validateThree({ template: 'exploded-view', items: ['x'.repeat(80), 'y'] }).spec.items[0].length <= 32);
  });
  it('product-turntable needs an image id; logo templates need nothing', () => {
    assert.match(validateThree({ template: 'product-turntable' }).error, /image/);
    assert.match(validateThree({ template: 'product-turntable', image: '../x.png' }).error, /image/);
    assert.deepEqual(validateThree({ template: 'product-turntable', image: 'img3' }).spec, { template: 'product-turntable', image: 'img3' });
    assert.deepEqual(validateThree({ template: 'logo-extrude', items: ['ignored'] }).spec, { template: 'logo-extrude' });
  });
  it('is a registered, multi-phase kind that brings its script', () => {
    assert.ok(availableVisualKinds().includes('three'), 'vendor bundle present (scripts/build-three-vendor.mjs)');
    assert.deepEqual(threeKind.phases, ['cpu', 'gpu']);
    const v = normalizeVisual({ kind: 'three', spec: { template: 'orbit-reveal', items: ['a', 'b'] } }, scene());
    assert.equal(v.kind, 'three');
    const plan = { scenes: [{ visual: { kind: 'layout', spec: {} } }, { visual: v }] };
    assert.deepEqual(visualScripts(plan), ['assets/three.hf.min.js']);
    assert.deepEqual(phaseKinds(plan, 'gpu'), ['three']);
    assert.deepEqual(visualScripts({ scenes: [{ visual: { kind: 'layout', spec: {} } }] }), []);
  });
});

describe('logo tracing', { skip: !HAS_FFMPEG && 'ffmpeg not installed' }, () => {
  let png;
  before(() => {
    png = join(dir, 'logo.png');
    // A blue ring (outline + hole) and a solid bar on white.
    execFileSync(FFMPEG, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=white:s=300x200', '-vf',
      'drawbox=x=40:y=40:w=120:h=120:color=0x2255ee:t=24,drawbox=x=200:y=60:w=60:h=80:color=0x2255ee:t=fill', '-frames:v', '1', png]);
  });
  it('finds outer shapes and holes, normalised, with the logo colour', async () => {
    const t = await traceLogo(png);
    assert.equal(t.shapes.length, 2);
    assert.deepEqual(t.shapes.map(s => s.holes.length).sort(), [0, 1]);
    const xs = t.shapes.flatMap(s => s.outer.map(p => p[0]));
    assert.ok(Math.abs(Math.max(...xs) - 1) < 0.05 && Math.abs(Math.min(...xs) + 1) < 0.05, 'longest side spans -1..1');
    assert.ok(Math.abs(t.aspect - 220 / 120) < 0.1);
    assert.match(t.color, /^#2[0-9a-f]5[0-9a-f]e[0-9a-f]$/);
    assert.deepEqual((await traceLogo(png)).points, t.points, 'deterministic');
  });
  it('rejects images with nothing to separate', () => {
    const blank = { data: Buffer.alloc(40 * 40 * 4, 255), width: 40, height: 40 };
    const m = logoMask(blank);
    assert.equal(m.coverage, 0);
    assert.throws(() => maskToShapes(m), /no logo shape/);
    assert.throws(() => samplePoints(m), /empty/);
  });
});

describe('prepare', () => {
  const images = [{ id: 'img1', kind: 'photo', file: 'assets/media-img1.png' }, { id: 'img2', kind: 'logo', file: 'assets/media-img2.png' }];
  before(() => { writeFileSync(join(dir, 'assets/media-img1.png'), 'PHOTO'); writeFileSync(join(dir, 'assets/media-img2.png'), 'LOGO'); });

  it('logo templates trace the attached logo on the CPU (and need one)', async () => {
    const trace = async (file) => { assert.ok(file.endsWith('media-img2.png')); return { shapes: [{ outer: [[0, 0], [1, 0], [0, 1]], holes: [] }], points: [0, 0], color: '#ff0000', aspect: 1 }; };
    const a = await prepareThree({ dir, spec: { template: 'logo-extrude' }, images, phase: 'cpu' }, { trace });
    assert.equal(a.logoColor, '#ff0000');
    assert.equal(await prepareThree({ dir, spec: { template: 'logo-extrude' }, images, phase: 'gpu' }, { trace }), null);
    await assert.rejects(prepareThree({ dir, spec: { template: 'particles-to-logo' }, images: [images[0]], phase: 'cpu' }, { trace }), /no logo/);
    await assert.rejects(prepareThree({ dir, spec: { template: 'logo-extrude' }, images: [{ ...images[1], file: '../../etc/passwd' }], phase: 'cpu' }, { trace }), /outside the project/);
  });

  it('the smooth logo matte is written once per logo file and passed to the scene', async () => {
    const writes = [];
    const trace = async () => ({ shapes: [{ outer: [[0, 0], [1, 0], [0, 1]], holes: [] }], points: [0, 0], color: '#ff0000', aspect: 2, matte: { rgba: Buffer.alloc(16), width: 2, height: 2 } });
    const png = async (m, file) => { writes.push(file); writeFileSync(file, 'PNG'); };
    const a = await prepareThree({ dir, spec: { template: 'particles-to-logo' }, images, phase: 'cpu' }, { trace, png });
    assert.match(a.matte, /^assets\/logo-matte-[0-9a-f]{12}\.png$/);
    const b = await prepareThree({ dir, spec: { template: 'particles-to-logo' }, images, phase: 'cpu' }, { trace, png });
    assert.equal(b.matte, a.matte);
    assert.equal(writes.length, 1, 'cached');
  });

  it('product-turntable: photo card on the CPU; Hunyuan3D model on the GPU, cached by photo', async () => {
    const spec = { template: 'product-turntable', image: 'img1' };
    const cpu = await prepareThree({ dir, spec, images, phase: 'cpu' });
    assert.deepEqual(cpu, { photo: 'assets/media-img1.png' });
    let runs = 0;
    const make3d = async (photo, work, name) => { runs++; assert.ok(photo.endsWith('media-img1.png')); writeFileSync(join(work, `${name}.glb`), 'GLB'); };
    const low = await prepareThree({ dir, spec, images, phase: 'gpu' }, { make3d, hunyuan: async () => true, memGb: () => 12 });
    assert.deepEqual(low, { photo: 'assets/media-img1.png' }, 'not enough memory → photo card, no Hunyuan run');
    const shot = await prepareThree({ dir, spec, images: [{ ...images[0], kind: 'screenshot' }], phase: 'gpu' }, { make3d, hunyuan: async () => true, memGb: () => 64 });
    assert.deepEqual(shot, { photo: 'assets/media-img1.png' }, 'screenshots are never modelled');
    assert.equal(runs, 0);
    const gpu = await prepareThree({ dir, spec, images, phase: 'gpu' }, { make3d, hunyuan: async () => true, memGb: () => 64 });
    assert.match(gpu.glb, /^assets\/model-[0-9a-f]{12}\.glb$/);
    assert.ok(existsSync(join(dir, gpu.glb)));
    await prepareThree({ dir, spec, images, phase: 'gpu' }, { make3d, hunyuan: async () => true, memGb: () => 64 });
    assert.equal(runs, 1, 'cached');
    assert.equal((await prepareThree({ dir, spec, images, phase: 'cpu' })).glb, gpu.glb, 'the animatic uses an existing model');
    assert.deepEqual(await prepareThree({ dir, spec: { ...spec, image: 'img9' }, images, phase: 'cpu' }).catch(e => e.message), 'image img9 is not attached to this video');
    const none = await prepareThree({ dir: mkdtempSync(join(tmpdir(), 'three-nohy-')), spec, images: [{ ...images[0] }], phase: 'gpu' }, { hunyuan: async () => false }).catch(e => e);
    assert.ok(none instanceof Error || none.photo, 'no Hunyuan3D → photo card (or a clear error for a missing file)');
  });
});

describe('composition HTML', () => {
  const info = (over) => ({ style: resolveStyle({ style: 'midnight', palette: {} }), duration: 6, words: [], canvas: { width: 1600, height: 720 }, ...over });

  it('builds a canvas + labels + the template script; text is escaped and cannot close the script', () => {
    const html = buildThreeHtml('scene-3', scene({ headline: 'Evil </script><script>alert(1)</script>' }), { template: 'orbit-reveal', items: ['<img src=x onerror=alert(1)>', 'B'] }, info());
    assert.ok(html.includes('<canvas id="scene-3-cv" width="1600" height="590"></canvas>'));
    assert.equal((html.match(/<script>/g) ?? []).length, 1);
    assert.equal((html.match(/<\/script>/g) ?? []).length, 1);
    assert.ok(!html.includes('<img'), 'label markup escaped');
    assert.ok(html.includes('window.__timelines["scene-3"] = tl'));
    assert.ok(html.includes('"template"') === false && html.includes('const D = {'));
  });

  it('logo templates need a traced logo; light/dark colour handling', () => {
    assert.throws(() => buildThreeHtml('s', scene(), { template: 'logo-extrude' }, info()), /not been traced/);
    const asset = { shapes: [{ outer: [[0, 0], [1, 0], [0, 1]], holes: [] }], points: [0, 0], logoColor: '#ffffff', aspect: 1 };
    const light = buildThreeHtml('s', scene(), { template: 'logo-extrude' }, info({ style: resolveStyle({ style: 'editorial', palette: {} }), visualAsset: asset }));
    const d = JSON.parse(/const D = (\{.*?\});/s.exec(light)[1]);
    assert.notEqual(d.logoColor, '#ffffff', 'a white logo on a light background uses the text colour');
    assert.equal(d.pal.light, true);
  });

  it('only project asset paths reach the page', () => {
    const html = buildThreeHtml('s', scene(), { template: 'product-turntable', image: 'img1' }, info({ visualAsset: { photo: 'javascript:alert(1)', glb: 'assets/model-abc.glb' } }));
    const d = JSON.parse(/const D = (\{.*?\});/s.exec(html)[1]);
    assert.equal(d.photo, null);
    assert.equal(d.glb, 'assets/model-abc.glb');
  });

  it('every template script parses and avoids clocks / unseeded randomness', () => {
    for (const t of THREE_TEMPLATES) {
      const js = threeScript(t, { id: 's', W: 100, H: 100, top: 0, dur: 3, seed: 1, items: ['a', 'b'], at: [0.5, 1], pal: {}, shapes: [], points: [], aspect: 1 });
      assert.doesNotThrow(() => new Function('tl', 'window', 'document', js), t);
      assert.ok(!/Math\.random|Date\.now|performance\.now|requestAnimationFrame/.test(js), `${t} is deterministic`);
      assert.match(js, /function fitView\(\)/, `${t} has the frame guard`);
      assert.match(js, /if \(needFit\) \{ needFit = false; fitView\(\); \}/, `${t} runs the frame guard before drawing`);
    }
  });

  it('index.html loads the three bundle only when a scene uses it', () => {
    const plan = { title: 'T', style: 'midnight', palette: {}, scenes: [scene({ type: 'title', layout: 'title', speech: '' })] };
    const assets = [{ voiceDur: 3 }];
    assert.ok(!buildIndexHtml(plan, assets).includes('three.hf.min.js'));
    assert.ok(buildIndexHtml(plan, assets, { scripts: ['assets/three.hf.min.js', '../evil.js', 'https://x/y.js'] }).match(/<script src="[^"]+"><\/script>/g).join('').includes('three.hf.min.js'));
    assert.ok(!buildIndexHtml(plan, assets, { scripts: ['../evil.js', 'https://x/y.js'] }).includes('evil'));
  });
});

// Real render (Chromium + GPU): opt in with RENDER_TESTS=1 (≈1 min).
describe('render determinism', { skip: !process.env.RENDER_TESTS && 'set RENDER_TESTS=1 to run' }, () => {
  it('renders the same frames twice (seek-driven, no clocks)', () => {
    const p = mkdtempSync(join(tmpdir(), 'three-render-'));
    mkdirSync(join(p, 'assets'));
    mkdirSync(join(p, 'compositions'));
    for (const f of ['data/vendor/three.hf.min.js']) writeFileSync(join(p, 'assets', 'three.hf.min.js'), readFileSync(join(process.cwd(), f)));
    writeFileSync(join(p, 'assets', 'gsap.min.js'), readFileSync(join(process.env.HYPERFRAMES_HOME ?? join(process.env.HOME, '.local/share/alice-hyperframes'), 'node_modules/gsap/dist/gsap.min.js')));
    writeFileSync(join(p, 'compositions', 'scene-0.html'), buildThreeHtml('scene-0', scene(), { template: 'orbit-reveal', items: ['One', 'Two', 'Three'] }, info2()));
    writeFileSync(join(p, 'index.html'), `<!doctype html><html><head><meta charset="UTF-8" /><meta name="viewport" content="width=1920, height=1080" /><title>t</title>
<script src="assets/gsap.min.js"></script><script src="assets/three.hf.min.js"></script><style>body{margin:0;background:#0b1020}#root{position:relative;width:100%;height:100%;overflow:hidden;background:#0b1020}.gfx{position:absolute}</style></head>
<body><div id="root" data-composition-id="main" data-start="0" data-width="1920" data-height="1080" data-duration="4">
<div id="g-0" class="gfx" style="left:160px;top:160px;width:1600px;height:720px" data-composition-id="scene-0" data-composition-src="compositions/scene-0.html" data-start="0" data-duration="4" data-track-index="2" data-width="1600" data-height="720"></div></div>
<script>const tl = gsap.timeline({ paused: true }); window.__timelines["main"] = tl;</script></body></html>`);
    const hashes = ['a', 'b'].map((k) => {
      execFileSync(NODE22, [...HYPERFRAMES_CLI_ARGS, 'render', '--output', `${k}.mp4`, '--quality', 'draft', '--fps', '12', '--workers', '1', '--quiet'], { cwd: p, env: hyperframesEnv(), stdio: 'ignore', timeout: 300_000 });
      return execFileSync(FFMPEG, ['-v', 'error', '-i', join(p, `${k}.mp4`), '-map', '0:v', '-f', 'framemd5', '-'], { encoding: 'utf8' }).split('\n').filter(l => l && !l.startsWith('#')).map(l => l.split(',').at(-1).trim());
    });
    rmSync(p, { recursive: true, force: true });
    assert.ok(hashes[0].length >= 40);
    assert.deepEqual(hashes[0], hashes[1]);
  });
  function info2() { return { style: resolveStyle({ style: 'midnight', palette: {} }), duration: 4, words: [], canvas: { width: 1600, height: 720 } }; }
});

describe('logo matte', () => {
  it('soft alpha from the distance to the background, cropped to the logo box, white RGB', () => {
    // 4×1 image: background orange, a half-way pixel, two logo-white pixels.
    const data = Buffer.from([230, 100, 40, 255, 240, 130, 80, 255, 250, 250, 250, 255, 250, 250, 250, 255]);
    const m = logoMatte({ data, width: 4, height: 1 }, [230, 100, 40], { x: 0.25, y: 0, w: 0.75, h: 1 });
    assert.equal(m.width, 3);
    assert.equal(m.height, 1);
    const alpha = [3, 7, 11].map(i => m.rgba[i]);
    assert.ok(alpha[0] > 0 && alpha[0] < 255, 'anti-aliased edge pixel is partial');
    assert.deepEqual(alpha.slice(1), [255, 255]);
    assert.deepEqual([...m.rgba.subarray(0, 3)], [255, 255, 255]);
    // Transparent logos keep their own alpha.
    const t = logoMatte({ data: Buffer.from([0, 0, 0, 0, 9, 9, 9, 128]), width: 2, height: 1 }, null, { x: 0, y: 0, w: 1, h: 1 });
    assert.deepEqual([t.rgba[3], t.rgba[7]], [0, 128]);
  });
});
