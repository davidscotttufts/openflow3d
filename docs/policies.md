# Decision policies

Every simulation makes small decisions all the time: which forklift fetches the
pallet that just arrived, which picker walks to the station that needs one,
which level stores an incoming tote, which chute a parcel drops into. openflow3d
has a built-in rule for each. A **policy** replaces one or more of those rules,
without touching anything else in the model.

The rule of thumb: **the simulation owns time; policies own choices.** A policy
is asked only at a decision, gets a read-only view of the situation, and
answers. It never moves anything itself.

## Where decisions can be replaced

| Equipment | Option | Decisions |
|---|---|---|
| `Fleet` (AMRs, AGVs, forklifts) | `policy: FleetPolicy` | `assign` (which free vehicle goes to which pickup), `dropoff`, `park`, `outranks` (right of way in a standoff) |
| `Crew` (people) | `policy: CrewPolicy` | `choosePerson` (who takes a new task), `chooseTask` (what a person who just finished does next) |
| `PickRelease` (goods-to-person orders) | `policy: ReleasePolicy` | `station` (where the next order line goes), `aisles` (which aisles to try for its tote) |
| `StorageAisle` | `policy: StoragePolicy` | `store` (level and slot for an inbound load), `retrieve` (which matching load to fetch), `lift` (which way an idle lift goes next: `'in'` or `'out'`), `shuttle` (what an idle shuttle does next: `'store'` or a retrieval index) |
| `LoopSorter` | `policy: SorterPolicy` | `chute` |
| Lift group (`liftGroup`, a scenario's `liftGroups`) | `rule: LiftGroupRule`, or a name registered with `registerLiftGroupRule` (`"liftGroup.<name>"`) | which member a load is given ([equipment.md](equipment.md), "Lifts that share traffic") |

Every part is optional. Leave a decision out, or return `undefined` from it, and
the built-in rule makes that decision. A run with no policy is exactly what it
always was. A policy that isn't an object, or a decision that isn't a function, throws
when the equipment is built; a function under a misspelt decision name (`asign`)
raises a warning naming the decision it probably meant.

## Writing one

```ts run
import { Simulation, buildScenario, type FleetPolicy } from 'openflow3d';

// Send the free vehicle that has driven least, to spread wear.
const driven = new Map<number, number>();
const evenWear: FleetPolicy = {
  assign({ fleet, pickups, vehicles }) {
    const pick = pickups[0]!; // never called with none
    const v = [...vehicles].sort((a, b) => (driven.get(a.index) ?? 0) - (driven.get(b.index) ?? 0))[0]!;
    driven.set(v.index, (driven.get(v.index) ?? 0) + fleet.distanceTo(v.index, pick.waypoint));
    return { pickup: pick.id, vehicle: v.index };
  },
};

// An invented layout: a tote arrives at A every 40 s; three robots take them to B,
// 20 m away, by a north or a south lane, and wait at their parking spots in between.
const sim = new Simulation({ seed: 1 });
buildScenario(sim, {
  version: 1,
  nodes: [
    { type: 'source', id: 'in', output: 'at-a', interval: 40 },
    {
      type: 'fleet', id: 'amr', vehicles: 3,
      waypoints: { A: [0, 0, 0], B: [20, 0, 0], N: [10, 0, -5], S: [10, 0, 5], P1: [10, 0, -9], P2: [10, 0, 9], P3: [0, 0, -5] },
      lanes: [['A', 'N'], ['N', 'B'], ['A', 'S'], ['S', 'B'], ['N', 'P1'], ['S', 'P2'], ['A', 'P3']],
      homes: ['P1', 'P2', 'P3'],
      pickups: [{ id: 'at-a', at: 'A' }],
      dropoffs: [{ id: 'at-b', at: 'B', output: 'out' }],
    },
    { type: 'sink', id: 'out' },
  ],
}, { policy: (_kind, id) => (id === 'amr' ? evenWear : undefined) }); // or in code: new Fleet(sim, { ..., policy: evenWear })
sim.run(1800);
console.log([...driven].map(([v, m]) => `robot ${v}: ${m.toFixed(0)} m`).join(', '), '·', sim.metrics.count('out.consumed'), 'delivered');
// robot 0: 91 m, robot 1: 91 m, robot 2: 85 m · 45 delivered (metres driven to pickups, spread evenly)
```

Each decision gets an observation and a context:

- `ctx.sim`: the simulation, to read (time, metrics, other equipment). Don't change it.
- `ctx.rng`: a random stream of the decision's own (`policy:<equipment>:<decision>`).
  Draw from it, never from `sim.rng`, so that a policy's randomness doesn't shift
  anything else. A policy that draws numbers but makes the built-in choice gives
  a run identical to no policy (a test checks this).
- `ctx.owner`, `ctx.point`: which equipment and which decision is asking.

Answers name things by id (a pickup, a drop-off, a station, a chute, a waypoint)
or by index (a vehicle, a person, an option in a list). An answer that names
something not on offer throws an error, so a mistake can't pass unnoticed.
`null` means "decide against": hold the loads for now, queue the task, send the
parcel to the reject chute.

## Named policies and scenario files

Scenarios choose a policy by name:

```json
{ "type": "fleet", "id": "forklifts", "policy": "fleet.nearestLoad", ... }
{ "type": "orders", "release": { "from": ["a1"], "to": ["s1", "s2"], "policy": "release.roundRobin" } }
```

or with parameters: `"policy": { "name": "...", "params": { ... } }`. The
validator checks the name and its kind, and suggests the nearest name on a typo.
It checks `params` too: a key the policy doesn't take (`wieghts` for `weights`,
or any key for a policy that takes none) is an error naming the key, never a
silent default. A network's layers take only `w`, `b` and `act`.

| Name | Kind | Rule |
|---|---|---|
| `fleet.nearestIdle` | fleet | The oldest waiting load goes to the nearest free vehicle (**built-in**) |
| `fleet.nearestLoad` | fleet | Each free vehicle takes the pickup nearest to it |
| `fleet.random` | fleet | The oldest waiting load goes to a random free vehicle (a baseline) |
| `crew.nearest` | crew | The nearest free person; waiting tasks by priority, then age (**built-in**) |
| `crew.nearestTask` | crew | A free person takes the nearest waiting task, highest priority first |
| `crew.fifo` | crew | Waiting tasks strictly in arrival order |
| `release.leastAssigned` | release | The station with the fewest totes assigned (**built-in**) |
| `release.roundRobin` | release | Stations take turns |
| `storage.leastBusy` | storage | Least busy level; retrieve from quiet levels, front positions, near bays (**built-in**) |
| `storage.nearFront` | storage | Store in the bays nearest the lifts first |
| `storage.outboundFirst` | storage | Lifts and shuttles serve retrievals before storage |
| `sorter.nearest` | sorter | The chute nearest the load's destination (**built-in**) |
| `sorter.random` | sorter | A random open chute (a baseline) |

**Which aisle serves a line.** Order release sends each line to the aisle
with the shortest retrieval queue that holds the SKU. Retrievals usually start
at once, so the queues are often all empty. Each choice then starts at the
aisle after the one that served the last line, which spreads the work evenly
over the aisles that hold the SKU (`"aisleChoice": "rotate"`, the default).
Set `"first"`, the default up to 1.0.0-rc.8, to give
ties to the first aisle in `from`; when every aisle stocks every SKU, that
piles the work on the first aisles:

```json
{ "type": "orders", "release": { "from": ["a1", "a2", "a3"], "to": ["s1", "s2"], "aisleChoice": "first" } }
```

`"first"` keeps the order of `from`. A policy's `aisles()`
overrides both.

Each **built-in** one reproduces the rule the equipment uses without a policy,
bit for bit; the tests run every example scenario both ways and compare
everything measured.

Register your own with `registerPolicy(name, kind, makeFromParams, description)`;
`policyNames(kind)` lists what is registered (the MCP server and workers can use
this to offer choices).

## Comparing policies fairly

Use `pairedComparison` (see [statistics](statistics.md)) to compare a policy with
the built-in rule over the same seeds. Pairing removes most run-to-run noise.
Arrivals and failures have random streams of their own by default, so both runs
of a pair see the same ones. Process times still share the simulation's main
stream, so a policy that changes the order of events also changes which numbers
later draws get. The comparison is still fair across many seeds; it's just
noisier. With `"streams": "shared"` arrivals share that stream too.

## Lift and shuttle sequencing

A storage policy can also decide the order of work inside an aisle:

- **`lift(obs, ctx)`** runs when a lift is idle. It returns `'in'` (take
  loads up from the infeed), `'out'` (bring loads down to the outfeed) or
  `null` (wait).
- **`shuttle(obs, ctx)`** runs when a shuttle is idle. It returns `'store'`,
  the index of a request in `obs.retrieveQueue` to retrieve, or `null` (wait).

Both see what is possible (`canIn`/`canOut`, `canStore`/`canRetrieve`) and
what the built-in rule would do (`obs.alternate`). Return `undefined` to use
the built-in rule. An answer that is not possible throws an error.

`storage.outboundFirst` serves retrievals before storage whenever both are
possible:

```json
{ "type": "aisle", "id": "asrs", "policy": "storage.outboundFirst" }
```

