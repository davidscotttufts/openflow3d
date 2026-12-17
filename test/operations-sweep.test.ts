// Sweeps and the optimiser over a scenario and its operations file.
import { afterEach, describe, expect, it } from 'vitest';
import { optimizeSite, runOperations, sweepSite } from '../src/operations/index.js';
import { breathe } from './helpers/yielding.js';
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
afterEach(breathe);

const scenario: Loose = {
  version: 1,
  dt: 0.5,
  duration: 1800,
  nodes: [{ type: 'sink', id: 'out' }, { type: 'crew', id: 'people', home: [20, 0, 0], size: 1 }],
  kpis: [{ name: 'Out', count: 'out.consumed' }],
};
const operations: Loose = {
  operations: 1,
  pickAreas: [{ id: 'racks', position: [20, 0, 5], aisles: 2, bays: 10, crew: 'people', output: 'out' }],
  orders: [{ rate: 240, skus: { count: 50 }, area: 'racks' }],
  kpis: [{ name: 'Tours', count: 'racks.tours' }],
};
const vars = [
  { name: 'people', path: 'nodes[id=people].size', type: 'int' as const, min: 1, max: 4 },
  { name: 'batch', path: 'operations.pickAreas[id=racks].batch', type: 'int' as const, min: 1, max: 4 },
];

describe('sweeping a site', () => {
  it('sets values in both files, and gives the KPIs of both as a run does', () => {
    const [a, b, c] = sweepSite({ scenario, operations }, vars, [[1, 1], [1, 4], { people: 3, batch: 1 }], { seeds: [1, 2] });
    expect(b!.kpis.Out!.mean).toBeGreaterThan(a!.kpis.Out!.mean);
    expect(c!.kpis.Out!.mean).toBeGreaterThan(a!.kpis.Out!.mean);
    const s = structuredClone(scenario);
    const o = structuredClone(operations);
    s.nodes[1].size = 3;
    o.pickAreas[0].batch = 1;
    const { sim, built } = runOperations(s, o, { seed: 2 });
    expect(c!.perSeed[1]).toBe(built.kpis[0]!.value(sim));
    expect(Object.keys(c!.kpis)).toEqual(['Out', 'Tours']);
    // Neither file is touched.
    expect(operations.pickAreas[0]).not.toHaveProperty('batch');
  });

  it('optimises on a KPI of the operations file', () => {
    const r = optimizeSite({ scenario, operations }, vars.slice(1), { seeds: [1], objective: 'Out', maximize: true, budget: 8, duration: 900 });
    expect(r.best.values.batch).toBeGreaterThan(1);
    expect(r.history.length).toBeLessThanOrEqual(4);
  });

  it('says what is wrong: a place that is not there, a value that makes a file invalid, a misspelt key', () => {
    const site = { scenario, operations };
    expect(() => sweepSite(site, [{ name: 'x', path: 'operations.pickAreas[id=nope].batch' }], [[1]])).toThrow(/nope/);
    expect(() => sweepSite(site, [{ name: 'crew', path: 'operations.pickAreas[id=racks].crew', type: 'choice', choices: ['people', 'ghosts'] }], [[1]])).toThrow(/ghosts/);
    expect(() => sweepSite({ scenario, operatoins: operations } as Loose, vars, [[1, 1]])).toThrow(/operatoins/);
    expect(() => sweepSite({ scenario, operations: { operations: 1, docks: { nowhere: {} } } }, vars, [[1, 1]])).toThrow(/nowhere/);
  });
});
