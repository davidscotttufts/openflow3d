import { describe, expect, it } from 'vitest';
import { capacitySweep } from '../src/core/index.js';
import { goodsToPersonSpec } from '../examples/scenarios/goods-to-person.js';
import { runScenarioYielding } from './helpers/yielding.js';

describe('capacitySweep', () => {
  it('finds the knee and the binding resource of a toy system', async () => {
    // A server that does at most 100/h: below that it keeps up, above it is the bottleneck.
    const r = await capacitySweep({
      loads: [150, 50, 90, 300],
      seeds: [1, 2],
      run: (load, seed) => ({ throughput: Math.min(load, 100) * (1 - seed * 0.001), utilisation: { server: Math.min(1, load / 100), belt: load / 1000 } }),
    });
    expect(r.points.map((p) => p.load)).toEqual([50, 90, 150, 300]);
    expect(r.knee).toBe(90);
    expect(r.capacity).toBeCloseTo(99.85, 1);
    expect(r.binding).toBe('server');
    expect(r.points[2]!.keepsUp).toBe(false);
    expect(r.points[0]!.throughput.min).toBeLessThan(r.points[0]!.throughput.max);
  });

  it('sweeps a real scenario, deterministically', async () => {
    const run = async (rate: number, seed: number) => {
      const spec = { ...goodsToPersonSpec({ stations: 2, ordersPerHour: rate }), seed };
      // runScenario, letting the test worker answer as it runs.
      const { sim, built } = await runScenarioYielding(spec, { duration: 1800 });
      const kpi = (n: string) => built.kpis.find((k) => k.name === n)!.value(sim);
      return {
        throughput: kpi('Orders completed') * 2,
        utilisation: { pick1: kpi('pick1 busy'), pick2: kpi('pick2 busy'), 'lift out': kpi('Lift out busy') },
      };
    };
    const a = await capacitySweep({ loads: [60, 2400], seeds: [1], run });
    const b = await capacitySweep({ loads: [60, 2400], seeds: [1], run });
    expect(a).toEqual(b);
    expect(a.points[1]!.throughput.mean).toBeLessThan(2400 * 0.95); // far beyond two stations
    expect(a.points[1]!.throughput.mean).toBeGreaterThan(a.points[0]!.throughput.mean);
    expect(a.binding).not.toBeNull();
  }, 60_000);
});

describe('utilisationReport', () => {
  it('ranks parts by busy share, from a mark', async () => {
    const { Simulation, buildScenario, markBusy, utilisationReport } = await import('../src/core/index.js');
    const spec = goodsToPersonSpec({ stations: 2, ordersPerHour: 3000 });
    const sim = new Simulation({ seed: 1 });
    buildScenario(sim, spec);
    sim.run(600);
    const mark = markBusy(sim);
    sim.run(600);
    const r = utilisationReport(sim, mark);
    expect(r.length).toBeGreaterThan(4);
    for (let i = 1; i < r.length; i++) expect(r[i - 1]!.busy).toBeGreaterThanOrEqual(r[i]!.busy);
    expect(r.map((x) => x.id)).toContain('aisle/lift/0');
    expect(r[0]!.busy).toBeGreaterThan(0.5); // overloaded: something is busy most of the time
  }, 60_000); // about a second alone, past the 5 s default under load
});

describe('capacitySweep input checks and per-point summary', () => {
  const run = (load: number, seed: number) => ({ throughput: Math.min(load, 100) - seed });
  it('throws on empty, repeated or non-finite loads', async () => {
    await expect(capacitySweep({ loads: [], run })).rejects.toThrow(/loads is empty/);
    await expect(capacitySweep({ loads: [50, 100, 50], run })).rejects.toThrow(/load 50 is given twice/);
    await expect(capacitySweep({ loads: [50, Number.NaN], run })).rejects.toThrow(/loads\[1\] must be a finite number/);
  });
  it('throws when a run gives a throughput that is not a finite number, naming the load and seed', async () => {
    await expect(capacitySweep({ loads: [50, 100], seeds: [1, 2], run: (load, seed) => ({ throughput: load === 100 && seed === 2 ? Number.NaN : load }) })).rejects.toThrow(/run\(100, 2\) returned throughput NaN/);
    await expect(capacitySweep({ loads: [50], run: () => ({}) as never })).rejects.toThrow(/returned throughput undefined/);
  });
  it('gives each point a mean and half-width over the seeds', async () => {
    const r = await capacitySweep({ loads: [50, 200], seeds: [1, 2, 3], run });
    expect(r.points[0]!.summary.mean).toBeCloseTo(48);
    expect(r.points[0]!.summary.n).toBe(3);
    expect(r.points[0]!.summary.half).toBeCloseTo((4.303 * 1) / Math.sqrt(3), 6);
    const one = await capacitySweep({ loads: [50], seeds: [1], run });
    expect(one.points[0]!.summary.half).toBeNaN();
  });
});
