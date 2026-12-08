"""STEP / IGES (SolidWorks, Inventor, Creo, NX, Fusion exports) to GLB, with CadQuery.

    pip install cadquery            # Apache-2.0; brings OpenCascade (OCP)
    python step_to_glb.py <in.step|stp|iges|igs> <out.glb> [--tolerance 2] [--angular 0.3] [--min-part 20]

CAD solids have no triangles: they are tessellated here. --tolerance is the
largest distance (in the file's units, usually mm) between the true surface
and the triangles: bigger = fewer triangles. 1-5 mm suits equipment seen from
a few metres; the default, 2, keeps a conveyor module in the tens of
thousands of triangles. --min-part drops solids whose bounding box is smaller
than that (mm): screws, nuts and washers are most of a raw STEP's triangles.

STEP is millimetres and Z-up by convention. The GLB is written in the file's
units and axes, unchanged: follow with
    openflow3d models add <slot> out.glb --models models.json --units mm --up z
(which writes scale, up and offset into models.json), or bake the fix into
the file with
    node normalize.mjs out.glb -o fixed.glb --units mm --up z --forward auto Then decimate or make LODs with
`npx -y gltfpack -i fixed.glb -o web.glb -cc -si 0.5`.
"""
import os
import sys


def parse(argv):
    opts = {"tolerance": 2.0, "angular": 0.3, "min_part": 0.0}
    files = []
    i = 0
    while i < len(argv):
        a = argv[i]
        if a in ("--tolerance", "--angular", "--min-part"):
            i += 1
            opts[a[2:].replace("-", "_")] = float(argv[i])
        elif a.startswith("--"):
            sys.exit("unknown option %s\n%s" % (a, __doc__))
        else:
            files.append(a)
        i += 1
    if len(files) != 2:
        sys.exit(__doc__)
    return files[0], files[1], opts


def main():
    src, out, opts = parse(sys.argv[1:])
    if not os.path.exists(src):
        sys.exit("%s does not exist" % src)
    try:
        import cadquery as cq
        from OCP.BRepMesh import BRepMesh_IncrementalMesh
        from OCP.RWGltf import RWGltf_CafWriter
        from OCP.TCollection import TCollection_AsciiString, TCollection_ExtendedString
        from OCP.TColStd import TColStd_IndexedDataMapOfStringString
        from OCP.Message import Message_ProgressRange
        from OCP.TDocStd import TDocStd_Document
        from OCP.XCAFDoc import XCAFDoc_DocumentTool
    except ImportError as e:
        sys.exit("CadQuery is not installed (%s): pip install cadquery. Or use FreeCAD: see the port-3d-models skill." % e)

    ext = os.path.splitext(src)[1].lower()
    if ext in (".step", ".stp"):
        shape = cq.importers.importStep(src).val()
    elif ext in (".iges", ".igs"):
        from OCP.IGESControl import IGESControl_Reader
        reader = IGESControl_Reader()
        if reader.ReadFile(src) != 1:
            sys.exit("%s: could not read the IGES file" % src)
        reader.TransferRoots()
        shape = cq.Shape.cast(reader.OneShape())
    else:
        sys.exit("%s: expected .step, .stp, .iges or .igs" % src)

    solids = shape.Solids() or [shape]
    kept = []
    dropped = 0
    for s in solids:
        bb = s.BoundingBox()
        if opts["min_part"] and max(bb.xlen, bb.ylen, bb.zlen) < opts["min_part"]:
            dropped += 1
            continue
        kept.append(s)
    if not kept:
        sys.exit("%s: every solid is smaller than --min-part" % src)

    compound = cq.Compound.makeCompound(kept)
    BRepMesh_IncrementalMesh(compound.wrapped, opts["tolerance"], False, opts["angular"], True)

    # One XCAF document with the compound, written by OpenCascade's glTF writer in
    # file units and axes (no conversion: models.json or normalize.mjs does that, visibly).
    doc = TDocStd_Document(TCollection_ExtendedString("XmlOcaf"))
    tool = XCAFDoc_DocumentTool.ShapeTool_s(doc.Main())
    tool.AddShape(compound.wrapped, False)
    writer = RWGltf_CafWriter(TCollection_AsciiString(out), True)
    if not writer.Perform(doc, TColStd_IndexedDataMapOfStringString(), Message_ProgressRange()):
        sys.exit("writing %s failed" % out)

    bb = compound.BoundingBox()
    print("openflow3d: wrote %s: %d solids kept, %d dropped (< %g), size %.1f x %.1f x %.1f file units (x y z)"
          % (out, len(kept), dropped, opts["min_part"], bb.xlen, bb.ylen, bb.zlen))


main()
