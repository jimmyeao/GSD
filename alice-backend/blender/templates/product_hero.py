"""product-hero: the product (a Hunyuan3D GLB, or its photo on a card) on a lit pedestal, slow orbit."""

import math
import bpy
from common import empty, link, material, image_material, three_point, camera, fit_distance, key, bbox_world, world_hdri


def _pedestal(colors):
    bpy.ops.mesh.primitive_cylinder_add(vertices=128, radius=1.6, depth=0.2, location=(0, 0, -0.1))
    ped = bpy.context.active_object
    bev = ped.modifiers.new("Bevel", "BEVEL")
    bev.width, bev.segments = 0.035, 4
    bpy.ops.object.shade_smooth()
    ped.data.materials.append(material("Pedestal", colors["card"], metallic=0.15, roughness=0.55, coat=0.3))
    bpy.ops.mesh.primitive_torus_add(major_radius=1.63, minor_radius=0.016, major_segments=192, minor_segments=12, location=(0, 0, 0.0))
    ring = bpy.context.active_object
    ring.data.materials.append(material("Ring", colors["accent"], emission=colors["accent"], emission_strength=4.0))
    return ped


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
    k = 2.2 / max(size.x, size.y, size.z, 1e-6)
    holder.scale = (k, k, k)
    bpy.context.view_layer.update()
    lo, hi = bbox_world(objs)
    mid = (lo + hi) / 2
    holder.location = (-mid.x, -mid.y, -lo.z + 0.0)
    return 2.2


def _card(path, holder):
    mat, img = image_material("Photo", path)
    w0, h0 = img.size
    a = (w0 / h0) if h0 else 1.0
    w, h = (2.6, 2.6 / a) if a >= 1 else (2.6 * a, 2.6)
    bpy.ops.mesh.primitive_plane_add(size=1, location=(0, -0.035, h / 2 + 0.06), rotation=(math.pi / 2, 0, 0))
    pic = bpy.context.active_object
    pic.scale = (w, h, 1)
    pic.data.materials.append(mat)
    bpy.ops.mesh.primitive_cube_add(size=1, location=(0, 0, h / 2 + 0.06))
    back = bpy.context.active_object
    back.scale = (w + 0.08, 0.06, h + 0.08)
    back.modifiers.new("Bevel", "BEVEL").width = 0.02
    back.data.materials.append(material("CardBack", "#f2f2f2", roughness=0.5))
    for o in (pic, back):
        o.parent = holder
    return h + 0.1


def build(spec):
    colors, F, fps = spec["colors"], int(spec["frames"]), int(spec["fps"])
    world_hdri(spec.get("hdri", "studio"), strength=0.7)
    holder = empty("Holder")
    _pedestal(colors)
    top = _model(spec["glb"], holder) if spec.get("glb") else _card(spec["photo"], holder)
    # Frame the pedestal (bottom at z -0.2, its near edge drops lower in perspective) up to the top of the product.
    mid = (top - 0.35) / 2
    target = empty("Target", (0, 0, mid))
    three_point(target, colors["accent"], scale=1.2)
    aspect = spec["width"] / spec["height"]
    dist = fit_distance(3.5, top + 0.75, lens=50, aspect=aspect, margin=1.14)
    cam = camera(target, lens=50)
    # Slow orbit + gentle push in; the product turns (a full model) or swivels (a photo card).
    for f, ang, d in ((1, -0.42, dist * 1.06), (F, 0.42, dist * 0.98)):
        key(cam, "location", f, (math.sin(ang) * d, -math.cos(ang) * d, mid + d * 0.2))
    if spec.get("glb"):
        key(holder, "rotation_euler", 1, (0, 0, -0.5), index=2, interpolation="LINEAR")
        key(holder, "rotation_euler", F, (0, 0, -0.5 + 2 * math.pi * F / fps / 14), index=2, interpolation="LINEAR")
    else:
        steps = max(2, F // max(1, fps))
        for i in range(steps + 1):
            f = 1 + round((F - 1) * i / steps)
            key(holder, "rotation_euler", f, (0, 0, math.sin(f / fps * 0.55) * 0.42), index=2)
