"""Telescope: search, ask, look someone up. The glint on its front lens is the moving part."""

import math

from mathutils import Vector

import orbit_scene as S


def rod(name, a, b, r, mat, parent, r2=None):
    """A thin cylinder from point a to point b (radius r at a, r2 at b)."""
    a, b = Vector(a), Vector(b)
    ob = S.cyl(name, r, (b - a).length, mat, parent, r2=r2, segments=24)
    ob.location = (a + b) / 2
    ob.rotation_euler = (b - a).to_track_quat("Z", "Y").to_euler()
    return ob


def build():
    P = S.P
    root = S.empty("telescope")
    brass = S.metal("brass", P["gold"], rough=0.26)
    teal = S.paint("teal", P["mid"])
    dark = S.metal("dark", P["ink"], rough=0.4)

    # Tripod: three legs from a hub under the tube, which pivots at the origin.
    hub_z, foot_z = -0.4, -1.8
    hub = S.lathe("hub", [(0, hub_z + 0.09), (0.13, hub_z + 0.09), (0.18, hub_z + 0.03), (0.18, hub_z - 0.08), (0, hub_z - 0.08)], dark, root)
    yoke = S.ball("yoke", 0.12, brass, root)
    yoke.location = (0, 0, -0.2)
    body = [hub, yoke, rod("post", (0, 0, hub_z), (0, 0, -0.05), 0.07, dark, root)]
    for k, turn in enumerate((-100, 20, 140)):
        out = Vector((math.cos(math.radians(turn)), math.sin(math.radians(turn)), 0))
        foot = out * 0.88 + Vector((0, 0, foot_z))
        shoe = S.ball(f"shoe{k}", 0.085, brass, root, segments=32)
        shoe.location = foot
        body += [rod(f"leg{k}", foot, out * 0.1 + Vector((0, 0, hub_z - 0.02)), 0.05, teal, root, r2=0.07), shoe]

    # The tube lies along the head's Z, aimed up, right and a little at the viewer; the
    # head's Y is the tube's top side.
    head = S.empty("head", root)
    head.rotation_euler = Vector((0.6, -0.45, 0.62)).to_track_quat("Z", "Y").to_euler()
    tube = S.cyl("tube", 0.15, 1.87, brass, head)
    tube.location = (0, 0, 0.085)
    body += [
        tube,
        S.lathe("cell", [(0.15, 0.96), (0.21, 1.0), (0.21, 1.4), (0.18, 1.4), (0.18, 1.3)], brass, head),
        S.lathe("lens", [(0, 1.345), (0.1, 1.34), (0.18, 1.32)], S.surface("glass", P["ink"], rough=0.06, coat=1.0, emit=P["pale"], strength=0.25), head, sharp=None),
        S.lathe("band1", [(0.151, 0.76), (0.168, 0.77), (0.168, 0.93), (0.151, 0.94)], teal, head),
        S.lathe("band2", [(0.151, -0.78), (0.168, -0.77), (0.168, -0.58), (0.151, -0.57)], teal, head),
        S.lathe("cradle", [(0.151, -0.13), (0.185, -0.12), (0.185, 0.12), (0.151, 0.13)], dark, head),
        S.lathe("draw", [(0.15, -0.85), (0.1, -0.87), (0.1, -1.1), (0, -1.1)], brass, head),
        S.lathe("eyepiece", [(0.075, -1.1), (0.075, -1.26), (0.095, -1.27), (0.095, -1.33), (0, -1.33)], dark, head),
        rod("finder", (0, 0.27, -0.3), (0, 0.27, 0.42), 0.05, brass, head, r2=0.06),
        rod("stalk0", (0, 0.14, -0.14), (0, 0.27, -0.14), 0.028, dark, head),
        rod("stalk1", (0, 0.14, 0.28), (0, 0.27, 0.28), 0.028, dark, head),
    ]

    root.rotation_euler = (math.radians(12), 0, 0)  # seen from a little above

    # Glint: a four-point sparkle where the sun catches the front rim.
    rim_point = Vector((0, 0.2, 1.4))
    flare = S.halo("flare", 0.6, S.glow("flare", P["glow"], strength=1.6, power=1.6, star=True), head)
    spark = S.halo("spark", 0.16, S.glow("spark", P["core"], strength=3.0, power=1.5), head)
    for ob in (flare, spark):
        ob.location = rim_point
        S.face_viewer(ob)
    glint = [flare, spark]

    S.fit(root, body + glint)
    return {
        "body": body,
        "root": None,
        "parts": [{"name": "glint", "objs": glint, "motion": "flare", "origin": head.matrix_world @ rim_point}],
    }
