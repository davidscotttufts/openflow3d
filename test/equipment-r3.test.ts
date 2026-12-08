import { describe, expect, it } from 'vitest';
import {
  Buffer,
  Crew,
  Depalletizer,
  Fleet,
  type FleetOptions,
  LoopSorter,
  Palletizer,
  Path,
  Simulation,
  Sink,
  Source,
  Station,
  StorageAisle,
  VerticalLift,
  Workstation,
  failures,
  vec3,
} from '../src/core/index.js';

const O = vec3(0, 0, 0);

/** Waypoints and lanes of an nx × nz grid, 2 m apart, named w<x><z>. */
function grid(nx: number, nz: number): Pick<FleetOptions, 'waypoints' | 'lanes'> {
  const waypoints: FleetOptions['waypoints'] = {};
  const lanes: FleetOptions['lanes'] = [];
  for (let x = 0; x < nx; x++)
    for (let z = 0; z < nz; z++) {
      waypoints[`w${x}${z}`] = vec3(x * 2, 0, z * 2);
      if (x) lanes.push([`w${x - 1}${z}`, `w${x}${z}`]);
      if (z) lanes.push([`w${x}${z - 1}`, `w${x}${z}`]);
    }
  return { waypoints, lanes };
}

/** A straight two-way corridor w0 … w<n-1>, 2 m apart. */
function corridor(n: number): Pick<FleetOptions, 'waypoints' | 'lanes'> {
  const waypoints: FleetOptions['waypoints'] = {};
  const lanes: FleetOptions['lanes'] = [];
  for (let i = 0; i < n; i++) {
    waypoints[`w${i}`] = vec3(i * 2, 0, 0);
    if (i) lanes.push([`w${i - 1}`, `w${i}`]);
  }
  return { waypoints, lanes };
}

const warnings = (sim: Simulation) => {
  const w: string[] = [];
  sim.on('warning', (e) => w.push(e.message));
  return w;
};

describe('every piece of equipment needs an id', () => {
  const sim = () => new Simulation();
  const cases: [string, (s: Simulation, o: object) => unknown][] = [
    ['Sink', (s, o) => new Sink(s, o as never)],
    ['Source', (s, o) => new Source(s, { output: new Sink(s, { id: 'k' }), interval: 1, ...o } as never)],
    ['Station', (s, o) => new Station(s, { position: O, processTime: 1, ...o } as never)],
    ['Buffer', (s, o) => new Buffer(s, { output: new Sink(s, { id: 'k' }), ...o } as never)],
    ['StorageAisle', (s, o) => new StorageAisle(s, { position: O, ...o } as never)],
    ['VerticalLift', (s, o) => new VerticalLift(s, { position: O, levels: [0, 2], ...o } as never)],
    ['Crew', (s, o) => new Crew(s, { home: O, ...o } as never)],
    ['Palletizer', (s, o) => new Palletizer(s, { position: O, ...o } as never)],
    ['Depalletizer', (s, o) => new Depalletizer(s, { position: O, ...o } as never)],
    ['Workstation', (s, o) => new Workstation(s, { position: O, ...o } as never)],
    ['Fleet', (s, o) => new Fleet(s, { ...corridor(2), vehicles: 1, ...o } as never)],
  ];
  for (const [kind, make] of cases) {
    it(`${kind}: a missing, empty or numeric id throws, naming the type`, () => {
      expect(() => make(sim(), {})).toThrow(`${kind}: id must be a non-empty string (got nothing)`);
      expect(() => make(sim(), { id: '' })).toThrow(`${kind}: id must be a non-empty string (got "")`);
      expect(() => make(sim(), { id: 7 })).toThrow(`${kind}: id must be a non-empty string (got 7)`);
    });
  }
  it('a sink with an id is registered (before, one without was silently left out of sim.nodes)', () => {
    const s = sim();
    new Sink(s, { id: 'k' });
    expect([...s.nodes].map((n) => n.id)).toEqual(['k']);
  });
  it('fleet pickups and drop-offs need ids too', () => {
    const s = sim();
    const f = new Fleet(s, { id: 'f', ...corridor(3), vehicles: 1 });
    expect(() => f.addPickup({ at: 'w0' } as never)).toThrow('"f" pickup: id must be a non-empty string');
    expect(() => f.addDropoff({ at: 'w2', output: new Sink(s, { id: 'k' }) } as never)).toThrow('"f" drop-off: id must be a non-empty string');
  });
  it('options that are not an object throw', () => {
    expect(() => new Sink(sim(), undefined as never)).toThrow('Sink: options must be an object with an id (got undefined)');
  });
});

describe('storage aisle', () => {
  it('a NaN yaw throws at build time (it gave NaN load poses)', () => {
    expect(() => new StorageAisle(new Simulation(), { id: 'a', position: O, yaw: Number.NaN })).toThrow('"a": yaw must be a finite number (got NaN)');
  });

  it('an output that is not a node throws at build time (it crashed with "canAccept is not a function" at the first retrieval)', () => {
    expect(() => new StorageAisle(new Simulation(), { id: 'a', position: O, output: 'k' as never })).toThrow('"a": output must be a node (got k)');
  });

  it('shuttle or lift options given as undefined keep their defaults (they overrode them and crashed mid-run)', () => {
    const sim = new Simulation();
    const k = new Sink(sim, { id: 'k' });
    const a = new StorageAisle(sim, { id: 'a', position: O, levels: 2, bays: 3, output: k, shuttle: { speed: undefined }, lift: { handlingTime: undefined, accel: undefined } });
    expect(a.shuttleSpec).toEqual({ speed: 2, accel: 2, handlingTime: 2 });
    expect(a.liftSpec).toEqual({ speed: 3, accel: 3, handlingTime: 1.5 });
    const [load] = a.fill(1);
    a.retrieve(load!);
    sim.run(120);
    expect(sim.metrics.count('k.consumed')).toBe(1);
  }, 60_000);

  it('a load too big for the slots is refused, counted once and warned about (a 5 m load used to go into 0.65 m slots)', () => {
    const sim = new Simulation();
    const w = warnings(sim);
    const a = new StorageAisle(sim, { id: 'a', position: O, levels: 2, bays: 3 });
    expect(a.fits({ length: 0.6, width: 0.4, height: 0.3 })).toBe(true);
    expect(a.fits({ length: 0.4, width: 0.6, height: 0.3 })).toBe(true); // either way round
    expect(a.fits({ length: 5, width: 0.4, height: 0.3 })).toBe(false);
    expect(a.fits({ length: 0.6, width: 0.4, height: 0.9 })).toBe(false); // taller than a level
    new Source(sim, { id: 's', output: a, interval: 5, make: () => ({ length: 5, width: 0.4, height: 0.3 }) });
    sim.run(60);
    expect(a.stored).toBe(0);
    expect(sim.metrics.count('a.oversize')).toBe(1);
    expect(sim.metrics.count('s.blocked')).toBeGreaterThan(5);
    expect(w).toEqual([expect.stringContaining(`"a": a 5×0.4×0.3 m load doesn't fit its slots (0.75 × 0.65 m, 0.5 m high)`)]);
  });

  it('fill throws for loads too big for the slots, and stores nothing for them', () => {
    const sim = new Simulation();
    const a = new StorageAisle(sim, { id: 'a', position: O, levels: 2, bays: 3 });
    expect(() => a.fill(2, () => ({ length: 2 }))).toThrow('"a": fill: load 0 is 2 × 0.4 × 0.3 m, too big for the slots');
    expect(a.stored).toBe(0);
    expect([...sim.loads]).toHaveLength(0);
  });
});

describe('vertical lift', () => {
  it('warns when it has no outlet at any level (the load used to sit at the inlet with no word)', () => {
    const sim = new Simulation();
    const w = warnings(sim);
    const lift = new VerticalLift(sim, { id: 'l', position: O, levels: [0, 3] });
    new Source(sim, { id: 's', output: lift.inlet(0), interval: 5, limit: 1 });
    sim.run(30);
    expect(lift.queueLength(0)).toBe(1);
    expect(w).toEqual([`VerticalLift "l" has no outlet at any level, so loads wait at its inlets for good; give it output (or call setOutput)`]);
  });

  it('an outlet added later lets the waiting load go', () => {
    const sim = new Simulation();
    warnings(sim);
    const lift = new VerticalLift(sim, { id: 'l', position: O, levels: [0, 3] });
    new Source(sim, { id: 's', output: lift.inlet(0), interval: 5, limit: 1 });
    sim.run(10);
    lift.setOutput(1, new Sink(sim, { id: 'k' }));
    sim.run(30);
    expect(sim.metrics.count('k.consumed')).toBe(1);
  });

  it('a load whose only outlet is its own level leaves there; a single-level lift works', () => {
    const sim = new Simulation();
    const k = new Sink(sim, { id: 'k' });
    const lift = new VerticalLift(sim, { id: 'l', position: O, levels: [1], output: () => k });
    new Source(sim, { id: 's', output: lift.inlet(0), interval: 5, limit: 3 });
    sim.run(60);
    expect(sim.metrics.count('k.consumed')).toBe(3);
    expect(sim.warnings).toEqual([]);
  });

  it('rejects bad options with the field named', () => {
    const mk = (o: object) => () => new VerticalLift(new Simulation(), { id: 'l', position: O, levels: [0, 2], ...o });
    expect(mk({ levels: [] })).toThrow('VerticalLift "l" needs levels');
    expect(mk({ levels: [0, 'x'] })).toThrow('"l": levels[1] must be a finite number (got "x")');
    expect(mk({ speed: 0 })).toThrow('"l": speed must be a finite number above 0 (got 0)');
    expect(mk({ transferTime: -1 })).toThrow('"l": transferTime must be a finite number, 0 or more (got -1)');
    expect(mk({ queueCapacity: 1.5 })).toThrow('"l": queueCapacity must be a whole number, 1 or more (got 1.5)');
    expect(mk({ carriage: { pitch: 0 } })).toThrow('"l": carriage.pitch must be a finite number above 0 (got 0)');
    expect(mk({ output: 'k' })).toThrow('"l": output must be a function of the level index');
    const lift = mk({})() as VerticalLift;
    expect(() => lift.setOutput(2, null)).toThrow('VerticalLift "l" has levels 0–1; setOutput got 2');
    expect(() => lift.setOutput(1, {} as never)).toThrow('"l": output at level 1 must be a node');
  });

  it('a failure while loads wait stops new trips; repair carries on', () => {
    const sim = new Simulation();
    const k = new Sink(sim, { id: 'k' });
    const lift = new VerticalLift(sim, { id: 'l', position: O, levels: [0, 3], output: (i) => (i === 1 ? k : null) });
    new Source(sim, { id: 's', output: lift.inlet(0), interval: 1, limit: 2 });
    failures(sim).set('l', true);
    sim.run(30);
    expect(sim.metrics.count('k.consumed')).toBe(0);
    failures(sim).set('l', false);
    sim.run(60);
    expect(sim.metrics.count('k.consumed')).toBe(2);
  });
});

describe('fleet', () => {
  it('a pickup with no lane on to any drop-off is counted and warned about at assignment, not thrown mid-run', () => {
    const sim = new Simulation();
    const w = warnings(sim);
    const f = new Fleet(sim, { id: 'f', waypoints: { a: vec3(0, 0, 0), b: vec3(2, 0, 0), c: vec3(4, 0, 0) }, lanes: [['a', 'b'], ['c', 'b', 'one-way']], vehicles: 1, homes: ['a'] });
    const p = f.addPickup({ id: 'p', at: 'b' });
    f.addDropoff({ id: 'd', at: 'c', output: new Sink(sim, { id: 'k' }) });
    new Source(sim, { id: 's', output: p, interval: 10, limit: 3 });
    sim.run(200);
    expect(sim.metrics.count('f.unreachable')).toBe(1); // the load at the head of the queue
    expect(f.vehicles[0]!.state).toBe('idle'); // never sent to collect it
    expect(w).toEqual([`"f": no lane leads from pickup "p" to any drop-off; loads there wait (counted in f.unreachable)`]);
  });

  it('a load goes to a drop-off it can reach when the nearest to its destination cannot be reached', () => {
    const sim = new Simulation();
    const f = new Fleet(sim, { id: 'f', waypoints: { a: vec3(0, 0, 0), b: vec3(2, 0, 0), c: vec3(4, 0, 0), e: vec3(0, 0, 2) }, lanes: [['a', 'b'], ['c', 'b', 'one-way'], ['a', 'e']], vehicles: 1, homes: ['a'] });
    const p = f.addPickup({ id: 'p', at: 'b' });
    f.addDropoff({ id: 'd', at: 'c', output: new Sink(sim, { id: 'k' }) });
    f.addDropoff({ id: 'd2', at: 'e', output: new Sink(sim, { id: 'k2' }) });
    new Source(sim, { id: 's', output: p, interval: 10, limit: 2, make: () => ({ dest: 'k' }) });
    sim.run(200);
    expect(sim.metrics.count('k2.consumed')).toBe(2);
    expect(sim.metrics.count('f.unreachable')).toBe(0);
  });

  it('a policy that picks an unreachable drop-off is counted and warned about, and the load goes to one it can reach', () => {
    const sim = new Simulation();
    const w = warnings(sim);
    const f = new Fleet(sim, {
      id: 'f',
      waypoints: { a: vec3(0, 0, 0), b: vec3(2, 0, 0), c: vec3(4, 0, 0), e: vec3(0, 0, 2) },
      lanes: [['a', 'b'], ['c', 'b', 'one-way'], ['a', 'e']],
      vehicles: 1,
      homes: ['a'],
      policy: { dropoff: () => 'd' },
    });
    const p = f.addPickup({ id: 'p', at: 'b' });
    f.addDropoff({ id: 'd', at: 'c', output: new Sink(sim, { id: 'k' }) });
    f.addDropoff({ id: 'd2', at: 'e', output: new Sink(sim, { id: 'k2' }) });
    new Source(sim, { id: 's', output: p, interval: 10, limit: 1 });
    sim.run(100);
    expect(sim.metrics.count('k2.consumed')).toBe(1);
    expect(sim.metrics.count('f.unreachable')).toBe(1);
    expect(w[0]).toContain(`the policy sent a load to drop-off "d", which no lane leads to from "b"`);
  });

  it('a fleet with no drop-off counts and warns instead of throwing', () => {
    const sim = new Simulation();
    const w = warnings(sim);
    const f = new Fleet(sim, { id: 'f', ...corridor(3), vehicles: 1 });
    const p = f.addPickup({ id: 'p', at: 'w2' });
    new Source(sim, { id: 's', output: p, interval: 10, limit: 1 });
    sim.run(60);
    expect(sim.metrics.count('f.unreachable')).toBe(1);
    expect(w).toEqual([`"f": it has no drop-off; loads there wait (counted in f.unreachable)`]);
  });

  it('a vehicle routes around a failed vehicle when it can (<id>.detours)', () => {
    const sim = new Simulation({ dt: 0.1 });
    const w = warnings(sim);
    // A 3 × 2 grid: w00 → w20 along the bottom row, or round by the top row.
    const f = new Fleet(sim, { id: 'f', ...grid(3, 2), vehicles: 2, homes: ['w10', 'w00'] });
    failures(sim).set('f/vehicle/0', true); // stands on w10, the straight way
    const p = f.addPickup({ id: 'p', at: 'w00' });
    f.addDropoff({ id: 'd', at: 'w20', output: new Sink(sim, { id: 'k' }) });
    new Source(sim, { id: 's', output: p, interval: 10, limit: 2 });
    sim.run(120);
    expect(sim.metrics.count('k.consumed')).toBe(2);
    expect(sim.metrics.count('f.detours')).toBeGreaterThan(0);
    expect(sim.metrics.count('f.blockedByFailure')).toBe(0);
    expect(w).toEqual([]);
  }, 60_000);

  for (const traffic of ['reserve', 'pibt'] as const) {
    it(`${traffic}: a failed vehicle on the only way is detected: counted, warned about once, and the run goes on after the repair`, () => {
      const sim = new Simulation({ dt: 0.1 });
      const w = warnings(sim);
      // A corridor w0 … w5 with a lay-by x off w4, where vehicle 0 can get out of the way once repaired.
      const { waypoints, lanes } = corridor(6);
      const f = new Fleet(sim, { id: 'f', waypoints: { ...waypoints, x: vec3(8, 0, 2) }, lanes: [...lanes, ['w4', 'x']], vehicles: 2, traffic, homes: ['x', 'w0'] });
      f.placeVehicle(0, 'w2');
      failures(sim).set('f/vehicle/0', true); // stands on w2
      const p = f.addPickup({ id: 'p', at: 'w0' });
      f.addDropoff({ id: 'd', at: 'w5', output: new Sink(sim, { id: 'k' }) });
      new Source(sim, { id: 's', output: p, interval: 30, limit: 1 });
      sim.run(300);
      expect(sim.metrics.count('k.consumed')).toBe(0);
      expect(sim.metrics.count('f.blockedByFailure')).toBe(1);
      expect(sim.metrics.count('f.deadlocks')).toBe(0); // waiting for a repair is not a lockup
      expect(w).toEqual([`"f": vehicle 1 waits for failed vehicle 0, which stands on its only way to waypoint "w5" (at "w2"); it goes on once that vehicle is repaired`]);
      failures(sim).set('f/vehicle/0', false);
      sim.run(300);
      expect(sim.metrics.count('k.consumed')).toBe(1);
    }, 60_000);
  }

  it('warns once, on a lockup, that a corridor has no passing place', () => {
    const sim = new Simulation({ dt: 0.1 });
    const w = warnings(sim);
    const f = new Fleet(sim, { id: 'f', ...corridor(5), vehicles: 2, homes: ['w1', 'w3'] });
    const p = f.addPickup({ id: 'p', at: 'w0', capacity: 10 });
    const p2 = f.addPickup({ id: 'p2', at: 'w4', capacity: 10 });
    f.addDropoff({ id: 'd', at: 'w4', output: new Sink(sim, { id: 'k' }) });
    f.addDropoff({ id: 'd2', at: 'w0', output: new Sink(sim, { id: 'k2' }) });
    new Source(sim, { id: 's', output: p, interval: 10, make: () => ({ dest: 'k' }) });
    new Source(sim, { id: 's2', output: p2, interval: 10, make: () => ({ dest: 'k2' }) });
    sim.run(600);
    expect(sim.metrics.count('f.deadlocks')).toBeGreaterThan(1);
    expect(w.filter((m) => m.includes('no passing place'))).toEqual([
      `"f": the lanes form a corridor with no passing place (no waypoint has more than two neighbours and there is no loop), so vehicles heading toward each other can never get past each other. Add a lay-by (a waypoint to one side) or a loop`,
    ]);
  }, 60_000);

  it('a lockup on a grid does not claim there is no passing place', () => {
    const sim = new Simulation({ dt: 0.1 });
    const w = warnings(sim);
    const f = new Fleet(sim, { id: 'f', ...grid(3, 3), vehicles: 8, deadlockAfter: 20 });
    const p = f.addPickup({ id: 'p', at: 'w00' });
    f.addDropoff({ id: 'd', at: 'w22', output: new Sink(sim, { id: 'k' }) });
    new Source(sim, { id: 's', output: p, interval: 20 });
    sim.run(900);
    expect(w.some((m) => m.includes('no passing place'))).toBe(false);
  }, 60_000);

  it('warns at build time when every waypoint has a vehicle (none can ever move), with either traffic rule', () => {
    for (const traffic of ['reserve', 'pibt'] as const) {
      const sim = new Simulation();
      const w = warnings(sim);
      new Fleet(sim, { id: 'f', ...grid(3, 3), vehicles: 9, traffic });
      expect(w).toEqual([`"f": 9 vehicles on 9 waypoints: every waypoint has a vehicle on it, so none can ever move (a vehicle enters a waypoint only once it is free). Add waypoints or use fewer vehicles`]);
    }
    const sim = new Simulation();
    const w = warnings(sim);
    new Fleet(sim, { id: 'f', ...grid(3, 3), vehicles: 8, traffic: 'pibt' });
    expect(w).toEqual([]);
  });

  it('two waypoints in the same place throw', () => {
    expect(() => new Fleet(new Simulation(), { id: 'f', waypoints: { a: vec3(1, 0, 1), b: vec3(1, 0, 1) }, lanes: [['a', 'b']], vehicles: 1 })).toThrow(
      '"f": waypoints "a" and "b" are in the same place (1, 0, 1); merge them or move one',
    );
  });

  it('untangleAfter: on a busy grid, 4 vehicles deliver more than 2 (by default they deliver less)', () => {
    const run = (vehicles: number, untangleAfter?: number) => {
      const sim = new Simulation({ seed: 2, dt: 0.1 });
      warnings(sim);
      const f = new Fleet(sim, { id: 'f', ...grid(4, 3), vehicles, untangleAfter, homes: ['w11', 'w21', 'w12', 'w22'] });
      const p = f.addPickup({ id: 'p', at: 'w00', capacity: 20 });
      const p2 = f.addPickup({ id: 'p2', at: 'w02', capacity: 20 });
      f.addDropoff({ id: 'd', at: 'w32', output: new Sink(sim, { id: 'k' }) });
      f.addDropoff({ id: 'd2', at: 'w30', output: new Sink(sim, { id: 'k2' }) });
      new Source(sim, { id: 's', output: p, interval: 12, make: () => ({ dest: 'k' }) });
      new Source(sim, { id: 's2', output: p2, interval: 12, make: () => ({ dest: 'k2' }) });
      sim.run(3600);
      return { delivered: sim.metrics.count('k.consumed') + sim.metrics.count('k2.consumed'), untangles: sim.metrics.count('f.untangles') };
    };
    const two = run(2);
    const four = run(4);
    const fourUntangled = run(4, 8);
    // The default's face-to-face standoffs: documented, kept as it is so existing results don't change.
    expect(four.delivered).toBeLessThan(two.delivered);
    expect(four.untangles).toBe(0);
    expect(fourUntangled.untangles).toBeGreaterThan(0);
    expect(fourUntangled.delivered).toBeGreaterThan(1.3 * two.delivered);
    expect(run(2, 8).delivered).toBeGreaterThan(0.85 * two.delivered); // little change where there was little trouble
  }, 120_000);

  it('untangleAfter must be above 0', () => {
    expect(() => new Fleet(new Simulation(), { id: 'f', ...corridor(3), vehicles: 1, untangleAfter: 0 })).toThrow('"f": untangleAfter must be a finite number above 0 (got 0)');
  });
});

describe('PIBT', () => {
  const run = (vehicles: number, seed: number) => {
    const sim = new Simulation({ seed, dt: 0.1 });
    warnings(sim);
    const f = new Fleet(sim, { id: 'f', ...grid(3, 3), vehicles, traffic: 'pibt' });
    const p = f.addPickup({ id: 'p', at: 'w00' });
    f.addDropoff({ id: 'd', at: 'w22', output: new Sink(sim, { id: 'k' }) });
    new Source(sim, { id: 's', output: p, interval: 20 });
    let shared = 0;
    sim.add({
      step: () => {
        const at = f.vehicles.map((v) => v.node);
        if (new Set(at).size !== at.length) shared++;
      },
    });
    sim.run(1200);
    return { delivered: sim.metrics.count('k.consumed'), created: sim.loadsCreated, shared, deadlocks: sim.metrics.count('f.deadlocks') };
  };

  it('8 vehicles on a 3 × 3 grid keep delivering, never share a waypoint, and never lock up', () => {
    for (const seed of [1, 2, 3]) {
      const r = run(8, seed);
      expect(r.shared).toBe(0);
      expect(r.deadlocks).toBe(0);
      expect(r.delivered).toBeGreaterThan(0.9 * r.created - 3);
    }
  }, 60_000);

  it('with one vehicle it delivers every load', () => {
    const r = run(1, 1);
    expect(r.delivered).toBeGreaterThanOrEqual(r.created - 1);
  }, 60_000);

  it('the same seed gives the same run', () => {
    expect(run(6, 4)).toEqual(run(6, 4));
  }, 60_000);
});

describe('crew', () => {
  it('a shift whose start equals its end throws, as the docs say (it was accepted and the crew never worked)', () => {
    expect(() => new Crew(new Simulation(), { id: 'c', home: O, shifts: [[5, 5]] })).toThrow(
      '"c": shifts[0] starts and ends at the same time of day (5 s), so it has no length; for round-the-clock work leave out shifts or use [0, 86400]',
    );
    expect(() => new Crew(new Simulation(), { id: 'c', home: O, shifts: [[0, 86400]] })).not.toThrow();
    expect(() => new Crew(new Simulation(), { id: 'c', home: O, shifts: [[80000, 3600]] })).not.toThrow(); // across midnight
  });
});

describe('sorter', () => {
  const loop = () => Path.from(O, 0).straight(10).arc(2, 180).straight(10).arc(2, 180).build();
  it('an open path throws (carriers would jump the gap)', () => {
    expect(() => new LoopSorter(new Simulation(), { id: 's', path: Path.from(O, 0).straight(10).arc(2, 180).straight(10).build() })).toThrow('"s": the loop path must be closed, but it ends 4.00 m from where it starts (at most 0.05 m)');
    expect(() => new LoopSorter(new Simulation(), { id: 's', path: loop() })).not.toThrow();
  });

  it('maxLaps is a whole number (or Infinity)', () => {
    expect(() => new LoopSorter(new Simulation(), { id: 's', path: loop(), maxLaps: 1.5 })).toThrow('"s": maxLaps must be a whole number, 1 or more (got 1.5)');
    expect(() => new LoopSorter(new Simulation(), { id: 's', path: loop(), maxLaps: 0 })).toThrow('"s": maxLaps must be a whole number, 1 or more (got 0)');
    expect(() => new LoopSorter(new Simulation(), { id: 's', path: loop(), maxLaps: Infinity })).not.toThrow();
  });

  it('sorts to the chute nearest each destination, and conserves loads', () => {
    const sim = new Simulation({ seed: 3 });
    const s = new LoopSorter(sim, { id: 's', path: loop(), speed: 2, pitch: 1 });
    const ka = new Sink(sim, { id: 'ka' });
    const kb = new Sink(sim, { id: 'kb' });
    s.addChute({ at: 8, node: ka });
    s.addChute({ at: 20, node: kb });
    const ind = s.addInduct({ id: 'in', at: 1 });
    new Source(sim, { id: 'src', output: ind, interval: 2, limit: 40, make: (_s, i) => ({ dest: i % 2 ? 'ka' : 'kb' }) });
    sim.run(300);
    expect(sim.metrics.count('ka.consumed')).toBe(20);
    expect(sim.metrics.count('kb.consumed')).toBe(20);
  }, 60_000);

  it('a full chute makes loads recirculate, then go to the reject chute after maxLaps', () => {
    const sim = new Simulation({ seed: 3 });
    const s = new LoopSorter(sim, { id: 's', path: loop(), speed: 2, pitch: 1, maxLaps: 2 });
    const st = new Station(sim, { id: 'st', position: O, processTime: 1e6 }); // takes one load, then is full
    const rej = new Sink(sim, { id: 'rej' });
    s.addChute({ at: 8, node: st });
    s.addChute({ at: 20, node: rej, reject: true });
    const ind = s.addInduct({ id: 'in', at: 1 });
    new Source(sim, { id: 'src', output: ind, interval: 5, limit: 4, make: () => ({ dest: 'st' }) });
    sim.run(600);
    expect(sim.metrics.count('rej.consumed')).toBe(3);
    expect(sim.metrics.count('s.recirculated')).toBeGreaterThan(0);
  }, 60_000);
});

describe('palletizer and depalletizer', () => {
  it('pallet and case sizes are checked when built (they threw only at the first pallet)', () => {
    expect(() => new Palletizer(new Simulation(), { id: 'p', position: O, pallet: { length: -1 } })).toThrow('"p": pallet.length must be a finite number above 0 (got -1)');
    expect(() => new Palletizer(new Simulation(), { id: 'p', position: O, pallet: { height: Number.NaN } })).toThrow('"p": pallet.height must be a finite number above 0 (got NaN)');
    expect(() => new Depalletizer(new Simulation(), { id: 'd', position: O, case: { length: -1 } })).toThrow('"d": case.length must be a finite number above 0 (got -1)');
    expect(() => new Depalletizer(new Simulation(), { id: 'd', position: O, case: { width: 0 } })).toThrow('"d": case.width must be a finite number above 0 (got 0)');
    expect(() => new Palletizer(new Simulation(), { id: 'p', position: O, pallet: 'big' as never })).toThrow('"p": pallet must be a load description (an object) (got big)');
    expect(() => new Palletizer(new Simulation(), { id: 'p', position: O, pallet: { length: 1.2, width: 1, dest: 'x' } })).not.toThrow();
  });
});

describe('workstation', () => {
  const ws = (o: object = {}) => {
    const sim = new Simulation();
    const so = new Sink(sim, { id: 'so' });
    const oo = new Sink(sim, { id: 'oo' });
    const w = new Workstation(sim, { id: 'w', position: O, pickTime: 2, sourceOutput: so, orderOutput: oo, ...o });
    return { sim, w };
  };

  it('a source held for an inbound order does not block picks from another source port (it gave 0 picks)', () => {
    const { sim, w } = ws({ sourcePorts: 2, holdSource: true, maxHold: 100 });
    sim.createLoad({ dest: 'w', data: { need: { A: 1 } } }); // an order for A on its way
    w.orderPort.accept(sim.createLoad({ data: { need: { B: 1 } } }));
    w.sourcePort.accept(sim.createLoad({ data: { sku: 'A' } })); // nothing here needs A: held at the head of the port
    w.sourcePort.accept(sim.createLoad({ data: { sku: 'B' } }));
    sim.run(10);
    expect(sim.metrics.count('w.picks')).toBe(1);
    expect(sim.metrics.count('oo.consumed')).toBe(1);
    // B is done with and leaves; A stays held for its order.
    expect(sim.metrics.count('so.consumed')).toBe(1);
    expect(w.sourcePort.loads.map((l) => l.data.sku)).toEqual(['A']);
    expect(w.holding).toBe(true);
    sim.run(200);
    expect(w.holding).toBe(false); // maxHold ran out
    expect(sim.metrics.count('so.consumed')).toBe(2);
  });

  it('with one source port, holding still works as before', () => {
    const { sim, w } = ws({ holdSource: true, maxHold: 30 });
    const order = sim.createLoad({ dest: 'w', data: { need: { A: 1 } } });
    w.sourcePort.accept(sim.createLoad({ data: { sku: 'A' } }));
    sim.run(10);
    expect(w.holding).toBe(true);
    order.dest = null;
    w.orderPort.accept(order);
    sim.run(10);
    expect(sim.metrics.count('w.picks')).toBe(1);
    expect(w.holding).toBe(false);
  });

  it('a need quantity that is not a finite number throws when the order arrives (NaN completed it silently)', () => {
    for (const q of [Number.NaN, Infinity, '3']) {
      const { sim, w } = ws();
      expect(() => w.orderPort.accept(sim.createLoad({ data: { need: { A: q } } }))).toThrow(`"w": order load 1 has data.need.A = ${q === '3' ? '"3"' : String(q)}; each quantity must be a finite number of units`);
    }
    const { sim, w } = ws();
    expect(() => w.orderPort.accept(sim.createLoad({ data: { need: ['A'] } }))).toThrow('"w": order load 1 has data.need ["A"]; it must be an object of SKU → units');
  });

  it('a need is not checked when both picks and orderDone are your own', () => {
    const { sim, w } = ws({ picks: () => 1, orderDone: () => true });
    expect(() => w.orderPort.accept(sim.createLoad({ data: { need: { A: 'lots' } } }))).not.toThrow();
  });
});

describe('buffer', () => {
  it('holds up to capacity, passes loads on in order, and blocks its source when full', () => {
    const sim = new Simulation();
    const st = new Station(sim, { id: 'st', position: O, processTime: 10, output: new Sink(sim, { id: 'k' }) });
    const b = new Buffer(sim, { id: 'b', output: st, capacity: 3 });
    const order: number[] = [];
    sim.on('consumed' as never, () => {});
    new Source(sim, { id: 's', output: b, interval: 1, limit: 10 });
    sim.add({ step: () => void (b.length > 3 && order.push(b.length)) });
    sim.run(20);
    expect(order).toEqual([]); // never over capacity
    expect(b.length).toBe(3);
    expect(sim.metrics.count('s.blocked')).toBeGreaterThan(0);
    sim.run(200);
    expect(sim.metrics.count('k.consumed')).toBeGreaterThan(5);
  });

  it('rejects a bad capacity or output', () => {
    expect(() => new Buffer(new Simulation(), { id: 'b', output: {} as never })).toThrow('"b": output must be a node');
    expect(() => new Buffer(new Simulation(), { id: 'b', output: new Sink(new Simulation(), { id: 'k' }), capacity: 0 })).toThrow('"b": capacity must be a whole number, 1 or more (got 0)');
  });
});

describe('source and sink option keys', () => {
  it('a misspelt option warns, with a suggestion (it was silently ignored)', () => {
    const sim = new Simulation();
    const w = warnings(sim);
    const k = new Sink(sim, { id: 'k', postion: O } as never);
    new Source(sim, { id: 's', output: k, interval: 5, load: () => ({}), limt: 3 } as never);
    expect(w).toEqual([
      'Sink "k": unknown option "postion" is ignored (did you mean "position"?)',
      'Source "s": unknown option "load" is ignored',
      'Source "s": unknown option "limt" is ignored (did you mean "limit"?)',
    ]);
  });
  it('known options, and keys left undefined, raise nothing', () => {
    const sim = new Simulation();
    const w = warnings(sim);
    const k = new Sink(sim, { id: 'k', position: O, onConsume: undefined });
    new Source(sim, { id: 's', output: k, interval: 5, make: () => ({}), limit: 3, startAt: 0 });
    expect(w).toEqual([]);
  });
});

describe('every piece of equipment warns about option keys it does not know', () => {
  const s = () => {
    const sim = new Simulation();
    return { sim, w: warnings(sim), k: new Sink(sim, { id: 'k' }) };
  };
  const cases: [string, (sim: Simulation, k: Sink) => unknown, string][] = [
    ['Buffer', (sim, k) => new Buffer(sim, { id: 'x', output: k, capasity: 3 } as never), 'Buffer "x": unknown option "capasity" is ignored (did you mean "capacity"?)'],
    ['Station', (sim) => new Station(sim, { id: 'x', position: O, processTime: 1, proccessTime: 2 } as never), 'Station "x": unknown option "proccessTime" is ignored (did you mean "processTime"?)'],
    ['StorageAisle', (sim) => new StorageAisle(sim, { id: 'x', position: O, level: 4 } as never), 'StorageAisle "x": unknown option "level" is ignored (did you mean "levels"?)'],
    ['StorageAisle shuttle', (sim) => new StorageAisle(sim, { id: 'x', position: O, shuttle: { sped: 3 } } as never), 'StorageAisle "x" shuttle: unknown option "sped" is ignored (did you mean "speed"?)'],
    ['VerticalLift', (sim) => new VerticalLift(sim, { id: 'x', position: O, levels: [0, 2], transfertime: 2 } as never), 'VerticalLift "x": unknown option "transfertime" is ignored (did you mean "transferTime"?)'],
    ['VerticalLift carriage', (sim) => new VerticalLift(sim, { id: 'x', position: O, levels: [0, 2], carriage: { load: 2 } } as never), 'VerticalLift "x" carriage: unknown option "load" is ignored (did you mean "loads"?)'],
    ['Crew', (sim) => new Crew(sim, { id: 'x', home: O, sise: 2 } as never), 'Crew "x": unknown option "sise" is ignored (did you mean "size"?)'],
    ['Palletizer', (sim) => new Palletizer(sim, { id: 'x', position: O, perlayer: 4 } as never), 'Palletizer "x": unknown option "perlayer" is ignored (did you mean "perLayer"?)'],
    ['Depalletizer', (sim) => new Depalletizer(sim, { id: 'x', position: O, cses: 4 } as never), 'Depalletizer "x": unknown option "cses" is ignored (did you mean "cases"?)'],
    ['Workstation', (sim) => new Workstation(sim, { id: 'x', position: O, pickTim: 2 } as never), 'Workstation "x": unknown option "pickTim" is ignored (did you mean "pickTime"?)'],
    ['LoopSorter', (sim) => new LoopSorter(sim, { id: 'x', path: Path.from(O, 0).straight(10).arc(2, 180).straight(10).arc(2, 180).build(), maxlaps: 2 } as never), 'LoopSorter "x": unknown option "maxlaps" is ignored (did you mean "maxLaps"?)'],
    ['Fleet', (sim) => new Fleet(sim, { id: 'x', ...corridor(3), vehicles: 1, trafic: 'pibt' } as never), 'Fleet "x": unknown option "trafic" is ignored (did you mean "traffic"?)'],
    ['Fleet carry', (sim) => new Fleet(sim, { id: 'x', ...corridor(3), vehicles: 1, carry: { ahaed: 1 } } as never), 'Fleet "x" carry: unknown option "ahaed" is ignored (did you mean "ahead"?)'],
    ['fleet pickup', (sim) => new Fleet(sim, { id: 'x', ...corridor(3), vehicles: 1 }).addPickup({ id: 'p', at: 'w0', capcity: 2 } as never), 'Fleet "x" pickup "p": unknown option "capcity" is ignored (did you mean "capacity"?)'],
    ['fleet drop-off', (sim, k) => new Fleet(sim, { id: 'x', ...corridor(3), vehicles: 1 }).addDropoff({ id: 'd', at: 'w2', output: k, plcae: [0, 0] } as never), 'Fleet "x" drop-off "d": unknown option "plcae" is ignored (did you mean "place"?)'],
  ];
  for (const [name, make, message] of cases) {
    it(`${name}: a misspelt option warns, with a suggestion`, () => {
      const { sim, w, k } = s();
      make(sim, k);
      expect(w).toEqual([message]);
    });
  }

  it('sorter inducts and chutes too, and an induct needs an id', () => {
    const { sim, w, k } = s();
    const so = new LoopSorter(sim, { id: 'x', path: Path.from(O, 0).straight(10).arc(2, 180).straight(10).arc(2, 180).build() });
    so.addInduct({ id: 'in', at: 1, capasity: 2 } as never);
    so.addChute({ at: 5, node: k, rejct: true } as never);
    expect(w).toEqual([
      'LoopSorter "x" induct "in": unknown option "capasity" is ignored (did you mean "capacity"?)',
      'LoopSorter "x" chute at 5 m: unknown option "rejct" is ignored (did you mean "reject"?)',
    ]);
    expect(() => so.addInduct({ at: 2 } as never)).toThrow('LoopSorter "x" induct: id must be a non-empty string (got nothing)');
  });

  it('every documented option builds without a warning (the known-key lists match the option types)', async () => {
    // Each warnUnknownKeys list must name exactly the fields of its options interface, so a new option can't be forgotten.
    // Imported by name at run time: the project's type check has no Node types (as in agent-harness.test.ts).
    const fsName = 'node:fs';
    const { readFileSync } = (await import(fsName)) as { readFileSync: (u: URL, e: 'utf8') => string };
    const src = (f: string) => readFileSync(new URL(`../src/core/equipment/${f}.ts`, import.meta.url), 'utf8');
    const fields = (f: string, iface: string) => {
      const body = new RegExp(`export interface ${iface}\\b[^{]*\\{\\n([\\s\\S]*?)\\n\\}`).exec(src(f))![1]!;
      return [...body.matchAll(/^ {2}(\w+)\??:/gm)].map((m) => m[1]).sort();
    };
    const listed = (f: string, owner: string) => {
      const m = new RegExp(`warnUnknownKeys\\([^,]+, \`${owner}[^\`]*\`, [^,]+, \\[([^\\]]*)\\]\\)`).exec(src(f));
      return [...m![1]!.matchAll(/'(\w+)'/g)].map((x) => x[1]).sort();
    };
    const table: [string, string, string][] = [
      ['buffer', 'BufferOptions', 'Buffer "'],
      ['crew', 'CrewOptions', 'Crew "'],
      ['dock', 'TruckDockOptions', 'TruckDock "'],
      ['fleet', 'FleetOptions', 'Fleet "\\$\\{opts.id\\}"$'],
      ['fleet', 'PickupOptions', 'Fleet "\\$\\{this.id\\}" pickup'],
      ['fleet', 'DropoffOptions', 'Fleet "\\$\\{this.id\\}" drop-off'],
      ['lift', 'VerticalLiftOptions', 'VerticalLift "\\$\\{opts.id\\}"$'],
      ['palletizer', 'PalletizerOptions', 'Palletizer "'],
      ['palletizer', 'DepalletizerOptions', 'Depalletizer "'],
      ['sink', 'SinkOptions', 'Sink "'],
      ['source', 'SourceOptions', 'Source "'],
      ['sorter', 'LoopSorterOptions', 'LoopSorter "\\$\\{opts.id\\}"$'],
      ['sorter', 'InductOptions', 'LoopSorter "\\$\\{this.id\\}" induct'],
      ['sorter', 'ChuteOptions', 'LoopSorter "\\$\\{this.id\\}" chute'],
      ['station', 'StationOptions', 'Station "'],
      ['storage', 'StorageAisleOptions', 'StorageAisle "\\$\\{opts.id\\}"$'],
      ['workstation', 'WorkstationOptions', 'Workstation "'],
    ];
    for (const [f, iface, owner] of table) expect(listed(f, owner.replace(/\$$/, '`').replace(/`$/, '')), `${f}: ${iface}`).toEqual(fields(f, iface));
  });
});
