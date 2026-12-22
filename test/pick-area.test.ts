import { describe, expect, it } from 'vitest';
import { Crew, OrderStream, Simulation, Sink, skuName, vec3 } from '../src/core/index.js';
import { PickArea, pickAreasOf } from '../src/operations/index.js';
import { pickAreaRenderer } from '../src/operations/three.js';
import type { BuildContext } from '../src/three/equipment.js';
import { Box3, MeshStandardMaterial } from 'three';
import type { CrewOptions, Order } from '../src/core/index.js';
import type { PickAreaOptions } from '../src/operations/index.js';

const order = (id: number, skus: string[], at = 0): Order => {
  const o: Order = { id, createdAt: at, lines: [] };
  for (const sku of skus) o.lines.push({ order: o, sku });
  return o;
};
/** Two or more aisles of 10 bays (1 m), 4 m apart, cross-aisles 1 m from the racks: the back one is at x = 12. */
const setup = (o: Partial<PickAreaOptions> = {}, c: Partial<CrewOptions> = {}, seed = 1) => {
  const sim = new Simulation({ seed });
  const crew = new Crew(sim, { id: 'c', home: vec3(-2, 0, 0), speed: 1, ...c });
  const area = new PickArea(sim, { id: 'p', position: vec3(0, 0, 0), aisles: 4, bays: 10, bayPitch: 1, aislePitch: 4, crossAisle: 1, crew, pickTime: 10, setupTime: 20, dropTime: 30, ...o });
  return { sim, crew, area };
};
// "a3" is aisle a, bay 3.
const named = (sku: string) => ({ aisle: sku.charCodeAt(0) - 97, bay: Number(sku.slice(1)), side: 0 as const, level: 0 });

describe('pick area', () => {
  it('a tour by hand: the walk, the picks and the desk add up', () => {
    const { sim, crew, area } = setup({ locate: named, route: 'return' });
    const o = order(1, ['b2', 'a4']);
    area.add(o);
    expect(area.openOrders).toBe(1);
    sim.run(200);
    // Desk (-2, 0) to a4 (x 5.5): 7.5. Round the front to b2 (x 3.5, z 4): 5.5 + 4 + 3.5 = 13. Back: 3.5 + 4 + 2 = 9.5.
    expect(sim.metrics.stat('p.tourDistance').mean).toBeCloseTo(30, 6);
    expect(sim.metrics.stat('p.tourTime').mean).toBeCloseTo(20 + 30 + 20 + 30, 1);
    expect(o.completedAt).toBeCloseTo(100, 1);
    expect(o.lines.every((l) => l.pickedAt! < o.completedAt!)).toBe(true);
    expect(sim.metrics.count('p.lines')).toBe(2);
    expect(area.openOrders).toBe(0);
    expect(crew.members[0]!.state).toBe('idle');
    expect(pickAreasOf(sim)).toEqual([area]);
  });

  it('pickers keep to the aisles and cross-aisles, never through a rack', () => {
    const { sim, crew, area } = setup({ route: 'short' }, { size: 3 });
    for (let i = 0; i < 12; i++) area.add(order(i + 1, Array.from({ length: 6 }, (_, k) => skuName((i * 7 + k * 13) % 80))));
    for (let t = 1; t < 1500; t++) {
      sim.advanceTo(t);
      for (const m of crew.members) {
        const { x, z } = m.pos;
        // Between the cross-aisles one must stand on an aisle's centre line.
        if (x > 0.001 && x < 11.999) expect(Math.abs(z / 4 - Math.round(z / 4)), `at ${t} s: ${x}, ${z}`).toBeLessThan(1e-6);
        expect(x).toBeLessThan(12.001);
      }
    }
    expect(area.openOrders).toBe(0);
  });

  it('routes: serpentine goes through, return comes back, short is never longer than either', () => {
    const metres = (route: PickAreaOptions['route'], skus: string[]) => {
      const { sim, area } = setup({ locate: named, route });
      area.add(order(1, skus));
      sim.run(1000);
      return sim.metrics.stat('p.tourDistance').mean;
    };
    const far = ['a9', 'b9', 'c9', 'd9'];
    // Through a and back down b, through c and down d, home along the front.
    expect(metres('serpentine', far)).toBeCloseTo(2 + 4 * 12 + 3 * 4 + 12 + 2, 6);
    expect(metres('return', far)).toBeCloseTo(2 + 4 * 2 * 10.5 + 3 * 4 + 12 + 2, 6);
    const lists = [far, ['a0', 'b0', 'c0'], ['a1', 'a8', 'c2', 'd9', 'b5'], ['d0', 'a9', 'b9', 'c3', 'c7']];
    for (const l of lists) expect(metres('short', l)).toBeLessThanOrEqual(Math.min(metres('serpentine', l), metres('return', l)) + 1e-6);
  });

  it('short keeps the shortest of the tours it tries (round 12: a list where keeping the longest is longer than serpentine)', () => {
    const metres = (route: PickAreaOptions['route']) => {
      const { sim, area } = setup({ locate: named, route, aisles: 6 });
      area.add(order(1, ['d3', 'c8', 'f7', 'd1', 'f6', 'c4', 'a6', 'f9']));
      sim.run(1000);
      return sim.metrics.stat('p.tourDistance').mean;
    };
    // Keeping the longest of the improved tours would give 94 m here, more than the plain serpentine's 92 m.
    expect([metres('short'), metres('serpentine'), metres('return')]).toEqual([90, 92, 108]);
  });

  it('batches what is waiting when a tour starts, up to the limit', () => {
    const { sim, area } = setup({ batch: 4, locate: named });
    for (let i = 0; i < 9; i++) area.add(order(i + 1, ['a1']));
    sim.run(3000);
    expect(sim.metrics.count('p.tours')).toBe(3);
    expect(sim.metrics.count('orders.completed')).toBe(9);
    expect(sim.metrics.stat('p.tourLines').max).toBe(4);
  });

  it('slotting: every SKU has its own place, and "near" keeps the first ones by the desk', () => {
    const { area } = setup({ levels: 2 });
    const all = new Set(Array.from({ length: area.places }, (_, i) => JSON.stringify(area.locate(skuName(i)))));
    expect(all.size).toBe(area.places);
    const walk = (slotting: 'near' | 'spread') => {
      const { sim, area: a } = setup({ slotting });
      for (let i = 0; i < 8; i++) a.add(order(i + 1, [skuName(i)]));
      sim.run(3000);
      return sim.metrics.stat('p.tourDistance').mean;
    };
    expect(walk('near')).toBeLessThan(walk('spread') * 0.6);
  });

  it('one person finishes a tour before anything else, even past the end of a shift', () => {
    const { sim, crew, area } = setup({ locate: named }, { shifts: [[0, 60]] });
    area.add(order(1, ['a9', 'd9']));
    area.add(order(2, ['a1']));
    sim.run(1000);
    expect(sim.metrics.count('orders.completed')).toBe(1);
    expect(crew.members[0]!.state).toBe('off');
    expect(area.openOrders).toBe(1);
  });

  it('hands each order on as a load, waiting at the desk while there is no room', () => {
    const { sim, area } = setup({ locate: named });
    const k = new Sink(sim, { id: 'k' });
    let shut = true;
    const can = k.canAccept.bind(k);
    k.canAccept = (...a: Parameters<typeof can>) => !shut && can(...a);
    const got: unknown[] = [];
    const take = k.accept.bind(k);
    k.accept = (l) => (got.push([l.data.order, l.kind]), take(l));
    area.output = k;
    area.add(order(7, ['a1']));
    sim.run(300);
    expect(got).toEqual([]);
    shut = false;
    sim.run(1);
    expect(got).toEqual([[7, 'tote']]);
  });

  it('works from an order stream, and a run repeats', () => {
    const run = (seed: number) => {
      const { sim, area } = setup({ pickTime: { exp: 12 }, batch: 3 }, { size: 4 }, seed);
      new OrderStream(sim, { rate: 120, lines: { uniform: [1, 5] }, skus: { count: 80, zipf: 1 }, onOrder: (o) => area.add(o) });
      sim.run(7200);
      return [sim.metrics.count('orders.completed'), sim.metrics.stat('p.tourDistance').mean, sim.metrics.stat('orders.cycleTime').mean];
    };
    const a = run(2);
    expect(a[0]).toBeGreaterThan(150);
    expect(run(2)).toEqual(a);
    expect(run(3)).not.toEqual(a);
  }, 60_000);

  it('refuses options and places that make no sense', () => {
    const bad = (o: object, re: RegExp) => expect(() => setup(o as never)).toThrow(re);
    bad({ aisles: 0 }, /aisles/);
    bad({ bays: undefined }, /bays is required/);
    bad({ crew: null }, /crew is required/);
    bad({ desk: [1, 0] }, /desk must be in front of the racks/);
    bad({ route: 'best' }, /route/);
    bad({ pickTime: { exp: -1 } }, /pickTime/);
    bad({ needs: 'truck' }, /needs skill "truck"/);
    const { sim, area } = setup({ locate: () => ({ aisle: 9, bay: 0, side: 0, level: 0 }) });
    area.add(order(1, ['x']));
    expect(() => sim.run(100)).toThrow(/locate\("x"\) gave .* no place in this area/);
    expect(() => area.add(order(1, []))).toThrow(/at least one line/);
  });
});

describe('pick area in 3D', () => {
  it('its racks are solid, and stand between the aisles people walk', () => {
    const { area } = setup({ aisles: 2 });
    const z = area.solids().map((s) => [s.at.z - s.width / 2, s.at.z + s.width / 2]);
    expect(z.length).toBe(3);
    for (const aisle of [0, 4]) for (const [a, b] of z) expect(aisle < a! || aisle > b!).toBe(true);
    expect(area.solids()[1]!.at.x).toBeCloseTo(6); // 10 bays from x = 1
    expect(area.solids()[1]!.length).toBe(10);
  });

  it('is drawn by its own renderer, which leaves other equipment alone', () => {
    const { area, crew } = setup();
    const ctx = { theme: { upright: 1, beam: 2, station: 3 }, material: () => new MeshStandardMaterial() } as unknown as BuildContext;
    const v = pickAreaRenderer(area, ctx)!;
    expect(v.object.name).toBe('picks:p');
    const box = new Box3().setFromObject(v.object);
    expect(box.max.x).toBeCloseTo(11, 1);
    expect(pickAreaRenderer(crew, ctx)).toBeNull();
  });
});

describe('crew tasks with more than one stop', () => {
  it('via sets the way walked; then keeps the same person', () => {
    const sim = new Simulation();
    const crew = new Crew(sim, { id: 'c', home: vec3(0, 0, 0), size: 2, speed: 1 });
    const who: number[] = [];
    const from = { ...crew.members[1]!.pos };
    crew.request({ at: vec3(10, 0, 0), work: 1, via: [vec3(0, 0, 5), vec3(10, 0, 5)], onArrive: (_s, p) => who.push(p), then: () => ({ at: vec3(10, 0, 3), work: 1, onDone: (_s, p) => who.push(p) }) });
    sim.run(30);
    expect(who).toEqual([1, 1]);
    expect(crew.members[1]!.walked).toBeCloseTo(Math.hypot(from.x, 5 - from.z) + 10 + 5 + 3, 6);
    expect(() => crew.request({ at: vec3(0, 0, 0), work: 1, via: [{ x: 1 }] as never })).toThrow(/via must be a list of points/);
    expect(() => crew.request({ at: vec3(0, 0, 0), work: 1, then: 5 as never })).toThrow(/then must be a function/);
  });
});
