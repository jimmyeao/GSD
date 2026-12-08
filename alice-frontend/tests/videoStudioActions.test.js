/**
 * VideoStudio._actions — the 'Open in HyperFrames Studio' action per stage:
 * while the render runs, the button is disabled and a hint says Studio opens
 * when the render finishes; once the stage is 'done' the button is live.
 *
 * The view builds real DOM through ./dom.js, so the test installs a minimal
 * DOM shim (document.createElement / createTextNode / Node) before calling
 * _actions — no browser and no extra dependencies. videoStudio.js is imported
 * dynamically, after the shim is in place.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

// ── Minimal DOM shim ──────────────────────────────────────────────────────
class TestNode {}
class TestText extends TestNode {
  constructor(text) { super(); this.data = String(text); }
  get textContent() { return this.data; }
}
class TestElement extends TestNode {
  constructor(tag) {
    super();
    this.tagName = String(tag).toUpperCase();
    this.attributes = new Map();
    this.children = [];
    this.listeners = {};
    this.className = '';
    this.style = {};
  }
  addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  hasAttribute(name) { return this.attributes.has(name); }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = [...nodes]; }
  get textContent() { return this.children.map((c) => c.textContent ?? '').join(''); }
}
globalThis.document ??= {
  createElement: (tag) => new TestElement(tag),
  createTextNode: (text) => new TestText(text),
  cookie: '',
};
globalThis.Node ??= TestNode;

const { VideoStudio } = await import('../src/js/videoStudio/videoStudio.js');

const studio = new VideoStudio({ append() {} }, null);
const project = (stage, extra = {}) => ({ convId: 'c1', stage, busy: false, handEdited: false, plan: { scenes: [] }, ...extra });

function* walk(node) {
  yield node;
  for (const child of node.children ?? []) yield* walk(child);
}
const studioButtons = (root) => [...walk(root)].filter((n) => n.tagName === 'BUTTON' && n.textContent === 'Open in HyperFrames Studio');
const hints = (root) => [...walk(root)].filter((n) => n.tagName === 'SPAN' && n.className.includes('vs-hint'));
const renderHint = (root) => hints(root).filter((h) => h.textContent.includes('available when the render finishes'));

describe('VideoStudio._actions — Open in HyperFrames Studio', () => {
  it('is disabled with an "available when the render finishes" hint during rendering', () => {
    const actions = studio._actions(project('rendering'));
    const [btn] = studioButtons(actions);
    assert.ok(btn, 'the button is present while rendering');
    assert.ok(btn.hasAttribute('disabled'), 'the button is disabled while rendering');
    assert.match(btn.getAttribute('title') ?? '', /render finishes/, 'the tooltip explains why it is disabled');
    assert.ok(renderHint(actions).length > 0, 'a hint says Studio is available when the render finishes');
  });

  it('is enabled once the stage is done', () => {
    const actions = studio._actions(project('done'));
    const [btn] = studioButtons(actions);
    assert.ok(btn, 'the button is present when done');
    assert.ok(!btn.hasAttribute('disabled'), 'the button is enabled when done');
    assert.equal(renderHint(actions).length, 0, 'the hint is gone once the render finished');
  });
});