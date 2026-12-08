"""IFC (Revit, ArchiCAD, Tekla building models) to GLB, with IfcOpenShell and trimesh.

    pip install ifcopenshell trimesh       # LGPL-3.0 and MIT
    python ifc_to_glb.py <in.ifc> <out.glb> [--include IfcWall,IfcSlab,IfcColumn,IfcBeam,IfcRoof,IfcDoor]
                         [--exclude IfcFurnishingElement,IfcSpace] [--list]

--list prints how many elements of each IFC class have geometry, to choose
--include. A building model is mostly things the simulation view does not
need (furniture, MEP, spaces, openings): keep the shell. Each IFC class
becomes one mesh named after it, so the shell is a handful of draw calls.

IfcOpenShell returns metres in world coordinates; IFC is Z-up. The GLB is
written as is (Z-up, often far from the origin when the project is
georeferenced): `openflow3d assets inspect out.glb` shows where it is; set
`up: "z"` (and an offset) when you load it, or bake the turn into the file with
    node normalize.mjs out.glb -o shell.glb --up z --origin keep
and move it into place in your page. A whole building has no model slot in
`openflow3d build` pages; in code add it with `view.scene.add(gltf.scene)`.

The IfcOpenShell CLI does the same in one step if you have it:
    IfcConvert in.ifc out.glb --include entities IfcWall IfcSlab IfcColumn
"""
import sys
from collections import defaultdict

DEFAULT_INCLUDE = ["IfcWall", "IfcWallStandardCase", "IfcSlab", "IfcColumn", "IfcBeam", "IfcRoof", "IfcDoor", "IfcStair", "IfcRailing", "IfcCurtainWall", "IfcPlate", "IfcMember"]


def parse(argv):
    opts = {"include": DEFAULT_INCLUDE, "exclude": [], "list": False}
    files = []
    i = 0
    while i < len(argv):
        a = argv[i]
        if a in ("--include", "--exclude"):
            i += 1
            opts[a[2:]] = [c.strip() for c in argv[i].split(",") if c.strip()]
        elif a == "--list":
            opts["list"] = True
        elif a.startswith("--"):
            sys.exit("unknown option %s\n%s" % (a, __doc__))
        else:
            files.append(a)
        i += 1
    if len(files) != (1 if opts["list"] else 2):
        sys.exit(__doc__)
    return files[0], (files[1] if len(files) > 1 else None), opts


def main():
    src, out, opts = parse(sys.argv[1:])
    try:
        import ifcopenshell
        import ifcopenshell.geom
        import numpy as np
    except ImportError as e:
        sys.exit("IfcOpenShell is not installed (%s): pip install ifcopenshell trimesh" % e)

    import os
    if not os.path.exists(src):
        sys.exit("%s does not exist" % src)
    model = ifcopenshell.open(src)
    settings = ifcopenshell.geom.settings()
    settings.set(settings.USE_WORLD_COORDS, True)

    if opts["list"]:
        counts = defaultdict(int)
        for el in model.by_type("IfcProduct"):
            if el.Representation is not None:
                counts[el.is_a()] += 1
        for cls, n in sorted(counts.items(), key=lambda kv: -kv[1]):
            print("%-32s %d%s" % (cls, n, "  (default include)" if cls in DEFAULT_INCLUDE else ""))
        return

    try:
        import trimesh
    except ImportError:
        sys.exit("trimesh is not installed: pip install trimesh")

    parts = defaultdict(lambda: ([], []))  # class -> (vertex arrays, face arrays)
    skipped = 0
    for cls in opts["include"]:
        for el in model.by_type(cls):
            if el.is_a() in opts["exclude"] or el.Representation is None:
                continue
            try:
                shape = ifcopenshell.geom.create_shape(settings, el)
            except Exception:  # noqa: BLE001 - IfcOpenShell raises plain RuntimeErrors for bad geometry
                skipped += 1
                continue
            verts = np.array(shape.geometry.verts, dtype=np.float64).reshape(-1, 3)
            faces = np.array(shape.geometry.faces, dtype=np.int64).reshape(-1, 3)
            if not len(faces):
                continue
            vs, fs = parts[el.is_a()]
            offset = sum(len(v) for v in vs)
            vs.append(verts)
            fs.append(faces + offset)

    if not parts:
        sys.exit("%s: no geometry for %s (try --list)" % (src, ", ".join(opts["include"])))
    scene = trimesh.Scene()
    tris = 0
    for cls, (vs, fs) in parts.items():
        mesh = trimesh.Trimesh(vertices=np.vstack(vs), faces=np.vstack(fs), process=False)
        tris += len(mesh.faces)
        scene.add_geometry(mesh, node_name=cls, geom_name=cls)
    scene.export(out)
    lo, hi = scene.bounds
    print("openflow3d: wrote %s: %d classes, %d triangles, %d elements skipped; size %.1f x %.1f x %.1f m (x y z, Z-up)"
          % (out, len(parts), tris, skipped, *(hi - lo)))


main()
