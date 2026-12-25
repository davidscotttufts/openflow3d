# Statistics, replications and bottlenecks

Tools for drawing conclusions from runs, not just watching them: percentiles, confidence intervals, fair comparisons and where the limit moves.

## Random streams

Everything random in a simulation comes from its seed, so the same seed gives the same run: arrivals and random failures from streams of their own (see [below](#replications-and-confidence-intervals)), the rest from `sim.rng`. The seed is a whole number (negative or large ones are fine; the generator uses it modulo 2^32). Anything else, such as NaN, 1.5 or `"abc"`, throws, because it would quietly give the same run as another seed. A decision maker that needs randomness of its own (a dispatch policy, an agent, a what-if) should draw from a **named stream** instead:

<!-- ts-prelude
import { ShiftingBottleneck, type ScenarioSpec, type Simulation } from 'openflow3d';
declare const sim: Simulation;
declare const scenario: ScenarioSpec;
declare const candidates: string[];
-->

```ts
const r = sim.stream('policy:dispatch');
const pick = r.pick(candidates);
```

A stream depends only on the simulation's seed and its name. Drawing from it never shifts the numbers of `sim.rng` or of any other stream, so swapping one policy for another leaves arrivals, process times and failures exactly as they were. That is what makes comparisons between policies fair (*common random numbers*). `Rng.getState()` and `setState()` save and restore a generator; `Rng.derive(seed, name)` and `streamSeed(seed, name)` give the same streams outside a simulation.

## Spread and percentiles

Every statistic (`sim.metrics.stat(name)`) has `count`, `mean`, `min`, `max`, and now `variance` and `stdev`. For percentiles, keep the values: `new Simulation({ keepSamples: true })` keeps them for every statistic, or `stat.keep()` for one. Then:

```ts
const t = sim.metrics.stat('orders.cycleTime');
t.quantile(0.5);  // median order cycle time
t.quantile(0.95); // 95th percentile
```

`metrics.statNames()` lists every statistic recorded.

## Replications and confidence intervals

One run is one sample. `replicateScenario` runs a scenario once per seed and gives each KPI's mean with a Student-t confidence interval:

```ts
import { replicateScenario } from 'openflow3d';
const r = replicateScenario(scenario, { seeds: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], duration: 8 * 3600 });
r.summary[0]; // { n: 10, mean, sd, half, low, high, level: 0.95 }
```

With fewer than two seeds there is no interval: `half`, `low` and `high` are `NaN`, not 0. A KPI that some run did not give a number for (missing, or NaN) has a NaN summary, and a warning names it. `summarize(values)` itself refuses a value that isn't a finite number, naming its index, and `replicateScenario` refuses an option it doesn't know (`seds` for `seeds`) rather than running with the default. A named stream needs a non-empty string name.

`pairedComparison(baseline, variant, { seeds })` runs both on the same seeds and pairs the runs. Each KPI comes back with `base`, `variant`, `diff`, `relative` and `significant` (the interval excludes zero). KPIs are paired by name: a KPI only one arm has is left out with a warning, and two arms with no name in common are an error. When the baseline mean is 0, `relative` is `NaN` (`null` in JSON) and `note` says why. For runs in Web Workers, `summarizeResults(await pool.replicate(scenario, seeds))` and `pairResults(baseResults, variantResults)` do the same with `ScenarioPool` results. Each pool result carries its `seed`, so `pairResults` pairs runs by seed in any order (a seed in one set only is left out with a warning); results without a `seed` of their own are paired by position. A mix (some results with a `seed`, some without) is an error, not paired by position. A confidence `level` other than 0.9, 0.95 or 0.99 is refused before any run. `summarize(values)` and `tCritical(df, level)` are there for your own numbers. From the command line: `openflow3d compare base.json variant.json --seeds 1-10`.

How much pairing helps depends on how alike the random draws in a pair are. When the variants differ only in parameters (a process time, a speed, a policy that draws from its own named stream), both runs of a pair see the same arrivals and failures, and the interval of the difference is much tighter than comparing two independent sets. When the variants differ in **structure** (another station, another conveyor, a different route), the model consumes random numbers in a different order, but demand and failures have random streams of their own, so both runs of a pair still see the same arrivals and failures. With `"streams": "shared"` they don't; the comparison is still valid then, just less tight, closer to comparing independent sets.

By default (`"streams": "separate"`) sources and order streams draw from `demand:<id>` and random failures from `failures:<target>`, so adding a failure or a station leaves the arrivals of every seed as they were. `"shared"`, the default up to 1.0.0-rc.8, keeps one generator for everything: set it to reproduce figures from before, with `"streams": "shared"` in the scenario, or by passing `streams: 'shared'` to `replicateScenario`, `pairedComparison` or `compareScenarios` (it overrides the scenario's field), or `--streams shared` to `openflow3d compare`, `run` and `check`; the MCP tools that compare take `streams` too.

## Warm-up

A model that starts empty spends its first minutes filling up, and a KPI over the whole run mixes that start-up in. Pass `warmup` (seconds) to measure only after it:

```ts run
import { replicateScenario } from 'openflow3d';

const line = {
  version: 1,
  nodes: [
    { type: 'source', id: 'in', output: 'belt', interval: { exp: 10 } },
    { type: 'track', id: 'belt', path: { start: [0, 0.8, 0], segments: [{ straight: 20 }] }, exits: ['pick'] },
    { type: 'station', id: 'pick', position: [21, 0.8, 0], processTime: { uniform: [6, 10] }, output: 'out' },
    { type: 'sink', id: 'out' },
  ],
  kpis: [
    { name: 'Totes / h', rate: 'out.consumed' },
    { name: 'Time in system (s)', mean: 'out.timeInSystem' },
    { name: 'Picker busy', utilisation: 'pick' },
  ],
};
const r = replicateScenario(line, { seeds: [1, 2, 3], duration: 2 * 3600, warmup: 1800 });
console.log(r.kpis.map((k, i) => `${k}: ${r.summary[i]!.mean.toFixed(2)} ± ${r.summary[i]!.half.toFixed(2)}`).join('\n'));
```

The run is the same; only what is measured changes. It ends at the step nearest to `duration`, as without a warm-up, even when the warm-up is not a whole number of steps. The scenario's KPIs then cover the time after the warm-up, as if every counter, statistic and busy time were reset at that moment: a `count` counts only after it, a `rate` is per hour of the measured time, a `mean` averages only the values recorded after it, and a `utilisation` is the busy share after it. `duration` includes the warm-up. KPI functions you pass yourself (`kpis`) are read at the end as they are. `compareScenarios`, `pairedComparison`, `ScenarioPool.run` and `openflow3d compare --warmup` take the same option; the default, 0, measures the whole run.

A `mean` KPI whose statistic recorded no values (for example `orders.cycleTime` when no order finished) reads 0, not "no value", so a mean of 0 in a short run can mean that nothing was measured. Look at a `count` KPI of the same thing (`orders.completed`) to tell the two apart; replication summaries average such a 0 like any other value.

How long? Plot a KPI over time from a few seeds (`KpiRecorder`; KPI names must be unique and can't be `t`, the time column) and pick a time after which it no longer trends; a few times the longest cycle in the model (an order's time in the system, a truck interval) is a sensible start. The scenario's own `warmup` field is something else: it is where a 3D view starts playing, and does not change any figure.

## Shifting bottlenecks

`utilisationReport` ranks parts by how busy they were. The busiest part is not always the one holding the system back, and the limit often moves during a shift. `ShiftingBottleneck` applies the active-period method, sampled: every `interval` seconds a part is *active* if it was busy for at least `active` (default 98%) of the interval, and the part with the longest unbroken active period is the bottleneck at that moment. When the bottleneck changes while both parts are active, the overlap counts as *shifting* for both.

A station with several servers (`capacity` above 1) is active only when all its servers work: its share is server-seconds ÷ capacity (`station.serverBusyTime()`). In `utilisationReport` it counts as busy while any one server works. So an 8-server station that is "87% busy" there may have only about 30% of its capacity in use, and it is not named the bottleneck over a single-server station that is full.

```ts
const bn = new ShiftingBottleneck(sim, { interval: 60 });
sim.run(8 * 3600);
bn.shares(); // [{ id: 'aisle/lift/0', sole: 0.61, shifting: 0.07, total: 0.68 }, …]
```

It measures from when it is created (its first interval counts), and `bn.reset()` after a warm-up measures from there. `active` must be a share above 0 and at most 1.

A `Monitor` (the moving averages behind heat maps, which `FlowView` creates) likewise measures from its creation: one added to a simulation that has already run counts only busy time from then on, and its first sample covers a whole `every` seconds.
