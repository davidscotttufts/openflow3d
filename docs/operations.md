# Operations: trucks, yards, picking and shipping

`openflow3d/operations` describes how a site is run: trucks with booked times,
a yard that shares them out over doors, doors that unload and load the same
truck, people who pick orders from racks, and which truck each order leaves on,
and forklifts that need a driver and a charged battery. It is **experimental (v1.x)**: it may change in a minor release, with a note in
the changelog.

It comes as a file beside the scenario. The scenario format is unchanged, and
the scenario still runs alone.

```sh
npx openflow3d run truck-yard.json --operations truck-yard-operations.json
npx openflow3d check truck-yard.json --operations truck-yard-operations.json
npx openflow3d validate truck-yard.json --operations truck-yard-operations.json
```

`check` also follows where booked trucks' loads and picked orders are sent, and
fails if nothing leads there (`operationsChecks` in code).

`prove` makes the [proof](proof.md) of the KPIs of both files:

```sh
npx openflow3d prove truck-yard.json --operations truck-yard-operations.json -o yard-proof.json
npx openflow3d verify truck-yard.json --operations truck-yard-operations.json --proof yard-proof.json
```

It records the digest of the operations file beside the scenario's, and holds
only with both: `verify` without the file, or with another one, says so. In code
these are `proveSite` and `verifySiteProof`.

To compare whole sites, give `compare` one operations file for each scenario, in
the same order, or a single file for all of them:

```sh
npx openflow3d compare a.json b.json --operations a-ops.json,b-ops.json --seeds 1-10
```

It compares the KPIs of both files. Orders and failures have random numbers of
their own by default here, so that both sites see the same ones
(`--streams shared` for the other way). In code this is `compareSites`. For one
change to one site, [`try-changes`](#what-if) is shorter.

To try many values, or search for the best ones, `sweepSite` and `optimizeSite`
take what `evaluateBatch` and `optimize` do. A path that starts with
`operations.` is in the operations file:

<!-- ts-prelude
import type { ScenarioSpec, Simulation } from 'openflow3d';
import type { BuiltOperations, Change, HandoverStrings, Inspected, OperationsSpec, Site as SiteFiles } from 'openflow3d/operations';
import { calibrateSite, findProblems, forecastTrucks, operationsTimeline, optimizeSite, staffingInWorker, sweepSite } from 'openflow3d/operations';
import type { CheckPoint, CheckResult, Site } from 'openflow3d/operations/react';
import { DoorBoard, EquipmentCheck, FloorHeatBar, Inspector, SiteOverlay, StaffingChart, TruckLists, hourMinute } from 'openflow3d/operations/react';
import { pickAreaRenderer, zonesOf } from 'openflow3d/operations/three';
import { OpenFlowView } from 'openflow3d/react';
import { FlowView } from 'openflow3d/three';
import type { DecisionVariable } from 'openflow3d/ai';
import { useState } from 'react';
declare const scenario: ScenarioSpec;
declare const operations: OperationsSpec;
declare const sim: Simulation;
declare const site: SiteFiles;
declare const built: BuiltOperations;
declare const container: HTMLElement, left: HTMLElement, right: HTMLElement;
declare const csv: string;
declare const formatTime: (t: number) => string;
declare const strings: Partial<HandoverStrings>;
declare const timeline: ReturnType<typeof operationsTimeline>;
declare function setChanges(changes: Change[]): void;
declare function save(found: CheckResult): void;
-->

```ts
const site = { scenario, operations };
const people: DecisionVariable = { name: 'people', path: 'nodes[id=pickers].size', type: 'int', min: 2, max: 8 };
const batch: DecisionVariable = { name: 'batch', path: 'operations.pickAreas[id=picks].batch', type: 'int', min: 1, max: 6 };
sweepSite(site, [people, batch], [[3, 3], [4, 3], [3, 6]], { objective: 'Late orders' });
optimizeSite(site, [people, batch], { objective: (kpis, v) => 50 * (kpis['Late orders'] ?? 0) + 30 * Number(v.people) });
```

`calibrateSite` is [`calibrate`](data.md#whole-system-calibration) for a site:
it finds the values for which the KPIs match observed ones, with the error on
holdout seeds and how tightly each value is pinned down. [Real
data](real-data.md#a-bound-on-picking-speed) uses it on a pick area.

```ts
calibrateSite(site, [{ name: 'setup', path: 'operations.pickAreas[id=picks].setupTime', min: 30, max: 600 }],
  [{ kpi: 'Orders picked / h', observed: 95 }], { budget: 60 });
```

The examples are in [`examples/operations/`](../examples/operations): a day of
booked trucks at three doors (`truck-yard`), people picking orders
(`person-to-goods`), orders promised a truck and picked in waves
(`ship-waves`), three people sharing three forklifts (`forklift-crew`), and forklifts
unloading booked trucks at two doors (`forklift-dock`). The JSON Schema is `schema/operations-v1.json`.

Times left out (docking a truck, unloading a pallet, a picker's walk and pick,
a forklift's speed, boarding, loading from staging) take built-in defaults.
[Default figures and their sources](defaults.md) lists each with a published
range and its source, or marks it an assumption. `timingPreset(scenario,
operations, 'fast' | 'slow')` sets every default you left out to one end of its
range, so a result can be given as a band (`TIMING_DEFAULTS` lists them).

## The file

```json
{
  "operations": 1,
  "docks": { "door-2": { "closures": [{ "from": 14400, "to": 18000, "reason": "leveler repair" }] } },
  "yards": [{ "id": "yard", "doors": ["door-1", "door-2"], "appointments": [{ "id": "north-1", "at": 3600, "loads": 22, "leaveBy": 7200 }] }],
  "pickAreas": [],
  "shipping": [],
  "orders": [],
  "kpis": [{ "name": "Left after their time", "count": "yard.leftLate" }]
}
```

Every part but `operations` is optional. Docks, crews and outputs are named by
their id in the scenario; `kpis` are added to the scenario's own.

In code:

```ts run
import { runOperations } from 'openflow3d/operations';

const scenario = {
  version: 1,
  nodes: [
    { type: 'dock', id: 'door', position: [0, 0, 0], mode: 'inbound', interval: 3600, output: 'stock' },
    { type: 'sink', id: 'stock' },
  ],
};
const operations = { operations: 1, docks: { door: { appointments: [{ id: 'north-1', at: 600, loads: 20, leaveBy: 1200 }] } } };
const { sim, built } = runOperations(scenario, operations, { duration: 3600 });
console.log(built.doors[0]!.visits[0]!.left, sim.metrics.count('door.leftLate'));
```

| Function | Use |
|---|---|
| `validateOperations(file, scenario)` | Every problem in either file, with its path |
| `buildOperations(sim, scenario, file)` | As `buildScenario`; also gives `doors`, `fleets`, `yards`, `pickAreas` and `shipping` |
| `runOperations(scenario, file, { duration, seed })` | As `runScenario` |
| `operationsTimeline(scenario, file)` | As `scenarioTimeline`: seekable, for a 3D view |
| `validateOperationsKpis(sim, built)` | KPIs that read something nothing records |

The classes `DockDoor`, `TruckYard`, `PickArea`, `ShipPlan` and `ManagedFleet` can also be used without a file.

### Problems in other languages

Each problem `validateOperations` finds has, beside its `path` and English `message`, a stable `code` and the values
the message names as `params`, so a page can say it in its own words. The message stays as it is.

```ts
import { validateOperations } from 'openflow3d/operations';

const [p] = validateOperations({ operations: 1, docks: { d: { appointments: [{ at: -5 }] } } }, scenario);
// { path: 'docks.d.appointments[0].at', message: 'must be a number of seconds, 0 or more',
//   code: 'bad-value', params: { field: 'at', rule: 'seconds' } }
```

| `code` | What is wrong (`params`) |
|---|---|
| `scenario` | A problem of the scenario itself: its message is the scenario validator's |
| `not-object`, `not-list`, `not-id`, `empty-list` | The value isn't of the kind needed, or a list is empty |
| `unknown-field`, `required` | A field that isn't known, or one that is missing (`field`) |
| `bad-value` | A value out of its range (`field`; `rule`: `string`, `id`, `name`, `number`, `whole`, `positive`, `seconds`, `metres`, `count`, `share`, `shares`, `zeroPlus`, `oneOf`, `both`, `dist`, `duration`, `gap`, `lines`, `rate`, `point`, `xz`, `desk`, `object`, `color`, `flag`, `skus`, `shifts`, `version`) |
| `no-such-id`, `wrong-type` | No node or other thing of that id, or one of another type (`id`, `type`, `expected`: types joined by `\|`) |
| `id-taken`, `duplicate`, `door-taken` | An id already in use, a name used twice, a door that already belongs to a yard or plan (`id`, `name`, `by`) |
| `not-after` | A time not after another (`after`: `at` or `from`) |
| `too-many`, `over-capacity`, `too-big` | Past a count or size (`max`) |
| `not-own-door`, `takes-needs-both`, `direction-required`, `no-door-suits`, `load-not-unloaded`, `staging-inbound` | Booked trucks that don't fit their doors (`id`, `direction`, `mode`) |
| `no-skill`, `no-stock`, `share-or-skus`, `low-not-below-resume`, `no-waypoint`, `charger-in-the-way` | Crews, stock and charging (`skill`, `crew`, `aisle`, `id`, `fleet`) |
| `mixed-doors`, `staging-needed`, `no-truck-to-load`, `no-share`, `plan-needed`, `output-needed` | Yards, shipping plans and their doors (`id`, `area`) |
| `not-with-list`, `shipping-needed`, `no-truck`, `one-measure` | Order lists and KPIs (`truck`, `plan`) |

## Booked trucks

```json
"docks": { "out-2": { "appointments": [
  { "id": "north-1", "at": 3600, "late": { "triangular": [-600, 0, 2400] }, "loads": 22, "leaveBy": 7200 },
  { "id": "north-2", "at": 7200, "noShow": 0.05 }
] } }
```

- `at` is the booked time in seconds. `late` is how long after it the truck comes: a distribution, below 0 for early (`uniform`, `triangular` and `choice` can go below 0; the others can't). `noShow` is the chance that it never comes.
- `loads` is how many it brings, or leaves with; by default, and at most, the dock's `capacity`. An inbound truck can have its own `load`.
- `leaveBy` is when it has to have left. Leaving later is counted, not prevented: to send trucks off part-full, set the dock's `maxDwell`.
- A dock with `appointments` no longer gets trucks by the scenario's `interval`. To have both, give an `interval` here too.
- Trucks are served in the order they arrive, not the order they were booked. Lateness and no-shows are drawn when the dock is built, so a seed always gives the same trucks.
- **Closed doors:** `closures` lists times the door takes no new truck. A truck already at the door is finished first. `door.closed` is the reason now, or null. For breakdowns, which stop the work at the door too, use the scenario's `failures`.
- **What happened to each truck:** `door.visits` has a record per truck, booked or not: `id`, `booked`, `leaveBy`, `planned`, `noShow`, the times it `arrived`, `docked` and `left`, and the loads `unloaded` and `loaded` so far. `door.visit` is the truck at the door.
- **Figures**, beside the [dock's own](equipment.md#truck-dock): counters `<id>.noShows` and `<id>.leftLate`, and the statistic `<id>.lateness` (seconds after `leaveBy`, 0 when in time).

### Unload, then load again

With `"mode": "both"` a truck is unloaded onto the dock's `output` and then takes
loads at the same door, so a slow unload makes its next load late. In the
scenario, make it an inbound dock, and let the conveyor with the outgoing loads
lead to it.

- In an appointment, `loads` is what it brings and `takes` what it leaves with (each by default the dock's `capacity`). `"direction": "inbound"` or `"outbound"` does only one of them.
- The dock's `maxDwell` counts from when the truck was empty.
- `door.mode` is what the door is doing now, `door.kind` what it is for. The counter `<id>.loaded` is the part of `<id>.loads` that went out, and a truck's record has the time it was `emptied`.

### A staging area

`"staging": { "capacity": 80, "loadTime": 12 }` on a door that loads trucks gives
it floor space where loads wait for their truck. Without it, they wait on the
conveyor.

- The door then takes loads whether or not a truck is there, up to `capacity`. A docked truck gets one every `loadTime` seconds (default 10), first come first.
- `"pallets": { "orders": 8 }` puts the orders for one truck together on pallets, here on the floor. See [Orders on pallets](#orders-on-pallets).
- `at` is the [x, z] offset of the first place from the door (default [3, 0]), `columns` how many stand side by side (default 6) and `pitch` the distance between them (default 0.8 m). `door.staging.loads` is what stands there now.

## Yards

A yard holds one queue of trucks for several docks. A truck waits until a door
that can take it is free: open, not failed, and with no truck at it. The docks
then bring no trucks of their own from the scenario (its `interval` stops).
Trucks booked on one of its doors under `docks` (its `appointments`, or an
`interval` there) still come, straight to that door and outside the yard's
queue; the door serves them and the yard's trucks one at a time, in the order they come.

- **Trucks:** `appointments` as for a dock, plus `doors` (the ones it may go to) and, when the yard's doors differ in mode, `direction`. `interval` brings trucks that aren't booked; it needs doors of one kind. A door takes a truck only if its `capacity` covers the booked `loads` and its trailer fits the `load`.
- **Which truck goes first:** `serve` is `"arrival"` (default) or `"leaveBy"`, soonest first. A truck that no free door can take doesn't hold up the ones behind it.
- **Which door it gets:** `doorChoice` is `"listed"` (default: the first free one in `doors`) or `"idle"` (the one free the longest). In code, `choose(truck, doors)` decides it yourself.
- **Figures:** counters `<id>.arrivals`, `<id>.trucks`, `<id>.noShows` and `<id>.leftLate`; statistics `<id>.wait` (seconds from arriving to being sent to a door), `<id>.yardMax` and `<id>.lateness`. `yard.visits` has each truck's record with its `door`, `yard.waiting` the trucks waiting now, and `yardsOf(sim)` every yard.
- The yard isn't drawn: a truck appears only at a door.

## Pick areas

Person-to-goods picking: people walk down rack aisles with a pick list and
bring the orders back to a desk. The people come from a
[crew](equipment.md#crew-walking-operators) in the scenario, so shifts, breaks,
skills and fatigue apply, and the same crew can also work at stations.

```json
"pickAreas": [{ "id": "picks", "position": [0, 0, 0], "aisles": 5, "bays": 14, "levels": 3, "crew": "pickers",
                "batch": 3, "route": "short", "slotting": "near", "pickTime": { "lognormal": [12, 4] }, "output": "belt" }],
"orders": [{ "rate": 110, "lines": { "uniform": [1, 6] }, "skus": { "count": 400, "zipf": 1 }, "area": "picks" }]
```

- **Layout.** Aisles run along the area's x axis, `aislePitch` apart, with a cross-aisle at the front and the back and a rack on either side of each. `desk` is where tours start and end.
- **A tour.** The picker takes up to `batch` waiting orders at the desk (`setupTime`), walks to each line's place, picks it (`pickTime`) and returns to the desk (`dropTime`). Walks follow the aisles, never through a rack.
- **Waiting for a full batch.** With `batchWait` (seconds, since 1.1), a picker isn't called while fewer than `batch` orders are waiting, until the oldest of them has waited that long; then the picker takes what is there. The default, 0, calls a picker at once, as before. Longer waits make fuller tours (less walking per order) and later orders: sweep it against your due times.
- **Routes.** `serpentine` goes up one aisle and down the next. `return` goes in and comes out at the front. `short` takes the best of those two and a nearest-next tour, improved by swapping stops: never longer than either, though not proven the shortest.
- **Places.** `slotting` is `"spread"` (default) or `"near"`: best sellers closest to the desk. An item's place follows the number at the end of its SKU; in code, `locate` sets it yourself.
- **Riding.** For pickers on an order-picking truck, give their crew the truck's speed.
- **Figures:** counters `<id>.lines` and `<id>.tours`, statistics `<id>.tourTime`, `<id>.tourDistance` and `<id>.tourLines`, and `orders.completed` and `orders.cycleTime` as for goods-to-person picking.

Not modelled: people waiting for one another in an aisle, a pick time that
depends on the level (give a longer `pickTime` for high racks), and stock
running out.

## Shipping

A shipping plan promises each order a truck when it is placed, releases orders
for picking in waves, and sees that each truck gets its own orders. The rest of
the way is the scenario's: the pick area's `output`, packing stations, and
tracks that lead to the doors.

```json
"docks": { "door-1": { "staging": { "capacity": 80 }, "appointments": [{ "id": "north-1", "at": 4200, "leaveBy": 7200 }] } },
"shipping": [{ "id": "ship", "doors": ["door-1"],
               "services": [{ "name": "express", "share": 0.3, "lead": 4500 }, { "name": "standard", "share": 0.7, "lead": 7200 }],
               "waves": { "every": 1800, "ahead": 7200 } }],
"orders": [{ "rate": 60, "skus": { "count": 400 }, "area": "picks", "shipping": "ship" }]
```

- **Doors** are docks that load trucks, each with a staging area and with booked trucks that have a `leaveBy`. Those trucks are what can be promised, so trucks by `interval` or booked at a yard don't count.
- **Services.** Each order gets one at random, by `share`. It goes on the first truck that has room and leaves at least `lead` seconds after the order is placed, at one of the service's `doors` if it lists any. An order is one load; a truck has room for its `loads` (`takes` at a "both" door).
- **Waves.** Every `every` seconds, orders whose truck has to leave within `ahead` seconds are released for picking, soonest truck first. Without `waves`, an order is released when it is placed.
- **When a truck leaves.** At its `leaveBy`, with what is staged for it by then (a truck that docks later takes what is staged when it docks, and orders staged while it loads wait for another truck); sooner if it is full, or if all its orders are on board and no new one could still make it. With `"hold": true` it waits for all its orders. The dock's `maxDwell` still sends it off.
- **Missed it.** An order left behind, or whose truck never came, moves to the next truck: once picked, at the same door. With no truck left it is stranded, and stays in the staging area if it was already picked. A truck that is only late keeps its orders.
- **Figures:** counters `<id>.orders`, `<id>.unplanned` (no truck could take it, so it isn't picked), `<id>.waves`, `<id>.shipped`, `<id>.late` (left after the time first promised), `<id>.moved` and `<id>.stranded`; `<id>.<service>.shipped` and `<id>.<service>.late` for one service; and the statistic `<id>.lateness` (seconds). `plan.records` has each order's truck, door and promised time, and when it was placed, released, picked, staged, loaded and gone.

A staging area full of loads for later trucks keeps out those for the one at the
door, and warns. Release orders later (a shorter `ahead`) or give it more room.

### Orders on pallets

With `"pallets": { "orders": 8 }` in a door's `staging`, an order that reaches
the door is put on a pallet with others for the same truck:

- A pallet is one load: it takes one place on the floor, one of the truck's `loads` and one `loadTime`. A truck booked for 20 `loads` has room for 160 orders.
- It is loaded once it is full. One that isn't full is loaded when no more orders can come for its truck, or just in time for its `leaveBy`; with `"hold": true`, only when all its orders are there.
- Orders on one pallet stay together. If the truck leaves without it, the whole pallet moves to the next truck at that door with room for all of it.
- `length` and `width` are its footprint (default 1.2 × 0.8 m), and places stand 1.3 m apart unless you set `pitch`. Its height follows from the orders on it.
- The counter `<door>.pallets` is the pallets loaded and the statistic `<door>.palletOrders` the orders on each. Each order still has its own record in `plan.records`.

Putting an order on a pallet takes no time or person of its own; add it to the
packing time. Orders aren't sorted by size or weight, and a pallet isn't
checked for either.

Not modelled: changing a wave by hand.

## Drivers and charging

By default a fleet's vehicles drive themselves and never run down. Both can be
changed for any fleet in the scenario:

```json
"fleets": { "forklifts": {
  "drivers": { "crew": "floor", "crewSkill": "forklift", "boardTime": 15 },
  "battery": { "runtime": 14400, "chargeTime": 5400, "chargers": ["p1", "p2"] }
} }
```

- **Drivers.** A vehicle moves loads only with someone from the crew aboard, so three people with one forklift do one forklift's work. When loads wait, a free person walks to the nearest free vehicle and gets on (`boardTime`, default 10 s). They stay on while there is another load to move, and get off when there is none, or when a break, the end of the shift or a task with a higher priority is due. The load on the forks is always delivered first. The same crew can also pick or work at stations.
- **Battery.** `runtime` is seconds of driving and handling on a full battery; standing still uses none. At `low` (default 0.2 of full) a vehicle finishes its job and goes to the nearest empty charger. From `resume` (default 0.8) it can be given work again. `start` is what each vehicle starts with, so they don't all run low together.
- **Chargers** are waypoints, each for one vehicle. Keep them off the through lanes. A vehicle with nothing to do at a charger charges too, so chargers make good `homes`.
- **Changing batteries.** With `"swap": { "time": 300, "spares": 2 }` a low vehicle gets a charged battery at a charger in `time` seconds and drives off with it full. The one taken out charges beside it for as long as it needs and is the next spare; a vehicle waits while none is charged. `spares` are the batteries beyond those in the vehicles (default 1). Only a low vehicle changes its battery, and `resume` isn't used. Nobody is needed to change it. Counter `<id>.swaps`, statistic `<id>.swapWait` (seconds waited for a charged one), and in code `fleet.charged`.
- **Figures:** counters `<id>.charges` and `<id>.flat` (ran empty before it reached a charger: it warns and drives on) and the statistic `<id>.chargeTime`. Waiting for a driver shows in the crew's `taskWait` and `walkTime`. In code, `fleet.charge(i)`, `fleet.charging(i)` and `fleet.driver(i)`.

A person or a vehicle can be `away` for a while, whether or not the fleet needs
drivers: maintenance, a late start, a hired truck that comes at noon. Both are
counted from 0, and finish what they are doing first. Without `to` it is to the end.

```json
"fleets": { "forklifts": { "away": [{ "vehicle": 2, "from": 7200, "to": 10800, "reason": "daily check" }] } },
"crews": { "floor": { "away": [{ "person": 0, "from": 0, "to": 3600 }] } }
```

One person can also have `hours` of their own in place of the crew's shifts, in
seconds of the day: `"hours": [{ "person": 2, "shifts": [[21600, 50400]] }]`.

Not modelled: a driver for the short moves an empty vehicle makes to get out of
another's way, including off a charger (it makes them by itself).

## What everyone did

`recordActivities` keeps a record of every task: a person's, a move of one load by
a vehicle or a machine, and the work of a station, machine or dock door on one. It only watches, so the run's results are
the same with it or without it.

```ts
import { activitiesCSV, buildOperations, recordActivities } from 'openflow3d/operations';

const site = buildOperations(sim, scenario, operations);
const log = recordActivities(sim); // after building, before running
sim.run(8 * 3600);

log.rows({ order: 'orders/12' });           // all that was done for order 12
log.rows({ actor: 'pickers', from: 3600, to: 7200 });
log.at(5400);                               // the tasks under way then, each with `doing`: travel or handling
activitiesCSV(log.rows());
```

On the command line: `openflow3d run site.json --operations ops.json --activities
tasks.csv` (or `.json`). It works for a scenario without operations too.

- Each row has the `actor`, the `place`, the `load`, `orders` and `sku` it was for, when it was asked for (a move: when the load came to the pickup), when it started and ended, and its seconds of `travel` and `handling`. Travel includes waiting for traffic and for room at the drop-off.
- A row without an `end` is still in hand. `dropped` marks a move that was given up, because the vehicle failed, handed it over or found nothing to collect.
- A vehicle that needs a driver gives two kinds of rows: the driver's one long task from getting on to getting off, and the vehicle's moves.
- Orders are known for pick tours and for loads whose `data.order` says so. They are named by stream and number, `orders/12` (`orderKey`), as each stream numbers its orders from 1; `rows({ order: 12 })` takes number 12 of any stream.
- `work` says what a machine or door did, also as a filter: `rows({ work: 'retrieve' })`. See the table below.
- The newest 250,000 tasks are kept (`maxRows`); `log.dropped` counts the rest.

| `work` | `actor` | What it is |
|---|---|---|
| none | `pickers/person/0`, `amr/vehicle/2`, `pack1` | a person's task, a vehicle's move, a station's work |
| `store`, `retrieve`, `relocate` | `aisle1/shuttle/3`, `aisle1/lift/0` | a move inside a storage aisle; `relocate` clears the way to a load behind |
| `ride` | `lift1`, `sorter1` | up or down a lift, with its wait at the inlet as `asked`; or round a sorter, from induct to chute |
| `stack`, `unstack` | `pal1`, `depal1` | one load put on a pallet; one pallet emptied |
| `pick` | `gtp1` | one line at a workstation, about the order's load, with its `sku` |
| `load`, `unload` | `door1` | one load into or out of a truck |

A lift that carries several loads gives a row for each, so their times overlap:
don't add them up for how busy it was (`busyTimes` has that). Unloading includes
waiting for room behind the door. Conveyors have no rows; a load's own history
has when it entered each.

## What belongs together

`recordLinks` keeps track of which truck, load, order and item belong together,
so that selecting one finds the others.

```ts
import { buildOperations, recordLinks } from 'openflow3d/operations';

const site = buildOperations(sim, scenario, operations);
const links = recordLinks(sim, { shipping: site.shipping }); // after building, before running
sim.run(8 * 3600);

links.related({ truck: 'noon' });       // { trucks, loads, orders, skus }
links.related({ order: 'orders/12' });
links.related({ sku: 'SKU-0007' });
links.order('orders/12')?.shipping;     // the truck it was promised, and when it was picked, staged and loaded
```

- `related` looks down from what you give it (a truck's loads, what they carry, their orders, the items) and up (an item's orders, their loads, the trucks), but not back down again. One case finds its pallet and truck, not the cases beside it.
- Loads stay known after they have left. A pallet knows the cases stacked on it, and a case the pallet it was taken off.
- A truck is known once it has been called to a door. The truck an order is promised to is in `order.shipping` before that.
- The newest 100,000 loads and orders are kept (`maxRecords`).

Not linked: the orders that goods-to-person stations pick from totes, trucks at
docks the operations file doesn't name, and, in a run with `loadHistory: 0`,
loads to the truck or pallet they came from.

## Stock held back

Some stock is in the rack but can't be picked: damaged, or waiting for a check.

```json
"stock": { "aisle-1": { "hold": [
  { "reason": "damaged", "share": 0.02 },
  { "reason": "quality check", "skus": ["SKU-0003"], "until": 7200 }
] } }
```

`share` is of the loads the aisle starts with, drawn at random; `skus` takes all
loads of those items. Picking passes them over until `until`, or for good. They
still take up places and are still moved out of the way in a rack two deep. An
order line for an item of which all stock is held waits, as for one out of stock.

This is for storage aisles with a `fill`. The places of a pick area don't run
out, so they can't be held. In code: `aisle.hold(load, reason)`.

## Your own trucks and orders

`openflow3d import-operations` reads booked trucks and order lines from CSV, as a
yard, transport or warehouse system exports them, and writes a new operations file:

```sh
openflow3d import-operations site.json --operations ops.json \
  --trucks trucks.csv --orders orders.csv \
  --docks "D1=door-1,D2=door-2" --start "2026-03-02 06:00" -o monday.json
openflow3d run site.json --operations monday.json
```

`ops.json` says how the site is run: staging, pick areas, shipping. The trucks in
the file replace **all** its booked trucks, with their `late` and `noShow`, and
the orders replace those of the pick area. In code it is `importOperations`.

- **Trucks,** one a row: the truck and its arrival, and if there are such columns its door, time to leave by, direction, and loads (`loads`, and `takes` for those it leaves with).
- **Orders,** one line a row: the order and item, and if there are such columns the time it came in and the truck it goes on. Without a time, all orders are there from the start.
- **Columns** are found by their usual names ("Dock Door", "ETA", "Order No"). The command lists those it read nothing from. In code, `columns` names them yourself.
- **Times** are `2026-03-02 14:30`, with or without an offset, `14:30` on the first day, or seconds. Dates such as 02/03/2026 are refused, as they can mean two days. Time 0 is `--start`, or midnight before the earliest date in the files. A `--start` with an offset (`2026-03-02 06:00+01:00`) sets the clock: `14:30` and dates written without an offset are read on it.
- **Nothing is guessed.** A row that can't be used is left out and listed with its line and the reason: an unknown door, a truck listed twice or too big for the door, a time that can't be read. An order for a truck that isn't booked stays, and goes on the first truck that can take it. With `--strict` any such row means nothing is written.

Quantities of order lines aren't used: a line is one stop of a picker. An order
list can also be written by hand, as `list` in place of `rate` and `skus`:

```json
"orders": [{ "area": "picks", "shipping": "ship", "list": [
  { "id": "SO-1042", "at": 600, "skus": ["SKU-0007", "SKU-0031"], "truck": "north-1" }
] }]
```

`examples/operations/import/` has invented exports for the `ship-waves` site, and `gate.csv`, the trucks that have come, for `truck-yard`.

Each row `importOperations` reports has a `code` and `params` beside its message, for a page in another language:
`missing` (`field`), `duplicate` (`truck`, `line`), `unreadable`, `bad-date`, `bad-clock` or `before-start` (a time:
`field`, `value`), `bad-direction` and `bad-count` (`field`, `value`), `no-dock` (`door`), `no-door` (`yards`),
`refused` (the validator refused the truck: `truck`, `field`, and `reason`, its code), `left-out` (`order`, `line`),
`no-truck` and `no-plan` (`order`, `truck`, `plan`), `other-truck` (`order`, `truck`, `said`). What it throws has a
`code` and `params` too: `no-files`, `invalid`, `bad-start` (`value`), `which-area`, `no-area`, `no-such-area`
(`area`), and from reading a file (`importArrivals` and stock scans too) `not-text`, `empty-file`, `no-column`
(`column`) and `missing-column` (`field`).

## Will it leave on time?

```sh
openflow3d forecast-trucks truck-yard.json --operations truck-yard-operations.json --now 7200
```

Times on the command line (`--now`, `--until`, `--ahead` here and in
`plan-actual` and `handover`; `--delay` and `--arrives` in `delay-impact`)
are seconds (`7200`), a clock time of simulated time (`2:00`) or a duration
(`120m`, `2h`), the same in every command.

`forecastTrucks` runs the site up to `now`, then 40 times on from there, each
time with other luck: trucks that haven't come may be late or never come,
equipment may break down, other orders come in. For every booked truck it gives:

- **`now`**: due, waiting in the yard, at the door, left, or known to be missing.
- **`leaves`**: when it pulls away. One run in ten is before `early`, half before `middle`, nine in ten before `latest`.
- **`late`**: the chance that it comes but leaves after its `leaveBy`, with the 95% range that 40 runs can tell. More `seeds` narrow it: none late in 40 runs still means up to 9%.
- **`missing`**: the chance that it never comes. That isn't counted as late.
- **`short`**: for a truck of a shipping plan, the chance that it leaves without some of its orders. From its `leaveBy` such a truck takes only what is staged for it and goes, so this says more than `late`, unless the plan has `hold`.

What has happened by `now` is the same in all runs, and the future isn't known
from it: arrivals and breakdowns drawn earlier are drawn again, given that they
haven't come yet (`sim.reseed`). Work already under way keeps the end it had.

`now` is a moment of the simulated day, and the trucks that have come by then are
those that came in the model. For a real site, say which have really come:

```sh
openflow3d forecast-trucks site.json --operations monday.json --now 9000 --arrivals gate.csv --start "2026-03-02 06:00"
```

`gate.csv` has a truck a row, with the time it came, or nothing for one that
hasn't. A `status` column may say "cancelled" or "no show". Columns and times
are read as for [your own trucks and orders](#your-own-trucks-and-orders), and
rows for trucks that aren't booked are left out and named. In code:

```ts
import { forecastTrucks, importArrivals } from 'openflow3d/operations';

const { arrivals, issues } = importArrivals(operations, csv, { start: '2026-03-02 06:00' });
forecastTrucks(scenario, operations, { now: 9000, arrivals });
// or by hand: [{ truck: 'north-1', came: 7_500 }, { truck: 'north-2', missing: true }]
```

- **A booked truck that isn't in the list hasn't come yet.** Its arrival is drawn from what its booking still allows. The later it is, the more likely it is that it never comes, if the booking has a `noShow`. One that is later than its `late` allows is taken not to come at all, or right away if it has no `noShow`, so give `late` a range that fits your trucks.
- **`arrivals` goes into `planAgainstActual` and `handover` too**, and `--arrivals` into `plan-actual` and `handover`.
- **The rest is still the model's:** how far the work at the doors is, who is at work, and which orders are picked. The forecast is as good as the model and its bookings.
- **From a feed of what really happens**, `LiveSite` keeps the doors, trucks, orders and stock as a site's systems tell them, and `live.forecastTrucks()` starts from there: a truck at a door goes on with the loads it has left. See [a live site](live-site.md).

## Plan against actual

```sh
openflow3d plan-actual truck-yard.json --operations truck-yard-operations.json --now 9000
```

`planAgainstActual` adds up the loads of all booked trucks with a `leaveBy`:
those booked, those done by `now`, and a forecast over 20 runs on from there. A
load counts as booked when its truck has to have left, so being ahead is normal,
and being behind means that trucks are late. An order counts with the truck it
was first planned on, and as done on any.

It gives how far `behind` the work is now, when it is `level` again, how often it
`never` is before the runs stop, and the `worst` point still to come: a site can
be ahead now and far behind an hour later. `<PlanChart plan={...} />` draws it.

## Shift handover

One page to print for the next shift: where the site stands against its
bookings, what to do first, each door, the trucks of the next hours, orders that
are late, work needed against possible, who and what is out, and room for notes.

```sh
openflow3d handover truck-yard.json --operations truck-yard-operations.json --now 21600 -o handover.html
```

```ts
import { handover, handoverPage } from 'openflow3d/operations';

const h = handover(scenario, operations, { now: 21_600, ahead: 4 * 3600 });
h.tasks; // most pressing first: { kind: 'at risk', what: 'T14', to: 13_380, chance: 0.4 }, …
const html = handoverPage(h, { formatTime, strings });
```

What to do first, in this order: trucks held up for two minutes or more because
the way out is full, doors out of order, trucks that can't be ready in time, orders past their promised
time, trucks with a chance of 20% or more to leave late, and hours with more
work than a crew or fleet can do on most days.

What has happened is one run up to `now`, with the scenario's seed or yours; it
isn't your real site. What is to come is a forecast over 10 runs (`seeds`), so
chances are rough (20% is two runs of the ten); give more seeds for closer ones.
It takes some 20 runs of the hours shown, which is half a minute for a site with
many orders: in a page, do it in a worker. `now` and `ahead` are in seconds, and together
can't be more than 30 days, the longest a run can be. The page lists 14 trucks and 12 late
orders at most (`trucks`, `orders`) and says how many more there are. With
`strings` give only the texts you change, of a group of names (`head`,
`doorStatus`) too.

## Needed against possible

```sh
openflow3d work-by-hour forklift-crew.json --operations forklift-crew-operations.json
```

`workByHour` runs the site 8 times and gives, for every crew and fleet and each
hour (`every`), in hours of work by one person or vehicle:

- **`needed`**: the work, travel included, as if someone had always been free the moment it was asked for. In a period of an hour, 4.2 is 4.2 people busy all the time.
- **`possible`**: the time people were on shift and not on a break; for vehicles, not failed and not away to charge.
- **`done`**: the work done.
- **`carried`**: what was asked for and isn't done by the end of the hour. It is the `carried` before, plus `needed`, less `done`.
- **`short`**: how often more was needed in that hour than was possible. Work can also be carried on without that, if it all comes at the end of the hour.

It works without an operations file too. Keep in mind:

- The work comes from the runs, so `needed` depends a little on who is there: with few pickers, orders queue, tours carry more of them, and the same orders take less walking. To see what more people would do, run it with more people.
- Work that doesn't reach a team isn't counted, such as loads held up on a conveyor because a pickup is full.
- How long work takes that is still waiting when the run ends is a guess: the mean for that place.
- A crew is counted as a whole. If only one person has a skill, look at that work in the task record.

## What went wrong?

```sh
openflow3d find-problems truck-yard.json --operations truck-yard-operations.json --seed 5
```

`findProblems` runs the site once and lists its problems, worst first. Each has
how much (`seconds`), when it was at its worst (`from`, `to`), where (`place`,
`position`) and the figures it rests on (`evidence`):

| Problem | Listed when | Evidence |
|---|---|---|
| `late` (level 1) | A truck left after its `leaveBy`, or is still there | `leaveBy`, `left`, `cameAfterBooked`, `waitedForDoor` |
| `left behind` (1) | A truck left without orders planned on it | `orders`, `stillHere` (not shipped by the end), `noTruckLeft` |
| `short-handed` (2) | In some quarter of an hour a crew or fleet had more work than it could do | `needed`, `possible` (seconds, until it has caught up), `more` (people or vehicles, at least), `longestWait` |
| `blocked` (2) | A station couldn't hand its load on, or a door couldn't unload as the way out was full, for 5% of its time | `share`, `times` |
| `congested` (2) | Vehicles waited for each other for 5% of the time they worked | `share`, `here` (seconds at that waypoint) |
| `idle` (3) | A crew or fleet had nothing to do for half its time | `share`, `size` |

Level 1 is what a customer notices, 2 what holds work up, 3 what isn't used.
Loads that queue on a conveyor aren't a problem of their own: look for what is
blocked or short-handed behind them. It is one run, so one day's luck; look at a
few seeds before you act on it. It is the same run as
`why-late` with the same seed, so you can ask that about a truck listed here.

In 3D, go to the moment and the place:

```ts
import { showProblem } from 'openflow3d/operations/three';

const { problems } = findProblems(scenario, operations);
const view = new FlowView({ container, source: operationsTimeline(scenario, operations) });
showProblem(view, problems[0]!);
```

### What limits it?

`explainBottleneck(scenario, operations, { seed?, duration?, warmup?, streams?, interval? })` is the MCP server's
`explain_bottleneck` with an operations file, as a function: it runs the site and gives the utilisation of every
part after the warm-up, the shifting-bottleneck shares (how long each part was the busiest fully busy one), whether
it keeps up, a short explanation in English, and the KPIs of both files. The same result as the server's, and with
`operations` undefined the same as the assistant's tool for the scenario alone (`openflow3d/assistant`). `duration`
is at most 2,592,000 s (30 days, `SCENARIO_LIMITS.maxDuration`), as in a scenario; longer is a RangeError. An
invalid scenario or operations file is a ScenarioError whose message says which file.

```ts no-check
import { explainBottleneck } from 'openflow3d/operations';

const r = explainBottleneck(scenario, operations, { duration: 14_400, warmup: 1800 });
console.log(r.explanation, r.bottlenecks[0]?.id, r.keepingUp);
```

## Why was it late?

```sh
openflow3d why-late truck-yard.json --operations truck-yard-operations.json --seed 5
```

```
T11 at door3, left 3:25, 20 min late
  booked 2:15 to 3:05, with 25 min to spare
  2:15  came 27 min after its time
  2:42  waited for a door 18 min longer than needed
          T12 was at door3 for 18 min of it
```

`whyLate` runs the site once and follows one truck (`--truck`, by default the one
that is most late). Each step has the time it needs with nothing in the way, and
what it lost beyond that and why. What the steps lost, less what the booking had
to spare, is how late it left. It then gives:

- **The chain:** if it waited for a door, the truck that stood there, and the one before that, back to where it began.
- **Held up by it:** the trucks behind it at its door that had to wait longer, and the orders it left without or took too late.
- **What would have helped:** its own booking or that of a truck in the chain 15, 30, 60 or 120 minutes earlier, and one or two more people or vehicles in each crew and fleet from 2 hours before it is booked. Of each kind, the smallest that gets it away in time. Each is then run on 10 days (`--seeds`), as a change that helps on one day may not on others, or may make other trucks late.

It only tries those changes; `try-changes` takes any. It says that a truck left
without orders, but not why: for that, look at the orders' task record. The runs
use separate random streams, so the truck that is late can be another than in
`run` with the same seed.

## What if?

```sh
openflow3d try-changes forklift-crew.json --operations forklift-crew-operations.json \
  --changes forklift-crew-changes.json
```

The file has plans to try, each a name and a list of changes made together:

```json
[{ "name": "Late shift gets help", "changes": [
  { "add": "forklifts", "from": 61200 },
  { "truck": "north-4", "at": 64800, "leaveBy": 68400 }
] }]
```

| Change | What it does |
|---|---|
| `{ "add": "forklifts", "count": 1, "from": 61200, "to": 72000 }` | More vehicles in a fleet, or people in a crew, for that time |
| `{ "out": "forklifts/vehicle/2", "from": 0, "to": 3600 }` | Out of use: a vehicle, a person (`pickers/person/0`), a dock (takes no new truck), or other equipment, named as in a scenario's `failures` |
| `{ "shift": "pickers", "by": -3600 }` | Move a crew's shifts; below 0 is earlier |
| `{ "hours": "pickers/person/2", "shifts": [[21600, 50400]] }` | Other shifts for one person |
| `{ "truck": "north-4", "at": 64800 }` | Book it for another time (`at`, `leaveBy`) or other doors (`doors`), or take it off the list (`cancel`) |
| `{ "truck": "north-4", "delay": 1800 }` | It comes 30 minutes later than it would have; its booking and `leaveBy` stay, so it counts as late if it leaves after them. Or `"arrives": 7200`: it comes then for sure. See [a truck running late](#a-truck-running-late) |

`tryChanges` runs the site as it is and with each plan, 10 times, in pairs that
have the same luck: the same trucks are late by as much, the same orders come
in, the same equipment breaks down. So the difference is the change. It gives
the mean of each KPI, the difference with its 95% interval, and whether that is
more than chance. Beside the KPIs of the files it gives the trucks that leave
late, and how long work waits for each crew and fleet.

- `applyChanges` gives the changed scenario and operations, to save, look at or run.
- The runs use separate random streams (docs/statistics.md), so figures differ a little from `run` with the same seed. How long a pick or a process takes is drawn as it comes up, so that isn't the same for each order in both runs.
- With many figures and plans, one in twenty looks like more than chance when it isn't.
- New vehicles start at the free waypoints after the `homes`, so a fleet needs room for them. A new person gets the next skills in the crew's list.

## A truck running late

A carrier calls: the truck booked for 1:14 will be 45 minutes late. What does
that do to the doors, the work and the trucks after it?

```sh
openflow3d delay-impact forklift-dock.json --operations forklift-dock-operations.json \
  --truck R05 --delay 45m
```

`delayImpact` runs the site as it is and with the truck late, in pairs of runs
with the same luck, as [`try-changes`](#what-if) does: the other trucks are
late by as much, the same orders come in and the same equipment breaks down.
So every difference is the delay's. The truck keeps its booking and its
`leaveBy`; in a run where it would not have come, it still doesn't. It gives:

- **`summary`**: a few lines in plain words, the most important first. **`summaryCodes`** has each line as a stable `code` and the values it names (`params`; times in seconds), in the same order, for a page in another language: `delayed` or `arrives`, `no-show-same`, `no-show-gone`, `no-show`, `not-come`, `leaves-late`, `more-wait`, `door-busier`, `team-waits`, `orders-slip`, `pushed`, `chain`, `absorbed`, `fix` and `no-fix`.
- **`delayed`**: the late truck itself: when it came and left, as it is and with the delay, over the runs it came both ways (`came`); the runs it came in (`comes`) and didn't come at all (`noShows`) on each side, the rest being runs it hadn't come by the end; and its chance of leaving after its `leaveBy`, of the runs it was coming both ways (`due`). A truck that hasn't come or left by the end of the run, after its `leaveBy`, counts as late.
- **`doors`**: for each door, how long a truck stood at it as it is and with the delay, with the difference and its interval, and how often the late truck went to it. **`waited`**: every truck that waited a minute or more for a door, with the dock or yard it is booked at (`at`), how often and how long, and `new`, the runs in which it waited only with the delay.
- **`teams`**: how long work waited for a person or vehicle of each crew and fleet. **`orders`**, with a shipping plan: orders and lines late a run, orders not on the truck they were promised, and each order that slips, with its truck and the one it goes on instead.
- **`departures`**: every truck booked after it, and any other whose departure moved: when it leaves as it is and with the delay (mean and interval), and its chance of leaving late before and after. **`pushed`** are those the delay makes late, **`chain`** which truck held up which at a door, as [`why-late`](#why-was-it-late) follows it.
- **`fix`**: the smallest change tried that brings the rest of the schedule back, so that no more of the other trucks leave late than without the delay. It tries what `why-late` does: a truck it holds up booked 15, 30, 60 or 120 minutes earlier, or later with its `leaveBy`, the late truck or one it holds up at another door of its yard, and one or two more people or vehicles in each crew and fleet. Each is first tried on the run the delay hurts most, then checked on every seed; `fixes` has the smallest of each kind, best first.

`--arrives 2:15` (or `arrives` in seconds) says when it comes, for sure. In
code:

```ts run
import { delayImpact } from 'openflow3d/operations';

{
  // One door; A unloads 10 pallets from 0:10, B comes at 0:30.
  const site = { version: 1, duration: 7200, nodes: [{ type: 'dock', id: 'd', position: [0, 0, 0], mode: 'inbound', interval: 3600, capacity: 24, handlingTime: 60, output: 'out' }, { type: 'sink', id: 'out' }] };
  const day = { operations: 1, docks: { d: { appointments: [{ id: 'A', at: 600, loads: 10, leaveBy: 2400 }, { id: 'B', at: 1800, loads: 10, leaveBy: 2700 }] } } };
  const late = delayImpact(site, day, { truck: 'A', delay: 900, seeds: [1, 2] });
  console.log(late.summary.join('\n'));
  console.log(late.pushed, late.fix?.change); // ['B'] { truck: 'B', at: 900 }
}
```

**On the invented forklift site.** `forklift-dock` is a made-up site: fourteen
trucks in four hours share two receiving doors (every third trailer fits only
door-1), and three people drive three forklifts that take the pallets away.
With R05 45 minutes late, the command above gave this on 10 pairs of runs
(simulated, not measured anywhere):

```
R05 comes 45 min later than it would have; it stays booked for 1:14, to leave by 1:59.
It leaves after its time in 10 of 10 runs, against 0 as it is.
6 more trucks wait for a door: R13 (in 2 of 10 runs), R10 (in 3 of 10 runs), R09 (in 2 of 10 runs), R11 (in 5 of 10 runs), R12 (in 2 of 10 runs), ….
The delay makes 2 other trucks leave late: R13 (0 → 2 of 10 runs), R08 (0 → 1 of 10 runs).
R10 waits for R05 at door-1 (in 3 of 10 runs), and that goes on to R08, R09, R12.
Smallest fix tried: book R08 for 2:55, to leave by 3:40. Other trucks late a run: 0.1 as it is, 0.4 with the delay, 0.1 with this.

```

Each truck has 45 minutes from its booking to leave, and unloading a pallet
takes a minute, so a truck of 18 to 24 pallets has some slack but not much.
R05 now comes about when R08 is due, and it takes door-1 ahead of R10 in 3 of
the 10 runs; the waits then pass along the queue at both doors, and R08 and
R13 leave late in some runs where they didn't before. Booking R08 for 2:55
instead of 2:21 (to leave by 3:40) brings the other trucks back to 0.1 late a
run, as without the delay. Booking R10 an hour earlier helps but not enough
(0.3). The CLI lists each door, the waits, the work, every departure, the
knock-on from truck to truck and each fix it found; `--json` gives all of it.
These are runs of a model whose figures are invented: a real site gives other
numbers.

- It takes two runs a seed, and for a fix some 30 more on one seed and 10 on each fix found: the longer the more fixes it finds and checks (about a minute for this site on a laptop). `--no-fixes` (`fixes: false`) skips the search.
- The same change works in `tryChanges` and `applyChanges`: `{ "truck": "R05", "delay": 2700 }`. In the operations file it is the appointment's `delay`, in seconds, on top of its `late`.
- A truck that comes late but in time for its slot, with slack behind it, changes nothing: the report says the rest of the schedule absorbs it.
- `chain` follows trucks that waited at a door for another. A delay can also make others late through the work, such as forklifts busy with its pallets when the next truck comes: those are in `pushed` and `teams`, not in `chain`.
- The MCP tool `delay_impact` gives the same, with lists cut at `top` rows.

## Running in steps

`tryChanges`, `delayImpact`, `planAgainstActual` and `forecastTrucks` run many simulations in one call, which holds up a page for that long. Each has an `…Async` form (since 1.1) that runs one simulation at a time, gives the page a turn after each, reports progress and can be stopped. It returns the same result as the one-call form:

```js
import { forecastTrucksAsync } from 'openflow3d/operations';

const stop = new AbortController();
const forecast = await forecastTrucksAsync(scenario, operations, { now: 3600 }, {
  onProgress: ({ done, total }) => (bar.value = done / total),
  signal: stop.signal, // stop.abort() rejects the promise with an AbortError
});
```

While `delayImpact` looks for fixes, `total` changes as it learns how many runs are left. For a worker that wants to decide when to run the next simulation, the `…Steps` forms are generators: each `next()` runs one simulation and yields `{ done, total }`, and the result is the generator's return value. `runSteps(steps, { onProgress, signal })` and `drain(steps)` run one for you.

## Planned maintenance

```sh
openflow3d maintenance forklift-crew.json --operations forklift-crew-operations.json \
  --jobs forklift-crew-maintenance.json --days 14
```

The file lists what takes equipment out of use:

```json
[
  { "what": "forklifts/vehicle/*", "at": 0, "takes": 600, "every": 1, "reason": "daily check" },
  { "what": "forklifts/vehicle/*", "at": 3600, "takes": 14400, "first": 2, "every": 14, "turn": "days", "reason": "service" }
]
```

- `what` is a vehicle, a dock, or other equipment, named as in a scenario's `failures`. `/vehicle/*` is every vehicle of a fleet, one after another; a list works the same way. With `"turn": "days"` the next one is done the next day.
- `at` is seconds after the start of the day, `takes` seconds for each; it may last for days. `first` is the first day (from 0) and `every` the days between; without `every` it is done once.
- A job on equipment that another job has out of use the whole time is not listed that day (a daily check on a vehicle in the workshop all day).

`maintenanceCalendar` gives each day what is out of use and when, and the hours
that leave too little because of it: **short**, if the work needs more than is
left, or **tight**, if it needs more than 85% of it. A truck booked at a dock
that is out of use is listed too, and one booked at a yard when every door it
may go to is. The work of each hour comes from
[work-by-hour](#needed-against-possible), and every day is taken to have the
same. Vehicles with a battery count for the share of the time they can drive, as
with fewer of them there are no quiet moments to charge in; for an outage of an
hour or so that is on the safe side. Other equipment is only listed, as nothing says how much of it is needed.

It is a sum, not a run. To see what such a day would be like, give its `changes`
to `tryChanges`.

## Screens

`openflow3d/operations/react` (React 18 and 19) has screens that follow a view:

```tsx
import { OpenFlowView } from 'openflow3d/react';
import { DoorBoard, TruckLists } from 'openflow3d/operations/react';
import { doorMarkers } from 'openflow3d/operations/three';

const timeline = operationsTimeline(scenario, operations);
const site = () => timeline.context;

<OpenFlowView source={timeline} onReady={(view) => view.setMarkers(doorMarkers(site))}>
  <DoorBoard site={site} />
  <TruckLists site={site} forecast={forecastTrucks(scenario, operations).trucks} />
</OpenFlowView>;
```

- **`<DoorBoard>`**: a card per door: free, booked, backing up, unloading, loading, ready to leave, blocked, pulling away, closed or out of order; its truck, loads done, when that has to leave, when it can be ready at the soonest, and the next truck. `onSelect` makes the cards buttons.
- **`<TruckLists>`**: the booked trucks, inbound on the left and outbound on the right. A truck that does both is one row, joined by a line. With `forecast` it shows the chance that each leaves late; `keep` leaves out those long gone.
- **`<OrderProgressChart>`**: how many orders are planned, being picked, picked, at the door, on the truck and shipped, and how many are late: a row for each service level, or with `by` each `"wave"` or `"truck"`. As data: `orderProgress`.
- **`<PlanChart>`**: [plan against actual](#plan-against-actual), with the forecast as a line and the range of 8 in 10 runs. It doesn't follow the view: give it a new `plan` when you want it later in the day. Arrow keys read it, and a button shows it as a table.
- **`<StockView>`**: every place of every storage aisle, full or free, with [held stock](#stock-held-back) hatched. Choose an item and it stands out from the rest. As data: `stockState`. For the same colours in 3D, give the view `colorOf={stockColors(() => item)}` from `openflow3d/operations/three`.
- **`<StockScanView>`**: an inventory scan (robot, drone, RFID or handheld count) against the book, place by place, with the accuracy and the places to look at; `scanColors` and `scanMarkers` show it in 3D. See [stock scans](stock-scan.md).
- **`<Inspector>`**: all about one truck, order, person or vehicle: what it does now, what happened when, and what it has to do with the others. As data: `inspect`.
- **`<StaffingChart>`**: who works when, as [bars to drag](#dragging-someones-hours).
- **`<EquipmentCheck>`**: one machine in 3D, with [numbers that match a checklist](#checking-a-machine).
- **`<DelayImpact>`**: what `delayImpact` gave, [side by side](#a-late-truck-side-by-side): the summary, each door as it is and with the delay, the departure schedule with what moved, the work that waits and the orders that slip.
- **`doorMarkers`**: the same states as labels over the doors in 3D.
- **`<FlowSankey>`** (in `openflow3d/react`): where loads went, from the run's load histories, by piece of equipment, kind of equipment or zone: `flowSankey(runOperations(scenario, operations, { recordHistory: true }))` from `openflow3d/data`. See [Where loads went](sankey.md).

The inspector shows what you choose, such as a truck clicked on the door board,
and passes on clicks on the names in it: from a truck to an order, to who picked it.

<!-- ts-prelude
declare const site: Site;
-->

```tsx
const [what, setWhat] = useState<Inspected | null>(null);

const panel = (
  <>
    <DoorBoard site={site} onSelect={(door) => door.truck && setWhat({ truck: door.truck })} />
    <TruckLists site={site} onSelect={(truck) => setWhat({ truck: truck.id, at: truck.at })} />
    <Inspector site={site} what={what} onWhat={setWhat} />
  </>
);
```

It lists tasks if the site records them: `operationsTimeline(scenario, operations,
{ activities: true })`. Other choices are `{ order: 'orders/12' }`, `{ worker:
'pickers/person/0' }` and `{ worker: 'forklifts/vehicle/2' }`. The 3D view calls
that person `pickers/member/0`. `inspect`, `<Inspector>`, `positionOf`,
`plannedPath`, `follow` and `taskLabels` take either, so what was clicked can be
passed on as it is: `view.on('rider', (r) => setWhat(r && { worker: r.id }))`.
What `inspect` gives always has the first.

"Late" is a truck that left after its `leaveBy`, is still here after it, or can't
be ready by then even with nothing in the way. `site` is what `buildOperations`
gives; with a timeline pass a function, as going back builds it again. All text
can be translated with `strings`. `doorStates` and `truckStates`
(`openflow3d/operations`) give the same as data.

Times are hours and minutes from the start of the first day, and run on after
midnight: 24:33 is 0:33 the next day. So a truck due after midnight can't be
taken for one of this morning. `formatTime` changes it, here and for
`handoverPage`, such as to the day and the time of day:

```tsx
const formatTime = (t: number) => `day ${Math.floor(t / 86_400) + 1}, ${hourMinute(t % 86_400)}`;

<DoorBoard site={site} formatTime={formatTime} />;
```

(`hourMinute` is in `openflow3d/operations/react`.)

### A late truck side by side

```tsx
import { delayImpact, delayTimelines } from 'openflow3d/operations';
import { DelayImpact } from 'openflow3d/operations/react';
import { linkViews } from 'openflow3d/operations/three';

const impact = delayImpact(scenario, operations, { truck: 'R05', delay: 2700 });
const { before, after } = delayTimelines(scenario, operations, { truck: 'R05', delay: 2700, seed: 1 });
const asItIs = new FlowView({ container: left, source: before });
const late = new FlowView({ container: right, source: after });
linkViews(asItIs, late);

<DelayImpact impact={impact} before={{ site: () => before.context, view: asItIs }} after={{ site: () => after.context, view: late }} />;
```

`delayTimelines` gives the two runs of one of `delayImpact`'s seeds, as
timelines for two 3D views. `linkViews` keeps the second at the time, speed and
camera of the first: play, pause and turn the first. With `before` and `after`,
`<DelayImpact>` shows a [door board](#screens) for each, following its view;
without them it shows only the report. `delayImpact` takes a minute or so on a
real site, so in a page run it in a worker, or on a server, and pass the result.
`onSelect` makes the trucks' names buttons, for the [inspector](#screens).

### Dragging someone's hours

`<StaffingChart>` shows the work each crew has by the hour and what it can do,
and a bar for each person's hours. Drag a bar or one of its ends, or use the
arrow keys, and it runs the site as it is and with the change, and lists each
figure with the difference and how sure that is.

The runs take seconds, so they go in a worker. Its script is one line, in a file
of your own so that your bundler finds it:

```ts
// staffing.worker.ts
import 'openflow3d/operations/worker';
```

```tsx
const staff = staffingInWorker(() => new Worker(new URL('./staffing.worker.ts', import.meta.url), { type: 'module' }));

<StaffingChart scenario={scenario} operations={operations} compare={staff.compare} onChanges={setChanges} />;
```

A new drag ends the comparison under way. `onChanges` gives the changes, for
`applyChanges` to make the new files. If a comparison fails the chart says why,
and shows no figures until the next one. Keep `scenario` and `operations` the same
objects from one render to the next, or each render starts a comparison.

### Checking a machine

```tsx
const points: CheckPoint[] = [
  { at: [1, 0.02, 0.3], text: 'Forks', help: 'No cracks or bends; both at the same height.' },
  { at: [0.15, 0.1, 1], text: 'Right rear tyre' },
];

<EquipmentCheck site={built} what="forklifts/vehicle/0" points={points} onFound={save} />;
```

Click a line and the model turns to its number; click a number and its line
stands out. Each line is marked OK or Fault, and `onFound` gives the marks so
far by index (`{ 0: 'ok', 1: 'fault' }`); the component saves nothing. For
another `what`, or another list, it starts with nothing checked.

`at` is a share of the model's size, from 0 to 1: along it (1 is the front), up,
and across (1 is the right-hand side). So the same list fits a model of another
size. The built-in shapes are plain boxes; give `models` to show yours. What to
check on a machine is for its manual and your rules to say: there is no list
built in.

To see what a vehicle found faulty means for the day, take it out with
`{ "out": "forklifts/vehicle/0", "from": 21600 }` in [a change](#what-if).

## In 3D

`DockDoor`s are drawn as docks, and staged loads stand on the floor; the area
itself isn't marked. For the racks, add the pick area's renderer:

```ts
import { FlowView } from 'openflow3d/three';
import { operationsTimeline } from 'openflow3d/operations';
import { pickAreaRenderer } from 'openflow3d/operations/three';

const view = new FlowView({ container, source: operationsTimeline(scenario, operations), renderers: [pickAreaRenderer] });
```

### Where everyone went

Build the site with `floor: true`, and put the buttons over the view:

```tsx
const timeline = operationsTimeline(scenario, operations, { floor: true });

<OpenFlowView source={timeline} renderers={[pickAreaRenderer]}>
  <FloorHeatBar site={() => timeline.context} />
</OpenFlowView>;
```

- **Traffic**: how many times a person or a vehicle came into each square of floor.
- **Waiting**: how long vehicles stood in it waiting for each other. People pass each other freely, so they never wait.
- **Picks**: lines picked from each bay, drawn on top of the racks. It needs no `floor`.

Counts are from the start of the run up to the time shown. The darkest colour is
for the top fiftieth of the squares, so that one busy corner doesn't make the
rest look empty; the legend says how much that is. Squares are 1 m; for another
size, `floor: { cell: 2 }`. Without React use `floorHeat(view, site, 'traffic')`
from `openflow3d/operations/three`, and `built.floor.values('traffic')` for the
figures.

### Following, labels and names

```tsx
<OpenFlowView source={timeline} renderers={[pickAreaRenderer]}>
  <SiteOverlay
    site={() => timeline.context}
    follow={{ worker: 'pickers/person/1' }}
    labels={[{ truck: 'north-1' }, { worker: 'pickers/person/2' }]}
    paths
    zones={zonesOf(timeline.context, { picks: 'Picking' })}
  />
</OpenFlowView>;
```

- **`follow`** keeps the camera on a person, a vehicle or a truck at its door. Turn and zoom as usual. Racks and other equipment in front of it go faint around the line of sight, and a line on the floor shows the way it still has to go.
- **`labels`** stay with each one and say what it does now; with `activities: true` they name the task and the order too. `paths` draws the way ahead of each. A truck has a label only while it is at a door. Give `labelText` for other words.
- **`zones`** are names over the parts of the hall, for finding your way from far off. They fade as you come near. `zonesOf` makes them for the pick areas, storage aisles and doors; add your own as `{ text, at: [x, y, z], size: [length, width], yaw }`.

Without React, `openflow3d/operations/three` has `follow`, `seeThrough`,
`showPaths`, `taskLabels` and `zoneNames`; each returns a function that ends it,
except `taskLabels`, which is for `view.setMarkers`. Seeing through racks
doesn't work in the plan view, with the WebGPU renderer, or for materials of
your own that aren't lit.

### An offline page

```sh
npx openflow3d build truck-yard.json --operations truck-yard-operations.json -o yard.html
```

One file that opens without a network and runs the site with its operations.
Each door has a label with its truck. **Tasks** labels what every person and
vehicle is doing, and **Floor** colours where they went. The buttons only show
where the site has something for them. `window.render(t)` works as in any
[built page](embedding.md), and the KPIs of both files are shown. With `--proof`
it carries the proof of both files, and a button that repeats its reference run
in the browser; with `--cinema`, a [film](cinema.md) of the site. The assistant
tool `show_scenario` shows the same labels and buttons in a chat or from a link
([assistants](ai.md)).
