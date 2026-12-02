# Video Studio — plan

Status: draft, 2026-12-01. Branch base: `feat/explainer-pipeline`.

Goal: grow the explainer pipeline (`alice-backend/src/agents/explainer/`) from
"chat agent + layout library" into a full idea → shape → motion → polish →
export workflow, with a dedicated **Video Studio** page in the Alice frontend.

Ground rules carried over from what already works:
- Alice builds the timeline deterministically; the LLM chooses and fills,
  code owns the rendering (free-form LLM HTML stays opt-in and gated).
- LLM and GPU media phases are batched (comfyManager stops vLLM for ComfyUI).
  Every new GPU renderer (Blender, Manim-with-GPU, Three.js capture) joins
  that batching — it must never run while the LLM phase needs the GPU.
- Everything renders locally. No cloud media providers.
- Every new visual is a *scene visual kind* rendered inside the existing
  HyperFrames composition (mounted at the scene's safe area), so captions,
  presenter, transitions and Studio editing keep working unchanged.

---

## What we take from the list

| Tool | Verdict | Where it lands |
|---|---|---|
| HyperFrames, GSAP, FFmpeg | already in use | unchanged core |
| Rough.js | **adopt** | `sketch` style + hand-drawn primitives (Phase 1) |
| Excalidraw | **adopt** (JSON → SVG export only) | `diagram` visual kind (Phase 1) |
| ui-ux-pro-max | **adopt data** (licence check) | style presets in `styles.js` (Phase 2) |
| Taste Skill / Impeccable | **adopt rules** | scene-writer prompt rules + frame critique (Phase 2) |
| Three.js | **adopt** | `three` visual kind, Hunyuan3D GLBs (Phase 4) |
| Blender (5.x ARM64) + Blender MCP ideas | **adopt, headless** | `blender` clip renderer (Phase 5) |
| Manim CE | **adopt** | `manim` clip renderer (Phase 6) |
| Magic UI | ideas only | hand-port 3–5 effects to GSAP into the catalogue (Phase 7) |
| huashu-motion | ideas only | review its beat-synced launch structure (Phase 7) |
| Remotion / Remotion Skills | **skip** | second React renderer duplicating HyperFrames; company licence required for orgs > 3 people |

### Licence audit (done 2026-12-01, from each repo's GitHub licence)

| Repo | Licence | OK to |
|---|---|---|
| rough-stuff/rough | MIT | vendor |
| excalidraw/excalidraw | MIT | vendor (`@excalidraw/utils`) |
| mrdoob/three.js | MIT | vendor |
| ManimCommunity/manim | MIT | run as subprocess |
| magicuidesign/magicui | MIT | port effects (keep notice) |
| nextlevelbuilder/ui-ux-pro-max-skill | MIT | import palette/font data (keep notice) |
| Leonxlnx/taste-skill | MIT | adapt rules (keep notice) |
| pbakaus/impeccable | Apache-2.0 | adapt rules (keep NOTICE, state changes) |
| alchaincyf/huashu-motion | MIT | ideas / adapt |
| heygen-com/hyperframes | Apache-2.0 | already in use |
| greensock/GSAP | GreenSock standard licence (no SPDX) | already in use |
| ahujasid/blender-mcp | **GPL-3.0** | approach only — copy no code |
| Blender | GPL | run as a separate process; output is ours |
| remotion-dev/remotion | custom (company licence) | skip |
| remotion-dev/skills | no licence file | skip |

---

## Phase 0 — groundwork (scene visual kinds)

**Status: done 2026-12-01.** `src/agents/explainer/visuals/` (registry.js,
layout.js, index.js) + wiring in planner, pipeline, sceneWriter,
effectsReview and session; tests in `tests/explainerVisuals.test.js`.
With only `layout` installed the planner prompt and composed output are
byte-identical to before (checked against HEAD on a saved project).
Bookend (title/outro) and attached-media scenes always stay `layout`.
GPU-phase kinds run after ComfyUI frees memory; CPU-phase kinds also run
for the animatic; a failing kind demotes its scene to `layout` with a warning.

Today a scene's look is `layout` + optional `media` + optional creative HTML.
Generalise to a `visual` block so new renderers slot in without touching the
planner each time:

```jsonc
"visual": {
  "kind": "layout" | "diagram" | "three" | "blender" | "manim" | "clip",
  "spec": { ... }        // kind-specific, validated by that kind's module
}
```

- `layout` = current behaviour (default; old plans migrate to it on load).
- New module `agents/explainer/visuals/registry.js`: each kind exports
  `{ id, phase: 'compose' | 'gpu' | 'cpu', validate(spec, scene), plannerHint,
  build(scene, ctx) → { html, assets } }`. `pipeline.js` asks the registry
  which kinds need a GPU batch and runs those inside the ComfyUI window.
- Rendered clips (blender/manim) become content-hashed assets exactly like
  presenter clips (`assets.js`), so revisions reuse them.
- Planner prompt lists only kinds whose runtime is available
  (`assertRuntime`-style probes per kind), so a missing Blender never breaks
  planning.

Tests: registry contract test; plan migration (old plan.json → `visual.kind:
layout`) test; planner rejects unknown kinds / unavailable kinds.

---

## Phase 1 — hand-drawn look: Rough.js + Excalidraw

**Status: built 2026-12-02 (uncommitted).** `sketch.js` (Rough.js → static
seeded SVG + draw-on tweens), a `sketch` preset in `styles.js` (dot paper,
Caveat/Kalam bundled in `data/fonts` with OFL texts and declared via
`@font-face`, rough cards, scribble marker, highlighter accents), and the
`diagram` kind in `visuals/diagram.js` + `visuals/diagramLayout.js`
(flow / cycle / hub; works in every style, wobbly only in sketch). Tests:
`tests/explainerSketch.test.js`, `tests/explainerDiagram.test.js`.
Changes from the plan below:
- Diagrams are drawn with Rough.js directly (what Excalidraw renders with)
  rather than `@excalidraw/utils` `exportToSvg` in Chromium — same look,
  deterministic, no browser step or React dependency.
- No boil effect yet; golden-frame snapshots were replaced by a manual
  render check (all layouts × sketch, diagrams × midnight/boldpop/sketch,
  `hyperframes check` clean).

**1a. `sketch` style** (`styles.js`): paper background, marker font from
`ALLOWED_FONTS` (or bundle one via @font-face once verified HyperFrames
resolves it), Rough.js-drawn cards, underlines, arrows, bullets.
- Vendor `rough.min.js` next to GSAP (`hyperframesCli.js` copies it into the
  project like `GSAP_JS`).
- Rough.js uses a random seed per shape → fix `seed` per element so renders
  are deterministic (and frames don't "boil" unless we want them to; optional
  low-fps boil effect as a style flag).
- Stroke-draw entrance: generate SVG paths, animate `stroke-dashoffset` with
  GSAP on the scene timeline.
- `layouts.js`: each existing layout gets sketch primitives via the style's
  `card`/`marker`/`bullet` tokens rather than new layouts.

**1b. `diagram` visual kind** (Excalidraw):
- LLM writes a *small* diagram spec (nodes, edges, groups, labels — our own
  schema, not raw Excalidraw JSON, which is too verbose for the local model).
- Code converts spec → Excalidraw elements → SVG via `@excalidraw/utils`
  `exportToSvg`, run in the headless Chromium we already have (Node 22 env).
- Elements are revealed in narration order (reuse `revealTimes` +
  whisper word timing) with stroke-draw.
- Good fits: "how it works" steps, architecture, before/after, flows.

Tests: deterministic SVG for a fixed seed; diagram spec validation (max
nodes, label lengths, no dangling edges); layout lint passes for sketch
style across all 8 layouts; one golden-frame snapshot per layout.

---

## Phase 2 — taste and critique

**Status: built 2026-12-02 (uncommitted).**
- 2a: `config/video-styles.json` (175 industry palettes, 9 font pairings
  HyperFrames can render) generated by `scripts/import-video-styles.mjs`
  from ui-ux-pro-max; `themes.js` shortlists them for the brief, the planner
  picks `plan.theme = {palette, fonts}`, `resolveStyle` fits the palette to
  the preset's light/dark mode with contrast floors (text 7:1, accent 3:1).
  The preset keeps the look (motion, cards, markers); Sketch keeps its fonts.
  A readable brand accent still wins.
- 2b: `designRules.js` — 20 rules adapted from Taste Skill + Impeccable,
  added to the creative scene-writer prompt; `designLint` (text size, size
  count, word count, tracking, gradient text, glass, side stripes, hard
  shadows, unreadable colours, simultaneous starts) runs on fresh creative
  scenes only (the layout library passes it in every style).
  `layoutFits` rejects over-long statement / stat content.
- 2c: `critique.js` — frames sampled after each scene's entrances, sent to
  alice-vision. Measured on qwen2.5vl:7b: ~4 s/scene warm, but noisy (a
  clean 11-scene video got a note on 10 scenes and three false "clipped"
  fixes), so only objective claims (clipped / overlap) that survive a second
  yes/no question are posted or acted on — that kept the clean video silent
  and still caught a deliberately clipped headline. Storyboard: notes posted
  after the animatic. Creative full render: draft render → LLM-written
  scenes with a confirmed fix revert to their layout. `EXPLAINER_CRITIQUE`
  = on (default) | notes | off.

**2a. Style presets** from ui-ux-pro-max: import palettes + font pairings
into a data file `config/video-styles.json`, mapped onto the existing
`STYLES` token shape (colors, font, motion, card, caption, transition).
Filter to fonts HyperFrames can resolve. Planner picks a preset by brief
tone/industry; the Studio page exposes the picker.

**2b. Design rules** (Taste Skill): distil to ~20 concrete, checkable rules
(hierarchy, max words per line, contrast, spacing, one focal point, motion
restraint). Inject into `sceneWriter.js` prompts for creative scenes, and
encode the checkable ones as code lint in `layoutFits` / scene checks.

**2c. Frame critique pass** (Impeccable approach): after the animatic
(and again pre-final-render), sample 2–3 frames per scene, send them to
alice-vision with a checklist prompt (overlaps, clipped text, low contrast,
frozen element, empty frame, off-brand colour). Output per-scene findings:
- severity `fix` → automatic one-shot retry (layout fallback for creative
  scenes, as today);
- severity `note` → shown in the storyboard / Studio page critique panel.

Tests: rule lint unit tests; critique response normaliser (mocked vision
client); retry-then-fallback path.

---

## Phase 3 — Video Studio page (frontend + API)

**Status: done 2026-12-02** (first slice f3f0875; the rest below).
- Backend: `routes/video.js` (factory `createVideoRouter`, injectable for
  tests) — projects list / get / create, PATCH plan, animatic, revise,
  render, studio-link, media (allow-list), styles + live style preview.
  Edits: `planEdit.applyPlanEdit` (planner limits; title/outro fixed);
  session additions `readProject` / `updateProjectPlan` /
  `rebuildStoryboard` / `isBusy` share the chat's lock. Actions run via
  `services/explainerRunner.js` — the chat path (server.js) uses the same
  runner, so every step's output lands in the conversation. Progress:
  `video:progress` / `video:done` to the user's sockets
  (`services/userEvents.js`, room `user:<id>`). `saveAsset` moved to
  `services/assetStore.js`.
- Frontend: header **Video** view — `videoStudio/{videoStudio,projectList,
  storyboard,stylePicker,previewPlayer,api,dom}.js` + `css/videoStudio.css`.
  Storyboard cards (script with word budget, headline, bullets, layout,
  steps/stat/compare, AI background prompt, diagram editor), move/remove
  middle scenes, style gallery + industry palette search + font pairing +
  accent with a live preview, player with scene markers and frame-check
  notes, revise box, rebuild animatic / render / open HyperFrames Studio,
  live progress log. All text via textContent.
- Render queue `services/videoQueue.js`: every full render (chat, page,
  REST one-shot — `produceVideo` submits itself) and every GPU regenerate.
  At most `VIDEO_QUEUE_MAX` (2) jobs run; no job starts its prep (voice,
  vision-model focus) while a ComfyUI window is open; a window opens when no
  job is still preparing (or after 5 min), runs every ready job's GPU phase
  back to back, and starts ComfyUI only if one of them has uncached work —
  so N concurrent renders cost one LLM stop/start, not N. `gpu.exclusive()`
  for GPU work that needs ComfyUI stopped (Blender, Phase 5). Queued jobs
  can be cancelled (owner only); `GET /queue` hides other users' titles.
- Asset bin (`assetBin.js`, `regenerate.js`, `projectOps.js`): versions of
  each scene's background / presenter clip / voice take filed by content
  (prompt / line), so picks survive reorders and revisions that keep the
  text. Regenerate (Krea 2 new image; LTX new seed, laptop worker first;
  VoxCPM2 new take — Kokoro is deterministic so it's refused), pick any
  version or "Auto", upload a replacement background. The pipeline's
  `pick` hook applies picks in voicePhase / comfyPhase / presenterPhase (a
  voice take only for the engine that made it). The animatic now shows
  backgrounds that already exist. On a finished video an asset change
  reopens the storyboard, refused if Studio hand edits would be lost.
- Media library upload from the page (vision-classified, as in chat), and
  a per-scene "Shows" picker (`planEdit` `media`, planner rules: narrated
  only, each image once, showcase/bullets layout).
- Frame check: Fix (sent as a revision message) / Ignore / Restore.
- Duplicate (new conversation, plan + media + seed; not the final video,
  `.work` or Studio state) and delete (project dir → `data/explainers/.trash/`;
  the conversation stays). Drag-and-drop reorder (grip on middle scenes).
- Frontend: `assetBin.js`, `critiquePanel.js`, `renderPanel.js` (polls
  `/queue` while rendering/busy, cancel) added; `projectOps.js` now holds
  the page's session operations (moved out of `session.js`).
- Verified: 393 backend tests (queue batching/hold/cancel/exclusive, bin,
  projectOps on real dirs, routes incl. asset-name traversal); a DOM smoke
  test against the real router; a real render of a conv-216 copy through
  the queue with a picked background — 64 s, ComfyUI never started, check
  clean.
- Not done: queue ETA (only state + elapsed), "visual" regenerate (diagram
  re-jitter), pronunciation hints in the script editor, per-scene
  transition/effects picks on the page (still via chat / Revise).

The chat flow stays (it's how briefs and conversational revisions arrive);
the page is a richer view over the same session state (`session.js`,
`plan.json`, `assets.json`, `state.json`). Both write through the same
backend functions, so they can't disagree.

### Backend: `routes/video.js` (new, mounted at `/api/video`)
All routes JWT-authed, project ownership checked (same rule as `studioLink`),
ids validated against `EXPLAINERS_DIR` with path sanitisation.

| Method | Path | Does |
|---|---|---|
| GET | `/projects` | list user's projects (title, state, duration, thumb, updated) |
| POST | `/projects` | new project from brief + options + attachments (same validator as chat) |
| GET | `/projects/:id` | plan + assets + state + critique |
| PATCH | `/projects/:id/plan` | edit storyboard fields (validated by planner normaliser) |
| POST | `/projects/:id/scenes/:n/regenerate` | regenerate one asset (bg / presenter line / visual / voice line) |
| POST | `/projects/:id/revise` | free-text revision → `revisePlan` |
| POST | `/projects/:id/animatic` | build draft animatic |
| POST | `/projects/:id/render` | full render (queued) |
| POST | `/projects/:id/duplicate` | copy project for variants |
| GET | `/projects/:id/studio-link` | single-use HyperFrames Studio link |
| GET | `/projects/:id/media/:file` | stream animatic/final/asset files |
| GET | `/queue` | GPU/LLM phase queue status |

Progress streams over the existing Socket.IO connection
(`video:progress` events keyed by project id) — no new transport.

### Render queue
One process-wide queue (`services/videoQueue.js`) owning the
LLM-window / GPU-window alternation: jobs declare their phases, the queue
batches GPU phases across jobs so vLLM is stopped/started once per batch,
not per job. Replaces ad-hoc sequencing in `runExplainerJob`; reuses
`comfyManager`'s single-flight launch and watchdog.

### Frontend: `alice-frontend/src/js/videoStudio/`
Same pattern as `codeView.js` (a view toggled from the main header), split
into files < 500 lines:
- `videoStudio.js` — view shell, routing between project list and editor
- `projectList.js` — grid of projects, new / duplicate / delete
- `storyboard.js` — scene cards: script (with pronunciation hints), layout
  or visual kind, style overrides, transition/effects picks, media slot;
  drag to reorder; per-scene regenerate
- `assetBin.js` — per-scene generated media with versions (content-hash
  history), pick previous version, upload replacement
- `stylePicker.js` — preset gallery with live swatch/font preview, sketch
  toggle, brand accent + logo
- `previewPlayer.js` — animatic/final player with scene markers and
  timestamped critique notes
- `renderPanel.js` — queue position, phase progress, ETA, cancel
- `critiquePanel.js` — Phase 2c findings, "fix" / "ignore" actions

Tests: route tests (auth, ownership, traversal attempts, validation) with
mocked pipeline; queue batching tests; frontend smoke via the run skill.

---

## Phase 4 — Three.js 3D scenes

**Status: done 2026-12-02** (first slice 2bbfd7a; the rest below).
- Spike first, as planned: HyperFrames 0.8.134 ships a `three` runtime
  adapter (waits on `THREE.DefaultLoadingManager`, dispatches `hf-seek`).
  A 10 s 1080p WebGL turntable rendered in 9 s; two renders were
  bit-identical (300/300 frame hashes).
- `data/vendor/three.hf.min.js` — three r0.187 + GLTFLoader, RoomEnvironment,
  RoundedBoxGeometry as one classic script setting `window.THREE`
  (`scripts/build-three-vendor.mjs`; three/esbuild are devDependencies).
  Copied into each project; index.html loads it only when a scene needs it
  (registry: kinds declare `scripts`).
- Registry: a kind can prepare in several phases (`phases: ['cpu','gpu']`,
  ctx.phase, results merged) and gets the media library (`ctx.images`).
- `visuals/three.js` + `threeTemplates.js`: orbit-reveal, exploded-view,
  logo-extrude, particles-to-logo, product-turntable. Every frame is a pure
  function of the GSAP-seeked scene time (no clocks, seeded rnd); labels
  are HTML projected from 3D. `visuals/logoShape.js` traces a raster logo
  (ffmpeg decode, alpha or border-colour mask, crack tracing, Chaikin +
  RDP, holes by winding, two-pass crop for letter counters) for the logo
  templates. product-turntable: photo card on the CPU (animatic); in the
  full render's GPU phase Hunyuan3D-2.1 makes a GLB (cached per photo).
- **GPU capture bug found and avoided:** on this box (NVIDIA GB10 via
  ANGLE) MSAA WebGL intermittently drops draw calls — objects missing in
  ~15% of frames, deterministic per worker layout; none with `antialias:
  false`, none under SwiftShader. Templates render without MSAA at 2×
  (supersampled) into an offscreen canvas, copied into a CPU 2D canvas
  each frame, and redraw on `hf-seek`. Verified: a 1-worker and an
  auto-worker render of a 5-scene 3D video agree on every frame (min PSNR
  46 dB), and the orbit scene is clean across 5 renders.
- Studio page: Graphics → 3D (template, items, product photo; logo
  templates only when a logo is attached). Chat storyboard table names 3D
  and diagram scenes.
- Tests: spec validation, logo tracing, prepare (Hunyuan stubbed, caching),
  HTML escaping, template determinism lint, index script loading; opt-in
  real render twice → identical frames (`RENDER_TESTS=1`).
- Hunyuan3D in the pipeline, run for real through the render queue's
  exclusive GPU window: 225 s for a textured model; MemAvailable fell
  42 → 10.4 GB (~32 GB peak), so it only starts with ≥ 40 GB free
  (`HUNYUAN3D_MIN_FREE_GB`), and only for kind "photo" (screenshots stay a
  card). Hunyuan bakes a photo's floor shadow into a thin base plate.
- Planner: concrete guidance on when a diagram / each 3D template fits (1-2
  scenes, never on media scenes). A 3D visual asked for on a title/outro
  card moves to the neighbouring middle scene. The plan retry now restates
  the schema (the local model sometimes answers in its own "video script"
  shape — measured 4 of 5 failures on one brief before, 0 of 3 after).
- Frame check: objective problems (clipped / overlap) now come from
  `hyperframes inspect` (DOM geometry at the sampled times; only text
  issues — decorative layers overflow by design), so they are measured,
  not guessed. Vision-model clipped/overlap claims are confirmed only when
  the layout check found the same problem in that scene; the vision model's
  other checks stay advisory notes. Measured on a 3D video: before, 3
  false "confirmed" clipped claims; after, none, while a deliberately
  broken scene was confirmed with its exact text. If inspection can't run,
  the yes/no + neutral vision double-check is the fallback. 3D scenes are
  described to the vision model and their labels are the expected text.
- Renders: HyperFrames gets `--max-old-space-size=6144` (it warned 6
  capture workers exceed its default heap — matched an intermittent
  failure); a failed render now reports its error lines, not progress noise.
- More templates are additions, not missing pieces.

`three` visual kind. Templates, not free-form: `product-turntable`,
`logo-extrude`, `orbit-reveal`, `exploded-view`, `particles-to-logo`.
- Models: Hunyuan3D GLBs (`hunyuan3dWorker.js`) from an attached product
  photo, or extruded SVG logo.
- **Determinism**: no `requestAnimationFrame` clock. Expose a paused GSAP
  timeline that drives camera/object props and call `renderer.render()` from
  the timeline's `onUpdate`, so HyperFrames' frame seeking produces exact
  frames.
- Headless Chromium WebGL works with our GPU beginframe capture — verify
  with a 10 s turntable at 1080p before building templates.
- Hunyuan3D runs in the GPU batch; Three.js render is just part of the
  normal HyperFrames render.

Tests: template spec validation; a seek-determinism test (render frame N
twice → identical hash).

---

## Phase 5 — Blender clip renderer

**Status (benchmarked 2026-12-01): GO.** No official Linux ARM64 build exists,
so Blender 5.3.0 is self-built headless at `~/opt/blender-5.3` (CUDA sm_121 +
OptiX 9.0). GB10 reports itself as an *integrated* GPU, which makes Cycles
keep its hot buffers in host-mapped memory and run ~25x slow; a local patch
adds `CYCLES_CUDA_NO_INTEGRATED=1` to disable that path — the runner must
always set it. 5 s 1080p turntable at 64 spp, 120 frames:

| Mode | per frame | 5 s clip |
|---|---|---|
| EEVEE (GPU) | 0.84 s | 1m41s |
| Cycles OptiX | 3.41 s | 6m49s |
| Cycles CUDA | 6.21 s | 12m25s |
| Cycles CPU (5.3) | 19 s | ~38 min |

EEVEE meets the < 3 min target and is the default; Cycles OptiX is the
"hero shot" option (lower samples + OptiX denoise to get it under target).
EEVEE templates must enable raytracing / probes or metal and glass render dark.

**Status: first slice built 2026-12-02 (uncommitted).**
- `alice-backend/blender/`: `render.py` (entry: spec JSON → template →
  RGBA PNG sequence, or one still; prints ALICE_RENDER_OK), `common.py`
  (render setup, bundled studio-light HDRIs, materials, three-point rig,
  camera fit, keyframes incl. Blender 4.4+ slotted actions) and templates
  `product_hero` (Hunyuan3D GLB — shared cache with the three.js
  turntable, `visuals/productModel.js` — or the photo on a card, on a lit
  pedestal, slow orbit), `logo_3d` (the traced logo as a beveled 2D curve
  extrusion, swing-in + light sweep), `text_3d` (headline as 3D type,
  *accent* words in the accent colour; serif styles get a serif font).
- Colour: Standard view transform, not AgX — AgX tone-mapped brand colours
  (accent came out brown, white grey) next to the HTML around the clip.
- `visuals/blender.js` kind (cpu + gpu phases): the animatic gets one real
  preview frame (~1.5 s each); the full render makes the clip in the render
  queue's exclusive GPU window (EEVEE ~0.47 s/frame at 1680×630: 110-140 s
  for a 8-10 s scene), encodes VP9 WebM with alpha (verified: HyperFrames
  composites it transparently over the style background), cached by every
  input incl. the template source. `visuals/blenderRun.js`: own process
  group, timeout/cancel kill the tree, needs exit 0 + OK marker, always
  CYCLES_CUDA_NO_INTEGRATED=1. Registry prepare ctx now has `plan` and the
  scene `duration`. "hero" quality = Cycles (48 spp, denoised).
- Studio page Graphics → "Cinematic 3D clip (Blender)"; chat storyboard
  table and frame-check prompt know the kind.
- Tests: spec validation, cache key, prepare (Blender stubbed), runner
  (exit/marker, timeout and cancel kill, mocked spawn), HTML; real render
  behind RENDER_TESTS=1.
- Everything on the DGX Spark (user decision 2026-12-02): the laptop
  worker is dropped from this phase; presenter clips no longer go to the
  laptop's ComfyUI (pipeline.js / regenerate.js); VoxCPM2 already ran here
  (`voxcpm-tts` service) — stale "laptop" wording fixed.
- `isometric_scene` template: 2-5 labelled elements on a platform,
  orthographic camera, each rising in as the narration names it (script ×
  voice-length timing, the same estimate the animatic uses), glowing
  connectors drawing on, camera-facing labels; up to two elements can be
  the Hunyuan3D model of an attached photo.
- **vLLM crash and the rule it led to:** vLLM's engine died with "CUDA
  error: an illegal memory access" while a Blender EEVEE render ran next
  to active inference (14:25:39). Blender next to an *idle* vLLM had been
  fine all day, and the cause isn't proven, so: GPU visual work (Blender
  clips, Hunyuan3D models) now runs inside the render's ComfyUI slot, where
  the LLM is paused, via `ctx.ensureGpu()` (pauses the LLM through the
  ComfyUI lease if needed and frees ComfyUI's models; cached clips never
  call it). Animatic stills render with Cycles on the CPU (24 spp,
  OIDN-denoised, ~3 s, CUDA hidden) so the storyboard step never touches
  the GPU. The runner also kills live Blender groups when Node exits (an
  orphaned render was found after a killed test run).
- Planner guidance: one cinematic hero moment → blender; parts of a system
  → isometric-scene; at most one blender scene per video.
- Not done: a verification render of isometric-scene + "hero" (Cycles GPU)
  quality through the pipeline (template stills verified; the full run was
  stopped after the vLLM crash and needs the user's go-ahead), a real
  planner run with the Blender guidance, LLM-authored bpy (optional).

**Design — headless, templated, not interactive MCP.** Blender MCP exists to
let a chat agent poke a running Blender UI; Alice needs repeatable batch
renders. So:
- `agents/explainer/visuals/blender.js` runs
  `blender -b --factory-startup -P templates/<name>.py -- <spec.json> <outdir>`
  as a subprocess (timeout, own process group, killed on cancel).
- Templates in `alice-backend/blender/templates/`: `product-hero`
  (GLB on a studio sweep, three-point light, slow dolly), `logo-3d`
  (SVG → extruded curve, material from brand accent), `isometric-scene`
  (assembled from Hunyuan3D assets — reuse `crowdClient` style placement),
  `text-3d` (headline in 3D space).
- LLM fills a small spec (template, model ref, colours, camera move, mood);
  code validates. Optional later: LLM-authored bpy for "creative" mode,
  run in a sandbox container with no network, same gate-and-fallback rule
  as creative HTML.
- Output: PNG sequence → FFmpeg → alpha-capable clip (ProRes 4444 or WebM
  VP9 alpha) → content-hashed asset → mounted as a `clip` in the scene.
- Scheduling: GPU batch phase; also eligible for the laptop worker
  (`comfyWorkers.js` pattern) if Blender is installed there.
- Memory: Blender + ComfyUI in the same batch window must fit unified memory;
  run Blender jobs after ComfyUI is freed (`freeComfyMemory`).

Tests: spec validation; subprocess runner with mocked `execFile`
(timeout, cancel, non-zero exit → fallback to layout); template smoke render
behind an env flag (not in default `npm test`).

---

## Phase 6 — Manim clips

`manim` visual kind for data/maths scenes: animated charts (bar race, line
build, counter with axis), equation build, graph/network.
- Manim CE in its own venv (`MANIM_VENV`), run as subprocess like Blender.
- Templated scenes fed by a spec; numbers must pass `groundedStat`-style
  checks (only figures from the brief/source).
- Transparent output (`-t`) so it composites over the style background;
  palette/font pulled from the active style.

Tests: spec + grounding validation; runner tests with mocked subprocess.

---

## Phase 7 — catalogue polish (opportunistic)

- Port 3–5 Magic UI-style effects (number ticker, shimmer border, animated
  beam, marquee, word rotate) to plain HTML + GSAP into the HyperFrames
  catalogue (`data/hyperframes-catalog-src/`) so `effectsReview.js` can pick
  them.
- huashu-motion: review its beat-synced launch-video structure; if useful,
  add a `launch` format where scene cuts snap to music beats (ACE-Step
  output → beat detection → `layoutTimeline` cut snapping).

---

## Order and rough effort

| Phase | Depends on | Effort |
|---|---|---|
| 0 groundwork + licence audit | — | 2–3 days |
| 1 sketch style + diagrams | 0 | 4–5 days |
| 2 presets, rules, critique | 0 | 4–5 days |
| 3 Video Studio page + API + queue | 0 (best after 1–2) | 8–12 days |
| 4 Three.js | 0, 3 for UI | 4–6 days |
| 5 Blender | 0, 5.0 go/no-go | 5–8 days |
| 6 Manim | 0 | 3–4 days |
| 7 catalogue polish | 2 | 2–4 days |

1 and 2 can run in parallel; 4–6 are independent of each other.

## Risks

- **Local LLM capacity**: specs must stay small and schema-validated; never
  ask the model for raw Excalidraw JSON or full bpy scripts by default.
- **GPU contention**: more GPU renderers = longer LLM-down windows. The
  queue (Phase 3) batches them; show the user an honest ETA.
- **Blender on Spark**: official ARM64 GPU build may not be ready; Phase 5
  is gated on the 5.0 benchmark, and EEVEE/CPU fallback or the laptop
  worker are the backups.
- **Determinism**: Rough.js seeds, Three.js clock, Manim/Blender seeds all
  pinned so re-renders and content hashes are stable.
- **Fonts**: new presets must use fonts HyperFrames resolves offline.
- **Security**: new routes need ownership + path checks; any
  LLM-authored code (creative HTML, optional bpy) runs gated and sandboxed.
