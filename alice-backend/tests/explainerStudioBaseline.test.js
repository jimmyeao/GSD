import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync, rmSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { EXPLAINERS_DIR } from '../src/agents/explainer/pipeline.js';
import { studioStampBaseline } from '../src/agents/explainer/studio.js';
import { hasStudioEdits, compositionMtime } from '../src/agents/explainer/session.js';

const dir = join(EXPLAINERS_DIR, 'conv-990000201');
const readState = () => JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8'));
const touch = (secondsFromNow) => { const t = new Date(Date.now() + secondsFromNow * 1000); utimesSync(join(dir, 'index.html'), t, t); };

function setup(over = {}) {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, 'compositions'), { recursive: true });
  writeFileSync(join(dir, 'index.html'), '<div data-composition-id="root"></div>');
  touch(-60);
  writeFileSync(join(dir, 'state.json'), JSON.stringify({ stage: 'done', composedAt: compositionMtime(dir), ...over }));
}
after(() => rmSync(dir, { recursive: true, force: true }));

describe('Studio id stamping is not a hand edit', () => {
  it('re-baselines a clean project after Studio stamps its files', () => {
    setup();
    const rebaseline = studioStampBaseline(dir);
    touch(0); // Studio's stampProjectHfIds rewrites the file
    assert.equal(hasStudioEdits(dir, readState()), true); // mtime alone would say "edited"
    rebaseline();
    assert.equal(hasStudioEdits(dir, readState()), false);
    touch(30); // a real edit made later in Studio
    assert.equal(hasStudioEdits(dir, readState()), true);
  });

  it('keeps existing hand edits locked', () => {
    setup({ handEdited: true });
    const before = readState().composedAt;
    studioStampBaseline(dir)();
    assert.equal(readState().composedAt, before);
  });

  it('leaves projects that are not finished alone', () => {
    setup({ stage: 'storyboard' });
    const before = readState().composedAt;
    const rebaseline = studioStampBaseline(dir);
    touch(0);
    rebaseline();
    assert.equal(readState().composedAt, before);
  });
});
