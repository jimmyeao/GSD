import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { parseCsv, buildThemes } from '../scripts/import-video-styles.mjs';
import { loadThemes, shortlist, fitPalette, applyTheme, normalizeTheme, contrast, TEXT_MIN, ACCENT_MIN } from '../src/agents/explainer/themes.js';
import { STYLES, RENDER_FONTS, resolveStyle } from '../src/agents/explainer/styles.js';
import { buildPlannerPrompt, normalizePlan } from '../src/agents/explainer/planner.js';

const HEX = /^#[0-9a-f]{6}$/;

describe('theme import (ui-ux-pro-max CSVs)', () => {
  let dir;
  before(() => {
    dir = mkdtempSync(join(tmpdir(), 'themes-'));
    writeFileSync(join(dir, 'colors.csv'), [
      'No,Product Type,Primary,On Primary,Secondary,On Secondary,Accent,On Accent,Background,Foreground,Card,Card Foreground,Muted,Muted Foreground,Border,Destructive,On Destructive,Ring,Notes',
      '1,SaaS (General),#2563EB,#FFFFFF,#3B82F6,#000000,#EA580C,#000000,#F8FAFC,#1E293B,#FFFFFF,#1E293B,#E9EFF8,#475569,#E2E8F0,#DC2626,#FFFFFF,#2563EB,"Trust blue, orange CTA [Accent adjusted from #F97316]"',
      '2,Broken,blue,#FFFFFF,#3B82F6,#000000,#EA580C,#000000,#F8FAFC,#1E293B,#FFFFFF,#1E293B,#E9EFF8,#475569,#E2E8F0,#DC2626,#FFFFFF,#2563EB,bad hex',
    ].join('\n'));
    writeFileSync(join(dir, 'products.csv'), 'No,Product Type,Keywords\n1,SaaS (General),"app, b2b, cloud"\n');
    writeFileSync(join(dir, 'typography.csv'), [
      'No,Font Pairing Name,Category,Heading Font,Body Font,Mood/Style Keywords,Best For,Google Fonts URL,CSS Import,Tailwind Config,Notes',
      '1,Classic Elegant,Serif + Sans,Playfair Display,Inter,"elegant, luxury","Luxury brands",u,i,t,n',
      '2,Exotic,Sans,Some Fancy Font,Inter,"fancy","Anything",u,i,t,n',
      '3,Minimal Swiss,Sans,Playfair Display,Inter,"minimal, swiss","Docs",u,i,t,n',
    ].join('\n'));
  });
  after(() => rmSync(dir, { recursive: true, force: true }));

  it('parses quoted CSV fields with commas and doubled quotes', () => {
    assert.deepEqual(parseCsv('a,b\n"x, y","say ""hi"""\n'), [{ a: 'x, y', b: 'say "hi"' }]);
  });

  it('keeps valid palettes with product keywords, drops bad hex and unrenderable fonts, merges duplicate pairings', () => {
    const t = buildThemes(dir);
    assert.deepEqual(t.palettes.map(p => p.id), ['saas-general']);
    assert.equal(t.palettes[0].note, 'Trust blue, orange CTA');
    assert.ok(t.palettes[0].keywords.includes('cloud'));
    assert.equal(t.palettes[0].colors.accent, '#ea580c');
    assert.deepEqual(t.fonts.map(f => f.id), ['classic-elegant']);
    assert.ok(t.fonts[0].keywords.includes('swiss'));
    assert.match(t._notice, /MIT License/);
  });
});

describe('committed theme data', () => {
  const t = loadThemes();
  it('has palettes and font pairings the renderer can draw', () => {
    assert.ok(t.palettes.length > 100);
    assert.ok(t.fonts.length > 3);
    for (const f of t.fonts) assert.ok(RENDER_FONTS.includes(f.display) && RENDER_FONTS.includes(f.body), f.id);
    for (const p of t.palettes) assert.ok(Object.values(p.colors).every(c => HEX.test(c)), p.id);
  });

  it('every fitted palette is readable in both modes', () => {
    for (const p of t.palettes) {
      for (const mode of ['light', 'dark']) {
        const f = fitPalette(p, mode);
        if (!f) continue; // unreadable → preset colours are kept
        assert.ok(contrast(f.colors.text, f.colors.bg) >= TEXT_MIN, `${p.id} ${mode} text`);
        assert.ok(contrast(f.accentFallback, f.colors.bg) >= ACCENT_MIN, `${p.id} ${mode} accent`);
        assert.equal(contrast(f.colors.bg, '#000000') < contrast(f.colors.bg, '#ffffff'), mode === 'dark', `${p.id} ${mode} ground`);
      }
    }
  });

  it('shortlists palettes by the brief, falls back to the first font pairings', () => {
    const s = shortlist('A short explainer for our cloud accounting software for small businesses');
    assert.ok(s.palettes.length > 0 && s.palettes.length <= 5);
    assert.ok(s.palettes.some(p => /saas|financ|account/.test(p.id)), s.palettes.map(p => p.id).join());
    assert.deepEqual(shortlist('').palettes, []);
    assert.equal(shortlist('').fonts.length, 4);
  });
});

describe('applying a theme', () => {
  const fin = loadThemes().palettes.find(p => p.id === 'saas-general');

  it('recolours and re-fonts a preset without mutating it', () => {
    const before = structuredClone(STYLES.midnight);
    const out = applyTheme(STYLES.midnight, { palette: fin.id, fonts: 'classic-elegant' });
    assert.deepEqual(STYLES.midnight, before);
    assert.equal(out.font.display, 'Playfair Display');
    assert.notEqual(out.colors.bg, STYLES.midnight.colors.bg);
    assert.equal(out.motion, STYLES.midnight.motion); // the look stays the preset's
  });

  it("keeps Sketch's handwriting and ignores unknown ids", () => {
    assert.equal(applyTheme(STYLES.sketch, { fonts: 'classic-elegant' }).font.display, 'Caveat');
    assert.equal(applyTheme(STYLES.midnight, { palette: 'nope', fonts: 'nope' }), STYLES.midnight);
    assert.equal(normalizeTheme({ palette: 'nope' }), null);
    assert.deepEqual(normalizeTheme({ palette: fin.id, fonts: 7 }), { palette: fin.id, fonts: null });
  });

  it('a readable brand accent still beats the theme accent', () => {
    const themed = resolveStyle({ style: 'editorial', theme: { palette: fin.id } });
    assert.equal(themed.palette.bg, fin.colors.background);
    assert.equal(resolveStyle({ style: 'editorial', theme: { palette: fin.id }, palette: { accent: '#7c2d12' } }).palette.accent, '#7c2d12');
    assert.equal(themed.palette.accent, fin.colors.accent);
  });
});

describe('planner and themes', () => {
  const base = { format: 'explainer', presenter: false, maxPresenterScenes: 0, targetSeconds: 30 };
  const raw = (over) => ({ title: 'T', style: 'editorial', scenes: [{ type: 'title', headline: 'T' }, { type: 'narrated', speech: 'Hi.', headline: 'A' }, { type: 'outro', headline: 'Go', bullets: ['Try'] }], ...over });

  it('offers the brief-matched palettes and font pairings', () => {
    const prompt = buildPlannerPrompt({ ...base, brief: 'cloud accounting software for small businesses' })[0].content;
    assert.match(prompt, /"theme": \{ "palette": "[a-z-]+"/);
    assert.match(prompt, /fonts \(headline \+ body pairing\):\n {2}- "/);
  });

  it('keeps a valid theme, drops unknown ids, and uses the theme accent when there is no brand colour', () => {
    const p = normalizePlan(raw({ theme: { palette: 'saas-general', fonts: 'made-up' }, palette: { accent: '' } }), base);
    assert.deepEqual(p.theme, { palette: 'saas-general', fonts: null });
    assert.equal(p.palette.accent, '#ea580c');
    assert.equal(normalizePlan(raw({ theme: { palette: 'x' } }), base).theme, undefined);
    assert.equal(normalizePlan(raw({ theme: { palette: 'saas-general' }, palette: { accent: '#7c2d12' } }), base).palette.accent, '#7c2d12');
  });
});
