// Phase 6 of the AI roadmap: surrogates, trajectories and fault labels.
import { describe, expect, it } from 'vitest';
import { evaluateBatch, fitGaussianProcess, surrogateSearch, type DecisionVariable } from '../src/ai/index.js';
import { Simulation } from '../src/core/index.js';
import { TrajectoryRecorder, eventLog, faultIntervals, labelFaults } from '../src/data/index.js';
import { buildScenario } from '../src/scenario/index.js';

import { distributionCentreSpec } from '../examples/scenarios/distribution-centre.js';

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
  const queue = {
    version: 1,
    dt: 0.5,
    nodes: [
      { type: 'source', id: 'in', output: 'q', interval: { exp: 60 } },
      { type: 'track', id: 'q', path: { start: [-40, 0.8, 0], segments: [{ straight: 39.4 }] }, speed: 1, exits: ['servers'] },
      { type: 'station', id: 'servers', position: [0, 0.8, 0], capacity: 3, processTime: { exp: 150 }, output: 'out' },
      { type: 'sink', id: 'out' },
    ],
    kpis: [{ name: 'Time in system', mean: 'out.timeInSystem' }],
  };
  const vars: DecisionVariable[] = [
    { name: 'servers', path: 'nodes[id=servers].capacity', type: 'int', min: 1, max: 8 },
    { name: 'speed', path: 'nodes[id=q].speed', min: 0.25, max: 3 },
  ];
  // €40 per server, €30 per m/s of conveyor speed, €1 per second in the system.
  const opts = { seeds: [1, 2, 3], duration: 4 * 3600, objective: (k: Record<string, number>, v: Record<string, unknown>) => 40 * (v.servers as number) + 30 * (v.speed as number) + k['Time in system']! };

  it('matches a 64-point grid with a third of the simulations, and every pick is simulated', () => {
    const grid: number[][] = [];
    for (let s = 1; s <= 8; s++) for (const sp of [0.25, 0.5, 0.75, 1, 1.5, 2, 2.5, 3]) grid.push([s, sp]);
    const truth = evaluateBatch(queue, vars, grid, opts).reduce((a, b) => (b.objective.mean < a.objective.mean ? b : a));
    const r = surrogateSearch(queue, vars, { ...opts, budget: 60, seed: 1 });
    expect(r.history.length).toBeLessThanOrEqual(20);
    expect(r.best.values.servers).toBe(truth.values.servers);
    expect(r.best.objective.mean).toBeLessThan(truth.objective.mean * 1.02);
    // The reported best is a simulated result, not a prediction.
    const again = evaluateBatch(queue, vars, [r.best.values], opts)[0]!;
    expect(again.objective.mean).toBe(r.best.objective.mean);
    expect(r.looRmse).not.toBeNull();
    // Reproducible for a seed.
    expect(surrogateSearch(queue, vars, { ...opts, budget: 60, seed: 1 }).best.values).toEqual(r.best.values);
  }, 120_000);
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
