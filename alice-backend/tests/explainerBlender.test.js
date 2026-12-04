import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { validateBlender, clipBox, renderSpec, prepareBlender, buildBlenderHtml, blenderKind, reportFit } from '../src/agents/explainer/visuals/blender.js';
import { runBlender, encodeAlphaWebm, blenderAvailable } from '../src/agents/explainer/visuals/blenderRun.js';
import { normalizeVisual, phaseKinds } from '../src/agents/explainer/visuals/index.js';
import { resolveStyle } from '../src/agents/explainer/styles.js';

const scene = (over) => ({ type: 'narrated', headline: 'Built *for* teams', speech: 'Words.', bullets: [], media: '', ...over });
const plan = (style = 'midnight') => ({ style, palette: {}, scenes: [] });

let dir;
before(() => {
  dir = mkdtempSync(join(tmpdir(), 'blender-'));
  mkdirSync(join(dir, 'assets'));
  writeFileSync(join(dir, 'assets/media-img1.png'), 'PHOTO');
  writeFileSync(join(dir, 'assets/media-img2.png'), 'LOGO');
});
after(() => rmSync(dir, { recursive: true, force: true }));
const images = [{ id: 'img1', kind: 'photo', file: 'assets/media-img1.png' }, { id: 'img2', kind: 'logo', file: 'assets/media-img2.png' }];

describe('blender spec validation', () => {
  it('templates, lighting and quality', () => {
    assert.match(validateBlender({ template: 'smoke' }).error, /template must be one of/);
    assert.deepEqual(validateBlender({ template: 'logo-3d', hdri: 'mars', quality: 'ultra' }).spec, { template: 'logo-3d', hdri: 'studio', quality: 'standard' });
    assert.equal(validateBlender({ template: 'logo-3d', quality: 'hero', hdri: 'night' }).spec.quality, 'hero');
  });
  it('product-hero needs a photo id; text-3d falls back to the headline and is capped', () => {
    assert.match(validateBlender({ template: 'product-hero', image: 'x/../y' }).error, /image/);
    assert.equal(validateBlender({ template: 'product-hero', image: 'img1' }).spec.image, 'img1');
    assert.equal(validateBlender({ template: 'text-3d' }, scene()).spec.text, 'Built *for* teams');
    assert.ok(validateBlender({ template: 'text-3d', text: 'word '.repeat(30) }).spec.text.length <= 64);
    assert.equal(validateBlender({ template: 'text-3d', text: '<script>\nx' }).spec.text, 'script x');
    assert.match(validateBlender({ template: 'text-3d', text: '**' }, scene({ headline: '' })).error, /text/);
  });
  it('isometric-scene: 2-5 clean items, at most two with product models', () => {
    const v = validateBlender({ template: 'isometric-scene', items: ['<b>Cloud</b>', { label: 'Agent', image: 'img1' }, { label: 'Library', image: 'img2' }, { label: 'Screens', image: 'img3' }, 'Five', 'Six'] }).spec;
    assert.deepEqual(v.items.map(i => i.label), ['b Cloud /b', 'Agent', 'Library', 'Screens', 'Five']);
    assert.deepEqual(v.items.map(i => i.image ?? null), [null, 'img1', 'img2', null, null], 'third photo ignored');
    assert.deepEqual(validateBlender({ template: 'isometric-scene' }, scene({ steps: ['A', 'B'] })).spec.items, [{ label: 'A' }, { label: 'B' }]);
    assert.match(validateBlender({ template: 'isometric-scene', items: ['solo'] }).error, /2-5/);
  });
  it('isometric reveals follow the narration and stay inside the clip', () => {
    const { json } = renderSpec({ dir, scene: scene(), spec: { template: 'isometric-scene', hdri: 'studio', items: [{ label: 'Cloud' }, { label: 'Agent' }, { label: 'Screens' }] }, plan: plan(), duration: 6,
      inputs: { models: [], words: [{ text: 'cloud', start: 0.4, end: 0.8 }, { text: 'agent', start: 2.0, end: 2.4 }, { text: 'screens', start: 3.5, end: 3.9 }] } });
    assert.equal(json.items.length, 3);
    assert.ok(json.reveal.every((f, k) => f >= 1 && f < json.frames && (k === 0 || f > json.reveal[k - 1])), JSON.stringify(json.reveal));
    assert.ok(Math.abs(json.reveal[1] - 2.0 * 30) <= 15, 'second item rises near "agent"');
  });
  it('is a registered cpu+gpu kind when Blender is installed', () => {
    assert.deepEqual(blenderKind.phases, ['cpu', 'gpu']);
    if (!blenderAvailable()) return;
    const v = normalizeVisual({ kind: 'blender', spec: { template: 'text-3d' } }, scene());
    assert.equal(v.kind, 'blender');
    assert.deepEqual(phaseKinds({ scenes: [{ visual: v }] }, 'gpu'), ['blender']);
  });
});

describe('render spec and cache key', () => {
  it('fits the clip under the HTML headline (text-3d has none), even sizes', () => {
    const c = { width: 1681, height: 761 };
    assert.deepEqual(clipBox(scene(), { template: 'logo-3d' }, c), { width: 1680, height: 630, headH: 130 });
    assert.deepEqual(clipBox(scene(), { template: 'text-3d' }, c), { width: 1680, height: 760, headH: 0 });
  });
  it('the key follows everything that changes the pixels', () => {
    const base = { dir, scene: scene(), spec: { template: 'logo-3d', hdri: 'studio', quality: 'standard' }, plan: plan(), duration: 6, inputs: { shapes: [], aspect: 2, logoColor: '#ffffff' } };
    const a = renderSpec(base);
    assert.equal(a.json.frames, Math.ceil(6.3 * 30));
    assert.equal(a.json.engine, 'eevee');
    assert.equal(renderSpec(base).key, a.key, 'stable');
    assert.notEqual(renderSpec({ ...base, duration: 7 }).key, a.key);
    assert.notEqual(renderSpec({ ...base, plan: plan('editorial') }).key, a.key);
    assert.notEqual(renderSpec({ ...base, spec: { ...base.spec, hdri: 'night' } }).key, a.key);
    assert.equal(renderSpec({ ...base, spec: { ...base.spec, quality: 'hero' } }).json.engine, 'cycles');
  });
  it('serif styles get a serif font for 3D type', () => {
    const t = (style) => renderSpec({ dir, scene: scene(), spec: { template: 'text-3d', text: 'Hi', hdri: 'studio' }, plan: plan(style), duration: 3, inputs: {} }).json.font ?? '';
    assert.match(t('editorial'), /Serif/);
    assert.doesNotMatch(t('midnight'), /Serif/);
  });
});

describe('prepare (Blender + encoder stubbed)', () => {
  const stubs = () => {
    const calls = [];
    const run = async (specFile, outDir) => {
      const s = JSON.parse(readFileSync(specFile, 'utf8'));
      calls.push(s);
      if (s.still) writeFileSync(join(outDir, 'still.png'), 'PNG');
      else for (let f = 1; f <= 3; f++) writeFileSync(join(outDir, `f_${String(f).padStart(4, '0')}.png`), 'PNG');
    };
    const encode = async (framesDir, fps, out) => { writeFileSync(out, 'WEBM'); return { file: out, frames: 3 }; };
    return { calls, run, encode, trace: async () => ({ shapes: [{ outer: [[0, 0], [1, 0], [0, 1]], holes: [] }], aspect: 1, color: '#ffffff' }), memGb: () => 64 };
  };
  const ctx = (over) => ({ dir, index: 2, scene: scene(), spec: { template: 'logo-3d', hdri: 'studio', quality: 'standard' }, images, plan: plan(), duration: 4, onProgress: () => {}, ...over });

  it('cpu: one preview frame for the animatic, cached', async () => {
    const d = stubs();
    const a = await prepareBlender(ctx({ phase: 'cpu' }), d);
    assert.match(a.still, /^assets\/blender-[0-9a-f]{12}-still\.png$/);
    assert.equal(d.calls.length, 1);
    assert.equal(d.calls[0].still, Math.round(d.calls[0].frames * 0.6));
    await prepareBlender(ctx({ phase: 'cpu' }), d);
    assert.equal(d.calls.length, 1, 'cached');
  });
  it('gpu: the full clip (PNG sequence → alpha WebM), cached; the still stays', async () => {
    const d = stubs();
    const a = await prepareBlender(ctx({ phase: 'gpu' }), d);
    assert.match(a.clip, /^assets\/blender-[0-9a-f]{12}\.webm$/);
    assert.equal(a.clipSeconds, Math.round((d.calls[0].frames / 30) * 100) / 100);
    assert.ok(a.still, 'the earlier preview is kept');
    assert.ok(!existsSync(join(dir, '.work', a.clip.slice(7, -5))), 'work frames cleaned up');
    await prepareBlender(ctx({ phase: 'gpu' }), d);
    assert.equal(d.calls.length, 1, 'cached');
    assert.equal((await prepareBlender(ctx({ phase: 'cpu' }), d)).clip, a.clip, 'the animatic shows the finished clip');
  });
  it('needs its inputs and memory', async () => {
    const d = stubs();
    await assert.rejects(prepareBlender(ctx({ phase: 'cpu', images: [images[0]] }), d), /no logo/);
    await assert.rejects(prepareBlender(ctx({ phase: 'gpu', duration: 9 }), { ...d, memGb: () => 2 }), /memory/);
    const p = await prepareBlender(ctx({ phase: 'cpu', spec: { template: 'product-hero', image: 'img1', hdri: 'studio' } }), d);
    assert.ok(p.still);
    assert.ok(d.calls.at(-1).photo.endsWith('media-img1.png'), 'no model yet → the photo card');
  });
});

describe('Blender subprocess runner', () => {
  const fakeChild = () => Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), pid: 2 ** 22 + 12345, kill() { this.killed = true; setImmediate(() => this.emit('close', null)); } });
  it('needs exit 0 AND the ALICE_RENDER_OK marker', async () => {
    let args;
    const ok = runBlender('/s.json', '/o', { spawnFn: (bin, a, o) => { args = { a, o }; const c = fakeChild(); setImmediate(() => { c.stdout.emit('data', 'Fra:1 …\nALICE_RENDER_OK\n'); c.emit('close', 0); }); return c; } });
    assert.match(await ok, /ALICE_RENDER_OK/);
    assert.deepEqual(args.a.slice(0, 3), ['-b', '--factory-startup', '-noaudio']);
    assert.equal(args.o.env.CYCLES_CUDA_NO_INTEGRATED, '1');
    assert.equal(args.o.detached, true);
    await assert.rejects(runBlender('/s', '/o', { spawnFn: () => { const c = fakeChild(); setImmediate(() => { c.stderr.emit('data', 'Traceback\nKeyError: x\n'); c.emit('close', 0); }); return c; } }), /failed \(exit 0\): Traceback\nKeyError/);
    await assert.rejects(runBlender('/s', '/o', { spawnFn: () => { const c = fakeChild(); setImmediate(() => c.emit('close', 1)); return c; } }), /exit 1/);
  });
  it('kills it on timeout and on cancel', async () => {
    let child;
    await assert.rejects(runBlender('/s', '/o', { timeoutMs: 20, spawnFn: () => (child = fakeChild()) }), /timed out/);
    assert.ok(child.killed);
    const ac = new AbortController();
    const p = runBlender('/s', '/o', { signal: ac.signal, spawnFn: () => (child = fakeChild()) });
    ac.abort();
    await assert.rejects(p, /cancelled/);
    await assert.rejects(runBlender('/s', '/o', { signal: AbortSignal.abort() }), /cancelled/);
  });
  it('the encoder refuses an empty frame folder', async () => {
    const empty = mkdtempSync(join(tmpdir(), 'blender-frames-'));
    await assert.rejects(encodeAlphaWebm(empty, 30, join(empty, 'x.webm')), /no frames/);
    rmSync(empty, { recursive: true, force: true });
  });
});

describe('composition HTML', () => {
  const info = (visualAsset) => ({ style: resolveStyle({ style: 'midnight', palette: {} }), duration: 8, canvas: { width: 1680, height: 760 }, visualAsset });
  it('the clip once rendered, the preview still before, a placeholder otherwise', () => {
    const clip = buildBlenderHtml('scene-2', scene(), { template: 'logo-3d' }, info({ clip: 'assets/blender-0123456789ab.webm', clipSeconds: 7.5, still: 'assets/blender-0123456789ab-still.png' }));
    assert.match(clip, /<video id="scene-2-vid" src="assets\/blender-0123456789ab\.webm" muted playsinline data-has-audio="false" data-volume="0" data-start="0" data-duration="7.5"/);
    assert.ok(clip.includes('<h1 id="scene-2-h">Built for teams</h1>'));
    const still = buildBlenderHtml('scene-2', scene(), { template: 'logo-3d' }, info({ still: 'assets/blender-0123456789ab-still.png' }));
    assert.ok(still.includes('<img id="scene-2-still"') && still.includes('scale: 1.05'));
    assert.ok(buildBlenderHtml('scene-2', scene(), { template: 'logo-3d' }, info({})).includes('scene-2-ph'));
  });
  it('text-3d is its own headline; only Blender assets reach the page', () => {
    assert.ok(!buildBlenderHtml('s', scene(), { template: 'text-3d', text: 'x' }, info({})).includes('<h1'));
    const bad = buildBlenderHtml('s', scene(), { template: 'logo-3d' }, info({ clip: '../../etc/passwd', still: 'javascript:x' }));
    assert.ok(!bad.includes('passwd') && !bad.includes('javascript') && bad.includes('s-ph'));
  });
});

describe('real Blender render', { skip: (!process.env.RENDER_TESTS || !blenderAvailable()) && 'set RENDER_TESTS=1 (and install Blender) to run' }, () => {
  it('renders a text-3d preview frame', async () => {
    const out = mkdtempSync(join(tmpdir(), 'blender-real-'));
    const { json } = renderSpec({ dir: out, scene: scene(), spec: { template: 'text-3d', text: 'Hello *3D*', hdri: 'studio', quality: 'standard' }, plan: plan(), duration: 2, inputs: {} });
    writeFileSync(join(out, 'spec.json'), JSON.stringify({ ...json, width: 640, height: 360, still: 30 }));
    await runBlender(join(out, 'spec.json'), out, { timeoutMs: 120_000 });
    assert.ok(readFileSync(join(out, 'still.png')).subarray(1, 4).toString() === 'PNG');
    rmSync(out, { recursive: true, force: true });
  });
});

describe('GPU work never overlaps live LLM inference', () => {
  const order = [];
  const deps = {
    run: async (specFile, outDir, o) => {
      const s = JSON.parse(readFileSync(specFile, 'utf8'));
      order.push(['run', s.still ? 'still' : 'clip', s.engine, o?.env?.CUDA_VISIBLE_DEVICES]);
      if (s.still) writeFileSync(join(outDir, 'still.png'), 'PNG');
      else writeFileSync(join(outDir, 'f_0001.png'), 'PNG');
    },
    encode: async (d, fps, out) => { writeFileSync(out, 'WEBM'); return { file: out, frames: 1 }; },
    trace: async () => ({ shapes: [{ outer: [[0, 0], [1, 0], [0, 1]], holes: [] }], aspect: 1, color: '#ffffff' }),
    memGb: () => 64,
  };
  const ctx = (phase) => ({ dir, index: 0, scene: scene(), spec: { template: 'logo-3d', hdri: 'night', quality: 'standard' }, images, plan: plan(), duration: 3, phase,
    ensureGpu: async () => { order.push(['ensureGpu']); }, onProgress: () => {} });
  it('the animatic still: Cycles on the CPU, CUDA hidden, no LLM pause', async () => {
    order.length = 0;
    await prepareBlender(ctx('cpu'), deps);
    assert.deepEqual(order, [['run', 'still', 'cycles-cpu', '']]);
  });
  it('the clip: the LLM is paused first; a cached clip never pauses it', async () => {
    order.length = 0;
    await prepareBlender(ctx('gpu'), deps);
    assert.deepEqual(order.map(o => o[0] === 'run' ? `run:${o[1]}:${o[2]}` : o[0]), ['ensureGpu', 'run:clip:eevee']);
    order.length = 0;
    await prepareBlender(ctx('gpu'), deps);
    assert.deepEqual(order, [], 'cached — no GPU, no pause');
  });
  it('Hunyuan3D models wait for the pause too', async () => {
    const { ensureProductModel } = await import('../src/agents/explainer/visuals/productModel.js');
    const seq = [];
    const d2 = mkdtempSync(join(tmpdir(), 'blender-hy-'));
    mkdirSync(join(d2, 'assets'));
    writeFileSync(join(d2, 'assets/p.png'), 'P');
    await ensureProductModel(d2, [{ id: 'img1', kind: 'photo', file: 'assets/p.png' }], 'img1', { ensureGpu: async () => seq.push('pause') },
      { hunyuan: async () => true, memGb: () => 64, make3d: async (_p, work, name) => { seq.push('hunyuan'); writeFileSync(join(work, `${name}.glb`), 'G'); } });
    assert.deepEqual(seq, ['pause', 'hunyuan']);
    rmSync(d2, { recursive: true, force: true });
  });
  it('freeing ComfyUI models never throws', async () => {
    const { freeComfyModels } = await import('../src/agents/explainer/pipeline.js');
    let body;
    await freeComfyModels('http://comfy.test', async (_u, o) => { body = JSON.parse(o.body); });
    assert.deepEqual(body, { unload_models: true, free_memory: true });
    await freeComfyModels('http://comfy.test', async () => { throw new Error('ECONNREFUSED'); });
  });
});

describe('blender frame guard report', () => {
  it('reads render.py\'s ALICE_FIT line and reports zoom-outs and leftover clipping', () => {
    const notes = [];
    assert.deepEqual(reportFit('x\nALICE_FIT zoom=1.000 clipped=0\nALICE_RENDER_OK', 1, (m) => notes.push(m)), { zoom: 1, clipped: false });
    assert.equal(notes.length, 0);
    assert.deepEqual(reportFit('ALICE_FIT zoom=0.820 clipped=0', 1, (m) => notes.push(m)), { zoom: 0.82, clipped: false });
    assert.match(notes.at(-1), /Scene 2: widened the 3D camera \(×0\.82\)/);
    reportFit('ALICE_FIT zoom=0.500 clipped=1', 3, (m) => notes.push(m));
    assert.match(notes.at(-1), /⚠ Scene 4: .*frame edge/);
    assert.equal(reportFit('no marker', 0, () => assert.fail()), null);
  });
});
