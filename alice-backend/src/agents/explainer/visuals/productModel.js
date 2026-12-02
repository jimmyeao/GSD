/**
 * Product photo → 3D model (Hunyuan3D-2.1 GLB), shared by the "three"
 * product-turntable and the "blender" product-hero templates. Models are
 * cached per photo (assets/model-<sha1 of the photo>.glb), so a video made
 * with one kind reuses the model made for the other.
 */

import { existsSync, readFileSync, copyFileSync, mkdirSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { freemem } from 'node:os';
import { createHash } from 'node:crypto';

/** A project-relative path, refusing anything outside the project. */
export const inProject = (dir, rel) => {
  const p = resolve(dir, rel);
  if (!p.startsWith(resolve(dir) + sep)) throw new Error('media path outside the project');
  return p;
};

// Hunyuan3D-2.1 shares unified memory with the running LLM. Measured on this
// box (2026-12-02): MemAvailable fell 42 → 10.4 GB during one run (~32 GB
// peak, texture stage). Never start it without that plus headroom — the
// product is shown as its photo instead.
const MIN_FREE_GB = Number(process.env.HUNYUAN3D_MIN_FREE_GB) || 40;

/** Available memory in GB (MemAvailable, which counts reclaimable cache; os.freemem() does not). */
export function availableGb() {
  try {
    const kb = Number(/MemAvailable:\s+(\d+)/.exec(readFileSync('/proc/meminfo', 'utf8'))?.[1]);
    if (kb) return kb / 1048576;
  } catch { /* not Linux */ }
  return freemem() / 1073741824;
}

const hunyuanReady = async () => {
  const { CONDA_BIN, HUNYUAN3D_DIR } = await import('../../hunyuan3dWorker.js');
  return existsSync(CONDA_BIN) && existsSync(join(HUNYUAN3D_DIR, 'generate_3d_asset.py'));
};

/** The attached image for a product spec, and where its model is (or would be) cached. */
export function productPhoto(dir, images, id) {
  const photo = images.find(i => i.id === id && i.kind !== 'video');
  if (!photo) throw new Error(`image ${id} is not attached to this video`);
  const key = createHash('sha1').update(readFileSync(inProject(dir, photo.file))).digest('hex').slice(0, 12);
  const glb = `assets/model-${key}.glb`;
  return { photo, glb, have: existsSync(join(dir, glb)) };
}

/**
 * Make (or reuse) the product's GLB. Returns { photo, glb? } — no glb when the
 * image isn't a photo, Hunyuan3D isn't installed or memory is short.
 * @param {object} [deps]  injectable for tests: { make3d, hunyuan, memGb }
 */
export async function ensureProductModel(dir, images, id, { onProgress = () => {}, ensureGpu = async () => {} } = {}, deps = {}) {
  const { make3d, hunyuan = hunyuanReady, memGb = availableGb } = deps;
  const { photo, glb, have } = productPhoto(dir, images, id);
  if (have) return { photo: photo.file, glb };
  // Only a real photo makes a usable model (a screenshot or logo becomes a slab).
  if (photo.kind !== 'photo') return { photo: photo.file };
  if (!(await hunyuan())) { onProgress('⚠ Hunyuan3D is not installed — showing the product photo instead of a 3D model'); return { photo: photo.file }; }
  await ensureGpu(); // the LLM is paused for GPU work (and ComfyUI's models freed) before measuring
  const free = memGb();
  if (free < MIN_FREE_GB) {
    onProgress(`⚠ only ${free.toFixed(0)} GB memory free (Hunyuan3D needs ${MIN_FREE_GB}) — showing the product photo instead of a 3D model this time`);
    return { photo: photo.file };
  }
  onProgress('Making a 3D model of the product (Hunyuan3D-2.1, ~3-4 min)…');
  const key = glb.slice('assets/model-'.length, -4);
  const work = join(dir, '.work', `model-${key}`);
  mkdirSync(work, { recursive: true });
  const run = make3d ?? (await import('../../hunyuan3dWorker.js')).run3DWorker;
  await run(inProject(dir, photo.file), work, 'model');
  copyFileSync(join(work, 'model.glb'), join(dir, glb));
  return { photo: photo.file, glb };
}
