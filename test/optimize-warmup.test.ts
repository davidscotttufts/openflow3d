// A warm-up for the optimiser and the sweeps: candidates are judged on (warmup, duration], as
// compareScenarios measures; and scaleDemand from openflow3d/network.
import { afterEach, describe, expect, it } from 'vitest';
import { Simulation } from '../src/core/simulation.js';
import { evaluateBatch, optimize, surrogateSearch } from '../src/ai/index.js';
import { buildScenario } from '../src/scenario/build.js';
import { runMeasured } from '../src/scenario/warmup.js';
import { demandGenerators, scaleDemand } from '../src/network/index.js';
import { optimizeSite, sweepSite } from '../src/operations/index.js';
import { buildSite } from '../src/operations/build-site.js';
import { assertOperations } from '../src/operations/validate.js';
import { breathe } from './helpers/yielding.js';
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
afterEach(breathe);

// A source, a station that takes a while, a sink: the first loads take time to come through.
const line: Loose = {
  version: 1,
  duration: 600,
  nodes: [
    { type: 'source', id: 'in', output: 'st', interval: 20 },
    { type: 'station', id: 'st', position: [0, 0.8, 0], processTime: 30, capacity: 2, output: 'out' },
    { type: 'sink', id: 'out' },
  ],
  kpis: [
    { name: 'Out / h', rate: 'out.consumed' },
    { name: 'Out', count: 'out.consumed' },
  ],
};
const cap = [{ name: 'capacity', path: 'nodes[id=st].capacity', type: 'int' as const, min: 1, max: 3 }];

/** The KPIs of one run, measured after `warmup`, as compareScenarios does. */
function measured(spec: Loose, seed: number, duration: number, warmup: number): number[] {
  const sim = new Simulation({ seed });
  const built = buildScenario(sim, spec);
  return runMeasured(sim, built, built.kpis, duration, warmup);
}

describe('evaluateBatch, optimize and surrogateSearch: warmup', () => {
  it('measures each candidate over (warmup, duration]', () => {
    const [e] = evaluateBatch(line, cap, [[2]], { seeds: [1, 2], warmup: 120 });
    expect(e!.perSeed).toEqual([1, 2].map((s) => measured(line, s, 600, 120)[0]));
    expect(e!.kpis.Out!.mean).toBe((measured(line, 1, 600, 120)[1]! + measured(line, 2, 600, 120)[1]!) / 2);
    // Without it, the empty start is in the figures: fewer out per hour.
    const [plain] = evaluateBatch(line, cap, [[2]], { seeds: [1, 2] });
    expect(e!.objective.mean).toBeGreaterThan(plain!.objective.mean);
  });

  it('gives the same figures as before with warmup 0 or none', () => {
    const none = evaluateBatch(line, cap, [[1], [3]], { seeds: [1] });
    expect(evaluateBatch(line, cap, [[1], [3]], { seeds: [1], warmup: 0 })).toEqual(none);
    expect(evaluateBatch(line, cap, [[2]], { seeds: [1] })[0]!.perSeed).toEqual([measured(line, 1, 600, 0)[0]]);
  });

  it('is an option of optimize and surrogateSearch', () => {
    const r = optimize(line, cap, { seeds: [1], budget: 3, warmup: 120, maximize: true, popSize: 2 });
    for (const e of r.history) expect(e.perSeed[0]).toBe(measured({ ...line, nodes: line.nodes.map((n: Loose) => (n.id === 'st' ? { ...n, capacity: e.values.capacity } : n)) }, 1, 600, 120)[0]);
    const s = surrogateSearch(line, cap, { seeds: [1], budget: 3, warmup: 120 });
    expect(s.history.length).toBeGreaterThan(0);
  });

  it('refuses a warm-up that is not less than the duration or not a number', () => {
    expect(() => evaluateBatch(line, cap, [[1]], { seeds: [1], duration: 300, warmup: 300 })).toThrow(/evaluateBatch: warmup must be less than the duration \(300 s\)/);
    expect(() => evaluateBatch(line, cap, [[1]], { seeds: [1], warmup: -1 })).toThrow(/warmup must be a number of seconds ≥ 0/);
    expect(() => optimize(line, cap, { seeds: [1], budget: 2, warmup: '60' as never })).toThrow(/warmup must be a number of seconds ≥ 0/);
  });
});

describe('sweepSite and optimizeSite: warmup', () => {
  const scenario: Loose = { version: 1, dt: 0.5, duration: 900, nodes: [{ type: 'sink', id: 'out' }, { type: 'crew', id: 'people', home: [20, 0, 0], size: 1 }], kpis: [{ name: 'Out', count: 'out.consumed' }] };
  const operations: Loose = { operations: 1, pickAreas: [{ id: 'racks', position: [20, 0, 5], aisles: 2, bays: 10, crew: 'people', output: 'out' }], orders: [{ rate: 240, skus: { count: 50 }, area: 'racks' }] };
  const people = [{ name: 'people', path: 'nodes[id=people].size', type: 'int' as const, min: 1, max: 3 }];

  it('counts only what is done after the warm-up', () => {
    const [w] = sweepSite({ scenario, operations }, people, [[2]], { seeds: [1], warmup: 300 });
    const s = structuredClone(scenario);
    s.nodes[1].size = 2;
    const sim = new Simulation({ seed: 1, dt: 0.5 });
    const built = buildSite(sim, s, assertOperations(operations, s));
    expect(w!.perSeed[0]).toBe(runMeasured(sim, built, built.kpis, 900, 300)[0]);
    const [all] = sweepSite({ scenario, operations }, people, [[2]], { seeds: [1] });
    expect(w!.perSeed[0]).toBeLessThan(all!.perSeed[0]!);
    expect(optimizeSite({ scenario, operations }, people, { seeds: [1], budget: 2, warmup: 300, popSize: 2 }).history.length).toBeGreaterThan(0);
  });
});

describe('openflow3d/network: scaleDemand', () => {
  const scenario: Loose = { version: 1, nodes: [{ type: 'source', id: 'a', output: 'out', rate: 100 }, { type: 'source', id: 'b', output: 'out', interval: 36 }, { type: 'sink', id: 'out' }] };

  it('is exported and scales the generators named, leaving the files untouched', () => {
    const gens = demandGenerators(scenario, undefined, 0, 3600);
    const r = scaleDemand(scenario, undefined, gens, new Map([['a', 1.5], ['b', 2]]));
    expect(r.scenario.nodes[0]).toMatchObject({ id: 'a', rate: 150 });
    expect(r.scenario.nodes[1]).toMatchObject({ id: 'b', interval: 18 });
    expect(scenario.nodes[0].rate).toBe(100);
    expect(r.operations).toBeUndefined();
  });

  it('refuses a bad factor, an unknown id and generators of other files', () => {
    const gens = demandGenerators(scenario, undefined, 0, 3600);
    expect(() => scaleDemand(scenario, undefined, gens, new Map([['a', -1]]))).toThrow(/factor for "a" must be a finite number ≥ 0/);
    expect(() => scaleDemand(scenario, undefined, gens, new Map([['zz', 2]]))).toThrow(/no demand generator "zz"/);
    expect(() => scaleDemand(scenario, undefined, gens, { a: 2 } as never)).toThrow(/must be a Map/);
    const other = { ...scenario, nodes: [scenario.nodes[2], ...scenario.nodes.slice(0, 2)] };
    expect(() => scaleDemand(other, undefined, gens, new Map([['a', 2]]))).toThrow(/generator "a" is not in these files/);
  });
});
