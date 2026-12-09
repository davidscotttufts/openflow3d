# Capacity sweeps

"What can this design do?" is the first question a buyer asks. A capacity sweep
answers it: run the model at a range of offered loads, several seeds each, and
see where achieved throughput stops keeping up — the **knee** — and which
resource is busiest there — the **bottleneck**.

```ts
import { capacitySweep } from 'openflow3d';
import { ScenarioPool } from 'openflow3d/worker';
import { CapacityCurve } from 'openflow3d/react';

// The worker script ships as openflow3d/standalone/worker.js. import.meta.resolve finds it in
// Node and in bundlers that support it; otherwise copy the file next to your page and use its URL.
const pool = new ScenarioPool(() => new Worker(import.meta.resolve('openflow3d/standalone/worker.js')));
const withRate = (spec, rate) => ({ ...spec, demand: spec.demand.map((d) => ({ ...d, rate })) });

const result = await capacitySweep({
  loads: [200, 400, 600, 800, 1000],
  seeds: [1, 2, 3],
  run: async (rate, seed) => {
    // 4.5 h, of which the first 30 min is warm-up: KPIs cover the last 4 h.
    const r = await pool.run(withRate(spec, rate), { seed, duration: 4.5 * 3600, warmup: 1800 });
    const kpi = (name) => r.kpis.find((k) => k.name === name).value;
    return {
      throughput: kpi('Orders completed') / 4,
      utilisation: { 'pick stations': kpi('pick1 busy'), 'outbound lift': kpi('Lift out busy') },
    };
  },
});

// result.knee: the highest load still kept up with (≥ 95% by default)
// result.capacity: the most throughput seen
// result.binding: the busiest resource where it stops keeping up
// result.points[i].summary: mean throughput at that load ± a 95% half-width over the seeds
<CapacityCurve result={result} unit="orders/h" />;
```

All runs start at once, so a `ScenarioPool` runs them in parallel on worker
threads; in Node, `run` can call `runScenario` directly. Runs are
deterministic, so the same sweep gives the same curve every time.

`CapacityCurve` draws achieved against offered load, with the seed range as a
band, the "keeps up" diagonal as a dashed reference, the knee marked, a hover
tooltip per point, and a data table (visible with `showTable`, always there for
screen readers).

**Reading it well:** leave the start-up out of the figures with a `warmup` in
the run options (as above; `runScenario` callers can use `replicateScenario`
or `compareScenarios` with `warmup`), see [Statistics](statistics.md#warm-up).
The scenario's own `warmup` field only sets where a 3D view starts; it does
not change any figure. Use at least three seeds (each point's `summary.half`
says how sure the mean is) and include loads well past the knee so the
plateau shows. Loads must be distinct numbers, and a run whose throughput
is not a finite number stops the sweep with an error naming the load and
seed. The binding resource is the busiest one *you report*, so report every
resource that could plausibly limit the system. A utilisation or value that
some runs at a load do not report is left out of that mean (it is not counted
as idle or as 0): the point's `missing` counts the runs without it, and one
warning lists them. Options are checked before any run: an unknown key
(`keepup`), a `run` that is not a function or a `level` other than 0.9, 0.95
or 0.99 is an error.

## Seeing the bottleneck

In the 3D view, `bottlenecks: true` (or `view.setBottlenecks({ threshold: 0.8, max: 3 })`)
labels the busiest parts and fullest conveyors while they stay above the
threshold, so a viewer sees *where* the system is limited, not just that it is.
For figures, `utilisationReport(sim, markBusy(sim))` ranks every part by busy
share over a period.
