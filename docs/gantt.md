# Resource states and the Gantt chart

A Gantt chart of resource states shows, for each station, shuttle, lift, vehicle and person, what it was doing over time. Use it to see why a resource is slow: a station that is often *starved* waits for work upstream; one that is often *blocked* waits for room downstream; a vehicle that is often *blocked* waits for traffic.

## Record states

`recordStates(sim, options)` watches a built simulation. It only watches: the run's results are the same with it or without it.

```ts run
import { Simulation, Station, failures, recordStates, statesCSV, vec3 } from 'openflow3d';

const sim = new Simulation({ seed: 1, dt: 0.25 });
const pack = new Station(sim, { id: 'pack', position: vec3(5, 0, 0), processTime: 30 });
const pick = new Station(sim, { id: 'pick', position: vec3(0, 0, 0), processTime: 10, output: pack });
for (const t of [0, 12, 50]) sim.at(t, () => pick.accept(sim.createLoad()));
failures(sim).schedule('pack', 100, 20);

const rec = recordStates(sim);
sim.run(150);
const log = rec.log();

console.log(statesCSV(log));
// resource,state,from,to,duration
// pick,busy,0,10,10
// pick,starved,10,12,2
// pick,busy,12,22,10
// pick,blocked,22,40,18
// ...
const pickRow = log.summary.find((r) => r.resource === 'pick')!;
console.log(`pick blocked ${(pickRow.share.blocked * 100).toFixed(0)}% of the time`);
if (pickRow.time.blocked !== 28) throw new Error('expected 28 s blocked: 22–40 and 60–70');
```

Options:

| Option | Default | What it does |
|---|---|---|
| `nodes` | all | Only these node ids. An aisle id takes its shuttles and lifts, a fleet id its vehicles, a crew id its people. |
| `since` | now | Record from this time on, for example the end of a warm-up. Earlier time is cut off. |
| `maxSegments` | 100,000 | Most segments kept. Past it the oldest are dropped and counted in `log().dropped`. |

Make the recorder after the scenario is built: it finds the resources when it is made. `rec.stop()` ends the log at the current time and leaves the equipment as it was.

## States

| State | Meaning |
|---|---|
| `busy` | Working: processing, handling, loading or unloading. |
| `blocked` | A station holding a finished load it can't hand on; a vehicle waiting for traffic. |
| `travel` | A vehicle or person moving. |
| `starved` | A station waiting for its next load. |
| `off` | Outside a shift or on a break (crews); a station that is closed (`open = false`). |
| `idle` | A vehicle, person, shuttle or lift with nothing to do. |
| `down` | Failed (`failures(sim)`, or the equipment's own `down` flag). |

Resource keys are spelled like failure targets: `pick1`, `aisle/shuttle/0`, `aisle/lift/1`, `amr/vehicle/2`, `crew/person/0`. Stations, storage aisles, fleets, crews, lifts, workstations, palletizers, docks and sorters are recorded.

Times are exact where the engine reports the change itself: a busy tracker switching, a failure. Other changes, such as a vehicle setting off or a blocked station handing its load on, are placed at the end of the time step they happen in (`dt`, 0.02 s by default). A resource that is busy and idle again inside one step shows no segment for it.

## The log

`log()` returns plain data you can `JSON.stringify`:

- `from`, `to`: the recorded period.
- `resources`: the keys, in build order.
- `segments`: `{ resource, state, from, to }`, by resource then time. Two segments of the same state next to each other are always merged.
- `dropped`: segments dropped by `maxSegments`.
- `summary`: per resource, seconds (`time`) and share (`share`) in each state. These come from running totals, so they cover the whole period even when segments were dropped. The seconds add up to `to - from` and the shares to 1.

`summarizeStates(log, from?, to?)` works the summary out from the segments over any period. `statesCSV(log)` and `stateSummaryCSV(log)` give CSV.

In the no-bundler scripts, the recorder is in `openflow3d-tools.js`: load it after `openflow3d.js`.

## Command line

```sh
openflow3d run plant.json --states states.csv     # segments; summary in states.summary.csv
openflow3d run plant.json --states states.json    # segments and summary in one file
```

## The chart

`<GanttChart>` in `openflow3d/react` draws a log. See [React](react.md#resource-states-over-time-ganttchart).

<!-- ts-prelude
import type { StateRecorder } from 'openflow3d';
declare const rec: StateRecorder;
-->

```tsx
import { GanttChart } from 'openflow3d/react';

<GanttChart log={rec.log()} now="view" theme="dark" />;
```
