# System dynamics

`openflow3d/sd` runs a small **stock-and-flow model** (system dynamics) on its
own, or beside a simulation on the same clock. A simulation answers "what
happens on the floor this shift?"; a stock-and-flow model answers "what happens
over the coming months?": demand that grows, people hired after a delay,
backlogs that build and drain. Together, the model sets the slow things (how
many orders arrive, how many people are on the payroll) and the simulation
shows what they do to the floor (queues, throughput, waiting), which the model
reads back at each sync step.

- A model is a JSON file of its own ([`schema/sd-v1.json`](../schema/sd-v1.json)):
  stocks with starting values, flows and auxiliaries as expressions, constants,
  inputs, lookup tables and time. The scenario format is unchanged.
- Expressions are read by a small parser of the module's own: never `eval` or
  `Function`, so a model file can't run code.
- Euler or fourth-order Runge–Kutta (RK4), with a fixed step. The same model
  and inputs always give the same numbers.
- Beside a simulation (`attachSd`), a model variable can set a **source's
  arrival rate** or a **crew's headcount**, and the simulation's counters,
  queues and waiting tasks feed the model's inputs.
- The result is every variable over time, and CSV.

The module is experimental (v1.x): it may change in a minor release, with a
CHANGELOG note. It is not part of `openflow3d.js` or any page bundle. A
simulation with no model attached runs exactly as before.

## A model on its own

```ts run
import { runSd, sdCsv, validateSdModel, type SdModelSpec } from 'openflow3d/sd';

// A backlog of orders: orders come in at a rate that steps up on day 3, and are
// shipped at the rate the backlog allows, up to a capacity.
const backlog: SdModelSpec = {
  version: 1,
  name: 'Backlog',
  time: { start: 0, stop: 10, dt: 0.25, unit: 'day' },
  method: 'rk4',
  constants: { capacity: 900, leadTime: 0.5 },
  stocks: { backlog: { initial: 200, inflows: ['ordered'], outflows: ['shipped'] } },
  flows: {
    ordered: '600 + step(300, 3)',
    shipped: 'min(capacity, backlog / leadTime)',
  },
  auxiliaries: { daysOfWork: 'backlog / shipped' },
};

console.log(validateSdModel(backlog)); // [] when it checks
const r = runSd(backlog);
console.log(r.times.length, 'rows; backlog on day 10:', r.series.backlog!.at(-1)!.toFixed(1));
console.log(sdCsv(r, ['backlog', 'shipped']).split('\n').slice(0, 3).join('\n'));
```

`runSd` runs from `time.start` to `time.stop` (or `until`). For more control,
`new SdSolver(model)` steps one at a time: `step()`, `advanceTo(t)`,
`setInput(name, value)`, `value(name)`, `values()` and `result()`.

A run takes whole steps of `dt`, so `time.stop` must be `time.start` plus a
whole number of steps: `stop: 1` with `dt: 0.3` is refused, naming 0.9 and 1.2.
`until` and `advanceTo(t)` go to the nearest whole step. Every variable must
stay a finite number: a stock, flow or auxiliary that becomes NaN or infinite
(0/0, 1/0, `exp(1000)`) stops the run with an `SdRuntimeError` naming it and
the time, rather than writing NaN into the results.

## The model file

```json
{
  "$schema": "../../schema/sd-v1.json",
  "version": 1,
  "time": { "start": 0, "stop": 56, "dt": 0.25, "unit": "day" },
  "method": "rk4",
  "constants": { "growth": 0.015, "loadsPerPicker": { "value": 70, "unit": "loads/hour" } },
  "inputs": { "queue": 0 },
  "stocks": { "demand": { "initial": 120, "inflows": ["demandGrowth"] } },
  "flows": { "demandGrowth": "growth * demand" },
  "auxiliaries": { "desiredStaff": "(demand + queue / 8) / loadsPerPicker" },
  "lookups": { "weekPattern": [[0, 1.1], [4, 1.2], [5, 0.7], [7, 1.1]] }
}
```

| Field | What it is |
|---|---|
| `time` | `dt` (required) is the fixed step; `start` (default 0) and `stop` (for a run on its own); `unit` is `second`, `minute`, `hour` (default), `day` or `week`. Beside a simulation, one unit is that many simulated seconds. |
| `method` | `"rk4"` (default) or `"euler"`. |
| `constants` | Numbers, or `{ value, unit, description }`. |
| `inputs` | Values set from outside: `runSd`'s `inputs` option, `setInput`, or a simulation measure. The number is the value until then. |
| `stocks` | `initial` (a number or an expression; it may use constants, inputs, `time` and other variables' starting values), and lists of `inflows` and `outflows` (flow names). A stock changes only by its flows: its rate of change is the sum of its inflows less its outflows. |
| `flows` | Expressions: rates per unit of time. A flow can feed one stock and drain another. |
| `auxiliaries` | Expressions worked out from the others at each moment. |
| `lookups` | Tables of `[x, y]` points, x rising, read by straight lines between them; past either end, the end value. Call one as `name(x)`. |

`unit` and `description` on any entry are for people; they change nothing.
Every name is used once across all sections, and is letters, digits and `_`,
starting with a letter or `_`. Names of functions, the words of the language
(`if`, `and`, `time`, …) and names that would reach a JavaScript object's
prototype (`constructor`, `__proto__`, …) are refused.

`validateSdModel(model)` lists every problem with where it is
(`stocks.staff.initial: unknown name "staf" (did you mean "staff"?) at column 1`);
`compileSd(model)` checks once and gives a compiled model to reuse. A loop of
flows and auxiliaries with no stock or delay in it is refused, with the loop
named (`a → b → a`).

### Expressions

| | |
|---|---|
| Numbers | `12`, `0.5`, `.5`, `1.5e3` |
| Names | constants, inputs, stocks, flows, auxiliaries; `time` (model time) and `dt` |
| Arithmetic | `+ - * / ^` (`^` binds tightest and goes right to left: `-2^2` is -4, `2^3^2` is 512) |
| Comparisons | `<`, `<=`, `>`, `>=`, `==` (or `=`), `!=` (or `<>`); true is 1, false 0. They don't chain: write `a < b and b < c`. |
| Logic | `and`, `or`, `not` (any number other than 0 is true) |
| Choice | `if cond then a else b` (put it in brackets inside a larger expression) |
| Functions | `min(a, b, …)`, `max(a, b, …)`, `abs(x)`, `exp(x)`, `ln(x)`, `sqrt(x)`, `floor(x)`, `ceil(x)` |
| Time | `step(height, at)`: 0, then `height` from `at`. `ramp(slope, start[, end])`: rises by `slope` per unit from `start`, flat after `end`. `pulse(start, width[, every])`: 1 for `width` from `start` (and again every `every`), else 0. |
| Delays | `delay1(input, delayTime[, initial])`: a first-order material delay (what goes in comes out after `delayTime` on average). `smooth(input, time[, initial])`: first-order smoothing. Each holds a stock of its own; without `initial` it starts in balance with its input. |

From loosest to tightest: `if … then … else`, `or`, `and`, `not`, comparisons,
`+ -`, `* /`, unary `-`, `^`. A mistake names its column: `expected ")" to close
the "(" at column 1, found the end at column 7`.

### Euler or RK4

Both take a fixed step. RK4's error falls with the fourth power of `dt` (half the
step, a sixteenth of the error), Euler's with the first: use RK4 unless you are
matching another tool that uses Euler. `step`, `pulse` and `if` make jumps that
no fixed step resolves exactly: put them on step boundaries, or use a smaller
`dt`. The tests check both against exact solutions (growth, decay, logistic
growth, a first-order delay, two stocks in a chain); RK4 is within one part in a
million.

## Beside a simulation

`attachSd(sim, model, options)` lines the model's start up with the
simulation's time now, so a model in days has one day for every 86 400
simulated seconds. Attach it after the scenario is built and before it runs.
At each **sync step** (every `sync` seconds, by default one model step) it:

1. solves the model up to the sync step, with the inputs of the last one;
2. reads the `measures` into the model's inputs;
3. sets each `drives` target from its variable's value now.

<!-- ts-prelude
import type { ScenarioSpec } from 'openflow3d';
import type { SdModelSpec } from 'openflow3d/sd';
import { writeFileSync } from 'node:fs';
declare const scenario: ScenarioSpec;
declare const model: SdModelSpec;
-->

```ts
import { Simulation, buildScenario } from 'openflow3d';
import { attachSd } from 'openflow3d/sd';

const sim = new Simulation({ seed: 1, dt: scenario.dt });
const built = buildScenario(sim, scenario);
const link = attachSd(sim, model, {
  scenario: built, // to find sources by id
  sync: 3600, // seconds; a whole number of model steps
  drives: [
    { variable: 'orderRate', source: 'orders', per: 'hour' }, // arrivals an hour
    { variable: 'staff', crew: 'pickers', round: 'nearest' }, // people on the floor
    { variable: 'speedUp', apply: (v, sim) => { /* anything else */ } },
  ],
  measures: [
    { input: 'shippedPerHour', counter: 'shipped.consumed', per: 'hour' }, // a rate over the last sync step
    { input: 'queue', loadsOn: ['main', 'feed1'] }, // loads on these nodes now
    { input: 'waiting', waiting: 'pickers' }, // tasks waiting for a person
    { input: 'wip', read: (sim) => sim.loadCount }, // your own
  ],
});
sim.run(28 * 86400);
const r = link.result(); // every variable, up to the simulation's time
writeFileSync('sd.csv', link.csv());
```

**A source's arrival rate.** The variable is arrivals per `per` (default: the
model's unit). `arrivals: "random"` (default) gives Poisson arrivals at that
rate, `"even"` evenly spaced ones. The rate holds between sync steps, and the
arrivals follow it exactly: the next arrival comes when the running total of
the rate since the last one reaches a draw from the exponential distribution
(or 1, for even arrivals), so a rate that changes at a sync step changes the
gap under way too. A rate of 0 or less makes no arrivals. The source's own
interval or rate in the scenario is set aside; its loads (`load`, `make`) are
kept, and its random draws come from its own stream, so the run stays
deterministic. Arrivals that find no room are counted in `<id>.blocked` as
before.

**A crew's headcount.** The crew's `size` is the most people it can have. With
a headcount of n, people with an index from n up are away (as with the crew's
`away` list): one who is working finishes the task first, and comes back at the
first sync step that counts them again. The value is rounded (`round`:
`"nearest"`, `"down"` or `"up"`); one above the size is held at the size, with a
warning. The crew's shifts, breaks and own `away` entries still apply. Each
sync step a person is away counts as one time off in `<id>.offShift`.

**Measures.** `counter` reads a counter (`sim.metrics.count`), as a rate over
the last sync step (`as: "rate"`, the default, per `per`) or its total
(`as: "total"`); at the first sync step there is no step before, so the input
keeps its starting value. `loadsOn` counts loads held by nodes now, such as a
queue on a conveyor. `waiting` counts a crew's waiting tasks. `read` is any
function of the simulation that returns a number.

`link.value(name)` gives a variable's value at the last sync step,
`link.modelTime(t)` the model time for a simulation time, and `link.stop()`
lets go: sources go back to their own intervals from their next arrival.

## Worked example: demand grows for eight weeks

[`examples/sd/`](../examples/sd) has a packing hall (`packing-hall.json`: four
packing stations fed by conveyors, served by a walking crew of up to ten
pickers) and a model (`demand-and-hiring.sd.json`) of what happens to it over
eight weeks:

- **Demand** grows 1.5% a day from 120 loads an hour, with a weekly pattern (a
  lookup: busier on Fridays, quiet at the weekend). The model sets the hall's
  arrival rate from it every hour.
- **Hiring**: the pickers wanted are the demand, plus enough to clear the queue
  in 8 hours, over 70 loads an hour each. Within 2 days a gap becomes openings;
  openings are filled after a mean **hiring delay** of 14 days (a first-order
  delay: the `hired` flow is `openings / hiringDelay`). The model sets the
  crew's headcount from `staff` every hour.
- The simulation feeds back what was shipped each hour and the queue on the
  conveyors.

Every figure is an assumption for the example, not a measurement. Run it with
`npm run build && node examples/sd/run.mjs`: it runs eight weeks three ways (no
hiring, a 14-day delay, a 5-day delay) and prints a week-by-week table.
`--weeks`, `--delays 14,7` and `--csv sd.csv` change it.

It takes about two minutes. With seed 1, the hall's figures by week (`demand/h`
is the model's trend; `pickers` is the headcount the crew works with at the
week's end; `turned away` is arrivals that found the conveyor full):

| Week | Demand/h | No hiring: pickers, shipped/h, turned away, mean queue | 14-day delay | 5-day delay |
|---|---|---|---|---|
| 1 | 133 | 2, 122, 13, 2.6 | 2, 122, 13, 2.6 | 2, 122, 13, 2.6 |
| 2 | 148 | 2, 135, 309, 7.1 | 2, 135, 309, 7.1 | 2, 135, 309, 7.1 |
| 3 | 164 | 2, 143, 1 230, 12.7 | 2, 143, 1 230, 12.7 | 2, 143, 1 230, 12.7 |
| 4 | 183 | 2, 148, 3 823, 20.0 | 2, 148, 3 823, 20.0 | 2, 148, 3 823, 20.0 |
| 5 | 203 | 2, 151, 6 550, 22.8 | 2, 151, 6 550, 22.8 | 3, 171, 3 073, 13.9 |
| 6 | 225 | 2, 151, 9 565, 26.1 | 3, 184, 4 360, 16.4 | 3, 205, 863, 9.1 |
| 7 | 250 | 2, 151, 13 810, 27.2 | 3, 216, 2 847, 15.9 | 3, 216, 2 797, 15.2 |
| 8 | 278 | 2, 151, 17 615, 28.0 | 3, 221, 6 102, 20.5 | 4, 225, 5 661, 18.3 |

Two pickers top out at about 151 loads an hour, and from week 2 the conveyors
fill and orders are turned away. With a 14-day hiring delay the third picker
arrives in week 6, two weeks after the shortfall began; with 5 days, in week 5.
Neither delay catches up with demand that grows 1.5% a day: by week 8 the
hall, not only the staff, is near its limit (four stations, loads sent to a
station at random), which is the next question to ask of the simulation.

Here is the same coupling for two days, short enough to run with the docs:

```ts run
import { Simulation, buildScenario } from 'openflow3d';
import { attachSd } from 'openflow3d/sd';

type P = [number, number, number];
// A conveyor to two packing stations, served by a crew of up to four.
const hall = {
  version: 1 as const,
  name: 'Two packing stations',
  dt: 0.25,
  nodes: [
    { type: 'source' as const, id: 'orders', output: 'main', rate: 60, load: { dest: ['pack1', 'pack2'] } },
    { type: 'track' as const, id: 'main', path: { start: [0, 0.8, 0] as P, segments: [{ to: [6, 0.8, 0] as P }] }, speed: 1, exits: ['feed1', 'feed2'] },
    { type: 'track' as const, id: 'feed1', path: { start: [6, 0.8, 0] as P, segments: [{ to: [8, 0.8, -2] as P }, { to: [12, 0.8, -2] as P }] }, speed: 1, exits: ['pack1'] },
    { type: 'track' as const, id: 'feed2', path: { start: [6, 0.8, 0] as P, segments: [{ to: [8, 0.8, 2] as P }, { to: [12, 0.8, 2] as P }] }, speed: 1, exits: ['pack2'] },
    { type: 'station' as const, id: 'pack1', position: [12.6, 0.8, -2] as P, processTime: 45, crew: 'pickers', output: 'shipped' },
    { type: 'station' as const, id: 'pack2', position: [12.6, 0.8, 2] as P, processTime: 45, crew: 'pickers', output: 'shipped' },
    { type: 'crew' as const, id: 'pickers', home: [14, 0, 0] as P, size: 4, speed: 1.2 },
    { type: 'sink' as const, id: 'shipped' },
  ],
};

// Demand doubles over the two days; hiring is made quick (a quarter of a day) to show it in two days.
const model: SdModelSpec = {
  version: 1,
  time: { dt: 1 / 24, unit: 'day' },
  constants: { loadsPerPicker: 70, hiringDelay: 0.25 },
  inputs: { shippedPerHour: 60, queue: 0 },
  stocks: {
    demand: { initial: 60, inflows: ['growth'] },
    staff: { initial: 1, inflows: ['hired'] },
  },
  flows: {
    growth: 'demand * ln(2) / 2',
    hired: 'max(0, (demand + queue / 4) / loadsPerPicker - staff) / hiringDelay',
  },
  auxiliaries: { gap: 'demand - shippedPerHour' },
};

const sim = new Simulation({ seed: 1, dt: hall.dt });
const built = buildScenario(sim, hall);
const link = attachSd(sim, model, {
  scenario: built,
  drives: [
    { variable: 'demand', source: 'orders', per: 'hour' },
    { variable: 'staff', crew: 'pickers' },
  ],
  measures: [
    { input: 'shippedPerHour', counter: 'shipped.consumed', per: 'hour' },
    { input: 'queue', loadsOn: ['main', 'feed1', 'feed2'] },
  ],
});
for (let h = 6; h <= 48; h += 6) {
  sim.run(6 * 3600);
  console.log(`hour ${h}: demand ${link.value('demand').toFixed(0)}/h, staff ${link.value('staff').toFixed(2)}, shipped ${link.value('shippedPerHour').toFixed(0)}/h, queue ${link.value('queue')}`);
}
const rows = link.result();
console.log(rows.times.length, 'hourly rows; turned away:', sim.metrics.count('orders.blocked'));
```

## Limits

- The rate and the headcount change at sync steps, not in between. A sync step
  of an hour is plenty for a model of weeks; a shorter one costs little.
- A crew's people are taken off by the highest index first; a model sets how
  many, not who.
- Delays are first order (`delay1`, `smooth`). A higher-order delay is two or
  three `delay1` in a row.
- Expressions have no arrays or subscripts, and no units are checked.
