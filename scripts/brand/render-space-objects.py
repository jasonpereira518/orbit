"""Render one of Orbit's space objects (empty pages, errors, gates, onboarding) in Blender Cycles.

Each object is a still `body` plus one or more small `parts` that the page moves with CSS, the
way the planet mark's moon is moved. Every part is rendered alone, framed tight, at the body's
pixel density; `<object>-<size>.json` says where each sits (percent of the picture's width), in
paint order. `--full` also renders everything together, for review sheets.

  /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup \
    -P scripts/brand/render-space-objects.py -- \
    --object rocket --theme light|dark --size md|lg --out <dir> [--samples N] [--full]

Sizes: `md` (512px) for placements up to 72px, `lg` (1024px) for 96px and up. A builder is
`space_objects/<object>.py` with `build()` returning
  {"body": [objects], "root": motion | None,
   "parts": [{"name", "objs", "motion", "under"?, "origin"? (scene point the motion pivots on),
              "drift"? ((dx, dz) in scene units), plus any timing keys the CSS reads}]}.
A part with motion "disc" is one flat glowing disc: give its "radius", "roll", "squash" and the
"occluder" object it passes behind (see space_objects/black_hole.py).
Scene conventions are in orbit_scene.py.
"""

import argparse
import importlib
import json
import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import bpy  # noqa: E402
import orbit_scene as S  # noqa: E402
from mathutils import Matrix  # noqa: E402

FRONT = Matrix.Rotation(math.pi / 2, 4, "X")  # the camera's usual facing: along +Y, Z up

argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
ap = argparse.ArgumentParser()
ap.add_argument("--object", required=True)
ap.add_argument("--theme", choices=["light", "dark"], default="light")
ap.add_argument("--size", choices=["md", "lg"], default="md")
ap.add_argument("--out", required=True)
ap.add_argument("--samples", type=int, default=384)
ap.add_argument("--full", action="store_true")
args = ap.parse_args(argv)

PX = {"md": 512, "lg": 1024}[args.size]
PAD = 1.08  # a part's picture over its own bounds: room for its antialiased edge
scene, cam = S.setup(args.theme, PX, args.samples)
spec = importlib.import_module(f"space_objects.{args.object.replace('-', '_')}").build()
meshes = [ob for ob in scene.objects if ob.type == "MESH"]
os.makedirs(args.out, exist_ok=True)
pct = lambda units: round(100 * units / S.FRAME, 2)


def shot(visible, layer, centre=(0.0, 0.0), width=S.FRAME, view=None):
    """Render some objects, looking from the front at `centre`, or from `view` when given."""
    for ob in meshes:
        ob.hide_render = ob not in visible
    cam.matrix_world = view if view is not None else Matrix.Translation((centre[0], -12, centre[1])) @ FRONT
    cam.data.ortho_scale = width
    scene.render.resolution_x = scene.render.resolution_y = max(8, round(PX * width / S.FRAME / 2) * 2)
    scene.render.filepath = os.path.join(args.out, f"{args.object}-{args.theme}-{args.size}-{layer}.png")
    bpy.ops.render.render(write_still=True)


if args.full:
    shot(meshes, "full")
shot(spec["body"], "body")

layers = []
for part in spec["parts"]:
    if part["motion"] == "disc":
        # A flat, glowing disc that the page spins in its own tilted plane (`roll`, `squash`).
        # Photograph it face-on, from the side the viewer sees; its picture is then centred
        # on the disc's centre and as wide as the disc.
        mw = part["objs"][0].matrix_world
        cx, cz, w = mw.translation.x, mw.translation.z, 2 * part["radius"] * mw.to_scale().x * PAD
        above = Matrix.Translation(mw.translation) @ mw.to_3x3().normalized().to_4x4() @ Matrix.Translation((0, 0, 12))
        shot(part["objs"], part["name"], width=w, view=above)
        # The page paints the disc under the body, then its near half again over the body,
        # but only inside this object's outline (centre x, centre y, radius).
        ox0, ox1, oz0, oz1 = S.screen_box([part["occluder"]])
        mask = [pct((ox0 + ox1) / 2 + S.FRAME / 2), pct(S.FRAME / 2 - (oz0 + oz1) / 2), pct((ox1 - ox0) / 2)]
    else:
        mask = None
        x0, x1, z0, z1 = S.screen_box(part["objs"])
        cx, cz, w = (x0 + x1) / 2, (z0 + z1) / 2, max(x1 - x0, z1 - z0) * PAD
        shot(part["objs"], part["name"], (cx, cz), w)
    left, top = cx - w / 2, cz + w / 2  # the part picture's top-left corner, in scene units
    layer = {k: v for k, v in part.items() if k not in ("objs", "origin", "drift", "radius", "occluder")}
    if mask:
        layer["mask"] = mask
    layer.update(left=pct(left + S.FRAME / 2), top=pct(S.FRAME / 2 - top), size=pct(w))
    if "origin" in part:  # as a percentage of the part's own picture, for transform-origin
        o = part["origin"]
        layer["origin"] = [round(100 * (o.x - left) / w, 1), round(100 * (top - o.z) / w, 1)]
    if "drift" in part:  # as a percentage of the part's own picture, for translate()
        layer["drift"] = [round(100 * part["drift"][0] / w, 1), round(-100 * part["drift"][1] / w, 1)]
    layers.append(layer)

order = [l for l in layers if l.get("under")] + [{"name": "body"}] + [l for l in layers if not l.get("under")]
with open(os.path.join(args.out, f"{args.object}-{args.size}.json"), "w") as fh:
    json.dump({"object": args.object, "root": spec.get("root"), "layers": order}, fh, indent=1)
