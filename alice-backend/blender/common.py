"""
Shared helpers for Alice's Blender clip templates (docs/video-studio-plan.md, Phase 5).

Everything here is deterministic: no randomness, no wall clock — a spec
renders to the same frames every time (EEVEE, fixed samples).
Colours in specs are sRGB hex; Blender materials want linear RGB.
"""

import math
import bpy
import mathutils


def srgb_to_linear(c):
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def rgb(hex_color, fallback="#888888"):
    h = (hex_color or fallback).lstrip("#")
    if len(h) != 6:
        h = fallback.lstrip("#")
    return tuple(srgb_to_linear(int(h[i:i + 2], 16) / 255) for i in (0, 2, 4))


def rgba(hex_color, a=1.0):
    return (*rgb(hex_color), a)


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def setup_render(spec):
    s = bpy.context.scene
    r = s.render
    engine = spec.get("engine", "eevee")
    r.engine = "CYCLES" if engine in ("cycles", "cycles-cpu") else "BLENDER_EEVEE"
    r.resolution_x, r.resolution_y = int(spec["width"]), int(spec["height"])
    r.resolution_percentage = 100
    r.fps = int(spec["fps"])
    r.film_transparent = True  # composited over the video's own background
    r.image_settings.file_format = "PNG"
    r.image_settings.color_mode = "RGBA"
    r.image_settings.color_depth = "8"
    s.frame_start = 1
    s.frame_end = max(1, int(spec["frames"]))
    # Standard, not AgX: brand colours must match the HTML around the clip
    # exactly (AgX tone-maps them — accent orange came out brown, white grey).
    s.view_settings.view_transform = "Standard"
    s.view_settings.look = "None"
    if r.engine == "BLENDER_EEVEE":
        e = s.eevee
        e.taa_render_samples = int(spec.get("samples", 32))
        # Without raytracing, metal and glass render dark (benchmark notes).
        e.use_raytracing = True
        e.ray_tracing_options.resolution_scale = "2"
        e.use_shadows = True
        e.fast_gi_method = "GLOBAL_ILLUMINATION"
    else:
        c = s.cycles
        # cycles-cpu: preview stills that never touch the GPU (it may be busy with the LLM).
        c.device = "CPU" if engine == "cycles-cpu" else "GPU"
        if c.device == "GPU":
            prefs = bpy.context.preferences.addons["cycles"].preferences
            prefs.compute_device_type = "OPTIX"
            prefs.get_devices()
            for d in prefs.devices:
                d.use = d.type != "CPU"
        c.samples = int(spec.get("samples", 64))
        c.use_adaptive_sampling = True
        c.use_denoising = True
        try:
            c.denoiser = "OPENIMAGEDENOISE" if c.device == "CPU" else "OPTIX"
        except TypeError:
            c.use_denoising = False  # denoiser not built in
        c.seed = 0
        r.threads_mode = "AUTO"
    return s


def world_hdri(name="studio", strength=1.0, tint="#ffffff"):
    """Bundled studio-light HDRI for reflections/lighting (not visible: film is transparent)."""
    import os
    path = bpy.utils.system_resource("DATAFILES", path=os.path.join("studiolights", "world", f"{name}.exr"))
    w = bpy.data.worlds.new("World")
    bpy.context.scene.world = w
    w.use_nodes = True
    nt = w.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputWorld")
    bg = nt.nodes.new("ShaderNodeBackground")
    bg.inputs["Strength"].default_value = strength
    if os.path.exists(path):
        env = nt.nodes.new("ShaderNodeTexEnvironment")
        env.image = bpy.data.images.load(path, check_existing=True)
        mix = nt.nodes.new("ShaderNodeMixRGB")
        mix.blend_type = "MULTIPLY"
        mix.inputs["Fac"].default_value = 1.0
        mix.inputs["Color2"].default_value = rgba(tint)
        nt.links.new(env.outputs["Color"], mix.inputs["Color1"])
        nt.links.new(mix.outputs["Color"], bg.inputs["Color"])
    else:
        bg.inputs["Color"].default_value = rgba("#30343c")
    nt.links.new(bg.outputs["Background"], out.inputs["Surface"])
    return w


def material(name, color, metallic=0.0, roughness=0.4, coat=0.0, emission=None, emission_strength=0.0, alpha=1.0):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    p = m.node_tree.nodes["Principled BSDF"]
    p.inputs["Base Color"].default_value = rgba(color)
    p.inputs["Metallic"].default_value = metallic
    p.inputs["Roughness"].default_value = roughness
    if "Coat Weight" in p.inputs:
        p.inputs["Coat Weight"].default_value = coat
    if emission:
        p.inputs["Emission Color"].default_value = rgba(emission)
        p.inputs["Emission Strength"].default_value = emission_strength
    if alpha < 1:
        p.inputs["Alpha"].default_value = alpha
    return m


def image_material(name, image_path):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    p = nt.nodes["Principled BSDF"]
    tex = nt.nodes.new("ShaderNodeTexImage")
    tex.image = bpy.data.images.load(image_path)
    nt.links.new(tex.outputs["Color"], p.inputs["Base Color"])
    p.inputs["Roughness"].default_value = 0.45
    # Let the picture read as itself rather than a shaded surface.
    p.inputs["Emission Color"].default_value = (1, 1, 1, 1)
    nt.links.new(tex.outputs["Color"], p.inputs["Emission Color"])
    p.inputs["Emission Strength"].default_value = 0.6
    return m, tex.image


def empty(name, loc=(0, 0, 0)):
    e = bpy.data.objects.new(name, None)
    e.location = loc
    bpy.context.scene.collection.objects.link(e)
    return e


def link(obj):
    bpy.context.scene.collection.objects.link(obj)
    return obj


def area_light(name, color, power, size, loc, target):
    data = bpy.data.lights.new(name, "AREA")
    data.energy = power
    data.size = size
    data.color = rgb(color)
    obj = link(bpy.data.objects.new(name, data))
    obj.location = loc
    track(obj, target)
    return obj


def three_point(target, accent, scale=1.0, key_power=900):
    """Key (warm white), fill (soft), rim (accent colour) around `target`."""
    k = scale
    return {
        "key": area_light("Key", "#fff4e8", key_power * k * k, 3 * k, (4 * k, -4.5 * k, 4.5 * k), target),
        "fill": area_light("Fill", "#e8f0ff", key_power * 0.35 * k * k, 4 * k, (-5 * k, -3 * k, 2 * k), target),
        "rim": area_light("Rim", accent, key_power * 1.1 * k * k, 2.5 * k, (-1.5 * k, 5 * k, 3.5 * k), target),
    }


def track(obj, target):
    c = obj.constraints.new("TRACK_TO")
    c.target = target
    c.track_axis = "TRACK_NEGATIVE_Z"
    c.up_axis = "UP_Y"
    return c


def camera(target, lens=50):
    data = bpy.data.cameras.new("Camera")
    data.lens = lens
    data.clip_start = 0.05
    data.clip_end = 200
    cam = link(bpy.data.objects.new("Camera", data))
    track(cam, target)
    bpy.context.scene.camera = cam
    return cam


def fit_distance(width, height, lens=50, aspect=16 / 9, margin=1.2, sensor=36.0):
    """Distance at which a width×height box fills the frame (with a margin)."""
    hfov = 2 * math.atan(sensor / 2 / lens)  # Blender's default sensor fit is horizontal (AUTO)
    vfov = 2 * math.atan(math.tan(hfov / 2) / aspect) if aspect >= 1 else hfov
    if aspect < 1:
        hfov = 2 * math.atan(math.tan(vfov / 2) * aspect)
    return max(width * margin / 2 / math.tan(hfov / 2), height * margin / 2 / math.tan(vfov / 2))


def key(obj, path, frame, value, index=-1, interpolation="BEZIER", easing="AUTO"):
    """Keyframe obj.<path> = value at frame, with the given interpolation."""
    target = obj
    attr = path
    if "." in path:
        head, attr = path.rsplit(".", 1)
        for part in head.split("."):
            target = getattr(target, part)
    setattr(target, attr, value)
    target.keyframe_insert(data_path=attr, frame=frame, index=index)
    anim = obj.animation_data if obj.animation_data else getattr(getattr(obj, "data", None), "animation_data", None)
    if anim and anim.action:
        for fc in _fcurves(anim.action):
            for kp in fc.keyframe_points:
                if int(round(kp.co[0])) == int(frame):
                    kp.interpolation = interpolation
                    kp.easing = easing


def _fcurves(action):
    # Blender 4.4+ "slotted actions": fcurves live in layers/strips/channelbags.
    if hasattr(action, "fcurves") and len(action.fcurves):
        return list(action.fcurves)
    out = []
    for layer in getattr(action, "layers", []):
        for strip in layer.strips:
            for bag in getattr(strip, "channelbags", []):
                out.extend(bag.fcurves)
    return out


def bbox_world(objects):
    pts = [o.matrix_world @ mathutils.Vector(c) for o in objects if o.type == "MESH" for c in o.bound_box]
    if not pts:
        return mathutils.Vector((0, 0, 0)), mathutils.Vector((1, 1, 1))
    lo = mathutils.Vector((min(p.x for p in pts), min(p.y for p in pts), min(p.z for p in pts)))
    hi = mathutils.Vector((max(p.x for p in pts), max(p.y for p in pts), max(p.z for p in pts)))
    return lo, hi


def frame_guard(scene, edge=0.04, samples=16, floor=0.5):
    """Keep everything in frame: sample the animation, project every visible
    mesh/curve/text object's bounds through the scene camera and, if anything
    crosses the frame edge (with an `edge` margin), widen the camera just
    enough (shorter lens / larger ortho scale — both scale the picture about
    its centre). Returns (factor, still_clipped)."""
    from bpy_extras.object_utils import world_to_camera_view
    from mathutils import Vector
    cam = scene.camera
    if cam is None:
        return 1.0, False
    f0, f1 = scene.frame_start, scene.frame_end
    # Templates whose entrance swings in from off-frame (text-3d rises and tilts
    # into place) set scene["guard_from"]: judging that pose widened the camera
    # for the whole clip and left the settled text small.
    f0 = min(f1, max(f0, int(scene.get("guard_from", f0))))
    frames = sorted({round(f0 + (f1 - f0) * k / samples) for k in range(samples + 1)})
    kinds = {"MESH", "CURVE", "FONT", "SURFACE", "META"}

    def worst():
        m = 0.0
        for f in frames:
            scene.frame_set(f)
            for o in scene.objects:
                if o.type not in kinds or o.hide_render or min(o.matrix_world.to_scale()) < 0.01:
                    continue  # scaled-to-nothing items (not revealed yet) can't clip
                for corner in o.bound_box:
                    p = world_to_camera_view(scene, cam, o.matrix_world @ Vector(corner))
                    if p.z > 0:
                        m = max(m, abs(p.x - 0.5), abs(p.y - 0.5))
        return m

    limit = 0.5 - edge
    m = worst()
    if m <= limit:
        scene.frame_set(scene.frame_start)
        return 1.0, False
    factor = max(floor, limit / m)
    if cam.data.type == "ORTHO":
        cam.data.ortho_scale /= factor
    else:
        cam.data.lens *= factor
    clipped = worst() > limit + 1e-4  # perspective: depth effects can need a touch more
    if clipped and factor > floor:
        extra = max(floor / factor, 0.95)
        if cam.data.type == "ORTHO":
            cam.data.ortho_scale /= extra
        else:
            cam.data.lens *= extra
        factor *= extra
        clipped = worst() > limit + 1e-4
    scene.frame_set(scene.frame_start)
    return factor, clipped
