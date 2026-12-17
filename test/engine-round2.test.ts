// Core engine and equipment: bugs and input checks found by the second independent review.
// Every test here failed before its fix.
import { describe, expect, it, vi } from 'vitest';
import { runYielding } from './helpers/yielding.js';
import {
  Buffer,
  CollisionWorld,
  Crew,
  Depalletizer,
  Fleet,
  KpiRecorder,
  LoopSorter,
  Metrics,
  Monitor,
  Palletizer,
  Path,
  ProximityMonitor,
  RateProfile,
  Rng,
  ShiftingBottleneck,
  Simulation,
  Sink,
  SkuSampler,
  Source,
  Station,
  StorageAisle,
  Timeline,
  TruckDock,
  VerticalLift,
  Workstation,
  box,
  cylinder,
  failures,
  sample,
  vec3,
} from '../src/core/index.js';
import { OrderStream } from '../src/core/demand.js';
import type { Dist } from '../src/core/dist.js';

const O = vec3(0, 0, 0);
const line = (a: number, b: number) => Path.line(vec3(a, 0, 0), vec3(b, 0, 0));
/** Simulations that collect warnings instead of printing them. */
const quiet = (opts?: ConstructorParameters<typeof Simulation>[0]) => {
  const sim = new Simulation(opts);
  sim.on('warning', () => {});
  return sim;
};

describe('monitor created after time 0', () => {
  /** A station that is busy 10 s of every 40 s (25%). */
  const build = () => {
    const sim = new Simulation();
    const k = new Sink(sim, { id: 'k' });
    const st = new Station(sim, { id: 'st', position: O, processTime: 10, output: k });
    new Source(sim, { id: 'src', output: st, interval: 40 });
    return sim;
  };

  it('measures utilisation from its creation, not from time 0', () => {
    const sim = build();
    sim.run(1000);
    const m = new Monitor(sim, { every: 40, window: 300 });
    sim.run(40.02);
    // Busy time before the monitor existed used to count as if it all happened in the first sample (→ 1).
    expect(m.heat('utilisation').get('st')).toBeCloseTo(0.25, 2);
  });

  it('agrees with a monitor that ran from the start once both have settled', () => {
    const early = build();
    const a = new Monitor(early, { every: 5, window: 300 });
    early.run(4000);
    const late = build();
    late.run(2000);
    const b = new Monitor(late, { every: 5, window: 300 });
    late.run(2000);
    expect(b.heat('utilisation').get('st')!).toBeCloseTo(a.heat('utilisation').get('st')!, 1);
  });
});

describe('fleet lockups with reserve traffic', () => {
  const grid = (n: number, m: number, step = 3) => {
    const waypoints: Record<string, ReturnType<typeof vec3>> = {};
    const lanes: [string, string][] = [];
    for (let i = 0; i < n; i++)
      for (let j = 0; j < m; j++) {
        waypoints[`w${i}${j}`] = vec3(i * step, 0, j * step);
        if (i) lanes.push([`w${i - 1}${j}`, `w${i}${j}`]);
        if (j) lanes.push([`w${i}${j - 1}`, `w${i}${j}`]);
      }
    return { waypoints, lanes };
  };
  const dense = (traffic: 'reserve' | 'pibt', vehicles = 20, untangleAfter?: number) => {
    const sim = new Simulation({ seed: 1 });
    const warnings: string[] = [];
    sim.on('warning', (w) => warnings.push(w.message));
    const f = new Fleet(sim, { id: 'amr', ...grid(8, 6), vehicles, traffic, speed: 1.5, handlingTime: 2, untangleAfter });
    const p1 = f.addPickup({ id: 'in1', at: 'w00' });
    const p2 = f.addPickup({ id: 'in2', at: 'w05' });
    f.addDropoff({ id: 'o1', at: 'w75', output: new Sink(sim, { id: 'a' }) });
    f.addDropoff({ id: 'o2', at: 'w70', output: new Sink(sim, { id: 'b' }) });
    for (const [id, p] of [['s1', p1], ['s2', p2]] as const)
      new Source(sim, { id, output: p, interval: (_s, r) => r.exp(10), make: (_s, _i, r) => ({ dest: r.next() < 0.5 ? 'a' : 'b' }) });
    const delivered = () => sim.metrics.count('a.consumed') + sim.metrics.count('b.consumed');
    return { sim, f, warnings, delivered };
  };

  it('detects a lockup, warns, and untangles it instead of stopping for good', async () => {
    // With untangleAfter off, as it was by default up to 1.0.0-rc.8: on a grid it now settles standoffs before they get this far.
    const { sim, warnings, delivered } = dense('reserve', 20, Infinity);
    await runYielding(sim, 1800); // sim.run, letting the test worker answer as it runs
    // 20 vehicles on an 8 × 6 grid used to deliver nothing at all, with no sign why.
    expect(sim.metrics.count('amr.deadlocks')).toBeGreaterThan(0);
    expect(warnings.some((w) => w.includes('"amr": vehicles locked up') && w.includes('pibt'))).toBe(true);
    const before = delivered();
    expect(before).toBeGreaterThan(20);
    await runYielding(sim, 1800);
    expect(delivered() - before).toBeGreaterThan(20);
  }, 60_000);

  it('does not lock up with the default untangleAfter, and delivers far more', async () => {
    const [off, on] = [dense('reserve', 20, Infinity), dense('reserve')];
    await runYielding(off.sim, 1800);
    await runYielding(on.sim, 1800);
    expect(on.sim.metrics.count('amr.deadlocks')).toBe(0);
    expect(on.delivered()).toBeGreaterThan(1.5 * off.delivered());
  }, 60_000);

  it('counts nothing on a fleet that keeps moving, or while a vehicle is down', async () => {
    const ok = dense('pibt');
    await runYielding(ok.sim, 1200);
    expect(ok.sim.metrics.count('amr.deadlocks')).toBe(0);
    const { sim, f } = dense('reserve', 4);
    await runYielding(sim, 60);
    failures(sim).set('amr/vehicle/0', true);
    await runYielding(sim, 1200);
    expect(f.vehicles[0]!.down).toBe(true);
    expect(sim.metrics.count('amr.deadlocks')).toBe(0);
  }, 60_000);

  it('checks deadlockAfter', () => {
    expect(() => new Fleet(new Simulation(), { id: 'f', ...grid(2, 2), vehicles: 1, deadlockAfter: 0 })).toThrow(/"f": deadlockAfter/);
  });
});

describe('routing when down is set directly', () => {
  for (const how of ['direct', 'failures'] as const)
    it(`re-plans cached routes (${how})`, () => {
      const sim = new Simulation();
      const k = new Sink(sim, { id: 'k' });
      const a = sim.track({ id: 'a', path: line(0, 2) });
      const b1 = sim.track({ id: 'b1', path: line(2, 4) });
      const x = sim.track({ id: 'x', path: line(4, 6) });
      const b2 = sim.track({ id: 'b2', path: line(2, 8) });
      const c = sim.track({ id: 'c', path: line(8, 9) });
      a.connect(b1, b2);
      b1.connect(x);
      x.connect(k);
      b2.connect(c);
      c.connect(k);
      expect(sim.route(a, sim.createLoad({ dest: 'k' }))?.id).toBe('b1'); // fills the route cache
      if (how === 'direct') x.down = true;
      else failures(sim).set('x', true);
      expect(sim.route(a, sim.createLoad({ dest: 'k' }))?.id).toBe('b2');
      x.down = false;
      expect(sim.route(a, sim.createLoad({ dest: 'k' }))?.id).toBe('b1');
    });

  it('also for other equipment further down the line', () => {
    const sim = new Simulation();
    const k = new Sink(sim, { id: 'k' });
    const st = new Buffer(sim, { id: 'st', output: k });
    const a = sim.track({ id: 'a', path: line(0, 2) });
    const b1 = sim.track({ id: 'b1', path: line(2, 4) }).connect(st);
    const b2 = sim.track({ id: 'b2', path: line(2, 6) });
    b2.connect(sim.track({ id: 'c', path: line(6, 7) }).connect(k));
    a.connect(b1, b2);
    expect(sim.route(a, sim.createLoad({ dest: 'k' }))?.id).toBe('b1');
    st.down = true;
    expect(sim.route(a, sim.createLoad({ dest: 'k' }))?.id).toBe('b2');
  });
});

describe('simulation clock and seed', () => {
  it('rejects seeds that are not whole numbers', () => {
    for (const seed of [Number.NaN, 1.5, 'abc' as unknown as number, Infinity]) expect(() => new Simulation({ seed })).toThrow(/seed must be a whole number/);
    // Negative and large seeds are fine (used modulo 2^32).
    expect(new Simulation({ seed: -1 }).rng.next()).toBe(new Simulation({ seed: 2 ** 32 - 1 }).rng.next());
    expect(() => new Rng(0.5)).toThrow(/Rng: seed/);
  });

  it('run, advanceTo, schedule and at check their arguments', () => {
    const sim = new Simulation();
    expect(() => sim.run(Number.NaN)).toThrow(/run: duration/);
    expect(() => sim.run(-5)).toThrow(/run: duration/);
    expect(() => sim.run(Infinity)).toThrow(/run: duration/);
    expect(() => sim.advanceTo(Number.NaN)).toThrow(/advanceTo: time/);
    expect(() => sim.advanceTo(Infinity)).toThrow(/finite maxSteps/);
    expect(() => sim.advanceTo(10, Number.NaN)).toThrow(/maxSteps/);
    expect(sim.advanceTo(Infinity, 10)).toBe(10);
    expect(() => sim.schedule(1, 42 as unknown as () => void)).toThrow(/schedule: fn must be a function/);
    expect(() => sim.at(1, undefined as unknown as () => void)).toThrow(/at: fn must be a function/);
  });

  it('Timeline.seek and checkpoint options are checked', () => {
    const tl = new Timeline(() => {});
    expect(() => tl.seek(Number.NaN)).toThrow(/Timeline.seek/);
    expect(() => tl.seek(Infinity)).toThrow(/Timeline.seek/);
    expect(() => new Timeline(() => {}, { checkpoints: { every: Number.NaN } })).toThrow(/checkpoints.every/);
    expect(() => new Timeline(() => {}, { checkpoints: { every: 10, keep: 1.5 } })).toThrow(/checkpoints.keep/);
  });

  it('duplicate ids are refused across sources and nodes, in either order', () => {
    const sim = new Simulation();
    const k = new Sink(sim, { id: 'k' });
    expect(() => new Source(sim, { id: 'k', output: k, interval: 1 })).toThrow(/Duplicate node id "k"/);
    new Source(sim, { id: 'src', output: k, interval: 1 });
    expect(() => new Sink(sim, { id: 'src' })).toThrow(/Duplicate node id "src"/);
    expect(() => new Source(sim, { id: 'src', output: k, interval: 1 })).toThrow(/Duplicate node id "src"/);
  });
});

describe('random numbers and demand', () => {
  it('Rng.int needs whole numbers; exp and range need finite ones', () => {
    const r = new Rng(7);
    expect(() => r.int(1.5, 2.2)).toThrow(/whole numbers/);
    expect(r.int(1, 3)).toBeGreaterThanOrEqual(1);
    expect(() => r.exp(-1)).toThrow(/Rng.exp/);
    expect(() => r.range(Number.NaN, 1)).toThrow(/Rng.range/);
  });

  it('sample() rejects invalid distributions instead of returning nonsense', () => {
    const r = new Rng(1);
    expect(() => sample({ exp: -1 }, r)).toThrow(/exp must be a non-negative/);
    expect(() => sample({ lognormal: [0, 1] }, r)).toThrow(/lognormal/);
    expect(() => sample({ uniform: [5, 1] }, r)).toThrow(/uniform/);
    expect(() => sample({ foo: 1 } as unknown as Dist, r)).toThrow(/unknown distribution "foo"/);
    expect(() => sample(-1, r)).toThrow(/non-negative/);
    expect(sample({ uniform: [1, 2] }, r)).toBeGreaterThanOrEqual(1);
  });

  it('RateProfile hours must lie within the period', () => {
    expect(() => new RateProfile([[0, 10], [30, 100]])).toThrow(/hour 30 is outside the period/);
    expect(() => new RateProfile([[-1, 10]])).toThrow(/outside the period/);
    // A point at the end of the period closes the day.
    expect(new RateProfile([[0, 0], [12, 100], [24, 0]]).rateAt(18 * 3600)).toBeCloseTo(50);
  });

  it('SkuSampler checks count and zipf', () => {
    for (const count of [Number.NaN, 0, -5, 2.5]) expect(() => new SkuSampler({ count })).toThrow(/count must be a whole number/);
    expect(() => new SkuSampler({ count: 5, zipf: Number.NaN })).toThrow(/zipf/);
  });

  it('OrderStream checks lines, limit, skus and onOrder', () => {
    const sim = new Simulation();
    const base = { rate: 3600, skus: { count: 5 }, onOrder: () => {} };
    expect(() => new OrderStream(sim, { ...base, lines: { exp: -3 } })).toThrow(/OrderStream "orders": lines exp/);
    expect(() => new OrderStream(sim, { ...base, limit: 2.5 })).toThrow(/limit must be a whole number/);
    expect(() => new OrderStream(sim, { ...base, skus: undefined as never })).toThrow(/skus is required/);
    expect(() => new OrderStream(sim, { ...base, onOrder: undefined as never })).toThrow(/onOrder must be a function/);
  });

  it('a dock draws truck arrivals from its own stream when streams are separate', () => {
    const arrivals = (extraDraws: number) => {
      const sim = new Simulation({ seed: 3, streams: 'separate' });
      new TruckDock(sim, { id: 'd', position: O, mode: 'outbound', interval: { exp: 600 } });
      // Something else drawing from sim.rng must not shift the trucks.
      for (let i = 0; i < extraDraws; i++) sim.rng.next();
      const counts: number[] = [];
      for (let h = 0; h < 24; h++) {
        sim.run(1800);
        counts.push(sim.metrics.count('d.arrivals'));
      }
      return counts;
    };
    expect(arrivals(5)).toEqual(arrivals(0));
  });
});

describe('tracks and routing', () => {
  it('checks policy, style, supports, path and connect arguments', () => {
    const sim = new Simulation();
    expect(() => sim.track({ id: 'x', path: line(0, 1), policy: 'recirc' as never })).toThrow(/"x": policy must be one of "wait", "recirculate"/);
    expect(() => sim.track({ id: 'y', path: line(0, 1), style: 'chain' as never })).toThrow(/"y": style/);
    expect(() => sim.track({ id: 'z', path: line(0, 1), supports: 'pillars' as never })).toThrow(/"z": supports/);
    expect(() => sim.track({ id: 'w' } as never)).toThrow(/Track "w": path is required/);
    const t = sim.track({ id: 't', path: line(0, 1) });
    expect(() => t.connect(undefined as never)).toThrow(/Track "t": connect argument 1 is not a node/);
  });

  it('a router chooses the exit, may hold a load with null, and must return one of the exits', () => {
    const sim = new Simulation();
    const k1 = new Sink(sim, { id: 'k1' });
    const k2 = new Sink(sim, { id: 'k2' });
    let open = false;
    const t = sim.track({ id: 't', path: line(0, 1), router: (load, track) => (open ? (track.exits[load.id % 2] ?? null) : null) });
    t.connect(k1, k2);
    new Source(sim, { id: 'src', output: t, interval: 2, limit: 4 });
    sim.run(20);
    expect(sim.metrics.count('k1.consumed') + sim.metrics.count('k2.consumed')).toBe(0); // held at the end
    open = true;
    sim.run(20);
    expect([sim.metrics.count('k1.consumed'), sim.metrics.count('k2.consumed')]).toEqual([2, 2]);

    const s2 = new Simulation();
    const other = new Sink(s2, { id: 'other' });
    const u = s2.track({ id: 'u', path: line(0, 1), router: () => other });
    u.connect(new Sink(s2, { id: 'k' }));
    new Source(s2, { id: 'src', output: u, interval: 5, limit: 1 });
    expect(() => s2.run(10)).toThrow(/Track "u": its router returned "other" for load 1; it must return one of the track's exits/);
  });

  it('warns once about a destination that names no node', () => {
    const sim = new Simulation();
    const seen: string[] = [];
    sim.on('warning', (w) => seen.push(w.message));
    const a = sim.track({ id: 'a', path: line(0, 2) });
    a.connect(new Sink(sim, { id: 'k1' }), new Sink(sim, { id: 'k2' }));
    for (let i = 0; i < 3; i++) a.accept(sim.createLoad({ dest: 'k2x' }));
    sim.run(20);
    expect(seen).toEqual(['a load\'s destination "k2x" is not the id of any node, so it can\'t be routed there (a typo?)']);
    expect(sim.warnings).toEqual(seen);
    // Without a listener it goes to the console.
    const spy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const s2 = new Simulation();
    const b = s2.track({ id: 'b', path: line(0, 2) });
    b.connect(new Sink(s2, { id: 'k1' }), new Sink(s2, { id: 'k2' }));
    b.accept(s2.createLoad({ dest: 'nope' }));
    s2.run(10);
    expect(spy).toHaveBeenCalledWith(expect.stringContaining('"nope"'));
    spy.mockRestore();
  });
});

describe('metrics, bottlenecks and KPIs', () => {
  it('ratePerHour leaves out events after now; inc and mark refuse bad counts', () => {
    const m = new Metrics();
    m.mark('x', 100);
    m.mark('x', 200);
    expect(m.ratePerHour('x', 50, 50)).toBe(0);
    expect(m.ratePerHour('x', 150, 100)).toBe(36);
    expect(() => m.ratePerHour('x', 150, Number.NaN)).toThrow(/window/);
    expect(() => m.inc('x', Number.NaN)).toThrow(/metrics.inc\("x"\)/);
    expect(() => m.mark('x', 1, -1)).toThrow(/metrics.mark\("x"\)/);
    expect(m.count('x')).toBe(2);
  });

  it('ShiftingBottleneck measures its first interval and checks active and include', () => {
    const sim = new Simulation();
    const k = new Sink(sim, { id: 'k' });
    const st = new Station(sim, { id: 'st', position: O, processTime: 10, output: k });
    new Source(sim, { id: 'src', output: st, interval: 40 });
    const bn = new ShiftingBottleneck(sim, { interval: 60 });
    sim.run(600);
    expect(bn.measuredTime).toBeCloseTo(600 - bn.since, 6);
    expect(() => new ShiftingBottleneck(sim, { active: Number.NaN })).toThrow(/active must be a share/);
    expect(() => new ShiftingBottleneck(sim, { active: 1.5 })).toThrow(/active must be a share/);
    expect(() => new ShiftingBottleneck(sim, { include: 'st' as never })).toThrow(/include must be a function/);
  });

  it('KpiRecorder refuses a KPI named "t" and duplicate names', () => {
    const sim = new Simulation();
    expect(() => new KpiRecorder(sim, [{ name: 't', value: () => 1 }])).toThrow(/can't be named "t"/);
    expect(() => new KpiRecorder(sim, [{ name: 'a', value: () => 1 }, { name: 'a', value: () => 2 }])).toThrow(/two KPIs are named "a"/);
    expect(() => new KpiRecorder(sim, [{ name: 'b' } as never])).toThrow(/needs a value function/);
  });
});

describe('failures', () => {
  it('set() needs a boolean, so "false" is not taken as a failure', () => {
    const sim = new Simulation();
    new Sink(sim, { id: 'k' });
    expect(() => failures(sim).set('k', 'false' as never)).toThrow(/down must be true or false/);
    expect(failures(sim).isDown('k')).toBe(false);
  });

  it('a window scheduled in the past warns and still ends on time', () => {
    const sim = quiet();
    new Sink(sim, { id: 'k' });
    sim.run(100);
    failures(sim).schedule('k', 50, 100);
    expect(sim.warnings[0]).toMatch(/Failures.schedule\("k"\): at 50 s is already past/);
    sim.run(100);
    expect(failures(sim).downtime('k')).toBeCloseTo(50, 1);
  });
});

describe('collision and proximity', () => {
  it('a body needs x, y and z, and shapes need sizes ≥ 0', () => {
    const w = new CollisionWorld();
    expect(() => w.add('a', box(1, 1, 1), {} as never)).toThrow(/placement x must be a finite number, got undefined/);
    expect(() => w.add('a', box(1, 1, 1), { x: 0, z: 0 } as never)).toThrow(/placement y/);
    expect(() => box(-1, 1, 1)).toThrow(/box: length/);
    expect(() => cylinder(1, Number.NaN)).toThrow(/cylinder: height/);
  });

  it('refuses a body so big the broadphase grid would take forever, with a way out', () => {
    expect(() => new CollisionWorld().add('a', box(4000, 4000, 1), { x: 0, y: 0, z: 0 })).toThrow(/covers \d+ grid cells .* use a bigger cell/);
    expect(new CollisionWorld({ cell: 20 }).add('a', box(4000, 4000, 1), { x: 0, y: 0, z: 0 }).size).toBe(1);
  });

  it('ProximityMonitor checks laneWidth and its lists', () => {
    expect(() => new ProximityMonitor(new Simulation(), { crews: [], fleets: [], laneWidth: Number.NaN })).toThrow(/laneWidth/);
    expect(() => new ProximityMonitor(new Simulation(), {} as never)).toThrow(/crews must be a list/);
  });
});

describe('equipment inputs', () => {
  it('station: position and processTime are required; counts are whole; returned times are checked', () => {
    const sim = new Simulation();
    expect(() => new Station(sim, { id: 'a', processTime: 1 } as never)).toThrow(/"a": position .* required/);
    expect(() => new Station(sim, { id: 'b', position: O } as never)).toThrow(/"b": processTime is required/);
    expect(() => new Station(sim, { id: 'c', position: O, processTime: '5' as never })).toThrow(/"c": processTime is required/);
    expect(() => new Station(sim, { id: 'd', position: O, processTime: 1, capacity: 2.5 })).toThrow(/"d": capacity must be a whole number/);
    expect(() => new Station(sim, { id: 'e', position: O, processTime: 1, capacity: Infinity })).toThrow(/"e": capacity/);
    expect(() => new Station(sim, { id: 'f', position: O, processTime: 1, yaw: Number.NaN })).toThrow(/"f": yaw/);
    expect(() => new Station(sim, { id: 'g', position: O, processTime: 1, operator: 'robot' as never })).toThrow(/"g": operator must be one of "human", "none"/);
    const st = new Station(sim, { id: 'h', position: O, processTime: () => Number.NaN });
    expect(() => st.accept(sim.createLoad())).toThrow(/"h": processTime must be a finite number of seconds, 0 or more \(got NaN \(returned for load \d+\)\)/);
  });

  it('source and buffer: output is required; limit is whole; an interval function must not go negative', () => {
    const sim = new Simulation();
    const k = new Sink(sim, { id: 'k' });
    expect(() => new Source(sim, { id: 's1', interval: 1 } as never)).toThrow(/"s1": output must be a node \(it is required\)/);
    expect(() => new Source(sim, { id: 's2', output: k, interval: 1, limit: 2.5 })).toThrow(/"s2": limit must be a whole number/);
    expect(() => new Buffer(sim, { id: 'b' } as never)).toThrow(/"b": output must be a node/);
    expect(() => new Buffer(sim, { id: 'b2', output: k, capacity: 1.5 })).toThrow(/"b2": capacity/);
    new Source(sim, { id: 's3', output: k, interval: () => -5 });
    expect(() => sim.run(1)).toThrow(/Source "s3": interval must be a number of seconds, 0 or more, got -5/);
  });

  it('workstation: whole port counts, a known operator, and a checked pick time', () => {
    const sim = new Simulation();
    expect(() => new Workstation(sim, { id: 'w1', position: O, orderPorts: 1.5 })).toThrow(/"w1": orderPorts must be a whole number/);
    expect(() => new Workstation(sim, { id: 'w2', position: O, operator: 'alien' as never })).toThrow(/"w2": operator/);
    const ws = new Workstation(sim, { id: 'w3', position: O, pickTime: () => Number.NaN, orderOutput: new Sink(sim, { id: 'o' }), sourceOutput: new Sink(sim, { id: 'so' }) });
    ws.orderPort.accept(sim.createLoad({ data: { need: { A: 1 } } }));
    expect(() => ws.sourcePort.accept(sim.createLoad({ data: { sku: 'A' } }))).toThrow(/"w3": pickTime must be a finite number .*returned for source load 2, order load 1/);
  });

  it('storage fill: a whole number; more than fits warns', () => {
    const sim = quiet();
    const a = new StorageAisle(sim, { id: 'a', position: O, levels: 3, bays: 5, output: new Sink(sim, { id: 'out' }) });
    expect(() => a.fill(-1)).toThrow(/"a": fill count must be a whole number/);
    expect(() => a.fill(2.5)).toThrow(/"a": fill count/);
    expect(a.fill(1000)).toHaveLength(30);
    expect(sim.warnings).toEqual(['"a": fill(1000) asks for more loads than the 30 free slots (of 30); it stores 30']);
  });

  it('lift: levels required and distinct; carriage loads 1–3 whole; setOutput in range', () => {
    const sim = new Simulation();
    expect(() => new VerticalLift(sim, { id: 'l1', position: O } as never)).toThrow(/VerticalLift "l1" needs levels/);
    expect(() => new VerticalLift(sim, { id: 'l2', position: O, levels: [5, 1, 5] })).toThrow(/"l2": levels\[2\] and levels\[0\] are both at 5 m/);
    for (const loads of [0, 2.5, 4]) expect(() => new VerticalLift(new Simulation(), { id: 'l', position: O, levels: [0, 4], carriage: { loads } })).toThrow(/"l": carriage.loads must be a whole number from 1 to 3/);
    const l = new VerticalLift(sim, { id: 'l3', position: O, levels: [0, 4] });
    expect(() => l.setOutput(9, new Sink(sim, { id: 'k' }))).toThrow(/"l3" has levels 0–1; setOutput got 9/);
  });

  it('fleet: kind and traffic typos, pickup capacity, drop-off output and self-loop lanes', () => {
    const wp = { waypoints: { a: vec3(0, 0, 0), b: vec3(3, 0, 0) }, lanes: [['a', 'b']] as [string, string][] };
    expect(() => new Fleet(new Simulation(), { id: 'f', ...wp, vehicles: 1, kind: 'drone' as never })).toThrow(/"f": kind must be one of "amr", "agv", "forklift"/);
    expect(() => new Fleet(new Simulation(), { id: 'f', ...wp, vehicles: 1, traffic: 'magic' as never })).toThrow(/"f": traffic must be one of "reserve", "pibt"/);
    expect(() => new Fleet(new Simulation(), { id: 'f', ...wp, lanes: [['a', 'a']], vehicles: 1 })).toThrow(/a lane goes from waypoint "a" to itself/);
    const sim = new Simulation();
    const f = new Fleet(sim, { id: 'f', ...wp, vehicles: 1 });
    expect(() => f.addPickup({ id: 'p', at: 'a', capacity: 0 })).toThrow(/"p": capacity must be a whole number/);
    expect(() => f.addDropoff({ id: 'd', at: 'b' } as never)).toThrow(/"d": output must be a node/);
  });

  it('crew: whole size, home and route checked, shifts checked, task errors name the crew', () => {
    const sim = new Simulation();
    expect(() => new Crew(sim, { id: 'c1', home: O, size: 2.5 })).toThrow(/"c1": size must be a whole number/);
    expect(() => new Crew(sim, { id: 'c2' } as never)).toThrow(/"c2": home .* required/);
    expect(() => new Crew(sim, { id: 'c3', home: O, route: 'diagonal' as never })).toThrow(/"c3": route/);
    expect(() => new Crew(sim, { id: 'c4', home: O, shifts: [[Number.NaN, 4]] })).toThrow(/"c4": shifts\[0\]/);
    const c = new Crew(sim, { id: 'c5', home: O });
    expect(() => c.request({ at: vec3(1, 0, 1), work: Number.NaN, from: 'pick1' })).toThrow(/"c5": work of a task from "pick1" must be a finite number/);
    expect(() => c.request({ at: vec3(Number.NaN, 0, 1), work: 1 })).toThrow(/"c5": a task: at must be a point/);
    c.request({ at: vec3(1, 0, 1), work: () => -1, from: 'st' });
    expect(() => sim.run(10)).toThrow(/"c5": work of a task from "st" must be .* \(got -1 \(returned by its work function\)\)/);
  });

  it('sorter: chutes need a node, style is checked, carriers must not overlap', () => {
    const oval = () => Path.from(vec3(0, 0.8, 0)).straight(10).arc(2, 180).straight(10).arc(2, 180).build();
    const sim = new Simulation();
    const so = new LoopSorter(sim, { id: 'so', path: oval() });
    expect(() => so.addChute({ at: 3 } as never)).toThrow(/"so": chute at 3 m: node must be a node/);
    expect(() => new LoopSorter(new Simulation(), { id: 's2', path: oval(), style: 'bomb-bay' as never })).toThrow(/"s2": style/);
    expect(() => new LoopSorter(new Simulation(), { id: 's3', path: oval(), carriers: 500 })).toThrow(/"s3": 500 carriers on a 32.6 m loop are 6.5 cm apart/);
    expect(() => so.addInduct({ id: 'in', at: 1, capacity: 1.5 })).toThrow(/"in": capacity/);
  });

  it('palletizer and depalletizer: whole counts, and data.cases must be a list or a count', () => {
    const sim = new Simulation();
    const k = new Sink(sim, { id: 'k' });
    expect(() => new Palletizer(sim, { id: 'p1', position: O, perLayer: 2.5, output: k })).toThrow(/"p1": perLayer must be a whole number/);
    expect(() => new Palletizer(sim, { id: 'p2', position: O, layers: 0.5, output: k })).toThrow(/"p2": layers must be a whole number/);
    expect(() => new Depalletizer(sim, { id: 'd1', position: O, cases: 2.5, output: k })).toThrow(/"d1": cases must be a whole number/);
    const d = new Depalletizer(sim, { id: 'd2', position: O, output: k, cycleTime: 1 });
    expect(() => d.accept(sim.createLoad({ kind: 'pallet', length: 1.2, width: 0.8, height: 1, data: { cases: 'many' } }))).toThrow(/"d2": pallet load \d+ has data.cases "many"/);
    d.accept(sim.createLoad({ kind: 'pallet', length: 1.2, width: 0.8, height: 1, data: { cases: 3 } }));
    sim.run(20);
    expect(sim.metrics.count('d2.cases')).toBe(3);
  });

  it('dock: a Dist interval is checked when built; an inbound dock with no output warns', () => {
    const sim = quiet();
    expect(() => new TruckDock(sim, { id: 'd1', position: O, mode: 'inbound', interval: { exp: -5 } })).toThrow(/"d1": interval exp must be a non-negative/);
    expect(() => new TruckDock(sim, { id: 'd2', position: O, mode: 'inbound', interval: { foo: 5 } as never })).toThrow(/"d2": interval unknown distribution "foo"/);
    new TruckDock(sim, { id: 'd3', position: O, mode: 'inbound', interval: 600, capacity: 4 });
    sim.run(3600);
    expect(sim.metrics.count('d3.loads')).toBeGreaterThan(0);
    expect(sim.warnings).toContain('"d3": an inbound dock with no output removes the loads it unloads; set its output');
  });
});
