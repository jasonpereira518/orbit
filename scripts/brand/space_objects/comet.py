"""Comet: things arriving, capture, imports. A small craggy grey nucleus, with a
curved gold dust tail and a straight teal ion tail streaming from it. The page glides the whole
comet toward the sun and back while the two tails breathe out of step."""

import math

import bmesh
import bpy
from mathutils import Vector

import orbit_scene as S

from . import _rock


def tail(name, root, length, w0, w1, bend, stops, streak, strength, depth):
    """A flat fan behind the head, drawn by its material alone: `stops` colour it from the head
    out, it fades to nothing at its far end and at both edges, and noise pulled `streak` times
    long down it splits it into streamers. UV x runs down it, y across it."""
    away = -Vector((S.SUN_DIR.x, 0, S.SUN_DIR.y)).normalized()  # away from the sun: lower right
    side = Vector((-away.z, 0, away.x))
    spot = lambda t, v: away * (length * t) + side * (v * (w0 + (w1 - w0) * t) + bend * t * t) + Vector((0, depth, 0))

    m, nt, out = S.new_mat(name)
    L = nt.links.new
    uv = nt.nodes.new("ShaderNodeTexCoord").outputs["UV"]
    st = nt.nodes.new("ShaderNodeSeparateXYZ")
    L(uv, st.inputs[0])
    colour = S.ramp(nt, stops)
    along = S.ramp(nt, [(0.0, 0.0), (0.06, 1.0), (0.4, 0.9), (1.0, 0.0)])
    along.color_ramp.interpolation = "EASE"
    across = S.ramp(nt, [(0.0, 0.0), (0.5, 1.0), (1.0, 0.0)])
    across.color_ramp.interpolation = "EASE"
    L(st.outputs["X"], colour.inputs[0])
    L(st.outputs["X"], along.inputs[0])
    L(st.outputs["Y"], across.inputs[0])
    stretch = S.node(nt, "ShaderNodeMapping")
    stretch.inputs["Scale"].default_value = (1.0, streak, 1.0)
    L(uv, stretch.inputs["Vector"])
    dust = S.node(nt, "ShaderNodeTexNoise", Scale=1.0, Detail=2.0)
    L(stretch.outputs[0], dust.inputs["Vector"])
    streaks = S.node(nt, "ShaderNodeMapRange", **{"From Min": 0.3, "From Max": 0.7, "To Min": 0.65})
    L(dust.outputs[0], streaks.inputs["Value"])
    alpha = along.outputs[0]
    for factor in (across.outputs[0], streaks.outputs[0]):
        times = S.node(nt, "ShaderNodeMath", operation="MULTIPLY")
        L(alpha, times.inputs[0])
        L(factor, times.inputs[1])
        alpha = times.outputs[0]
    light = S.node(nt, "ShaderNodeEmission", Strength=strength)
    L(colour.outputs[0], light.inputs["Color"])
    mix = nt.nodes.new("ShaderNodeMixShader")
    L(alpha, mix.inputs[0])
    L(nt.nodes.new("ShaderNodeBsdfTransparent").outputs[0], mix.inputs[1])
    L(light.outputs[0], mix.inputs[2])
    L(mix.outputs[0], out.inputs["Surface"])

    bm = bmesh.new()
    layer = bm.loops.layers.uv.new()
    ROWS, COLS = 32, 10
    grid = [[(bm.verts.new(spot(i / ROWS, 2 * j / COLS - 1)), (i / ROWS, j / COLS)) for j in range(COLS + 1)] for i in range(ROWS + 1)]
    for a, b in zip(grid, grid[1:]):
        for j in range(COLS):
            corners = (a[j], a[j + 1], b[j + 1], b[j])
            face = bm.faces.new([v for v, _ in corners])
            for loop, (_, at) in zip(face.loops, corners):
                loop[layer].uv = at
    ob = S.mesh_obj(name, bm, m, root, sharp=None)
    S.unlit(ob)
    return ob


def build():
    P = S.P
    root = S.empty("comet")
    away = -Vector((S.SUN_DIR.x, 0, S.SUN_DIR.y)).normalized()

    # Nucleus: a small craggy lump of dusty grey ice, long axis down the tail, frost on the high spots.
    ice = _rock.stone("ice", S.blend("#3b4044", P["pale"], 0.08), S.blend("#9da3a8", P["pale"], 0.08), scale=2.2, bump=0.35, rough=0.7, coat=0.2)
    head = _rock.lumpy("head", 0.5, ice, root, lumps=0.21, freq=1.25, offset=7.0, stretch=(1.2, 1.0, 0.88), subdiv=5)
    head.rotation_euler = (0, math.atan2(-away.z, away.x), 0)

    # No coma glow (Jason, Dec 15): a stand-in disc where it was keeps the framing, then goes.
    frame = S.halo("frame", 0.8, S.glow("frame", P["pale"]), root)
    frame.location.y = 1.3

    # Dust tail: wide, curving, gold. Ion tail: thin, straight down from the sun, teal and streaky.
    dust = tail("dust", root, 2.6, 0.4, 1.0, 0.55, [(0.0, P["core"]), (0.25, P["glow"]), (1.0, S.blend(P["glow"], P["gold"], 0.5))], 5.0, 1.05, 1.6)
    ion = tail("ion", root, 2.9, 0.13, 0.32, -0.08, [(0.0, S.blend(P["pale"], "#ffffff", 0.5)), (1.0, P["pale"])], 14.0, 1.3, 1.5)

    S.fit(root, [frame, dust, ion])  # framed as before, so the head sits in from the corner
    bpy.data.objects.remove(frame)
    origin = root.matrix_world @ Vector((0, 0, 0))
    return {
        "body": [head],
        "root": "glide",
        "parts": [
            {"name": "dust", "objs": [dust], "motion": "breathe", "under": True, "origin": origin},
            {"name": "ion", "objs": [ion], "motion": "breathe", "under": True, "origin": origin, "delay": 3.0},
        ],
    }
