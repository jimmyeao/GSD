import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { validateDiagram, buildDiagramHtml } from '../src/agents/explainer/visuals/diagram.js';
import { layoutDiagram, LIMITS, wrapLines } from '../src/agents/explainer/visuals/diagramLayout.js';
import { availableVisualKinds, normalizeVisual, buildSceneHtml } from '../src/agents/explainer/visuals/index.js';
import { resolveStyle, STYLE_IDS } from '../src/agents/explainer/styles.js';
import { staticCheck, timingProblems } from '../src/agents/explainer/sceneWriter.js';
import { normalizePlan, buildPlannerPrompt } from '../src/agents/explainer/planner.js';

const spec = (over = {}) => validateDiagram({
  layout: 'flow',
  nodes: [{ id: 'src', label: 'Data sources' }, { id: 'sync', label: 'Nightly sync' }, { id: 'model', label: 'Data model' }, { id: 'rep', label: 'Live report' }],
  edges: [{ from: 'src', to: 'sync' }, { from: 'sync', to: 'model', label: 'validated' }, { from: 'model', to: 'rep' }],
  ...over,
}).spec;
const narrated = { type: 'narrated', headline: 'How it *works*', bullets: [], speech: 'x' };
const info = (over = {}) => ({ style: resolveStyle({ style: 'sketch' }), duration: 8, words: [], canvas: { width: 1680, height: 760 }, ...over });

describe('diagram spec validation', () => {
  it('needs at least two labelled nodes', () => {
    assert.match(validateDiagram({ nodes: ['Only one'] }).error, /at least 2/);
    assert.match(validateDiagram({}).error, /at least 2/);
  });

  it('caps node count and label lengths, strips markup', () => {
    const v = validateDiagram({ nodes: Array.from({ length: 12 }, (_, i) => `Node <b>${i}</b> with a rather long label that keeps going`) }).spec;
    assert.equal(v.nodes.length, LIMITS.nodes);
    assert.ok(v.nodes.every(n => n.label.length <= LIMITS.label && !/[<>*]/.test(n.label)));
    assert.equal(new Set(v.nodes.map(n => n.id)).size, v.nodes.length);
  });

  it('resolves edges by id, label or position; drops dangling, self and duplicate edges', () => {
    const v = validateDiagram({ nodes: [{ id: 'a', label: 'Alpha' }, { id: 'b', label: 'Beta' }, 'Gamma'], edges: [
      { from: 'a', to: 'b' }, { from: 'Beta', to: 'gamma' }, { from: '1', to: '3' },
      { from: 'a', to: 'nowhere' }, { from: 'b', to: 'b' }, { from: 'a', to: 'b' },
    ] }).spec;
    assert.deepEqual(v.edges, [{ from: 'a', to: 'b' }, { from: 'b', to: 'gamma' }, { from: 'a', to: 'gamma' }]);
  });

  it('caps edges and their labels', () => {
    const nodes = ['A', 'B', 'C', 'D', 'E', 'F'];
    const edges = nodes.flatMap(f => nodes.map(t => ({ from: f, to: t, label: 'a very long edge label indeed' })));
    const v = validateDiagram({ nodes, edges }).spec;
    assert.equal(v.edges.length, LIMITS.edges);
    assert.ok(v.edges.every(e => e.label.length <= LIMITS.edgeLabel));
  });

  it('without usable edges, draws the obvious chain / ring / star', () => {
    const nodes = ['A', 'B', 'C'];
    assert.deepEqual(validateDiagram({ layout: 'flow', nodes }).spec.edges, [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }]);
    assert.deepEqual(validateDiagram({ layout: 'cycle', nodes }).spec.edges.at(-1), { from: 'c', to: 'a' });
    assert.deepEqual(validateDiagram({ layout: 'hub', nodes }).spec.edges, [{ from: 'a', to: 'b' }, { from: 'a', to: 'c' }]);
  });

  it('defaults unknown layouts to flow and unknown shapes to box', () => {
    const v = validateDiagram({ layout: 'spiral', nodes: [{ label: 'A', shape: 'star' }, { label: 'B', shape: 'ellipse' }] }).spec;
    assert.equal(v.layout, 'flow');
    assert.deepEqual(v.nodes.map(n => n.shape), ['box', 'ellipse']);
  });
});

describe('diagram layout', () => {
  const overlaps = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  const areas = { wide: { width: 1680, height: 630 }, narrow: { width: 660, height: 490 } };
  const specs = {
    flow: spec(),
    branching: spec({ nodes: ['A', 'B', 'C', 'D', 'E'], edges: [{ from: 'A', to: 'B' }, { from: 'B', to: 'C' }, { from: 'B', to: 'D' }, { from: 'D', to: 'A' }, { from: 'A', to: 'E' }] }),
    cycle: spec({ layout: 'cycle', nodes: ['Measure', 'Review', 'Decide', 'Act'], edges: [] }),
    hub: spec({ layout: 'hub', nodes: ['Hub', 'Finance', 'Sales', 'Ops', 'HR', 'Legal', 'IT'], edges: [] }),
  };

  for (const [name, s] of Object.entries(specs)) {
    for (const [size, area] of Object.entries(areas)) {
      it(`${name} (${size}): nodes stay inside the area and never overlap`, () => {
        const g = layoutDiagram(s, area);
        assert.equal(g.nodes.length, s.nodes.length);
        for (const n of g.nodes) assert.ok(n.x >= 0 && n.y >= 0 && n.x + n.w <= area.width && n.y + n.h <= area.height, `${n.id} out of bounds`);
        g.nodes.forEach((a, i) => g.nodes.slice(i + 1).forEach(b => assert.ok(!overlaps(a, b), `${a.id} overlaps ${b.id}`)));
        assert.deepEqual([...g.order].sort(), s.nodes.map((_, i) => i));
        assert.ok(g.fontSize >= 20 && g.fontSize <= 44);
        assert.deepEqual(layoutDiagram(s, area), g);
      });
    }
  }

  it('flows left→right in a wide area, top→bottom in a narrow one', () => {
    const wide = layoutDiagram(specs.flow, areas.wide).nodes, tall = layoutDiagram(specs.flow, areas.narrow).nodes;
    assert.ok(wide[0].x < wide[1].x && wide[0].y === wide[1].y);
    assert.ok(tall[0].y < tall[1].y && tall[0].x === tall[1].x);
  });

  it('curves back edges round instead of drawing them through nodes', () => {
    const g = layoutDiagram(specs.branching, areas.wide);
    const back = g.edges.find(e => e.from === 'd' && e.to === 'a');
    assert.ok(back.c, 'back edge is a curve');
    assert.equal(g.edges.find(e => e.from === 'a' && e.to === 'b').c, null);
  });

  it('wraps labels greedily', () => {
    assert.equal(wrapLines('Clean data model', 10), 2);
    assert.equal(wrapLines('Act', 10), 1);
  });
});

describe('diagram visual kind', () => {
  it('is installed and offered to the planner with its spec shape', () => {
    assert.ok(availableVisualKinds().includes('diagram'));
    const prompt = buildPlannerPrompt({ brief: 'b', format: 'explainer', presenter: false, maxPresenterScenes: 0, targetSeconds: 30 })[0].content;
    assert.match(prompt, /- "diagram": a diagram drawn on screen/);
    assert.match(prompt, /"layout": "flow" \| "cycle" \| "hub"/);
  });

  it('the planner keeps a cleaned diagram spec on a narrated scene', () => {
    const plan = normalizePlan({ title: 'T', scenes: [
      { type: 'title', headline: 'T' },
      { type: 'narrated', speech: 'Data flows in.', headline: 'Flow', visual: { kind: 'diagram', spec: { nodes: ['In', 'Out', 'In'], edges: [{ from: 'In', to: 'Out' }, { from: 'In', to: 'ghost' }] } } },
      { type: 'outro', headline: 'Go', bullets: ['Try'] },
    ] }, { presenter: false, maxPresenterScenes: 0 });
    const v = plan.scenes.find(s => s.headline === 'Flow').visual;
    assert.equal(v.kind, 'diagram');
    assert.deepEqual(v.spec.edges, [{ from: 'in', to: 'out' }]);
    assert.match(normalizeVisual({ kind: 'diagram', spec: { nodes: ['x'] } }, narrated).rejected, /diagram: needs at least 2/);
  });

  for (const style of STYLE_IDS) {
    it(`${style}: passes the scene lint, every tween is absolutely timed, output is deterministic`, () => {
      const inf = info({ style: resolveStyle({ style }) });
      const html = buildDiagramHtml('scene-4', narrated, spec(), inf);
      assert.equal(html, buildDiagramHtml('scene-4', narrated, spec(), inf));
      assert.deepEqual(staticCheck(html, 'scene-4', 'Inter', null, { duration: 8 }), []);
      assert.deepEqual(timingProblems(html.match(/<script>[\s\S]*<\/script>/)[0], 8), []);
      for (const label of ['Data sources', 'Nightly sync', 'Data model', 'Live report', 'validated', 'How it works']) assert.ok(html.includes(label), label);
    });
  }

  it('reveals each node when the narration names it, and edges once both ends are up', () => {
    const words = [{ text: 'First', start: 0.2 }, { text: 'data', start: 1.0 }, { text: 'then', start: 2.0 }, { text: 'nightly', start: 3.0 }];
    const html = buildDiagramHtml('scene-4', { ...narrated, headline: '' }, spec(), info({ words }));
    const at = (sel) => Number(new RegExp(`tl\\.fromTo\\("${sel} \\.rk-s".*?, ([\\d.]+)\\);`).exec(html)[1]);
    assert.equal(at('#scene-4-n0'), 0.85); // "data" at 1.0 − 0.15
    assert.equal(at('#scene-4-n1'), 2.85); // "nightly"
    assert.equal(at('#scene-4-e0'), 3.3); // after both ends: 2.85 + 0.45
  });

  it('fits a presenter-scene column and renders through buildSceneHtml', () => {
    const scene = { type: 'presenter', headline: 'Hub', visual: { kind: 'diagram', spec: spec({ layout: 'hub' }) } };
    const html = buildSceneHtml('scene-5', scene, info({ canvas: { width: 660, height: 640 } }));
    assert.match(html, /data-composition-id="scene-5" data-width="660" data-height="640"/);
    assert.match(html, /<svg id="scene-5-svg"/);
  });
});
