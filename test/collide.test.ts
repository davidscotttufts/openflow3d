import { describe, expect, it } from 'vitest';
import {
  CollisionWorld,
  DEG,
  Palletizer,
  Path,
  Rng,
  Simulation,
  Sink,
  Source,
  Station,
  TruckDock,
  box,
  cylinder,
  loadOverlaps,
  obbOf,
  overlap,
  pointInObb,
  segmentHitsObb,
  simulationWorld,
  vec3,
} from '../src/core/index.js';

const B = box(1, 1, 1);

describe('collide: boxes', () => {
  it('overlapping, touching and apart', () => {
    expect(overlap(B, { x: 0, y: 0, z: 0 }, B, { x: 0.5, y: 0, z: 0 })).toBe(true);
    // Faces touching: not an overlap.
    expect(overlap(B, { x: 0, y: 0, z: 0 }, B, { x: 1, y: 0, z: 0 })).toBe(false);
    expect(overlap(B, { x: 0, y: 0, z: 0 }, B, { x: 0, y: 1, z: 0 })).toBe(false);
    expect(overlap(B, { x: 0, y: 0, z: 0 }, B, { x: 0, y: 0, z: 1.2 })).toBe(false);
  });

  it('a turned box clears a corner its bounding box would hit', () => {
    // A unit box turned 45° reaches 0.707 from its centre along x and z.
    // At (1.2, 1.2) the bounding boxes overlap, but the boxes do not.
    expect(overlap(B, { x: 0, y: 0, z: 0 }, B, { x: 1.2, y: 0, z: 1.2, yaw: 45 * DEG })).toBe(false);
    expect(overlap(B, { x: 0, y: 0, z: 0 }, B, { x: 1.1, y: 0, z: 0, yaw: 45 * DEG })).toBe(true);
  });

  it('pitched boxes (inclines)', () => {
    const long = box(4, 0.5, 0.1);
    // A plank climbing at 30° passes over a box beside its low end ...
    expect(overlap(long, { x: 0, y: 0, z: 0, pitch: 30 * DEG }, B, { x: 2, y: 0, z: 0 })).toBe(true);
    // ... and over it when that box is moved far up.
    expect(overlap(long, { x: 0, y: 0, z: 0, pitch: 30 * DEG }, B, { x: 1, y: 3, z: 0 })).toBe(false);
  });

  it('separating-axis answers agree with sampling on random boxes', () => {
    const rng = new Rng(7);
    const a = obbOf(B, { x: 0, y: 0, z: 0 });
    let both = 0;
    for (let n = 0; n < 300; n++) {
      const s = box(rng.range(0.2, 1.5), rng.range(0.2, 1.5), rng.range(0.2, 1.5));
      const at = { x: rng.range(-1.5, 1.5), y: rng.range(-1, 1.5), z: rng.range(-1.5, 1.5), yaw: rng.range(-Math.PI, Math.PI), pitch: rng.range(-0.8, 0.8) };
      const sat = overlap(B, { x: 0, y: 0, z: 0 }, s, at);
      // Sample points of the other box; any inside the unit box proves an overlap.
      const b = obbOf(s, at);
      let inside = false;
      for (let i = -4; i <= 4 && !inside; i++)
        for (let j = -4; j <= 4 && !inside; j++)
          for (let k = -4; k <= 4 && !inside; k++) {
            const fu = (i / 4) * b.h[0];
            const fv = (j / 4) * b.h[1];
            const fw = (k / 4) * b.h[2];
            const x = b.c[0] + b.u[0] * fu + b.v[0] * fv + b.w[0] * fw;
            const y = b.c[1] + b.u[1] * fu + b.v[1] * fv + b.w[1] * fw;
            const z = b.c[2] + b.u[2] * fu + b.v[2] * fv + b.w[2] * fw;
            if (pointInObb(a, x, y, z)) inside = true;
          }
      if (inside) {
        expect(sat).toBe(true);
        both++;
      }
    }
    expect(both).toBeGreaterThan(50);
  });

  it('segments', () => {
    const b = obbOf(B, { x: 0, y: 0, z: 0 });
    expect(segmentHitsObb(b, -2, 0.5, 0, 2, 0.5, 0)).toBe(true);
    expect(segmentHitsObb(b, -2, 1.5, 0, 2, 1.5, 0)).toBe(false);
    expect(segmentHitsObb(b, -2, 0.5, 0, -1, 0.5, 0)).toBe(false);
  });
});

describe('collide: cylinders', () => {
  const person = cylinder(0.3, 1.75);
  it('a person beside, inside and above a table', () => {
    const table = box(1, 2, 0.9);
    expect(overlap(person, { x: 0.6, y: 0, z: 0 }, table, { x: 0, y: 0, z: 0 })).toBe(true);
    expect(overlap(person, { x: 0.85, y: 0, z: 0 }, table, { x: 0, y: 0, z: 0 })).toBe(false);
    expect(overlap(person, { x: 0, y: 0.9, z: 0 }, table, { x: 0, y: 0, z: 0 })).toBe(false);
  });
  it('the corner of a turned box', () => {
    // Unit box turned 45°: its corner is 0.707 out along x.
    expect(overlap(person, { x: 0.95, y: 0, z: 0 }, B, { x: 0, y: 0, z: 0, yaw: 45 * DEG })).toBe(true);
    expect(overlap(person, { x: 1.05, y: 0, z: 0 }, B, { x: 0, y: 0, z: 0, yaw: 45 * DEG })).toBe(false);
  });
  it('two cylinders', () => {
    expect(overlap(person, { x: 0, y: 0, z: 0 }, person, { x: 0.5, y: 0, z: 0 })).toBe(true);
    expect(overlap(person, { x: 0, y: 0, z: 0 }, person, { x: 0.61, y: 0, z: 0 })).toBe(false);
  });
});

describe('collide: world', () => {
  function build(order: number[]) {
    const w = new CollisionWorld({ cell: 1 });
    const spots: [string, number][] = [
      ['a', 0],
      ['b', 0.5],
      ['c', 5],
      ['d', 5.5],
      ['e', 20],
    ];
    for (const i of order) w.add(spots[i]![0], B, { x: spots[i]![1], y: 0, z: 0 });
    return w;
  }
  it('finds overlaps through the grid, in insertion order', () => {
    const w = build([0, 1, 2, 3, 4]);
    expect(w.overlaps(B, { x: 0.25, y: 0, z: 0 })).toEqual(['a', 'b']);
    expect(w.overlaps(B, { x: 0.25, y: 0, z: 0 }, 'a')).toEqual(['b']);
    expect(w.pairs()).toEqual([
      ['a', 'b'],
      ['c', 'd'],
    ]);
    w.remove('d');
    expect(w.pairs()).toEqual([['a', 'b']]);
    // Moving a body: add it again under the same id.
    w.add('e', B, { x: 0.7, y: 0, z: 0 });
    expect(w.overlaps(B, { x: 1.1, y: 0, z: 0 })).toEqual(['b', 'e']);
  });
  it('is deterministic', () => {
    expect(build([4, 3, 2, 1, 0]).pairs()).toEqual([
      ['d', 'c'],
      ['b', 'a'],
    ]);
    expect(JSON.stringify(build([0, 1, 2, 3, 4]).pairs())).toBe(JSON.stringify(build([0, 1, 2, 3, 4]).pairs()));
  });
});

describe('no overlapping loads', () => {
  function watch(sim: Simulation, seconds: number) {
    const found = new Set<string>();
    for (let t = 0; t < seconds; t += 0.25) {
      sim.run(0.25);
      for (const [a, b] of loadOverlaps(sim)) found.add(`${a}×${b}`);
    }
    return [...found];
  }

  it('at a merge', () => {
    const sim = new Simulation();
    const out = new Sink(sim, { id: 'out' });
    const col = sim.track({ id: 'col', path: Path.line(vec3(4, 0.8, 0), vec3(10, 0.8, 0)), speed: 0.5 }).connect(out);
    const a = sim.track({ id: 'a', path: Path.line(vec3(0, 0.8, 0), vec3(4, 0.8, 0)) }).connect(col);
    const b = sim.track({ id: 'b', path: Path.line(vec3(4, 0.8, -4), vec3(4, 0.8, 0)) }).connect(col);
    new Source(sim, { id: 'sa', output: a, interval: 1 });
    new Source(sim, { id: 'sb', output: b, interval: 1.3 });
    expect(watch(sim, 120)).toEqual([]);
    expect(sim.metrics.count('out.consumed')).toBeGreaterThan(30);
  });

  it('at a divert', () => {
    const sim = new Simulation();
    const A = new Sink(sim, { id: 'A' });
    const Bk = new Sink(sim, { id: 'B' });
    const toA = sim.track({ id: 'toA', path: Path.line(vec3(4, 0.8, 0), vec3(8, 0.8, 0)) }).connect(A);
    const toB = sim.track({ id: 'toB', path: Path.line(vec3(4, 0.8, 0), vec3(4, 0.8, 1.5)), speed: 0.3 }).connect(Bk);
    const main = sim.track({ id: 'main', path: Path.line(vec3(0, 0.8, 0), vec3(4, 0.8, 0)) }).connect(toA, toB);
    new Source(sim, { id: 's', output: main, interval: 0.9, make: (_s, i) => ({ dest: i % 2 ? 'A' : 'B' }) });
    expect(watch(sim, 120)).toEqual([]);
    expect(sim.metrics.count('A.consumed') + sim.metrics.count('B.consumed')).toBeGreaterThan(50);
  });

  it('in a truck, packed by size', () => {
    const sim = new Simulation();
    const dock = new TruckDock(sim, { id: 'd', position: vec3(0, 0, 0), mode: 'inbound', interval: 1e9, capacity: 5000, load: { kind: 'case', length: 0.5, width: 0.35, height: 0.28 }, handlingTime: 1e6 });
    sim.run(100);
    expect(dock.loads.length).toBe(dock.fits(dock.loads[0]!));
    expect(loadOverlaps(sim)).toEqual([]);
    // Every load is inside the trailer.
    const p = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 };
    for (const l of dock.loads) {
      dock.poseOf(l, p);
      expect(p.x).toBeGreaterThan(-13.6);
      expect(p.x).toBeLessThan(0);
      expect(Math.abs(p.z)).toBeLessThan(2.45 / 2);
      expect(p.y + l.height).toBeLessThanOrEqual(1.2 + 2.6 + 1e-9);
    }
  });

  it('on a pallet, in layers of the case size', () => {
    const sim = new Simulation();
    const pal = new Palletizer(sim, { id: 'p', position: vec3(0, 0, 0), perLayer: 6, layers: 3, cycleTime: 1 });
    const t = sim.track({ id: 't', path: Path.line(vec3(-5, 0.8, 0), vec3(0, 0.8, 0)) }).connect(pal);
    new Source(sim, { id: 's', output: t, interval: 1, make: () => ({ kind: 'case', length: 0.5, width: 0.35, height: 0.28 }) });
    for (let i = 0; i < 40; i++) {
      sim.run(0.5);
      expect(loadOverlaps(sim).filter(([a, b]) => pal.stack.some((l) => String(l.id) === a) && pal.stack.some((l) => String(l.id) === b))).toEqual([]);
    }
  });

  it('at a buffer station laid out in a grid', () => {
    const sim = new Simulation();
    const st = new Station(sim, { id: 'buf', position: vec3(0, 0, 0), capacity: 12, columns: 3, slotPitch: 1.3, processTime: 1e6 });
    for (let i = 0; i < 12; i++) st.accept(sim.createLoad({ length: 1.2, width: 0.8, height: 1 }));
    expect(loadOverlaps(sim)).toEqual([]);
    const p = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 };
    st.poseOf([...sim.loads][11]!, p);
    // 12 in 3 columns: 4 rows, so the last is 1.5 pitches from the middle.
    expect(p.z).toBeCloseTo(1.5 * 1.3, 6);
  });
});

describe('legs clear of equipment', () => {
  it('the world holds belts, tables, operators and lanes', () => {
    const sim = new Simulation();
    sim.track({ id: 'low', path: Path.line(vec3(0, 0.8, 0), vec3(10, 0.8, 0)) });
    new Station(sim, { id: 'st', position: vec3(5, 0.9, 3), processTime: 1 });
    const w = simulationWorld(sim);
    const leg = cylinder(0.03, 2.5);
    expect(w.overlaps(leg, { x: 5, y: 0, z: 0 })).toEqual(expect.arrayContaining([expect.stringMatching(/^low#/)]));
    expect(w.overlaps(leg, { x: 5, y: 0, z: 3 })).toEqual(['st#table']);
    expect(w.overlaps(leg, { x: 5.95, y: 0, z: 3 })).toEqual(['st#operator']);
    expect(w.overlaps(leg, { x: 5, y: 0, z: 1.5 })).toEqual([]);
  });
});
