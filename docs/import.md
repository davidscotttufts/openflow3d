# Importing a layout

Start from the drawing you already have. `openflow3d import` turns a CAD plan
(ASCII DXF) or a simple JSON layout into a runnable scenario, which you then
refine: rates, process times, destinations, storage.

```sh
npx -p openflow3d@next openflow3d import plan.dxf -o plan.json
npx -p openflow3d@next openflow3d build plan.json -o plan.html
```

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
(regular expressions). Units come from the drawing's `$INSUNITS` (mm, cm, m,
in, ft); `--scale` overrides it (metres per drawing unit).

## How the flow is wired

- A conveyor ending at another's start continues onto it.
- A conveyor ending on the **side** of another merges there (the other is split
  at that point, so the merge is a real junction).
- A conveyor ending within 1.5 m of a station feeds it; a conveyor starting
  next to a station takes its output.
- A conveyor nothing feeds gets a source (`--rate`, per hour, default 120);
  ends that lead nowhere go to a sink, and a Throughput KPI is added.

Drawing y becomes world −z, so the plan view looks like the drawing.

## From code, or from any other format

```ts
import { dxfToLayout, layoutToScenario } from 'openflow3d';

const scenario = layoutToScenario(dxfToLayout(text), { processTime: 25 });
// or from your own data:
layoutToScenario({
  conveyors: [{ points: [[0, 0], [20, 0]] }, { points: [[10, 6], [10, 0]] }],
  stations: [{ at: [22, 0] }],
});
```

A `Layout` is the neutral form: conveyor polylines and station points in metres.
Write a small converter to it from any other source (a WMS export, a spreadsheet,
a layout tool's JSON) and the rest is the same.

Not imported yet: storage aisles, sorters and fleets. Add them to the scenario by
hand, or in code after `layoutToScenario`.

## From a planning tool's conveyor graph

Planning and CAD tools often export conveyors as loose pieces: in any order,
drawn in either direction, with small gaps where modules sit and stray stubs
from editing. `conveyorGraph` turns that into clean runs:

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
