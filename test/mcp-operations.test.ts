// The MCP tools with an operations file beside the scenario. These need `npm run build` (skipped before it).
import { afterEach, describe, expect, it } from 'vitest';
import { distFresh } from './helpers/dist.js';
import { breathe } from './helpers/yielding.js';
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
const mod = (m: string): Promise<Loose> => import(/* @vite-ignore */ m);
const built = distFresh();
const { handlers: h } = built ? await mod(new URL('../bin/mcp-tools.mjs', import.meta.url).pathname) : { handlers: {} as Loose };
afterEach(breathe);

const scenario: Loose = {
  version: 1,
  name: 'Small hall',
  dt: 0.5,
  duration: 900,
  nodes: [
    { type: 'source', id: 'in', interval: 30, output: 'out' },
    { type: 'sink', id: 'out' },
    { type: 'sink', id: 'elsewhere' },
    { type: 'crew', id: 'people', home: [20, 0, 0], size: 1 },
  ],
  kpis: [{ name: 'Out', count: 'out.consumed' }],
};
const operations = (orders = 2, more: Loose = {}): Loose => ({
  operations: 1,
  pickAreas: [{ id: 'racks', position: [20, 0, 5], aisles: 1, bays: 4, crew: 'people', output: 'out', ...more }],
  orders: [{ area: 'racks', list: Array.from({ length: orders }, (_, i) => ({ at: i * 60, skus: ['A-1'] })) }],
  kpis: [{ name: 'Orders made', count: 'orders.created' }],
});

describe.skipIf(!built)('MCP tools with operations', () => {
  it('validate, run and check take them', async () => {
    expect(await h.validate_scenario({ scenario, operations: operations() })).toMatchObject({ valid: true });
    const bad = await h.validate_scenario({ scenario, operations: { operations: 1, docks: { nowhere: {} } } });
    expect(JSON.stringify(bad.issues)).toContain('nowhere');
    const run = await h.run_scenario({ scenario, operations: operations() });
    expect(run.kpis['Orders made']).toBe(2);
    expect(run.provenance.operationsHash).toMatch(/^[0-9a-f]{8}$/);
    expect((await h.run_scenario({ scenario, operations: operations(), warmup: 300 })).kpis['Orders made']).toBe(0);
    const check = await h.check_scenario({ scenario, operations: operations(2, { load: { dest: 'elsewhere' } }) });
    expect(check.checks.find((c: Loose) => c.name === 'reachable')).toMatchObject({ status: 'fail', detail: expect.stringContaining('racks') });
  });

  it('compare takes them for each variant', async () => {
    const r = await h.compare_scenarios({ variants: [{ name: 'two', scenario, operations: operations(2) }, { name: 'three', scenario, operations: operations(3) }, { name: 'none', scenario }] });
    const k = r.kpis.indexOf('Orders made');
    expect(r.runs.map((x: Loose) => x.values[k])).toEqual([2, 3, Number.NaN]);
    expect(r.table).toContain('3 (+50.0%)');
    expect(Object.keys(r.provenance.operationsHashes)).toEqual(['two', 'three']);
    await expect(h.compare_scenarios({ variants: [{ scenario, operations: 3 }, { scenario }] })).rejects.toThrow(/variants\[0\]\.operations: expected an object/);
  });

  it('prove and build take them', async () => {
    const { provenance: _, ...proof } = await h.prove_scenario({ scenario, operations: operations(), seeds: [1, 2] });
    expect(proof.operations.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(proof.kpis.map((k: Loose) => k.name)).toEqual(['Out', 'Orders made']);
    const page = await h.build_scene_page({ scenario, operations: operations() });
    expect(page.html).toContain('"pickAreas"');
    expect(page.file).not.toBe((await h.build_scene_page({ scenario })).file);
    expect((await h.build_scene_page({ scenario, operations: operations(), proof })).html).toContain(proof.digest);
    await expect(h.build_scene_page({ scenario, operations: operations(3), proof })).rejects.toThrow(/does not hold for this scenario with these operations/);
    await expect(h.build_scene_page({ scenario, proof })).rejects.toThrow(/does not hold/);
  });

  it('show_scenario carries them to the view and in the link', async () => {
    const r = await h.show_scenario({ scenario, operations: operations() });
    expect(r.scene.operations).toEqual(operations());
    expect(r.summary).toMatch(/run with its operations file/);
    expect(r.link).toContain('#s2=');
    expect((await h.show_scenario({ scenario })).link).toContain('#s1=');
    await expect(h.show_scenario({ scenario, operations: { operations: 1, docks: { nowhere: {} } } })).rejects.toThrow(/nowhere/);
  });

  it('agent_step decides for the crew of a site', async () => {
    const step = { scenario, operations: operations(6), drive: ['people'], horizon: 900 };
    const first = await h.agent_step(step);
    expect(first.decision).toMatchObject({ owner: 'people', point: 'chooseTask' });
    expect(first.kpis).toHaveProperty('Orders made');
    const next = await h.agent_step({ ...step, actions: [0] });
    expect(next.step).toBe(1);
    expect(next.t).toBeGreaterThanOrEqual(first.t);
    expect(next.provenance.operationsHash).toMatch(/^[0-9a-f]{8}$/);
    await expect(h.agent_step({ scenario, drive: ['people'], operations: { operations: 1, docks: { nowhere: {} } } })).rejects.toThrow(/nowhere/);
  });

  it('the sweeps, the optimiser, the bottleneck and the series take them', async () => {
    const site = { scenario, operations: operations(6) };
    const variables = [{ name: 'batch', path: 'operations.pickAreas[id=racks].batch', type: 'int', min: 1, max: 3 }];
    const sweep = await h.sweep_parameters({ ...site, variables, candidates: [[1], [3]], seeds: [1], objective: 'Orders made' });
    expect(sweep.results.map((r: Loose) => [r.values.batch, r.objective.mean])).toEqual([[1, 6], [3, 6]]);
    expect(sweep.provenance.operationsHash).toMatch(/^[0-9a-f]{8}$/);
    const best = await h.optimize({ ...site, variables, objective: 'Out', maximize: true, seeds: [1], budget: 4 });
    expect(Object.keys(best.best.kpis)).toEqual(['Out', 'Orders made']);
    const why = await h.explain_bottleneck(site);
    expect(why.kpis['Orders made']).toBe(6);
    expect(why.busiest.map((b: Loose) => b.id)).toContain('people/person/0');
    const series = await h.kpi_series({ ...site, every: 300 });
    expect(series.columns).toEqual(['t', 'Out', 'Orders made', 'Loads in system']);
    expect(series.rows.at(-1)['Orders made']).toBe(6);
    // A counter that only the operations file makes is one to measure by.
    const fed = JSON.parse((await mod('node:fs')).readFileSync(new URL('../examples/scenarios/goods-to-person.json', import.meta.url), 'utf8'));
    fed.nodes.push(scenario.nodes.at(-1));
    const walk = operations(6);
    walk.orders[0].id = 'walk-in';
    const cap = await h.capacity_sweep({ scenario: fed, operations: walk, rates: [60], counter: 'racks.tours', seeds: [1], duration: 900 });
    expect(cap.points[0].achieved).toBeGreaterThan(0);
    await expect(h.capacity_sweep({ scenario: fed, operations: walk, rates: [60], counter: 'racks.tuors', seeds: [1], duration: 900 })).rejects.toThrow(/counter:/);
    await expect(h.capacity_sweep({ ...site, rates: [10] })).rejects.toThrow(/no demand\[0\].*operations\.orders\[0\]\.rate/);
    await expect(h.kpi_series({ ...site, operationsPath: 'x.json' })).rejects.toThrow(/not both/);
  });

  it('gives their schema, and reads their files as carefully as a scenario', async () => {
    expect((await h.scenario_schema({ file: 'operations' })).properties).toHaveProperty('pickAreas');
    expect((await h.scenario_schema({})).properties).toHaveProperty('nodes');
    const path = 'examples/operations/person-to-goods.json';
    expect(await h.validate_scenario({ path, operationsPath: 'examples/operations/person-to-goods-operations.json' })).toMatchObject({ valid: true });
    // A file that isn't one says nothing of what it holds.
    await expect(h.validate_scenario({ path, operationsPath: 'package.json' })).rejects.toThrow(/^operationsPath "package\.json": the file does not hold operations[^]{0,60}$/);
    await expect(h.validate_scenario({ path, operationsPath: '../x.json' })).rejects.toThrow(/no such \.json file/);
    await expect(h.validate_scenario({ path, operationsPath: 'a.json', operations: operations() })).rejects.toThrow(/not both/);
  });
});
