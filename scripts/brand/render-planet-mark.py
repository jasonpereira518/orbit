"""Render Orbit's planet mark (onboarding + chat loader) in Blender Cycles.

A banded gas giant: procedural cloud belts, a thin atmosphere that scatters sunlight on the lit limb,
a Saturn-style ring of gold dust bands, and a small golden moon orbiting just outside it, lit
by one sun from the upper left (about three quarters of the face lit). Transparent background.
Renders one lap of the moon as PNG frames; pack them into a strip with
`scripts/brand/pack-planet-mark.ts`.

  /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup \
    -P scripts/brand/render-planet-mark.py -- \
    --theme light|dark --variant lg|sm --out <dir> \
    [--frames N] [--px N] [--still] [--samples N]

Variants: `lg` (onboarding, > 28px) laps linearly from the ring's right end, like the old SVG.
`sm` (<= 28px, chat loader) has broader features, a denser ring and a bigger moon, and eases in
and out from the back (CSS steps() can't ease, so the ease is baked into the frames).
Units: the planet's radius is 1. Textures are procedural only, so nothing needs licensing.
"""

import argparse
import json
import math
import os
import sys

import bmesh
import bpy
from mathutils import Matrix, Vector

argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
ap = argparse.ArgumentParser()
ap.add_argument("--theme", choices=["light", "dark"], default="light")
ap.add_argument("--variant", choices=["lg", "sm"], default="lg")
ap.add_argument("--out", required=True)
ap.add_argument("--frames", type=int)
ap.add_argument("--px", type=int)
ap.add_argument("--samples", type=int, default=160)
ap.add_argument("--still", action="store_true", help="render one frame (moon front-right) only")
args = ap.parse_args(argv)


def lin(hex_, a=1.0):
    """Hex sRGB -> linear RGBA, so colours match the CSS tokens."""
    out = []
    for i in (1, 3, 5):
        c = int(hex_[i : i + 2], 16) / 255
        out.append(c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4)
    return (*out, a)


# --- look --------------------------------------------------------------------------------
# Cloud-belt colours, dark to light. Light pages: deeper teals around --primary #0f3d3e;
# dark pages: sky blues around #7cc3e2.
BELTS = {
    "light": ["#0b2a2e", "#14484a", "#1f6662", "#2f7f7a", "#5a9e92"],
    "dark": ["#22567a", "#3d86b0", "#5fa9cf", "#7cc3e2", "#bde4f3"],
}[args.theme]
ATMOSPHERE = {"light": "#3aa89c", "dark": "#9ad8f2"}[args.theme]
GOLD = {"light": "#c4a35a", "dark": "#d4b469"}[args.theme]  # --gold

V = {
    # ring radii, moon radius + orbit, frame width, px, frames, start deg, eased, texture detail
    "lg": dict(ring=(1.25, 1.95), moon=0.18, orbit=2.2, frame=4.75, px=192, frames=72, start=0, eased=False, detail=1.0),
    "sm": dict(ring=(1.3, 2.0), moon=0.28, orbit=2.12, frame=4.75, px=56, frames=40, start=90, eased=True, detail=0.3),
}[args.variant]
frames = args.frames or V["frames"]
px = args.px or V["px"]
DETAIL = V["detail"]
ELEVATION = math.radians(20)  # camera height above the ring plane (old SVG ring: ry/rx ≈ 0.34)
ROLL = math.radians(-22)  # ring rises to the right, as the old SVG's rotate(-22)
# Where the sun sits, in camera space (x right, y up, z toward the viewer): upper left, ~60°
# off the view axis, so about a quarter of the visible face is in night.
SUN_DIR = Vector((-0.66, 0.47, 0.59)).normalized()

# --- scene -------------------------------------------------------------------------------
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.engine = "CYCLES"
scene.cycles.samples = args.samples
scene.cycles.use_denoising = True
try:
    prefs = bpy.context.preferences.addons["cycles"].preferences
    prefs.compute_device_type = "METAL"
    prefs.get_devices()
    for d in prefs.devices:
        d.use = True
    scene.cycles.device = "GPU"
except Exception:
    pass
scene.render.film_transparent = True
scene.render.resolution_x = scene.render.resolution_y = px
scene.render.resolution_percentage = 100
scene.render.image_settings.file_format = "PNG"
scene.render.image_settings.color_mode = "RGBA"
scene.view_settings.view_transform = "Standard"
scene.frame_start, scene.frame_end = 1, frames


# --- node helpers ------------------------------------------------------------------------
def new_mat(name):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    nt.nodes.clear()
    return m, nt, nt.nodes.new("ShaderNodeOutputMaterial")


def node(nt, kind, **values):
    """Add a node; keyword args set node properties, or else input defaults (by socket name)."""
    n = nt.nodes.new(kind)
    for k, v in values.items():
        if hasattr(n, k):
            setattr(n, k, v)
        else:
            n.inputs[k].default_value = v
    return n


def ramp(nt, stops):
    """ColorRamp from [(position, '#hex' | grey float)], positions ascending."""
    r = nt.nodes.new("ShaderNodeValToRGB")
    els = r.color_ramp.elements
    col = lambda c: lin(c) if isinstance(c, str) else (c, c, c, 1.0)
    els[0].position, els[0].color = stops[0][0], col(stops[0][1])
    els[1].position, els[1].color = stops[-1][0], col(stops[-1][1])
    for pos, c in stops[1:-1]:
        els.new(pos).color = col(c)
    return r


def obj_coords(nt, scale=(1, 1, 1)):
    tc = nt.nodes.new("ShaderNodeTexCoord")
    mp = node(nt, "ShaderNodeMapping")
    mp.inputs["Scale"].default_value = scale
    nt.links.new(tc.outputs["Object"], mp.inputs["Vector"])
    return mp.outputs["Vector"]


def sphere(name, r, mat, segments=128):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=segments, ring_count=segments // 2, radius=r)
    ob = bpy.context.object
    ob.name = name
    ob.data.materials.append(mat)
    bpy.ops.object.shade_smooth()
    return ob


# --- planet ---------------------------------------------------------------------
def planet():
    """Noise stretched along the poles' axis reads as turbulent cloud belts."""
    m, nt, out = new_mat("planet")
    L = nt.links.new
    noise = node(
        nt, "ShaderNodeTexNoise",
        Scale=1.4, Detail=1 + 7 * DETAIL, Roughness=0.55, Distortion=0.25 + 0.25 * DETAIL,
    )
    L(obj_coords(nt, (0.5, 0.5, 7.0 if DETAIL > 0.5 else 4.0)), noise.inputs["Vector"])
    p = BELTS
    bands = ramp(nt, [(0.30, p[0]), (0.42, p[1]), (0.50, p[2]), (0.58, p[3]), (0.70, p[4])])
    L(noise.outputs["Fac"], bands.inputs["Fac"])
    bsdf = node(nt, "ShaderNodeBsdfPrincipled", Roughness=0.75, **{"Specular IOR Level": 0.15})
    L(bands.outputs["Color"], bsdf.inputs["Base Color"])
    L(bsdf.outputs["BSDF"], out.inputs["Surface"])
    sphere("planet", 1.0, m)


planet()

# Atmosphere: a thin scattering shell. It's lit by the sun like everything else, so the glow
# lands on the day-side limb only. It casts no shadow of its own.
am, ant, aout = new_mat("atmosphere")
vol = node(ant, "ShaderNodeVolumePrincipled", Density=2.2, Anisotropy=0.3)
vol.inputs["Color"].default_value = lin(ATMOSPHERE)
ant.links.new(vol.outputs["Volume"], aout.inputs["Volume"])
atmo = sphere("atmosphere", 1.045, am, segments=96)
atmo.visible_shadow = False


# --- ring --------------------------------------------------------------------------------
def gold(f):
    """--gold, darkened (f < 0) toward umber or lightened (f > 0) toward cream."""
    target = "#3b2e1a" if f < 0 else "#fff1cf"
    a, b = int(GOLD[1:], 16), int(target[1:], 16)
    ch = lambda x, s: (x >> s) & 255
    t = abs(f)
    return "#" + "".join(f"{round(ch(a, s) + (ch(b, s) - ch(a, s)) * t):02x}" for s in (16, 8, 0))


r0, r1 = V["ring"]
me = bpy.data.meshes.new("ring")
bm = bmesh.new()
SEG = 256
inner = [bm.verts.new((r0 * math.cos(2 * math.pi * i / SEG), r0 * math.sin(2 * math.pi * i / SEG), 0)) for i in range(SEG)]
outer = [bm.verts.new((r1 * math.cos(2 * math.pi * i / SEG), r1 * math.sin(2 * math.pi * i / SEG), 0)) for i in range(SEG)]
for i in range(SEG):
    j = (i + 1) % SEG
    bm.faces.new((inner[i], outer[i], outer[j], inner[j]))
bm.to_mesh(me)
bm.free()
ring = bpy.data.objects.new("ring", me)
scene.collection.objects.link(ring)

rm, rnt, rout = new_mat("ring")
L = rnt.links.new
radius = node(rnt, "ShaderNodeVectorMath", operation="LENGTH")
L(rnt.nodes.new("ShaderNodeTexCoord").outputs["Object"], radius.inputs[0])
across = node(rnt, "ShaderNodeMapRange", **{"From Min": r0, "From Max": r1})
L(radius.outputs["Value"], across.inputs["Value"])
# 0 = inner edge, 1 = outer edge. A faint inner ring, a bright broad ring, a dark gap (like
# Saturn's Cassini division), then a dimmer outer ring.
if DETAIL > 0.5:
    color_stops = [(0, gold(-0.45)), (0.2, gold(-0.15)), (0.4, gold(0.2)), (0.6, gold(0.05)), (0.72, gold(-0.2)), (1, gold(-0.05))]
    alpha_stops = [(0, 0.12), (0.18, 0.5), (0.26, 0.85), (0.6, 0.95), (0.64, 0.85), (0.65, 0.05), (0.7, 0.05), (0.71, 0.7), (0.94, 0.6), (1, 0.0)]
else:
    color_stops = [(0, gold(-0.25)), (0.4, gold(0.15)), (0.72, gold(-0.1)), (1, gold(0))]
    alpha_stops = [(0, 0.35), (0.15, 0.95), (0.6, 0.95), (0.62, 0.08), (0.7, 0.08), (0.72, 0.85), (0.96, 0.8), (1, 0.0)]
color = ramp(rnt, color_stops)
alpha = ramp(rnt, alpha_stops)
L(across.outputs["Result"], color.inputs["Fac"])
L(across.outputs["Result"], alpha.inputs["Fac"])
fac = alpha.outputs["Color"]
if DETAIL > 0.5:  # fine ringlets: 1D noise across the radius modulates the density
    freq = node(rnt, "ShaderNodeMath", operation="MULTIPLY", **{})
    freq.inputs[1].default_value = 40.0
    L(radius.outputs["Value"], freq.inputs[0])
    ringlets = node(rnt, "ShaderNodeTexNoise", noise_dimensions="1D", Scale=1.0, Detail=4, Roughness=0.6)
    L(freq.outputs["Value"], ringlets.inputs["W"])
    spread = node(rnt, "ShaderNodeMapRange", **{"From Min": 0.3, "From Max": 0.7, "To Min": 0.55, "To Max": 1.15})
    L(ringlets.outputs["Fac"], spread.inputs["Value"])
    dens = node(rnt, "ShaderNodeMath", operation="MULTIPLY", use_clamp=True)
    L(fac, dens.inputs[0])
    L(spread.outputs["Result"], dens.inputs[1])
    fac = dens.outputs["Value"]
diffuse = node(rnt, "ShaderNodeBsdfDiffuse", Roughness=1.0)
translucent = node(rnt, "ShaderNodeBsdfTranslucent")
L(color.outputs["Color"], diffuse.inputs["Color"])
L(color.outputs["Color"], translucent.inputs["Color"])
dust = node(rnt, "ShaderNodeMixShader")
dust.inputs[0].default_value = 0.3
L(diffuse.outputs[0], dust.inputs[1])
L(translucent.outputs[0], dust.inputs[2])
see_through = node(rnt, "ShaderNodeMixShader")
L(fac, see_through.inputs[0])
L(rnt.nodes.new("ShaderNodeBsdfTransparent").outputs[0], see_through.inputs[1])
L(dust.outputs[0], see_through.inputs[2])
L(see_through.outputs[0], rout.inputs["Surface"])
ring.data.materials.append(rm)

# --- moon --------------------------------------------------------------------------------
mm, mnt, mout = new_mat("moon")
craters = node(mnt, "ShaderNodeTexVoronoi", Scale=5.0)
mnt.links.new(obj_coords(mnt), craters.inputs["Vector"])
grit = node(mnt, "ShaderNodeTexNoise", Scale=12.0, Detail=6)
mnt.links.new(obj_coords(mnt), grit.inputs["Vector"])
tone = ramp(mnt, [(0.3, gold(-0.35)), (0.7, gold(0.15))])
mnt.links.new(grit.outputs["Fac"], tone.inputs["Fac"])
mbump = node(mnt, "ShaderNodeBump", Strength=0.5 * DETAIL + 0.1)
mnt.links.new(craters.outputs["Distance"], mbump.inputs["Height"])
mbsdf = node(mnt, "ShaderNodeBsdfPrincipled", Roughness=0.9)
mnt.links.new(tone.outputs["Color"], mbsdf.inputs["Base Color"])
mnt.links.new(mbump.outputs["Normal"], mbsdf.inputs["Normal"])
mnt.links.new(mbsdf.outputs["BSDF"], mout.inputs["Surface"])

bpy.ops.object.empty_add()
pivot = bpy.context.object
moon = sphere("moon", V["moon"], mm, segments=64)
moon.location = (V["orbit"], 0, 0)
moon.parent = pivot

# One lap, clockwise seen from above (+Z): right end -> front (toward camera, -Y) -> left -> back.
start = math.radians(V["start"])
pivot.rotation_euler.z = start
pivot.keyframe_insert("rotation_euler", index=2, frame=1)
pivot.rotation_euler.z = start - 2 * math.pi
pivot.keyframe_insert("rotation_euler", index=2, frame=frames + 1)
fc = pivot.animation_data.action.fcurves[0] if hasattr(pivot.animation_data.action, "fcurves") else None
if fc is None:  # Blender 4.4+ layered actions
    fc = pivot.animation_data.action.layers[0].strips[0].channelbags[0].fcurves[0]
for k in fc.keyframe_points:
    k.interpolation = "BEZIER" if V["eased"] else "LINEAR"
    k.easing = "EASE_IN_OUT"

# --- camera + sun ------------------------------------------------------------------------
bpy.ops.object.camera_add()
cam = bpy.context.object
cam.data.type = "ORTHO"
cam.data.ortho_scale = V["frame"]
D = 12
loc = Matrix.Translation((0, -D * math.cos(ELEVATION), D * math.sin(ELEVATION)))
cam.matrix_world = loc @ Matrix.Rotation(math.pi / 2 - ELEVATION, 4, "X") @ Matrix.Rotation(ROLL, 4, "Z")
scene.camera = cam

bpy.ops.object.light_add(type="SUN")
sun = bpy.context.object
sun.data.energy = 4.0
sun.data.angle = math.radians(2)
toward_sun = cam.matrix_world.to_3x3() @ SUN_DIR
sun.rotation_euler = toward_sun.to_track_quat("Z", "Y").to_euler()  # shines along local -Z

# Deep-space ambient: just enough that the night side doesn't vanish on dark pages.
world = bpy.data.worlds.new("space")
scene.world = world
world.use_nodes = True
bg = world.node_tree.nodes["Background"]
bg.inputs["Color"].default_value = lin("#1a2230")
bg.inputs["Strength"].default_value = 0.35

# --- render ------------------------------------------------------------------------------
os.makedirs(args.out, exist_ok=True)
tag = f"{args.theme}-{args.variant}"
if args.still:
    # moon on the front-right of its orbit, clear of the planet's face
    scene.frame_set(1)
    pivot.animation_data_clear()
    pivot.rotation_euler.z = math.radians(-35)
    scene.render.filepath = os.path.join(args.out, f"still-{tag}.png")
    bpy.ops.render.render(write_still=True)
else:
    # Frame (0-based) whose moon angle is nearest the old reduced-motion park (35° front-right).
    angles = [math.degrees(fc.evaluate(f + 1)) for f in range(frames)]
    park = min(range(frames), key=lambda i: abs(((angles[i] + 35 + 180) % 360) - 180))
    with open(os.path.join(args.out, f"{tag}.json"), "w") as fh:
        json.dump({"frames": frames, "px": px, "park": park}, fh)
    scene.render.filepath = os.path.join(args.out, f"{tag}-")
    bpy.ops.render.render(animation=True)
