import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { validateStock, prepareStock, buildStockHtml, stockCredit } from '../src/agents/explainer/visuals/stock.js';
import { parsePexels, parsePixabay, rankClips, allowedClipUrl, findStockClip, downloadClip, stockProviders } from '../src/agents/explainer/visuals/stockSearch.js';
import { normalizeVisual } from '../src/agents/explainer/visuals/index.js';

const dir = join(tmpdir(), `alice-stock-test-${process.pid}`);
mkdirSync(join(dir, 'assets'), { recursive: true });
after(() => rmSync(dir, { recursive: true, force: true }));

const pexelsJson = { videos: [{ id: 7, duration: 14, url: 'https://www.pexels.com/video/7/', user: { name: 'Ana' }, video_files: [
  { file_type: 'video/mp4', width: 3840, height: 2160, link: 'https://videos.pexels.com/4k.mp4' },
  { file_type: 'video/mp4', width: 1920, height: 1080, link: 'https://videos.pexels.com/hd.mp4' },
  { file_type: 'video/mp4', width: 640, height: 360, link: 'https://videos.pexels.com/sd.mp4' }] }] };
const pixabayJson = { hits: [{ id: 9, duration: 3, user: 'bo', pageURL: 'https://pixabay.com/videos/9/', videos: { large: { url: 'https://cdn.pixabay.com/l.mp4', width: 1920, height: 1080 }, medium: { url: 'https://cdn.pixabay.com/m.mp4', width: 1280, height: 720 } } }] };
const ok = (json) => ({ ok: true, status: 200, json: async () => json });

describe('stock footage search', () => {
  it('parses both APIs and picks the 1080p rendition, never 4K', () => {
    assert.deepEqual(parsePexels(pexelsJson)[0], { provider: 'pexels', id: '7', duration: 14, width: 1920, height: 1080, file: 'https://videos.pexels.com/hd.mp4', author: 'Ana', page: 'https://www.pexels.com/video/7/' });
    assert.equal(parsePixabay(pixabayJson)[0].file, 'https://cdn.pixabay.com/l.mp4');
    assert.deepEqual(parsePexels({}), []);
  });

  it('ranks landscape, HD, long-enough clips first; skip steps through them', () => {
    const clips = [
      { id: 'short', width: 1920, height: 1080, duration: 3 },
      { id: 'portrait', width: 1080, height: 1920, duration: 30 },
      { id: 'good', width: 1920, height: 1080, duration: 12 },
    ];
    assert.equal(rankClips(clips, { minSeconds: 8 }).id, 'good');
    assert.equal(rankClips(clips, { minSeconds: 8, skip: 1 }).id, 'short');
    assert.equal(rankClips([], {}), null);
  });

  it('only enables providers with a key, Pexels first', () => {
    assert.deepEqual(stockProviders({}), []);
    assert.deepEqual(stockProviders({ PIXABAY_API_KEY: 'x' }), ['pixabay']);
    assert.deepEqual(stockProviders({ PIXABAY_API_KEY: 'x', PEXELS_API_KEY: 'y' }), ['pexels', 'pixabay']);
  });

  it('falls back to the next provider when one fails', async () => {
    const calls = [];
    const fetchFn = async (url, opts) => {
      calls.push(url);
      if (url.includes('pexels')) { assert.equal(opts.headers.Authorization, 'pk'); return { ok: false, status: 429 }; }
      assert.match(url, /key=xk&q=server%20room/);
      return ok(pixabayJson);
    };
    const clip = await findStockClip('server room', { fetchFn, env: { PEXELS_API_KEY: 'pk', PIXABAY_API_KEY: 'xk' } });
    assert.equal(clip.provider, 'pixabay');
    assert.equal(calls.length, 2);
    await assert.rejects(findStockClip('x', { env: {} }), /no stock footage key/);
  });

  it('downloads only from the provider CDN over HTTPS', async () => {
    assert.equal(allowedClipUrl('pexels', 'https://videos.pexels.com/a.mp4'), true);
    assert.equal(allowedClipUrl('pexels', 'http://videos.pexels.com/a.mp4'), false);
    assert.equal(allowedClipUrl('pexels', 'https://cdn.pixabay.com/a.mp4'), false);
    assert.equal(allowedClipUrl('pixabay', 'https://169.254.169.254/latest'), false);
    await assert.rejects(downloadClip({ provider: 'pixabay', file: 'https://evil.example/a.mp4' }, join(dir, 'x.mp4')), /outside/);
    const redirected = async () => ({ ok: true, url: 'https://evil.example/a.mp4', headers: new Map(), arrayBuffer: async () => new ArrayBuffer(4096) });
    await assert.rejects(downloadClip({ provider: 'pixabay', file: 'https://cdn.pixabay.com/a.mp4' }, join(dir, 'x.mp4'), { fetchFn: redirected }), /redirected/);
    const good = async () => ({ ok: true, url: 'https://cdn.pixabay.com/a.mp4', headers: new Map(), arrayBuffer: async () => new ArrayBuffer(4096) });
    await downloadClip({ provider: 'pixabay', file: 'https://cdn.pixabay.com/a.mp4' }, join(dir, 'x.mp4'), { fetchFn: good });
    assert.ok(existsSync(join(dir, 'x.mp4')));
  });
});

describe('stock visual kind', () => {
  it('cleans the query and clamps skip', () => {
    assert.deepEqual(validateStock({ query: '*Server* room <script>', skip: 42 }).spec, { query: 'Server room script', skip: 9 });
    assert.deepEqual(validateStock({}, { headline: 'Teams *together*' }).spec, { query: 'Teams together' });
    assert.ok(validateStock({ query: '!' }).error);
  });

  it('is offered only when a key is set', () => {
    const saved = { p: process.env.PEXELS_API_KEY, x: process.env.PIXABAY_API_KEY };
    delete process.env.PEXELS_API_KEY; delete process.env.PIXABAY_API_KEY;
    try {
      assert.match(normalizeVisual({ kind: 'stock', spec: { query: 'city at night' } }, {}).rejected, /not available/);
      process.env.PIXABAY_API_KEY = 'x';
      assert.deepEqual(normalizeVisual({ kind: 'stock', spec: { query: 'city at night' } }, {}), { kind: 'stock', spec: { query: 'city at night' } });
    } finally {
      for (const [k, v] of [['PEXELS_API_KEY', saved.p], ['PIXABAY_API_KEY', saved.x]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    }
  });

  it('fetches once per query, keeps the credit, and reuses the cached clip', async () => {
    let finds = 0;
    const deps = {
      find: async (q, { minSeconds }) => { finds++; assert.equal(q, 'city at night'); assert.equal(minSeconds, 6.5); return { provider: 'pexels', id: '7', duration: 14, author: 'Ana', page: 'https://www.pexels.com/video/7/', file: 'https://videos.pexels.com/hd.mp4' }; },
      download: async (_clip, dest) => writeFileSync(dest, 'mp4'),
    };
    const ctx = { dir, index: 2, spec: { query: 'city at night' }, duration: 6 };
    const a = await prepareStock(ctx, deps);
    assert.match(a.clip, /^assets\/stock-[0-9a-f]{12}\.mp4$/);
    assert.deepEqual(a.credit, { provider: 'pexels', author: 'Ana', page: 'https://www.pexels.com/video/7/', id: '7' });
    assert.deepEqual(await prepareStock(ctx, deps), a);
    assert.equal(finds, 1);
    assert.deepEqual(stockCredit(dir, { query: 'City at night' }), a.credit); // query case doesn't matter
    assert.equal(stockCredit(dir, { query: 'city at night', skip: 1 }), null);
  });

  it('builds a muted video under the headline, or a placeholder', () => {
    const scene = { type: 'narrated', headline: 'Built for *teams*' };
    const html = buildStockHtml('s3', scene, { query: 'office' }, { duration: 5, palette: { accent: '#4f8cff' }, visualAsset: { clip: 'assets/stock-0123456789ab.mp4', clipSeconds: 14 } });
    assert.match(html, /<video id="s3-vid" src="assets\/stock-0123456789ab\.mp4" muted/);
    assert.match(html, /data-duration="5"/);
    assert.match(html, /Built for teams/);
    const ph = buildStockHtml('s3', scene, { query: 'office' }, { duration: 5, palette: { accent: '#4f8cff' }, visualAsset: { clip: '../../etc/passwd' } });
    assert.doesNotMatch(ph, /<video/);
    assert.match(ph, /Stock footage: office/);
  });
});
