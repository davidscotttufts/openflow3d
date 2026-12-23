# Stacker cranes, cube-grid storage and tugger trains

`openflow3d/equipment-extra` adds equipment that the core leaves out, each
checked against a textbook cycle-time formula:

- **stacker cranes** (`"stacker"`): a unit-load automated storage and retrieval
  system (AS/RS) with one crane per aisle.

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
