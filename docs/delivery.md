# Delivery routes: rehandles in a multi-stop load

`openflow3d/delivery` checks a multi-stop delivery load plan and unloads it
stop by stop. A truck carries pallets of mixed cases. At each stop, the cases
for that stop come off. Any case for a later stop that sits on top of them
has to be moved off and put back. That is a **rehandle**. Load planners judge
a plan by how many rehandles it causes: fewer means a faster, safer round.

It reports, per stop, per pallet and per compartment:

- cases unloaded and rehandled;
- fill (case volume over pallet capacity) before and after the stop;
- running totals;
- spread (pallets holding the stop's cases) and pallets touched;
- optionally, pallets moved out of the way at a door, and a time per stop.

It also checks that every case comes off exactly once, and `checkDelivery`
counts everything again in a separate, simpler way. The module is
experimental (v1.x): it may change in a minor release, with a CHANGELOG note.
It is not part of `openflow3d.js` or any page bundle.

## Quick start

```ts run
import { simulateDelivery, improveLoadPlan, type LoadPlan } from 'openflow3d/delivery';

// One pallet, a column of three cases. Bottom up: stop S1, S2, S3, which is the wrong way round.
const size: [number, number, number] = [0.4, 0.3, 0.25];
const plan: LoadPlan = {
  stops: ['S1', 'S2', 'S3'],
  pallets: [{ id: 'P1', size: [1.2, 0.8], maxHeight: 1.8 }],
  cases: [
    { id: 'a', size, position: [0, 0, 0], pallet: 'P1', order: 'o1', stop: 'S1' },
    { id: 'b', size, position: [0, 0, 0.25], pallet: 'P1', order: 'o2', stop: 'S2' },
    { id: 'c', size, position: [0, 0, 0.5], pallet: 'P1', order: 'o3', stop: 'S3' },
  ],
  trailer: { compartments: [{ id: 'ambient', rows: [['P1']] }] },
};

const r = simulateDelivery(plan, { timing: { handle: 8, rehandle: 20 } });
for (const s of r.stops) console.log(s.stop, s.unloaded, 'unloaded,', s.rehandled, 'rehandled,', s.time, 's');
// S1: b and c come off and go back (2). S2: c (1). S3: nothing.
if (r.totals.rehandled !== 3 || !r.conservation.ok) throw new Error('unexpected result');

// The heuristic restacks the column the right way round.
const better = improveLoadPlan(plan);
console.log('rehandles', better.before.rehandled, '→', better.after.rehandled);
if (better.after.rehandled !== 0) throw new Error('unexpected improvement');
```

From the command line, with the invented example
[plan.json](cookbook/delivery/plan.json) (3 compartments, 10 pallets,
504 cases, 6 stops; [plan.csv](cookbook/delivery/plan.csv) is the same plan):

```sh
npx openflow3d deliver docs/cookbook/delivery/plan.json
npx openflow3d deliver docs/cookbook/delivery/plan.csv --access --handle 6 --rehandle 15 --pallet-move 60
npx openflow3d deliver docs/cookbook/delivery/plan.json --improve -o better.json --csv stops.csv
npx openflow3d deliver docs/cookbook/delivery/plan.json --doors --timing
npx openflow3d deliver docs/cookbook/delivery/plan.json --rule rests-on --support-tolerance 0.02
```

```
Invented 6-stop delivery (seed 7): 6 stops, 10 pallets in 3 compartments (frozen, chilled, ambient), 504 cases; loaded fill 70.4%
  stop     unloaded  rehandled     spread  fill before → after  running rehandled
  stop-1         97         47          5        70.4% → 58.6%                 47
  stop-2         70         37          5        58.6% → 49.4%                 84
  ...
  total         504        117
```

`--json` prints the `simulateDelivery` result. `--csv out.csv` writes one row
per stop and pallet. The command exits 1 if the plan is invalid, the
conservation check fails, or the independent check finds a difference. The example files come from
[make-plan.mjs](cookbook/delivery/make-plan.mjs), a seeded script:
`node docs/cookbook/delivery/make-plan.mjs` writes them again, and
`--seed 3` prints another plan.

## What it measures

**The rehandle rule** (`blockingCases`). Whatever is above a case must come
off before it can. Case B is *above* case A when they are on the same
pallet, B's bottom is at or above A's top (less the tolerance), and their
footprints overlap seen from above. To unload the cases for a stop, every
case above them, directly or through other cases, whose stop is later, is
moved off and put back. Each such case counts as one rehandle at that stop.
Cases for the same stop in the pile are just unloaded. A case moved at two
stops counts twice.

`rule: 'rests-on'` (CLI `--rule rests-on`) counts only cases resting on one:
bottom at most the support tolerance above its top (`restsOn`, see "Layer
gaps" below), then the cases resting on those. It differs from the default when a case is held up by a taller
neighbour and hangs over a lower case without touching it.

The tolerance defaults to 1 mm (`tolerance: 0.001`, CLI `--tolerance`).

**Layer gaps** (`supportTolerance`, CLI `--support-tolerance`, default 5 mm).
Pallets are often built in layers: a layer goes at the height of its
tallest case, so it sits a few millimetres above the shorter cases under
it. A case is held up when the highest case top under any part of its
footprint (or the deck) is at most `supportTolerance` below its base. With
`rule: 'rests-on'`, a case rests on every case under its footprint whose top
is within that gap, the highest one included, so a case over a short case
still blocks it. The default rule, `'above'`, already counts cases over a
gap. This is separate from `tolerance`, which is the slack for faces that
touch: overlaps are refused whatever the support tolerance. For pallets
with gaps of up to 2 cm: `--support-tolerance 0.02`.

**The top-down overlap test** (`footprintOverlap`). Two footprints overlap
when they share more than the tolerance in both x and y. Cases side by side,
touching or a sliver apart, never block each other. A case across two below
is above both, so it blocks both.

**Access blockers** (off by default). To work on a pallet, it must be
reachable from a door. A pallet in the same lane, in a row nearer the door,
that still holds cases and has none for this stop, is taken out and put
back. Each counts once per stop in `palletMoves` (the ids are in
`movedPallets`). An emptied pallet no longer blocks.

- `access: true` or `'rear'` (CLI `--access`): one door at the back of the
  trailer. A pallet in any compartment nearer the back can block.
- `access: 'doors'` (CLI `--doors`): each compartment has its own door at its
  back end. Only pallets in the same compartment and lane block.

**Spread and pallets touched.** `spread` is the number of pallets holding the
stop's cases. `palletsTouched` adds the pallets moved out of the way. Each
stop's `pallets` rows give cases unloaded and rehandled per pallet.

**Fill** is the cases' volume over footprint × `maxHeight`, for a pallet, a
compartment or the whole trailer.

**Timing** (optional). `timing` gives each stop a time in seconds, its
parts (`timeParts`), and an ordered list of `events` for an animation:
park, open the door(s), shift blocking pallets out, on each pallet move the
blockers off, pick the stop's cases and put the blockers back, shift the
pallets back in, carry the cases in hand-truck trips, close the door(s).
Each event has `t0` and `t1`; the last ends at the stop's `time`.

| Field | Seconds for |
|---|---|
| `park` | arriving and parking |
| `door` | opening and closing one door: the rear door, or each compartment's door used, with `access: 'doors'` |
| `handle` | taking one case off for the stop |
| `rehandle` | moving one blocking case off and back |
| `palletMove` | taking one blocking pallet out and back (with `access`) |
| `trips` | `{ cases, kg, distance, speed, drop }`: hand-truck trips of at most `cases` cases and `kg` kilograms (with case `weight`s; a heavier case goes alone), walking `distance` m each way at `speed` m/s, plus `drop` seconds at the door |

Each time is a number or a distribution from `Dist` (for example
`{ triangular: [5, 8, 15] }`), drawn from a generator seeded by `seed`, so
the same plan and seed give the same times. A part left out takes no time.
`DEFAULT_DELIVERY_TIMING` (CLI `--timing`) fills every part with invented,
round figures (park 120 s, a door 20 s, 5 s a case, 10 s a rehandle, 45 s a
pallet, trips of up to 8 cases and 120 kg over 20 m at 1 m/s plus 15 s).
They are a starting point, not measurements: replace them with your own.
`--handle`, `--rehandle` and `--pallet-move` set those three.

**Conservation.** The unload logs each case it takes off, then
`deliveryConservation` checks the log: every case unloaded exactly once, at
its own stop, the stop totals equal the plan, and nothing left on board.
The result's `conservation.ok` says whether it held. A plan that would
unload a case twice (a stop listed twice, a pallet placed twice) or never (an
unknown stop, a pallet with no place in the trailer) is refused by the
validator before the unload.

**Independent check** (`checkDelivery(plan, result, options)`). Counts each
stop again with plain pairwise loops, not the support graph the unload uses:
unloaded and rehandled ids, pallets moved, spread, touched, running totals,
totals and conservation. It returns `{ ok, mismatches }`, each mismatch
naming the field. The CLI runs it every time and exits 1 if it fails.

**Pallet build** (`buildPallets`, `buildOrder`). Each pallet's cases in the
order to build it, bottom up: a case comes after every case it rests on.
Each pallet also has its volume, capacity, fill and height.

## The load plan (JSON)

Distances are metres. On a pallet, x runs along its length, y along its
width and z up from the deck (z = 0).

```json
{
  "version": 1,
  "name": "Tuesday round",
  "stops": ["S1", "S2", "S3"],
  "pallets": [
    { "id": "P1", "size": [1.2, 0.8], "maxHeight": 1.6, "compartment": "chilled" }
  ],
  "cases": [
    { "id": "c1", "size": [0.4, 0.3, 0.25], "position": [0, 0, 0], "rotated": false,
      "pallet": "P1", "order": "o-17", "stop": "S2" }
  ],
  "trailer": {
    "compartments": [
      { "id": "frozen", "rows": [["P4", "P5"]] },
      { "id": "chilled", "rows": [["P1", "P2"], ["P3", null]] }
    ]
  }
}
```

| Field | Meaning |
|---|---|
| `stops` | Stop ids in delivery order. |
| `pallets[].size` | Footprint `[length, width]`. |
| `pallets[].maxHeight` | Highest point a case may reach above the deck. |
| `pallets[].compartment` | Optional. If given, the pallet must stand in that trailer compartment. |
| `cases[].size` | `[length, width, height]`. |
| `cases[].position` | The case's lowest corner `[x, y, z]` on its pallet. |
| `cases[].rotated` | Optional. Turned 90° about the vertical: length runs along y. |
| `cases[].weight` | Optional. kg; used for the hand-truck limit. |
| `cases[].order`, `.stop` | The order it belongs to and the stop it goes to. |
| `trailer.compartments` | Front (nose) to back (door). Each has `rows`, front to back; each row lists pallet ids side by side, lane 0 first, with `null` for an empty place. |

`validateLoadPlan(plan)` returns every problem with its path, such as
`cases[12].position: case "c13" floats: its base at z 0.5 is 0.02 m above
the highest support under it (z 0.48), more than supportTolerance 0.005 m`.
It checks:

- duplicate ids (cases, pallets, stops, compartments);
- unknown stops, pallets and compartments, with a suggestion for a typo;
- cases that overlap, stick out of the pallet or above `maxHeight`, or float
  (the highest support under them more than `supportTolerance` below);
- every pallet has exactly one place in the trailer, in its own compartment.

The tolerance for touching faces defaults to 1 mm (`{ tolerance: 0.001 }`)
and the support gap to 5 mm (`{ supportTolerance: 0.005 }`).
`assertLoadPlan` throws a `LoadPlanError` with the same list.

## The load plan (CSV)

`loadPlanFromCsv(text)` reads one row per case. A header names the columns,
in any order (case-insensitive). The pallet's size and place, and the stop's
place in the sequence, repeat on each row and must agree.

| Column | Required | Meaning |
|---|---|---|
| `case` | yes | Case id. |
| `order` | yes | Order id. |
| `stop` | yes | Stop id. |
| `stop_seq` | yes | The stop's place in the sequence, 1 = first. |
| `pallet` | yes | Pallet id. |
| `pallet_length`, `pallet_width`, `pallet_max_height` | yes | The pallet, m. |
| `length`, `width`, `height` | yes | The case, m. |
| `x`, `y`, `z` | yes | The case's lowest corner on the pallet, m. |
| `rotated` | no | `1`/`true` if turned 90°; default `0`. |
| `weight` | no | The case's mass, kg. |
| `compartment` | no | Default `main`. |
| `row`, `lane` | no | The pallet's floor place: row 1 is the nose, counted over the whole trailer; lane 1 is the first. Without them, pallets stand one per row in the order they first appear. |

Errors name the line and column (`CSV line 7, column z: "" is not a
number`). The CLI adds the line to validation errors too:
`cases[5] (line 7).position: ...`. A row cannot end in an empty place, so
trailing `null`s of the JSON form are dropped.

## Improving a plan (a heuristic)

`improveLoadPlan(plan)` tries two greedy steps and reports the counts before
and after. It is a heuristic, not an optimiser.

1. **Restack.** On each pallet, cases of the same size and turn trade places
   so the latest stops take the lowest places. The geometry does not change,
   so the plan stays valid. A pallet is changed only if its rehandles go down.
2. **Trailer.** Swap two floor places (or a pallet and an empty place) within
   a compartment whenever that lowers the pallet moves counted with
   `access`. Pallets needed early end up nearer the door. Repeated until no
   swap helps (at most `passes`, default 20).

On the example: rehandles 117 → 28, pallet moves 13 → 7. The input plan is
not changed; `result.plan` is a new plan.

## 3D

`deliveryObjects(plan, THREE)` builds three.js objects: each pallet a deck,
each case a box coloured by its stop, laid out front to back as in the
trailer. three.js is passed in, so the module does not import it and the CLI
runs without it. `highlight` steps through the stops:

```ts
import * as THREE from 'three';
import { deliveryObjects, simulateDelivery } from 'openflow3d/delivery';

const load = deliveryObjects(plan, THREE);
scene.add(load.group);
const result = simulateDelivery(plan);
let gone: string[] = [];
function showStop(k: number) {
  const s = result.stops[k]!;
  load.highlight({ hidden: gone, unloading: s.unloadedIds, moved: s.rehandledIds });
  gone = [...gone, ...s.unloadedIds];
}
```

Cases being unloaded glow; rehandled cases turn red; earlier stops' cases are
hidden. `load.cases` maps case ids to meshes (each mesh's `userData` holds
its stop, order and pallet). `load.dispose()` frees the geometry and
materials. The standard scene page does not show load plans: it would grow
the page bundles, which are at their size limits.

## Limits

- Cases are boxes, axis-aligned on their pallet (`rotated` turns them 90°).
  No other angles, no crushing, no weight limits.
- A rehandled case goes back where it was. Real crews may put it somewhere
  better; the count is the planner's measure, not a crew's plan.
- Access counts whole pallets in a lane from a rear door. Side doors,
  double-deck trailers and pallets pulled out sideways are not modelled.
- Cases on top of a case are lifted off together; a case on two others
  counts once per stop, however many it blocks.
- The improvement heuristic only swaps identical cases and floor places. It
  does not repack pallets or move cases between pallets.
- Up to 200,000 cases, 5,000 per pallet (the overlap check is quadratic per pallet).
