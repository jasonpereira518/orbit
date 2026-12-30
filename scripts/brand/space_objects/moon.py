"""Moon: all quiet, nothing due. Silver-grey, with two glints of light beside it that twinkle."""

import math

import orbit_scene as S

from . import _rock


def build():
    P = S.P
    root = S.empty("moon")
    regolith = _rock.stone(
        "regolith",
        S.blend("#6a6f77", P["gold"], 0.08),  # cool silver-grey, a breath of the brand gold
        S.blend("#e7e9ec", P["gold"], 0.06),
        scale=1.4,
        bump=0.3,
        floor=S.blend("#474c54", P["gold"], 0.06),
    )
    # A few big craters on the side that faces the viewer, placed by where they sit in the picture.
    near = lambda x, z: (x, -math.sqrt(1 - x * x - z * z), z)
    craters = [
        (near(-0.38, 0.30), 0.30, 0.07),
        (near(0.28, 0.52), 0.17, 0.05),
        (near(0.18, -0.12), 0.21, 0.06),
        (near(-0.30, -0.48), 0.15, 0.045),
        (near(0.62, 0.08), 0.12, 0.04),
        (near(-0.72, -0.10), 0.11, 0.04),
        (near(0.30, -0.62), 0.12, 0.04),
        (near(-0.05, 0.78), 0.10, 0.035),
    ]
    globe = _rock.lumpy("globe", 1.0, regolith, root, lumps=0.012, freq=2.5, craters=craters, subdiv=7)

    # Two four-point glints of light in corners the round moon leaves empty (gold, deeper on
    # light pages so they still show there).
    stars = []
    for name, (x, z), r in (("star1", (1.05, 1.0), 0.42), ("star2", (-1.05, -0.95), 0.3)):
        ob = S.halo(name, r, S.glow(name, P["glow"], strength=1.1, power=1.4, star=True), root)
        ob.location = (x, -1.2, z)
        stars.append([ob])

    S.fit(root, [globe] + stars[0] + stars[1])
    return {
        "body": [globe],
        "root": None,
        "parts": [
            {"name": "star1", "objs": stars[0], "motion": "twinkle", "delay": 0.0},
            {"name": "star2", "objs": stars[1], "motion": "twinkle", "delay": 1.3},
        ],
    }
