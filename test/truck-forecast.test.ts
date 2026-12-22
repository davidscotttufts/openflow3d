import { describe, expect, it } from 'vitest';
import { Simulation, failures, vec3 } from '../src/core/index.js';
import { DockDoor, buildOperations, forecastTrucks, runOperations } from '../src/operations/index.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
const scenario = { version: 1, dt: 0.5, seed: 3, nodes: [{ type: 'dock', id: 'door', position: [0, 0, 0], mode: 'inbound', interval: 3600, handlingTime: 10, maneuverTime: 0, output: 'stock' }, { type: 'sink', id: 'stock' }] };
const ops = (...appointments: Loose[]) => ({ operations: 1, docks: { door: { appointments } } });

describe('sim.reseed', () => {
  const door = (seed: number, appointments: Loose[]) => {
    const sim = new Simulation({ seed, dt: 0.5 });
    return { sim, dock: new DockDoor(sim, { id: 'd', position: vec3(0, 0, 0), mode: 'inbound', maneuverTime: 0, appointments }) };
  };

  it('keeps the past, and draws what hasn\'t come yet again, after now', () => {
    const trucks = Array.from({ length: 20 }, (_, i) => ({ id: `t${i}`, at: 500, late: { uniform: [0, 1000] as [number, number] } }));
    const run = (reseed?: number) => {
      const { sim, dock } = door(1, trucks);
      sim.run(1000);
      const past = dock.visits.map((v) => [v.id, v.arrived]);
      if (reseed !== undefined) sim.reseed(reseed);
      sim.run(600);
      return { past, all: dock.visits.map((v) => [v.id, v.arrived] as [string, number]) };
    };
    const [a, b, c, d] = [run(), run(7), run(7), run(8)];
    expect(a.past.length).toBeGreaterThan(0);
    for (const x of [b, c, d]) expect(x.all.slice(0, a.past.length)).toEqual(a.past);
    expect(b.all).toEqual(c.all);
    expect(b.all).not.toEqual(a.all);
    expect(b.all).not.toEqual(d.all);
    for (const x of [a, b, d]) {
      expect(x.all).toHaveLength(20); // each comes once
      expect(x.all.slice(a.past.length).every(([, t]) => t > 1000 && t <= 1500.5)).toBe(true);
    }
  });

  it('keeps fixed times, and things at time 0', () => {
    const { sim, dock } = door(1, [{ id: 'a', at: 0 }, { id: 'b', at: 400 }]);
    sim.reseed(5);
    sim.run(100);
    sim.reseed(6);
    sim.run(400);
    expect(dock.visits.map((v) => [v.id, v.arrived])).toEqual([['a', 0.5], ['b', 400]].map(([id, t]) => [id, id === 'a' ? expect.closeTo(0, 0) : t]));
  });

  it('draws breakdowns and repairs again, and stop() still stops them', () => {
    const downAt = (reseed: number | undefined, stop = false) => {
      const { sim, dock } = door(1, []);
      const h = failures(sim).random('d', { mtbf: { uniform: [200, 2000] }, mttr: 50 });
      sim.run(100);
      if (reseed !== undefined) sim.reseed(reseed);
      if (stop) h.stop();
      for (let t = 100; t < 2200; t += 10) {
        sim.run(10);
        if (dock.down) return sim.time;
      }
      return undefined;
    };
    expect(new Set([undefined, 2, 3, 4, 5].map((s) => downAt(s))).size).toBe(5);
    expect(downAt(1, true)).toBeUndefined();
  });

  it('changes named streams, also ones first used afterwards, and refuses a seed that isn\'t whole', () => {
    const draws = (s?: number) => {
      const sim = new Simulation({ seed: 1, streams: 'separate' });
      const a = sim.stream('a');
      if (s !== undefined) sim.reseed(s);
      return [a.next(), sim.stream('b').next(), sim.rng.next()];
    };
    const [x, y] = [draws(), draws(9)];
    x.forEach((v, i) => expect(y[i]).not.toBe(v));
    expect(draws(9)).toEqual(y);
    expect(() => new Simulation().reseed(1.5)).toThrow(/whole number/);
  });
});

describe('forecastTrucks', () => {
  it('gives the chance of being late that the bookings have', () => {
    // Unloading takes 100 s or so: late if it comes more than 500 s or so after 1000, half of the time.
    const f = forecastTrucks(scenario, ops({ id: 'A', at: 1000, late: { uniform: [0, 1000] }, loads: 10, leaveBy: 1600 }, { id: 'B', at: 4000, loads: 5, leaveBy: 5000, noShow: 0.3 }), { seeds: Array.from({ length: 200 }, (_, i) => i) });
    const [a, b] = f.trucks as [Loose, Loose];
    expect([a.id, a.now, a.at, b.id]).toEqual(['A', 'due', 'door', 'B']);
    expect(a.late.low).toBeLessThan(0.5);
    expect(a.late.high).toBeGreaterThan(0.5);
    expect(a.leaves.middle).toBeGreaterThan(a.leaves.early);
    expect(a.leaves.latest).toBeGreaterThan(a.leaves.middle);
    expect(b.late.share).toBe(0);
    expect(b.late.high).toBeGreaterThan(0);
    expect(b.missing.low).toBeLessThan(0.3);
    expect(b.missing.high).toBeGreaterThan(0.3);
    expect(f.until).toBe(8600);
  });

  // Round 11, site operations finding 5: a truck still at its door when the runs stop is late, not on time.
  it('counts a truck still at its door when the runs stop, after its leaveBy, as late', () => {
    const f = forecastTrucks(scenario, ops({ id: 'A', at: 1000, loads: 26, leaveBy: 1100 }), { seeds: [1, 2, 3], until: 1150 });
    const [a] = f.trucks as [Loose];
    expect(a.late.share).toBe(1);
  });

  // Round 12, delay finding 1: a known delay still counts once the truck is past the end of its luck.
  it('keeps a known delay once the truck is overdue, with luck as well', () => {
    const trucks = ops({ id: 'A', at: 1000, loads: 2, leaveBy: 3000, delay: 3000, late: { uniform: [0, 500] } });
    for (const now of [0, 2000]) {
      const [a] = forecastTrucks(scenario, trucks, { now, arrivals: [], seeds: [1, 2, 3] }).trucks as [Loose];
      expect(a.leaves.early).toBeGreaterThan(4000);
      expect(a.late.share).toBe(1);
    }
    // The same for the handover, told the truck isn't in by 2000.
    const sim = new Simulation({ seed: 1, dt: 0.5, streams: 'separate' });
    const built = buildOperations(sim, scenario, trucks, { news: () => ({ notBy: 2000, seed: 7 }) });
    sim.run(7200);
    expect(built.doors[0]!.visits[0]!.arrived).toBeGreaterThan(4000);
  });

  it('knows what has happened by now, and nothing of what comes after', () => {
    const trucks = ops({ id: 'A', at: 100, loads: 5, leaveBy: 900 }, { id: 'B', at: 500, late: { uniform: [0, 1500] }, loads: 5, leaveBy: 3000 }, { id: 'C', at: 600, noShow: 1, leaveBy: 900 });
    const { built } = runOperations(scenario, trucks, { duration: 3000 });
    const came = built.doors[0]!.visits.find((v) => v.id === 'B')!.arrived!;
    const now = Math.floor(came) - 50;
    expect(now).toBeGreaterThan(650);
    const f = forecastTrucks(scenario, trucks, { now });
    const by = Object.fromEntries(f.trucks.map((t) => [t.id, t])) as Loose;
    expect([by.A.now, by.C.now, by.B.now]).toEqual(['left', 'missing', 'due']);
    expect(by.A.leaves.early).toBe(by.A.leaves.latest);
    expect(by.C.missing).toEqual({ share: 1, low: 1, high: 1 });
    expect([by.A.late, by.A.missing]).toEqual([{ share: 0, low: 0, high: 0 }, { share: 0, low: 0, high: 0 }]);
    expect(by.B.missing.high).toBeGreaterThan(0);
    expect(by.C.leaves).toEqual({});
    // Not all runs have it come when it came in the run so far.
    expect(by.B.leaves.latest - by.B.leaves.early).toBeGreaterThan(100);
    expect(by.B.leaves.early).toBeGreaterThan(now);
    expect(forecastTrucks(scenario, trucks, { now })).toEqual(f);
    const there = forecastTrucks(scenario, trucks, { now: Math.ceil(came) + 5 }).trucks.find((t) => t.id === 'B')!;
    expect([there.now, there.door]).toEqual(['at the door', 'door']);
  });

  it('says how often a truck leaves without its orders', () => {
    const site = { version: 1, dt: 0.5, nodes: [{ type: 'dock', id: 'out', position: [0, 0, 0], mode: 'outbound', interval: 3600, maneuverTime: 0 }, { type: 'crew', id: 'pickers', home: [5, 0, 5], size: 1 }] };
    const o: Loose = {
      operations: 1,
      docks: { out: { staging: { capacity: 20 }, appointments: [{ id: 'T1', at: 100, leaveBy: 600 }, { id: 'T2', at: 1000, leaveBy: 9000 }] } },
      pickAreas: [{ id: 'picks', position: [10, 0, 0], aisles: 1, bays: 5, crew: 'pickers', output: 'out' }],
      shipping: [{ id: 'ship', doors: ['out'], services: [{ name: 'std', lead: 60 }] }],
      orders: [{ area: 'picks', shipping: 'ship', list: Array.from({ length: 10 }, (_, i) => ({ at: 500, skus: [`S${i}`, `R${i}`, `Q${i}`], truck: 'T1' })) }],
    };
    const f = forecastTrucks(site, o, { seeds: [1, 2, 3] });
    const t = f.trucks[0]!;
    // At its leaveBy it still takes what is staged for it, and no more.
    expect(t.leaves.latest).toBeGreaterThanOrEqual(600);
    expect(t.leaves.latest).toBeLessThan(700);
    expect(t.short!.share).toBe(1);
    expect(t.short!.orders).toBeGreaterThan(0);
    expect(t.short!.orders).toBeLessThanOrEqual(10);
    expect(f.trucks[1]!.short!.share).toBe(0);
  }, 60_000);

  it('refuses options that make no sense, and leaves out what it can\'t judge', () => {
    const o = ops({ id: 'A', at: 100, loads: 5, leaveBy: 900 });
    expect(() => forecastTrucks(scenario, { operations: 1 })).toThrow(/no booked trucks/);
    expect(() => forecastTrucks(scenario, o, { now: -1 })).toThrow(/now must be/);
    expect(() => forecastTrucks(scenario, o, { now: 500, until: 400 })).toThrow(/after now/);
    expect(() => forecastTrucks(scenario, o, { seeds: [1, 1] })).toThrow(/distinct/);
    expect(() => forecastTrucks(scenario, o, { nwo: 5 } as Loose)).toThrow(/nwo/);
    const f = forecastTrucks(scenario, o, { until: 110, seeds: [1, 2] }).trucks[0]!;
    expect([f.late, f.leaves]).toEqual([undefined, {}]);
  });
});
