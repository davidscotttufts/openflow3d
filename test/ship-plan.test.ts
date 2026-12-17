import { describe, expect, it } from 'vitest';
import type { Order } from '../src/core/demand.js';
import { Simulation, vec3 } from '../src/core/index.js';
import { DockDoor, type DockDoorOptions, ShipPlan, type ShipPlanOptions, buildOperations, operationsJsonSchema, recordActivities, runOperations, validateOperations, validateOperationsKpis } from '../src/operations/index.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const { readFileSync } = await ((m: string) => import(m) as Promise<any>)('node:fs');
type Loose = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const example = () => ['ship-waves', 'ship-waves-operations'].map((f) => JSON.parse(readFileSync(new URL(`../examples/operations/${f}.json`, import.meta.url), 'utf8')) as Loose) as [Loose, Loose];

const tote = { length: 0.6, width: 0.4, height: 0.3 };
const order = (sim: Simulation, id: number): Order => {
  const o: Order = { id, createdAt: sim.time, lines: [] };
  o.lines.push({ order: o, sku: 'SKU-1' });
  return o;
};

/** One or more doors and a plan; `give` places an order, which is picked `pick` seconds after its release and goes straight to its door. */
function site(doors: (Partial<DockDoorOptions> & { id: string })[], plan: Partial<ShipPlanOptions> = {}, pick = 10) {
  const sim = new Simulation({ seed: 1, dt: 0.5 });
  const made = doors.map((d, i) => new DockDoor(sim, { position: vec3(0, 0, i * 8), mode: 'outbound', capacity: 20, maneuverTime: 0, staging: { capacity: 10, loadTime: 5 }, ...d }));
  const ship = new ShipPlan(sim, { id: 'ship', doors: made, services: [{ name: 'std', lead: 60 }], ...plan });
  const released: number[] = [];
  let n = 0;
  const give = (o = order(sim, ++n)) =>
    ship.add(o, (x) => {
      released.push(x.id);
      sim.schedule(pick, () => {
        const load = sim.createLoad({ ...tote, ...ship.label(x) }, 'test');
        made.find((d) => d.id === load.dest)!.accept(load);
      });
    });
  const count = (k: string) => sim.metrics.count(`ship.${k}`);
  return { sim, doors: made, ship, give, released, count };
}

describe('a shipping plan', () => {
  it('puts an order on the first truck that leaves late enough and has room', () => {
    const { ship, give, count } = site([{ id: 'a', appointments: [{ id: 'T1', at: 10, leaveBy: 50 }, { id: 'T2', at: 100, leaveBy: 200, loads: 2 }] }, { id: 'b', appointments: [{ id: 'T3', at: 200, leaveBy: 300, loads: 1 }] }]);
    for (let i = 0; i < 4; i++) give();
    expect(ship.records.map((r) => [r.truck, r.door, r.shipBy])).toEqual([['T2', 'a', 200], ['T2', 'a', 200], ['T3', 'b', 300]]);
    expect([count('orders'), count('unplanned')]).toEqual([4, 1]);
  });

  it('keeps a service to its doors', () => {
    const { ship, give } = site([{ id: 'a', appointments: [{ id: 'T1', at: 10, leaveBy: 100 }] }, { id: 'b', appointments: [{ id: 'T2', at: 10, leaveBy: 900 }] }], { services: [{ name: 'far', lead: 0, doors: ['b'] }] });
    give();
    expect(ship.records[0]!.truck).toBe('T2');
  });

  it('loads each truck with its own orders, and it leaves once nothing more can come', () => {
    const { sim, doors, ship, give, count } = site([{ id: 'a', appointments: [{ id: 'T1', at: 30, leaveBy: 200, loads: 2 }, { id: 'T2', at: 40, leaveBy: 400 }] }]);
    for (let i = 0; i < 5; i++) give();
    sim.run(25);
    expect(doors[0]!.staging!.loads.length).toBe(5); // before any truck is there
    sim.run(500 - 25);
    expect(doors[0]!.visits.map((v) => [v.id, v.loaded])).toEqual([['T1', 2], ['T2', 3]]);
    expect(doors[0]!.visits[0]!.left!).toBeLessThan(60); // full
    // T2 could still be given orders until 60 s before it leaves.
    expect(doors[0]!.visits[1]!.left!).toBeGreaterThan(340);
    expect(doors[0]!.visits[1]!.left!).toBeLessThan(345);
    expect([count('shipped'), count('std.shipped'), count('late')]).toEqual([5, 5, 0]);
    const r = ship.records[0]!;
    expect([r.placed, r.released, r.picked! <= r.staged!, r.staged! < r.loaded!, r.loaded! <= r.left!]).toEqual([0, 0, true, true, true]);
  });

  it('a truck leaves at its time without what isn\'t there; that goes on the next one, late', () => {
    const run = (hold: boolean) => {
      const s = site([{ id: 'a', appointments: [{ id: 'T1', at: 10, leaveBy: 100 }, { id: 'T2', at: 150, leaveBy: 400 }] }], { hold }, 130);
      s.give();
      s.sim.run(500);
      return s;
    };
    const go = run(false);
    expect(go.ship.records[0]).toMatchObject({ truck: 'T2', moved: 1, shipBy: 100 });
    expect(go.doors[0]!.visits[0]!.left).toBeCloseTo(100, 0);
    expect([go.count('shipped'), go.count('late'), go.count('moved')]).toEqual([1, 1, 1]);
    expect(go.sim.metrics.stat('ship.lateness').mean).toBeGreaterThan(200);
    const held = run(true);
    expect(held.ship.records[0]).toMatchObject({ truck: 'T1', moved: 0 });
    expect(held.doors[0]!.visits[0]!.left!).toBeGreaterThan(130);
    expect([held.count('late'), held.sim.metrics.count('a.leftLate')]).toEqual([1, 1]);
  });

  it('moves the orders of a truck that never comes, and gives up when there is no other', () => {
    const { sim, ship, give, count, doors } = site([{ id: 'a', appointments: [{ id: 'T1', at: 50, leaveBy: 100, noShow: 1 }, { id: 'T2', at: 150, leaveBy: 300, loads: 1 }] }]);
    give();
    give();
    give();
    sim.run(400);
    expect(ship.records.map((r) => r.truck)).toEqual(['T2', undefined, undefined]);
    expect([count('unplanned'), count('moved'), count('stranded'), count('shipped'), count('late')]).toEqual([0, 1, 2, 1, 1]);
    expect(doors[0]!.staging!.loads.length).toBe(2); // picked already, and there they stay
  });

  it('releases orders in waves, soonest truck first; one with no truck left is not picked', () => {
    const { sim, give, released, count } = site(
      [{ id: 'a', appointments: [{ id: 'late', at: 500, leaveBy: 700 }] }, { id: 'b', appointments: [{ id: 'soon', at: 300, leaveBy: 400, loads: 1 }] }],
      { services: [{ name: 'std', lead: 60 }], waves: { every: 100, ahead: 350 } },
    );
    give(); // soon
    give(); // late
    sim.run(99);
    expect(released).toEqual([]);
    sim.run(2);
    expect(released).toEqual([1]);
    sim.run(300);
    expect(released).toEqual([1, 2]);
    expect(count('waves')).toBe(2);
    const gone = site([{ id: 'a', appointments: [{ id: 'T', at: 20, leaveBy: 400, noShow: 1 }] }], { waves: { every: 100, ahead: 1000 } });
    gone.give();
    gone.sim.run(300);
    expect([gone.released.length, gone.count('stranded')]).toEqual([0, 1]);
  });

  it('warns when the staging area is full of other trucks\' loads, and about a load no trailer takes', () => {
    const { sim, give, doors } = site([{ id: 'a', staging: { capacity: 1 }, appointments: [{ id: 'T1', at: 100, leaveBy: 200, loads: 1 }, { id: 'T2', at: 10, leaveBy: 400 }] }]);
    give();
    sim.run(30);
    expect(sim.warnings.join()).toMatch(/"a": the staging area is full of loads for other trucks/);
    expect(doors[0]!.canAccept(tote)).toBe(false);
    const big = site([{ id: 'a', appointments: [{ id: 'T1', at: 1, leaveBy: 100 }] }]);
    big.doors[0]!.accept(big.sim.createLoad({ length: 20, width: 1, height: 1 }, 'x'));
    big.sim.run(200);
    expect(big.sim.warnings.join()).toMatch(/doesn't fit the trailer; it stays in the staging area/);
    expect(big.doors[0]!.visits[0]!.left).toBeDefined();
  });

  it('a staging area also works without a plan: any load goes on any truck', () => {
    const sim = new Simulation({ seed: 1, dt: 0.5 });
    const door = new DockDoor(sim, { id: 'd', position: vec3(0, 0, 0), mode: 'outbound', capacity: 2, maneuverTime: 10, appointments: [{ at: 50 }], staging: { capacity: 3, loadTime: 20 } });
    for (let i = 0; i < 3; i++) door.accept(sim.createLoad(tote, 'x'));
    expect(door.canAccept(tote)).toBe(false);
    sim.run(70);
    expect(door.staging!.loads.length).toBe(2);
    sim.run(60);
    expect([door.staging!.loads.length, door.visits[0]!.loaded, door.canAccept(tote)]).toEqual([1, 2, true]);
  });

  it('refuses options that can\'t work', () => {
    const t = [{ id: 'T', at: 1, leaveBy: 100 }];
    expect(() => site([{ id: 'a', appointments: t, staging: undefined }])).toThrow(/door "a" needs a staging area/);
    expect(() => site([{ id: 'a', appointments: [{ at: 1 }] }])).toThrow(/no booked trucks to load with a leaveBy/);
    expect(() => site([{ id: 'a', appointments: t }, { id: 'b', appointments: t }])).toThrow(/two trucks are called "T"/);
    expect(() => site([{ id: 'a', appointments: t }], { services: [] })).toThrow(/services must list/);
    expect(() => site([{ id: 'a', appointments: t }], { services: [{ name: 'x', lead: -1 }] })).toThrow(/services\[0\]\.lead/);
    expect(() => site([{ id: 'a', appointments: t }], { services: [{ name: 'x', lead: 1, share: 0 }] })).toThrow(/share above 0/);
    expect(() => site([{ id: 'a', appointments: t }], { services: [{ name: 'x', lead: 1, doors: ['z'] }] })).toThrow(/"z" is not one of its doors/);
    expect(() => site([{ id: 'a', appointments: t }], { waves: { every: 0, ahead: 1 } })).toThrow(/waves\.every/);
    expect(() => site([{ id: 'a', mode: 'inbound', appointments: t }])).toThrow(/staging is for doors that load trucks/);
  });
});

describe('shipping in an operations file', () => {
  it('the example ships orders on the truck they were promised, and repeats exactly', () => {
    const [s, o] = example();
    // Three hours are enough for the first two trucks; a coarse step keeps it quick.
    const run = () => runOperations({ ...s, dt: 0.05 }, o, { duration: 3 * 3600 });
    const { sim, built } = run();
    const plan = built.shipping[0]!;
    const shipped = plan.records.filter((r) => r.left !== undefined);
    expect(shipped.length).toBeGreaterThan(50);
    expect(shipped.length).toBe(sim.metrics.count('ship.shipped'));
    for (const r of shipped) expect(built.doors.find((d) => d.id === r.door)!.visits.find((v) => v.id === r.truck)!.left).toBe(r.left);
    expect(built.doors.flatMap((d) => d.visits).reduce((n, v) => n + (v.left === undefined ? 0 : v.loaded), 0)).toBe(shipped.length);
    expect(new Set(plan.records.map((r) => r.service))).toEqual(new Set(['express', 'standard']));
    expect(validateOperationsKpis(sim, built)).toEqual([]);
    expect(sim.warnings).toEqual([]);
    expect(run().built.shipping[0]!.records.map((r) => r.left)).toEqual(plan.records.map((r) => r.left));
  }, 120_000);

  it('names what is wrong, each once', () => {
    const [s, o] = example();
    const bad = (f: (o: Loose) => void) => {
      const x = structuredClone(o);
      f(x);
      return validateOperations(x, s).map((i) => i.path);
    };
    const ship = (x: Loose) => bad((y) => Object.assign(y.shipping[0], x)).map((p) => p.replace('shipping[0].', ''));
    expect(bad(() => {})).toEqual([]);
    expect(ship({ doors: ['door-1', 'door-1'] })).toEqual(['doors[1]']);
    expect(ship({ doors: ['pack'] })).toEqual(['doors[0]']);
    expect(ship({ id: 'belt' })).toEqual(['id', 'orders[0].shipping']);
    expect(ship({ waves: { every: 0 } })).toEqual(['waves.every', 'waves.ahead']);
    expect(ship({ hold: 1, services: [] })).toEqual(['hold', 'services']);
    expect(ship({ services: [{ name: 'a' }, { name: 'a', lead: 1, share: 0, doors: ['x'] }] })).toEqual(['services[0].lead', 'services[1].name', 'services[1].doors[0]']);
    expect(ship({ services: [{ name: 'a', lead: 1, share: 0 }] })).toEqual(['services']);
    expect(bad((y) => delete y.docks['door-1'].staging)).toEqual(['shipping[0].doors[0]']);
    expect(bad((y) => y.docks['door-1'].appointments.forEach((a: Loose) => delete a.leaveBy))).toEqual(['shipping[0].doors[0]']);
    expect(bad((y) => (y.docks['door-2'].appointments[0].id = 'north-1'))).toEqual(['shipping[0].doors[1]']);
    expect(bad((y) => (y.docks['door-1'].staging = { capacity: 0, loadTime: -1, at: [1], columns: 1.5, pitch: 0 }))).toEqual(['capacity', 'loadTime', 'at', 'columns', 'pitch'].map((k) => `docks.door-1.staging.${k}`));
    expect(bad((y) => (y.orders[0].shipping = 'picks'))).toEqual(['orders[0].shipping']);
    expect(bad((y) => delete y.pickAreas[0].output)).toEqual(['orders[0].shipping']);
  });

  it('every example field is in the schema, and what passes the validator builds', () => {
    const [s, o] = example();
    const props = (operationsJsonSchema as Loose).properties;
    expect(Object.keys(o.shipping[0]).every((k) => k in props.shipping.items.properties)).toBe(true);
    expect(Object.keys(o.docks['door-1'].staging).every((k) => k in props.docks.additionalProperties.properties.staging.properties)).toBe(true);
    expect('shipping' in props.orders.items.properties).toBe(true);
    expect(buildOperations(new Simulation({ seed: 1 }), s, o).shipping.map((p) => p.id)).toEqual(['ship']);
  });
});

describe('orders on pallets', () => {
  const pallets = (orders: number, more: Loose = {}) => ({ capacity: 10, loadTime: 5, pallets: { orders }, ...more });
  const booked = (...a: Loose[]) => a as unknown as NonNullable<DockDoorOptions['appointments']>;

  it('stacks the orders for a truck together, and loads the last pallet when nothing more can come', () => {
    const { sim, doors, ship, give, count } = site([{ id: 'a', staging: pallets(3), appointments: booked({ id: 'T1', at: 30, leaveBy: 200 }) }]);
    for (let i = 0; i < 7; i++) give();
    sim.run(25);
    const [d] = doors;
    expect(d!.staging!.loads.map((l) => [l.kind, (l.data.orders as string[]).length])).toEqual([['pallet', 3], ['pallet', 3], ['pallet', 1]]);
    expect(sim.loadCount).toBe(3);
    // One of 1.2 x 0.8 m holds four totes to a layer: one layer on the deck.
    expect(d!.staging!.loads[0]!.height).toBeCloseTo(0.45, 6);
    sim.run(100 - 25);
    expect(d!.visits[0]!.loaded).toBe(2); // until 140 s another order could still be planned on it
    expect(d!.work).toMatchObject({ done: 2, total: 3 });
    sim.run(300 - 100);
    expect(d!.visits[0]).toMatchObject({ loaded: 3 });
    expect(d!.visits[0]!.left!).toBeLessThan(160);
    expect([count('shipped'), count('late'), sim.metrics.count('a.pallets'), sim.metrics.stat('a.palletOrders').mean]).toEqual([7, 0, 3, 7 / 3]);
    expect(ship.records.every((r) => r.staged! <= r.loaded! && r.loaded! <= r.left!)).toBe(true);
    expect(sim.loadCount).toBe(0);
  });

  it('has room for `loads` times the orders on one', () => {
    const { ship, give, count } = site([{ id: 'a', staging: pallets(4), appointments: booked({ id: 'T1', at: 30, leaveBy: 200, loads: 2 }) }]);
    for (let i = 0; i < 10; i++) give();
    expect([ship.planned('T1'), count('unplanned')]).toEqual([8, 2]);
  });

  it('a full floor still takes an order for a pallet that stands there', () => {
    const { sim, doors, ship } = site([{ id: 'a', staging: pallets(2, { capacity: 1 }), appointments: booked({ id: 'T1', at: 500, leaveBy: 900, loads: 1 }, { id: 'T2', at: 1000, leaveBy: 2000 }) }]);
    const d = doors[0]!;
    const loads = [1, 2, 3].map((i) => {
      const o = order(sim, i);
      ship.add(o, () => {});
      return sim.createLoad({ ...tote, ...ship.label(o) }, 'test');
    });
    expect(ship.records.map((r) => r.truck)).toEqual(['T1', 'T1', 'T2']);
    d.accept(loads[0]!);
    expect(loads.slice(1).map((l) => d.canAccept(l))).toEqual([true, false]);
    d.accept(loads[1]!);
    expect(d.staging!.loads).toHaveLength(1);
  });

  it('moves a pallet that missed its truck whole, to one with room for all of it', () => {
    const { sim, doors, ship, give, count } = site([
      { id: 'a', staging: pallets(3), appointments: booked({ id: 'T1', at: 10, noShow: 1, leaveBy: 100, loads: 1 }, { id: 'T2', at: 150, leaveBy: 260, loads: 1 }, { id: 'T3', at: 300, leaveBy: 500, loads: 1 }) },
    ]);
    for (let i = 0; i < 5; i++) give(); // three for T1, two for T2
    sim.run(700);
    expect(count('moved')).toBe(3);
    // T2 has room for one more order, not for the three on the pallet.
    expect(ship.records.map((r) => r.truck)).toEqual(['T3', 'T3', 'T3', 'T2', 'T2']);
    expect(ship.records.every((r) => r.left !== undefined)).toBe(true);
    expect(doors[0]!.visits.map((v) => v.loaded)).toEqual([0, 1, 1]);
  });

  it('a truck that waits for all its orders waits for those still to be stacked', () => {
    const { sim, doors, give } = site([{ id: 'a', staging: pallets(5), appointments: booked({ id: 'T1', at: 10, leaveBy: 100 }) }], { hold: true }, 150);
    give();
    give();
    sim.run(400);
    expect(doors[0]!.visits[0]).toMatchObject({ loaded: 1 });
    expect(doors[0]!.visits[0]!.left!).toBeGreaterThan(150);
  });

  it('in a file: needs a plan, names what is wrong, and ships the example with fewer loads', () => {
    const [s, o] = example();
    for (const d of Object.values(o.docks) as Loose[]) d.staging.pallets = { orders: 4 };
    expect(validateOperations(o, s)).toEqual([]);
    const bad = structuredClone(o);
    (Object.values(bad.docks)[0] as Loose).staging.pallets = { order: 4 };
    expect(validateOperations(bad, s).map((i) => i.path).join()).toContain('staging.pallets');
    const { shipping: _, ...alone } = structuredClone(o);
    expect(validateOperations({ ...alone, orders: undefined, kpis: undefined }, s).some((i) => /needs a shipping plan/.test(i.message))).toBe(true);
    o.kpis = [{ name: 'Pallets', count: `${Object.keys(o.docks)[0]}.pallets` }, { name: 'On each', mean: `${Object.keys(o.docks)[0]}.palletOrders` }];
    const { sim, built } = runOperations(s, o, { duration: 8000 });
    const plan = built.shipping[0]!;
    const gone = plan.records.filter((r) => r.left !== undefined);
    expect(gone.length).toBeGreaterThan(10);
    const loads = built.doors.flatMap((d) => d.visits).reduce((n, v) => n + v.loaded, 0);
    expect(loads).toBeLessThan(gone.length / 2);
    expect(validateOperationsKpis(sim, built)).toEqual([]);
  });

  it('the log and the links know which orders are on a pallet', () => {
    const { sim, give } = site([{ id: 'a', staging: pallets(2), appointments: booked({ id: 'T1', at: 30, leaveBy: 200 }) }]);
    const log = recordActivities(sim);
    give();
    give();
    sim.run(300);
    const rows = log.rows({ work: 'load' });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.orders).toHaveLength(2);
  });
});
