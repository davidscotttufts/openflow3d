# Statistics, replications and bottlenecks

Tools for drawing conclusions from runs, not just watching them: percentiles, confidence intervals, fair comparisons and where the limit moves.

## Random streams

Everything random in a simulation goes through `sim.rng`, so the same seed gives the same run. A decision maker that needs randomness of its own (a dispatch policy, an agent, a what-if) should draw from a **named stream** instead:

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
import { replicateScenario } from 'openflow3d/scenario';
const r = replicateScenario(scenario, { seeds: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], duration: 8 * 3600 });
r.summary[0]; // { n: 10, mean, sd, half, low, high, level: 0.95 }
```

`pairedComparison(baseline, variant, { seeds })` runs both on the same seeds and pairs the runs, so the interval of the difference is much tighter than comparing two independent sets. Each KPI comes back with `base`, `variant`, `diff`, `relative` and `significant` (the interval excludes zero). For runs in Web Workers, `summarizeResults(await pool.replicate(scenario, seeds))` and `pairResults(baseResults, variantResults)` do the same with `ScenarioPool` results. `summarize(values)` and `tCritical(df, level)` are there for your own numbers.

## Shifting bottlenecks

`utilisationReport` ranks parts by how busy they were. The busiest part is not always the one holding the system back, and the limit often moves during a shift. `ShiftingBottleneck` applies the active-period method, sampled: every `interval` seconds a part is *active* if it was busy for at least `active` (default 98%) of the interval, and the part with the longest unbroken active period is the bottleneck at that moment. When the bottleneck changes while both parts are active, the overlap counts as *shifting* for both.

```ts
const bn = new ShiftingBottleneck(sim, { interval: 60 });
sim.run(8 * 3600);
bn.shares(); // [{ id: 'aisle/lift/0', sole: 0.61, shifting: 0.07, total: 0.68 }, …]
```

Call `bn.reset()` after a warm-up to measure from there.
