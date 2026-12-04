"""
Alice Blender clip renderer (docs/video-studio-plan.md, Phase 5).

  blender -b --factory-startup -P render.py -- <spec.json> <out_dir>

Builds the scene from templates/<template>.py (template.build(spec)) and
renders an RGBA PNG sequence  <out_dir>/f_0001.png …  — or, when
spec["still"] is a frame number, the single frame <out_dir>/still.png.
Prints ALICE_RENDER_OK on success (the Node runner checks for it).
"""

import importlib
import json
import os
import re
import sys

import bpy

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path[:0] = [HERE, os.path.join(HERE, "templates")]

import common  # noqa: E402


def main():
    argv = sys.argv[sys.argv.index("--") + 1:]
    with open(argv[0], encoding="utf-8") as f:
        spec = json.load(f)
    out = argv[1]
    name = spec["template"].replace("-", "_")
    if not re.fullmatch(r"[a-z][a-z0-9_]{0,40}", name):
        raise SystemExit(f"bad template name {name!r}")
    common.reset()
    scene = common.setup_render(spec)
    importlib.import_module(name).build(spec)
    factor, clipped = common.frame_guard(scene)
    print(f"ALICE_FIT zoom={factor:.3f} clipped={int(clipped)}", flush=True)
    if spec.get("still"):
        scene.frame_set(int(spec["still"]))
        scene.render.filepath = os.path.join(out, "still.png")
        bpy.ops.render.render(write_still=True)
    else:
        scene.render.filepath = os.path.join(out, "f_")
        bpy.ops.render.render(animation=True)
    print("ALICE_RENDER_OK", flush=True)


main()
