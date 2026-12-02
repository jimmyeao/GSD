/**
 * The built-in "layout" visual kind: the code-owned layout library
 * (layouts.js via timeline.fallbackSceneHtml). Always available; the
 * fallback for every other kind.
 */

import { fallbackSceneHtml } from '../timeline.js';

export const layoutKind = {
  id: 'layout',
  label: 'Standard layout',
  phase: 'compose',
  available: () => true,
  plannerHint: 'the standard layouts (bullets, stat, steps, compare, statement, showcase, title, cta)',
  validate: () => ({ spec: {} }),
  build: (compId, scene, _spec, info) => fallbackSceneHtml(compId, scene, info),
};
