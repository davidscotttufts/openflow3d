import { describe, expect, it } from 'vitest';
import { Simulation, TruckDock, scenarioJsonSchema, validateScenario } from '../src/core/index.js';
import { DockDoor, buildOperations, operationsJsonSchema, operationsTimeline, runOperations, validateOperations, validateOperationsKpis } from '../src/operations/index.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const { readFileSync } = await ((m: string) => import(m) as Promise<any>)('node:fs');
type Loose = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const read = (f: string): Loose => JSON.parse(readFileSync(new URL(`../${f}`, import.meta.url), 'utf8'));
const example = (name: string) => [read(`examples/operations/${name}.json`), read(`examples/operations/${name}-operations.json`)] as const;

/** Two inbound docks and, with `out`, a second one that is outbound. */
const site = (d2: Loose = {}) => ({
  version: 1,
  nodes: [
    { type: 'sink', id: 'k' },
    { type: 'dock', id: 'd1', position: [0, 0, 0], mode: 'inbound', interval: 700, output: 'k', handlingTime: 5, maxDwell: 10 },
    { type: 'dock', id: 'd2', position: [0, 0, 4], mode: 'inbound', interval: 700, output: 'k', handlingTime: 5, ...d2 },
  ],
});
const outbound = { mode: 'outbound', output: undefined };
const paths = (ops: Loose, scenario: unknown = site()) => validateOperations({ operations: 1, ...ops }, scenario).map((i) => i.path);

describe('an operations file', () => {
  it('books trucks at a dock, in place of the ones by interval; the other docks stay as they were', () => {
    const { sim, built } = runOperations(site(), { operations: 1, docks: { d1: { appointments: [{ id: 'A', at: 60, late: { uniform: [-30, 30] }, loads: 2, load: { length: 0.6, width: 0.4, height: 0.3 }, leaveBy: 900, noShow: 0 }] } } }, { duration: 1300, seed: 1 });
    expect(built.doors.map((d) => d.id)).toEqual(['d1']);
    expect(built.doors[0]!.visits.map((v) => [v.id, v.unloaded])).toEqual([['A', 2]]);
    expect(built.nodes.get('d2')).toBeInstanceOf(TruckDock);
    expect(built.nodes.get('d2')).not.toBeInstanceOf(DockDoor);
    expect(sim.metrics.count('d2.arrivals')).toBe(2);
  });

  it('a door that only closes keeps its interval trucks; one with bookings can have both', () => {
    const run = (d1: Loose) => runOperations(site(), { operations: 1, docks: { d1 } }, { duration: 1300, seed: 1 }).sim.metrics.count('d1.arrivals');
    expect(run({ closures: [{ from: 5000, to: 6000 }] })).toBe(2);
    expect(run({ appointments: [{ at: 5 }] })).toBe(1);
    expect(run({ appointments: [{ at: 5 }], interval: 700 })).toBe(3);
  });

  it('a yard shares trucks over docks, and a dock can unload and load the same truck', () => {
    const ops = { operations: 1, docks: { d1: { mode: 'both' } }, yards: [{ id: 'y', doors: ['d1', 'd2'], doorChoice: 'idle', appointments: [{ at: 0, direction: 'inbound', loads: 3 }, { at: 0, loads: 2, takes: 2 }, { at: 1, direction: 'inbound', loads: 3 }] }] };
    const { sim, built } = runOperations(site(), ops, { duration: 600, seed: 1 });
    expect(built.yards[0]!.visits.map((v) => v.door)).toEqual(['d1', 'd1', 'd2']);
    expect(sim.metrics.count('k.consumed')).toBe(8);
    expect(sim.metrics.count('d1.arrivals') + sim.metrics.count('d2.arrivals')).toBe(3); // none by interval
  });

  it('names what is wrong with trucks, doors and yards', () => {
    const at = (a: Loose, d1: Loose = {}, s?: unknown) => paths({ docks: { d1: { ...d1, appointments: [a] } } }, s).map((p) => p.replace('docks.d1.appointments[0].', ''));
    expect(at({ late: { uniform: [1] }, loads: 99, noShow: -1, lode: 1 }).sort()).toEqual(['at', 'late', 'loads', 'lode', 'noShow']);
    expect(at({ at: 5, leaveBy: 1 })).toEqual(['leaveBy']);
    expect(at({ at: 0, takes: 3 })).toEqual(['takes']);
    expect(at({ at: 0, direction: 'outbound' })).toEqual(['direction']);
    expect(at({ at: 0, takes: 30 }, { mode: 'both' })).toEqual(['takes']);
    expect(at({ at: 0, direction: 'inbound', takes: 3 }, { mode: 'both' })).toEqual(['takes']);
    expect(at({ at: 0, load: { dest: 'nowhere' } })).toEqual(['load.dest']);
    expect(paths({ docks: { d2: { appointments: [{ at: 1, load: { length: 1 } }] } } }, site(outbound))).toEqual(['docks.d2.appointments[0].load']);
    expect(paths({ docks: { d1: { appointments: [{ id: 'x', at: 0 }, { id: 'x', at: 1 }], closures: [{ from: 9, to: 3 }], mode: 'inbound' } } })).toEqual(['docks.d1.mode', 'docks.d1.appointments[1].id', 'docks.d1.closures[0].to']);
    expect(paths({ docks: { k: {}, d9: {} } })).toEqual(['docks.k', 'docks.d9']);
    const yard = (y: Loose, s?: unknown) => paths({ yards: [{ id: 'y', doors: ['d1', 'd2'], ...y }] }, s).map((p) => p.replace('yards[0].', ''));
    expect(yard({})).toEqual(['appointments']);
    expect(yard({ appointments: [], doors: ['k'] })).toEqual(['doors[0]']);
    expect(yard({ appointments: [], doors: ['d1', 'd1'] })).toEqual(['doors[1]']);
    expect(yard({ appointments: [], id: 'd1' })).toEqual(['id']);
    expect(yard({ appointments: [{ at: 0 }] }, site(outbound))).toEqual(['appointments[0].direction']);
    expect(yard({ appointments: [{ at: 0, direction: 'outbound' }] })).toEqual(['appointments[0].direction']);
    expect(yard({ appointments: [{ at: 0, doors: ['d9'] }] })).toEqual(['appointments[0].doors[0]']);
    expect(yard({ interval: 600 }, site(outbound))).toEqual(['interval']);
    expect(yard({ appointments: [], serve: 'x', doorChoice: 'y' })).toEqual(['serve', 'doorChoice']);
  });

  it('names what is wrong with a pick area, its orders, the file or the scenario', () => {
    const [scenario, ops] = example('person-to-goods');
    const bad = (f: (o: Loose) => void) => {
      const o = structuredClone(ops);
      f(o);
      return validateOperations(o, scenario).map((i) => i.path);
    };
    const area = (x: Loose) => bad((o) => Object.assign(o.pickAreas[0], x)).map((p) => p.replace('pickAreas[0]', ''));
    expect(area({ crew: undefined })).toEqual(['.crew']);
    expect(area({ crew: 'pack' })).toEqual(['.crew']);
    expect(area({ crewSkill: 'truck' })).toEqual(['.crewSkill']);
    expect(area({ desk: [2, 0] })).toEqual(['.desk']);
    expect(area({ route: 'best' })).toEqual(['.route']);
    expect(area({ aisles: 900, bays: 900 })).toEqual(['']);
    expect(area({ output: 'nowhere' })).toEqual(['.output']);
    expect(area({ batches: 2 })).toEqual(['.batches']);
    expect(bad((o) => (o.orders[0].area = 'pack'))).toEqual(['orders[0].area']);
    expect(bad((o) => delete o.orders[0].area)).toEqual(['orders[0].area']);
    expect(bad((o) => (o.orders[0].rate = [[25, 1]]))).toEqual(['orders[0].rate']);
    expect(bad((o) => (o.orders[0].lines = 1e9))).toEqual(['orders[0].lines']);
    expect(bad((o) => (o.kpis[0].count = 'x'))).toEqual(['kpis[0]']);
    expect(bad((o) => (o.operations = 2))).toEqual(['operations']);
    expect(validateOperations([], scenario).map((i) => i.path)).toEqual(['$']);
    expect(validateOperations(ops, { version: 1, nodes: [{ type: 'sink' }] })[0]!.path).toBe('scenario.nodes[0].id');
    expect(() => buildOperations(new Simulation(), scenario, { operations: 1, docks: { d: {} } })).toThrow(/docks\.d/);
  });

  it('a layout problem that only building shows has its path too', () => {
    expect(() => runOperations(site(), { operations: 1, yards: [{ id: 'y', doors: ['d1'], appointments: [{ at: 0, load: { length: 20 } }] }] })).toThrow(/yards\[0\].*no door can take/);
  });

  for (const name of ['person-to-goods', 'truck-yard'])
    it(`example ${name}: the scenario runs alone; with its operations every KPI reads something, and seeking repeats the run`, () => {
      const [scenario, ops] = example(name);
      expect(validateScenario(scenario)).toEqual([]);
      expect(validateOperations(ops, scenario)).toEqual([]);
      const before = JSON.stringify(scenario);
      const { sim, built } = runOperations(scenario, ops, { duration: 3600 });
      expect(validateOperationsKpis(sim, built)).toEqual([]);
      expect(JSON.stringify(scenario)).toBe(before);
      const values = (b: typeof built, s: typeof sim) => b.kpis.map((k) => k.value(s));
      const tl = operationsTimeline(scenario, ops);
      tl.seek(3600);
      tl.seek(600);
      tl.seek(3600);
      expect(values(tl.context, tl.sim)).toEqual(values(built, sim));
      expect(built.kpis.length).toBe(scenario.kpis.length + ops.kpis.length);
    }, 120_000);

  it('the pick example picks its orders and sends each on as one load', () => {
    const { sim, built } = runOperations(...example('person-to-goods'), { duration: 3600, seed: 3 });
    const area = built.pickAreas[0]!;
    const picked = sim.metrics.count('orders.completed');
    const on = sim.metrics.count('shipped.consumed') + [...sim.loads].length;
    expect(picked).toBeGreaterThan(60);
    expect(on).toBeLessThanOrEqual(picked);
    expect(on).toBeGreaterThanOrEqual(picked - 3); // at the desk, waiting for room
    expect(sim.metrics.count('orders.created')).toBe(picked + area.openOrders);
  }, 60_000);

  it('a KPI that nothing records is named, in either file', () => {
    const [scenario, ops] = example('truck-yard');
    const sim = new Simulation();
    const built = buildOperations(sim, { ...scenario, kpis: [...scenario.kpis, { name: 'a', count: 'stok.consumed' }] }, { ...ops, kpis: [...ops.kpis, { name: 'b', count: 'yard.truks' }] });
    expect(validateOperationsKpis(sim, built).map((i) => i.path)).toEqual(['scenario.kpis[1].count', 'kpis[4].count']);
  });

  it('the schema file is the one in code, and the scenario schema has none of it', () => {
    expect(read('schema/operations-v1.json')).toEqual(JSON.parse(JSON.stringify(operationsJsonSchema)));
    expect(JSON.stringify(scenarioJsonSchema)).not.toMatch(/appointments|pick-area|"yard"/);
  });
});
