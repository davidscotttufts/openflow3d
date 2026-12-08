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
    const r = await pool.run(withRate(spec, rate), { seed, duration: 4 * 3600 });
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
<CapacityCurve result={result} unit="orders/h" />;
```

All runs start at once, so a `ScenarioPool` runs them in parallel on worker
threads; in Node, `run` can call `runScenario` directly. Runs are
deterministic, so the same sweep gives the same curve every time.

`CapacityCurve` draws achieved against offered load, with the seed range as a
band, the "keeps up" diagonal as a dashed reference, the knee marked, a hover
tooltip per point, and a data table (visible with `showTable`, always there for
screen readers).

**Reading it well:** run long enough to get past the start-up (or use a
scenario `warmup`), use at least three seeds, and include loads well past the
knee so the plateau shows. The binding resource is the busiest one *you
report*, so report every resource that could plausibly limit the system.

## Seeing the bottleneck

In the 3D view, `bottlenecks: true` (or `view.setBottlenecks({ threshold: 0.8, max: 3 })`)
labels the busiest parts and fullest conveyors while they stay above the
threshold, so a viewer sees *where* the system is limited, not just that it is.
For figures, `utilisationReport(sim, markBusy(sim))` ranks every part by busy
share over a period.
