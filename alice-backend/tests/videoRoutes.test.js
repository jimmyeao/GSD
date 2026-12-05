import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createVideoRouter } from '../src/routes/video.js';
import { PlanEditError } from '../src/agents/explainer/planEdit.js';

// Users 1 and 2; conversations 10 + 11 belong to user 1, 20 to user 2.
const OWNERS = { 10: 1, 11: 1, 20: 2 };
const project = (convId, over = {}) => ({
  convId, projectId: `conv-${convId}`, stage: 'storyboard', busy: false, title: `Video ${convId}`, brief: 'b',
  plan: { title: `Video ${convId}`, style: 'midnight', scenes: [{}, {}, {}] }, slots: [{ start: 0, duration: 4 }, { start: 4, duration: 6 }],
  critique: null, animaticStale: false, handEdited: false, opts: {}, files: { animatic: true, final: false }, updatedAt: 1, ...over,
});

let server, base, dir, projects, started, edits, inserted, ops, messages, cancels;
const call = async (method, path, { user = 1, body } = {}) => {
  const res = await fetch(`${base}${path}`, {
    method, headers: { 'Content-Type': 'application/json', ...(user ? { 'x-test-user': String(user) } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* media */ }
  return { status: res.status, json, text };
};

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'video-routes-'));
  mkdirSync(join(dir, 'conv-10'));
  writeFileSync(join(dir, 'conv-10', 'animatic.mp4'), 'ANIMATIC-BYTES');
  mkdirSync(join(dir, 'conv-10', 'assets'));
  writeFileSync(join(dir, 'conv-10', 'assets', 'bg-aaaaaaaaaaaa.png'), 'BG-BYTES');
  writeFileSync(join(dir, 'conv-10', 'state.json'), 'STATE');
  writeFileSync(join(dir, 'secret.txt'), 'nope');
  const app = express();
  app.use(express.json());
  app.use(createVideoRouter({
    auth: (req, res, next) => (req.get('x-test-user') ? ((req.user = { id: Number(req.get('x-test-user')) }), next()) : res.status(401).json({ error: 'auth' })),
    db: {
      getConversation: { get: (id, userId) => (OWNERS[id] === userId ? { id } : undefined) },
      listUserConversationsForVideo: { all: (userId) => Object.entries(OWNERS).filter(([, u]) => u === userId).map(([id]) => ({ id: Number(id) })) },
      insertConversation: { run: (userId, title, agent) => { inserted.push({ userId, title, agent }); return { lastInsertRowid: 99 }; } },
      insertMessage: { run: (convId, role, agent, text) => messages.push({ convId, role, text }) },
      deleteConversation: { run: (id, userId) => ops.push(['deleteConversation', id, userId]) },
    },
    queue: {
      status: (userId) => ({ maxActive: 2, jobs: [{ own: userId === 1, label: 'x' }] }),
      cancel: (convId, userId) => { cancels.push([convId, userId]); return convId === 10; },
    },
    session: {
      readProject: (id) => projects[id] ?? null,
      isBusy: (id) => !!projects[id]?.busy,
      updateProjectPlan: async (id, patch) => {
        edits.push({ id, patch });
        if (patch.bad) throw new PlanEditError('unknown layout "x"');
        if (patch.busy) throw Object.assign(new Error('busy'), { code: 'BUSY' });
        return { ...projects[id], plan: { ...projects[id].plan, title: patch.title } };
      },
      pickSceneAsset: async (id, n, asset, file) => { ops.push(['pick', id, n, asset, file]); return projects[id]; },
      pickPortrait: async (id, file) => { ops.push(['portrait', id, file]); return projects[id]; },
      uploadSceneBackground: async (id, n, image) => { ops.push(['upload', id, n, image?.name]); return projects[id]; },
      setCritiqueIgnored: async (id, scene, index, ignored) => { ops.push(['ignore', id, scene, index, ignored]); return projects[id]; },
      critiqueIssue: (p, scene, index) => p.critique?.findings?.find(f => f.scene === scene)?.issues?.[index] ?? null,
      duplicateProject: async (id, newId) => {
        ops.push(['duplicate', id, newId]);
        if (projects[id].failCopy) throw new Error('disk full');
        return project(newId, { title: 'Video 10 (copy)' });
      },
      trashProject: async (id) => { ops.push(['trash', id]); return { trashed: id }; },
      discardStudioEdits: async (id) => { ops.push(['discard', id]); return projects[id]; },
      reopenStoryboard: async (id) => { ops.push(['reopen', id]); return projects[id]; },
    },
    start: (userId, convId, action) => started.push({ userId, convId, action }),
    link: (projectId, userId) => `https://studio.test/open?p=${projectId}&u=${userId}`,
    validate: (o) => (o.bogus ? { error: 'bad options' } : { opts: { brief: o.brief, images: [] } }),
    explainersDir: dir,
  }));
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); rmSync(dir, { recursive: true, force: true }); });
beforeEach(() => {
  projects = { 10: project(10), 20: project(20) }; // 11 is a plain chat (no project)
  started = []; edits = []; inserted = []; ops = []; messages = []; cancels = [];
});

describe('auth and ownership', () => {
  it('needs a signed-in user', async () => {
    assert.equal((await call('GET', '/projects', { user: null })).status, 401);
  });
  it("lists only the caller's conversations that have a video project", async () => {
    const r = await call('GET', '/projects');
    assert.deepEqual(r.json.projects.map(p => p.convId), [10]);
    assert.equal(r.json.projects[0].duration, 10);
  });
  it("another user's project is a 404, for every route", async () => {
    for (const [m, p] of [['GET', '/projects/20'], ['PATCH', '/projects/20/plan'], ['POST', '/projects/20/render'], ['POST', '/projects/20/animatic'],
      ['POST', '/projects/20/revise'], ['GET', '/projects/20/media/animatic'], ['GET', '/projects/20/studio-link']]) {
      assert.equal((await call(m, p, { body: m === 'GET' ? undefined : { message: 'x', title: 'x' } })).status, 404, `${m} ${p}`);
    }
    assert.deepEqual(started, []);
    assert.deepEqual(edits, []);
  });
  it('a conversation without a project is a 404', async () => {
    assert.equal((await call('GET', '/projects/11')).status, 404);
  });
});

describe('path safety', () => {
  it('rejects non-numeric and traversal ids', async () => {
    for (const id of ['abc', '10a', '..%2Fsecret.txt', '%2e%2e', '1'.repeat(13)]) {
      assert.ok([400, 404].includes((await call('GET', `/projects/${id}`)).status), id);
    }
  });
  it('media is a fixed allow-list — no file names from the request', async () => {
    const ok = await call('GET', '/projects/10/media/animatic');
    assert.equal(ok.status, 200);
    assert.equal(ok.text, 'ANIMATIC-BYTES');
    for (const kind of ['final', '..%2F..%2Fsecret.txt', 'animatic.mp4', 'toString', '__proto__', 'state.json']) {
      assert.equal((await call('GET', `/projects/10/media/${kind}`)).status, 404, kind);
    }
  });
});

describe('reading and editing', () => {
  it('a project comes with media URLs for the files it has', async () => {
    const r = await call('GET', '/projects/10');
    assert.deepEqual(r.json.media, { animatic: '/api/video/projects/10/media/animatic' });
    projects[10].fileTimes = { animatic: 1234 }; // a rebuilt file gets a new URL, so the browser can't show a cached copy
    assert.deepEqual((await call('GET', '/projects/10')).json.media, { animatic: '/api/video/projects/10/media/animatic?v=1234' });
    delete projects[10].fileTimes;
  });
  it('plan edits go through the session; invalid ones are 400, busy is 409', async () => {
    const ok = await call('PATCH', '/projects/10/plan', { body: { title: 'New' } });
    assert.equal(ok.status, 200);
    assert.equal(ok.json.plan.title, 'New');
    assert.equal((await call('PATCH', '/projects/10/plan', { body: { bad: true } })).status, 400);
    assert.equal((await call('PATCH', '/projects/10/plan', { body: { busy: true } })).status, 409);
  });
  it('serves the style catalogue and a live preview', async () => {
    const cat = await call('GET', '/styles');
    assert.ok(cat.json.styles.some(s => s.id === 'sketch' && s.fontLocked));
    assert.ok(cat.json.palettes.length > 100);
    const prev = await call('GET', '/styles/preview?style=editorial&palette=saas-general&accent=%23123456');
    assert.equal(prev.json.palette.accent, '#123456');
    assert.equal((await call('GET', '/styles/preview?style=nope')).status, 400);
  });
});

describe('actions', () => {
  it('render / animatic / revise start the matching session step', async () => {
    assert.equal((await call('POST', '/projects/10/render')).status, 202);
    assert.equal((await call('POST', '/projects/10/animatic')).status, 202);
    assert.equal((await call('POST', '/projects/10/revise', { body: { message: 'make it Editorial' } })).status, 202);
    assert.deepEqual(started.map(s => [s.userId, s.convId, s.action.kind, s.action.message]), [
      [1, 10, 'turn', 'approve'], [1, 10, 'animatic', undefined], [1, 10, 'turn', 'make it Editorial']]);
  });
  it('refuses actions while busy or at the wrong stage, and empty revisions', async () => {
    projects[10].busy = true;
    assert.equal((await call('POST', '/projects/10/render')).status, 409);
    projects[10] = project(10, { stage: 'done' });
    assert.equal((await call('POST', '/projects/10/render')).status, 409);
    assert.equal((await call('POST', '/projects/10/animatic')).status, 409);
    assert.equal((await call('POST', '/projects/10/revise', { body: { message: '   ' } })).status, 400);
    assert.equal((await call('POST', '/projects/10/revise', { body: { message: 'x'.repeat(2001) } })).status, 400);
    assert.deepEqual(started, []);
  });
  it('Studio links only for finished videos, for the caller', async () => {
    assert.equal((await call('GET', '/projects/10/studio-link')).status, 409);
    projects[10] = project(10, { stage: 'done' });
    assert.equal((await call('GET', '/projects/10/studio-link')).json.url, 'https://studio.test/open?p=conv-10&u=1');
  });
  it('a new project creates an explainer conversation and starts its first turn', async () => {
    assert.equal((await call('POST', '/projects', { body: { brief: 'short' } })).status, 400);
    assert.equal((await call('POST', '/projects', { body: { brief: 'A two minute explainer for our app', options: { bogus: 1 } } })).status, 400);
    const r = await call('POST', '/projects', { body: { brief: 'A two minute explainer for our app' } });
    assert.equal(r.status, 202);
    assert.equal(r.json.convId, 99);
    assert.deepEqual(inserted, [{ userId: 1, title: 'A two minute explainer for our app', agent: 'ExplainerAgent' }]);
    assert.equal(started[0].action.message, 'A two minute explainer for our app');
  });
});

describe('asset bin routes', () => {
  const withBins = () => project(10, {
    regenerable: [{ background: false, presenter: false, voice: false }, { background: true, presenter: false, voice: true }, { background: false, presenter: false, voice: false }],
    bins: [{ background: null }, { background: { key: 'k', current: 'assets/bg-aaaaaaaaaaaa.png', picked: null, versions: [{ file: 'assets/bg-aaaaaaaaaaaa.png', source: 'auto' }] } }, {}],
    images: [{ id: 'img1', name: 'shot.png', kind: 'screenshot', file: 'assets/media-img1.png' }],
  });
  it('the project view links asset files under /asset/', async () => {
    projects[10] = withBins();
    const r = await call('GET', '/projects/10');
    assert.equal(r.json.bins[1].background.currentUrl, '/api/video/projects/10/asset/bg-aaaaaaaaaaaa.png');
    assert.equal(r.json.bins[1].background.versions[0].url, '/api/video/projects/10/asset/bg-aaaaaaaaaaaa.png');
    assert.equal(r.json.images[0].url, '/api/video/projects/10/asset/media-img1.png');
  });
  it('serves asset files by pattern from assets/ only', async () => {
    const ok = await call('GET', '/projects/10/asset/bg-aaaaaaaaaaaa.png');
    assert.equal(ok.text, 'BG-BYTES');
    for (const name of ['state.json', '..%2Fstate.json', '..%2F..%2Fsecret.txt', '.hidden.png', 'bg-aaaaaaaaaaaa.png.exe', 'bg-missing0000.png']) {
      assert.ok([400, 404].includes((await call('GET', `/projects/10/asset/${name}`)).status), name);
    }
    assert.equal((await call('GET', '/projects/20/asset/bg-aaaaaaaaaaaa.png')).status, 404, "another user's project");
  });
  it('regenerate checks the scene and kind, then starts a background step', async () => {
    projects[10] = withBins();
    assert.equal((await call('POST', '/projects/10/scenes/1/regenerate', { body: { asset: 'background' } })).status, 202);
    assert.deepEqual(started[0].action, { kind: 'regenerate', scene: 1, asset: 'background' });
    assert.equal((await call('POST', '/projects/10/scenes/1/regenerate', { body: { asset: 'music' } })).status, 400);
    assert.equal((await call('POST', '/projects/10/scenes/0/regenerate', { body: { asset: 'background' } })).status, 400);
    assert.equal((await call('POST', '/projects/10/scenes/9/regenerate', { body: { asset: 'background' } })).status, 400);
    assert.equal((await call('POST', '/projects/10/scenes/x/regenerate', { body: { asset: 'background' } })).status, 400);
    projects[10].busy = true;
    assert.equal((await call('POST', '/projects/10/scenes/1/regenerate', { body: { asset: 'voice' } })).status, 409);
    assert.equal(started.length, 1);
  });
  it('pick and upload go to the session', async () => {
    assert.equal((await call('POST', '/projects/10/scenes/1/pick', { body: { asset: 'background', file: 'assets/bg-aaaaaaaaaaaa.png' } })).status, 200);
    assert.equal((await call('POST', '/projects/10/scenes/1/pick', { body: { asset: 'background', file: 7 } })).status, 400);
    assert.equal((await call('POST', '/projects/10/scenes/1/upload', { body: { image: { name: 'bg.png', dataUrl: 'data:image/png;base64,AA==' } } })).status, 200);
    assert.deepEqual(ops, [['pick', 10, 1, 'background', 'assets/bg-aaaaaaaaaaaa.png'], ['upload', 10, 1, 'bg.png']]);
  });
  it('media library uploads are validated and run as a background step', async () => {
    assert.equal((await call('POST', '/projects/10/images', { body: { images: [] } })).status, 400);
    assert.equal((await call('POST', '/projects/10/images', { body: { images: [{ name: 'a.html', dataUrl: 'data:text/html;base64,AA==' }] } })).status, 400);
    assert.equal((await call('POST', '/projects/10/images', { body: { images: [{ name: 'a.png', dataUrl: 'data:image/png;base64,AA==' }] } })).status, 202);
    assert.equal(started[0].action.kind, 'images');
    assert.equal(started[0].action.images[0].name, 'a.png');
  });
});

describe('frame-check, duplicate, delete, queue routes', () => {
  const withCritique = () => project(10, { critique: { findings: [{ scene: 2, issues: [{ check: 'clipped', detail: 'Headline cut off on the right', confirmed: true }] }] } });
  it('fix sends the note as a revision; ignore updates the note', async () => {
    projects[10] = withCritique();
    const fix = await call('POST', '/projects/10/critique', { body: { scene: 2, index: 0, action: 'fix' } });
    assert.equal(fix.status, 202);
    assert.match(started[0].action.message, /^Frame check on scene 3: something is cut off — Headline cut off on the right\./);
    assert.equal((await call('POST', '/projects/10/critique', { body: { scene: 2, index: 0, action: 'ignore' } })).status, 200);
    assert.deepEqual(ops, [['ignore', 10, 2, 0, true]]);
    assert.equal((await call('POST', '/projects/10/critique', { body: { scene: 2, index: 4, action: 'fix' } })).status, 404);
    assert.equal((await call('POST', '/projects/10/critique', { body: { scene: '2', index: 0, action: 'fix' } })).status, 400);
    projects[10] = { ...withCritique(), stage: 'done' };
    assert.equal((await call('POST', '/projects/10/critique', { body: { scene: 2, index: 0, action: 'fix' } })).status, 409);
  });
  it('duplicate makes a new conversation for the copy (and removes it again on failure)', async () => {
    const r = await call('POST', '/projects/10/duplicate');
    assert.equal(r.status, 201);
    assert.equal(r.json.convId, 99);
    assert.deepEqual(inserted, [{ userId: 1, title: 'Video 10 (copy)', agent: 'ExplainerAgent' }]);
    assert.equal(messages[0].convId, 99);
    projects[10] = project(10, { failCopy: true });
    assert.equal((await call('POST', '/projects/10/duplicate')).status, 500);
    assert.deepEqual(ops.at(-1), ['deleteConversation', 99, 1]);
    assert.equal((await call('POST', '/projects/20/duplicate')).status, 404);
  });
  it('delete trashes the caller\'s project only', async () => {
    assert.equal((await call('DELETE', '/projects/20')).status, 404);
    assert.deepEqual((await call('DELETE', '/projects/10')).json, { trashed: 10 });
  });
  it('reopen runs on the caller\'s project only', async () => {
    assert.equal((await call('POST', '/projects/20/reopen')).status, 404);
    assert.equal((await call('POST', '/projects/10/reopen')).status, 200);
    assert.deepEqual(ops.at(-1), ['reopen', 10]);
  });
  it('discard-edits runs on the caller\'s project only', async () => {
    assert.equal((await call('POST', '/projects/20/discard-edits')).status, 404);
    assert.equal((await call('POST', '/projects/10/discard-edits')).status, 200);
    assert.deepEqual(ops.at(-1), ['discard', 10]);
  });
  it('presenter portraits: options start a background step, a pick goes to the session, both owner-only', async () => {
    assert.equal((await call('POST', '/projects/10/portraits')).status, 400); // no presenter
    projects[10] = project(10, { presenter: { description: 'a man', frame: 'circle', current: 'assets/portrait-aaaaaaaaaaaa.png', picked: false, choices: ['assets/portrait-aaaaaaaaaaaa.png'] } });
    assert.equal((await call('POST', '/projects/20/portraits')).status, 404);
    const r = await call('POST', '/projects/10/portraits');
    assert.equal(r.status, 202);
    assert.deepEqual(started.at(-1).action, { kind: 'portraits' });
    assert.equal((await call('POST', '/projects/10/portrait', { body: {} })).status, 400);
    const pick = await call('POST', '/projects/10/portrait', { body: { file: 'assets/portrait-aaaaaaaaaaaa.png' } });
    assert.equal(pick.status, 200);
    assert.deepEqual(ops.at(-1), ['portrait', 10, 'assets/portrait-aaaaaaaaaaaa.png']);
    assert.equal(pick.json.presenter.currentUrl, '/api/video/projects/10/asset/portrait-aaaaaaaaaaaa.png');
    assert.deepEqual(pick.json.presenter.choices, [{ file: 'assets/portrait-aaaaaaaaaaaa.png', url: '/api/video/projects/10/asset/portrait-aaaaaaaaaaaa.png' }]);
  });
  it('queue status and cancel', async () => {
    assert.equal((await call('GET', '/queue')).json.jobs[0].own, true);
    assert.equal((await call('POST', '/projects/10/queue/cancel')).status, 200);
    assert.deepEqual(cancels, [[10, 1]]);
    projects[11] = project(11);
    assert.equal((await call('POST', '/projects/11/queue/cancel')).status, 409);
  });
});
