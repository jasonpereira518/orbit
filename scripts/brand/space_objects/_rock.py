"""Rock shared by the comet, moon and asteroid builders: a lumpy sphere and a stone material."""

import math

import bmesh
from mathutils import Vector, noise

import orbit_scene as S


def lumpy(name, r, mat, parent=None, lumps=0.2, freq=1.1, offset=0.0, stretch=(1, 1, 1), craters=(), subdiv=6):
    """An icosphere of radius r pushed in and out by noise read at a fixed `offset`, so it is
    the same shape on every render. `craters` are (direction, angular radius, depth) bowls
    with a flat floor and a raised rim. Each vertex keeps its crater height as the `dent`
    attribute (-1 on a floor, above 0 on a rim), which `stone` can colour."""
    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=subdiv, radius=1.0)
    dent = bm.verts.layers.float.new("dent")
    off = Vector((offset, offset * 1.7, offset * -2.3))
    craters = [(Vector(c).normalized(), a, depth) for c, a, depth in craters]
    for v in bm.verts:
        d = v.co.normalized()
        h = lumps * (noise.noise(d * freq + off) + 0.45 * noise.noise(d * freq * 2.2 - off) + 0.18 * noise.noise(d * freq * 5 + off * 2))
        mark = 0.0
        for c, a, depth in craters:
            x = d.angle(c) / a
            if x < 1.6:
                k = 0.3 * math.exp(-(((x - 1.05) / 0.2) ** 2))  # the rim
                if x < 1:
                    k -= min(1.0, (1 - x * x) * 2.2)  # a steep wall down to a flat floor
                h += depth * k
                mark += k
        v[dent] = mark
        v.co = Vector((d.x * stretch[0], d.y * stretch[1], d.z * stretch[2])) * (r * (1 + h))
    return S.mesh_obj(name, bm, mat, parent, sharp=None)


def stone(name, dark, light, scale=2.0, bump=0.4, rough=0.85, coat=0.0, glow=0.0, floor=None, veins=None):
    """Rock mottled between two tones, with a grain that catches the sun. `glow` lets it give
    off a little of its own colour (ice). `floor` colours the crater bowls `lumpy` saved, and
    lifts their rims to `light`. `veins` is the colour of thin metal veins in dark cracks."""
    m, nt, out = S.new_mat(name)
    L = nt.links.new
    at = S.obj_coords(nt)

    def tex(kind, vector=at, **values):
        n = S.node(nt, kind, **values)
        L(vector, n.inputs["Vector"])
        return n

    def span(value, lo, hi, a=0.0, b=1.0):
        n = S.node(nt, "ShaderNodeMapRange", **{"From Min": lo, "From Max": hi, "To Min": a, "To Max": b})
        L(value, n.inputs["Value"])
        return n.outputs[0]

    def mix(fac, a, b):
        n = S.node(nt, "ShaderNodeMix", data_type="RGBA")
        n.inputs[7].default_value = S.lin(b)
        L(fac, n.inputs[0])
        L(a, n.inputs[6])
        return n.outputs[2]

    tone = S.ramp(nt, [(0.3, dark), (0.7, light)])
    L(tex("ShaderNodeTexNoise", Scale=scale, Detail=3.0, Roughness=0.55).outputs[0], tone.inputs[0])
    colour = tone.outputs[0]
    height = tex("ShaderNodeTexNoise", Scale=scale * 9, Detail=4.0, Roughness=0.6).outputs[0]
    if floor:
        dent = S.node(nt, "ShaderNodeAttribute", attribute_name="dent").outputs[2]
        colour = mix(span(dent, -0.2, -0.9), colour, floor)
        colour = mix(span(dent, 0.05, 0.3), colour, light)
    if veins:  # cell borders of a bent Voronoi pattern: a wide dark groove with a thin vein along its middle
        wobble = tex("ShaderNodeTexNoise", Scale=1.2, Detail=2.0)
        bent = S.node(nt, "ShaderNodeVectorMath", operation="MULTIPLY_ADD")
        bent.inputs[1].default_value = (0.5, 0.5, 0.5)
        L(wobble.outputs[1], bent.inputs[0])
        L(at, bent.inputs[2])
        edge = tex("ShaderNodeTexVoronoi", bent.outputs[0], feature="DISTANCE_TO_EDGE", Scale=1.3).outputs["Distance"]
        crack = span(edge, 0.0, 0.1, 1.0, 0.0)
        colour = mix(crack, colour, S.blend(dark, "#000000", 0.6))
        groove = S.node(nt, "ShaderNodeMath", operation="SUBTRACT")
        L(height, groove.inputs[0])
        L(crack, groove.inputs[1])
        height = groove.outputs[0]

    b = S.node(nt, "ShaderNodeBsdfPrincipled", Roughness=rough)
    b.inputs["Coat Weight"].default_value = coat
    b.inputs["Emission Strength"].default_value = glow
    L(colour, b.inputs["Base Color"])
    L(colour, b.inputs["Emission Color"])
    relief = S.node(nt, "ShaderNodeBump", Strength=bump, Distance=0.05)
    L(height, relief.inputs["Height"])
    L(relief.outputs[0], b.inputs["Normal"])
    shader = b.outputs[0]
    if veins:
        ore = S.node(nt, "ShaderNodeBsdfPrincipled", Roughness=0.3, Metallic=1.0)
        ore.inputs["Base Color"].default_value = S.lin(veins)
        ore.inputs["Emission Color"].default_value = S.lin(veins)
        ore.inputs["Emission Strength"].default_value = 0.3
        pick = nt.nodes.new("ShaderNodeMixShader")
        L(span(edge, 0.02, 0.045, 1.0, 0.0), pick.inputs[0])
        L(shader, pick.inputs[1])
        L(ore.outputs[0], pick.inputs[2])
        shader = pick.outputs[0]
    L(shader, out.inputs["Surface"])
    return m
