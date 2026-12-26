# Importing a layout

Start from the drawing you already have. `openflow3d import` turns a CAD plan
(ASCII DXF) or a simple JSON layout into a runnable scenario, which you then
refine: rates, process times, destinations, storage.

```sh
npx openflow3d import plan.dxf -o plan.json
npx openflow3d build plan.json -o plan.html
```

This page describes `import` as of openflow3d 1.3.0, on npm (`openflow3d@latest`). Versions before 1.0.0-rc.6 have no
`import`, or an older one without `--list-layers` and stable ids. `--version` says which you have;
a clone of GitHub `main` adds "(source checkout)" to it. Changes since 1.3.0 are under "Unreleased" in
the [CHANGELOG](../CHANGELOG.md).

## What it reads

| In the drawing | Becomes |
|---|---|
| Lines, polylines (LWPOLYLINE and R12 POLYLINE/VERTEX, bulges included) and arcs on a conveyor layer (`conv`, `belt`, `roller` in the name) | Conveyor centre lines, **drawn in flow direction**. Pieces that touch end to start are joined. DXF stores every arc counter-clockwise, so an arc takes its direction from the pieces it joins: a clockwise bend joins up too. |
| Blocks (INSERT), circles, points or closed polylines on a station layer (`stat`, `pick`, `pack`, `work`) | Stations |
| Everything else | Ignored |

Only ASCII DXF is read. A binary DXF or a DWG file is refused with a message
saying so: save the drawing as ASCII DXF first. `openflow3d import` exits with
an error (and lists the problems) when the scenario it wrote does not validate.

Layer patterns can be changed with `--conveyor-layer` and `--station-layer`
(regular expressions, case-insensitive). Units come from the drawing's
`$INSUNITS` (mm, cm, m, in, ft); `--scale` overrides it (metres per drawing unit,
from 0.000001 to 10000). A drawing with no units (no `$INSUNITS`, 0 "unitless",
or another code) is read as metres with a warning: give `--scale 0.001` if it is
in millimetres. A scenario keeps every coordinate and segment length within
±100 km (`SCENARIO_LIMITS.maxExtent`), so a drawing far off scale fails
validation instead of running on a conveyor hundreds of kilometres long. An ARC with a
radius that is not above 0 is skipped with a warning.

Every import lists the drawing's layers on stderr, with entity counts and the
pattern each one matches; `--list-layers` prints just that table. When a layer
pattern you gave matches no layer, or no conveyor line is found, the import
stops (exit 1) and shows the layers, so you can pick the right ones:

```sh
npx openflow3d import plan.dxf --list-layers
#   A-EQPM-CONV     12  10 LINE, 2 ARC
#   A-EQPM-STN       3  3 INSERT
#   A-WALL          40  40 LINE
npx openflow3d import plan.dxf -o plan.json --conveyor-layer 'eqpm-conv' --station-layer 'eqpm-stn'
```

### Ids that survive re-imports

The command line gives every conveyor and station an id from the drawing's
entity **handle** (`conveyor-2F`, `station-4A`): for a conveyor joined from
several pieces, the handle of its first piece in flow direction. CAD programs
keep an entity's handle when it is moved or edited, so re-importing an edited
drawing keeps the ids of everything that is still there, and `node:<id>`
models, KPIs and failures that name them keep working. A drawing saved
without handles (some R12 exports) gets `conveyor-<hash>` from the layer and
the geometry instead: unchanged elements keep their ids, moved ones get new
ones. `--ids index` numbers them in order (`conveyor1`, `station1`), as before;
in code, `dxfToLayout(text, { stableIds: true })` gives the stable ids and
`dxfLayers(text)` the layer table.

After importing, run `openflow3d check plan.json`: it runs the scenario and
reports overloaded stations (the defaults, 120 an hour per feed and 30 s per
station, may be more than a station can take), arrivals turned away and loads
that cannot reach their destination.

## How the flow is wired

- A conveyor ending at another's start continues onto it. "At" means within
  0.5 m (`snap` in code): the import then moves the end onto that start, so
  loads don't jump a gap.
- A conveyor ending on the **side** of another merges there (the other is split
  at that point, so the merge is a real junction; each piece gets its own id,
  `<id>b`, then `<id>b2`…).
- A conveyor ending where two or more start feeds them all, and so does a
  conveyor that another starts on the side of (it is split there). The import
  warns: loads with no destination all take the first (the same line carrying
  on, else the nearest, else the first drawn). Give loads destinations, or a
  `router` in code, to share them out.
- A conveyor ending within 1.5 m of a station feeds the nearest one; the
  conveyor starting nearest a station (within 1.5 m) takes its output. Of two
  as near, the first drawn wins.
- A conveyor nothing feeds gets a source (`--rate`, per hour, default 120, at
  most 1000000, `SCENARIO_LIMITS.maxRate`), and so does the first drawn
  conveyor of a loop that only feeds itself, such as a loop with a spur;
  ends that lead nowhere go to a sink, and a Throughput KPI is added.
- A closed conveyor (a closed polyline, or pieces that join back to their
  start) is a loop: it feeds itself, after any conveyor that starts at the
  seam. With no way off it (no spur, no station), the import warns, also when
  a conveyor merging into it has split it into pieces (the warning names them),
  and when it runs through a station whose output leads back into it.
- A station that no conveyor ends at gets a warning: nothing reaches it.
- Lines of zero length, polylines with no points and conveyors whose points
  all coincide are skipped with a warning; so are entities (stations too) whose
  coordinates are not numbers, with a count at the end. If what is left is not a valid
  scenario (or nothing is left), `import` exits 1.

Drawing y becomes world −z, so the plan view looks like the drawing.

## From code, or from any other format

```ts run
import { dxfToLayout, layoutToScenario, validateScenario } from 'openflow3d';

// From a drawing: layoutToScenario(dxfToLayout(text), { processTime: 25 }), with the DXF file's text.
// Or from your own data: a conveyor, a second one joining it, and a station at the end.
const scenario = layoutToScenario({
  conveyors: [{ points: [[0, 0], [20, 0]] }, { points: [[10, 6], [10, 0]] }],
  stations: [{ at: [21, 0] }],
}, { processTime: 25 });
console.log(scenario.nodes.map((n) => `${n.type} ${n.id}`).join(', '));
// track conveyor1, source conveyor1-in, track conveyor1b, track conveyor2, source conveyor2-in, station station1, sink sink
console.log(validateScenario(scenario)); // []
```

A `Layout` is the neutral form: conveyor polylines and station points in metres, each `[x, y]`
(`stations` may be left out). Both functions take `onWarning` to hear about what
was skipped, and `onCodedWarning` the same with a code (see [warning codes](#warning-codes)).
Write a small converter to it from any other source (a WMS export, a spreadsheet,
a layout tool's JSON) and the rest is the same.

In a page without a bundler, load `openflow3d-tools.js` after `openflow3d.js`
(see [embedding](embedding.md#without-a-bundler)):

```html
<script src="openflow3d.js"></script>
<script src="openflow3d-tools.js"></script>
<script>
  const scenario = OpenFlow3D.layoutToScenario(OpenFlow3D.dxfToLayout(dxfText));
  console.log(OpenFlow3D.staticChecks(scenario));
</script>
```

### Choosing layers, and what the import made of a drawing

By default a layer's name decides what it is: `conveyorLayer` (default
`/conv|belt|roller/i`) and `stationLayer` (default `/stat|pick|pack|work/i`).
A page where a person ticks layers passes `layers`, a map of exact layer names
to `'conveyor'`, `'station'` or `'none'`. A layer named there is taken as
given, ahead of the patterns; the others still go by the patterns (map them to
`'none'` to leave them out). `dxfLayers(text)` lists the names to offer.
`onReport` is told once, at the end, what came of the drawing: entities read,
pieces drawn and the conveyors they were joined into (`piecesPerConveyor`,
`joined`), stations, entities skipped, what each layer was taken as, and every
warning.

<!-- ts-prelude
declare const text: string; // the DXF file's contents
-->

```ts
import { dxfLayers, dxfToLayout, type DxfImportReport } from 'openflow3d';

console.log(dxfLayers(text).map((l) => `${l.name}: ${l.entities}`));
let report: DxfImportReport | undefined;
const layout = dxfToLayout(text, {
  layers: { 'BAND 1': 'conveyor', 'BAND 2': 'conveyor', BENCHES: 'station', WALLS: 'none' },
  stableIds: true,
  onReport: (r) => (report = r),
});
console.log(`${report!.pieces} drawn pieces became ${report!.conveyors} conveyors; ${report!.skipped} skipped`);
```

### Binary DXF and DWG

`dxfToLayout`, `dxfLayers` and `parseDxf` read ASCII DXF. A binary DXF or a
DWG (which starts with `AC10`, then the version) throws a `DxfFormatError`
whose `code` is `'DXF_BINARY'` or `'DWG_UNSUPPORTED'` and whose message says to
save the drawing as ASCII DXF ([other formats](#from-other-cad-formats) has
converters). `checkDxfSignature(file)` throws the same error from the file's
first bytes (a `Uint8Array` or `ArrayBuffer`) or its text, so an upload can be
refused before it is decoded:

<!-- ts-prelude
declare const bytes: Uint8Array; // the uploaded file
-->

```ts
import { checkDxfSignature, DxfFormatError } from 'openflow3d';

try {
  checkDxfSignature(bytes);
} catch (e) {
  if (e instanceof DxfFormatError) console.log(e.code); // 'DXF_BINARY' or 'DWG_UNSUPPORTED': show your own sentence
  else throw e;
}
```

### Warning codes

`onWarning` gets the English sentence. `onCodedWarning`, an option of both
`dxfToLayout` and `layoutToScenario`, gets the same warning as
`{ code, message, params }` (`ImportWarning`), so a host can translate it,
group it or point at the entity. Codes are stable within 1.x; new ones may be added.
Entity warnings from `dxfToLayout` carry the entity's `type`, `layer` and, when
it has one, `handle` in `params`, with the values listed here:

| Code | From | When | Other params |
|---|---|---|---|
| `DXF_NO_UNITS` | `dxfToLayout` | No usable `$INSUNITS` and no `scale`: read as metres | `insunits` (the value, or `'missing'`) |
| `DXF_NOT_NUMBERS` | `dxfToLayout` | An entity with coordinates that are not numbers, skipped | |
| `DXF_NOT_NUMBERS_COUNT` | `dxfToLayout` | At the end: how many entities `DXF_NOT_NUMBERS` skipped | `count` |
| `DXF_TOO_FEW_POINTS` | `dxfToLayout` | A conveyor piece with fewer than two points, skipped | `points` |
| `DXF_ZERO_LENGTH` | `dxfToLayout` | A conveyor piece whose points coincide, skipped | `points` |
| `DXF_BAD_RADIUS` | `dxfToLayout` | An arc with radius ≤ 0, skipped | `radius` |
| `DXF_TILTED` | `dxfToLayout` | Drawn on a tilted plane, projected onto the plan (kept) | `extrusion` (three numbers as text, 3 decimals) |
| `DXF_EMPTY_POLYLINE` | `dxfToLayout` | A station polyline with no points, skipped | |
| `LAYOUT_TOO_FEW_POINTS` | `layoutToScenario` | A conveyor with fewer than two points, left out | `id`, `points` |
| `LAYOUT_ZERO_LENGTH` | `layoutToScenario` | A conveyor of zero length, left out | `id`, `points` |
| `LAYOUT_SHARED_END` | `layoutToScenario` | A conveyor ends where several start; loads with no destination take the first | `id`, `next` (ids, the one taken first) |
| `LAYOUT_CLOSED_LOOP` | `layoutToScenario` | Conveyors that form a loop with no way off | `ids` |
| `LAYOUT_STATION_UNREACHED` | `layoutToScenario` | No conveyor ends at a station | `id` |

Not imported yet: storage aisles, sorters and fleets. Add them to the scenario by
hand, or in code after `layoutToScenario`.

## From a building model (IFC)

A building model in IFC gives the building to lay out in, rather than the
conveyors: `openflow3d import-ifc building.ifc -o layout.json` writes a layout
with the walls, columns, racks, doors (dock doors marked), rooms and storeys
beside it, and `--backdrop building.glb` the building in 3D. See
[building import from IFC](ifc.md).

## From an OpenUSD layout

A layout in OpenUSD (`.usda`, or a `.usdz` package with a text root layer)
gives the hall and anything tagged for openflow3d: `openflow3d import-usd
hall.usda -o layout.json` writes a layout with walls, columns and racks as
obstacles and the scenario nodes its prims carry beside it, `--backdrop
hall.glb` its static meshes in 3D, and, for a stage written by `openflow3d usd
--embed-scenario`, `--scenario s.json` the scenario itself. Binary `.usdc` is
refused with the `usdcat` command that converts it. Experimental; see
[importing an OpenUSD layout](usd-webgpu.md#importing-an-openusd-layout).

## From other CAD formats

openflow3d reads ASCII DXF (plans), IFC (buildings) and USDA/USDZ (3D
layouts). Other formats go through one of those first, with common open tools:

| You have | Convert to | With |
|---|---|---|
| DWG | DXF | LibreDWG: `dwg2dxf -o plan.dxf plan.dwg` (the newest DWG versions are only partly supported), or the drawing tool's own Save As, ASCII DXF |
| Binary DXF | ASCII DXF | The drawing tool's Save As, ASCII DXF |
| STEP, IGES (a mechanical model) | IFC or DXF | FreeCAD: open the file, select the parts, then File, Export as IFC (a building) or DXF (a plan) |
| JT | STEP, then as above | Export STEP from the tool that wrote it: open-source JT readers are incomplete |
| OBJ, glTF, FBX, STL (meshes) | USDA | Blender: File, Import, then File, Export, Universal Scene Description, as `.usda` (set metres and the up axis there) |
| USDC, or a USDZ with a binary layer | USDA | OpenUSD's `usdcat in.usdc -o out.usda`, or `usdcat --flatten in.usdz -o out.usda` |
| IFC you want as meshes elsewhere | OBJ, glTF | IfcOpenShell's `IfcConvert building.ifc building.glb` |
| A planning tool's conveyor export (CSV, JSON) | `GraphSegment`s | A small adapter and `conveyorGraph` (below) |

Check what came through with `openflow3d import --list-layers` (DXF), the
counts `import-ifc` and `import-usd` print, and the backdrop in a page. Scale
is the usual surprise: a DXF without `$INSUNITS` is read as metres (give
`--scale`), and a USD stage without `metersPerUnit` as centimetres, USD's own
default.

## From a planning tool's conveyor graph

Planning and CAD tools often export conveyors as loose pieces: in any order,
drawn in either direction, with small gaps where modules sit and stray stubs
from editing. `conveyorGraph` turns that into clean runs:

<!-- ts-prelude
declare const pieces: { x1: number; h1: number; z1: number; x2: number; h2: number; z2: number; type: string; width: number }[]; // rows of your own export
declare const entries: { x: number; h: number; z: number }[];
-->

```ts
import { conveyorGraph, graphToScenario } from 'openflow3d';

const graph = conveyorGraph({
  segments: pieces.map((p) => ({ a: [p.x1, p.h1, p.z1], b: [p.x2, p.h2, p.z2], kind: p.type, width: p.width })),
  markers: entries.map((e) => ({ at: [e.x, e.h, e.z], role: 'start' })),
});
const scenario = graphToScenario(graph);
```

- Ends within 5 cm (and 10 cm in height) are one node; a run is a chain between
  junctions; closed loops are kept.
- Direction: a piece's known `flow` decides its run; then start/end markers;
  then the way most of its pieces were drawn.
- Repairs: dead ends within 1 m of a run start are joined (and dead starts to a
  run end); stubs under 1.6 m that lead or come from nowhere are pruned; cycles
  under 6 m are cut where a run has another way out; corners turning more than
  10° are rounded (radius up to 1 m, what fits), so loads follow them.
- Arcs (`arc: { cx, cz, sweep }`) and inclines (different end heights) are kept.
- All thresholds are options. `stats` reports nodes, joins, pruned runs and
  rounded corners, for checking an import.

On a 2,000-node planning export this gives a few hundred runs in well under a
second; a small adapter maps the tool's own fields (heights, piece types, flow
flags) to `GraphSegment`s.
