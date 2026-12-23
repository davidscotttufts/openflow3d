# Stacker cranes, cube-grid storage and tugger trains

`openflow3d/equipment-extra` adds equipment that the core leaves out, each
checked against a textbook cycle-time formula:

- **stacker cranes** (`"stacker"`): a unit-load automated storage and retrieval
  system (AS/RS) with one crane per aisle;
- **cube-grid storage** (`"cubegrid"`): bins stacked in columns under a grid,
  with robots on top that dig for a bin and bring it to a port.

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

The command line (`openflow3d validate`, `check`, `run`, `build`) and the MCP
server load it themselves. `openflow3d build` gives a page with such nodes its
own script, `scene-extra.js` (scene.js plus these builders and renderers); a
page that also carries a proof, equipment records, cameras, a film or an
operations file is refused for now. Without the entry, the validator says where
the type comes from: `nodes[2].type: "stacker" is in
openflow3d/equipment-extra: import it before validating or building`.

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
