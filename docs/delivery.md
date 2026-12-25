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
- optionally, stacking rules: pallet height and weight, support under each
  case, weight resting on each case, no-stack cases; when loaded and after
  each stop (see "Stacking rules").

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
| `cases[].weight` | Optional. kg; used for the hand-truck limit and the stacking check. |
| `cases[].maxLoad`, `.noStackOnTop`, `.keepUpright` | Optional. For the stacking check (see "Stacking rules"). |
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
| `max_load` | no | Most kg that may rest on the case. |
| `keep_upright`, `no_stack_on_top` | no | `1`/`true` or `0`/`false`; default `0`. |
| `compartment` | no | Default `main`. |
| `row`, `lane` | no | The pallet's floor place: row 1 is the nose, counted over the whole trailer; lane 1 is the first. Without them, pallets stand one per row in the order they first appear. |

Errors name the line and column (`CSV line 7, column z: "" is not a
number`). The CLI adds the line to validation errors too:
`cases[5] (line 7).position: ...`. A row cannot end in an empty place, so
trailing `null`s of the JSON form are dropped.

## Stacking rules

`checkStacking(plan, rules)` checks how a load is stacked: how tall and how
heavy each pallet is, how much of each case's base is held up, and how much
weight rests on each case. It returns every breach as a finding with its
figures. It is pure and deterministic, and it does not change any other
result: `simulateDelivery` only checks stacking when given `stacking` rules.

**Case properties** (all optional, in the JSON and the CSV):

| JSON | CSV | Meaning |
|---|---|---|
| `weight` | `weight` | The case's mass, kg. A case without one counts as 0 kg (`unweighed` says how many). |
| `maxLoad` | `max_load` | Most kilograms that may rest on the case, from everything above it. No limit when left out. |
| `noStackOnTop` | `no_stack_on_top` | Nothing may rest on the case. |
| `keepUpright` | `keep_upright` | This side up. The plan only turns cases about the vertical (`rotated`), which keeps every case upright, so this is checked to be true or false and recorded, nothing more. |

**Rules** (a separate object, or a JSON file for the CLI's `--rules`). The
plan-wide limits apply to every pallet; `pallets` replaces them, field by
field, for single pallets:

```json
{ "maxHeight": 1.3, "maxWeight": 400, "supportFraction": 0.6,
  "pallets": { "F1": { "maxHeight": 1.2 } } }
```

| Field | Meaning |
|---|---|
| `maxHeight` | Highest a case's top may be above the deck (z = 0), m. The pallet's own `maxHeight` is still enforced by the plan check; this is a lower limit, such as a dock's. |
| `maxWeight` | Most kilograms of cases on the pallet. The cases' weights only: subtract the pallet's own mass from a gross limit. |
| `supportFraction` | Least share of each case's base, 0 to 1, that must rest on cases below or on the deck. Default 0.6; 0 only checks that something is under it. |
| `tolerance`, `supportTolerance` | As for the plan check (default 1 mm and 5 mm). With `simulateDelivery`, the unload's own are used unless these are given. |

**Findings** (`code`, `pallet`, `case` for the per-case ones, the measured
`value`, the `limit` and a `message`):

| Code | When |
|---|---|
| `too-tall` | The pallet's highest case top is above `maxHeight` (more than `tolerance`). Value in m. |
| `too-heavy` | Its cases weigh more than `maxWeight`. Value in kg. |
| `overloaded` | The weight resting on a case is more than its `maxLoad`. Value in kg. |
| `poorly-supported` | Less than `supportFraction` of a case's base is held up, or nothing is. Value a share. |
| `on-no-stack` | A case rests on a `noStackOnTop` case. Value: the kilograms it puts on it (limit 0); `on` lists the cases. |

**Support.** A case rests on the cases under its footprint whose tops are at
most `supportTolerance` below its base (`restsOn`, as for "Layer gaps"). Its
support is the area of those contacts (their union) over its base area; a
case on the deck has support 1.

**Weight on a case** (`load`). Each case passes its own weight, plus the
load on it, down to the cases it rests on, shared in proportion to the
contact areas. A case standing partly on the deck gives the deck the share
of its base that is not on cases. This is worked from the top of the pallet
down, so a case's load is the weight of everything above it that reaches it
through the cases in between. It is a static share by area: no friction,
no stiffness, no tipping; a case on two others of different heights within
the support gap shares its weight as if both touched it.

**Stop by stop.** With `simulateDelivery(plan, { stacking: rules })`, the
result has the loaded plan's report as `stacking`, and each stop a
`stacking` summary of what is still on board after its unload (`ok`,
`findings`, and `appeared`: the findings that were not there before the
stop). Rehandled cases go back where they were. After a stop, cases left
hanging are assumed to settle straight down onto what is under them: bottom
up, a case whose highest support (a case top under its footprint, or the
deck) is more than `supportTolerance` below its base drops onto it, keeping
x and y. The check reports the settled pile. A case still held up keeps its
place, so a case that rested half on a case taken off at the stop, and half
on one still there, stays put and may be `poorly-supported`. Settling is for
this check only: the rehandle counts, fills and every other figure use the
plan as it is.

**Independent check.** `recheckStacking(plan, report, rules)` works every
case's load, support and rests-on list out again, and the findings: plain
pairwise `restsOn` loops rather than the support graph, each case's weight
pushed down every path of supports on its own, and support as the sum of the
contact areas. It returns `{ ok, mismatches }`. The CLI runs it with
`--rules` and exits 1 if it fails. Findings themselves do not change the
exit code unless `--strict` is given: then any stacking finding, when loaded
or after a stop, exits 1. The stop-by-stop second count used in the tests
settles the cases with the same small helper as the check.

A worked example, invented: one pallet of drinks and snacks for three stops.

```ts run
// simulateDelivery and LoadPlan are imported in the quick start above.
import { checkStacking, recheckStacking, type CaseSpec } from 'openflow3d/delivery';

const sz: [number, number, number] = [0.4, 0.3, 0.25];
const at = (id: string, sku: string, stop: string, x: number, y: number, z: number, more: Partial<CaseSpec>): CaseSpec => ({ id, size: sz, position: [x, y, z], pallet: 'P1', order: `${stop}: ${sku}`, stop, ...more });
const cans = { weight: 8.6 }; // Case B 24×0.33 L
const water = { weight: 6.5 }; // Case A 12×0.5 L
const load: LoadPlan = {
  stops: ['S1', 'S2', 'S3'],
  pallets: [{ id: 'P1', size: [1.2, 0.8], maxHeight: 1.8 }],
  cases: [
    at('b1', 'Case B 24×0.33 L', 'S3', 0, 0, 0, cans),
    at('b2', 'Case B 24×0.33 L', 'S3', 0.4, 0, 0, cans),
    at('d', 'Case B 24×0.33 L', 'S1', 0.8, 0, 0, cans),
    at('c', 'Case C 20×40 g crisps', 'S2', 0, 0.3, 0, { weight: 2, noStackOnTop: true }),
    at('g', 'Case D 6×0.75 L glass', 'S2', 0.2, 0, 0.25, { weight: 9, maxLoad: 10, keepUpright: true }), // half on b1, half on b2
    at('a', 'Case A 12×0.5 L', 'S2', 0.6, 0, 0.25, water), // half on b2, half on d
    at('w3', 'Case A 12×0.5 L', 'S1', 0, 0.3, 0.25, water), // on the crisps
    at('w', 'Case A 12×0.5 L', 'S1', 0.2, 0, 0.5, water), // on g
    at('w4', 'Case A 12×0.5 L', 'S1', 0.2, 0, 0.75, water), // on w
  ],
  trailer: { compartments: [{ id: 'main', rows: [['P1']] }] },
};
const rules = { maxHeight: 0.9, maxWeight: 60 };

const report = checkStacking(load, rules);
for (const f of report.findings) console.log(f.code, f.message);
// too-tall: 1 m over 0.9 m. too-heavy: 3 × 8.6 + 2 + 9 + 4 × 6.5 = 62.8 kg over 60 kg.
// overloaded: g carries w and w4, 13 kg, over its 10 kg. on-no-stack: w3 puts 6.5 kg on the crisps.
const load_ = (id: string) => report.cases.find((c) => c.case === id)!.load;
// g passes 9 + 13 = 22 kg down, half each to b1 and b2; a passes 6.5 kg, half to b2 and half to d.
console.log('b1', load_('b1'), 'kg; b2', load_('b2'), 'kg; d', load_('d'), 'kg');
if (report.findings.map((f) => f.code).join() !== 'too-tall,too-heavy,overloaded,on-no-stack') throw new Error('unexpected findings');
if (load_('b1') !== 11 || load_('b2') !== 14.25 || load_('d') !== 3.25) throw new Error('unexpected loads');
if (!recheckStacking(load, report, rules).ok) throw new Error('the second count disagrees');

// Stop by stop: d comes off at S1; a, for S2, is moved off and put back half over air.
const byStop = simulateDelivery(load, { stacking: rules });
for (const s of byStop.stops) console.log(s.stop, s.stacking!.appeared.map((f) => f.message));
const s1 = byStop.stops[0]!.stacking!.appeared;
if (s1.length !== 1 || s1[0]!.code !== 'poorly-supported' || s1[0]!.case !== 'a' || s1[0]!.value !== 0.5) throw new Error('unexpected stop S1');
```

From the command line, with the invented [rules.json](cookbook/delivery/rules.json):

```sh
npx openflow3d deliver docs/cookbook/delivery/plan.json --rules docs/cookbook/delivery/rules.json
npx openflow3d deliver docs/cookbook/delivery/plan.json --rules docs/cookbook/delivery/rules.json --strict   # exit 1 on any finding
```

```
Stacking (docs/cookbook/delivery/rules.json), loaded: 35 findings (5 too-tall, 1 too-heavy, 29 poorly-supported)
    poorly-supported: only 50% of case "c0029"'s base is held up, less than 60%
    ...
  after stop-1: 8 new findings (rehandled cases put back, hanging cases settled)
    ...
Stacking check: loads, support and findings found again ✓
```

**Raise `supportTolerance` for layered builds.** Support counts only the
cases within `supportTolerance` (default 5 mm) under a case. On a pallet
built in layers, a layer sits on its tallest cases and clears the shorter
ones by up to a few centimetres, so at the default most of an upper case's
base can look unsupported. With layers 1.8 cm uneven, an upper case across
a tall and a short case is `poorly-supported` (0.5) at 5 mm and fully
supported with `supportTolerance: 0.02` (CLI `--support-tolerance 0.02`).
Raise it to a little more than your layers' real unevenness (a gap of
exactly 2 cm can come out a hair over 0.02 in floating point); the plan
check uses the same setting, so it also accepts those gaps.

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
  No other angles, so `keepUpright` always holds.
- Weight is modelled only by the stacking check, and only statically: a
  pallet's total against `maxWeight`, and each case's load (the weight
  above it, shared down by contact area) against its `maxLoad`. Cases do
  not deform or crush, friction, tipping, braking and cornering forces are
  not modelled, and the stacking check reports breaches; it never changes
  the unload. A case without a `weight` counts as 0 kg.
- `improveLoadPlan` does not look at stacking rules: a restack can move a
  heavy case onto a case with a low `maxLoad`. Check `result.plan` with
  `checkStacking`.
- A rehandled case goes back where it was. Real crews may put it somewhere
  better; the count is the planner's measure, not a crew's plan.
- Access counts whole pallets in a lane from a rear door. Side doors,
  double-deck trailers and pallets pulled out sideways are not modelled.
- Cases on top of a case are lifted off together; a case on two others
  counts once per stop, however many it blocks.
- The improvement heuristic only swaps identical cases and floor places. It
  does not repack pallets or move cases between pallets.
- Up to 200,000 cases, 5,000 per pallet (the overlap check is quadratic per pallet).
