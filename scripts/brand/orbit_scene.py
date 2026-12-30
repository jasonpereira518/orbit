"""Shared Blender scene for Orbit's rendered space objects: camera, sun, palettes, materials, meshes.

Scene axes are the picture's: X runs right, Z runs up and -Y points at the viewer. The camera is
orthographic and looks along +Y; FRAME is the picture's width in scene units. The sun is the
planet mark's sun (upper left, about 60 degrees off the view axis), so every object is lit alike.
Used by render-space-objects.py and the builders in space_objects/.
"""

import math

import bmesh
import bpy
from mathutils import Vector

FRAME = 4.0
SUN_DIR = Vector((-0.66, 0.47, 0.59)).normalized()  # camera space: x right, y up, z to the viewer
PALETTES = {
    # gold is --gold; deep/mid/pale are the planet's belt colours; glow/core colour the parts
    # that give off light (deeper on light pages, where a pale glow would vanish).
    "light": dict(gold="#c4a35a", deep="#0f3d3e", mid="#1f6662", pale="#5a9e92", ink="#0b2a2e", glow="#c9972e", core="#f3d27a"),
    "dark": dict(gold="#d4b469", deep="#22567a", mid="#3d86b0", pale="#7cc3e2", ink="#14283c", glow="#f2c14e", core="#fff4d6"),
}
P = PALETTES["light"]  # set by setup()


def lin(hex_, a=1.0):
    """Hex sRGB -> linear RGBA, so colours match the CSS tokens."""
    out = []
    for i in (1, 3, 5):
        c = int(hex_[i : i + 2], 16) / 255
        out.append(c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4)
    return (*out, a)


def blend(a, b, t):
    """Hex colour a, moved t of the way to b."""
    x, y = int(a[1:], 16), int(b[1:], 16)
    ch = lambda v, s: (v >> s) & 255
    return "#" + "".join(f"{round(ch(x, s) + (ch(y, s) - ch(x, s)) * t):02x}" for s in (16, 8, 0))


# --- scene -------------------------------------------------------------------------------
def setup(theme, px, samples):
    global P
    P = PALETTES[theme]
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.samples = samples
    scene.cycles.use_denoising = True
    try:
        prefs = bpy.context.preferences.addons["cycles"].preferences
        prefs.compute_device_type = "METAL"
        prefs.get_devices()
        for d in prefs.devices:
            d.use = True
        scene.cycles.device = "GPU"
    except Exception:
        pass
    scene.render.film_transparent = True
    scene.render.resolution_x = scene.render.resolution_y = px
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA"
    scene.view_settings.view_transform = "Standard"

    bpy.ops.object.camera_add()
    cam = bpy.context.object
    cam.data.type = "ORTHO"
    cam.data.ortho_scale = FRAME
    cam.location = (0, -12, 0)
    cam.rotation_euler = (math.pi / 2, 0, 0)
    scene.camera = cam

    bpy.ops.object.light_add(type="SUN")
    sun = bpy.context.object
    sun.data.energy = 4.0
    sun.data.angle = math.radians(2)
    toward_sun = Vector((SUN_DIR.x, -SUN_DIR.z, SUN_DIR.y))
    sun.rotation_euler = toward_sun.to_track_quat("Z", "Y").to_euler()  # shines along local -Z

    # Deep-space ambient for diffuse light, as in the planet mark. Polished metal needs
    # something to mirror, so glossy rays alone see a soft sky that brightens upward.
    world = bpy.data.worlds.new("space")
    scene.world = world
    world.use_nodes = True
    nt = world.node_tree
    nt.nodes.clear()
    L = nt.links.new
    ambient = node(nt, "ShaderNodeBackground", Strength=0.35)
    ambient.inputs["Color"].default_value = lin("#1a2230")
    up = nt.nodes.new("ShaderNodeSeparateXYZ")
    L(nt.nodes.new("ShaderNodeTexCoord").outputs["Generated"], up.inputs[0])
    height = node(nt, "ShaderNodeMapRange", **{"From Min": -1.0, "From Max": 1.0})
    L(up.outputs["Z"], height.inputs["Value"])
    sky_tone = ramp(nt, [(0.25, 0.03), (0.5, 0.35), (0.85, 1.0)])
    L(height.outputs["Result"], sky_tone.inputs["Fac"])
    sky = node(nt, "ShaderNodeBackground", Strength=1.4)
    L(sky_tone.outputs["Color"], sky.inputs["Color"])
    pick = nt.nodes.new("ShaderNodeMixShader")
    L(nt.nodes.new("ShaderNodeLightPath").outputs["Is Glossy Ray"], pick.inputs[0])
    L(ambient.outputs[0], pick.inputs[1])
    L(sky.outputs[0], pick.inputs[2])
    L(pick.outputs[0], nt.nodes.new("ShaderNodeOutputWorld").inputs["Surface"])
    return scene, cam


# --- node helpers ------------------------------------------------------------------------
def new_mat(name):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    nt.nodes.clear()
    return m, nt, nt.nodes.new("ShaderNodeOutputMaterial")


def node(nt, kind, **values):
    """Add a node; keyword args set node properties, or else input defaults (by socket name)."""
    n = nt.nodes.new(kind)
    for k, v in values.items():
        if hasattr(n, k):
            setattr(n, k, v)
        else:
            n.inputs[k].default_value = v
    return n


def ramp(nt, stops):
    """ColorRamp from [(position, '#hex' | grey float)], positions ascending."""
    r = nt.nodes.new("ShaderNodeValToRGB")
    els = r.color_ramp.elements
    col = lambda c: lin(c) if isinstance(c, str) else (c, c, c, 1.0)
    els[0].position, els[0].color = stops[0][0], col(stops[0][1])
    els[1].position, els[1].color = stops[-1][0], col(stops[-1][1])
    for pos, c in stops[1:-1]:
        els.new(pos).color = col(c)
    return r


def obj_coords(nt, scale=(1, 1, 1)):
    tc = nt.nodes.new("ShaderNodeTexCoord")
    mp = node(nt, "ShaderNodeMapping")
    mp.inputs["Scale"].default_value = scale
    nt.links.new(tc.outputs["Object"], mp.inputs["Vector"])
    return mp.outputs["Vector"]


# --- materials ---------------------------------------------------------------------------
def surface(name, color, rough=0.5, metallic=0.0, coat=0.0, emit=None, strength=0.0):
    m, nt, out = new_mat(name)
    b = node(nt, "ShaderNodeBsdfPrincipled", Roughness=rough, Metallic=metallic)
    b.inputs["Base Color"].default_value = lin(color)
    b.inputs["Coat Weight"].default_value = coat
    if emit:
        b.inputs["Emission Color"].default_value = lin(emit)
        b.inputs["Emission Strength"].default_value = strength
    nt.links.new(b.outputs["BSDF"], out.inputs["Surface"])
    return m


def paint(name, color, rough=0.32, coat=0.5):
    """Glossy painted hull."""
    return surface(name, color, rough=rough, coat=coat)


def metal(name, color, rough=0.3):
    return surface(name, color, rough=rough, metallic=1.0)


def glow(name, color, strength=1.5, power=2.0, star=False):
    """Light with no surface, for a mesh of radius 1 that faces the viewer (see `halo`): it
    fades from the middle to nothing at the rim. `star` pinches it into a four-point flare."""
    m, nt, out = new_mat(name)
    L = nt.links.new
    coords = nt.nodes.new("ShaderNodeTexCoord").outputs["Object"]
    if star:  # astroid distance: |x|^.5 + |z|^.5 reaches 1 along a four-point star's outline
        absv = node(nt, "ShaderNodeVectorMath", operation="ABSOLUTE")
        L(coords, absv.inputs[0])
        root = node(nt, "ShaderNodeVectorMath", operation="POWER")
        root.inputs[1].default_value = (0.5, 0.5, 0.5)
        L(absv.outputs["Vector"], root.inputs[0])
        parts = nt.nodes.new("ShaderNodeSeparateXYZ")
        L(root.outputs["Vector"], parts.inputs[0])
        dist = node(nt, "ShaderNodeMath", operation="ADD")
        L(parts.outputs["X"], dist.inputs[0])
        L(parts.outputs["Z"], dist.inputs[1])
        r = dist.outputs["Value"]
    else:
        length = node(nt, "ShaderNodeVectorMath", operation="LENGTH")
        L(coords, length.inputs[0])
        r = length.outputs["Value"]
    fall = node(nt, "ShaderNodeMapRange", **{"To Min": 1.0, "To Max": 0.0})
    L(r, fall.inputs["Value"])
    shaped = node(nt, "ShaderNodeMath", operation="POWER")
    shaped.inputs[1].default_value = power
    L(fall.outputs["Result"], shaped.inputs[0])
    light = node(nt, "ShaderNodeEmission", Strength=strength)
    light.inputs["Color"].default_value = lin(color)
    mix = nt.nodes.new("ShaderNodeMixShader")
    L(shaped.outputs["Value"], mix.inputs[0])
    L(nt.nodes.new("ShaderNodeBsdfTransparent").outputs[0], mix.inputs[1])
    L(light.outputs[0], mix.inputs[2])
    L(mix.outputs[0], out.inputs["Surface"])
    return m


# --- meshes ------------------------------------------------------------------------------
def empty(name, parent=None):
    ob = bpy.data.objects.new(name, None)
    bpy.context.scene.collection.objects.link(ob)
    ob.parent = parent
    return ob


def mesh_obj(name, bm, mat, parent=None, sharp=35):
    """Smooth-shaded, with edges sharper than `sharp` degrees kept crisp (None: all smooth)."""
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    for p in me.polygons:
        p.use_smooth = True
    if sharp is not None:
        me.set_sharp_from_angle(angle=math.radians(sharp))
    if mat:
        me.materials.append(mat)
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    ob.parent = parent
    return ob


def lathe(name, profile, mat, parent=None, segments=96, sharp=35):
    """Surface of revolution about Z from [(radius, z)]; a radius of 0 closes that end."""
    bm = bmesh.new()
    rings = []
    for r, z in profile:
        if r < 1e-6:
            rings.append([bm.verts.new((0, 0, z))])
        else:
            turn = 2 * math.pi / segments
            rings.append([bm.verts.new((r * math.cos(turn * i), r * math.sin(turn * i), z)) for i in range(segments)])
    for a, b in zip(rings, rings[1:]):
        for i in range(segments):
            j = (i + 1) % segments
            if len(a) == 1 and len(b) == 1:
                break
            if len(a) == 1:
                bm.faces.new((a[0], b[j], b[i]))
            elif len(b) == 1:
                bm.faces.new((a[i], a[j], b[0]))
            else:
                bm.faces.new((a[i], a[j], b[j], b[i]))
    return mesh_obj(name, bm, mat, parent, sharp)


def cyl(name, r, h, mat, parent=None, r2=None, **kw):
    """Capped cylinder along Z, centred; r2 is the top radius when it tapers."""
    return lathe(name, [(0, h / 2), (r if r2 is None else r2, h / 2), (r, -h / 2), (0, -h / 2)], mat, parent, **kw)


def box(name, size, mat, parent=None, bevel=0.03):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    for v in bm.verts:
        v.co = Vector((v.co.x * size[0], v.co.y * size[1], v.co.z * size[2]))
    ob = mesh_obj(name, bm, mat, parent)
    if bevel:
        soften(ob, bevel)
    return ob


def prism(name, outline, depth, mat, parent=None, bevel=0.02):
    """A flat plate: an outline of (x, z) points given thickness along Y."""
    bm = bmesh.new()
    front = [bm.verts.new((x, -depth / 2, z)) for x, z in outline]
    back = [bm.verts.new((x, depth / 2, z)) for x, z in outline]
    bm.faces.new(front)
    bm.faces.new(reversed(back))
    for i in range(len(outline)):
        j = (i + 1) % len(outline)
        bm.faces.new((front[j], front[i], back[i], back[j]))
    ob = mesh_obj(name, bm, mat, parent)
    if bevel:
        soften(ob, bevel)
    return ob


def soften(ob, width):
    """Round hard edges a little, so they catch a highlight."""
    b = ob.modifiers.new("bevel", "BEVEL")
    b.width = width
    b.segments = 3
    b.limit_method = "ANGLE"
    b.harden_normals = True


def ball(name, r, mat, parent=None, segments=64):
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=segments, v_segments=segments // 2, radius=r)
    return mesh_obj(name, bm, mat, parent, sharp=None)


def torus(name, major, minor, mat, parent=None):
    """A ring lying in the XY plane (its axis is Z)."""
    bm = bmesh.new()
    U, W = 96, 20
    grid = [
        [
            bm.verts.new((
                (major + minor * math.cos(2 * math.pi * j / W)) * math.cos(2 * math.pi * i / U),
                (major + minor * math.cos(2 * math.pi * j / W)) * math.sin(2 * math.pi * i / U),
                minor * math.sin(2 * math.pi * j / W),
            ))
            for j in range(W)
        ]
        for i in range(U)
    ]
    for i in range(U):
        for j in range(W):
            bm.faces.new((grid[i][j], grid[(i + 1) % U][j], grid[(i + 1) % U][(j + 1) % W], grid[i][(j + 1) % W]))
    return mesh_obj(name, bm, mat, parent, sharp=None)


def halo(name, r, mat, parent=None):
    """A flat disc of radius r that faces the viewer, for `glow` materials. The camera sees
    it; nothing else does, so it casts no shadow and lights nothing."""
    bm = bmesh.new()
    n = 48
    bm.faces.new([bm.verts.new((math.cos(2 * math.pi * i / n), 0, math.sin(2 * math.pi * i / n))) for i in range(n)])
    ob = mesh_obj(name, bm, mat, parent, sharp=None)
    ob.scale = (r, r, r)
    unlit(ob)
    return ob


def unlit(ob):
    for flag in ("visible_shadow", "visible_diffuse", "visible_glossy", "visible_transmission"):
        setattr(ob, flag, False)


def face_viewer(ob):
    """Cancel the parents' turn, so a halo under a tilted root still faces the camera."""
    bpy.context.view_layer.update()
    ob.rotation_euler = ob.parent.matrix_world.to_3x3().normalized().inverted().to_euler()


# --- framing -----------------------------------------------------------------------------
def screen_box(objs):
    """The picture-space bounds (x0, x1, z0, z1) of some mesh objects, modifiers applied."""
    bpy.context.view_layer.update()
    dg = bpy.context.evaluated_depsgraph_get()
    xs, zs = [], []
    for ob in objs:
        ev = ob.evaluated_get(dg)
        me = ev.to_mesh()
        for v in me.vertices:
            w = ev.matrix_world @ v.co
            xs.append(w.x)
            zs.append(w.z)
        ev.to_mesh_clear()
    return min(xs), max(xs), min(zs), max(zs)


def fit(root, objs, extent=3.3):
    """Scale and centre a root (at the origin) so its objects span `extent` of the frame.
    The rest of FRAME is headroom for the motion."""
    x0, x1, z0, z1 = screen_box(objs)
    s = extent / max(x1 - x0, z1 - z0)
    root.scale = (s, s, s)
    root.location = (-s * (x0 + x1) / 2, 0, -s * (z0 + z1) / 2)
    bpy.context.view_layer.update()
