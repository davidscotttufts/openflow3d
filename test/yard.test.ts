import { describe, expect, it } from 'vitest';
import { Simulation, Sink, vec3 } from '../src/core/index.js';
import { DockDoor, TruckYard, yardsOf } from '../src/operations/index.js';
import type { DockDoorOptions, TruckYardOptions } from '../src/operations/index.js';

const setup = (doors: Partial<DockDoorOptions>[], yard: Partial<TruckYardOptions>, seed = 1) => {
  const sim = new Simulation({ seed });
  const k = new Sink(sim, { id: 'k' });
  const ds = doors.map((o, i) => new DockDoor(sim, { id: `d${i + 1}`, position: vec3(0, 0, i * 4), mode: 'inbound', handlingTime: 10, maneuverTime: 50, appointments: [], ...(o.mode === 'outbound' ? {} : { output: k }), ...o } as DockDoorOptions));
  return { sim, ds, y: new TruckYard(sim, { id: 'y', doors: ds, ...yard } as TruckYardOptions) };
};
// A truck with 10 loads keeps a door busy for 50 + 100 + 50 s.
const trucks = (n: number, more = {}) => Array.from({ length: n }, (_, i) => ({ id: `t${i + 1}`, at: i, loads: 10, ...more }));

describe('truck yard', () => {
  it('sends each truck to a free door, and the rest wait their turn', () => {
    const { sim, y } = setup([{}, {}], { appointments: trucks(5) });
    sim.run(20);
    expect(y.waiting.map((v) => v.id)).toEqual(['t3', 't4', 't5']);
    sim.run(2000);
    expect(y.visits.map((v) => v.door)).toEqual(['d1', 'd2', 'd1', 'd2', 'd1']);
    expect(y.visits.every((v) => v.unloaded === 10 && v.left !== undefined)).toBe(true);
    expect(sim.metrics.count('y.trucks')).toBe(5);
    expect(sim.metrics.count('d1.arrivals')).toBe(3);
    expect(sim.metrics.count('k.consumed')).toBe(50);
    expect(sim.metrics.stat('y.wait').max).toBeGreaterThan(390);
    expect(yardsOf(sim)).toEqual([y]);
  });

  it('closed and failed doors get no truck; a truck already there is finished', () => {
    const { sim, ds, y } = setup([{ closures: [{ from: 60, to: 1000, reason: 'leveler repair' }] }, {}], { appointments: trucks(4) });
    sim.run(100);
    expect(ds[0]!.closed).toBe('leveler repair');
    expect(ds[1]!.closed).toBeNull();
    ds[1]!.down = true;
    sim.run(850);
    expect(y.visits[0]).toMatchObject({ door: 'd1', unloaded: 10 });
    expect(y.visits[2]!.door).toBeUndefined();
    sim.run(350); // d1 opens at 1000
    expect(ds[0]!.closed).toBeNull();
    expect(y.visits[2]!.door).toBe('d1');
    expect(y.visits[2]!.docked).toBeCloseTo(1050, 0);
  });

  it('serves by leaveBy when asked, and a truck no free door can take holds nobody up', () => {
    const order = (serve?: 'leaveBy') => {
      const { sim, y } = setup([{}], { serve, appointments: [{ id: 'a', at: 0, loads: 10 }, { id: 'b', at: 1, loads: 10 }, { id: 'c', at: 2, loads: 10, leaveBy: 5000 }, { id: 'd', at: 3, loads: 10, leaveBy: 600 }] });
      sim.run(3000);
      return [...y.visits].sort((p, q) => p.docked! - q.docked!).map((v) => v.id).join('');
    };
    expect(order()).toBe('abcd');
    expect(order('leaveBy')).toBe('adcb');
    const { sim, y } = setup([{}, { capacity: 5 }], { appointments: [{ id: 'a', at: 0, loads: 10 }, { id: 'b', at: 1, loads: 10 }, { id: 'c', at: 2, loads: 5 }] });
    sim.run(10);
    expect(y.visits.map((v) => v.door)).toEqual(['d1', undefined, 'd2']);
  });

  it('door choice: the first listed, the one idle longest, or your own', () => {
    const doors = (o: Partial<TruckYardOptions>) => {
      const { sim, y } = setup([{}, {}, {}], { appointments: Array.from({ length: 6 }, (_, i) => ({ at: i * 400, loads: 1 })), ...o });
      sim.run(3000);
      return y.visits.map((v) => v.door!.slice(1)).join('');
    };
    expect(doors({})).toBe('111111');
    expect(doors({ doorChoice: 'idle' })).toBe('123123');
    expect(doors({ choose: (_t, d) => d[d.length - 1] })).toBe('333333');
  });

  it('keeps inbound and outbound trucks apart, and a truck to its own doors', () => {
    const { sim, y } = setup([{}, { mode: 'outbound', maxDwell: 30 }, {}], { appointments: [{ at: 0, direction: 'outbound' }, { at: 1, direction: 'inbound', loads: 2 }, { at: 2, doors: ['d3'], loads: 2 }] });
    sim.run(500);
    expect(y.visits.map((v) => v.door)).toEqual(['d2', 'd1', 'd3']);
  });

  it('counts lateness and no-shows, and repeats exactly', () => {
    const run = (seed: number) => {
      const { sim, y } = setup([{}, {}], { interval: { exp: 900 }, appointments: Array.from({ length: 100 }, (_, i) => ({ at: 1000 + i * 110, loads: 10, noShow: 0.1, late: { uniform: [-200, 600] as [number, number] }, leaveBy: 1400 + i * 110 })) }, seed);
      sim.run(20000);
      return { v: y.visits, late: sim.metrics.count('y.leftLate'), doors: sim.metrics.count('d1.leftLate') + sim.metrics.count('d2.leftLate'), gone: sim.metrics.count('y.noShows') };
    };
    const a = run(5);
    expect(run(5)).toEqual(a);
    expect(a.late).toBe(a.v.filter((v) => v.leaveBy !== undefined && v.left! > v.leaveBy).length);
    expect(a.doors).toBe(a.late);
    expect(a.late).toBeGreaterThan(10);
    expect(a.gone).toBe(a.v.filter((v) => v.noShow).length);
  }, 60_000);

  it('refuses set-ups that make no sense', () => {
    expect(() => setup([{}], {})).toThrow(/appointments or interval is required/);
    expect(() => setup([{}, { mode: 'outbound' }], { interval: 100 })).toThrow(/doors of one kind/);
    expect(() => setup([{}, { mode: 'outbound' }], { appointments: [{ at: 0 }] })).toThrow(/direction is required/);
    expect(() => setup([{}], { appointments: [{ at: 0, direction: 'outbound' }] })).toThrow(/no door can take this truck/);
    expect(() => setup([{}], { appointments: [{ at: 0, doors: ['x'] }] })).toThrow(/"x" is not one of its doors/);
    expect(() => setup([{}], { appointments: [{ at: 0, loads: 30 }] })).toThrow(/largest door's capacity, 26/);
    expect(() => setup([{ closures: [{ from: 5, to: 5 }] }], { appointments: [] })).toThrow(/closures\[0\]\.to must be after from/);
    const { sim, ds } = setup([{}], { appointments: [] });
    expect(() => new TruckYard(sim, { id: 'y2', doors: ds, appointments: [] })).toThrow(/already belongs to the yard "y"/);
  });
});
