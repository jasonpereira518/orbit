"""Render the rock at the head of the landing page's comet (src/components/landing/comet-streak.tsx).

A small two-lobed nucleus, matte and pitted, lit from the lower right where the sun is. The tails
are simulated separately and pick this file up: see landing-comet-tails.py.

  /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup \
    --python-exit-code 1 -P scripts/brand/landing-comet-rock.py -- <dir>

Writes <dir>/rock.png. CPU only, one process, never parallel: parallel GPU renders kernel-panicked
a Mac (IOGPUFamily). Scene conventions are in orbit_scene.py.
"""

import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import bmesh  # noqa: E402
import bpy  # noqa: E402
import orbit_scene as S  # noqa: E402
from mathutils import Vector, noise  # noqa: E402

OUT = os.path.abspath(sys.argv[sys.argv.index("--") + 1])
SUN = (0.80, -0.43, 0.30)
LOBES = [(Vector((-0.22, 0, 0.02)), 0.62), (Vector((0.36, 0, -0.05)), 0.5)]
PITS = [((0.5, -0.8, 0.3), 0.32, 0.09), ((-0.6, -0.8, -0.2), 0.26, 0.07)]  # direction, angle, depth
OFF = Vector((4.0, 6.8, -9.2))  # which part of the noise this rock is cut from


def dusty(name):
    """Dark dust with no coat, so nothing glints."""
    m, nt, out = S.new_mat(name)
    link = nt.links.new
    at = S.obj_coords(nt)

    def tex(**v):
        n = S.node(nt, "ShaderNodeTexNoise", **v)
        link(at, n.inputs["Vector"])
        return n.outputs[0]

    tone = S.ramp(nt, [(0.32, "#4b4d50"), (0.68, "#a4a5a4")])
    link(tex(Scale=2.4, Detail=9.0, Roughness=0.62), tone.inputs[0])
    b = S.node(nt, "ShaderNodeBsdfPrincipled", Roughness=1.0)
    b.inputs["Specular IOR Level"].default_value = 0.08
    link(tone.outputs[0], b.inputs["Base Color"])
    bump = S.node(nt, "ShaderNodeBump", Strength=0.55, Distance=0.032)
    link(tex(Scale=16.25, Detail=10.0, Roughness=0.68), bump.inputs["Height"])
    link(bump.outputs[0], b.inputs["Normal"])
    link(b.outputs[0], out.inputs["Surface"])
    return m


def octaves(p, n, shape, gain, step, shift):
    total = weight = 0
    k = 1.0
    for _ in range(n):
        total += k * shape(noise.noise(p))
        weight += k
        p = p * step + Vector(shift)
        k *= gain
    return total / weight


def fbm(p, n, gain=0.5):
    return octaves(p, n, lambda v: v, gain, 2.03, (3.1, 1.7, 5.3))


def ridge(p, n):
    return octaves(p, n, lambda v: 1 - abs(v) * 2.4, 0.5, 2.1, (1.3, 9.2, 4.1))


def nucleus():
    """Two spheres joined softly, then broken up: big facets, worn layers, pits, low rubble."""
    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=7, radius=1.0)
    pits = [(Vector(c).normalized(), a, d) for c, a, d in PITS]
    for v in bm.verts:
        d = v.co.normalized()
        s = 0.0
        for c, radius in LOBES:
            dc = d.dot(c)
            q = dc * dc - c.length_squared + radius * radius
            if q > 0:
                s += max(0.0, dc + math.sqrt(q)) ** 9
        r = s ** (1 / 9)
        p = d * r
        h = 0.30 * fbm(p * 1.25 + OFF, 3) + 0.085 * ridge(p * 2.6 - OFF, 4) + 0.03 * fbm(p * 8 + OFF, 5, 0.55)
        z = p.z * 5.2 + p.x * 1.6 + 1.4 * fbm(p * 1.8 - OFF, 2)
        f = z - math.floor(z)
        h += 0.022 * (min(1.0, f * 4) - f) * max(0.0, min(1.0, 0.5 + 2.2 * noise.noise(p * 1.3 + OFF * 2)))
        for c, a, depth in pits:
            x = d.angle(c) * (1 + 0.25 * noise.noise(d * 5 + OFF)) / a
            if x < 1.5:
                rim = 0.22 * math.exp(-(((x - 1.08) / 0.16) ** 2))
                h += depth * (rim - (min(1.0, (1 - x * x) * 2.6) if x < 1 else 0))
        h += 0.10 * max(0.0, min(noise.noise(p * 15 + OFF) - 0.3, 0.09))
        v.co = d * (r + h)
    return S.mesh_obj("nucleus", bm, dusty("dust"), None, sharp=None)


S.SUN_DIR = Vector(SUN).normalized()
scene, cam = S.setup("dark", 420, 160)
scene.cycles.device = "CPU"  # setup picks the GPU
cam.data.ortho_scale = 2.4
sun = next(o for o in bpy.data.objects if o.type == "LIGHT")
sun.data.energy = 6.0
sun.data.angle = math.radians(0.8)
# The dust around it lights the dark side a little.
fill = bpy.data.objects.new("fill", bpy.data.lights.new("fill", "SUN"))
scene.collection.objects.link(fill)
fill.data.energy = 0.10
fill.data.angle = 2.6
fill.data.color = (1, 0.9, 0.76)
fill.rotation_euler = Vector((-SUN[0], -1.2, -SUN[1])).to_track_quat("Z", "Y").to_euler()

nucleus().rotation_euler = (0.2, math.radians(24), 0.1)
scene.render.filepath = os.path.join(OUT, "rock.png")
bpy.ops.render.render(write_still=True)
