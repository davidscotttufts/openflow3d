# Operations: trucks, yards and people picking

`openflow3d/operations` describes how a site is run: trucks with booked times,
a yard that shares them out over doors, doors that unload and load the same
truck, and people who pick orders from racks. It is **experimental (v1.x)**: it
may change in a minor release, with a note in the changelog.

It comes as a file beside the scenario. The scenario format is unchanged, and
the scenario still runs alone.

```sh
npx openflow3d run truck-yard.json --operations truck-yard-operations.json
npx openflow3d check truck-yard.json --operations truck-yard-operations.json
npx openflow3d validate truck-yard.json --operations truck-yard-operations.json
```

Both examples are in [`examples/operations/`](../examples/operations): a day of
booked trucks at three doors (`truck-yard`), and people picking orders
(`person-to-goods`). The JSON Schema is `schema/operations-v1.json`.

## The file

```json
{
  "operations": 1,
  "docks": { "door-2": { "closures": [{ "from": 14400, "to": 18000, "reason": "leveler repair" }] } },
  "yards": [{ "id": "yard", "doors": ["door-1", "door-2"], "appointments": [{ "id": "north-1", "at": 3600, "loads": 22, "leaveBy": 7200 }] }],
  "pickAreas": [],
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
| `buildOperations(sim, scenario, file)` | As `buildScenario`; also gives `doors`, `yards` and `pickAreas` |
| `runOperations(scenario, file, { duration, seed })` | As `runScenario` |
| `operationsTimeline(scenario, file)` | As `scenarioTimeline`: seekable, for a 3D view |
| `validateOperationsKpis(sim, built)` | KPIs that read something nothing records |

The classes `DockDoor`, `TruckYard` and `PickArea` can also be used without a file.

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

## Yards

A yard holds one queue of trucks for several docks. A truck waits until a door
that can take it is free: open, not failed, and with no truck at it. The docks
then bring no trucks of their own.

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
- **Routes.** `serpentine` goes up one aisle and down the next. `return` goes in and comes out at the front. `short` takes the best of those two and a nearest-next tour, improved by swapping stops: never longer than either, though not proven the shortest.
- **Places.** `slotting` is `"spread"` (default) or `"near"`: best sellers closest to the desk. An item's place follows the number at the end of its SKU; in code, `locate` sets it yourself.
- **Riding.** For pickers on an order-picking truck, give their crew the truck's speed.
- **Figures:** counters `<id>.lines` and `<id>.tours`, statistics `<id>.tourTime`, `<id>.tourDistance` and `<id>.tourLines`, and `orders.completed` and `orders.cycleTime` as for goods-to-person picking.

Not modelled: people waiting for one another in an aisle, a pick time that
depends on the level (give a longer `pickTime` for high racks), and stock
running out.

## In 3D

`DockDoor`s are drawn as docks. For the racks, add the pick area's renderer:

```ts
import { FlowView } from 'openflow3d/three';
import { operationsTimeline } from 'openflow3d/operations';
import { pickAreaRenderer } from 'openflow3d/operations/three';

const view = new FlowView({ container, source: operationsTimeline(scenario, operations), renderers: [pickAreaRenderer] });
```

`openflow3d build` doesn't take an operations file yet, so there is no offline
page of one.
