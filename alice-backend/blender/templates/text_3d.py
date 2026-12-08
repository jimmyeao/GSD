"""text-3d: the headline as 3D type; *highlighted* words in the accent colour; it rises into place and the camera pushes in."""

import math
import bpy
from common import empty, link, material, three_point, camera, fit_distance, key, world_hdri


def _wrap(raw, limit=26):
    """A long line becomes two balanced lines (break at the space nearest the middle)."""
    if len(raw.replace("*", "")) <= limit or " " not in raw:
        return raw
    mid = len(raw) / 2
    cut = min((i for i, ch in enumerate(raw) if ch == " "), key=lambda i: abs(i - mid))
    return raw[:cut] + "\n" + raw[cut + 1:]


def _text(raw, font_path, colors):
    raw = _wrap(raw)
    plain, accent_chars, on = [], [], False
    for ch in raw:
        if ch == "*":
            on = not on
            continue
        accent_chars.append(on)
        plain.append(ch)
    cu = bpy.data.curves.new("Head", "FONT")
    cu.body = "".join(plain)
    if font_path:
        cu.font = bpy.data.fonts.load(font_path)
    cu.align_x, cu.align_y = "CENTER", "CENTER"
    cu.extrude = 0.07
    cu.bevel_depth = 0.012
    cu.bevel_resolution = 3
    cu.space_line = 0.95
    obj = link(bpy.data.objects.new("Head", cu))
    obj.data.materials.append(material("Text", colors["text"], metallic=0.2, roughness=0.3, coat=0.6))
    obj.data.materials.append(material("Accent", colors["accent"], metallic=0.1, roughness=0.3, coat=0.7, emission=colors["accent"], emission_strength=0.25))
    # No *highlighted* words: the whole line takes the accent (flat white type read as a placeholder).
    if not any(accent_chars):
        accent_chars = [True] * len(accent_chars)
    for i, a in enumerate(accent_chars):
        if a:
            cu.body_format[i].material_index = 1
    obj.rotation_euler = (math.pi / 2, 0, 0)
    return obj


def build(spec):
    colors, F, fps = spec["colors"], int(spec["frames"]), int(spec["fps"])
    world_hdri(spec.get("hdri", "studio"), strength=0.8)
    holder = empty("Holder")
    head = _text(spec["text"], spec.get("font"), colors)
    head.parent = holder
    bpy.context.view_layer.update()
    w, h = head.dimensions.x, head.dimensions.y
    target = empty("Target")
    three_point(target, colors["accent"], scale=1.1, key_power=650)
    dist = fit_distance(w, h, lens=55, aspect=spec["width"] / spec["height"], margin=1.25)
    cam = camera(target, lens=55)
    key(cam, "location", 1, (0.35 * dist * 0.1, -dist * 1.08, dist * 0.08))
    key(cam, "location", F, (-0.35 * dist * 0.1, -dist * 0.98, dist * 0.03))
    t_in = min(F, round(fps * 1.2))
    key(holder, "rotation_euler", 1, (-1.2, 0, 0.15), easing="EASE_OUT")
    key(holder, "location", 1, (0, 0, -h * 1.5), index=2, easing="EASE_OUT")
    key(holder, "rotation_euler", t_in, (0, 0, 0))
    key(holder, "location", t_in, (0, 0, 0), index=2)
    bpy.context.scene["guard_from"] = t_in  # frame the settled type, not the entrance
