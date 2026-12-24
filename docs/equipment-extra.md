# Stacker cranes, cube-grid storage and tugger trains

`openflow3d/equipment-extra` adds equipment that the core leaves out, each
checked against a textbook cycle-time formula:

- **stacker cranes** (`"stacker"`): a unit-load automated storage and retrieval
  system (AS/RS) with one crane per aisle;
- **cube-grid storage** (`"cubegrid"`): bins stacked in columns under a grid,
  with robots on top that dig for a bin and bring it to a port;
- **tugger trains** (`"tugger"`): milk-run trains of trailers on a fixed route,
  leaving their depot on a timetable or when full.

It is experimental (v1.x): names and options may change in a minor release,
with a CHANGELOG note. The scenario format is unchanged: the new node types are
additions that a scenario can list once the entry is loaded, and a scenario
without them runs exactly as before.

## Loading it

The node types live in their own entry, not in `openflow3d.js` or the core, so
pages that don't use them don't carry them. Importing the entry registers them
with the validator and the builder; importing `openflow3d/equipment-extra/three`
registers their 3D renderers with every view.

```ts run
import { runScenario } from 'openflow3d';
// Importing the entry registers its node types ("stacker" below).
import { StackerCrane, bozerWhite } from 'openflow3d/equipment-extra';

const { sim } = runScenario({
  version: 1,
  seed: 1,
  nodes: [
    { type: 'source', id: 'in', output: 'asrs', interval: { exp: 90 } },
    { type: 'stacker', id: 'asrs', position: [0, 0, 0], bays: 30, levels: 8, retrieveInterval: { exp: 90 }, output: 'out', fill: { share: 0.5 } },
    { type: 'sink', id: 'out' },
  ],
}, { duration: 7200 });
const crane = sim.node<StackerCrane>('asrs');
const { T, b } = crane.rackShape();
console.log(sim.metrics.count('asrs.retrieved'), sim.metrics.stat('asrs.cycle.dual').mean, bozerWhite(T, b, crane.handlingTime).dual);
```

The command line (`openflow3d validate`, `check`, `run`, `build`, `batch` and
`studio`, with their worker threads) and the MCP server load it themselves.
Without the entry, the validator says where the type comes from:
`nodes[2].type: "stacker" is in openflow3d/equipment-extra: import it before
validating or building`.

## Where it works

| Where | With these nodes |
|---|---|
| `openflow3d build` pages | Their own scripts: `scene-extra.js` (scene.js with the evidence panel and the equipment card, plus these builders and renderers), so a page may carry a proof (`--proof`) or equipment records; and `scene-extra-site.js` for a page that also has cameras (`--cameras`), a film (`--cinema`) or an operations file (`--operations`), with those pages' parts too. |
| Background worker (`WorkerTimeline`) and pooled runs (`ScenarioPool`) | The ready-made `openflow3d/standalone/worker-extra.js` does both jobs with these nodes registered (worker.js and live-worker.js stay as they were); `workerScriptFor(scenario, 'run' \| 'live')` from `openflow3d/worker` names the script a scenario needs. In your own worker script, import `openflow3d/equipment-extra` before `serveRuns()` or `serveLive()`. A `WorkerTimeline` carries the crane's carriage, the robots and the trains to the drawn nodes (through the kind's `live`, `NodeKindLive`), so they move as in the main thread's own run; the main thread must import the entry (and `/three`) too. The plain workers name `worker-extra.js` when given such a scenario. |
| The layout editor (`openflow3d/editor`, `openflow3d-editor.js`) | `registerPaletteKind(...EXTRA_PALETTE_KINDS)` adds the crane, cube storage and tugger train to the palette (on a page, loading `openflow3d-equipment-extra.js` does it); see [the editor](editor.md#more-equipment-in-the-palette). |
| A page with the `openflow3d.js` global (and `openflow3d-tools.js`) | Load `openflow3d-equipment-extra.js` (about 14 KiB gzipped) after `openflow3d.js`: it registers the three node types, with their checks, and their renderers with the global's library, so `OpenFlow3D.buildScenario`, `runScenario`, `FlowView` and the tools take them, with the same results as the npm package. Its classes (`StackerCrane`, `CubeGrid`, `TuggerTrain`, `bozerWhite`, `tuggerLoad`) are on `OpenFlow3DExtra`. Without it, building such a scenario names the script to add. |
| `openflow3d batch` and `openflow3d studio` | Run them in their worker threads like any other node. |
| Capacity curves on workers (`openflow3d capacity --workers`, `plan-capacity --workers`) | The command line uses `openflow3d/network/worker-extra`, the capacity-curve worker with these nodes registered; give it to `curveWorkers` in your own code when a scenario has them. |
| MCP `scenario_schema` | `{ "file": "scenario-extra" }` gives `schema/scenario-extra-v1.json` with the server's descriptions. |
| MCP `show_scenario`, the hosted viewer (view.js), the MCP Apps view (mcp-app.js) and the OpenWOP viewer | Not drawn: these nodes take about 10.5 KiB, and those scripts have about 10–12 KiB left of their budgets, too little for them and later fixes. They refuse such a scenario with a message naming `openflow3d/equipment-extra` and `openflow3d build` (or `build_scene_page`); `show_scenario` gives no link and says so in `linkProblem`. |
| Energy (`openflow3d/energy`) | Each crane, robot and train is metered with figures of its own (`EXTRA_ENERGY_FIGURES`, `EXTRA_ENERGY_PRESETS`; sources in [defaults](defaults.md)), reported under `other` with `extraKind` (see [energy](energy.md), "Extra kinds"). |
| In-page assistant (`openflow3d/assistant`) | Its `scenario_schema` tool includes the three node types once `openflow3d/equipment-extra` is imported (it registers their schemas with `registerNodeSchema`). |
| Not yet | The in-page assistant's `scenario_schema` on a page without a bundler: `openflow3d-equipment-extra.js` carries no JSON Schemas, to stay small. |

The JSON Schema with these nodes is `schema/scenario-extra-v1.json` (the core
schema, `schema/scenario-v1.json`, is unchanged). Point a scenario's `$schema`
at it for editor completion. Examples are in `examples/equipment-extra/`.

## Stacker crane

```json
{ "type": "stacker", "id": "asrs", "position": [0, 0, 0], "bays": 30, "levels": 8,
  "pdHeight": 0.8, "travelSpeed": 3, "liftSpeed": 1, "handlingTime": 5,
  "assignment": "random", "retrieveInterval": { "exp": 90 }, "output": "outfeed",
  "fill": { "share": 0.5 } }
```

One crane serves one aisle with single-deep racks on both sides:
`2 × bays × levels` locations. The aisle runs along local +x from `position`,
where the pickup/drop-off (P/D) station stands at the aisle end: loads sent to
the stacker wait at its input (local x = −1.2, z = −0.7), and retrieved loads
wait at its output (z = +0.7) for `output`. Bay `i` is `(i + ½)·bayPitch` from
the P/D station and level `j` is `(j + ½)·levelHeight` above it.

- **Travel.** The crane travels and lifts at the same time, each axis at its
  own constant speed (`travelSpeed`, `liftSpeed`), so a move takes the longer
  of the two axis times (Chebyshev travel). Picking up or setting down a load
  takes `handlingTime`. Acceleration is not modelled: the formulas below assume
  constant speeds too.
- **Cycles.** A single-command cycle stores one load (pick at P/D, travel, set
  down, travel back) or retrieves one. A dual-command cycle stores one load and
  retrieves another on the same trip: P/D → storage location → retrieval
  location → P/D. With `dual: true` (the default) the crane makes a dual cycle
  whenever a load waits to be stored and a retrieval waits to be served; with
  `dual: false` stores and retrievals that both wait take turns. Between
  cycles the crane waits at the P/D station.
- **Retrievals.** `retrieveInterval` draws the time between retrieval requests;
  a request takes a stored load at random (or by class, below). Code can call
  `requestRetrieval()`. A request waits while there is no stock, or while the
  P/D output is full (`outputCapacity`, default 2).
- **Storage assignment.** `"random"` (default) picks an open location at random;
  `"closest"` picks the open location the crane reaches soonest (one-way time);
  `"class"` ranks locations by that time and gives classes A and B the first
  `classShares` of them (default 20% and 30%), C the rest. A load's class is its
  `data.class` ("A", "B", anything else is C); when its zone is full it goes to
  the next zone out. With `"class"`, retrievals ask for class A, B and C loads in
  the shares `classDemand` (default 70%, 20%, 10%), and `fill` stocks the three
  classes in the proportions of `classShares`.
- **Figures.** Statistics `<id>.cycle.single`, `<id>.cycle.dual` (seconds from
  the start of a cycle to the crane back at the P/D station) and `<id>.wait`
  (request to retrieved); counters `<id>.stored`, `<id>.retrieved`; utilisation
  `<id>/crane/0`. A failure of `<id>` or `<id>/crane/0` lets the crane finish its
  cycle and then stops it.
- **Sanity checks.** `openflow3d check` warns ("requests waiting") when
  retrieval requests pile up by the end of the run, and ("connected") when the
  track feeding the crane ends more than 3 m from its P/D input or its output
  track starts more than 3 m from its P/D output.

### Checked against Bozer and White

For a rack with randomised storage and the P/D station at the lower corner,
Bozer and White derived the expected cycle times of a crane that travels and
lifts at once. With `T` the longer of the time to travel the full rack length
(`bays × bayPitch / travelSpeed`) and the full rack height
(`levels × levelHeight / liftSpeed`), and `b ≤ 1` the shorter over the longer
(the shape factor), and `h` the handling time:

- single command: `E[SC] = T(1 + b²/3) + 2h`
- dual command: `E[DC] = (T/30)(40 + 15b² − b³) + 4h`

`crane.rackShape()` gives `T` and `b`, and `bozerWhite(T, b, h)` the two means.
The formulas treat the rack as continuous; the crane's locations are bay and
level centres, whose exact means (computed by enumerating every location, and
every pair for dual commands) are within 0.5% of the formulas for the racks
tested. `test/equipment-extra-stacker.test.ts` runs a saturated crane (a store
and a retrieval asked for every 20 s, a 40 × 10 rack half full, `T` = 18.7 s,
`b` = 0.80, `h` = 5 s) for 200,000 s and checks:

| Cycle | Bozer–White | Simulated mean | Cycles | Standard error |
|---|---|---|---|---|
| Single command | 32.68 s | 32.56 s | 6,142 | 0.11 s |
| Dual command | 50.59 s | 50.46 s | 3,962 | 0.12 s |
| Single, `b` = 1, `h` = 3 s (30 × 12 rack) | 26.00 s | 26.05 s | 5,757 | 0.09 s |

The tolerance is three standard errors of the simulated mean (a 0.3% chance of
a false alarm for a correct model) around the exact mean of the discrete rack,
plus the gap between that mean and the formula. A crane that travelled then
lifted (adding the axis times instead of taking the longer) fails all three.
Closest-open and class-based storage are checked to shorten the mean cycle by
more than 10% against random storage on the same rack.

Source: Y. A. Bozer and J. A. White, "Travel-time models for automated
storage/retrieval systems", *IIE Transactions* 16(4), 1984, pp. 329–338; also
in J. A. Tompkins et al., *Facilities Planning*, Wiley.

### 3D

`stackerRenderer` draws the racks (uprights and beams in the theme's storage
colours), floor and top rails, the P/D conveyors and the crane: a travelling
base with two masts and a carriage that lifts between them. Pallets are drawn
as loads where they are. Everything is procedural; there are no model slots yet
(a `node:<id>` model replaces the whole crane, as for any node).

## Cube-grid storage

```json
{ "type": "cubegrid", "id": "grid", "position": [0, 0, 0], "columns": 12, "rows": 8,
  "depth": 8, "robots": 6, "speed": 3, "handleTime": 4, "fill": 0.85, "zipf": 1,
  "requestInterval": { "exp": 20 },
  "ports": [{ "at": [-1, 2], "pickTime": { "uniform": [10, 20] }, "output": "pack1" }] }
```

Bins stand in `columns × rows` stacks of up to `depth` bins under a grid; the
grid's corner is at `position`, columns run along local +x and rows along +z,
`cellSize` apart. `fill` of the places hold bins at the start (below 1: robots
need room to dig), dealt to the stacks in turn and shuffled. Robots drive on the
grid top at `speed`, along x and then along z, and each takes `handleTime` to
lift a bin out of a stack or lower one onto a stack or into a port. Robots do
not block each other on the grid (a stack is reserved while a robot digs in it,
or puts a bin on it); that is a simplification.

- **Requests.** `requestInterval` draws the time between requests for a bin (or
  code calls `request()`). When a robot is free and a port has room, the robot
  nearest the bin sets off for a bin drawn by popularity: bin `i` (from 0) is
  asked for in proportion to `1 / (i + 1)^zipf`, so `zipf: 0` asks for every bin
  alike.
- **Digging.** At the stack, the robot lifts each bin above the one it wants
  onto the lowest neighbouring stack with room (one cell away while there is
  room), and comes back: per bin dug out, a lift, a lower and two short drives.
  Then it lifts its bin, drives to the port and lowers it in. The bins dug out
  stay where they were put.
- **Ports.** Each port stands in a cell just outside the grid (`at`: column −1
  or `columns`, or row −1 or `rows`) and holds `capacity` bins (default 2). A
  robot sets off only when a port has a place for its bin, so robots never queue
  at a port. A person picks from one bin at a time (`pickTime`, default 20 s) and
  sends an `"item"` load to `output` if there is one; a robot then lifts the bin
  out and puts it back on top of a stack: a random one with room (`placement:
  "random"`, the default) or the one with room nearest the port (`"port"`).
  Putting bins back on top is what keeps popular bins shallow.
- **Figures.** Statistics `<id>.dig` (bins dug out per fetch), `<id>.stack` (the
  height of that stack), `<id>.cycle` (seconds from a robot setting off to its bin
  in the port), `<id>.travel` (the driving in that) and `<id>.wait` (request to
  bin in the port); counters `<id>.delivered`, `<id>.returned`, `<id>.picks`;
  utilisation `<id>/robot/<i>`, or `<id>` for all robots together. A failure of
  `<id>/robot/<i>` lets that robot finish its task, then stops it; a failure of
  `<id>` stops them all.
- **Sanity checks.** `requests waiting` warns when bin requests pile up by the
  end of the run.

### The model it is checked against

With random placement and every bin as popular as any other, the bin asked for
is equally likely to be any bin, so given its stack of height `h` it is equally
likely to be at any of the `h` places in it. The bins above it are then 0 to
`h − 1` with equal chance:

- expected bins dug out, from a stack of height `h`: `E[k | h] = (h − 1)/2`; with
  every stack full (`h = N`), `(N − 1)/2`.

A fetch handles `2k + 2` bins (lift and lower each one dug out, lift the bin,
lower it into the port), so with handling time `t_h`:

- robot cycle `= travel + t_h × (2k + 2)`, where travel is the drive to the
  stack, two cells per bin dug out (there and back), and the drive to the port.

With `r` robots, throughput rises about in proportion while robots are the
limit, then flattens at what the ports allow: a port place is held from the
moment a robot sets off for it until the picked bin is lifted out, at least a
cycle, a pick and a lift, so `P` ports of `c` places serve at most
`P × c × 3600 / (E[cycle] + E[pick] + t_h)` bins an hour.

`test/equipment-extra-cubegrid.test.ts` checks these on a 10 × 8 grid, 85% full,
asked for a bin every second (far more than it can serve) for 40,000 s, with two
ports of two places and 10 s picks:

| Depth `N` | Bins dug out (simulated) | `(h̄ − 1)/2` | Mean stack `h̄` | Fetches | Standard error |
|---|---|---|---|---|---|
| 4 | 1.349 | 1.359 | 3.72 | 2,320 | 0.029 |
| 8 | 3.243 | 3.197 | 7.39 | 1,579 | 0.072 |
| 12 | 5.079 | 5.000 | 11.00 | 1,200 | 0.128 |

Each is within three standard errors (of both means together), and short of
`(N − 1)/2` by about half the room left on top of the stacks. The mean robot
cycle equals the mean travel plus `t_h × (2 × mean dug out + 2)` to 10⁻⁶ s, and
travel exceeds the two cells per bin dug out. Throughput with 1, 2, 4, 8 and 16
robots is 72, 142, 251, 271 and 273 bins an hour: twice as much with two robots
as with one, then flat from 8 robots, within 2% of the port bound (278 an hour).
With popular bins (`zipf: 1`), the mean dug out falls by more than 15% under
either placement, because a bin goes back on top. A model that dug from the
bottom of the stack, or put bins back at the bottom, fails these tests.

### 3D

`cubeGridRenderer` draws the frame (posts at the cell corners, rails on top), a
pick station at each port and the robots, each a body with a lid, moving on the
rails. Bins are drawn as loads in their stacks, on robots and in ports.

## Tugger trains

```json
{ "type": "tugger", "id": "milkrun", "route": [[0, 0], [60, 0], [60, 40], [0, 40]],
  "speed": 1.5, "trains": 1, "trailers": 3, "trailerCapacity": 4, "dwell": 30,
  "departure": "timetable", "interval": 600, "returnTo": "empties",
  "stops": [{ "id": "line1", "at": 1, "output": "use1", "pickInterval": { "exp": 400 } },
            { "id": "line2", "at": 2, "output": "use2" }] }
```

A tug pulling `trailers` trailers of `trailerCapacity` loads each runs a closed
`route` of `[x, z]` floor points at `speed`; the first point is the depot and the
route closes back to it. Each stop stands at a route point (`at`, 1 or more) and
every train stands at every stop for `dwell` seconds, whether it has anything for
it or not: that is what makes it a milk run. Trains on the same route don't block
each other (a simplification).

- **Loads in.** Loads handed to the node (from a conveyor ending at the depot,
  say) wait at the depot (up to `depotCapacity`) and board the train that will
  leave next. A load goes to the stop named by its `data.stop`, else the stop
  whose `output` is its `dest`, else one drawn by the stops' `share`.
- **Departures.** `departure: "timetable"` sends a train every `interval` seconds
  from `interval` on, loaded or not; if no train is back, the departure is late
  (`<id>.late`) and the next train back leaves at once. `"full"` sends a train
  once its trailers are full, or `interval` seconds after its first load boards.
  Trains at the depot leave in the order they came back.
- **At a stop.** The train drops the loads for the stop (they go to its `output`,
  or leave the model), then picks up what waits there to go back:
  `pickInterval` makes a load (an empty, say) wait at the stop every so often, up
  to `pickCapacity`. Loads picked up go to `returnTo` at the depot, or leave the
  model there.
- **Figures.** Statistics `<id>.cycle` (depot to depot), `<id>.leadTime` (handed
  in to dropped), `<id>.depotWait` (handed in to aboard), `<id>.ride` (aboard to
  off) and `<id>.load` (loads aboard on leaving); counters `<id>.departures`,
  `<id>.late`, `<id>.delivered`, `<id>.picked`, `<id>.returned`; utilisation
  `<id>/train/<i>` (away from the depot), or `<id>`. `meanAboard()` is the
  time-average of loads aboard. A failure of `<id>/train/<i>` lets the train finish
  its round, then keeps it at the depot.
- **Sanity checks.** `connected` checks that a conveyor feeding the node ends
  within 3 m of the depot and that each stop's output track starts within 3 m of
  its stop (and `returnTo` of the depot); `requests waiting` warns when loads pile
  up at the depot.

### The relations it is checked against

These are the usual relations milk-run sizing works from: the round time and
capacity follow from the route, the lead time from a fixed timetable met by
random arrivals, and the last is Little's law (Little, J. D. C. (1961), "A proof
for the queuing formula L = λW", *Operations Research* 9(3), 383–387). With route
length `L`, speed `v`, `n` stops and dwell `d`:

- **Round time** `C = L / v + n × d`.
- **Capacity.** A train carries `Q = trailers × trailerCapacity`. On a timetable
  with interval `I` and `N` trains, a train leaves every `max(I, C / N)` seconds,
  so at most `Q × 3600 / max(I, C / N)` loads an hour are delivered; leaving when
  full with one train, `Q × 3600 / C`.
- **Lead time.** On a timetable with loads arriving at random and every load
  leaving on the next train, a load waits `I / 2` on average for its departure,
  then rides `s_k / v + (k − 1) × d` to stop `k`, `s_k` metres along the route. So
  `E[lead] = I / 2 + Σ p_k (s_k / v + (k − 1) d)`, with `p_k` the share for stop `k`.
- **Little's law over the route.** The mean number of loads aboard equals the
  loads carried per second times the mean time aboard.

`test/equipment-extra-tugger.test.ts` checks these on a 200 m loop (legs of 60,
40, 60 and 40 m) at 1.5 m/s with three stops at 60, 100 and 160 m, 30 s dwell and
three trailers of four:

| Check | Expected | Simulated | Sample | Tolerance |
|---|---|---|---|---|
| Round time | 223.333 s | 223.333 s, every round (min = max) | 166 rounds | 10⁻⁶ s (deterministic) |
| Lead time, `I` = 600 s, a load every 150 s on average | 401.11 s | 398.24 s | 2,699 loads | 3 standard errors (3.47 s each) |
| Little's law, one train on a timetable | 6.633 aboard | 6.639 | 100,000 s | 1% |
| Little's law, two trains, `I` = 300 s | 4.201 | 4.201 | 100,000 s | 1% |
| Little's law, leaving when full | 4.032 | 4.032 | 100,000 s | 1% |
| Little's law, with loads picked up at two stops | 7.733 | 7.738 | 100,000 s | 1% |
| Capacity, `I` = 600 s | 72.0 /h | 71.7 /h | 50,000 s, saturated | within 2% below |
| Capacity, two trains, `I` = 120 s | 360.0 /h | 358.8 /h | 50,000 s | within 2% below |
| Capacity, one train, `I` = 120 s < `C` (late) | 193.4 /h | 193.0 /h | 50,000 s | within 2% below |
| Capacity, three trains, `I` = 60 s < `C / 3` | 580.3 /h | 578.7 /h | 50,000 s | within 2% below |
| Capacity, leaving when full | 193.4 /h | 193.5 /h | 50,000 s | within 2% |

A model that skipped the dwell, cut the way back to the depot, left off the
timetable, dropped loads at the wrong stop, or ignored a late departure fails
these tests.

### 3D

`tuggerRenderer` paints the route on the floor, lays a pad at the depot and at
each stop, and draws each train: a tug with a cab and its trailers, each trailer
following the route behind the one in front. Loads ride on the trailers two
abreast, and wait beside the depot and the stops.
