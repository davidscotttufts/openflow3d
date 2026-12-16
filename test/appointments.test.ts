import { describe, expect, it } from 'vitest';
import { Simulation, Sink, TruckDock, buildScenario, validateScenario, vec3 } from '../src/core/index.js';
import type { TruckDockOptions } from '../src/core/index.js';

const dock = (sim: Simulation, o: Partial<TruckDockOptions>) => new TruckDock(sim, { id: 'd', position: vec3(0, 0, 0), mode: 'inbound', handlingTime: 10, maneuverTime: 60, ...o } as TruckDockOptions);

describe('truck appointments', () => {
  it('a booked truck comes at its time with its own loads, and its record says what happened', () => {
    const sim = new Simulation({ seed: 1 });
    const k = new Sink(sim, { id: 'k' });
    const d = dock(sim, { output: k, appointments: [{ id: 'A', at: 600, loads: 3, load: { kind: 'drum', length: 0.6, width: 0.6, height: 0.9 }, leaveBy: 700 }, { at: 100, loads: 2, leaveBy: 5000 }] });
    sim.run(99);
    expect(d.visits).toEqual([]);
    sim.run(2000);
    expect(d.visits.map((v) => v.id)).toEqual(['d/2', 'A']); // by arrival
    const a = d.visits[1]!;
    expect(a).toMatchObject({ booked: 600, leaveBy: 700, planned: 3, unloaded: 3, loaded: 0 });
    expect(a.arrived).toBeCloseTo(600, 1);
    expect(a.docked).toBeCloseTo(660, 1);
    expect(a.left).toBeCloseTo(690, 1);
    expect(sim.metrics.count('k.consumed')).toBe(5);
    expect(sim.metrics.count('d.leftLate')).toBe(0);
    expect(d.visit).toBeUndefined();
  });

  it('counts a truck that leaves after leaveBy, and by how much', () => {
    const sim = new Simulation({ seed: 1 });
    const d = dock(sim, { output: new Sink(sim, { id: 'k' }), appointments: [{ at: 0, loads: 10, leaveBy: 100 }] });
    sim.run(1000);
    expect(d.visits[0]!.left).toBeCloseTo(160, 1);
    expect(sim.metrics.count('d.leftLate')).toBe(1);
    expect(sim.metrics.stat('d.lateness').mean).toBeCloseTo(60, 1);
  });

  it('an outbound truck leaves with the loads it was booked for', () => {
    const sim = new Simulation({ seed: 1 });
    const d = dock(sim, { mode: 'outbound', appointments: [{ at: 0, loads: 4 }, { at: 0 }] });
    for (let t = 1; t < 400; t++) {
      sim.advanceTo(t);
      const l = { length: 1.2, width: 0.8, height: 1.2 };
      if (d.canAccept(l)) d.accept(sim.createLoad({ kind: 'pallet', ...l }, 'x'));
    }
    expect(d.visits.map((v) => [v.loaded, v.left !== undefined])).toEqual([[4, true], [26, true]]);
  });

  it('early, late and missing trucks: served in the order they arrive, the same for the same seed', () => {
    const run = (seed: number) => {
      const sim = new Simulation({ seed });
      const d = dock(sim, { output: new Sink(sim, { id: 'k' }), appointments: Array.from({ length: 200 }, (_, i) => ({ at: 3600 + i * 600, loads: 1, late: { uniform: [-900, 900] as [number, number] }, noShow: 0.1 })) });
      sim.run(200 * 600 + 9000);
      return { visits: d.visits, gone: sim.metrics.count('d.noShows') };
    };
    const a = run(3);
    expect(run(3)).toEqual(a);
    expect(run(4)).not.toEqual(a);
    expect(a.visits).toHaveLength(200);
    expect(a.gone).toBe(a.visits.filter((v) => v.noShow).length);
    expect(a.gone).toBeGreaterThan(8);
    expect(a.gone).toBeLessThan(35);
    const came = a.visits.filter((v) => !v.noShow);
    const off = came.map((v) => v.arrived! - v.booked!);
    expect(Math.min(...off)).toBeLessThan(-600);
    expect(Math.max(...off)).toBeGreaterThan(600);
    expect(Math.max(...off.map(Math.abs))).toBeLessThan(901);
    for (let i = 1; i < came.length; i++) expect(came[i]!.docked!).toBeGreaterThan(came[i - 1]!.docked!);
    for (const v of a.visits) if (v.noShow) expect(v.arrived).toBeUndefined();
  }, 60_000);

  it('booked trucks come as well as those by interval; a yard set from outside gets records too', () => {
    const sim = new Simulation({ seed: 1 });
    const d = dock(sim, { output: new Sink(sim, { id: 'k' }), capacity: 1, interval: 1000, appointments: [{ at: 500 }] });
    d.yard = 1;
    sim.run(1900);
    expect(d.visits.map((v) => v.id)).toEqual(['d#1', 'd#2', 'd/1', 'd#3']);
    expect(d.visits.every((v) => v.left !== undefined)).toBe(true);
  });

  it('refuses bookings that make no sense, naming the field', () => {
    const bad = (a: unknown, re: RegExp, o: Partial<TruckDockOptions> = {}) => expect(() => dock(new Simulation(), { appointments: [a] as never, ...o })).toThrow(re);
    bad({}, /"d": appointments\[0\]\.at is required/);
    bad({ at: -1 }, /appointments\[0\]\.at/);
    bad({ at: 10, leaveBy: 10 }, /leaveBy must be after at/);
    bad({ at: 0, noShow: 2 }, /noShow/);
    bad({ at: 0, loads: 27 }, /at most the dock's capacity, 26/);
    bad({ at: 0, late: { exp: -1 } }, /late/);
    bad({ at: 0, load: { length: 20 } }, /doesn't fit the trailer/);
    bad({ at: 0, load: { length: 1 } }, /for inbound docks/, { mode: 'outbound' });
    expect(() => dock(new Simulation(), { appointments: [{ id: 'x', at: 0 }, { id: 'x', at: 1 }] })).toThrow(/used twice/);
    expect(() => dock(new Simulation(), {})).toThrow(/interval is required .*or appointments/);
  });

  it('works from a scenario, and the validator names the same mistakes', () => {
    const spec = (appointments: unknown, more = {}) => ({ version: 1, nodes: [{ type: 'sink', id: 'k' }, { type: 'dock', id: 'd', position: [0, 0, 0], mode: 'inbound', output: 'k', appointments, ...more }] });
    const good = spec([{ id: 'A', at: 60, late: { uniform: [-30, 30] }, loads: 2, load: { length: 0.6, width: 0.4, height: 0.3 }, leaveBy: 900, noShow: 0 }]);
    expect(validateScenario(good)).toEqual([]);
    const sim = new Simulation({ seed: 1 });
    buildScenario(sim, good as never);
    sim.run(600);
    expect(sim.metrics.count('k.consumed')).toBe(2);
    const paths = (a: unknown, more = {}) => validateScenario(spec(a, more)).map((i) => i.path);
    expect(paths([{ late: { uniform: [1] }, loads: 99, noShow: -1, lode: 1 }]).sort()).toEqual(['at', 'late', 'loads', 'lode', 'noShow'].map((k) => `nodes[1].appointments[0].${k}`));
    expect(paths([{ id: 'x', at: 5, leaveBy: 1 }, { id: 'x', at: 1 }])).toEqual(['nodes[1].appointments[0].leaveBy', 'nodes[1].appointments[1].id']);
    expect(paths([{ at: 1, load: { length: 1 } }], { mode: 'outbound', output: undefined })).toEqual(['nodes[1].appointments[0].load']);
    expect(paths(undefined)).toEqual(['nodes[1].interval']);
  });
});
