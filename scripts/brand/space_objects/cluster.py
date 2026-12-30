"""Star cluster: people, your network. Round glowing stars, some warm and some cool, joined by
faint threads of light; glints on the three brightest are the moving parts."""

import math

import bmesh
from mathutils import Vector

import orbit_scene as S

# x, z, size, warm?
STARS = [
    (-0.35, 0.2, 1.0, True),
    (1.2, 1.0, 0.62, False),
    (0.95, -0.9, 0.56, True),
    (-1.4, -0.95, 0.44, False),
    (-1.3, 1.3, 0.4, True),
    (0.15, -1.6, 0.34, False),
    (1.95, -0.05, 0.3, True),
]
# Threads between stars, by index: a hub with a few cross links, never a closed outline.
LINKS = [(0, 1), (0, 2), (0, 3), (0, 4), (1, 6), (2, 6), (2, 5)]


def thread_mat(color):
    """Light along a strip whose UV x runs end to end: it fades in and out at both ends and
    softly across, so a thread never touches a star's core."""
    m, nt, out = S.new_mat("thread")
    L = nt.links.new
    st = nt.nodes.new("ShaderNodeSeparateXYZ")
    L(nt.nodes.new("ShaderNodeTexCoord").outputs["UV"], st.inputs[0])
    along = S.ramp(nt, [(0.0, 0.0), (0.2, 0.55), (0.8, 0.55), (1.0, 0.0)])
    across = S.ramp(nt, [(0.0, 0.0), (0.5, 1.0), (1.0, 0.0)])
    L(st.outputs["X"], along.inputs[0])
    L(st.outputs["Y"], across.inputs[0])
    alpha = S.node(nt, "ShaderNodeMath", operation="MULTIPLY")
    L(along.outputs[0], alpha.inputs[0])
    L(across.outputs[0], alpha.inputs[1])
    light = S.node(nt, "ShaderNodeEmission", Strength=1.0)
    light.inputs["Color"].default_value = S.lin(color)
    mix = nt.nodes.new("ShaderNodeMixShader")
    L(alpha.outputs[0], mix.inputs[0])
    L(nt.nodes.new("ShaderNodeBsdfTransparent").outputs[0], mix.inputs[1])
    L(light.outputs[0], mix.inputs[2])
    L(mix.outputs[0], out.inputs["Surface"])
    return m


def thread(name, a, b, width, mat, root):
    """A flat strip from point a to b, facing the viewer, set back behind the stars."""
    d = (b - a).normalized()
    side = Vector((-d.z, 0, d.x)) * (width / 2)
    bm = bmesh.new()
    uv = bm.loops.layers.uv.new()
    corners = [(a - side, (0, 0)), (b - side, (1, 0)), (b + side, (1, 1)), (a + side, (0, 1))]
    face = bm.faces.new([bm.verts.new(p + Vector((0, 2.5, 0))) for p, _ in corners])
    for loop, (_, at) in zip(face.loops, corners):
        loop[uv].uv = at
    ob = S.mesh_obj(name, bm, mat, root, sharp=None)
    S.unlit(ob)
    return ob


def build():
    P = S.P
    root = S.empty("cluster")
    cool_core = S.blend(P["pale"], "#ffffff", 0.35)
    tone = {True: (P["core"], P["glow"]), False: (cool_core, P["pale"])}
    shine_m = S.glow("shine", P["core"], strength=2.4, power=1.5, star=True)

    body, parts, at = [], [], []
    for k, (x, z, r, warm) in enumerate(STARS):
        core_c, glow_c = tone[warm]
        core = S.ball(f"core{k}", 0.15 * r, S.surface(f"core{k}", core_c, emit=core_c, strength=1.4), root)
        core.location = (x, 0, z)
        halo = S.halo(f"glow{k}", 1.05 * r, S.glow(f"glow{k}", glow_c, strength=1.5, power=2.2), root)
        halo.location = (x, 1.0, z)
        spikes = S.halo(f"spike{k}", 1.5 * r, S.glow(f"spike{k}", glow_c, strength=1.7, power=3.5, star=True), root)
        spikes.location = (x, 1.2, z)
        body += [core, halo, spikes]
        at.append(Vector((x, 0, z)))
        if k < 3:  # a glint on each of the three brightest, its points between the spikes
            shine = S.halo(f"shine{k + 1}", 0.8 * r, shine_m, root)
            shine.location = (x, -1.0, z)
            shine.rotation_euler.y = math.radians(45)
            parts.append({"name": f"shine{k + 1}", "objs": [shine], "motion": "twinkle", "delay": 1.7 * k})

    line = thread_mat(S.blend(P["pale"], P["gold"], 0.3))
    for i, j in LINKS:
        body.append(thread(f"thread{i}{j}", at[i], at[j], 0.07, line, root))

    S.fit(root, body)
    return {"body": body, "root": None, "parts": parts}
