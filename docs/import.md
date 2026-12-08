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
| Lines, polylines (bulges included) and arcs on a conveyor layer (`conv`, `belt`, `roller` in the name) | Conveyor centre lines, **drawn in flow direction**. Pieces that touch end to start are joined. |
| Blocks (INSERT), circles, points or closed polylines on a station layer (`stat`, `pick`, `pack`, `work`) | Stations |
| Everything else | Ignored |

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
