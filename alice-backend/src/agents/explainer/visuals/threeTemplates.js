/**
 * In-page code for the "three" visual kind's templates (see three.js).
 * Each template is a JS snippet that runs inside a shared preamble and sets
 * `update(t)` — t = seconds since the scene started, driven ONLY by the
 * scene's paused GSAP timeline (a tween on S.t with onUpdate → draw), so
 * HyperFrames' frame seeking gives exact, repeatable frames. Rules for
 * template code: no clocks, no Math.random (use rnd(), seeded), no
 * requestAnimationFrame; anything loaded (textures, GLBs) goes through
 * THREE.DefaultLoadingManager, which HyperFrames waits for before capture,
 * and calls draw() when it arrives.
 *
 * Data in scope: D = { id, W, H, top, dur, pal: {text, muted, accent, card, bg, light}, items, at, … }.
 *
 * Capture: WebGL draws into an offscreen canvas and each frame is copied into
 * the visible 2D canvas (CPU-backed). In HyperFrames' screenshot capture a
 * GPU-composited WebGL canvas can occasionally be grabbed from a stale
 * compositor frame (measured: ~1 frame in 3 renders showed an earlier
 * state while the DOM was current); a 2D canvas is rasterised with the DOM.
 * We also redraw on HyperFrames' "hf-seek" (after GSAP has applied the new
 * time) in case a seek ran with suppressEvents and skipped onUpdate.
 *
 * No MSAA: on this box's GPU (NVIDIA GB10 via ANGLE) multisampled WebGL
 * intermittently drops draw calls — measured: objects missing from ~15% of
 * frames with antialias on, none with it off (and none under SwiftShader).
 * Edges are smoothed by supersampling instead: WebGL renders at SS× the
 * size and the copy into the 2D canvas downscales it.
 */

const PREAMBLE = `
  const T = window.THREE;
  const cv = document.getElementById(D.id + '-cv');
  const out = cv && cv.getContext('2d', { willReadFrequently: true });
  if (T && out) {
  const SS = 2;
  const gl = document.createElement('canvas');
  const R = new T.WebGLRenderer({ canvas: gl, antialias: false, alpha: true, preserveDrawingBuffer: true });
  R.setPixelRatio(SS);
  R.setSize(D.W, D.H, false);
  out.imageSmoothingEnabled = true;
  out.imageSmoothingQuality = 'high';
  R.outputColorSpace = T.SRGBColorSpace;
  R.toneMapping = T.ACESFilmicToneMapping;
  R.toneMappingExposure = 1.05;
  R.setClearColor(0x000000, 0);
  const scene = new T.Scene();
  const pm = new T.PMREMGenerator(R);
  scene.environment = pm.fromScene(new T.RoomEnvironment(), 0.04).texture;
  const cam = new T.PerspectiveCamera(30, D.W / D.H, 0.1, 200);
  const key = new T.DirectionalLight(0xffffff, 1.5); key.position.set(4, 6, 5); scene.add(key);
  const rim = new T.DirectionalLight(new T.Color(D.pal.accent), 2.2); rim.position.set(-5, 2, -4); scene.add(rim);
  const C = (hex) => new T.Color(hex);
  const clamp = (x) => Math.min(1, Math.max(0, x));
  const sm = (a, b, x) => { const u = clamp((x - a) / (b - a)); return u * u * (3 - 2 * u); };
  const out3 = (u) => 1 - Math.pow(1 - clamp(u), 3);
  let seed = D.seed >>> 0;
  const rnd = () => { seed = (seed + 0x6D2B79F5) >>> 0; let t = seed; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const labs = Array.from(document.querySelectorAll('.' + D.id + '-lab'));
  const v3 = new T.Vector3();
  const toPx = (p) => { v3.copy(p).project(cam); return [(v3.x + 1) / 2 * D.W, (1 - v3.y) / 2 * D.H + D.top]; };
  const place = (el, p, o, dx = 0, anchor = '-50%') => {
    const [x, y] = toPx(p);
    el.style.transform = 'translate(' + (x + dx).toFixed(1) + 'px,' + y.toFixed(1) + 'px) translate(' + anchor + ', -50%)';
    el.style.opacity = String(Math.round(o * 1000) / 1000);
  };
  // Distance at which a w × h box (world units) fills the view with a margin.
  const fit = (w, h, margin = 1.15) => {
    const v = Math.tan(cam.fov * Math.PI / 360);
    return Math.max(h * margin / 2 / v, w * margin / 2 / (v * cam.aspect));
  };
  let update = () => {};
  const S = { t: 0 };
  let drawn = null;
  const draw = () => {
    update(S.t);
    R.render(scene, cam);
    out.clearRect(0, 0, D.W, D.H);
    out.drawImage(gl, 0, 0, gl.width, gl.height, 0, 0, D.W, D.H);
    drawn = S.t;
  };
  window.addEventListener('hf-seek', (e) => {
    const w = e.detail && e.detail.waitUntil;
    if (typeof w === 'function') w(Promise.resolve().then(() => { if (S.t !== drawn) draw(); }));
  });
`;

const CLOSE = `
  tl.to(S, { t: D.dur, duration: D.dur, ease: 'none', onUpdate: draw }, 0);
  draw();
  }
`;

const TEMPLATES = {
  // Panels on a shallow arc; each lights up as the narration names it while the camera glides past.
  'orbit-reveal': `
  const n = D.items.length;
  const wide = cam.aspect >= 1.25;
  const PW = 1.9, PH = wide ? 1.5 : 1.1, gap = wide ? 2.4 : 1.4;
  const geo = new T.RoundedBoxGeometry(PW, PH, 0.14, 4, 0.08);
  const panels = D.items.map((_, k) => {
    const mat = new T.MeshPhysicalMaterial({ color: C(D.pal.card), metalness: 0.1, roughness: 0.5, clearcoat: 0.6, envMapIntensity: 0.55, emissive: C(D.pal.accent), emissiveIntensity: 0, transparent: true });
    const m = new T.Mesh(geo, mat);
    const o = k - (n - 1) / 2;
    if (wide) { m.position.set(o * gap, 0, -0.28 * o * o); m.rotation.y = -o * 0.13; }
    else { m.position.set(0, -o * gap, -0.2 * o * o); m.rotation.x = o * 0.1; }
    scene.add(m);
    return m;
  });
  const spanW = wide ? (n - 1) * gap + PW : PW, spanH = wide ? PH : (n - 1) * gap + PH;
  const dist = fit(spanW, spanH, 1.12);
  // Label width from the panel's on-screen size (measured once, camera at its middle position).
  cam.position.set(0, 0.35, dist); cam.lookAt(0, 0, -0.3); cam.updateMatrixWorld();
  const pw = Math.abs(toPx(new T.Vector3(PW / 2, 0, 0))[0] - toPx(new T.Vector3(-PW / 2, 0, 0))[0]);
  labs.forEach((el) => { el.style.width = Math.round(pw * 0.84) + 'px'; el.style.fontSize = Math.round(Math.max(16, Math.min(40, pw / 8.5))) + 'px'; });
  update = (t) => {
    const a = (t / D.dur - 0.5) * 0.26; // gentle: a wider swing lets neighbouring panels overlap
    cam.position.set(Math.sin(a) * dist, 0.35 + Math.sin(t * 0.4) * 0.08, Math.cos(a) * dist);
    cam.lookAt(0, 0, -0.3);
    cam.updateMatrixWorld();
    panels.forEach((m, k) => {
      const r = sm(D.at[k], D.at[k] + 0.55, t);
      m.material.opacity = 0.16 + 0.84 * r;
      m.scale.setScalar(0.82 + 0.18 * out3((t - D.at[k]) / 0.55));
      m.material.emissiveIntensity = r * (0.05 + 0.3 * Math.exp(-Math.max(0, t - D.at[k]) * 2.2));
      m.updateMatrixWorld(); // this frame's transform, not the last rendered one (seeks can go backwards)
      if (labs[k]) place(labs[k], new T.Vector3(0, 0, 0.09).applyMatrix4(m.matrixWorld), r);
    });
  };`,

  // A stack of layers that separates; each layer highlights + labels as the narration reaches it.
  'exploded-view': `
  const n = D.items.length;
  const geo = new T.RoundedBoxGeometry(3.4, 0.3, 2.3, 4, 0.07);
  const base = C(D.pal.card), acc = C(D.pal.accent);
  const layers = D.items.map((_, k) => {
    const mat = new T.MeshPhysicalMaterial({ color: base.clone().lerp(acc, 0.18 + 0.5 * k / Math.max(1, n - 1)), metalness: 0.2, roughness: 0.4, clearcoat: 0.5, envMapIntensity: 0.7, emissive: acc, emissiveIntensity: 0 });
    const m = new T.Mesh(geo, mat);
    scene.add(m);
    return m;
  });
  const H1 = n * 1.05;
  const target = new T.Vector3(1.3, 0, 0); // leave room on the right for labels
  const dist = fit(3.4 + 3.6, H1 + 0.9, 1.0) * 0.9;
  const corners = [[1.7, 1.15], [1.7, -1.15], [-1.7, 1.15], [-1.7, -1.15]].map(([x, z]) => new T.Vector3(x, 0, z));
  const t0 = Math.max(0.2, (D.at[0] ?? 0.6) - 0.5);
  update = (t) => {
    const a = 0.72 + (t / D.dur) * 0.32;
    cam.position.set(target.x + Math.sin(a) * dist * 0.78, dist * 0.45, Math.cos(a) * dist * 0.78);
    cam.lookAt(target);
    cam.updateMatrixWorld();
    const e = out3((t - t0) / 1.3);
    layers.forEach((m, k) => {
      const row = (n - 1 - k) - (n - 1) / 2; // item 0 on top
      m.position.set(0, row * (0.32 + 0.73 * e), 0);
      m.rotation.y = (1 - e) * 0.12 * row;
      const r = sm(D.at[k], D.at[k] + 0.45, t);
      m.material.emissiveIntensity = r * (0.08 + 0.5 * Math.exp(-Math.max(0, t - D.at[k]) * 2.5));
      m.updateMatrixWorld();
      // Label beside the slab's right-most corner on screen.
      const right = corners.map(c => c.clone().applyMatrix4(m.matrixWorld)).sort((p, q) => toPx(q)[0] - toPx(p)[0])[0];
      if (labs[k]) place(labs[k], right, r * e, 26, '0%');
    });
  };`,

  // The traced logo, extruded with a bevel, swinging into place under a light sweep.
  'logo-extrude': `
  const shapes = D.shapes.map((s) => {
    const sh = new T.Shape(s.outer.map(([x, y]) => new T.Vector2(x, y)));
    s.holes.forEach((h) => sh.holes.push(new T.Path(h.map(([x, y]) => new T.Vector2(x, y)))));
    return sh;
  });
  const geo = new T.ExtrudeGeometry(shapes, { depth: 0.22, bevelEnabled: true, bevelThickness: 0.03, bevelSize: 0.018, bevelSegments: 3, curveSegments: 6 });
  geo.center();
  const face = new T.MeshPhysicalMaterial({ color: C(D.logoColor), metalness: 0.35, roughness: 0.28, clearcoat: 0.8 });
  const side = new T.MeshStandardMaterial({ color: C(D.pal.accent).multiplyScalar(0.7), metalness: 0.75, roughness: 0.3 });
  const logo = new T.Mesh(geo, [face, side]);
  const holder = new T.Group(); holder.add(logo); scene.add(holder);
  const sweep = new T.PointLight(0xffffff, 0, 8, 1.5); scene.add(sweep);
  geo.computeBoundingBox();
  const bb = geo.boundingBox;
  const dist = fit(bb.max.x - bb.min.x, bb.max.y - bb.min.y, 1.45);
  cam.position.set(0, 0, dist); cam.lookAt(0, 0, 0);
  update = (t) => {
    const u = out3((t - 0.2) / 1.5);
    holder.position.z = -6 * (1 - u);
    holder.rotation.y = -1.25 * (1 - u) + Math.sin(Math.max(0, t - 1.7) * 0.7) * 0.1 * sm(1.7, 2.6, t);
    holder.rotation.x = 0.25 * (1 - u) + Math.sin(Math.max(0, t - 1.7) * 0.5) * 0.04;
    holder.scale.setScalar(0.75 + 0.25 * u);
    const s = clamp((t - 1.1) / 1.4);
    sweep.position.set(-4 + 8 * s, 1.2, 1.6);
    sweep.intensity = 40 * Math.sin(Math.PI * s);
  };`,

  // Seeded particles swirl in and settle into the logo's silhouette.
  'particles-to-logo': `
  const N = D.points.length / 2;
  const SC = 1.6;
  const pos = new Float32Array(N * 3), start = new Float32Array(N * 3), goal = new Float32Array(N * 3), delay = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    const th = rnd() * Math.PI * 2, ph = Math.acos(2 * rnd() - 1), r = 3 + rnd() * 3;
    start.set([r * Math.sin(ph) * Math.cos(th), r * Math.sin(ph) * Math.sin(th), r * Math.cos(ph) - 1], i * 3);
    goal.set([D.points[i * 2] * SC, D.points[i * 2 + 1] * SC, (rnd() - 0.5) * 0.06], i * 3);
    delay[i] = rnd() * 0.7;
  }
  const geo = new T.BufferGeometry();
  geo.setAttribute('position', new T.BufferAttribute(pos, 3));
  const mat = new T.PointsMaterial({ color: C(D.pal.accent), size: Math.max(0.022, 2.6 * SC / Math.sqrt(N)), sizeAttenuation: true, transparent: true, depthWrite: false, blending: D.pal.light ? T.NormalBlending : T.AdditiveBlending });
  // Soft round dots (the default point sprite is a hard square).
  const dot = document.createElement('canvas'); dot.width = dot.height = 64;
  const g2 = dot.getContext('2d'), gr = g2.createRadialGradient(32, 32, 0, 32, 32, 32);
  gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.55, 'rgba(255,255,255,0.85)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
  g2.fillStyle = gr; g2.fillRect(0, 0, 64, 64);
  mat.map = new T.CanvasTexture(dot);
  mat.size *= 1.5;
  const pts = new T.Points(geo, mat);
  scene.add(pts);
  // Points are normalised to longest side 2 (aspect = width / height).
  const lw = D.aspect >= 1 ? 2 * SC : 2 * SC * D.aspect, lh = D.aspect >= 1 ? 2 * SC / D.aspect : 2 * SC;
  const dist = fit(lw, lh, 1.3);
  cam.position.set(0, 0, dist); cam.lookAt(0, 0, 0);
  const T0 = 0.25, TRAVEL = Math.min(2.2, Math.max(1.2, D.dur * 0.4));
  update = (t) => {
    for (let i = 0; i < N; i++) {
      const p = out3((t - T0 - delay[i]) / TRAVEL);
      const sw = (1 - p) * 1.6, c = Math.cos(sw), s = Math.sin(sw);
      const x = start[i * 3] * c - start[i * 3 + 2] * s, z = start[i * 3] * s + start[i * 3 + 2] * c;
      pos[i * 3] = x + (goal[i * 3] - x) * p;
      pos[i * 3 + 1] = start[i * 3 + 1] + (goal[i * 3 + 1] - start[i * 3 + 1]) * p;
      pos[i * 3 + 2] = z + (goal[i * 3 + 2] - z) * p;
    }
    geo.attributes.position.needsUpdate = true;
    const settled = sm(T0 + TRAVEL + 0.4, T0 + TRAVEL + 1.4, t);
    pts.rotation.y = Math.sin(Math.max(0, t - T0 - TRAVEL) * 0.6) * 0.18 * settled;
    mat.opacity = sm(0, 0.4, t);
  };`,

  // The product on a turntable: the Hunyuan3D model when it has been made, else the photo on a swivelling card.
  'product-turntable': `
  const holder = new T.Group(); scene.add(holder);
  const ped = new T.Mesh(new T.CylinderGeometry(1.55, 1.68, 0.16, 72), new T.MeshPhysicalMaterial({ color: C(D.pal.card), metalness: 0.25, roughness: 0.4, clearcoat: 0.6 }));
  ped.position.y = -1.18; scene.add(ped);
  const ring = new T.Mesh(new T.TorusGeometry(1.62, 0.018, 12, 120), new T.MeshStandardMaterial({ color: C(D.pal.accent), emissive: C(D.pal.accent), emissiveIntensity: 0.6 }));
  ring.rotation.x = Math.PI / 2; ring.position.y = -1.1; scene.add(ring);
  const glb = !!D.glb;
  // Frame the pedestal (y -1.26) up to the top of the content (y top); camera looks at the middle.
  let dist = 6, midY = -0.1;
  const frame = (w, top) => { midY = (top - 1.26) / 2; dist = fit(Math.max(3.5, w), top + 1.26, 1.22); };
  frame(3.4, 1.1);
  if (glb) {
    new T.GLTFLoader().load(D.glb, (g) => {
      const obj = g.scene;
      const box = new T.Box3().setFromObject(obj), size = box.getSize(new T.Vector3()), mid = box.getCenter(new T.Vector3());
      const k = 2.15 / Math.max(size.x, size.y, size.z);
      obj.scale.setScalar(k);
      obj.position.set(-mid.x * k, -box.min.y * k - 1.1, -mid.z * k);
      holder.add(obj);
      frame(3.4, 1.1);
      draw();
    });
  } else if (D.photo) {
    new T.TextureLoader().load(D.photo, (tex) => {
      tex.colorSpace = T.SRGBColorSpace;
      tex.anisotropy = 8;
      const a = tex.image.width / tex.image.height;
      const w = a >= 1 ? 2.4 : 2.4 * a, h = a >= 1 ? 2.4 / a : 2.4;
      const card = new T.Mesh(new T.RoundedBoxGeometry(w + 0.08, h + 0.08, 0.06, 3, 0.04), new T.MeshPhysicalMaterial({ color: C(D.pal.card), roughness: 0.4, clearcoat: 0.5 }));
      const pic = new T.Mesh(new T.PlaneGeometry(w, h), new T.MeshBasicMaterial({ map: tex, toneMapped: false }));
      pic.position.z = 0.032;
      const grp = new T.Group(); grp.add(card, pic);
      grp.position.y = h / 2 - 1.05;
      holder.add(grp);
      frame(w + 0.1, h - 1.05 + 0.05);
      draw();
    });
  }
  update = (t) => {
    holder.rotation.y = glb ? -0.5 + t * Math.PI * 2 / 14 : Math.sin(t * 0.55) * 0.42;
    const d = dist * (1.06 - 0.06 * (t / D.dur));
    cam.position.set(0, midY + d * 0.12, d);
    cam.lookAt(0, midY, 0);
  };`,
};

export const THREE_TEMPLATES = Object.keys(TEMPLATES);

/** The full page script for a template (inserted into the composition's GSAP <script>). */
export function threeScript(template, data) {
  if (!TEMPLATES[template]) throw new Error(`unknown 3D template "${template}"`);
  // JSON inside a <script>: never let data close the tag.
  const json = JSON.stringify(data).replace(/</g, '\\u003c').replace(/[\u2028\u2029]/g, '');
  return `  (function () {\n  const D = ${json};${PREAMBLE}${TEMPLATES[template]}${CLOSE}  })();`;
}
