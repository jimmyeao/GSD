#!/usr/bin/env node
/**
 * Build data/vendor/three.hf.min.js — three.js (MIT) plus the few addons the
 * "three" visual kind uses, as one classic script that sets window.THREE.
 *
 * Why a global: compositions are HyperFrames <template> blocks with classic
 * inline scripts, and HyperFrames' built-in three adapter waits for
 * window.THREE.DefaultLoadingManager (textures, GLBs) before capturing each
 * frame. three ≥ r160 only ships ES modules, so we bundle once here and
 * commit the result (like data/fonts); the render box needs no npm install.
 *
 *   npm i -D three@<ver> esbuild && node scripts/build-three-vendor.mjs
 */

import { build } from 'esbuild';
import { mkdirSync, copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'data', 'vendor');
const version = JSON.parse(readFileSync(join(ROOT, 'node_modules/three/package.json'), 'utf8')).version;

const entry = `
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
window.THREE = Object.assign({}, THREE, { GLTFLoader, RoomEnvironment, RoundedBoxGeometry, HF_VENDOR: '${version}' });
`;

mkdirSync(OUT, { recursive: true });
await build({
  stdin: { contents: entry, resolveDir: ROOT, loader: 'js' },
  bundle: true, minify: true, format: 'iife', target: 'chrome120', legalComments: 'none',
  banner: { js: `/* three.js r${version} (MIT, https://github.com/mrdoob/three.js — see three-LICENSE.txt) + GLTFLoader, RoomEnvironment, RoundedBoxGeometry. Built by scripts/build-three-vendor.mjs. */` },
  outfile: join(OUT, 'three.hf.min.js'),
});
copyFileSync(join(ROOT, 'node_modules/three/LICENSE'), join(OUT, 'three-LICENSE.txt'));
writeFileSync(join(OUT, 'three.version'), `${version}\n`);
console.log(`three ${version} → data/vendor/three.hf.min.js`);
