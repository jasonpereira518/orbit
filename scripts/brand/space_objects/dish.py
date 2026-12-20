"""Radar dish: the Radar feature, listening for signals. Its three signal arcs are the moving parts."""

import math

import bmesh
from mathutils import Matrix, Vector

import orbit_scene as S

R, DEPTH, FEED = 1.0, 0.28, 0.95  # the reflector's radius and depth, and the feed's height over its middle
SPREAD = math.radians(40)  # half the angle a signal arc spans


def rod(name, a, b, r, mat, parent, r2=None):
    """A thin cylinder from point a to point b (radius r at a, r2 at b)."""
    a, b = Vector(a), Vector(b)
    ob = S.cyl(name, r, (b - a).length, mat, parent, r2=r2, segments=24)
    ob.location = (a + b) / 2
    ob.rotation_euler = (b - a).to_track_quat("Z", "Y").to_euler()
    return ob


def arc(name, r0, w, color, parent):
    """A flat band of light, r0 from its origin and opening along its +X: solid along its
    middle line, fading across its half-width w and toward its two ends."""
    m, nt, out = S.new_mat(name)
    L = nt.links.new
    coords = nt.nodes.new("ShaderNodeTexCoord").outputs["Object"]
    radius = S.node(nt, "ShaderNodeVectorMath", operation="LENGTH")
    L(coords, radius.inputs[0])
    off = S.node(nt, "ShaderNodeMath", operation="SUBTRACT")
    L(radius.outputs["Value"], off.inputs[0])
    off.inputs[1].default_value = r0
    dist = S.node(nt, "ShaderNodeMath", operation="ABSOLUTE")
    L(off.outputs["Value"], dist.inputs[0])
    across = S.node(nt, "ShaderNodeMapRange", **{"From Min": 0.55 * w, "From Max": w, "To Min": 1.0, "To Max": 0.0})
    L(dist.outputs["Value"], across.inputs["Value"])
    xyz = nt.nodes.new("ShaderNodeSeparateXYZ")
    L(coords, xyz.inputs[0])
    cos = S.node(nt, "ShaderNodeMath", operation="DIVIDE")
    L(xyz.outputs["X"], cos.inputs[0])
    L(radius.outputs["Value"], cos.inputs[1])
    along = S.node(nt, "ShaderNodeMapRange", **{"From Min": math.cos(SPREAD), "From Max": math.cos(SPREAD * 0.7)})
    L(cos.outputs["Value"], along.inputs["Value"])
    alpha = S.node(nt, "ShaderNodeMath", operation="MULTIPLY")
    L(across.outputs["Result"], alpha.inputs[0])
    L(along.outputs["Result"], alpha.inputs[1])
    light = S.node(nt, "ShaderNodeEmission", Strength=1.0)
    light.inputs["Color"].default_value = S.lin(color)
    mix = nt.nodes.new("ShaderNodeMixShader")
    L(alpha.outputs["Value"], mix.inputs[0])
    L(nt.nodes.new("ShaderNodeBsdfTransparent").outputs[0], mix.inputs[1])
    L(light.outputs[0], mix.inputs[2])
    L(mix.outputs[0], out.inputs["Surface"])

    bm = bmesh.new()
    n = 32
    turns = [(math.cos(t), math.sin(t)) for t in (SPREAD * (2 * i / n - 1) for i in range(n + 1))]
    inner = [bm.verts.new(((r0 - w) * c, 0, (r0 - w) * s)) for c, s in turns]
    outer = [bm.verts.new(((r0 + w) * c, 0, (r0 + w) * s)) for c, s in turns]
    for i in range(n):
        bm.faces.new((inner[i], inner[i + 1], outer[i + 1], outer[i]))
    ob = S.mesh_obj(name, bm, m, parent, sharp=None)
    S.unlit(ob)
    return ob


def build():
    P = S.P
    root = S.empty("dish")
    teal = S.paint("teal", P["mid"])
    gold = S.metal("gold", P["gold"], rough=0.26)
    dark = S.metal("dark", P["ink"], rough=0.4)

    # The stand is upright along Z; the joint at its top carries the reflector.
    joint = S.ball("joint", 0.2, gold, root)
    joint.location = (0, 0, -0.3)
    mast = S.cyl("mast", 0.13, 1.0, teal, root, r2=0.11)
    mast.location = (0, 0, -0.85)
    body = [
        S.lathe("foot", [(0, -1.6), (0.6, -1.6), (0.64, -1.64), (0.64, -1.72), (0, -1.72)], dark, root),
        S.lathe("base", [(0, -1.3), (0.17, -1.3), (0.24, -1.42), (0.5, -1.56), (0.52, -1.61), (0, -1.61)], teal, root, sharp=50),
        S.lathe("collar", [(0.14, -1.24), (0.19, -1.26), (0.19, -1.33), (0.14, -1.35)], gold, root),
        mast,
        joint,
    ]

    # The reflector opens along the head's Z, aimed up, right and a little at the viewer.
    head = S.empty("head", root)
    aim = Vector((0.6, -0.42, 0.68)).normalized()
    head.location = Vector((0, 0, -0.3)) + aim * 0.3
    head.rotation_euler = aim.to_track_quat("Z", "Y").to_euler()
    ts = [i / 12 for i in range(13)]
    rim = S.torus("rim", R, 0.04, gold, head)
    rim.location = (0, 0, DEPTH - 0.005)
    horn = [(0, FEED + 0.12), (0.075, FEED + 0.12), (0.075, FEED), (0.15, FEED - 0.14), (0.125, FEED - 0.14), (0, FEED - 0.02)]
    body += [
        S.lathe("back", [(R * t, DEPTH * t * t - 0.06 + 0.04 * t) for t in ts], teal, head, sharp=None),
        S.lathe("bowl", [(R * t, DEPTH * t * t) for t in ts], S.paint("bowl", P["pale"], rough=0.45, coat=0.2), head, sharp=None),
        rim,
        S.lathe("neck", [(0.1, -0.3), (0.13, -0.05), (0.2, -0.02)], dark, head),
        S.lathe("hub", [(0, 0.035), (0.1, 0.03), (0.12, 0.0)], dark, head),
        S.lathe("horn", horn, gold, head),
    ]
    for k in range(3):
        turn = math.radians(90 + 120 * k)
        body.append(rod(f"strut{k}", (0.97 * R * math.cos(turn), 0.97 * R * math.sin(turn), DEPTH), (0, 0, FEED - 0.02), 0.022, dark, head))

    # Signal: flat arcs in the picture plane, leaving the feed along the reflector's aim.
    root.rotation_euler = (math.radians(12), 0, 0)  # seen from a little above
    arcs = [arc(f"arc{k + 1}", 0.42 + 0.26 * k, 0.07, P["glow"], head) for k in range(3)]
    for ob in arcs:
        ob.location = (0, 0, FEED)
        S.face_viewer(ob)
        seen = head.matrix_world.to_3x3() @ Vector((0, 0, 1))  # the aim, as the picture shows it
        ob.rotation_euler = (ob.rotation_euler.to_matrix() @ Matrix.Rotation(-math.atan2(seen.z, seen.x), 3, "Y")).to_euler()

    S.fit(root, body + arcs)
    feed = head.matrix_world @ Vector((0, 0, FEED))
    return {
        "body": body,
        "root": None,
        "parts": [{"name": ob.name, "objs": [ob], "motion": "pulse", "origin": feed, "delay": 0.5 * k} for k, ob in enumerate(arcs)],
    }
