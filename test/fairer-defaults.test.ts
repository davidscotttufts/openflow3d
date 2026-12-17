// The defaults changed after 1.0.0-rc.8: separate random streams, merges that take turns, fleets that
// untangle where their lanes form a mesh, and retrievals spread over every aisle.
import { describe, expect, it } from 'vitest';
import { Fleet, Path, Simulation, Sink, Source, vec3 } from '../src/core/index.js';

type Lane = [string, string] | [string, string, 'one-way'];

function fleet(points: Record<string, [number, number]>, lanes: Lane[], opts: { untangleAfter?: number; patience?: number } = {}) {
  const waypoints = Object.fromEntries(Object.entries(points).map(([k, [x, z]]) => [k, vec3(x, 0, z)]));
  return new Fleet(new Simulation(), { id: 'f', waypoints, lanes, vehicles: 1, ...opts });
}
const square = { a: [0, 0], b: [3, 0], c: [3, 3], d: [0, 3] } as Record<string, [number, number]>;
const round: Lane[] = [['a', 'b'], ['b', 'c'], ['c', 'd'], ['d', 'a']];

describe('untangleAfter by default', () => {
  it('is patience where the lanes form a mesh', () => {
    expect(fleet(square, round).untangleAfter).toBe(8);
    expect(fleet(square, round, { patience: 5 }).untangleAfter).toBe(5);
    expect(fleet(square, round, { patience: 0 }).untangleAfter).toBeUndefined();
  });

  it('is off on a ring, which has one loop but no way round most places', () => {
    const n = 12;
    const points = Object.fromEntries(Array.from({ length: n }, (_, i) => [`r${i}`, [10 * Math.cos((i * 2 * Math.PI) / n), 10 * Math.sin((i * 2 * Math.PI) / n)] as [number, number]]));
    expect(fleet(points, Array.from({ length: n }, (_, i) => [`r${i}`, `r${(i + 1) % n}`] as Lane)).untangleAfter).toBeUndefined();
  });

  it('is off on lanes without a loop: a corridor with a side bay, or a lane drawn once each way', () => {
    expect(fleet(square, [['a', 'b'], ['b', 'c'], ['b', 'd']]).untangleAfter).toBeUndefined();
    expect(fleet(square, [['a', 'b', 'one-way'], ['b', 'a', 'one-way'], ['b', 'c'], ['c', 'd']]).untangleAfter).toBeUndefined();
  });

  it('can be set on any lanes, and Infinity turns it off', () => {
    expect(fleet(square, [['a', 'b'], ['b', 'c'], ['b', 'd']], { untangleAfter: 12 }).untangleAfter).toBe(12);
    expect(fleet(square, round, { untangleAfter: Infinity }).untangleAfter).toBeUndefined();
    expect(() => fleet(square, round, { untangleAfter: -Infinity })).toThrow(/untangleAfter must be/);
    expect(() => fleet(square, round, { untangleAfter: NaN })).toThrow(/untangleAfter must be/);
  });
});

describe('merges and random streams by default', () => {
  it('a busy merge lets both sides through', () => {
    const sim = new Simulation({ seed: 1 });
    const out = sim.track({ id: 'out', path: Path.line(vec3(0, 0, 0), vec3(8, 0, 0)) }).connect(new Sink(sim, { id: 'k' }));
    const passed = [0, 0];
    [vec3(-6, 0, 0), vec3(0, 0, -6)].forEach((from, i) => {
      const t = sim.track({ id: `f${i}`, path: Path.line(from, vec3(0, 0, 0)) }).connect(out);
      new Source(sim, { id: `s${i}`, output: t, interval: 0.5, make: () => ({ kind: `${i}` }) });
    });
    const seen = new Set<number>();
    for (let t = 1; t <= 240; t++) {
      sim.advanceTo(t);
      for (const l of out.loads) if (!seen.has(l.id)) (seen.add(l.id), passed[Number(l.kind)]!++);
    }
    expect(out.mergePolicy).toBe('alternate');
    expect(Math.min(...passed)).toBeGreaterThan(50);
    expect(Math.abs(passed[0]! - passed[1]!)).toBeLessThanOrEqual(2);
  });

  it("a draw elsewhere leaves a source's arrivals alone", () => {
    const arrivals = (extra: number, streams?: 'shared') => {
      const sim = new Simulation({ seed: 4, streams });
      for (let i = 0; i < extra; i++) sim.rng.next();
      const at: number[] = [];
      const src = new Source(sim, { id: 's', output: new Sink(sim, { id: 'k' }), interval: (_s, rng) => rng.exp(10), make: () => (at.push(sim.time), {}) });
      sim.run(300);
      return src && at;
    };
    expect(arrivals(3)).toEqual(arrivals(0));
    expect(arrivals(3, 'shared')).not.toEqual(arrivals(0, 'shared'));
  });
});
