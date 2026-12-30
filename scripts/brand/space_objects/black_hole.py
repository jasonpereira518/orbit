"""Black hole: not found. Its disc of glowing dust is the moving part.

The page spins the disc inside its own tilted plane, behind the dark sphere at the back and
across it at the front, the way the planet mark carries its moon. The driver photographs the
disc face-on for that (`motion: "disc"`), so the disc must give off light rather than be lit.
"""

import math

import bmesh

import orbit_scene as S

VOID, INNER, OUTER = 1.0, 1.2, 2.25
ELEVATION, ROLL = 29, -14  # how far above the disc's plane we look, and its lean (CSS degrees)


def build():
    P = S.P
    root = S.empty("black_hole")
    ember = S.blend(P["glow"], "#7a3b12", 0.55)

    # The shadow itself: gives off nothing, reflects nothing.
    void_m, nt, out = S.new_mat("void")
    nt.links.new(S.node(nt, "ShaderNodeEmission", Strength=0.0).outputs[0], out.inputs["Surface"])
    void = S.ball("void", VOID, void_m, root)

    # Light bent round the shadow: a thin bright ring hugging it, stronger over the top.
    lens_m, nt, out = S.new_mat("lens")
    L = nt.links.new
    co = nt.nodes.new("ShaderNodeTexCoord").outputs["Object"]
    r = S.node(nt, "ShaderNodeVectorMath", operation="LENGTH")
    L(co, r.inputs[0])
    band = S.ramp(nt, [(0.6, 0.0), (0.66, 1.0), (0.76, 0.4), (1.0, 0.0)])
    tint = S.ramp(nt, [(0.64, P["core"]), (0.9, P["glow"])])
    L(r.outputs["Value"], band.inputs["Fac"])
    L(r.outputs["Value"], tint.inputs["Fac"])
    height = nt.nodes.new("ShaderNodeSeparateXYZ")
    L(co, height.inputs[0])
    lift = S.node(nt, "ShaderNodeMapRange", **{"From Min": -1.0, "From Max": 1.0, "To Min": 0.4, "To Max": 1.0})
    L(height.outputs["Z"], lift.inputs["Value"])
    amount = S.node(nt, "ShaderNodeMath", operation="MULTIPLY")
    L(band.outputs["Color"], amount.inputs[0])
    L(lift.outputs["Result"], amount.inputs[1])
    light = S.node(nt, "ShaderNodeEmission", Strength=1.25)
    L(tint.outputs["Color"], light.inputs["Color"])
    mix = nt.nodes.new("ShaderNodeMixShader")
    L(amount.outputs["Value"], mix.inputs[0])
    L(nt.nodes.new("ShaderNodeBsdfTransparent").outputs[0], mix.inputs[1])
    L(light.outputs[0], mix.inputs[2])
    L(mix.outputs[0], out.inputs["Surface"])
    lens = S.halo("lens", VOID / 0.64, lens_m, root)
    lens.location = (0, 0.05, 0)

    # The disc: hot and pale at the inner edge, ember at the rim, in clumps sheared into arms
    # (so its turning shows) and fine ringlets.
    disc_m, nt, out = S.new_mat("disc")
    L = nt.links.new
    co = nt.nodes.new("ShaderNodeTexCoord").outputs["Object"]
    r = S.node(nt, "ShaderNodeVectorMath", operation="LENGTH")
    L(co, r.inputs[0])
    across = S.node(nt, "ShaderNodeMapRange", **{"From Min": INNER, "From Max": OUTER})
    L(r.outputs["Value"], across.inputs["Value"])
    tint = S.ramp(nt, [(0.0, P["core"]), (0.2, P["glow"]), (1.0, ember)])
    dens = S.ramp(nt, [(0.0, 0.0), (0.04, 1.0), (0.5, 0.92), (0.85, 0.5), (1.0, 0.0)])
    L(across.outputs["Result"], tint.inputs["Fac"])
    L(across.outputs["Result"], dens.inputs["Fac"])
    wind = S.node(nt, "ShaderNodeMath", operation="MULTIPLY")
    wind.inputs[1].default_value = 2.6
    L(r.outputs["Value"], wind.inputs[0])
    sheared = S.node(nt, "ShaderNodeVectorRotate", rotation_type="Z_AXIS")
    L(co, sheared.inputs["Vector"])
    L(wind.outputs["Value"], sheared.inputs["Angle"])
    clumps = S.node(nt, "ShaderNodeTexNoise", Scale=1.3, Detail=4.0, Roughness=0.55)
    L(sheared.outputs["Vector"], clumps.inputs["Vector"])
    arms = S.node(nt, "ShaderNodeMapRange", **{"From Min": 0.35, "From Max": 0.65, "To Min": 0.5, "To Max": 1.15})
    L(clumps.outputs["Fac"], arms.inputs["Value"])
    fine = S.node(nt, "ShaderNodeMath", operation="MULTIPLY")
    fine.inputs[1].default_value = 16.0
    L(r.outputs["Value"], fine.inputs[0])
    ringlets = S.node(nt, "ShaderNodeTexNoise", noise_dimensions="1D", Scale=1.0, Detail=3.0)
    L(fine.outputs["Value"], ringlets.inputs["W"])
    grain = S.node(nt, "ShaderNodeMapRange", **{"From Min": 0.3, "From Max": 0.7, "To Min": 0.7, "To Max": 1.1})
    L(ringlets.outputs["Fac"], grain.inputs["Value"])
    a1 = S.node(nt, "ShaderNodeMath", operation="MULTIPLY")
    L(dens.outputs["Color"], a1.inputs[0])
    L(arms.outputs["Result"], a1.inputs[1])
    a2 = S.node(nt, "ShaderNodeMath", operation="MULTIPLY", use_clamp=True)
    L(a1.outputs["Value"], a2.inputs[0])
    L(grain.outputs["Result"], a2.inputs[1])
    # Strength near 1 keeps the gold: brighter, and each colour channel clips toward lemon.
    light = S.node(nt, "ShaderNodeEmission", Strength=1.1)
    L(tint.outputs["Color"], light.inputs["Color"])
    mix = nt.nodes.new("ShaderNodeMixShader")
    L(a2.outputs["Value"], mix.inputs[0])
    L(nt.nodes.new("ShaderNodeBsdfTransparent").outputs[0], mix.inputs[1])
    L(light.outputs[0], mix.inputs[2])
    L(mix.outputs[0], out.inputs["Surface"])

    bm = bmesh.new()
    seg = 128
    rings = [[bm.verts.new((rad * math.cos(2 * math.pi * i / seg), rad * math.sin(2 * math.pi * i / seg), 0)) for i in range(seg)] for rad in (INNER, OUTER)]
    for i in range(seg):
        j = (i + 1) % seg
        bm.faces.new((rings[0][i], rings[1][i], rings[1][j], rings[0][j]))
    disc = S.mesh_obj("disc", bm, disc_m, root, sharp=None)
    disc.rotation_euler = (math.radians(ELEVATION), math.radians(ROLL), 0)
    S.unlit(disc)

    S.fit(root, [void, lens, disc])
    return {
        "body": [void, lens],
        "root": None,
        "parts": [{"name": "disc", "objs": [disc], "motion": "disc", "under": True, "occluder": void, "radius": OUTER, "roll": ROLL, "squash": round(math.sin(math.radians(ELEVATION)), 3)}],
    }
