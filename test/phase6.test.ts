// Phase 6 of the AI roadmap: surrogates, trajectories and fault labels.
import { describe, expect, it } from 'vitest';
import { fitGaussianProcess } from '../src/ai/index.js';
import { Simulation } from '../src/core/index.js';
import { TrajectoryRecorder, eventLog, faultIntervals, labelFaults } from '../src/data/index.js';
import { buildScenario } from '../src/scenario/index.js';

import { distributionCentreSpec } from '../examples/scenarios/distribution-centre.js';
import { inChild } from './helpers/child.js';

describe('Gaussian-process surrogate', () => {
  it('fits a smooth function and knows where it is unsure', () => {
    const f = (x: number) => Math.sin(6 * x) + x;
    const X = Array.from({ length: 25 }, (_, i) => [i / 24]);
    const gp = fitGaussianProcess(X, X.map(([x]) => f(x!)));
    for (const x of [0.13, 0.51, 0.87]) expect(Math.abs(gp.predict([x]).mean - f(x))).toBeLessThan(0.02);
    expect(gp.looRmse).toBeLessThan(0.05);
    // Far outside the data the spread grows.
    expect(gp.predict([3]).sd).toBeGreaterThan(gp.predict([0.5]).sd * 10);
  });
});

describe('surrogate-assisted search', () => {
  // In a child process (test/helpers/jobs/phase6.ts): 60 to 200 four-hour simulations held the
  // test worker for seconds at a time, long enough under load for Vitest's own messages to it to
  // time out. The comparison is the same; only where it runs changed.
  it('matches a 64-point grid with a third of the simulations, and every pick is simulated', async () => {
    type Pick = { values: Record<string, number>; objective: number };
    const r = await inChild<{ truth: Pick; simulations: number; best: Pick; looRmse: number | null; again: number; repeat: Record<string, number> }>(new URL('./helpers/jobs/phase6.ts', import.meta.url), 'surrogateVsGrid');
    expect(r.simulations).toBeLessThanOrEqual(20);
    expect(r.best.values.servers).toBe(r.truth.values.servers);
    expect(r.best.objective).toBeLessThan(r.truth.objective * 1.02);
    // The reported best is a simulated result, not a prediction.
    expect(r.again).toBe(r.best.objective);
    expect(r.looRmse).not.toBeNull();
    // Reproducible for a seed.
    expect(r.repeat).toEqual(r.best.values);
  }, 300_000);
});

describe('trajectories and fault labels', () => {
  it('records every vehicle each interval and labels events with the faults active', () => {
    const spec = { ...distributionCentreSpec(), failures: [{ target: 'sorter', at: 600, duration: 300 }] };
    const sim = new Simulation({ seed: 1, dt: spec.dt, recordHistory: true });
    buildScenario(sim, spec as never);
    const rec = new TrajectoryRecorder(sim, 5);
    sim.run(1200);
    const agents = new Set(rec.points.map((p) => p.agent));
    expect([...agents].sort()).toEqual(['forklifts/vehicle/0', 'forklifts/vehicle/1']);
    expect(rec.points.length).toBe(agents.size * Math.round(1200 / 5 + 1));
    expect(rec.points.some((p) => p.load !== null)).toBe(true);

    const faults = faultIntervals(sim);
    expect(faults).toEqual([{ target: 'sorter', from: 600, to: 900 }]);
    const labelled = labelFaults(eventLog(sim), faults);
    const during = labelled.filter((e) => e.t >= 600 && e.t < 900);
    expect(during.length).toBeGreaterThan(0);
    expect(during.every((e) => e.faults.includes('sorter'))).toBe(true);
    expect(labelled.filter((e) => e.t < 600).every((e) => !e.faults.length && !e.atFault)).toBe(true);
    // Nothing is sorted while the sorter is down.
    expect(during.filter((e) => e.at === 'sorter' && e.event === 'sorted')).toEqual([]);
  }, 60_000);
});
