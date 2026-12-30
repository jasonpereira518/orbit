"""Asteroid: something broke (the error screen). Two chips drifting off it are the moving parts."""

import math

import orbit_scene as S

from . import _rock


def build():
    P = S.P
    root = S.empty("asteroid")
    dark = S.blend("#6e6b66", P["gold"], 0.18)
    light = S.blend("#b9b5ac", P["gold"], 0.22)
    # A potato with a bite out of its upper right, where the chips came from.
    dents = [((0.8, -0.35, 0.55), 0.42, 0.16), ((-0.45, -0.8, 0.1), 0.3, 0.07), ((0.1, -0.7, -0.6), 0.22, 0.05)]
    rock = _rock.lumpy("rock", 1.0, _rock.stone("rock", dark, light, scale=1.6, bump=0.6, veins=P["gold"]), root, lumps=0.3, freq=0.9, offset=11.0, stretch=(1.25, 0.95, 0.92), craters=dents)
    rock.rotation_euler = (0, math.radians(-14), 0)

    chip_m = _rock.stone("chip", dark, light, scale=7.0, bump=0.4)
    chips = []
    for k, ((x, z), r) in enumerate((((1.2, 0.95), 0.2), ((1.5, 0.45), 0.12))):
        chip = _rock.lumpy(f"chip{k + 1}", r, chip_m, root, lumps=0.35, freq=1.3, offset=3.0 + 5 * k, stretch=(1.2, 0.9, 0.8), subdiv=4)
        chip.location = (x, -0.6, z)
        chip.rotation_euler = (0.4 * k, 0.9 + k, 0.3)
        chip.visible_shadow = False  # the page lays chips over the body as flat pictures: no shadow falls between them
        chips.append(chip)

    S.fit(root, [rock] + chips)
    s = root.scale.x
    return {
        "body": [rock],
        "root": "rock",
        "parts": [
            {"name": "chip1", "objs": [chips[0]], "motion": "drift", "drift": (0.2 * s, 0.16 * s), "delay": 0.0},
            {"name": "chip2", "objs": [chips[1]], "motion": "drift", "drift": (0.22 * s, 0.06 * s), "delay": 0.9},
        ],
    }
