#!/usr/bin/env node
/**
 * Build config/video-styles.json (explainer themes) from the ui-ux-pro-max
 * skill's data (https://github.com/nextlevelbuilder/ui-ux-pro-max-skill, MIT).
 *
 *   node scripts/import-video-styles.mjs <ui-ux-pro-max>/.claude/skills/ui-ux-pro-max/data
 *
 * Takes the per-product-type palettes (colors.csv, keywords from
 * products.csv) and the font pairings (typography.csv) whose fonts the
 * explainer renderer can use without a network fetch (styles.RENDER_FONTS).
 * Only colours, fonts and descriptive keywords are kept.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RENDER_FONTS } from '../src/agents/explainer/styles.js';

const HEX = /^#[0-9a-f]{6}$/i;

/** Minimal RFC 4180 CSV parser (quoted fields, doubled quotes, newlines in quotes). */
export function parseCsv(text) {
  const rows = [];
  let row = [], field = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; } else if (c === '"') quoted = false; else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some(f => f !== '')) rows.push(row);
      row = [];
    } else field += c;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  const [head, ...body] = rows;
  return body.map(r => Object.fromEntries(head.map((h, k) => [h.trim(), (r[k] ?? '').trim()])));
}

const slug = (s) => s.toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
const words = (s) => [...new Set(String(s).toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length > 2))];

export function buildThemes(dataDir) {
  const read = (f) => parseCsv(readFileSync(join(dataDir, f), 'utf8'));
  const products = new Map(read('products.csv').map(p => [p['Product Type'], p]));
  const palettes = [];
  for (const c of read('colors.csv')) {
    const cols = { primary: c.Primary, secondary: c.Secondary, accent: c.Accent, background: c.Background, foreground: c.Foreground, card: c.Card, muted: c.Muted, border: c.Border };
    if (!Object.values(cols).every(v => HEX.test(v))) continue;
    let id = slug(c['Product Type']);
    while (palettes.some(p => p.id === id)) id = `${id}-2`;
    const p = products.get(c['Product Type']);
    const note = c.Notes.replace(/\s*\[[^\]]*\]\s*/g, ' ').trim();
    palettes.push({
      id, label: c['Product Type'], note,
      keywords: words(`${c['Product Type']} ${p?.Keywords ?? ''} ${note}`).slice(0, 24),
      colors: Object.fromEntries(Object.entries(cols).map(([k, v]) => [k, v.toLowerCase()])),
    });
  }
  const fonts = [];
  for (const t of read('typography.csv')) {
    const display = t['Heading Font'], body = t['Body Font'];
    if (!RENDER_FONTS.includes(display) || !RENDER_FONTS.includes(body)) continue;
    const same = fonts.find(f => f.display === display && f.body === body);
    const kw = words(`${t['Mood/Style Keywords']} ${t['Best For']}`);
    if (same) { same.keywords = [...new Set([...same.keywords, ...kw])].slice(0, 30); continue; }
    fonts.push({ id: slug(t['Font Pairing Name']), label: t['Font Pairing Name'], display, body, mood: t['Mood/Style Keywords'].slice(0, 120), keywords: kw.slice(0, 30) });
  }
  return {
    _notice: 'Palettes and font pairings derived from ui-ux-pro-max-skill (https://github.com/nextlevelbuilder/ui-ux-pro-max-skill), Copyright (c) 2024 Next Level Builder, MIT License. Regenerate with scripts/import-video-styles.mjs.',
    palettes, fonts,
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dir = process.argv[2];
  if (!dir) { console.error('usage: import-video-styles.mjs <ui-ux-pro-max data dir>'); process.exit(1); }
  const out = fileURLToPath(new URL('../config/video-styles.json', import.meta.url));
  const themes = buildThemes(resolve(dir));
  writeFileSync(out, `${JSON.stringify(themes, null, 1)}\n`);
  console.log(`wrote ${out}: ${themes.palettes.length} palettes, ${themes.fonts.length} font pairings`);
}
