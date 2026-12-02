/**
 * Entry point for scene visual kinds: registers the built-in kinds, then
 * re-exports the registry. Import from here, not registry.js, so the
 * built-ins are always present.
 */

import { registerVisual, visualKind } from './registry.js';
import { layoutKind } from './layout.js';

if (!visualKind(layoutKind.id)) registerVisual(layoutKind);

export * from './registry.js';
