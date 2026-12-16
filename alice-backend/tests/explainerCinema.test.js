import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { resolveStyle } from '../src/agents/explainer/styles.js';
import { buildLayoutHtml } from '../src/agents/explainer/layouts.js';
import { buildGeneratedHtml, validateGenerated } from '../src/agents/explainer/visuals/generated.js';
import { applyFilmFormat, filmFields, filmEffects, filmPromptRules } from '../src/agents/explainer/film.js';
import { buildIndexHtml } from '../src/agents/explainer/timeline.js';
import '../src/agents/explainer/visuals/index.js';

const st = resolveStyle({ style: 'cinema', palette: { accent: '#4cc9f0' } });
const canvas = { width: 1680, height: 820 };
const SHOT = 'the founder alone at a cluttered desk at 2am, lit by his laptop';

describe('cinema style (film / advert look)', () => {
  it('footage gets no lower-third; other styles keep it', () => {
    const spec = validateGenerated({ shot: SHOT }).spec;
    const info = { duration: 6, visualAsset: { still: 'assets/gen-aaaaaaaaaaaa-still.png' } };
    assert.doesNotMatch(buildGeneratedHtml('scene-1', { headline: 'Two in the morning' }, spec, { ...info, style: st }), /Two in the morning/);
    assert.match(buildGeneratedHtml('scene-1', { headline: 'Two in the morning' }, spec, { ...info, style: resolveStyle({ style: 'midnight' }) }), /Two in the morning/);
  });

  it('a screenshot insert is a centred hero shot with no text or window chrome', () => {
    const scene = { type: 'narrated', layout: 'showcase', media: 'img1', headline: 'The whole company', bullets: ['Today at a glance'] };
    const html = buildLayoutHtml('scene-6', scene, { style: st, duration: 7, canvas, mediaFile: 'assets/today.png', mediaSize: { width: 1600, height: 1000 } });
    assert.doesNotMatch(html, /The whole company|Today at a glance|id="scene-6-chrome"/);
    assert.match(html, /scene-6-shot \{ position: absolute; left: \d+px/);
    const plain = buildLayoutHtml('scene-6', scene, { style: resolveStyle({ style: 'midnight' }), duration: 7, canvas, mediaFile: 'assets/today.png', mediaSize: { width: 1600, height: 1000 } });
    assert.match(plain, /The whole company/);
  });

  it('the end card is the line and the URL as plain text — no button', () => {
    const html = buildLayoutHtml('scene-9', { type: 'outro', layout: 'cta', headline: 'Build Without Boundaries', bullets: ['vanturix.com'] }, { style: st, duration: 4, canvas });
    assert.match(html, /scene-9-url/);
    assert.doesNotMatch(html, /-btn/);
  });

  it('captions have no box, and a soft shadow instead', () => {
    const plan = { style: 'cinema', palette: { accent: '#4cc9f0' }, scenes: [{ type: 'narrated', speech: 'Hello there.', headline: 'H', bullets: [], layout: 'statement' }] };
    const html = buildIndexHtml(plan, [{ voiceFile: 'assets/v.wav', voiceDur: 2, words: [{ text: 'Hello', start: 0, end: 0.4 }, { text: 'there.', start: 0.4, end: 0.9 }] }]);
    assert.match(html, /\.caption span \{ background: transparent;[^}]*text-shadow:/);
  });
});

describe('film format cuts like an advert', () => {
  const plan = () => filmFields({ cast: { description: 'a man, 30s', gender: 'male' }, look: 'anamorphic' }, {
    title: 'Vanturix — Build', scenes: [
      { type: 'title', headline: 'T', bullets: [], layout: 'title', effects: { transition: '', items: ['logo-sting'] } },
      { type: 'narrated', speech: 'One idea.', headline: 'Day one', bullets: [], layout: 'statement', visual_idea: SHOT, effects: { transition: 'flash-through-white', items: ['blur-in'] } },
      { type: 'outro', headline: 'Go', bullets: ['vanturix.com'], layout: 'cta', effects: { transition: 'light-leak', items: [] } },
    ],
  });

  it('defaults to the cinema style, soft dissolves only and film grain', () => {
    const p = applyFilmFormat(plan());
    assert.equal(p.style, 'cinema');
    assert.ok(p.scenes.every(s => !s.effects.transition && !s.effects.items.length));
    assert.equal(p.effects.overlay, 'grain');
    assert.equal(filmEffects({ format: 'explainer', scenes: [{ effects: { transition: 'x' } }] }).scenes[0].effects.transition, 'x');
  });

  it('asks for natural advert voiceover without signposts', () => {
    assert.match(filmPromptRules(), /like a TV advert/);
    assert.match(filmPromptRules(), /No labels or signposts/);
  });
});
