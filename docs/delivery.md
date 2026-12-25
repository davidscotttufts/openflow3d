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
- optionally, weight and balance: the load on each axle group of a rigid
  truck or a tractor-trailer, the gross, the centre of the load and findings
  against your limits, leaving the depot and after each stop (see "Weight
  and balance").
- optionally, the round's timing and cost: arrival, wait, service and
  departure at each stop against its time windows, breaks and duty-hour
  findings against your limits, a cost breakdown from your rates, the same
  over seeded runs with variable travel and service times, and a better
  stop order (every order for a few stops, a small heuristic for more)
  that counts each order's rehandles again
  (see "Timing and cost of the round").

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
| `palletMoveSide` | the same at a side door (with `access: 'doors'`); default `palletMove` |
| `trips` | `{ cases, kg, distance, speed, drop }`: hand-truck trips of at most `cases` cases and `kg` kilograms (with case `weight`s; a heavier case goes alone), walking `distance` m each way at `speed` m/s, plus `drop` seconds at the door |

Each time is a number or a distribution from `Dist` (for example
`{ triangular: [5, 8, 15] }`), drawn from a generator seeded by `seed`, so
the same plan and seed give the same times. A part left out takes no time.
`DEFAULT_DELIVERY_TIMING` (CLI `--timing`) fills every part with invented,
round figures (park 120 s, a door 20 s, 5 s a case, 10 s a rehandle, 45 s a
pallet, trips of up to 8 cases and 120 kg over 20 m at 1 m/s plus 15 s).
They are a starting point, not measurements: replace them with your own.
`--handle`, `--rehandle` and `--pallet-move` set those three.

**Side doors are usually slower.** With `access: 'doors'`, the last
compartment opens at the rear door and every other compartment's door
counts as a side door. A side opening is narrow and a pallet jack cannot
turn in it: a pallet has to come out straight, often after being turned on
the floor first, or be broken down and handed out. `palletMoveSide` (CLI
`--pallet-move-side`, with `--doors`) gives a pallet moved at a side door
its own time. Left out, it is `palletMove`, so the results are as before.
No default figure is given for it: time your own doors.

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
| `vehicle` | Optional. The truck, for the weight and balance check (see "Weight and balance"). |
| `round` | Optional. The round's departure, windows, travel times, limits and rates (see "Timing and cost of the round"). |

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

**Also exported.**

- `stackingRulesIssues(rules, plan?)`: every problem in a set of stacking
  rules, as `path: message` lines (an empty list when they are valid).
- `DEFAULT_SUPPORT_FRACTION`: the `supportFraction` used when the rules
  give none, 0.6.

## Weight and balance

`checkBalance(plan, vehicle)` weighs each axle group of the truck with the
plan's cases on board: leaving the depot, then after each stop's unload. It
reports the loads, the gross, where the load's centre is, and findings
against limits you give. `simulateDelivery(plan, { vehicle })` adds the same
figures to its result (`balance` at departure, and each stop's `balance`); a
plan may also carry its own `vehicle`. Without a vehicle nothing changes.

**Every figure is yours.** Axle positions, empty weights and limits are
inputs. The library has no legal limits and no vehicle data; the figures
below are invented examples, not any real truck or any rule. Use the limits
that apply to your vehicle and roads.

**The vehicle** (`VehicleSpec`, JSON for the CLI's `--vehicle`). Positions are
metres along the load floor from its front; negative is ahead of it, as a
steer axle under the cab is.

| Field | Meaning |
|---|---|
| `kind` | `"rigid"` (one body on a steer and a drive axle group) or `"tractor-trailer"` (a tractor and a semi-trailer). |
| `floor.width` | Inside width of the load floor, m. |
| `floor.length` | Optional. Inside length; every row must end on the floor. |
| `floor.front`, `.gap`, `.bulkhead`, `.laneGap` | Optional, m, default 0: space before the first row, between rows, where one compartment meets the next, and between places side by side. |
| `floor.rows` | Optional. The front edge of each row, m, one per row of the plan (over every compartment), in place of `front`, `gap` and `bulkhead`. |
| `steer`, `drive` | Axle groups `{ position, empty?, limit?, track? }`: the centre of the group; kg the empty vehicle puts on it; the most kg allowed on it; the track width (wheel centre to wheel centre), m. |
| `empty` | Rigid only, instead of `steer.empty` and `drive.empty`: the empty truck's `{ weight, position }`. |
| `kingpin` | Tractor-trailer: `{ position, empty?, limit? }`: the kingpin (the fifth wheel is at it); kg of the empty trailer on it; a fifth-wheel limit. The position must be behind the tractor's steer group and at or ahead of the centre of its drive group (see the method). |
| `trailer` | Tractor-trailer: the trailer's axle group `{ position, empty?, limit?, track? }`. |
| `tractorEmpty`, `trailerEmpty` | Tractor-trailer, instead of the per-support `empty`s: each body's `{ weight, position }`. |
| `grossLimit` | Most kg in all. |
| `minSteerShare` | Least share of the gross, 0 to 1, on the steer axle group. |
| `maxLateralShare` | Most side-to-side imbalance on a group with a `track`, 0 to 1. |
| `palletTare` | Mass of each pallet itself, kg, at its centre. Pallets stay on board when emptied. |
| `extraLoads` | Point weights that are not cargo: `{ name?, weight, position, lateral?, on? }` (`lateral` m right of the centreline; `on`: `"tractor"` or `"trailer"`, required for a tractor-trailer). Fuel, the driver, a tail lift, a pallet jack carried on board. |

**On the floor** (`floorPlaces`). The plan's rows run from the front of the
floor back, in order over every compartment, with a pallet's length
(`size[0]`) along the floor. A row is as long as its longest place; lanes go
left to right looking forward, lane 0 on the left, each as wide as its
pallet. An empty place is as long as the longest pallet in the plan and as
wide as the widest. Each row is centred across the floor. A case's weight
acts at the centre of its box; across the floor, `y` is metres right of the
centreline.

**The method** (`weighAxles`). Each body is a rigid beam on two supports, so
the loads follow from the balance of forces and moments alone. A weight W
at x between a front support at a and a rear one at b puts
W·(b − x)/(b − a) on the front one and W·(x − a)/(b − a) on the rear one.

- A rigid truck rests on its steer and drive groups.
- A tractor-trailer: the trailer rests on the kingpin and its axle group.
  The kingpin's load is then a weight on the tractor at the kingpin, shared
  between steer and drive the same way, with the tractor's own weight and
  anything `on: "tractor"`. The gross counts the kingpin load once, inside
  the steer and drive loads. The kingpin must lie between the tractor's
  supports: behind the steer group and at most at the drive group's centre
  (`vehicleIssues` refuses it otherwise, as `kingpin.position: …`). A fifth
  wheel sits over or just ahead of the drive axles; ahead of the steer axle
  is not a tractor, and behind the drive group's centre every kg on the
  kingpin would take weight off the steer axle (the drive group carrying
  more than the kingpin load), which is not how a coupled rig is built.
- A tandem or tridem is one group at the centre of its axles, with the
  group's limit: two supports per body keep the sums exact, so a group's
  load is not split between its axles.
- The empty vehicle goes on as each support's `empty`, or as one weight at
  its centre.
- Side to side: each weight's moment about the centreline (W·y) goes to the
  supports in the same shares as its weight. A group with a track t carries
  load/2 − moment/t on its left wheels and load/2 + moment/t on its right
  ones. Its imbalance is |right − left| ÷ load. The kingpin passes the
  trailer's moment on to the tractor (the fifth wheel taken as stiff in roll).

**Findings** (`code`, `group`, the measured `value`, the `limit`, a `message`):

| Code | When |
|---|---|
| `axle-over` | An axle group (or the kingpin) carries more than its `limit`. |
| `gross-over` | The gross is more than `grossLimit`. |
| `steer-light` | The steer group carries less than `minSteerShare` of the gross. A light steer axle steers and brakes poorly, so it is a handling problem even when every limit is met. |
| `lateral-imbalance` | A group's imbalance is more than `maxLateralShare`. |
| `axle-lifted` | A support would carry less than nothing: the load's centre is outside the supports and the vehicle would tip. The other figures do not hold then. |

**Stop by stop.** After each stop, the stop's cases are off. Rehandled cases
go back where they were, so they weigh where they did. Settling hanging
cases (see "Stacking rules") only lowers them, which changes no figure here.
The balance can get worse as the truck empties: unloading the front pallets
first moves the centre back and lightens the steer axle.

A worked example, invented: a rigid truck with three pallets one behind the
other, each one block of goods.

```ts run
// simulateDelivery and LoadPlan are imported in the quick start above.
import { checkBalance, weighAxles, type RigidVehicle, type TractorTrailerVehicle } from 'openflow3d/delivery';

const block = (id: string, stop: string, weight: number): CaseSpec => ({ id, size: [1.2, 0.8, 1], position: [0, 0, 0], pallet: id.toUpperCase(), order: `${stop}: goods`, stop, weight });
const three: LoadPlan = {
  stops: ['S1', 'S2', 'S3'],
  pallets: ['R1', 'R2', 'R3'].map((id) => ({ id, size: [1.2, 0.8] as [number, number], maxHeight: 1.8 })),
  cases: [block('r1', 'S2', 400), block('r2', 'S1', 500), block('r3', 'S3', 300)],
  trailer: { compartments: [{ id: 'main', rows: [['R1'], ['R2'], ['R3']] }] },
};
// Example figures only: not a real truck, not a legal limit.
const truck: RigidVehicle = {
  kind: 'rigid',
  floor: { width: 2.4, front: 0.1 },
  steer: { position: -1.3, empty: 2600, limit: 3000 },
  drive: { position: 3.7, empty: 1600, limit: 6000 },
  palletTare: 25,
};
const weighed = checkBalance(three, truck);
const kgOn = (s: { axles: { group: string; load: number }[] }, g: string) => s.axles.find((a) => a.group === g)!.load;
// Pallet centres at 0.7, 1.9 and 3.1 m; 5 m between the axles. On the drive group, about the steer axle:
// 425 · 2.0/5 + 525 · 3.2/5 + 325 · 4.4/5 = 170 + 336 + 286 = 792 kg; the other 483 kg on the steer.
console.log('depot: steer', kgOn(weighed.departure, 'steer'), 'kg, drive', kgOn(weighed.departure, 'drive'), 'kg');
for (const f of weighed.departure.findings) console.log(' ', f.code, f.message);
if (kgOn(weighed.departure, 'steer') !== 3083 || kgOn(weighed.departure, 'drive') !== 2392) throw new Error('unexpected axle loads');
// After S1 the middle pallet's 500 kg is off (its 25 kg pallet stays): the steer group is within its limit.
console.log('after S1: steer', kgOn(weighed.stops[0]!, 'steer'), 'kg');
if (weighed.departure.findings[0]?.code !== 'axle-over' || !weighed.stops[0]!.ok) throw new Error('unexpected findings');

// A tractor-trailer, with weighAxles and point weights: 12 t of goods centred 5 m down the trailer.
const rig: TractorTrailerVehicle = {
  kind: 'tractor-trailer',
  floor: { width: 2.48, length: 13.6 },
  steer: { position: -2.6, empty: 5000 },
  drive: { position: 1.4, empty: 3500, limit: 11500 },
  kingpin: { position: 1 },
  trailer: { position: 11 },
  trailerEmpty: { weight: 7000, position: 7 },
};
// Trailer, about the kingpin (10 m to the axles): goods 12000 · 4/10 = 4800 kg and empty trailer
// 7000 · 6/10 = 4200 kg on the trailer axles; the kingpin carries 7200 + 2800 = 10000 kg.
// Tractor: the kingpin is 3.6 of the 4 m from steer to drive, so 9000 kg on the drive, 1000 on the steer.
for (const x of [5, 6]) {
  const w = weighAxles(rig, [{ weight: 12000, x }]);
  console.log(`goods at ${x} m:`, w.axles.map((a) => `${a.group} ${a.load} kg`).join(', '), `(gross ${w.gross} kg)`);
}
const at5 = weighAxles(rig, [{ weight: 12000, x: 5 }]);
if (kgOn(at5, 'drive') !== 12500 || kgOn(at5, 'steer') !== 6000 || kgOn(at5, 'trailer') !== 9000 || at5.gross !== 27500) throw new Error('unexpected rig loads');
// 1 m further back, the drive group drops to 11420 kg, inside its (example) 11500 kg.
if (kgOn(weighAxles(rig, [{ weight: 12000, x: 6 }]), 'drive') !== 11420) throw new Error('unexpected rig loads at 6 m');
```

From the command line, with the invented
[rigid.json](cookbook/delivery/rigid.json) and
[tractor-trailer.json](cookbook/delivery/tractor-trailer.json) (example
figures, labelled as such in the files):

```sh
npx openflow3d deliver docs/cookbook/delivery/plan.json --vehicle docs/cookbook/delivery/rigid.json
npx openflow3d deliver docs/cookbook/delivery/plan.json --vehicle docs/cookbook/delivery/tractor-trailer.json --strict
```

```
Weight and balance (docs/cookbook/delivery/rigid.json: Invented two-axle rigid truck (example figures, not a real model or a legal limit)), rigid:
  at            payload kg  gross kg  steer kg  drive kg   steer %  centre m  lateral m  findings
  depot               3164      7424      3257      4167      43.9      3.47      -0.07         0
  after stop-1        2634      6894      3061      3833      44.4      3.66      -0.07         0
  after stop-2        2220      6480      2951      3529      45.5      3.75      -0.11         1
  ...
  limits (yours), kg: steer 3900, drive 5000, gross 7500
  after stop-2: lateral-imbalance: the drive axle group carries 1938 kg on the left and 1590.8 kg on the right: out of balance by 9.8% of its load, more than 8%
```

`--json` has the figures as `balance` (departure) and each stop's `balance`.
`--strict` exits 1 on any weight and balance finding, as it does for
stacking findings. A vehicle that does not fit the plan (a row wider than
the floor, rows past its length) is refused with the reason.

**Checked twice.** The tests work the loads out by hand for small cases
(the moment balance written out in the test) and, for random plans on both
kinds of vehicle, by adding up every case's weight onto the supports one by
one with the lever rule, and compare every figure at departure and after
each stop.

**What it leaves out.** It is static: no braking, acceleration, cornering,
slopes, suspension or tyre stiffness, and no load moving in transit. Fuel,
the driver and equipment count only when given as `extraLoads` (fuel burned
on the round is not tracked). A group's load is not split between its axles.
Only the loads that the plan's cases, the pallets and the extras put on the
floor count; a case without a `weight` counts as 0 kg.

**Also exported.**

- `vehicleIssues(vehicle, plan?)`: every problem in a vehicle (and, with
  the plan, whether its rows fit the floor) as `path: message` lines.
- `assertVehicle(vehicle, plan)`: the same, thrown as one RangeError;
  returns the vehicle.
- `balanceOf(vehicle, places, cases, at, index)`: the weight and balance
  with the given cases on board, from `floorPlaces`; `checkBalance` calls
  it for the departure and each stop.

## Timing and cost of the round

A `round` says when the truck leaves the depot, how long it drives between
stops, each stop's time windows, the duty-hour limits that apply and your
rates. `simulateDelivery(plan, { round })` (or a plan with its own `round`)
then adds `round` to the result: each stop's arrival, wait, service and
departure, lateness, breaks, findings and a cost breakdown, and with
`variability`, the same over seeded runs. Without a round nothing changes.

**Every figure is yours.** Travel times, distances, tolls, windows, duty-hour
limits and rates are inputs. The library has no road network, no traffic
data and no legal limits, and it calls no map, routing or traffic service.
The figures on this page are invented examples, labelled as such: not any
real rule, road or rate.

**The round** (`DeliveryRound`, JSON for the CLI's `--round`). Clock times are
seconds after midnight or `"HH:MM"` (`"HH:MM:SS"`; `"25:30"` is 01:30 the
next day). Either form goes up to seven days: 604800 s or `"168:00"`. Durations are seconds unless the field
name says otherwise.

| Field | Meaning |
|---|---|
| `depart` | Leaving the depot (clock time). |
| `depot` | The depot's id in a travel matrix. Default `"depot"`. |
| `fixedSeconds` | Fixed time at every stop, s (parking, paperwork): a number or a `Dist`. |
| `stops[]` | Per stop, by id: `windows` (`[open, close]` pairs, earliest first), `early` (`"wait"`, the default, or `"serve"`), `lateGraceMinutes`, `fixedSeconds` (replaces the round's), `fixedCost` (parking, say), `fixedPosition` (for the re-order heuristic). Stops not listed have no window. |
| `travel` | A matrix `{ ids, seconds, km?, tolls? }` over the depot and every stop, or `legs: [{ seconds, km?, toll? }]`: depot → first stop, stop to stop, last stop → depot, in the plan's order. `byHour`: 24 time-of-day factors. |
| `duty` | `maxDrivingHours`, `maxOnDutyHours`, `breakAfterDrivingHours` with `breakMinutes`; all optional. |
| `cost` | Your rates (below). |
| `variability` | `{ replications, seed?, travelFactor?, serviceFactor? }` (below). |
| `fixedOrder` | `suggestRoundOrder` keeps the plan's order. |

`roundIssues(round, plan)` lists every problem as `path: message`
(`stops[2].windows[0]: closes (09:00) before it opens (10:00)`), and a plan's
own round is checked with the plan (`round.travel.legs[2].seconds: …`).

**Travel.** A leg's `seconds` is its driving time at a factor of 1. With
`byHour` (one factor per clock hour, 0.1 to 10, index 0 for 00:00–01:00),
driving in an hour with factor f takes f times as long, and a leg that
crosses into the next hour goes at that hour's factor from then on: a 60
min leg leaving 08:30 with factor 2 until 09:00 and 1 after covers 15 min
of it by 09:00 and arrives 09:45 (`legDuration`). Only a matrix lets the
stop order change.

**Service time** at a stop is the unload's own time for that stop (`time`,
with `timing`: park, doors, cases, rehandles, pallets, hand-truck trips; see
"Timing"), plus the stop's fixed time. Without `timing`, it is the fixed
time alone.

**Windows.** The window that applies is the first one that closes at or
after the arrival.

- Arriving before it opens: with `early: "wait"` the service starts when it
  opens (`early-wait`, in minutes; for information, not a failure); with
  `"serve"` it starts at once.
- Arriving after the last window closed: the stop is `late`, by the minutes
  from the close to the arrival, and is served late.
- With `lateGraceMinutes`, arriving later than that after the close is a
  `missed` window: the stop is not served (no service time), the truck goes
  on, and the cost counts a missed window and a redelivery. The rehandle
  counts still assume its cases came off.

**Duty hours and the break rule.** Driving since the last break is counted.

1. A wait for a window at least `breakMinutes` long counts as the break,
   and the count starts again.
2. Otherwise, before each leg, if that leg would take the driving since the
   last break past `breakAfterDrivingHours`, the break is taken first, at
   the stop just served (or the depot), and the leg starts after it. Exactly
   at the limit is allowed.
3. No break is taken at the roadside. A single leg longer than the limit
   on its own is driven after a break and reported (`leg-over-break-limit`).

`driving-over`: the round drives more than `maxDrivingHours` (the finding
names the leg on which the total passes it). `on-duty-over`: the round
cannot finish within `maxOnDutyHours`, counted from leaving the depot to
coming back, breaks and waits included (it names the first stop left after
the limit, or the way back). The result's `ok` is false on any finding but
`early-wait`. Break time inserted before legs is in `totals.breakSeconds`;
a break taken in a wait stays in `waitingSeconds`.

**Cost** (`roundCost`), in your currency (`currency` is a label only):

| Rate | Charged |
|---|---|
| `driverPerHour` | per hour from leaving to coming back (breaks and waits included) |
| `overtimeAfterHours`, `overtimePerHour` | hours past the first, at the overtime rate (default `driverPerHour`) |
| `perKm` | per km driven (needs `km`); a distance or fuel cost |
| tolls | the legs' `tolls` / `toll`, as given |
| `perStop`, stop `fixedCost` | for every stop visited, missed ones included |
| `perLateMinute` | per minute late at a stop served late |
| `perMissedWindow`, `redelivery` | per missed window |

The breakdown has each part, the `total`, and `paidHours`, `overtimeHours`,
`km`, `lateMinutes` and `missed`.

**Variability.** With `variability`, the round is run `replications` times.
Each run draws a factor per leg from `travelFactor` and per stop from
`serviceFactor` (any `Dist`, such as `{ "triangular": [0.9, 1, 1.5] }`),
and draws the stops' `fixedSeconds`. If the unload's `timing` has
distributions, each run unloads again with its own timing seed. Every draw
comes from streams derived from `seed`, so the same inputs and seed give
the same figures. The report has, per stop, the share of runs on time
(neither late nor missed), late and missed, and the mean and 95th
percentile of the late minutes (0 for a run on time; nearest rank: the
⌈0.95·n⌉-th smallest); and the return time, duty hours, the share of runs
with a duty-hour finding and the mean of each cost part. The timeline
itself (and the score `suggestRoundOrder` uses) has no draws of its own:
every factor at 1 and each stop's `fixedSeconds` at its distribution's
mean (a `normal` at its stated mean, at least 0). Its unload times are the
unload's, drawn with `timing.seed` when the timing has distributions.

**Another stop order** (`suggestRoundOrder(plan, { round, timing })`). When
the free stops have no more orders than `maxEvaluations` (n! for n free
stops: up to 5 stops with the default 200), it scores every order and
returns the cheapest, the optimum (`exhaustive: true`; a tie keeps the
given order, else the first found). With more, it is a small heuristic:
from the plan's order, it scores every swap of two stops
and every 2-opt reversal of the stops between two places, moves to the
cheapest that lowers the round's cost, and repeats until none does or
`maxEvaluations` orders (default 200) have been scored. Stops with
`fixedPosition` keep their place; with `fixedOrder` nothing moves. Changing
the order changes which cases are on top of which, so each order is
unloaded again: its rehandles, pallet moves and service times are its own,
and the suggestion reports them before and after. It needs a travel
matrix and cost rates, and it is deterministic (no variability in the
score). The heuristic is not an optimum.

A worked example, invented: three stops, one case each, with example
windows, limits and rates.

```ts run
import { suggestRoundOrder, type DeliveryRound } from 'openflow3d/delivery';

const roundPlan: LoadPlan = {
  stops: ['S1', 'S2', 'S3'],
  pallets: [{ id: 'P1', size: [1.2, 0.8], maxHeight: 1.8 }],
  cases: ['S1', 'S2', 'S3'].map((stop, i): CaseSpec => ({ id: `r${i}`, size: [0.4, 0.3, 0.25], position: [i * 0.4, 0, 0], pallet: 'P1', order: `o${i}`, stop })),
  trailer: { compartments: [{ id: 'main', rows: [['P1']] }] },
};
// Example figures only: not real travel times, rules or rates.
const myRound: DeliveryRound = {
  depart: '08:00',
  fixedSeconds: 300,
  stops: [
    { stop: 'S1', windows: [['08:45', '10:00']] },
    { stop: 'S2', windows: [['09:00', '09:50']] },
    { stop: 'S3', windows: [['10:30', '12:00']] },
  ],
  travel: { legs: [{ seconds: 2400, km: 30 }, { seconds: 2400, km: 28 }, { seconds: 1200, km: 12 }, { seconds: 3000, km: 35, toll: 2.5 }] },
  duty: { breakAfterDrivingHours: 1, breakMinutes: 30, maxOnDutyHours: 4 },
  cost: { driverPerHour: 30, perKm: 0.4, perLateMinute: 1 },
};
const timed = simulateDelivery(roundPlan, { timing: { handle: 60 }, round: myRound }).round!;
const hhmm = (s: number) => `${String(Math.floor(s / 3600)).padStart(2, '0')}:${String(Math.round((s % 3600) / 60)).padStart(2, '0')}`;
for (const s of timed.stops) console.log(s.stop, 'arrives', hhmm(s.arrival), 'starts', hhmm(s.serviceStart), 'leaves', hhmm(s.departure), s.status, s.lateMinutes, 'min late');
// S1: arrive 08:40, wait 5 min (too short to count as the break), serve 1 + 5 min, leave 08:51.
// 40 min driven; the next 40 would make 80 > 60: break 08:51–09:21 at S1. S2 at 10:01, 11 min after 09:50: late.
// S3: 20 min more makes exactly 60, allowed; arrive 10:27, wait for 10:30, leave 10:36.
// Home: 50 more would pass 60: break 10:36–11:06 at S3, back 11:56, 3 h 56 min on duty, inside the example's 4 h.
for (const b of timed.breaks) console.log('break', hhmm(b.start), '–', hhmm(b.end), 'at', b.at);
if (timed.stops.map((s) => hhmm(s.arrival)).join() !== '08:40,10:01,10:27' || hhmm(timed.return.arrival) !== '11:56') throw new Error('unexpected timeline');
if (timed.breaks.map((b) => `${b.at} ${hhmm(b.start)}`).join() !== 'S1 08:51,S3 10:36' || timed.findings.map((f) => f.code).join() !== 'early-wait,late,early-wait') throw new Error('unexpected breaks or findings');
// Cost: 3 h 56 min × 30 = 118, 105 km × 0.4 = 42, toll 2.5, 11 late minutes × 1 = 11: 173.5.
console.log('cost', timed.cost);
if (timed.cost!.total !== 173.5) throw new Error('unexpected cost');

// The same round over 1000 seeded runs, travel times from 0.9 to 1.4 times the given ones.
const varied = { ...myRound, variability: { replications: 1000, seed: 1, travelFactor: { triangular: [0.9, 1, 1.4] as [number, number, number] } } };
const runs = simulateDelivery(roundPlan, { timing: { handle: 60 }, round: varied }).round!.variability!;
for (const s of runs.stops) console.log(s.stop, 'on time', s.onTimeRate, 'p95 late', s.p95LateMinutes, 'min');
if (JSON.stringify(simulateDelivery(roundPlan, { timing: { handle: 60 }, round: varied }).round!.variability) !== JSON.stringify(runs)) throw new Error('not repeatable');
if (runs.stops[1]!.onTimeRate !== 0 || runs.stops[0]!.onTimeRate !== 1) throw new Error('unexpected on-time rates');
```

From the command line, with the invented
[round.json](cookbook/delivery/round.json) for the example plan (a travel
matrix, example windows, limits and rates, labelled as such in the file):

```sh
npx openflow3d deliver docs/cookbook/delivery/plan.json --timing --round docs/cookbook/delivery/round.json
npx openflow3d deliver docs/cookbook/delivery/plan.json --timing --round docs/cookbook/delivery/round.json --reorder
npx openflow3d deliver docs/cookbook/delivery/plan.json --timing --round docs/cookbook/delivery/round.json --strict   # exit 1: a late stop
```

```
Round (docs/cookbook/delivery/round.json: Invented example round (example times, limits and rates; not real figures)): leaves 06:00, back 12:36; 6.60 h on duty, 2.96 h driving
  stop    drive min  arrive       window  wait min   start  service min   leave  late min     status
  stop-1       38.0   06:38  07:00–08:00      22.0   07:00         35.2   07:35         0     waited
  stop-2       26.0   08:01  07:30–09:00       0.0   08:01         27.6   08:29         0    on-time
  ...
  stop-5       22.0   11:21  09:30–11:00       0.0   11:21         24.6   11:45      20.6       late
  ...
  break 09:34–10:04 at stop-3
  late (stop-5): arrives at 11:20:39, 20.6 min after its window 09:30–11:00 closed
  cost (your rates) example units: 319.58 = driver 150.00 + overtime 71.92 + distance 41.36 + stops 15.00 + late 41.30; 6.60 h paid (1.60 overtime), 103.4 km
  500 seeded runs (seed 1): back at 13:01 on average, 13:15 at the 95th percentile; duty-hour findings in 51.8% of runs; mean cost 375.46
  ...
  Stop order (every order tried: the optimum): stop-1 → stop-2 → stop-3 → stop-5 → stop-4 → stop-6
    cost 319.58 → 311.27, rehandles 117 → 117, late 1 → 0, missed 0 → 0, back 12:36 → 13:09; 120 orders tried; kept in place: stop-6
```

`--json` has it as `round` (and `reorder` with `--reorder`). `--strict`
exits 1 on a late or missed window or a duty-hour finding, as it does for
stacking and weight and balance findings. The service column is the
`--timing` stop time plus the fixed time; without `--timing` (or
`--handle` and the like) only the fixed time is used, and the CLI says so.

**Checked by hand.** The tests work out small rounds by hand (waits, a
late and a missed stop, a later window, both kinds of break, the duty
findings, time-of-day factors), sum the cost again from the travel inputs
for random rounds, check that the runs are the same for a seed, and check
the re-order against every order of three stops and, on 60 random rounds
of four stops, against the cheapest of every order.

**What it leaves out.** Travel times are what you give: no traffic service,
no live traffic, no road restrictions (heights, weights, low-emission or
access zones, turn bans), no parking search beyond your fixed time, and no
waiting at a toll. Time-of-day factors are by clock hour only. A leg's
driving is not split by a break on the road. The duty limits are the
simple ones above, not any regulation's full rules (no daily rest,
weekly totals, split breaks or a break counted from on-duty time). A missed
stop's cases are still counted as unloaded there. Only one truck and one
round.

**Also exported.**

- `assertRound(round, plan?)`: `roundIssues` thrown as one RangeError;
  returns the round.
- `roundTimeline(round, draw)`: one run of the round from a draw (the order,
  each stop's unload and fixed seconds, optional factors), without
  variability.
- `roundReport(round, order, unload, unloadAgain?)`: the timeline and the
  seeded runs, as `simulateDelivery` builds its `round`.
- `clockSeconds(t)`: seconds after midnight of a clock time (a RangeError
  on anything else); `formatClock(s)`: back to `"HH:MM"` (`"HH:MM:SS"` when
  the seconds are not whole minutes).
- `timingVaries(timing)`: whether an unload `timing` has a distribution in
  it (then each seeded run unloads again).

```ts run
import { assertRound, clockSeconds, formatClock, roundIssues, timingVaries } from 'openflow3d/delivery';

if (clockSeconds('25:30') !== 91800 || formatClock(91800) !== '25:30' || formatClock(clockSeconds('168:00')) !== '168:00') throw new Error('unexpected clock');
// Every bad window is reported, not only the first.
const badWindows = { depart: '06:00', travel: { legs: [{ seconds: 600 }, { seconds: 600 }] }, stops: [{ stop: 'S1', windows: [['10:00', '09:00'], ['08:00', '08:30']] }] };
console.log(roundIssues(badWindows));
if (roundIssues(badWindows).length !== 2) throw new Error('expected two problems');
let refused = false;
try { assertRound(badWindows); } catch { refused = true; }
if (!refused || !timingVaries({ handle: { uniform: [20, 40] } }) || timingVaries({ handle: 30, seed: 2 })) throw new Error('unexpected checks');
```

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

<!-- ts-prelude
import type { Scene } from 'three';
import type { LoadPlan } from 'openflow3d/delivery';
declare const plan: LoadPlan;
declare const scene: Scene;
-->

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
- Weight is modelled statically only: by the stacking check (a pallet's
  total against `maxWeight`, and each case's load, the weight above it
  shared down by contact area, against its `maxLoad`) and by the weight and
  balance check (axle loads by statics, two supports per body; no braking,
  cornering or suspension; your limits, no built-in ones). Cases do
  not deform or crush, friction, tipping, braking and cornering forces are
  not modelled, and the stacking check reports breaches; it never changes
  the unload. A case without a `weight` counts as 0 kg.
- `improveLoadPlan` does not look at stacking rules: a restack can move a
  heavy case onto a case with a low `maxLoad`. Check `result.plan` with
  `checkStacking`.
- A rehandled case goes back where it was. Real crews may put it somewhere
  better; the count is the planner's measure, not a crew's plan.
- Access counts whole pallets in a lane from a rear door, or from each
  compartment's own door at its back end. A side door differs only in its
  time (`palletMoveSide`); double-deck trailers and pallets pulled out
  sideways are not modelled.
- Cases on top of a case are lifted off together; a case on two others
  counts once per stop, however many it blocks.
- The improvement heuristic only swaps identical cases and floor places. It
  does not repack pallets or move cases between pallets.
- The round's travel times, limits and rates are inputs: no map, routing or
  traffic service, no road restrictions, and only the simple duty limits
  described (see "Timing and cost of the round").
- Up to 200,000 cases, 5,000 per pallet (the overlap check is quadratic per pallet).
