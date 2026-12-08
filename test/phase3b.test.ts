// Phase 3, second part: decision variables, batch evaluation with common random
// numbers, and the CMA-ES optimiser.
import { describe, expect, it } from 'vitest';
import { CmaEs, type DecisionVariable, applyVariables, evaluateBatch, optimize } from '../src/ai/index.js';
import { validateScenario } from '../src/scenario/index.js';

/** Poisson arrivals (one a minute) to `capacity` parallel servers (exponential, mean 150 s), through a short queue conveyor. */
const queue = {
  version: 1,
  dt: 0.5,
  duration: 6 * 3600,
  nodes: [
    { type: 'source', id: 'in', output: 'q', interval: { exp: 60 } },
    { type: 'track', id: 'q', path: { start: [0, 0.8, 0], segments: [{ straight: 30 }] }, speed: 1, exits: ['servers'] },
    { type: 'station', id: 'servers', position: [31, 0.8, 0], capacity: 3, processTime: { exp: 150 }, output: 'out' },
    { type: 'sink', id: 'out' },
  ],
  kpis: [
    { name: 'Time in system', mean: 'out.timeInSystem' },
    { name: 'Served', count: 'out.consumed' },
  ],
};
const servers: DecisionVariable = { name: 'servers', path: 'nodes[id=servers].capacity', type: 'int', min: 1, max: 8 };

describe('decision variables', () => {
  it('set values by path in a copy, with id selectors and indices', () => {
    const s = applyVariables(queue, [servers, { name: 'speed', path: 'nodes[1].speed', min: 0.5, max: 2 }, { name: 'mode', path: 'nodes[id=q].policy', type: 'choice', choices: ['wait', 'recirculate'] }], [4.4, 2, 1]) as typeof queue;
    expect(s.nodes[2]).toMatchObject({ capacity: 4 });
    expect(s.nodes[1]).toMatchObject({ speed: 2, policy: 'recirculate' });
    expect(queue.nodes[2]).toMatchObject({ capacity: 3 });
    expect(validateScenario(s)).toEqual([]);
    expect(() => applyVariables(queue, [{ name: 'x', path: 'nodes[id=nope].capacity' }], [1])).toThrow(/no item with id "nope"/);
    expect(() => applyVariables(queue, [{ name: 'x', path: 'demand.rate' }], [1])).toThrow(/no "demand"/);
  });

  it('evaluate candidates over the same seeds: equal candidates give equal results, differences pair up', () => {
    const [a, b, c] = evaluateBatch(queue, [servers], [[3], [3], [4]], { seeds: [1, 2, 3, 4], duration: 3 * 3600 });
    expect(b!.perSeed).toEqual(a!.perSeed);
    expect(a!.values).toEqual({ servers: 3 });
    expect(c!.objective.mean).toBeLessThan(a!.objective.mean);
    // Same arrivals in each pair: one more server never makes a seed's time in system longer.
    c!.perSeed.forEach((v, i) => expect(v).toBeLessThanOrEqual(a!.perSeed[i]!));
    expect(a!.kpis.Served!.n).toBe(4);
  }, 60_000);
});

describe('CMA-ES', () => {
  it('minimises a shifted sphere in five dimensions', () => {
    const vars = Array.from({ length: 5 }, (_, i): DecisionVariable => ({ name: `x${i}`, path: `x${i}`, min: -5, max: 5 }));
    const es = new CmaEs(vars, { seed: 3 });
    for (let g = 0; g < 250; g++) es.tell(es.ask().map((x) => x.reduce((s, v) => s + (v - 1.3) ** 2, 0)));
    expect(es.best!.score).toBeLessThan(1e-8);
    es.best!.x.forEach((v) => expect(v).toBeCloseTo(1.3, 3));
  });

  it('is reproducible for a seed, and handles integers and choices', () => {
    const vars: DecisionVariable[] = [
      { name: 'n', path: 'n', type: 'int', min: 0, max: 20 },
      { name: 'c', path: 'c', type: 'choice', choices: ['a', 'b', 'c', 'd'] },
    ];
    const f = (x: number[]) => (x[0]! - 13) ** 2 + (x[1] === 2 ? 0 : 5);
    const go = () => {
      const es = new CmaEs(vars, { seed: 9 });
      for (let g = 0; g < 60; g++) es.tell(es.ask().map(f));
      return es.best!;
    };
    const a = go();
    expect(go()).toEqual(a);
    expect(a.x).toEqual([13, 2]);
    expect(a.score).toBe(0);
  });

  it('finds the cheapest server count for a queue (validated by trying every count)', () => {
    // Cost: €40 per server-hour of capacity vs €1 per minute a customer spends in the system, per hour of arrivals.
    const objective = (k: Record<string, number>, v: Record<string, unknown>) => 40 * (v.servers as number) + (60 * k['Time in system']!) / 60;
    const opts = { seeds: [1, 2, 3], duration: 4 * 3600, objective };
    const all = evaluateBatch(queue, [servers], [[1], [2], [3], [4], [5], [6], [7], [8]], opts);
    const truth = all.reduce((a, b) => (b.objective.mean < a.objective.mean ? b : a)).values.servers;
    const res = optimize(queue, [servers], { ...opts, budget: 60, seed: 2 });
    expect(res.best.values.servers).toBe(truth);
    // Repeated integer candidates are run once.
    expect(new Set(res.history.map((h) => h.values.servers)).size).toBe(res.history.length);
  }, 120_000);
});
