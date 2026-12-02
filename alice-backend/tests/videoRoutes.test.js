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

let server, base, dir, projects, started, edits, inserted;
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
  writeFileSync(join(dir, 'secret.txt'), 'nope');
  const app = express();
  app.use(express.json());
  app.use(createVideoRouter({
    auth: (req, res, next) => (req.get('x-test-user') ? ((req.user = { id: Number(req.get('x-test-user')) }), next()) : res.status(401).json({ error: 'auth' })),
    db: {
      getConversation: { get: (id, userId) => (OWNERS[id] === userId ? { id } : undefined) },
      listUserConversationsForVideo: { all: (userId) => Object.entries(OWNERS).filter(([, u]) => u === userId).map(([id]) => ({ id: Number(id) })) },
      insertConversation: { run: (userId, title, agent) => { inserted.push({ userId, title, agent }); return { lastInsertRowid: 99 }; } },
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
  started = []; edits = []; inserted = [];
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
