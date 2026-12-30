"""Rocket: getting started, upgrading, goals. Its exhaust is the moving part."""

import math

from mathutils import Vector

import orbit_scene as S


def build():
    P = S.P
    root = S.empty("rocket")
    hull_paint = S.paint("hull", P["mid"])
    gold = S.metal("gold", P["gold"], rough=0.26)
    dark = S.metal("dark", P["ink"], rough=0.4)

    # The rocket stands along Z, nose up; the root tilts it at the end.
    nose = [(0.36 * (1 - t * t) ** 0.62, 1.0 + 0.55 * t) for t in (1, 0.97, 0.9, 0.8, 0.66, 0.5, 0.33, 0.16, 0)]
    body = [
        S.lathe("nose", nose, gold, root, sharp=None),
        S.lathe("hull", [(0.36, 1.0), (0.42, 0.72), (0.455, 0.35), (0.46, -0.1), (0.45, -0.6), (0.40, -0.95), (0.31, -1.06), (0, -1.06)], hull_paint, root, sharp=50),
        S.lathe("band", [(0.362, 1.03), (0.385, 1.02), (0.392, 0.97), (0.375, 0.93)], dark, root),
        S.lathe("belt", [(0.462, -0.52), (0.475, -0.54), (0.475, -0.62), (0.455, -0.64)], gold, root),
        S.lathe("nozzle", [(0.2, -1.04), (0.24, -1.1), (0.31, -1.32), (0.27, -1.32), (0.2, -1.1)], dark, root),
    ]
    for k in range(3):
        fin = S.prism(f"fin{k}", [(0.4, -0.2), (0.62, -0.62), (1.0, -1.05), (0.98, -1.34), (0.62, -1.12), (0.36, -1.02)], 0.07, gold, root)
        fin.rotation_euler.z = math.radians(-62 + 120 * k)
        body.append(fin)

    # A porthole on the side that faces the viewer.
    turn = math.radians(-112)
    out = Vector((math.cos(turn), math.sin(turn), 0))
    rim = S.torus("rim", 0.17, 0.045, gold, root)
    glass = S.ball("glass", 0.15, S.surface("glass", P["ink"], rough=0.06, coat=1.0, emit=P["pale"], strength=0.25), root)
    for ob, depth in ((rim, 0.445), (glass, 0.36)):
        ob.location = out * depth + Vector((0, 0, 0.4))
        ob.rotation_euler = (math.pi / 2, 0, turn + math.pi / 2)
    glass.scale = (1, 1, 0.75)
    body += [rim, glass]

    # Exhaust: a hot core inside a soft plume, fading to nothing at the tip.
    flame_m, nt, mat_out = S.new_mat("flame")
    L = nt.links.new
    along = nt.nodes.new("ShaderNodeSeparateXYZ")
    L(nt.nodes.new("ShaderNodeTexCoord").outputs["Object"], along.inputs[0])
    t = S.node(nt, "ShaderNodeMapRange", **{"From Min": -1.3, "From Max": -2.75})
    L(along.outputs["Z"], t.inputs["Value"])
    colour = S.ramp(nt, [(0.0, P["core"]), (0.35, P["glow"]), (1.0, S.blend(P["glow"], "#b4541a", 0.5))])
    fade = S.ramp(nt, [(0.0, 1.0), (0.45, 0.8), (1.0, 0.0)])
    L(t.outputs["Result"], colour.inputs["Fac"])
    L(t.outputs["Result"], fade.inputs["Fac"])
    edge = S.node(nt, "ShaderNodeLayerWeight", Blend=0.35)  # see-through toward the plume's rim
    solid = S.node(nt, "ShaderNodeMath", operation="MULTIPLY")
    L(fade.outputs["Color"], solid.inputs[0])
    L(edge.outputs["Facing"], solid.inputs[1])
    soft = S.node(nt, "ShaderNodeMath", operation="SUBTRACT", use_clamp=True)
    L(fade.outputs["Color"], soft.inputs[0])
    L(solid.outputs["Value"], soft.inputs[1])
    light = S.node(nt, "ShaderNodeEmission", Strength=1.15)  # near 1, so the gold does not clip to lemon
    L(colour.outputs["Color"], light.inputs["Color"])
    mix = nt.nodes.new("ShaderNodeMixShader")
    L(soft.outputs["Value"], mix.inputs[0])
    L(nt.nodes.new("ShaderNodeBsdfTransparent").outputs[0], mix.inputs[1])
    L(light.outputs[0], mix.inputs[2])
    L(mix.outputs[0], mat_out.inputs["Surface"])
    plume = S.lathe("plume", [(0.27, -1.3), (0.36, -1.55), (0.33, -1.85), (0.2, -2.3), (0, -2.75)], flame_m, root, sharp=None)
    core = S.lathe("core", [(0.16, -1.3), (0.2, -1.5), (0.13, -1.85), (0, -2.2)], S.surface("core", P["core"], emit=P["core"], strength=1.3), root, sharp=None)
    S.unlit(plume)
    S.unlit(core)

    root.rotation_euler = (math.radians(14), math.radians(38), 0)  # nose up-right and a little toward the viewer
    shine = S.halo("shine", 0.75, S.glow("shine", P["glow"], strength=0.9, power=2.4), root)
    shine.location = (0, 0, -1.6)
    S.face_viewer(shine)
    flame = [shine, plume, core]

    S.fit(root, body + flame)
    return {
        "body": body,
        "root": "bob",
        "parts": [{"name": "flame", "objs": flame, "motion": "flicker", "under": True, "origin": root.matrix_world @ Vector((0, 0, -1.3))}],
    }
