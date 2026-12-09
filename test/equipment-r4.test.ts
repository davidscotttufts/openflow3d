import { describe, expect, it } from 'vitest';
import { Crew, Fleet, LoopSorter, Palletizer, Path, PickRelease, Simulation, Sink, Source, Station, StorageAisle, TruckDock, Workstation, vec3 } from '../src/core/index.js';
import type { Order } from '../src/core/demand.js';

/** A simulation that collects its warnings. */
function world(seed = 1) {
  const sim = new Simulation({ seed });
  const warnings: string[] = [];
  sim.on('warning', (e) => warnings.push(e.message));
  return { sim, warnings };
}

describe('truck dock: loads that do not fit the trailer', () => {
  it('fits() is 0 for a load bigger than the trailer, and an outbound truck never takes it', () => {
    const { sim, warnings } = world();
    const d = new TruckDock(sim, { id: 'd', position: vec3(0, 0, 0), mode: 'outbound', interval: 100, capacity: 5, maxDwell: 200 });
    expect(d.fits({ length: 20, width: 3, height: 3 })).toBe(0);
    new Source(sim, { id: 'src', output: d, interval: 10, limit: 5, make: () => ({ length: 20, width: 3, height: 3 }) });
    sim.run(2000);
    expect(sim.metrics.count('d.loads')).toBe(0);
    expect(warnings.some((w) => /"d": a 20 × 3 × 3 m load doesn't fit the trailer/.test(w))).toBe(true);
    // Loads that fit still pack as before.
    expect(d.fits({ length: 1.2, width: 1.2, height: 1.5 })).toBe(22);
  });

  it('an inbound load that does not fit throws at build; one from make() is not brought', () => {
    const { sim } = world();
    expect(() => new TruckDock(sim, { id: 'i', position: vec3(0, 0, 0), mode: 'inbound', interval: 100, load: { length: 20 } })).toThrow(/"i": load doesn't fit the trailer/);
    const { sim: s2, warnings } = world();
    const k = new Sink(s2, { id: 'k' });
    new TruckDock(s2, { id: 'i', position: vec3(0, 0, 0), mode: 'inbound', interval: 300, output: k, make: () => ({ length: 20, width: 3, height: 3 }) });
    s2.run(1000);
    expect(s2.metrics.count('k.consumed')).toBe(0);
    expect(warnings.some((w) => /"i": a 20 × 3 × 3 m load doesn't fit/.test(w))).toBe(true);
  });

  it('checks load sizes and warns about unknown trailer keys', () => {
    const { sim, warnings } = world();
    expect(() => new TruckDock(sim, { id: 'd', position: vec3(0, 0, 0), mode: 'inbound', interval: 100, load: { length: -1 } })).toThrow(/"d": load.length must be a finite number above 0/);
    new TruckDock(sim, { id: 'd2', position: vec3(0, 0, 0), mode: 'outbound', interval: 100, trailer: { lenght: 10 } as never });
    expect(warnings).toContain('TruckDock "d2" trailer: unknown option "lenght" is ignored (did you mean "length"?)');
  });
});

describe('fleet options', () => {
  const grid = { waypoints: { a: vec3(0, 0, 0), b: vec3(2, 0, 0), c: vec3(4, 0, 0) }, lanes: [['a', 'b'], ['b', 'c']] as [string, string][] };
  it('carry numbers must be finite', () => {
    const { sim } = world();
    expect(() => new Fleet(sim, { id: 'f', ...grid, vehicles: 1, carry: { ahead: NaN } })).toThrow(/"f": carry.ahead must be a finite number \(got NaN\)/);
    expect(() => new Fleet(sim, { id: 'f', ...grid, vehicles: 1, carry: { height: Infinity } })).toThrow(/"f": carry.height must be a finite number/);
    expect(() => new Fleet(sim, { id: 'f', ...grid, vehicles: 1, carry: 5 as never })).toThrow(/"f": carry must be/);
  });
  it('homes must be a list; policy must be an object and a misspelt decision warns; no vehicles warns', () => {
    const { sim, warnings } = world();
    expect(() => new Fleet(sim, { id: 'f', ...grid, vehicles: 1, homes: 'a' as never })).toThrow(/"f": homes must be a list of waypoint names/);
    expect(() => new Fleet(sim, { id: 'f', ...grid, vehicles: 1, policy: 'nope' as never })).toThrow(/"f": policy must be an object of assign, dropoff, park, outranks/);
    expect(() => new Fleet(sim, { id: 'f', ...grid, vehicles: 1, policy: { assign: 5 } as never })).toThrow(/"f": policy.assign must be a function/);
    new Fleet(sim, { id: 'f1', ...grid, vehicles: 1, policy: { asign: () => null } as never });
    expect(warnings).toContain('Fleet "f1" policy: unknown decision "asign" is ignored (did you mean "assign"?)');
    new Fleet(sim, { id: 'f2', ...grid, vehicles: 0 });
    expect(warnings.some((w) => w.startsWith('"f2": no vehicles'))).toBe(true);
  });
});

describe('crew options', () => {
  const home = vec3(0, 0, 0);
  it('learning needs both first and halfLife, named at build', () => {
    const { sim } = world();
    expect(() => new Crew(sim, { id: 'c', home, learning: { first: 2 } as never })).toThrow(/"c": learning.halfLife is required/);
    expect(() => new Crew(sim, { id: 'c', home, learning: { first: 0.5, halfLife: 5 } })).toThrow(/"c": learning.first must be 1 to 10 \(got 0.5\)/);
    expect(() => new Crew(sim, { id: 'c', home, learning: 2 as never })).toThrow(/"c": learning must be/);
  });
  it('breaks needs after and length; a misspelt key warns', () => {
    const { sim, warnings } = world();
    expect(() => new Crew(sim, { id: 'c', home, breaks: { afer: 3600, length: 600 } as never })).toThrow(/"c": breaks.after is required/);
    expect(warnings).toContain('Crew "c" breaks: unknown option "afer" is ignored (did you mean "after"?)');
  });
  it('size has an upper bound', () => {
    const { sim } = world();
    expect(() => new Crew(sim, { id: 'c', home, size: 1e7 })).toThrow(/"c": size must be at most 10000/);
    expect(new Crew(sim, { id: 'ok', home, size: 10_000 }).members.length).toBe(10_000);
  });
  it('a misspelt task key and policy decision warn', () => {
    const { sim, warnings } = world();
    const c = new Crew(sim, { id: 'c', home, skills: [['pick']], policy: { choosePersn: () => 0 } as never });
    expect(warnings).toContain('Crew "c" policy: unknown decision "choosePersn" is ignored (did you mean "choosePerson"?)');
    c.request({ at: vec3(1, 0, 0), work: 5, skill: 'pick' } as never);
    expect(warnings).toContain('Crew "c" task: unknown option "skill" is ignored');
  });
});

describe('storage aisle: place() and retrieveWhere()', () => {
  const mk = () => {
    const { sim, warnings } = world();
    const a = new StorageAisle(sim, { id: 'a', position: vec3(0, 0, 0), levels: 2, bays: 3, depth: 2, output: new Sink(sim, { id: 'k' }) });
    return { sim, a, warnings };
  };
  it('refuses a slot that is not a whole number in range', () => {
    const { sim, a } = mk();
    expect(() => a.place(sim.createLoad(), 2.5)).toThrow(/"a": place: slot must be a whole number below 24 \(got 2.5\)/);
    expect(() => a.place(sim.createLoad(), 24)).toThrow(/slot must be a whole number/);
    expect(() => a.place(sim.createLoad(), '1' as never)).toThrow(/slot must be a whole number/);
    expect(a.stored).toBe(0);
  });
  it('refuses the same load twice and a load that does not fit', () => {
    const { sim, a } = mk();
    const l = sim.createLoad();
    a.place(l, 0);
    expect(() => a.place(l, 4)).toThrow(/"a": place: load \d+ is already held/);
    expect(() => a.place(sim.createLoad({ length: 5, width: 5, height: 5 }), 1)).toThrow(/"a": place: load \d+ doesn't fit the slots/);
    expect(a.stored).toBe(1);
    expect(a.available()).toEqual([l]);
  });
  it('retrieveWhere needs a function; a misspelt policy decision warns', () => {
    const { a } = mk();
    expect(() => a.retrieveWhere('x' as never)).toThrow(/"a": retrieveWhere needs a function/);
    const { sim, warnings } = world();
    new StorageAisle(sim, { id: 'b', position: vec3(0, 0, 0), policy: { stor: () => 0 } as never });
    expect(warnings).toContain('StorageAisle "b" policy: unknown decision "stor" is ignored (did you mean "store"?)');
    expect(() => new StorageAisle(sim, { id: 'c', position: vec3(0, 0, 0), policy: 'x' as never })).toThrow(/"c": policy must be an object/);
  });
});

describe('pick release', () => {
  function release(relOpts: object = {}) {
    const { sim, warnings } = world();
    const st = new Station(sim, { id: 'st', position: vec3(10, 0.8, 0), processTime: 5, capacity: 3 });
    const aisles = [0, 1].map((i) => {
      const a = new StorageAisle(sim, { id: `a${i}`, position: vec3(0, 0, i * 4), levels: 2, bays: 4, output: st });
      a.fill(8, (j) => ({ data: { sku: j % 2 ? 'B' : 'A' } }));
      return a;
    });
    const r = new PickRelease(sim, { storage: aisles, stations: [st], ...relOpts });
    const order = (sku: string, n: number): Order => {
      const o = { id: 1, lines: [], createdAt: 0 } as unknown as Order;
      for (let i = 0; i < n; i++) o.lines.push({ order: o, sku });
      return o;
    };
    return { sim, r, warnings, order, st };
  }
  it('lines for a SKU no load has neither block the lines behind them nor pass silently', () => {
    const { sim, r, warnings, order } = release();
    r.add(order('ZZ', 25));
    r.add(order('A', 5));
    sim.run(600);
    expect(sim.metrics.count('release.lines')).toBe(5);
    expect(r.backlog.length).toBe(25);
    expect(warnings).toContain('"release": no tote in or on its way to its aisles has SKU "ZZ"; its lines wait, passed over');
  });
  it('policy.aisles naming an unknown aisle, or returning no list, throws', () => {
    const a = release({ policy: { aisles: () => ['nope'] } });
    expect(() => a.r.add(a.order('A', 1))).toThrow(/release: policy.aisles chose unknown aisle "nope"/);
    const b = release({ policy: { aisles: () => 'a0' } });
    expect(() => b.r.add(b.order('A', 1))).toThrow(/release: policy.aisles must return a list of aisle ids/);
  });
  it('a station listed twice throws', () => {
    const { sim, st } = release();
    expect(() => new PickRelease(sim, { id: 'r2', storage: [], stations: [st, st] })).toThrow(/PickRelease "r2": station "st" is listed twice/);
  });
});

describe('stations, workstations, sorter, palletizer, source and sink', () => {
  it('a station crew must be a Crew', () => {
    const { sim } = world();
    expect(() => new Station(sim, { id: 'st', position: vec3(0, 0, 0), processTime: 5, crew: {} as never })).toThrow(/"st": crew must be a Crew/);
  });
  it('a workstation checks operatorAt; maxHold without holdSource warns', () => {
    const { sim, warnings } = world();
    expect(() => new Workstation(sim, { id: 'ws', position: vec3(0, 0, 0), operatorAt: [NaN, 0] })).toThrow(/"ws": operatorAt must be \[x, z\] with finite numbers/);
    new Workstation(sim, { id: 'ws2', position: vec3(0, 0, 0), maxHold: 5 });
    expect(warnings).toContain('"ws2": maxHold does nothing without holdSource');
  });
  it('a sorter warns about two chutes, or an induct and a chute, in one place, and checks its policy', () => {
    const { sim, warnings } = world();
    const loop = () => new Path([vec3(0, 0, 0), vec3(10, 0, 0), vec3(10, 0, 5), vec3(0, 0, 5), vec3(0, 0, 0)]);
    const x = new LoopSorter(sim, { id: 'x', path: loop() });
    x.addChute({ at: 5, node: new Sink(sim, { id: 'k' }) });
    x.addChute({ at: 5.1, node: new Sink(sim, { id: 'k2' }) });
    expect(warnings).toContain('"x": the chute at 5.1 m is within 0.3 m of another chute or induct');
    x.addInduct({ id: 'i', at: 20 });
    x.addChute({ at: 20, node: new Sink(sim, { id: 'k3' }) });
    expect(warnings).toContain('"x": the chute at 20 m is within 0.3 m of another chute or induct');
    expect(() => new LoopSorter(sim, { id: 'y', path: loop(), policy: 'x' as never })).toThrow(/"y": policy must be an object of chute/);
  });
  it('a palletizer warns about a case bigger than the pallet', () => {
    const { sim, warnings } = world();
    const p = new Palletizer(sim, { id: 'p', position: vec3(0, 0, 0), perLayer: 4, layers: 1, cycleTime: 1, output: new Sink(sim, { id: 'k' }) });
    new Source(sim, { id: 'src', output: p, interval: 2, limit: 4, make: () => ({ length: 5, width: 5, height: 1 }) });
    sim.run(30);
    expect(warnings).toContain('"p": a 5 × 5 m case overhangs the 1.2 × 0.8 m pallet');
  });
  it('a source make() must return an object; a sink onConsume must be a function', () => {
    const { sim } = world();
    new Source(sim, { id: 'src', output: new Sink(sim, { id: 'k' }), interval: 1, limit: 1, make: () => 5 as never });
    expect(() => sim.run(10)).toThrow(/Source "src": make must return an object or null \(got 5\)/);
    expect(() => new Sink(sim, { id: 'k2', onConsume: 5 as never })).toThrow(/"k2": onConsume must be a function/);
  });
  it('a number given as a string shows as a string', () => {
    const { sim } = world();
    expect(() => new StorageAisle(sim, { id: 'a', position: vec3(0, 0, 0), lift: { speed: '2' as never } })).toThrow(/"a": lift.speed must be a finite number above 0 \(got "2"\)/);
  });
});
