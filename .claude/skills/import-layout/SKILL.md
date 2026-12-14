---
name: import-layout
description: Turn a CAD plan (DXF, DWG, or a layout exported from a planning tool) into a runnable openflow3d scenario and 3D page. Use when someone has a drawing or plan of a conveyor system, warehouse or plant and wants it simulated - choosing layers and scale, converting DWG or binary DXF, running `openflow3d import`, fixing the result, validating it and building the page.
---

# Import a layout from CAD

The importer reads **ASCII DXF** only: conveyor centre lines (LINE, LWPOLYLINE, R12 POLYLINE, ARC) on conveyor
layers and stations (INSERT blocks, CIRCLE, POINT, closed polylines) on station layers. Everything else is
ignored. Read [docs/import.md](../../../docs/import.md) for the wiring rules. The helper scripts below run in a
clone after `npm run build`, or in a project with `openflow3d` installed.

## 1. Get an ASCII DXF

Look at the first bytes: `head -c 6 plan.dwg` prints `AC10xx` for a DWG.

| You have | Do |
|---|---|
| ASCII DXF | Go on |
| DWG | Convert. **ODA File Converter** (free, Windows/macOS/Linux; CLI: `ODAFileConverter <in-dir> <out-dir> ACAD2018 DXF 0 1 "*.DWG"`, output type `DXF`, not `DXB`) or **LibreDWG** (GPL, `dwg2dxf -o plan.dxf plan.dwg`; partial support for the newest DWG versions). Or in the CAD tool: Save As → DXF |
| Binary DXF | Save again as ASCII DXF (any version from R12), or run it through ODA File Converter with output type DXF |
| PDF or image of a plan | No importer. Trace it in CAD, or write the neutral `Layout` JSON by hand (step 4b), using a known dimension for scale |
| A planning tool's conveyor export (pieces in any order or direction) | Use `conveyorGraph` in code ("From a planning tool's conveyor graph" in docs/import.md) |

## 2. Look at the layers and units

```sh
node bin/openflow3d.mjs import plan.dxf --list-layers
```

It lists every layer with its entity counts by type and which pattern picks it (conveyors:
`conv|belt|roller`; stations: `stat|pick|pack|work`, case-insensitive). Choose:

- `--conveyor-layer "regex"`: the layer(s) holding conveyor **centre lines**. Not the side frames, rollers or
  hatching: if a layer has many short parallel lines, it is detail, not centre lines.
- `--station-layer "regex"`: the layer with station blocks or circles (optional).
- `--scale m-per-unit`: only if `$INSUNITS` is missing or wrong (mm drawings: `0.001`).

Anchor regexes to avoid surprises (`"^(CONV|A-CONV-.*)$"`), and add the same flags to `--list-layers` until the
right layers show as conveyors and stations.

The CLI does not print the units or the drawing's size. When `$INSUNITS` may be missing or wrong, also run
`node .claude/skills/import-layout/scripts/dxf-layers.mjs plan.dxf`: it adds the units (`$INSUNITS`), the extent in drawing
units (and in metres when it looks implausible), a suggested `--scale`, a suggested `--conveyor-layer` when nothing matches, and the
conversion commands when the file is a DWG or a binary DXF.

## 3. Import

```sh
node bin/openflow3d.mjs import plan.dxf -o plan.json --conveyor-layer "^CONV" --station-layer "^PICK" --process 30 --rate 120
```

(Use openflow3d 1.0.0-rc.6 or later, `npx openflow3d@next`, or a clone of `main`: the npm `latest` tag, 1.0.0-rc.2, has an older `import`, without `--list-layers` or stable ids.) It lists the layers on stderr, prints the number of
conveyors, stations and sources, and exits 1 when a layer pattern matches nothing, no conveyor is found, or the
scenario does not validate.

Things the importer decides that you must check:

- **Flow direction** comes from how each line was drawn (start → end). A reversed line shows up as a
  source in the middle of the system or a sink at an infeed. Fix it in the drawing, or reverse the
  points of that track in the JSON.
- **Every unfed conveyor gets a source at `--rate` (default 120/h)** and every station gets `--process`
  seconds (default 30). Two feeds into one station then offer twice what it can do. Set real rates and
  times before quoting any number.
- **Ids** are stable by default (`--ids stable`: `conveyor-<handle>`, `station-<handle>`, from the DXF's entity
  handles), so re-importing an edited drawing keeps `node:<id>` models, KPIs and failures attached. Keep that
  default; `--ids index` gives the old `conveyor1`, `station1` numbering, which changes when the drawing does.
- Everything is placed at 0.8 m height, flat. Arcs become short straight pieces.
- Not imported: storage aisles, sorters, fleets, docks, inclines. Add them to the JSON by hand (see the
  build-scenario skill, the patterns in [docs/cookbook/](../../../docs/cookbook/README.md) and
  `node bin/openflow3d.mjs schema`).

## 4. Refine the scenario

a. Edit `plan.json`: real `rate`/`interval` on sources, `processTime` and `capacity` on stations, load sizes
   (`load: { kind, length, width, height }`), destinations (`dest`) where loads must choose, and KPIs
   (`{ "name": "Throughput / h", "rate": "<sink>.consumed" }`, `{ "name": "...", "utilisation": "<station>" }`).

b. No DXF at all? Write a `Layout` and convert it in code (metres; drawing y becomes world -z):

```js
import { layoutToScenario } from 'openflow3d';
const scenario = layoutToScenario({ conveyors: [{ points: [[0, 0], [20, 0]] }], stations: [{ at: [22, 0] }] }, { processTime: 25, rate: 100 });
```

## 5. Validate (all must pass before reporting results)

```sh
node bin/openflow3d.mjs validate plan.json --strict
node bin/openflow3d.mjs check plan.json
```

`check` must say `pass`. Fix `fail` lines first (unreachable routes, conservation); then `warn` lines:
"overloaded" or dropped arrivals usually mean the default rates overload a station; "stations used" means
nothing routes to it; "connected" means a station sits more than 3 m from the end of the track feeding it.
Hand-check each station: offered rate (per hour) × process time (s) / 3600 / capacity must be below 1.

## 6. Build the page and look at it

```sh
node bin/openflow3d.mjs build plan.json -o plan.html --plan --bottlenecks
node .claude/skills/build-scenario/scripts/snapshot.mjs plan.json -o plan.png --plan
```

Read `plan.png` and compare it with the drawing: same shape (not mirrored: drawing y is world -z, so the
plan view matches the drawing), stations beside their conveyors, no stray pieces. Then report the
counts, the checks and the page path to the user, and list the defaults you replaced and any you kept.
