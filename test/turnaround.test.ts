import { describe, expect, it } from 'vitest';
import { Simulation, Sink, TruckDock, TruckYard, buildScenario, validateScenario, vec3 } from '../src/core/index.js';
import type { TruckDockOptions } from '../src/core/index.js';

const PAL = { length: 1.2, width: 0.8, height: 1.2 };
const setup = (o: Partial<TruckDockOptions>, seed = 1) => {
  const sim = new Simulation({ seed });
  const d = new TruckDock(sim, { id: 'd', position: vec3(0, 0, 0), mode: 'both', output: new Sink(sim, { id: 'k' }), handlingTime: 10, maneuverTime: 50, appointments: [], ...o } as TruckDockOptions);
  /** Offer the door a pallet every second until `t`. */
  const feed = (t: number) => {
    for (let s = Math.floor(sim.time) + 1; s <= t; s++) {
      sim.advanceTo(s);
      if (d.canAccept(PAL)) d.accept(sim.createLoad({ kind: 'pallet', ...PAL }, 'x'));
    }
  };
  return { sim, d, feed };
};

describe('a truck that unloads, then loads', () => {
  it('takes no load until it is empty, then leaves with the loads booked', () => {
    const { sim, d, feed } = setup({ appointments: [{ id: 'A', at: 0, loads: 5, takes: 3, leaveBy: 400 }] });
    expect([d.kind, d.mode]).toEqual(['both', 'inbound']);
    feed(90);
    expect([d.mode, d.visit!.loaded, d.canAccept(PAL)]).toEqual(['inbound', 0, false]);
    feed(102);
    expect(d.mode).toBe('outbound');
    feed(400);
    const v = d.visits[0]!;
    expect(v).toMatchObject({ planned: 5, takes: 3, unloaded: 5, loaded: 3 });
    expect(v.docked! < v.emptied! && v.emptied! < v.left!).toBe(true);
    expect(sim.metrics.count('d.loads')).toBe(8);
    expect(sim.metrics.count('d.loaded')).toBe(3);
    expect(sim.metrics.count('d.trucks')).toBe(1);
    expect(d.mode).toBe('inbound');
    expect([...sim.loads]).toHaveLength(0);
  });

  it('a slow unload makes the next departure late', () => {
    const left = (handlingTime: number) => {
      const { sim, d, feed } = setup({ handlingTime, appointments: [{ at: 0, loads: 10, takes: 10, leaveBy: 400 }] });
      feed(1500);
      return [d.visits[0]!.left! > 400, sim.metrics.count('d.leftLate')];
    };
    expect(left(10)).toEqual([false, 0]);
    expect(left(60)).toEqual([true, 1]);
  });

  it('does only one of them when the booking says so; maxDwell counts from empty', () => {
    const { d, feed } = setup({ maxDwell: 20, capacity: 8, appointments: [{ at: 0, direction: 'inbound' }, { at: 1, direction: 'outbound', loads: 2 }, { at: 2 }] });
    feed(2000);
    expect(d.visits.map((v) => [v.unloaded, v.loaded])).toEqual([[8, 0], [0, 2], [8, 8]]);
    const idle = setup({ maxDwell: 20, capacity: 8, appointments: [{ at: 0 }] });
    idle.sim.run(1000);
    const v = idle.d.visits[0]!;
    expect(v.left! - v.emptied!).toBeCloseTo(20, 1);
  });

  it('trucks by interval are unloaded and loaded to capacity, and a run repeats', () => {
    const run = () => {
      const { d, feed } = setup({ appointments: undefined, interval: { exp: 700 }, capacity: 6, handlingTime: 5 }, 4);
      feed(5000);
      return d.visits;
    };
    const a = run();
    expect(run()).toEqual(a);
    const done = a.filter((v) => v.left !== undefined);
    expect(done.length).toBeGreaterThan(3);
    for (const v of done) expect([v.unloaded, v.loaded]).toEqual([6, 6]);
  });

  it('in a yard, only a "both" door takes it; a single job can use one too', () => {
    const sim = new Simulation({ seed: 1 });
    const k = new Sink(sim, { id: 'k' });
    const door = (id: string, mode: 'inbound' | 'outbound' | 'both') => new TruckDock(sim, { id, position: vec3(0, 0, 0), mode, output: mode === 'outbound' ? undefined : k, maxDwell: 10, appointments: [] });
    const doors = [door('i', 'inbound'), door('o', 'outbound'), door('b', 'both')];
    const y = new TruckYard(sim, { id: 'y', doors, appointments: [{ at: 0, loads: 2, takes: 2 }, { at: 1, direction: 'inbound', loads: 2 }, { at: 2, direction: 'outbound' }] });
    sim.run(200);
    expect(y.visits.map((v) => v.door)).toEqual(['b', 'i', 'o']);
  });

  it('refuses mixed-up bookings, in code and in a scenario', () => {
    expect(() => setup({ mode: 'inbound', appointments: [{ at: 0, takes: 3 }] })).toThrow(/takes doesn't suit this dock, whose mode is "inbound"/);
    expect(() => setup({ mode: 'inbound', appointments: [{ at: 0, direction: 'outbound' }] })).toThrow(/direction "outbound" doesn't suit this dock/);
    expect(() => setup({ appointments: [{ at: 0, direction: 'inbound', takes: 3 }] })).toThrow(/takes is for a truck that is unloaded and then loaded/);
    expect(() => setup({ appointments: [{ at: 0, takes: 27 }] })).toThrow(/takes must be at most the dock's capacity, 26/);
    const spec = (appointments: object[], mode = 'both') => ({ version: 1, nodes: [{ type: 'sink', id: 'k' }, { type: 'dock', id: 'd', position: [0, 0, 0], mode, output: 'k', maxDwell: 10, handlingTime: 5, appointments }] });
    const good = spec([{ at: 0, loads: 2, takes: 2 }]);
    expect(validateScenario(good)).toEqual([]);
    const sim = new Simulation({ seed: 1 });
    buildScenario(sim, good as never);
    sim.run(200);
    expect(sim.metrics.count('d.trucks')).toBe(1);
    const paths = (a: object, mode?: string) => validateScenario(spec([a], mode)).map((i) => i.path.replace('nodes[1].appointments[0].', ''));
    expect(paths({ at: 0, takes: 3 }, 'inbound')).toEqual(['takes']);
    expect(paths({ at: 0, direction: 'outbound' }, 'inbound')).toEqual(['direction']);
    expect(paths({ at: 0, direction: 'inbound', takes: 3 })).toEqual(['takes']);
    expect(paths({ at: 0, takes: 30 })).toEqual(['takes']);
  });
});
