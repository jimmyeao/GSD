"""logo-3d: the traced logo (outlines + holes, from logoShape.js) as a beveled extruded curve that swings into place."""

import math
import bpy
from common import empty, link, material, three_point, camera, fit_distance, key, world_hdri

SCALE = 1.7


def _logo(shapes, color, accent):
    cu = bpy.data.curves.new("Logo", "CURVE")
    cu.dimensions = "2D"
    cu.fill_mode = "BOTH"
    cu.extrude = 0.1
    cu.bevel_depth = 0.014
    cu.bevel_resolution = 3
    for s in shapes:
        for loop in [s["outer"], *s["holes"]]:
            sp = cu.splines.new("POLY")
            sp.points.add(len(loop) - 1)
            for i, (x, y) in enumerate(loop):
                sp.points[i].co = (x * SCALE, y * SCALE, 0, 1)
            sp.use_cyclic_u = True
    obj = link(bpy.data.objects.new("Logo", cu))
    obj.data.materials.append(material("LogoFace", color, metallic=0.35, roughness=0.25, coat=0.8))
    obj.rotation_euler = (math.pi / 2, 0, 0)  # stand up, facing the camera on -Y
    return obj


def build(spec):
    colors, F, fps = spec["colors"], int(spec["frames"]), int(spec["fps"])
    world_hdri(spec.get("hdri", "studio"), strength=0.8)
    holder = empty("Holder")
    logo = _logo(spec["shapes"], colors.get("logo") or colors["text"], colors["accent"])
    logo.parent = holder
    target = empty("Target")
    lights = three_point(target, colors["accent"], scale=1.1, key_power=700)
    # Shapes are normalised to longest side 2 (aspect = width / height).
    aspect = max(spec.get("aspect", 1.0), 1e-3)
    w = SCALE * 2 if aspect >= 1 else SCALE * 2 * aspect
    h = w / aspect
    dist = fit_distance(w, h, lens=60, aspect=spec["width"] / spec["height"], margin=1.35)
    cam = camera(target, lens=60)
    cam.location = (0, -dist, dist * 0.06)
    # Swing in (1.6 s, ease out), then a slow sway; a light sweeps across the face.
    t_in = min(F, round(fps * 1.6))
    key(holder, "rotation_euler", 1, (0, 0, -1.25), index=2, easing="EASE_OUT")
    key(holder, "location", 1, (0, 6, 0), index=1, easing="EASE_OUT")
    key(holder, "rotation_euler", t_in, (0, 0, 0), index=2)
    key(holder, "location", t_in, (0, 0, 0), index=1)
    key(holder, "rotation_euler", F, (0, 0, 0.12), index=2)
    sweep = bpy.data.lights.new("Sweep", "POINT")
    sweep.energy = 0
    sweep.shadow_soft_size = 0.4
    so = link(bpy.data.objects.new("Sweep", sweep))
    a, b = min(F, round(fps * 1.1)), min(F, round(fps * 2.6))
    for f, x, e in ((1, -4, 0), (a, -4, 0), ((a + b) // 2, 0, 900), (b, 4, 0)):
        key(so, "location", max(1, f), (x, -1.6, 0.6))
        key(so, "data.energy", max(1, f), e)
