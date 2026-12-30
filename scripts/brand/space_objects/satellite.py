"""Satellite: connections, sync, recordings, offline. The beacon on its antenna is the moving part."""

import math

from mathutils import Matrix, Vector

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
    root = S.empty("satellite")
    hull = S.paint("hull", P["mid"])
    gold = S.metal("gold", P["gold"], rough=0.26)
    dark = S.metal("dark", P["ink"], rough=0.4)
    cell = S.surface("cell", S.blend(P["ink"], P["deep"], 0.35), rough=0.15, coat=1.0)
    glass = S.surface("glass", P["ink"], rough=0.06, coat=1.0, emit=P["pale"], strength=0.25)

    # The bus stands along Z; its wings run along X and its front face looks down -Y.
    belt = S.box("belt", (0.725, 0.725, 0.1), gold, root, bevel=0.012)
    belt.location = (0, 0, -0.24)
    rim = S.torus("rim", 0.15, 0.04, gold, root)
    rim.location = (0, -0.355, 0.12)
    rim.rotation_euler = (math.pi / 2, 0, 0)
    eye = S.ball("eye", 0.14, glass, root)
    eye.location = (0, -0.33, 0.12)
    eye.scale = (1, 0.45, 1)
    body = [S.box("bus", (0.7, 0.7, 0.9), hull, root, bevel=0.06), belt, rim, eye]

    # Wings: dark cells standing a little proud of a gold frame, on both faces.
    W, H, COLS, ROWS, GAP = 1.08, 0.74, 3, 2, 0.036
    cw, ch = (W - GAP * (COLS + 1)) / COLS, (H - GAP * (ROWS + 1)) / ROWS
    for side in (-1, 1):
        mid = side * (0.52 + W / 2)
        frame = S.box(f"frame{side}", (W, 0.04, H), gold, root, bevel=0.012)
        frame.location = (mid, 0, 0)
        body += [frame, rod(f"boom{side}", (side * 0.33, 0, 0), (side * 0.53, 0, 0), 0.045, dark, root)]
        for i in range(COLS):
            for j in range(ROWS):
                c = S.box(f"cell{side}{i}{j}", (cw, 0.06, ch), cell, root, bevel=0.01)
                c.location = (mid + (i - (COLS - 1) / 2) * (cw + GAP), 0, (j - (ROWS - 1) / 2) * (ch + GAP))
                body.append(c)

    # A small dish on top, aimed up, left and a little at the viewer.
    aim = S.empty("aim", root)
    aim.location = (0, 0, 0.62)
    aim.rotation_euler = Vector((-0.3, -0.45, 0.84)).to_track_quat("Z", "Y").to_euler()
    pip = S.ball("pip", 0.045, gold, aim, segments=32)
    pip.location = (0, 0, 0.24)
    body += [
        rod("stalk", (0, 0, 0.42), (0, 0, 0.62), 0.05, dark, root),
        S.lathe("dish", [(0, -0.025), (0.14, 0.0), (0.24, 0.055), (0.3, 0.11), (0.3, 0.13), (0.22, 0.07), (0.12, 0.025), (0, 0.01)], gold, aim, sharp=60),
        rod("pin", (0, 0, 0), (0, 0, 0.24), 0.02, dark, aim),
        pip,
    ]

    # An antenna below, with the beacon at its tip.
    tip = Vector((0, 0, -1.0))
    bulb = S.ball("bulb", 0.06, gold, root, segments=32)
    bulb.location = tip
    body += [rod("antenna", (0, 0, -0.42), tip, 0.03, dark, root), bulb]

    # Three-quarter view: right wing nearer and higher, seen from a little above.
    turn = lambda deg, axis: Matrix.Rotation(math.radians(deg), 3, axis)
    root.rotation_euler = (turn(-18, "Y") @ turn(20, "X") @ turn(-28, "Z")).to_euler()

    lamp = S.ball("lamp", 0.075, S.surface("lamp", P["core"], emit=P["core"], strength=3.0), root, segments=32)
    lamp.location = tip
    S.unlit(lamp)
    shine = S.halo("shine", 0.36, S.glow("shine", P["glow"], strength=1.4, power=2.2), root)
    shine.location = tip
    S.face_viewer(shine)
    beacon = [shine, lamp]

    S.fit(root, body + beacon)
    return {
        "body": body,
        "root": "bob",
        "parts": [{"name": "beacon", "objs": beacon, "motion": "blink", "origin": root.matrix_world @ tip}],
    }
