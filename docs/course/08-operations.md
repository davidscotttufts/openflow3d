# Lesson 8: Operations

**Goal:** run a site's day (booked trucks at the doors) beside its layout, and
ask what a late truck does to the rest of the day.

A scenario says what the site *is*; an operations file (`schema/operations-v1.json`)
says how a day is *run*: truck appointments at each door, yards, people and
shifts, orders and waves. `runOperations` (`openflow3d run --operations ops.json`)
runs the two together.

## A door and three booked trucks

```ts run
import { delayImpact, runOperations } from 'openflow3d/operations';

// One inbound door unloading pallets into stock; each pallet takes 60 s.
const site = {
  version: 1,
  duration: 7200,
  nodes: [
    { type: 'dock', id: 'door', position: [0, 0, 0], mode: 'inbound', interval: 3600, capacity: 24, handlingTime: 60, output: 'stock' },
    { type: 'sink', id: 'stock' },
  ],
};
// Three trucks, booked for 0:10, 0:30 and 0:50, each to leave by a set time.
const day = {
  operations: 1,
  docks: {
    door: {
      appointments: [
        { id: 'T1', at: 600, loads: 10, leaveBy: 1500 },
        { id: 'T2', at: 1800, loads: 12, leaveBy: 2700 },
        { id: 'T3', at: 3000, loads: 10, leaveBy: 3900 },
      ],
    },
  },
};
const { sim, built } = runOperations(site, day, { duration: 7200 });
for (const v of built.doors[0]!.visits) console.log(v.id, 'left at', Math.round(v.left ?? NaN));
console.log('left late:', sim.metrics.count('door.leftLate'));
// T1 left at 1260 · T2 left at 2580 · T3 left at 3660 · left late: 0
if (sim.metrics.count('door.leftLate') !== 0) throw new Error('as booked, every truck leaves on time');
```

## What if the first truck is 15 minutes late?

`delayImpact` (`openflow3d delay-impact`) runs the day twice with the same
luck, as it is and with one truck late, and lists what moves; it also tries
the smallest fix:

```ts run
const late = delayImpact(site, day, { truck: 'T1', delay: 900, seeds: [1, 2] });
console.log(late.summary.join('\n'));
console.log('pushed:', late.pushed, 'fix:', late.fix?.change);
// The delay makes another truck leave late: T2 (0 → 2 of 2 runs). …
// pushed: [ 'T2' ] fix: { truck: 'T2', at: 900 }
if (late.pushed.join() !== 'T2') throw new Error('expected T2 pushed late');
```

T1 now comes at 0:25 and holds the door while T2 waits; T2 leaves after its
0:45. The fix tried is to book T2 earlier, at 0:15, ahead of the late T1.

## Exercise

Make T1 **45** minutes late instead (`delay: 2700`). Which trucks does it
push past their `leaveBy` now, and why is that fewer than at 15 minutes?

<details>
<summary>Answer</summary>

**None.** T1 now comes at 0:55, after T2 has left (0:43) and once T3 (booked for 0:50)
already has the door: T1 waits for T3, not the other way round, so only T1
itself is late. A later truck can do less harm than a slightly late one.
Check it:

```ts run
const later = delayImpact(site, day, { truck: 'T1', delay: 2700, seeds: [1, 2] });
console.log(later.pushed); // []
if (later.pushed.length !== 0) throw new Error('expected no truck pushed late');
```

</details>

Read more: [operations](../operations.md) (yards, picking, waves, shifts,
handover pages, forecasts), [default figures](../defaults.md) for the times
left to defaults, [stock scans](../stock-scan.md).

Next: [Lesson 9: Live data](09-live-data.md)
