"""Convert a 3D file to a GLB for openflow3d, headless, with Blender (3.3 or newer).

    blender -b -P blender_to_glb.py -- <in.fbx|obj|usd|usda|usdc|usdz|dae|stl|ply|abc|glb|gltf|blend> <out.glb>
            [--scale S] [--decimate RATIO] [--no-animation] [--keep-cameras-lights] [--join]

Blender works Z-up internally and its glTF exporter writes +Y up, so axis
conversion is automatic for formats that record their axes (FBX, USD, glTF,
Collada). OBJ, STL and PLY carry no units: pass --scale (0.001 for
millimetres, 0.01 for centimetres). Afterwards check it with
`openflow3d assets inspect` and write its entry with `openflow3d models add`
(or bake a fix into the file with normalize.mjs).

--decimate 0.5 keeps about half the triangles (a Decimate modifier, applied
on export): use it for LOD versions or very heavy CAD meshes.
--join merges all meshes into one object (fewer draw calls); skip it for
rigged or animated models and for models whose part names matter.
"""
import os
import sys

import bpy  # noqa: E402  (only available inside Blender)

USAGE = __doc__


def parse(argv):
    args = argv[argv.index("--") + 1:] if "--" in argv else []
    opts = {"scale": 1.0, "decimate": None, "animation": True, "cameras_lights": False, "join": False}
    files = []
    i = 0
    while i < len(args):
        a = args[i]
        if a == "--scale":
            i += 1
            opts["scale"] = float(args[i])
        elif a == "--decimate":
            i += 1
            opts["decimate"] = float(args[i])
        elif a == "--no-animation":
            opts["animation"] = False
        elif a == "--keep-cameras-lights":
            opts["cameras_lights"] = True
        elif a == "--join":
            opts["join"] = True
        elif a.startswith("--"):
            sys.exit("unknown option %s\n%s" % (a, USAGE))
        else:
            files.append(a)
        i += 1
    if len(files) != 2:
        sys.exit(USAGE)
    if not opts["scale"] > 0:
        sys.exit("--scale must be positive")
    if opts["decimate"] is not None and not 0 < opts["decimate"] <= 1:
        sys.exit("--decimate must be in (0, 1]")
    return files[0], files[1], opts


def op(*names):
    """The first operator that exists in this Blender version (operators moved between 3.x and 4.x)."""
    for name in names:
        group, _, fn = name.partition(".")
        candidate = getattr(getattr(bpy.ops, group), fn)
        try:
            candidate.get_rna_type()
            return candidate
        except (KeyError, AttributeError):
            continue
    sys.exit("this Blender has none of: %s" % ", ".join(names))


def import_file(path):
    ext = os.path.splitext(path)[1].lower()
    if ext == ".blend":
        bpy.ops.wm.open_mainfile(filepath=path)
        return
    if ext == ".fbx":
        bpy.ops.import_scene.fbx(filepath=path)
    elif ext == ".obj":
        op("wm.obj_import", "import_scene.obj")(filepath=path)
    elif ext in (".usd", ".usda", ".usdc", ".usdz"):
        bpy.ops.wm.usd_import(filepath=path)
    elif ext in (".glb", ".gltf"):
        bpy.ops.import_scene.gltf(filepath=path)
    elif ext == ".dae":
        bpy.ops.wm.collada_import(filepath=path)
    elif ext == ".stl":
        op("wm.stl_import", "import_mesh.stl")(filepath=path)
    elif ext == ".ply":
        op("wm.ply_import", "import_mesh.ply")(filepath=path)
    elif ext == ".abc":
        bpy.ops.wm.alembic_import(filepath=path)
    else:
        sys.exit("%s: no Blender importer for %s. STEP/IGES: use step_to_glb.py; IFC: ifc_to_glb.py; "
                 "SketchUp: export Collada (.dae) or FBX from SketchUp first." % (path, ext))


def main():
    src, out, opts = parse(sys.argv)
    if not os.path.exists(src):
        sys.exit("%s does not exist" % src)
    if os.path.splitext(src)[1].lower() != ".blend":
        bpy.ops.wm.read_factory_settings(use_empty=True)
    import_file(src)

    scene = bpy.context.scene
    if not opts["cameras_lights"]:
        for ob in list(scene.objects):
            if ob.type in ("CAMERA", "LIGHT"):
                bpy.data.objects.remove(ob, do_unlink=True)

    # Units: scale every top-level object about the origin.
    if opts["scale"] != 1.0:
        for ob in scene.objects:
            if ob.parent is None:
                ob.scale = [c * opts["scale"] for c in ob.scale]
                ob.location = [c * opts["scale"] for c in ob.location]

    meshes = [ob for ob in scene.objects if ob.type == "MESH"]
    if not meshes:
        sys.exit("%s: no meshes after import" % src)

    if opts["join"] and len(meshes) > 1:
        bpy.ops.object.select_all(action="DESELECT")
        for ob in meshes:
            ob.select_set(True)
        bpy.context.view_layer.objects.active = meshes[0]
        bpy.ops.object.join()
        meshes = [bpy.context.view_layer.objects.active]

    if opts["decimate"] is not None and opts["decimate"] < 1:
        for ob in meshes:
            mod = ob.modifiers.new("openflow3d-decimate", "DECIMATE")
            mod.ratio = opts["decimate"]

    tris = 0
    depsgraph = bpy.context.evaluated_depsgraph_get()
    for ob in meshes:
        ev = ob.evaluated_get(depsgraph)
        mesh = ev.to_mesh()
        mesh.calc_loop_triangles()
        tris += len(mesh.loop_triangles)
        ev.to_mesh_clear()

    kwargs = dict(
        filepath=out,
        export_format="GLB",
        export_yup=True,
        export_apply=True,
        export_animations=opts["animation"],
        export_cameras=opts["cameras_lights"],
    )
    # The lights flag was renamed between versions.
    props = bpy.ops.export_scene.gltf.get_rna_type().properties.keys()
    for name in ("export_lights", "export_punctual"):
        if name in props:
            kwargs[name] = opts["cameras_lights"]
    bpy.ops.export_scene.gltf(**kwargs)
    print("openflow3d: wrote %s (%d mesh objects, %d triangles after modifiers)" % (out, len(meshes), tris))


main()
