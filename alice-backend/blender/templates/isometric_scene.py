"""
isometric-scene: 2-5 labelled elements on a platform, seen through an
isometric (orthographic) camera. Each element rises in at its reveal frame,
a glowing connector draws itself to the next one, labels face the camera.
An element is the Hunyuan3D model of an attached photo when it has one
(item["glb"]), else a styled block.
"""

import math
import bpy
from common import empty, link, material, three_point, key, bbox_world, world_hdri, rgb

GAP = 2.6


def _block(i, n, colors):
    h = 0.7 + 0.45 * ((i * 37) % 5) / 4  # varied, deterministic heights
    bpy.ops.mesh.primitive_cube_add(size=1, location=(0, 0, h / 2))
    b = bpy.context.active_object
    b.scale = (1.1, 1.1, h)
    bev = b.modifiers.new("Bevel", "BEVEL")
    bev.width, bev.segments = 0.08, 4
    bev.affect = "EDGES"
    tint = [c * (0.55 + 0.45 * (i / max(1, n - 1))) + 0.04 for c in rgb(colors["accent"])]
    m = material(f"Block{i}", "#000000", metallic=0.1, roughness=0.35, coat=0.6)
    m.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (*tint, 1)
    b.data.materials.append(m)
    bpy.ops.mesh.primitive_cube_add(size=1, location=(0, 0, h + 0.012))
    cap = bpy.context.active_object
    cap.scale = (0.8, 0.8, 0.024)
    cap.data.materials.append(material(f"Cap{i}", "#ffffff", emission=colors["accent"], emission_strength=2.0))
    return [b, cap], h


def _model(path, holder):
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=path)
    objs = [o for o in bpy.data.objects if o not in before]
    for o in objs:
        if o.parent is None:
            o.parent = holder
    bpy.context.view_layer.update()
    lo, hi = bbox_world(objs)
    size = hi - lo
    k = 1.5 / max(size.x, size.y, size.z, 1e-6)
    holder.scale = (k, k, k)
    bpy.context.view_layer.update()
    lo, hi = bbox_world(objs)
    holder.location.x -= (lo.x + hi.x) / 2
    holder.location.y -= (lo.y + hi.y) / 2
    holder.location.z -= lo.z
    return hi.z - lo.z


def _label(text, font, colors, cam):
    cu = bpy.data.curves.new("Label", "FONT")
    cu.body = text
    if font:
        cu.font = bpy.data.fonts.load(font, check_existing=True)
    cu.align_x, cu.align_y = "CENTER", "CENTER"
    cu.size = 0.34
    cu.extrude = 0.015
    obj = link(bpy.data.objects.new("Label", cu))
    obj.data.materials.append(material("LabelMat", colors["text"], emission=colors["text"], emission_strength=0.6))
    c = obj.constraints.new("TRACK_TO")  # face the camera
    c.target = cam
    c.track_axis = "TRACK_Z"
    c.up_axis = "UP_Y"
    return obj


def _connector(a, b, colors, name):
    cu = bpy.data.curves.new(name, "CURVE")
    cu.dimensions = "3D"
    cu.bevel_depth = 0.035
    cu.bevel_resolution = 4
    sp = cu.splines.new("BEZIER")
    sp.bezier_points.add(1)
    for p, co in zip(sp.bezier_points, (a, b)):
        p.co = co
        p.handle_left_type = p.handle_right_type = "AUTO"
    obj = link(bpy.data.objects.new(name, cu))
    obj.data.materials.append(material(f"{name}Mat", colors["accent"], emission=colors["accent"], emission_strength=5.0))
    return obj


def build(spec):
    colors, F = spec["colors"], int(spec["frames"])
    items = spec["items"]
    n = len(items)
    reveal = spec.get("reveal") or [1 + round(F * (0.08 + 0.55 * k / max(1, n - 1))) for k in range(n)]
    world_hdri(spec.get("hdri", "studio"), strength=0.7)
    width = (n - 1) * GAP + 2.4
    bpy.ops.mesh.primitive_cube_add(size=1, location=(0, 0, -0.12))
    plat = bpy.context.active_object
    plat.scale = (width + 0.6, 3.2, 0.24)
    plat.modifiers.new("Bevel", "BEVEL").width = 0.1
    plat.data.materials.append(material("Platform", colors["card"], metallic=0.0, roughness=0.8, coat=0.0))
    target = empty("Target", (0, 0, 0.5))
    three_point(target, colors["accent"], scale=1.6, key_power=600)
    # Isometric camera: orthographic, ~35° down, 45° around; slow drift sideways.
    cd = bpy.data.cameras.new("Camera")
    cd.type = "ORTHO"
    aspect = spec["width"] / spec["height"]
    cd.ortho_scale = max(width * 1.12, 4.6 * aspect)
    cam = link(bpy.data.objects.new("Camera", cd))
    bpy.context.scene.camera = cam
    tc = cam.constraints.new("TRACK_TO")
    tc.target, tc.track_axis, tc.up_axis = target, "TRACK_NEGATIVE_Z", "UP_Y"
    # Mostly frontal so the row reads left to right across a wide frame; a slow drift adds depth.
    for f, ang in ((1, math.radians(-20)), (F, math.radians(-12))):
        r = 30
        key(cam, "location", f, (math.sin(ang) * r * 0.75, -math.cos(ang) * r * 0.75, r * 0.5))
    tops = []
    for i, it in enumerate(items):
        x = -width / 2 + 1.2 + i * GAP
        holder = empty(f"Item{i}", (x, 0, 0))
        if it.get("glb"):
            # Normalise at the origin, then hang it on the item (world bbox maths with a parent offset misplaces it).
            mh = empty(f"Model{i}")
            h = _model(it["glb"], mh)
            mh.parent = holder
        else:
            parts, h = _block(i, n, colors)
            for p in parts:
                p.parent = holder
        tops.append((x, h))
        f0 = max(1, reveal[i])
        key(holder, "scale", 1, (0.001, 0.001, 0.001))
        key(holder, "scale", f0, (0.001, 0.001, 0.001))
        key(holder, "scale", f0 + 12, (1, 1, 1), easing="EASE_OUT")
        lab = _label(it["label"], spec.get("font"), colors, cam)
        lab.location = (x, 0, h + 0.55)
        key(lab, "scale", 1, (0.001, 0.001, 0.001))
        key(lab, "scale", f0 + 6, (0.001, 0.001, 0.001))
        key(lab, "scale", f0 + 16, (1, 1, 1), easing="EASE_OUT")
    for i in range(n - 1):
        (xa, ha), (xb, hb) = tops[i], tops[i + 1]
        con = _connector((xa + 0.65, 0, 0.18), (xb - 0.65, 0, 0.18), colors, f"Link{i}")
        f0 = max(1, reveal[i + 1])
        key(con, "data.bevel_factor_end", 1, 0.0)
        key(con, "data.bevel_factor_end", f0, 0.0)
        key(con, "data.bevel_factor_end", f0 + 14, 1.0, easing="EASE_IN_OUT")
