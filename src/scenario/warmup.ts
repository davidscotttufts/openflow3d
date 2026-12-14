import type { KpiDef } from '../core/export.js';
import type { Simulation } from '../core/simulation.js';
import type { BuiltScenario } from './build.js';

/**
 * Run `sim` for `duration` seconds and read `defs`, measuring only after a
 * warm-up of `warmup` seconds. The scenario's own KPIs then cover the window
 * (warmup, duration], as if every counter, statistic and busy time had been
 * reset at the warm-up:
 *
 * - `count`: the count during the window;
 * - `rate`: the count during the window per hour of window;
 * - `mean`: the mean of the values recorded during the window;
 * - `utilisation`: the busy share during the window.
 *
 * KPI functions that are not the scenario's own (`opts.kpis`) can't be
 * windowed and are read at the end, as they are. With `warmup` 0 this is just
 * `sim.run(duration)`. `atWarmup` is called when the warm-up ends (at once
 * with no warm-up), to mark busy times or counters. The run is the same either way: it
 * ends at the step nearest to `duration`, as without a warm-up, so the warm-up
 * changes what is measured, not what happens.
 * @internal
 */
export function runMeasured(sim: Simulation, built: BuiltScenario, defs: readonly KpiDef[], duration: number, warmup = 0, atWarmup?: () => void): number[] {
  if (!warmup) {
    atWarmup?.();
    sim.run(duration);
    return defs.map((d) => d.value(sim));
  }
  if (!(Number.isFinite(warmup) && warmup > 0 && warmup < duration)) throw new Error(`warmup must be at least 0 and less than the duration (${duration} s), not ${warmup}`);
  const specs = built.spec.kpis ?? [];
  const kindOf = (d: KpiDef): { kind: 'count' | 'timeShare' | 'mean'; stat?: string } | null => {
    const i = built.kpis.indexOf(d);
    const k = i >= 0 ? specs[i] : undefined;
    if (!k) return null;
    if (k.count !== undefined) return { kind: 'count' };
    if (k.mean !== undefined) return { kind: 'mean', stat: k.mean };
    return { kind: 'timeShare' }; // rate (per hour since 0) and utilisation (share since 0)
  };
  const kinds = defs.map(kindOf);
  const start = sim.time;
  sim.run(warmup);
  atWarmup?.();
  const t0 = sim.time;
  const before = defs.map((d, i) => {
    const k = kinds[i];
    if (k?.kind === 'mean') {
      const st = sim.metrics.stat(k.stat!);
      return { v: 0, n: st.count, sum: st.sum };
    }
    return { v: d.value(sim), n: 0, sum: 0 };
  });
  // To the same end as sim.run(duration): run(duration - warmup) would round the warm-up and the rest separately.
  sim.run(Math.max(0, start + duration - sim.time));
  const t1 = sim.time;
  return defs.map((d, i) => {
    const k = kinds[i];
    const b = before[i]!;
    if (!k) return d.value(sim);
    if (k.kind === 'count') return d.value(sim) - b.v;
    if (k.kind === 'mean') {
      const st = sim.metrics.stat(k.stat!);
      const n = st.count - b.n;
      return n > 0 ? (st.sum - b.sum) / n : 0;
    }
    return t1 > t0 ? (d.value(sim) * t1 - b.v * t0) / (t1 - t0) : 0;
  });
}
