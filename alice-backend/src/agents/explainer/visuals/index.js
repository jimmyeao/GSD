/**
 * Entry point for scene visual kinds: registers the built-in kinds, then
 * re-exports the registry. Import from here, not registry.js, so the
 * built-ins are always present.
 */

import { registerVisual, visualKind } from './registry.js';
import { layoutKind } from './layout.js';
import { diagramKind } from './diagram.js';
import { threeKind } from './three.js';
import { blenderKind } from './blender.js';
import { stockKind } from './stock.js';

for (const kind of [layoutKind, diagramKind, threeKind, blenderKind, stockKind]) {
  if (!visualKind(kind.id)) registerVisual(kind);
}

export * from './registry.js';
