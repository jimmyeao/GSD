/**
 * Saved user assets (images / videos shown in chat): file under
 * data/assets/<userId>/ plus an `assets` row. Moved out of server.js so the
 * explainer runner can save videos for REST-started jobs too.
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stmts } from '../db.js';

const ASSETS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'data', 'assets');

export function saveAsset(userId, convId, type, filename, buffer, title) {
  const userDir = join(ASSETS_DIR, String(userId));
  mkdirSync(userDir, { recursive: true });
  writeFileSync(join(userDir, filename), buffer);
  const result = stmts.insertAsset.run(userId, convId, type, filename, null, title, buffer.length);
  return result.lastInsertRowid;
}

/** Behind NGINX the browser calls /api/assets/... with the session cookie; relative keeps the origin. */
export function assetUrl(_socket, assetId) {
  return `/api/assets/${assetId}/file`;
}
