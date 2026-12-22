"""Render the solar system art (the slowly orbiting illustration on an empty card) in Blender Cycles.

A sun, five planets, the Moon and Saturn's ring, each a still of its own that the page moves with
CSS. Dark theme only.

  /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup \
    --python-exit-code 1 -P scripts/brand/render-solar-system.py -- --out <dir>

Then: npx tsx scripts/brand/pack-solar-system.ts <dir>

CPU only, one process, never parallel: parallel GPU renders kernel-panicked a Mac (IOGPUFamily).
Scene conventions are in orbit_scene.py.
"""

import argparse
import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import bmesh  # noqa: E402
import bpy  # noqa: E402
import orbit_scene as S  # noqa: E402
from mathutils import Matrix, Vector  # noqa: E402

FRONT = Matrix.Rotation(math.pi / 2, 4, "X")  # the camera's usual facing: along +Y, Z up

argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
ap = argparse.ArgumentParser()
ap.add_argument("--out", required=True)
out = ap.parse_args(argv).out

scene, cam = S.setup("dark", 512, 48)
# setup() picks the GPU; take it back before anything renders.
prefs = bpy.context.preferences.addons["cycles"].preferences
for d in prefs.devices:
    d.use = d.type == "CPU"
prefs.compute_device_type = "NONE"
scene.cycles.device = "CPU"
scene.cycles.denoising_use_gpu = False
scene.render.threads_mode = "FIXED"
scene.render.threads = 6

lamp = next(o for o in scene.objects if o.type == "LIGHT")
lamp.rotation_euler = Vector((-0.2, -1, 0.35)).to_track_quat("Z", "Y").to_euler()
lamp.data.energy = 3.5


def maprange(nt, v, a, b, c=0.0, d=1.0):
    n = S.node(nt, "ShaderNodeMapRange", **{"From Min": a, "From Max": b, "To Min": c, "To Max": d})
    nt.links.new(v, n.inputs["Value"])
    return n.outputs["Result"]


def op(nt, kind, a, b=0.0):
    n = S.node(nt, "ShaderNodeMath", operation=kind)
    for i, v in enumerate((a, b)):
        if isinstance(v, (int, float)):
            n.inputs[i].default_value = v
        else:
            nt.links.new(v, n.inputs[i])
    return n.outputs["Value"]


def mixc(nt, f, a, b):
    n = S.node(nt, "ShaderNodeMixRGB", blend_type="MIX")
    for i, v in enumerate((f, a, b)):
        if isinstance(v, str):
            n.inputs[i].default_value = S.lin(v)
        else:
            nt.links.new(v, n.inputs[i])
    return n.outputs[0]


def noise(nt, co, scale, detail=8, rough=0.6, dist=0.0):
    n = S.node(nt, "ShaderNodeTexNoise", Scale=scale, Detail=detail, Roughness=rough, Distortion=dist)
    nt.links.new(co, n.inputs["Vector"])
    return n.outputs["Fac"]


def ramp(nt, f, stops):
    r = S.ramp(nt, stops)
    nt.links.new(f, r.inputs["Fac"])
    return r.outputs["Color"]


def length(nt):
    n = S.node(nt, "ShaderNodeVectorMath", operation="LENGTH")
    nt.links.new(nt.nodes.new("ShaderNodeTexCoord").outputs["Object"], n.inputs[0])
    return n.outputs["Value"]


def zed(nt):
    s = nt.nodes.new("ShaderNodeSeparateXYZ")
    nt.links.new(S.obj_coords(nt), s.inputs[0])
    return s.outputs["Z"]


def seethrough(nt, o, amount, color, strength):
    e = S.node(nt, "ShaderNodeEmission", Strength=strength)
    if isinstance(color, str):
        e.inputs["Color"].default_value = S.lin(color)
    else:
        nt.links.new(color, e.inputs["Color"])
    m = nt.nodes.new("ShaderNodeMixShader")
    L = nt.links.new
    L(amount, m.inputs[0])
    L(nt.nodes.new("ShaderNodeBsdfTransparent").outputs[0], m.inputs[1])
    L(e.outputs[0], m.inputs[2])
    L(m.outputs[0], o.inputs["Surface"])


def body(name, make, tilt=0, spin=0.6, rough=0.75):
    """A lit ball; `make` gives its color, a height to bump it by, and a rim (atmosphere) color."""
    m, nt, o = S.new_mat(name)
    color, height, bump, rim = make(nt)
    b = S.node(nt, "ShaderNodeBsdfPrincipled", Roughness=rough)
    b.inputs["Specular IOR Level"].default_value = 0.25
    if rim:
        lw = S.node(nt, "ShaderNodeLayerWeight", Blend=0.3)
        color = mixc(nt, maprange(nt, lw.outputs["Facing"], 0.35, 1.0, 0, 0.7), color, rim)
    nt.links.new(color, b.inputs["Base Color"])
    if bump:
        k = S.node(nt, "ShaderNodeBump", Strength=bump, Distance=0.12)
        nt.links.new(height, k.inputs["Height"])
        nt.links.new(k.outputs["Normal"], b.inputs["Normal"])
    nt.links.new(b.outputs[0], o.inputs["Surface"])
    ob = S.ball(name, 1.0, m, segments=96)
    ob.rotation_euler = (math.radians(23), math.radians(tilt), spin)
    return [ob]


def capped(nt, c, lo, hi, wob):
    """White polar caps over `c`, with a ragged edge."""
    z = op(nt, "ADD", op(nt, "ABSOLUTE", zed(nt)), op(nt, "MULTIPLY", op(nt, "SUBTRACT", noise(nt, S.obj_coords(nt), 4, 6), 0.5), wob))
    return mixc(nt, maprange(nt, z, lo, hi), c, "#f6f8f8")


def moon(nt):
    co = S.obj_coords(nt)
    v = S.node(nt, "ShaderNodeTexVoronoi", Scale=3.2)
    nt.links.new(co, v.inputs["Vector"])
    h = op(nt, "ADD", op(nt, "MULTIPLY", maprange(nt, v.outputs["Distance"], 0.0, 0.33), 0.45), op(nt, "MULTIPLY", noise(nt, co, 3.0, 9, 0.65), 0.8))
    return ramp(nt, h, [(0.40, "#55595c"), (0.72, "#9a9ea0"), (0.98, "#dcdedd")]), h, 0.9, None


def earth(nt):
    co = S.obj_coords(nt)
    land = noise(nt, co, 1.25, 11, 0.57, 0.15)
    sea = ramp(nt, land, [(0.34, "#07264f"), (0.50, "#135a96")])
    soil = ramp(nt, noise(nt, co, 3.6, 8), [(0.36, "#2d6b34"), (0.52, "#6d8a42"), (0.66, "#c9a86c")])
    c = capped(nt, mixc(nt, maprange(nt, land, 0.500, 0.515), sea, soil), 0.84, 0.92, 0.24)
    clouds = noise(nt, S.obj_coords(nt, (1, 1, 2.0)), 2.1, 11, 0.66, 1.0)
    return mixc(nt, maprange(nt, clouds, 0.55, 0.72, 0, 0.9), c, "#ffffff"), land, 0.15, "#7fc4f0"


def mars(nt):
    a = noise(nt, S.obj_coords(nt), 1.7, 10, 0.62, 0.4)
    c = ramp(nt, a, [(0.34, "#5b2a1a"), (0.46, "#a8482a"), (0.58, "#cf6f42"), (0.74, "#e6a676")])
    return capped(nt, c, 0.90, 0.95, 0.12), a, 0.35, "#e9b48e"


def jupiter(nt):
    w = noise(nt, S.obj_coords(nt, (1.0, 1.0, 3.0)), 2.6, 9, 0.62, 0.9)
    fine = noise(nt, S.obj_coords(nt, (0.4, 0.4, 9)), 2.2, 8, 0.6, 0.6)
    h = op(nt, "ADD", maprange(nt, zed(nt), -1, 1), op(nt, "ADD", op(nt, "MULTIPLY", op(nt, "SUBTRACT", w, 0.5), 0.11), op(nt, "MULTIPLY", op(nt, "SUBTRACT", fine, 0.5), 0.10)))
    c = ramp(nt, h, [(0.08, "#8d7560"), (0.20, "#cdb596"), (0.27, "#9c6a48"), (0.33, "#ead9bd"), (0.38, "#b06f45"), (0.44, "#a9633c"), (0.48, "#f1e4cc"), (0.55, "#f3e8d3"), (0.59, "#a5623d"), (0.66, "#bb7d52"), (0.70, "#ecdcc0"), (0.77, "#b08a68"), (0.83, "#dcc6a5"), (0.94, "#8a7462")])
    a = -math.pi / 2 - 0.25  # the red spot, facing us
    d = S.node(nt, "ShaderNodeVectorMath", operation="DISTANCE")
    nt.links.new(S.obj_coords(nt, (1, 1, 1.8)), d.inputs[0])
    d.inputs[1].default_value = (0.93 * math.cos(a), 0.93 * math.sin(a), -0.62)
    c = mixc(nt, maprange(nt, d.outputs["Value"], 0.22, 0.29, 0.9, 0.0), c, "#f3e2c6")
    return mixc(nt, maprange(nt, d.outputs["Value"], 0.15, 0.22, 0.95, 0.0), c, "#c0492a"), h, 0.0, None


def saturn(nt):
    a = noise(nt, S.obj_coords(nt, (0.2, 0.2, 3.4)), 1.6, 7, 0.55, 0.3)
    return ramp(nt, a, [(0.34, "#a8824a"), (0.48, "#d9bb82"), (0.62, "#f3e4bf")]), a, 0.0, None


def neptune(nt):
    n = noise(nt, S.obj_coords(nt, (0.4, 0.4, 2.6)), 1.7, 9, 0.6, 0.7)
    return ramp(nt, n, [(0.34, "#173a9a"), (0.50, "#2f63cf"), (0.62, "#4f8ae6"), (0.76, "#cfe2ff")]), n, 0.0, "#79a9f2"


def saturn_ring():
    """The ring alone, with a holdout ball cutting away what Saturn would hide."""
    m, nt, o = S.new_mat("saturn-ring")
    r = length(nt)
    x = maprange(nt, r, 1.25, 2.1)
    fine = S.node(nt, "ShaderNodeTexNoise", noise_dimensions="1D", Scale=1.0, Detail=4)
    nt.links.new(op(nt, "MULTIPLY", r, 26), fine.inputs["W"])
    dens = op(nt, "MULTIPLY", ramp(nt, x, [(0.0, 0.0), (0.06, 0.65), (0.55, 0.95), (0.63, 0.9), (0.66, 0.06), (0.71, 0.06), (0.74, 0.75), (0.95, 0.6), (1.0, 0.0)]), maprange(nt, fine.outputs["Fac"], 0.3, 0.7, 0.6, 1.0))
    seethrough(nt, o, dens, ramp(nt, x, [(0.0, "#a98144"), (0.5, "#ecd29a"), (1.0, "#b8934f")]), 0.95)
    bm = bmesh.new()
    N = 160
    rr = [[bm.verts.new((q * math.cos(2 * math.pi * i / N), q * math.sin(2 * math.pi * i / N), 0)) for i in range(N)] for q in (1.25, 2.1)]
    for i in range(N):
        bm.faces.new((rr[0][i], rr[1][i], rr[1][(i + 1) % N], rr[0][(i + 1) % N]))
    ring = S.mesh_obj("saturn-ring", bm, m, None, sharp=None)
    ring.rotation_euler = (math.radians(24), math.radians(-20), 0)
    S.unlit(ring)
    hole = S.ball("hole", 1.0, S.surface("hole", "#000000"))
    hole.is_holdout = True
    return [hole, ring]


def sun():
    """No rays or flares, only a smooth glow."""
    m, nt, o = S.new_mat("sun")
    co = S.obj_coords(nt)
    h = op(nt, "ADD", op(nt, "MULTIPLY", noise(nt, co, 9.0, 10, 0.7, 0.3), 0.6), op(nt, "MULTIPLY", noise(nt, co, 2.2, 5, 0.55, 0.6), 0.4))
    h = op(nt, "ADD", op(nt, "MULTIPLY", op(nt, "SUBTRACT", h, 0.5), 1.35), 0.5)  # more contrast
    lw = S.node(nt, "ShaderNodeLayerWeight", Blend=0.5)
    e = S.node(nt, "ShaderNodeEmission", Strength=1.1)
    surface = ramp(nt, h, [(0.30, "#dc9a2c"), (0.50, "#f2c14e"), (0.72, "#ffe19a")])
    nt.links.new(mixc(nt, maprange(nt, lw.outputs["Facing"], 0.15, 1.0, 0, 0.7), surface, "#d98a26"), e.inputs["Color"])
    nt.links.new(e.outputs[0], o.inputs["Surface"])
    ball = S.ball("sun", 1.0, m, segments=128)
    m, nt, o = S.new_mat("glow")
    seethrough(nt, o, op(nt, "MULTIPLY", op(nt, "POWER", maprange(nt, length(nt), 0.33, 1.0, 1.0, 0.0), 2.6), 0.7), "#f2b63e", 1.05)
    glow = S.halo("glow", 3.0, m)
    glow.location = (0, 1.5, 0)
    return [ball, glow]


def shot(visible, name, px, width=2.06):
    """Render some objects from the front, `width` scene units across."""
    for ob in scene.objects:
        if ob.type == "MESH":
            ob.hide_render = ob not in visible
    cam.matrix_world = Matrix.Translation((0, -12, 0)) @ FRONT
    cam.data.ortho_scale = width
    scene.render.resolution_x = scene.render.resolution_y = px
    scene.render.filepath = os.path.join(out, f"{name}.png")
    bpy.ops.render.render(write_still=True)


shot(body("earth", earth, 16, 0.9, 0.5), "earth", 128)
shot(body("mars", mars, 14, 0.6, 0.9), "mars", 104)
shot(body("jupiter", jupiter, 4), "jupiter", 192)
shot(body("saturn", saturn, -20), "saturn", 136)
shot(body("neptune", neptune, 18), "neptune", 120)
shot(body("moon", moon, 0, 2.0, 0.95), "moon", 56)
shot(saturn_ring(), "saturn-ring", 284, width=4.3)
shot(sun(), "sun", 560, width=6.0)
