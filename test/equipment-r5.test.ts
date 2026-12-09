// Regrade 5 (equipment): the lockup rescue on a solvable corridor lockup, and
// options and inputs that used to be accepted and fail later (or never).
import { describe, expect, it } from 'vitest';
import {
  Crew,
  Depalletizer,
  Fleet,
  LoopSorter,
  Palletizer,
  Path,
  PickRelease,
  Simulation,
  Sink,
  Source,
  Station,
  StorageAisle,
  TruckDock,
  VerticalLift,
  Workstation,
  buildScenario,
  vec3,
} from '../src/core/index.js';
import type { Order } from '../src/core/demand.js';
import { corridorScenario } from '../bench/dispatch.js';

function world() {
  const sim = new Simulation({ seed: 1 });
  const warnings: string[] = [];
  sim.on('warning', (e) => warnings.push(e.message));
  return { sim, warnings };
}

describe('fleet lockup rescue', () => {
  // The documented corridor with dead-end spurs, with a fourth vehicle and home (h4 off c40).
  // Seed 310 used to lock up for good at t ≈ 1000 s with free spurs and the east corridor empty.
  function corridor4(seed: number) {
    const s = corridorScenario() as any;
    const fl = s.nodes.find((n: { type: string }) => n.type === 'fleet');
    fl.vehicles = 4;
    fl.waypoints.h4 = [40, 0, 5];
    fl.lanes.push(['c40', 'h4']);
    fl.homes.push('h4');
    const sim = new Simulation({ seed, dt: 0.1 });
    sim.on('warning', () => {});
    buildScenario(sim, s);
    return sim;
  }

  it('untangles the four-vehicle corridor lockup (seed 310): deliveries never stop for good', () => {
    const sim = corridor4(310);
    const per10min: number[] = [];
    for (let t = 0; t < 7200; t += 600) {
      const before = sim.metrics.count('out.consumed');
      sim.run(600);
      per10min.push(sim.metrics.count('out.consumed') - before);
    }
    // Before the fix: 12 delivered, nothing after t ≈ 1000 s.
    expect(per10min.reduce((a, b) => a + b)).toBeGreaterThan(80);
    expect(per10min.slice(2).every((n) => n > 0)).toBe(true);
  }, 60_000);

  it('is deterministic', () => {
    const a = corridor4(305);
    const b = corridor4(305);
    a.run(3600);
    b.run(3600);
    expect(a.metrics.count('out.consumed')).toBe(b.metrics.count('out.consumed'));
    expect(a.metrics.count('amr.deadlocks')).toBe(b.metrics.count('amr.deadlocks'));
  }, 60_000);

  it('lanes must be [from, to] or [from, to, "one-way"]', () => {
    const waypoints = { a: vec3(0, 0, 0), b: vec3(2, 0, 0) };
    expect(() => new Fleet(new Simulation(), { id: 'f', vehicles: 1, waypoints, lanes: ['ab'] as never })).toThrow(/"f": lanes\[0\] must be \[from, to\]/);
    expect(() => new Fleet(new Simulation(), { id: 'f', vehicles: 1, waypoints, lanes: [['a', 'b', 'one-way', 'x']] as never })).toThrow(/"f": lanes\[0\] must be/);
  });
});

describe('truck dock', () => {
  const dock = (o: object) => new TruckDock(new Simulation(), { id: 'd', position: vec3(), mode: 'inbound', interval: 100, ...o } as never);

  it('trailer must be an object (a string used to give a 3 m trailer)', () => {
    expect(() => dock({ trailer: 'big' })).toThrow(/"d": trailer must be \{ length\?, width\?, height\? \}/);
    expect(() => dock({ trailer: null })).toThrow(/"d": trailer must be/);
    expect(dock({ trailer: { length: 7 } }).trailer.length).toBe(7);
  });

  it('an interval distribution that averages 0 s throws, as interval 0 does', () => {
    expect(() => dock({ interval: { const: 0 } })).toThrow(/"d": interval must average more than 0 s/);
    expect(() => dock({ interval: { uniform: [0, 0] } })).toThrow(/"d": interval must average more than 0 s/);
    expect(() => dock({ interval: { normal: [-5, 1] } })).toThrow(/"d": interval must average more than 0 s/);
    expect(() => dock({ interval: { exp: 600 } })).not.toThrow();
  });

  it('fits checks its argument', () => {
    const d = dock({});
    expect(() => d.fits(null as never)).toThrow(/"d": fits: load must be a load description/);
    expect(() => d.fits({ length: Number.NaN })).toThrow(/"d": fits: load.length must be a finite number above 0/);
    expect(d.fits({ length: 1, width: 1, height: 1 })).toBe(52);
  });
});

describe('PickRelease.add checks the order', () => {
  function release() {
    const { sim } = world();
    const st = new Station(sim, { id: 'st', position: vec3(10, 0.8, 0), processTime: 5 });
    const a = new StorageAisle(sim, { id: 'a', position: vec3(), levels: 2, bays: 4, output: st });
    a.fill(4, () => ({ data: { sku: 'A' } }));
    return { sim, r: new PickRelease(sim, { storage: [a], stations: [st] }) };
  }

  it('throws naming the field for a malformed order', () => {
    const { r } = release();
    expect(() => r.add(null as never)).toThrow(/PickRelease "release": add: the order must be an object \(got null\)/);
    expect(() => r.add({} as never)).toThrow(/add: createdAt must be a finite number/);
    expect(() => r.add({ id: 1, createdAt: 0, lines: 'x' } as never)).toThrow(/add: lines must be a non-empty list \(got "x"\)/);
    expect(() => r.add({ id: 1, createdAt: 0, lines: [] } as never)).toThrow(/add: lines must be a non-empty list/);
    expect(() => r.add({ id: 1, createdAt: 0, lines: [null] } as never)).toThrow(/add: lines\[0\] must be an object/);
    expect(() => r.add({ id: 1, createdAt: 0, lines: [{ sku: 5 }] } as never)).toThrow(/add: lines\[0\].sku must be a string/);
    // A line without its order link used to throw later, inside a listener, and the order never completed.
    expect(() => r.add({ id: 1, createdAt: 0, lines: [{ sku: 'A' }] } as never)).toThrow(/add: lines\[0\].order must be the order itself/);
    expect(r.openOrders).toBe(0);
  });

  it('a well-formed order is picked and completes', () => {
    const { sim, r } = release();
    const o = { id: 1, createdAt: 0, lines: [] } as unknown as Order;
    o.lines.push({ order: o, sku: 'A' });
    r.add(o);
    sim.run(600);
    expect(o.completedAt).toBeGreaterThan(0);
    expect(r.openOrders).toBe(0);
  });
});

describe('callback options are functions, flags are booleans', () => {
  it('station onDone, aisle onStored / onRetrieved, workstation picks / orderDone', () => {
    const sim = new Simulation();
    expect(() => new Station(sim, { id: 'st', position: vec3(), processTime: 1, onDone: 5 as never })).toThrow(/"st": onDone must be a function \(got 5\)/);
    expect(() => new StorageAisle(sim, { id: 'a1', position: vec3(), onStored: 3 as never })).toThrow(/"a1": onStored must be a function/);
    expect(() => new StorageAisle(sim, { id: 'a2', position: vec3(), onRetrieved: 'x' as never })).toThrow(/"a2": onRetrieved must be a function \(got "x"\)/);
    expect(() => new Workstation(sim, { id: 'w1', position: vec3(), picks: 3 as never })).toThrow(/"w1": picks must be a function/);
    expect(() => new Workstation(sim, { id: 'w2', position: vec3(), orderDone: 'x' as never })).toThrow(/"w2": orderDone must be a function/);
    expect(() => new Workstation(sim, { id: 'w3', position: vec3(), holdSource: 'yes' as never })).toThrow(/"w3": holdSource must be a boolean/);
  });

  it("a vertical lift's output function must return a node (or nothing)", () => {
    const sim = new Simulation();
    expect(() => new VerticalLift(sim, { id: 'l', position: vec3(), levels: [0, 3], output: () => 'k' as never })).toThrow(/"l": output\(0\) must be a node/);
  });

  it('sorter chute reject must be a boolean', () => {
    const sim = new Simulation();
    const so = new LoopSorter(sim, { id: 'so', path: Path.from(vec3(0, 0.8, 0)).straight(10).arc(2, 180).straight(10).arc(2, 180).build() });
    expect(() => so.addChute({ at: 3, node: new Sink(sim, { id: 'k' }), reject: 'yes' as never })).toThrow(/"so": chute at 3 m: reject must be a boolean/);
  });

  it('station crewSkill without a crew warns', () => {
    const { sim, warnings } = world();
    new Station(sim, { id: 'st', position: vec3(), processTime: 1, crewSkill: 'pack' });
    expect(warnings).toContain('"st": crewSkill does nothing without crew');
  });

  it('a negative need on an order throws when it reaches the workstation', () => {
    const sim = new Simulation();
    const ws = new Workstation(sim, { id: 'ws', position: vec3() });
    const order = sim.createLoad({ data: { need: { A: -2 } } });
    expect(() => ws.orderPort.accept(order)).toThrow(/"ws": order load .* data.need.A = -2; each quantity must be a finite number of units, 0 or more/);
  });
});

describe('crew walk graph and flags', () => {
  const crew = (o: object, sim = new Simulation()) => new Crew(sim, { id: 'c', home: vec3(), ...o } as never);

  it('a malformed walk graph throws naming the field', () => {
    expect(() => crew({ walkGraph: 5 })).toThrow(/"c": walkGraph must be \{ waypoints, lanes \}/);
    expect(() => crew({ walkGraph: { waypoint: { a: vec3() }, lanes: [] } })).toThrow(/"c": walkGraph.waypoints must be an object of named points/);
    expect(() => crew({ walkGraph: { waypoints: { a: vec3() } } })).toThrow(/"c": walkGraph.lanes must be a list of \[from, to\] names/);
    expect(() => crew({ walkGraph: { waypoints: { a: vec3() }, lanes: [['a']] } })).toThrow(/"c": walkGraph.lanes must be/);
  });

  it('misspelt walk graph keys warn; empty shifts warn; returnHome must be a boolean', () => {
    const { sim, warnings } = world();
    crew({ walkGraph: { waypoints: { a: vec3(), b: vec3(2, 0, 0) }, lanes: [['a', 'b']], lanse: [] }, shifts: [] }, sim);
    expect(warnings).toContain('Crew "c" walkGraph: unknown option "lanse" is ignored (did you mean "lanes"?)');
    expect(warnings.some((w) => w.startsWith('"c": shifts is empty, so the crew works round the clock'))).toBe(true);
    expect(() => crew({ returnHome: 'no' })).toThrow(/"c": returnHome must be a boolean \(got "no"\)/);
  });
});

describe('storage aisle bounds and shapes', () => {
  const aisle = (o: object) => new StorageAisle(new Simulation(), { id: 'a', position: vec3(), ...o } as never);

  it('levels and bays are bounded like a scenario, so a typo is an error, not an out-of-memory crash', () => {
    expect(() => aisle({ levels: 1e6, bays: 1e6 })).toThrow(/"a": levels must be at most 200/);
    expect(() => aisle({ levels: 1000, bays: 200000 })).toThrow(/"a": levels must be at most 200/);
    expect(() => aisle({ bays: 200000 })).toThrow(/"a": bays must be at most 5,000/);
    expect(() => aisle({ bufferCapacity: 1e9 })).toThrow(/"a": bufferCapacity must be at most 100,000/);
    expect(() => aisle({ liftLoads: 100000, bufferCapacity: 100000 })).toThrow(/"a": the front would be \d+ m long; check frontLength, liftLoads and bufferCapacity/);
    expect(aisle({ levels: 200, bays: 50 }).levels).toBe(200);
  });

  it('shuttle and lift must be objects; fits checks its argument', () => {
    expect(() => aisle({ shuttle: 'fast' })).toThrow(/"a": shuttle must be \{ speed\?, accel\?, handlingTime\? \}/);
    expect(() => aisle({ lift: 3 })).toThrow(/"a": lift must be/);
    expect(() => aisle({}).fits(null as never)).toThrow(/"a": fits: load must be a load description/);
  });
});

describe('palletizer nested keys', () => {
  it('misspelt keys in pallet and case warn', () => {
    const { sim, warnings } = world();
    new Palletizer(sim, { id: 'p', position: vec3(), pallet: { lenght: 1.2 } as never });
    new Depalletizer(sim, { id: 'd', position: vec3(5, 0, 0), case: { widht: 0.3 } as never });
    expect(warnings).toContain('Palletizer "p" pallet: unknown option "lenght" is ignored (did you mean "length"?)');
    expect(warnings).toContain('Depalletizer "d" case: unknown option "widht" is ignored (did you mean "width"?)');
  });
});

describe('sources still accept unlimited intervals', () => {
  it('a Source interval of Infinity makes one load', () => {
    const sim = new Simulation();
    const k = new Sink(sim, { id: 'k' });
    new Source(sim, { id: 's', output: k, interval: Number.POSITIVE_INFINITY });
    sim.run(10);
    expect(sim.metrics.count('k.consumed')).toBe(1);
  });
});
