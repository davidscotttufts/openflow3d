# Building import from IFC

`openflow3d/ifc` reads a building model in IFC, the open exchange format of
building design tools, and gives you two things:

1. **A plan of the building** in the coordinates of an imported
   [layout](import.md): walls, columns and racks as obstacles, doors (with dock
   doors marked), spaces as named zones, and storeys. You draw the conveyors
   and stations into it, and `buildingIssues` tells you where they clash with
   the building.
2. **A 3D backdrop**: the building's walls, columns, slabs, doors and racks as
   a few merged meshes, with shapes used many times kept once and placed many
   times, within a triangle budget. Add it to a `FlowView`, or write it as a
   `.glb`.

IFC2x3 and IFC4 files are read (the STEP text form, `.ifc`), in Node and in
a page. The entry point is experimental (v1.x): it may change in a minor
release, with a CHANGELOG note. It is not part of `openflow3d.js` or any page
bundle.

## Install

The IFC parsing and solid geometry come from **web-ifc**, an open-source
package (MPL-2.0) that openflow3d does not install for you: it is an optional
peer dependency, used only by this entry point.

```sh
npm install openflow3d web-ifc@0.0.79
```

Without it, `importIfc` and `openflow3d import-ifc` stop with an error that
says to install it (`IfcReaderMissingError`). Nothing else in openflow3d
needs it.

### Versions

openflow3d is tested with web-ifc **0.0.79** (`WEB_IFC_VERSION`), and that is
the version to install. The peer range is `>=0.0.79 <0.1.0` (`WEB_IFC_RANGE`),
so npm does not complain when your project already has a newer 0.0.x.
web-ifc is still at 0.0.x and its API changes between releases, so when it
is loaded openflow3d checks it before reading anything:

- **The version.** In Node it is read from the `package.json` of the
  web-ifc that was found; for a module passed as `webIfc` (in a page), from
  its `version` export if it has one, otherwise from web-ifc's own
  `GetVersion()` once it has started.
- **The functions it calls.** Each `IfcAPI` method openflow3d uses must be
  there and take at least the arguments openflow3d passes.

A version outside the range, or a missing method, stops with
`IfcReaderVersionError`. Its message names the version found, the tested
version 0.0.79 and the missing method, and the error has them as `found`,
`tested`, `range` and `missing`. A newer version in the range that has
every method is used, with one console warning per version
("… openflow3d is tested with 0.0.79"). The tested version itself is used
without a word.

```sh
npm install web-ifc@0.0.79              # the tested version (recommended)
npm install web-ifc@">=0.0.79 <0.1.0"   # any version openflow3d accepts
```

## From the command line

```sh
npx openflow3d import-ifc building.ifc -o layout.json --backdrop building.glb
# layout.json: IFC4, millimetres; 1 storey, 8 obstacles, 2 doors (1 dock door), 2 zones
# building.glb: 5 meshes, 164 triangles
```

`layout.json` is a [layout](import.md#from-code-or-from-any-other-format)
(`conveyors` and `stations`, empty) with a `building` beside it. Add your
conveyors and stations to it (or write them in code), then
`openflow3d import layout.json -o scenario.json` makes the scenario as for
any layout; it leaves `building` aside.

| Flag | What it does |
|---|---|
| `--backdrop file.glb` | Also write the building in 3D |
| `--max-triangles n` | The backdrop's triangle budget (default 1000000) |
| `--origin auto\|keep\|x,y,z` | Where the plan's origin is (see [Units, axes and origin](#units-axes-and-origin)) |
| `--max-mb n` | Refuse a larger file (default 300) |
| `--max-seconds s` | Stop a read that takes longer (default 300) |

The file is read in pieces, so it is not held twice in memory, and a long
read prints its progress on a terminal. The repository has a small invented
model to try: `examples/ifc/small-hall.ifc`.

## From code

```ts run
import { importIfc, buildingIssues } from 'openflow3d/ifc';
import { layoutToScenario } from 'openflow3d';

// A tiny invented model, in millimetres: one 400 mm column in a room 8 m x 5 m.
// In practice: importIfc(readFileSync('building.ifc')), or the bytes of a file the user picked.
const ifc = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('example.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0Ex0000000000000000001',$,'Example',$,$,$,$,(#7),#3);
#2=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#3=IFCUNITASSIGNMENT((#2));
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCAXIS2PLACEMENT3D(#4,$,$);
#6=IFCLOCALPLACEMENT($,#5);
#7=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#5,$);
#8=IFCBUILDINGSTOREY('0Ex0000000000000000002',$,'Ground floor',$,$,#6,$,$,.ELEMENT.,0.);
#9=IFCRELAGGREGATES('0Ex0000000000000000003',$,$,$,#1,(#8));
#10=IFCRELCONTAINEDINSPATIALSTRUCTURE('0Ex0000000000000000004',$,$,$,(#20),#8);
#11=IFCRELAGGREGATES('0Ex0000000000000000005',$,$,$,#8,(#30));
#12=IFCDIRECTION((0.,0.,1.));
#13=IFCCARTESIANPOINT((0.,0.));
#14=IFCAXIS2PLACEMENT2D(#13,$);
#20=IFCCOLUMN('0Ex0000000000000000006',$,'Column B4',$,$,#21,#25,$,$);
#21=IFCLOCALPLACEMENT(#6,#22);
#22=IFCAXIS2PLACEMENT3D(#23,$,$);
#23=IFCCARTESIANPOINT((4000.,2500.,0.));
#24=IFCRECTANGLEPROFILEDEF(.AREA.,$,#14,400.,400.);
#25=IFCPRODUCTDEFINITIONSHAPE($,$,(#26));
#26=IFCSHAPEREPRESENTATION(#7,'Body','SweptSolid',(#27));
#27=IFCEXTRUDEDAREASOLID(#24,#5,#12,6000.);
#30=IFCSPACE('0Ex0000000000000000007',$,'R1',$,$,#6,#31,'Packing',.ELEMENT.,.INTERNAL.,$);
#31=IFCPRODUCTDEFINITIONSHAPE($,$,(#32));
#32=IFCSHAPEREPRESENTATION(#7,'Body','SweptSolid',(#33));
#33=IFCEXTRUDEDAREASOLID(#34,#5,#12,4000.);
#34=IFCRECTANGLEPROFILEDEF(.AREA.,$,#35,8000.,5000.);
#35=IFCAXIS2PLACEMENT2D(#36,$);
#36=IFCCARTESIANPOINT((4000.,2500.));
ENDSEC;
END-ISO-10303-21;
`;

const { layout, backdrop, unit } = await importIfc(ifc);
const { building, ...plan } = layout;
console.log(unit.name); // millimetre: the plan is in metres all the same
const room = building.zones[0]!;
console.log(room.name, room.number, room.area); // Packing R1 40
const column = building.obstacles[0]!;
console.log(column.kind, column.outlines[0]); // column, its 0.4 m square around (4, 2.5)

// Draw a conveyor across the room, make the scenario, and check it against the building.
plan.conveyors.push({ points: [[0.5, 2.5], [7.5, 2.5]] });
const scenario = layoutToScenario(plan);
const issues = buildingIssues(scenario, building);
console.log(issues.map((i) => `${i.id}: ${i.message}`)); // conveyor1: runs through column "Column B4" ...
if (issues.length !== 1) throw new Error('expected the conveyor to hit the column');
console.log(backdrop!.meshes.length, backdrop!.triangles); // 1 mesh (the column), 12 triangles
```

`importIfc(source, options)` takes the file as text, a `Uint8Array`, an
`ArrayBuffer`, or a reader `{ size, read(offset, length) }` for a large file
read in pieces (the command line uses one over a file handle). It returns:

| Field | What it holds |
|---|---|
| `layout` | `{ conveyors: [], stations: [], building }` |
| `layout.building.storeys` | `{ id, name, elevation }`, lowest first |
| `layout.building.obstacles` | Walls, columns, racks, stairs and other things standing on the floor: `{ id, kind, name, storey, outlines, bottom, top }` |
| `layout.building.doors` | `{ id, name, storey, at, along, outward, width, height, sill, operation, type, dock, dockBy }` |
| `layout.building.zones` | The spaces: `{ id, name, number, storey, outline, area, floor, height }` |
| `layout.building.bounds` | The plan's extent, `{ min: [x, y], max: [x, y] }` |
| `backdrop` | The 3D meshes (unless `backdrop: false`) |
| `schema`, `unit`, `offset`, `georeference` | What the file is in, and where it was moved from |
| `counts`, `warnings` | What was read, and what was left out or guessed |

Every `id` is the element's IFC GlobalId. Design tools keep it when a model
is edited and exported again, so a re-import names the same wall the same
way.

### How the plan is made

- **Obstacles** are cut level with the floor, 1 m above each element's
  bottom (`cutHeight`): under door heads and above skirtings. A wall with a
  door in it comes out as two outlines either side of the door; an L-shaped
  wall keeps its L. A shape that cannot be cut cleanly (a mesh with gaps)
  becomes its convex hull, with a warning.
- Only what stands on the floor is an obstacle: something whose bottom is
  more than 0.5 m above its storey's floor (a light, a duct) is left out.
  Slabs, roofs, beams, doors and windows are not obstacles.
- **Racks** are furniture, proxies and similar elements whose name, object
  type or type name matches `rackNames` (default `/rack|shel(f|v)/i`).
- **Zones** are the IFC spaces, cut the same way: the room's real floor
  shape, not its box. `name` is the space's long name ("Packing"), `number`
  its short name ("R1"). A space with several floor parts keeps the largest,
  with a warning.
- **Doors**: `at` is the door's centre, `along` runs along its wall,
  `outward` points away from the building's rooms (or away from the middle
  of the building when it has none). Width and height are the IFC overall
  sizes when the file gives them, else the size of the door's shape.

### Dock doors

A door is marked `dock: true`, with `dockBy` saying why, when:

1. `'name'`: its name, object type, tag or type name matches
   `dockDoors.names` (default `/dock|loading|truck|lorry/i`);
2. `'operation'`: it is a rolling door (IFC operation `ROLLINGUP`) at least
   `dockDoors.rollingMinWidth` wide (default 2 m);
3. `'size'`: it is at least `dockDoors.minWidth` wide and
   `dockDoors.minHeight` high (defaults 2.4 m and 2.4 m).

These are rules of thumb (assumed sizes of a typical dock door, not a
standard): check the doors it finds, and change the rules for your site.

## Units, axes and origin

- **Units.** The file's length unit (millimetres, metres, feet, ...) is read
  from the project, and everything comes out in metres. `unit` says what the
  file was in.
- **Axes.** IFC is z up. The plan's [x, y] are the file's x and y, as a
  drawing's are in a [DXF import](import.md); heights (`elevation`, `bottom`,
  `top`, `sill`) are the file's z. The backdrop is y up like a `FlowView`,
  with the file's y as −z: the same turn `layoutToScenario` makes, so the
  backdrop lines up with a scenario made from the plan.
- **Origin.** Models placed in map coordinates are hundreds of kilometres
  from their origin. With `origin: 'auto'` (the default), a model more than
  10 km from the origin is moved so it starts near 0: its south-west corner,
  rounded down to the metre, becomes the origin. `offset` holds what was
  subtracted (file x, y, z in metres), so plan point (x, y) is file point
  (x + offset[0], y + offset[1]). `origin: 'keep'` keeps the file's
  coordinates; `origin: [x, y, z]` subtracts your own point.
- **Georeference.** When the file says where it is on the map,
  `georeference` holds it: an IFC4 map conversion (`eastings`, `northings`,
  `height`, `rotation` in degrees, `scale`, `crs`) and the site's
  `latitude`, `longitude` and `elevation`. It is reported, not applied.

## The backdrop

<!-- ts-prelude
import type { FlowView } from 'openflow3d/three';
declare const bytes: Uint8Array; // the IFC file
declare const view: FlowView;
declare const file: File;
-->

```ts
import * as THREE from 'three';
import { importIfc, backdropObject, backdropGlb } from 'openflow3d/ifc';

const { backdrop } = await importIfc(bytes, { backdropOptions: { maxTriangles: 300_000 } });
view.scene.add(backdropObject(backdrop!, THREE)); // a FlowView
// or: writeFileSync('building.glb', backdropGlb(backdrop!));
```

- Elements are merged into one mesh per kind and colour (the file's colours
  when it has them, else a plain colour per kind, or always with
  `plainColours: true`).
- A shape used more than once (a column type, a rack) is kept once and
  placed many times (`instances`; `InstancedMesh` in three.js, shared meshes
  in the `.glb`). `instancing: false` merges them too.
- `kinds` picks what is drawn; the default is every kind but `roof`, so the
  inside can be seen from above.
- **Triangle budget.** Over `maxTriangles` (default 1000000, every copy
  counted), the most detailed shapes become boxes first; if that is not
  enough, the least important kinds are left out (other things, windows,
  doors, stairs, beams, racks, roofs, columns, slabs, walls last), smallest
  first. `boxed` and `dropped` count them, and a warning says so.

## Large files and limits

| Option | Default | What happens |
|---|---|---|
| `maxBytes` | 300 MiB | A larger file is refused before it is parsed |
| `maxElements` | 200000 | A model with more elements is refused before any shape is made |
| `maxSeconds` | 300 | The read stops with an error, checked between elements |

Each error names the limit and the option. Reading needs about 5 to 10 times
the file's size in memory (an assumed rule of thumb; it depends on the
model). If a model is too large, export a smaller part of it: one storey, or
without furniture and building services. Opening the file is one step that
web-ifc does not interrupt, so the time limit is checked after it.
`onProgress` is told how far the read has got.

Files that are not IFC text are refused with a message: a zipped model
(unzip it first), IFC-XML (export IFC text instead), or anything else.

## In a page

Load web-ifc yourself and pass it in, with the folder its `.wasm` files are
served from:

```ts
import * as WebIFC from 'web-ifc';
import { importIfc } from 'openflow3d/ifc';

const bytes = new Uint8Array(await file.arrayBuffer()); // a file the user picked
const result = await importIfc(bytes, { webIfc: WebIFC, wasmPath: '/wasm/' });
```

openflow3d does not import web-ifc by name in a page, so a bundler never
looks for it in pages that do not read IFC. web-ifc's single-threaded build
is used, which needs no cross-origin isolation.

## Exporting IFC from a design tool

Most building design (BIM) tools export IFC. In general terms:

- Use the tool's **IFC export** and pick **IFC4** (or IFC2x3 if that is all
  it offers), as a plain `.ifc` file, not zipped and not XML.
- Choose a **reference or coordination view** (the export setting for
  sharing a model with other trades). A design-transfer view also works but
  makes larger files.
- **Export spaces (rooms)**: often a separate tick box. Without them there
  are no zones.
- Export only what you need: one storey or the warehouse part, without
  furniture, building services and site terrain, keeps the file small.
  Racks are only imported if they are in the model.
- Give dock doors a type or name with "dock" or "loading" in it, or export
  door sizes, so they are found.
- Keep the **project base point** near the building if you can; if the
  model is placed in map coordinates, `origin: 'auto'` moves it near 0.

## What it does not do

- It does not make conveyors, stations or docks from the building: draw
  those yourself. `buildingIssues` then checks them against it.
- The layout editor does not draw the building yet.
- Curved walls are cut into straight pieces by web-ifc's triangulation; the
  outlines follow those pieces.
- Infrastructure (IFC4x3 roads, rails) is not read into the plan.
