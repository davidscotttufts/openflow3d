import { afterEach, describe, expect, it, vi } from 'vitest';
import { Simulation, buildScenario, compareScenarios, pairResults, replicateScenario, summarize, summarizeResults } from '../src/core/index.js';
import { handleRun } from '../src/worker/index.js';
import { goodsToPersonSpec } from '../examples/scenarios/goods-to-person.js';
import { inChild } from './helpers/child.js';
import { runYielding } from './helpers/yielding.js';

const spec = goodsToPersonSpec();
const kpi = (names: string[], values: number[][], n: string) => values[names.indexOf(n)]![0]!;

// The replications, comparisons and worker runs below run in a child process (test/helpers/child.ts),
// and the runs by hand yield as they go: whole and in this worker, they held it for seconds under load.
const scenarioModule = new URL('../src/scenario/index.ts', import.meta.url);
const replicate = (opts: object) => inChild<ReturnType<typeof replicateScenario>>(scenarioModule, 'replicateScenario', spec, opts);

describe('warm-up (opt-in)', () => {
  it('default 0 is unchanged, and the run itself is the same with a warm-up', async () => {
    const a = await replicate({ seeds: [2], duration: 1200 });
    const b = await replicate({ seeds: [2], duration: 1200, warmup: 0 });
    expect(b.values).toEqual(a.values);
    const sim = new Simulation({ seed: 2, dt: spec.dt });
    const built = buildScenario(sim, spec);
    await runYielding(sim, 1200);
    expect(a.values.map((v) => v[0])).toEqual(built.kpis.map((k) => k.value(sim)));
  }, 60_000);

  it('measures counts, rates, means and busy shares after the warm-up only', async () => {
    const W = 600;
    const D = 1800;
    const r = await replicate({ seeds: [2], duration: D, warmup: W });
    // The same run by hand: read everything at the warm-up and at the end.
    const sim = new Simulation({ seed: 2, dt: spec.dt });
    const built = buildScenario(sim, spec);
    const k = (n: string) => built.kpis.find((x) => x.name === n)!.value(sim);
    await runYielding(sim, W);
    const t0 = sim.time;
    const c0 = sim.metrics.count('orders.completed');
    const l0 = sim.metrics.count('release.lines');
    const st = sim.metrics.stat('orders.cycleTime');
    const n0 = st.count;
    const s0 = st.sum;
    const u0 = k('pick1 busy');
    await runYielding(sim, D - W);
    const t1 = sim.time;
    expect(t1 - t0).toBeCloseTo(D - W, 6);
    expect(kpi(r.kpis, r.values, 'Orders completed')).toBe(sim.metrics.count('orders.completed') - c0);
    expect(kpi(r.kpis, r.values, 'Lines picked / h')).toBeCloseTo(((sim.metrics.count('release.lines') - l0) * 3600) / (t1 - t0), 6);
    expect(kpi(r.kpis, r.values, 'Order cycle time (s)')).toBeCloseTo((st.sum - s0) / (st.count - n0), 6);
    expect(kpi(r.kpis, r.values, 'pick1 busy')).toBeCloseTo((k('pick1 busy') * t1 - u0 * t0) / (t1 - t0), 6);
    // And it differs from measuring the whole run (the empty start is left out).
    const whole = await replicate({ seeds: [2], duration: D });
    expect(kpi(r.kpis, r.values, 'Orders completed')).toBeLessThan(kpi(whole.kpis, whole.values, 'Orders completed'));
  }, 60_000);

  it('works in compareScenarios and in a worker run, and rejects a warm-up as long as the run', async () => {
    const c = await inChild<{ runs: { values: number[] }[] }>(scenarioModule, 'compareScenarios', [{ name: 'a', scenario: spec }], { seed: 2, duration: 1800, warmup: 600 });
    const r = await replicate({ seeds: [2], duration: 1800, warmup: 600 });
    expect(c.runs[0]!.values).toEqual(r.values.map((v) => v[0]));
    const w = await inChild<ReturnType<typeof handleRun>>(new URL('../src/worker/index.ts', import.meta.url), 'handleRun', { of3dRun: 1, id: 1, scenario: spec, seed: 2, duration: 1800, warmup: 600 });
    expect(w.ok && w.result.kpis.map((x) => x.value)).toEqual(r.values.map((v) => v[0]));
    expect(() => replicateScenario(spec, { seeds: [1], duration: 600, warmup: 600 })).toThrow(/warmup must be/);
  }, 60_000);
});

describe('summaries and pairing', () => {
  afterEach(() => vi.restoreAllMocks());

  it('gives no interval (NaN) from fewer than two values', () => {
    expect(summarize([5]).half).toBeNaN();
    expect(summarize([5]).mean).toBe(5);
    expect(summarize([]).mean).toBeNaN();
  });

  it('pairResults pairs by position, and warns about missing KPIs and unequal lengths', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const res = (vals: number[], name = 'x') => vals.map((value) => ({ kpis: [{ name, value }] }));
    const [d] = pairResults(res([10, 12, 14]), res([11, 13.5, 15]));
    expect(d!.diff.mean).toBeCloseTo(1.1666667, 6);
    expect(d!.diff.n).toBe(3);
    expect(d!.significant).toBe(true);
    expect(warn).not.toHaveBeenCalled();
    pairResults(res([10, 12, 14]), res([11, 13]));
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/3 baseline results but 2 variant/));
    const missing = [{ kpis: [{ name: 'x', value: 1 }] }, { kpis: [] as { name: string; value: number }[] }];
    const [s] = summarizeResults(missing);
    expect(s!.summary.mean).toBeNaN();
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/KPI "x" is not a finite number in 1 of 2 runs/));
  });
});
