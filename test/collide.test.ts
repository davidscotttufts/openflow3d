import { describe, expect, it } from 'vitest';
import { pacer } from './helpers/yielding.js';
import {
  CollisionWorld,
  DEG,
  Depalletizer,
  Fleet,
  LoopSorter,
  Palletizer,
  Path,
  Rng,
  Simulation,
  Sink,
  SorterInduct,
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
  }, 60_000); // about a second alone, past the 5 s default under load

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
  }, 60_000); // about a second alone, past the 5 s default under load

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

describe('fleet pickups and drop-offs', () => {
  // A forklift lane along x; loads wait 1.85 m to the side (+z) and queue further away.
  const setup = (opts: { place?: [number, number]; queueHeading?: number } = {}) => {
    const sim = new Simulation();
    const fleet = new Fleet(sim, {
      id: 'fl',
      kind: 'forklift',
      waypoints: { home: vec3(0, 0, 0), pick: vec3(6, 0, 0), drop: vec3(12, 0, 0) },
      lanes: [['home', 'pick'], ['pick', 'drop']],
      vehicles: 1,
      handlingTime: 2,
      carry: { ahead: 1.85, height: 0.15 },
    });
    const sink = new Sink(sim, { id: 'sink' });
    const pick = fleet.addPickup({ id: 'in', at: 'pick', capacity: 3, ...opts });
    fleet.addDropoff({ id: 'out', at: 'drop', output: sink, place: [0, -1.85] });
    return { sim, fleet, pick };
  };
  const lane = box(13, 1.2, 2);

  it('waiting loads stand at the place and queue away from the lane', () => {
    const { sim, pick } = setup({ place: [0, 1.85], queueHeading: 90 });
    const loads = [0, 1, 2].map(() => sim.createLoad({ length: 1.2, width: 0.8, height: 1 }));
    for (const l of loads) pick.accept(l);
    const p = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 };
    const zs: number[] = [];
    for (const l of loads) {
      pick.poseOf(l, p);
      expect(p.x).toBeCloseTo(6);
      expect(p.yaw).toBeCloseTo(90 * DEG);
      // Clear of the lane strip along x.
      expect(overlap(box(l.length, l.width, l.height), p, lane, { x: 6, y: 0, z: 0 })).toBe(false);
      zs.push(p.z);
    }
    expect(zs[0]).toBeCloseTo(1.85);
    expect(zs[1]).toBeCloseTo(1.85 + 1.3);
    expect(zs[2]).toBeCloseTo(1.85 + 2.6);
  });

  it('a loading vehicle faces the place, so the load sits on its forks', () => {
    const { sim, fleet, pick } = setup({ place: [0, 1.85], queueHeading: 90 });
    new Source(sim, { id: 'src', output: pick, interval: 60, make: () => ({ length: 1.2, width: 0.8, height: 1 }) });
    const v = fleet.vehicles[0]!;
    const p = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 };
    let sawLoading = false;
    let sawUnloading = false;
    while (sim.time < 300) {
      sim.step();
      if (v.state === 'loading') {
        sawLoading = true;
        expect(v.yaw).toBeCloseTo(90 * DEG);
      }
      if (v.state === 'unloading' && v.load) {
        sawUnloading = true;
        expect(v.yaw).toBeCloseTo(-90 * DEG);
        fleet.poseOf(v.load, p);
        expect(p.x).toBeCloseTo(12);
        expect(p.z).toBeCloseTo(-1.85);
        expect(p.y).toBeCloseTo(0.15);
      }
    }
    expect(sawLoading && sawUnloading).toBe(true);
    expect(sim.metrics.count('sink.consumed')).toBeGreaterThan(3);
  });

  it('defaults are unchanged: queue along −x from the waypoint, load 1.1 m ahead', () => {
    const sim = new Simulation();
    const f = new Fleet(sim, { id: 'f', kind: 'forklift', waypoints: { a: vec3(0, 0, 0), b: vec3(5, 0, 0) }, lanes: [['a', 'b']], vehicles: 1 });
    expect(f.carry).toEqual({ ahead: 1.1, height: 0.15 });
    const amr = new Fleet(new Simulation(), { id: 'g', waypoints: { a: vec3(0, 0, 0) }, lanes: [], vehicles: 1 });
    expect(amr.carry).toEqual({ ahead: 0, height: 0.38 });
    const pick = f.addPickup({ id: 'in', at: 'b' });
    const a = sim.createLoad({ length: 1, width: 1, height: 1 });
    const b = sim.createLoad({ length: 1, width: 1, height: 1 });
    pick.accept(a);
    pick.accept(b);
    const p = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 };
    pick.poseOf(b, p);
    expect([p.x, p.z, p.yaw]).toEqual([5 - 1.1, 0, 0]);
  });
});

describe('collision world: vehicles and pallet cells', () => {
  it('lane strips take the vehicle size when given', () => {
    const sim = new Simulation();
    new Fleet(sim, { id: 'fl', waypoints: { a: vec3(0, 0, 0), b: vec3(10, 0, 0) }, lanes: [['a', 'b']], vehicles: 1 });
    const leg = cylinder(0.03, 1);
    expect(simulationWorld(sim).overlaps(leg, { x: 5, y: 0, z: 0.9 })).toEqual([]);
    const sized = simulationWorld(sim, { vehicles: { fl: { length: 3.4, width: 2 } } });
    expect(sized.overlaps(leg, { x: 5, y: 0, z: 0.9 })).toEqual(['fl#lane0']);
    // Half a vehicle past the end waypoint.
    expect(sized.overlaps(leg, { x: 11.6, y: 0, z: 0 })).toEqual(['fl#lane0']);
    expect(sized.overlaps(leg, { x: 11.8, y: 0, z: 0 })).toEqual([]);
  });

  it('palletizer and depalletizer frame posts', () => {
    const sim = new Simulation();
    new Palletizer(sim, { id: 'pz', position: vec3(0, 0, 0) });
    new Depalletizer(sim, { id: 'dp', position: vec3(10, 0, 0), yaw: 90 * DEG });
    const w = simulationWorld(sim);
    const leg = cylinder(0.03, 2);
    expect(w.overlaps(leg, { x: 0.95, y: 0, z: -0.75 })).toEqual(['pz#post2']);
    expect(w.overlaps(leg, { x: 0, y: 0, z: 0 })).toEqual([]);
    // Turned 90°: local (0.95, 0.75) lands at world (10 − 0.75, 0.95).
    expect(w.overlaps(leg, { x: 9.25, y: 0, z: 0.95 })).toHaveLength(1);
  });
});

describe('sorter induct', () => {
  it('loads waiting at an induct with a place stay clear of the loaded carriers going by', () => {
    const sim = new Simulation({ seed: 3 });
    const path = Path.from(vec3(0, 0.8, 0)).straight(10).arc(10 / Math.PI, 180).straight(10).arc(10 / Math.PI, 180).build();
    const sorter = new LoopSorter(sim, { id: 'sorter', path, carriers: 40, speed: 2 });
    // The feed ends beside the loop, 1 m to the right of travel (−z on the first straight).
    const induct = sorter.addInduct({ id: 'induct', at: 1, capacity: 3, place: [0, -1] }) as SorterInduct;
    sorter.addChute({ at: 15, node: new Sink(sim, { id: 'out' }) });
    new Source(sim, { id: 'src', output: induct, interval: 0.4, make: () => ({ length: 0.6, width: 0.4, height: 0.3, dest: 'out' }) });
    const p = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 };
    let worst = 0;
    while (sim.time < 300) {
      sim.step();
      worst = Math.max(worst, loadOverlaps(sim).length);
    }
    expect(worst).toBe(0);
    expect(sim.metrics.count('out.consumed')).toBeGreaterThan(100);
    const [first] = induct.waiting;
    if (first) {
      induct.poseOf(first, p);
      expect([p.x, p.z]).toEqual([expect.closeTo(1, 6), expect.closeTo(-1, 6)]);
    }
  }, 60_000); // about a second alone, past the 5 s default under load
});

describe('truck loading and unloading move loads through the door', () => {
  const p = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 };
  it('outbound loads move from the belt to their place, without jumps or overlaps; the truck waits for them', async () => {
    const pace = pacer(); // lets the test worker answer during the run (seconds of work under load)
    const sim = new Simulation();
    const dock = new TruckDock(sim, { id: 'd', position: vec3(0, 0, 0), mode: 'outbound', interval: 400, capacity: 30, maneuverTime: 20 });
    const belt = sim.track({ id: 'belt', path: Path.line(vec3(6, 0.8, 0), vec3(1, 0.8, 0)) }).connect(dock);
    new Source(sim, { id: 'src', output: belt, interval: 2, make: () => ({ length: 0.6, width: 0.4, height: 0.4 }) });
    const last = new Map<unknown, [number, number, number]>();
    let worst = 0;
    let overlaps = 0;
    let sawMoving = false;
    while (sim.time < 900) {
      sim.step();
      for (const l of [...belt.loads, ...dock.loads]) {
        const h = l.holder!;
        h.poseOf(l, p);
        const q = last.get(l);
        // While docked, a load never jumps (the truck itself moves a whole load in one step only while maneuvering).
        if (q && dock.docked && last.get(l)) worst = Math.max(worst, Math.hypot(p.x - q[0], p.y - q[1], p.z - q[2]));
        last.set(l, [p.x, p.y, p.z]);
        if (h === dock && dock.isMoving(l)) sawMoving = true;
      }
      if (loadOverlaps(sim).length) overlaps++;
      await pace();
    }
    expect(sim.metrics.count('d.trucks')).toBeGreaterThan(0);
    expect(sawMoving).toBe(true);
    expect(worst).toBeLessThan(0.1);
    expect(overlaps).toBe(0);
  }, 60_000); // about a second alone, past the 5 s default under load

  it('the next inbound load comes out over the ramp and reaches unloadTo as it is handed on', () => {
    const sim = new Simulation();
    const dock = new TruckDock(sim, { id: 'd', position: vec3(0, 0, 0), mode: 'inbound', interval: 1e9, capacity: 4, handlingTime: 30, unloadTo: [2, 1.5], load: { kind: 'pallet', length: 1.2, width: 0.8, height: 1.2 } });
    const seen: [number, number, number][] = [];
    const sink = new Sink(sim, { id: 'sink', onConsume: () => seen.push([p.x, p.y, p.z]) });
    dock.output = sink;
    let prev: { load: unknown; at: [number, number, number] } | null = null;
    let worst = 0;
    while (sim.time < 400) {
      sim.step();
      const next = dock.loads[dock.loads.length - 1];
      if (!next || !dock.docked) {
        prev = null;
        continue;
      }
      dock.poseOf(next, p);
      if (prev && prev.load === next) worst = Math.max(worst, Math.hypot(p.x - prev.at[0], p.y - prev.at[1], p.z - prev.at[2]));
      prev = { load: next, at: [p.x, p.y, p.z] };
    }
    expect(seen.length).toBe(4);
    // Each was last seen at unloadTo, on the floor (sampled one step before the hand-over).
    for (const q of seen) expect(Math.hypot(q[0] - 2, q[1], q[2] - 1.5)).toBeLessThan(0.05);
    expect(worst).toBeLessThan(0.1);
  });
});

describe('floor-level stations (e.g. a pallet buffer)', () => {
  it('a load keeps its position while others leave, and the area has no table to hit', async () => {
    const pace = pacer(); // lets the test worker answer during the run (seconds of work under load)
    const sim = new Simulation({ seed: 5 });
    const buf = new Station(sim, { id: 'buf', position: vec3(0, 0, 0), operator: 'none', columns: 4, capacity: 8, slotPitch: 1.4, processTime: () => 5 + sim.rng.next() * 60 });
    new Source(sim, { id: 'src', output: buf, interval: 3, make: () => ({ length: 1.2, width: 0.8, height: 1.2 }) });
    const p = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 };
    const at = new Map<unknown, string>();
    let moved = 0;
    while (sim.time < 600) {
      sim.step();
      for (const l of sim.loads) {
        if (l.holder !== buf) continue;
        buf.poseOf(l, p);
        const k = `${p.x.toFixed(3)},${p.z.toFixed(3)}`;
        if (at.has(l) && at.get(l) !== k) moved++;
        at.set(l, k);
      }
      expect(loadOverlaps(sim)).toEqual([]);
      await pace();
    }
    expect(sim.metrics.count('buf.processed')).toBeGreaterThan(50);
    expect(moved).toBe(0);
    expect(simulationWorld(sim).overlaps(cylinder(0.3, 1.5), { x: 0, y: 0, z: 0 })).toEqual([]);
  }, 60_000); // about a second alone, past the 5 s default under load
});
