import { describe, expect, it } from 'vitest';
import { pacer } from './helpers/yielding.js';
import {
  CollisionWorld,
  type Crew,
  type Fleet,
  KpiRecorder,
  Load,
  Metrics,
  Path,
  ProximityMonitor,
  RateProfile,
  Rng,
  ShiftingBottleneck,
  Simulation,
  Sink,
  Source,
  Stat,
  Station,
  Timeline,
  box,
  checkDist,
  cylinder,
  failures,
  monitor,
  obbOf,
  overlap,
  pointInObb,
  summary,
  vec3,
} from '../src/core/index.js';
import { OrderStream } from '../src/core/demand.js';

// ---------------------------------------------------------------- clock and events

describe('clock and events', () => {
  it('schedule and at reject non-finite times instead of corrupting the queue', () => {
    const sim = new Simulation();
    const order: number[] = [];
    sim.schedule(5, () => order.push(5));
    expect(() => sim.schedule(Number.NaN, () => order.push(-1))).toThrow('schedule: delay must be a finite number, got NaN');
    expect(() => sim.schedule(Number.POSITIVE_INFINITY, () => order.push(-1))).toThrow(/finite/);
    expect(() => sim.at(Number.NaN, () => order.push(-1))).toThrow('at: time must be a finite number, got NaN');
    sim.schedule(1, () => order.push(1));
    sim.schedule(3, () => order.push(3));
    sim.schedule(2, () => order.push(2));
    sim.run(10);
    expect(order).toEqual([1, 2, 3, 5]);
  });

  it('at() in the past runs now, after events already due; negative delays likewise', () => {
    const sim = new Simulation({ dt: 0.1 });
    const seen: [string, number][] = [];
    sim.schedule(1, () => {
      seen.push(['first', sim.time]);
      sim.at(0.2, () => seen.push(['past', sim.time]));
      sim.schedule(-5, () => seen.push(['negative', sim.time]));
    });
    sim.schedule(1, () => seen.push(['second', sim.time]));
    sim.run(2);
    expect(seen).toEqual([
      ['first', 1],
      ['second', 1],
      ['past', 1],
      ['negative', 1],
    ]);
  });

  it('cancel stops an event; cancelling twice or after it ran does nothing', () => {
    const sim = new Simulation();
    const ran: string[] = [];
    const a = sim.schedule(1, () => ran.push('a'));
    const b = sim.schedule(2, () => ran.push('b'));
    sim.cancel(a);
    sim.cancel(a);
    sim.run(3);
    sim.cancel(b);
    sim.run(1);
    expect(ran).toEqual(['b']);
  });

  it('on/off: the returned function stops listening; unsubscribing during emit skips nobody', () => {
    const sim = new Simulation();
    const got: string[] = [];
    const offA = sim.on('availability', () => {
      got.push('A');
      offA();
    });
    sim.on('availability', () => got.push('B'));
    const offC = sim.on('availability', () => got.push('C'));
    sim.emit('availability', { target: 'x', down: true });
    expect(got).toEqual(['A', 'B', 'C']);
    offC();
    offC();
    sim.emit('availability', { target: 'x', down: false });
    expect(got).toEqual(['A', 'B', 'C', 'B']);
  });

  it('Timeline.onBuild runs on every simulation it builds, including after seeking back', () => {
    const built: number[] = [];
    const tl = new Timeline((sim) => {
      new Source(sim, { id: 'src', output: new Sink(sim, { id: 'k' }), interval: 10 });
    });
    tl.onBuild((sim) => built.push(sim.time));
    expect(built).toEqual([0]);
    tl.seek(100);
    tl.seek(20); // back: rebuilds from a checkpoint or from scratch
    expect(tl.sim.time).toBeCloseTo(20, 6);
    expect(built.length).toBeGreaterThanOrEqual(1);
    expect(built.every((t) => t === 0)).toBe(true);
  });
});

// ---------------------------------------------------------------- RNG, distributions, demand

describe('random numbers and distributions', () => {
  it('checkDist rejects lognormal mean ≤ 0, bad choice weights and non-finite values', () => {
    expect(checkDist({ lognormal: [-1, 0.5] })).toMatch(/mean > 0/);
    expect(checkDist({ lognormal: [0, 1] })).toMatch(/mean > 0/);
    expect(checkDist({ lognormal: [2, -1] })).toMatch(/sd ≥ 0/);
    expect(checkDist({ lognormal: [2, 1] })).toBeNull();
    expect(checkDist({ choice: [[1, -1], [2, 2]] })).toMatch(/≥ 0/);
    expect(checkDist({ choice: [[1, 0], [2, 0]] })).toMatch(/more than 0/);
    expect(checkDist({ choice: [[Number.NaN, 1]] })).toMatch(/finite/);
    expect(checkDist({ choice: [[1, Number.POSITIVE_INFINITY]] })).toMatch(/finite/);
    expect(checkDist({ choice: [[1, 0], [2, 1]] })).toBeNull();
    expect(checkDist({ exp: Number.POSITIVE_INFINITY })).toMatch(/finite/);
    expect(checkDist({ const: Number.NaN })).toMatch(/finite/);
  });

  it('Rng.int throws when max < min', () => {
    const r = new Rng(3);
    expect(() => r.int(5, 1)).toThrow(RangeError);
    expect(r.int(2, 2)).toBe(2);
  });

  it('RateProfile rejects negative rates and a period ≤ 0', () => {
    expect(() => new RateProfile([[0, 10]], 0)).toThrow(/period/);
    expect(() => new RateProfile([[0, 10]], -24)).toThrow(/period/);
    expect(() => new RateProfile([[0, -10], [12, 20]])).toThrow(/rate must be/);
    expect(() => new RateProfile(-1)).toThrow(/rate must be/);
    expect(() => new RateProfile([[Number.NaN, 1]])).toThrow(/hour/);
    expect(new RateProfile([[0, 10], [12, 20]]).rateAt(6 * 3600)).toBeCloseTo(15, 9);
  });
});

// ---------------------------------------------------------------- paths and tracks

describe('paths and tracks', () => {
  const line = () => Path.line(vec3(0, 0, 0), vec3(5, 0, 0));

  it('Track rejects non-finite or negative speed, spacing and width, naming the track', () => {
    const sim = new Simulation();
    expect(() => sim.track({ id: 'a', path: line(), speed: -1 })).toThrow('Track "a": speed');
    expect(() => sim.track({ id: 'b', path: line(), speed: Number.NaN })).toThrow('Track "b": speed');
    expect(() => sim.track({ id: 'c', path: line(), spacing: -0.1 })).toThrow('Track "c": spacing');
    expect(() => sim.track({ id: 'd', path: line(), width: 0 })).toThrow('Track "d": width');
    expect(sim.track({ id: 'ok', path: line(), speed: 0, spacing: 0 }).speed).toBe(0);
  });

  it('PathBuilder rejects non-finite arcs and straights, and negative lengths', () => {
    expect(() => Path.from(vec3()).arc(Number.NaN, 90)).toThrow(/radius/);
    expect(() => Path.from(vec3()).arc(1, Number.NaN)).toThrow(/angle/);
    expect(() => Path.from(vec3()).straight(Number.NaN)).toThrow(/finite/);
    expect(() => Path.from(vec3()).straight(-2)).toThrow(/≥ 0/);
    expect(() => Path.from(vec3()).climb(2, Number.POSITIVE_INFINITY)).toThrow(/rise/);
    expect(() => Path.from(vec3(Number.NaN, 0, 0))).toThrow(/start/);
    expect(() => new Path([vec3(), vec3(1, Number.NaN, 0)])).toThrow(/point 1/);
    expect(Path.from(vec3()).straight(2).arc(1, 90).build().length).toBeGreaterThan(2);
  });
});

// ---------------------------------------------------------------- loads

describe('loads', () => {
  it('reject non-positive or non-finite sizes', () => {
    const sim = new Simulation();
    expect(() => sim.createLoad({ length: -1 })).toThrow(/length must be a positive/);
    expect(() => sim.createLoad({ width: 0 })).toThrow(/width/);
    expect(() => new Load(1, 0, { height: Number.NaN })).toThrow(/height/);
  });

  it('loadHistory caps each load’s history (oldest dropped), default keeps all', () => {
    const run = (loadHistory?: number) => {
      const sim = new Simulation({ loadHistory, recordHistory: true });
      const l = sim.createLoad();
      for (let i = 0; i < 10; i++) l.log(i, 'n', `e${i}`);
      return { l, sim };
    };
    expect(run().l.history.length).toBe(11);
    const { l, sim } = run(3);
    expect(l.history.map((e) => e.event)).toEqual(['e7', 'e8', 'e9']);
    expect(sim.historyLog.length).toBe(11);
    expect(() => new Simulation({ loadHistory: 0 })).toThrow(/loadHistory/);
  });
});

// ---------------------------------------------------------------- metrics, monitor, export

describe('metrics, monitor and export', () => {
  it('summary has a stats key with count, mean, stdev, min, max', () => {
    const sim = new Simulation();
    for (const v of [1, 2, 3]) sim.metrics.stat('foo').add(v);
    sim.metrics.stat('empty');
    const s = summary(sim);
    expect(s.stats.foo).toEqual({ count: 3, mean: 2, stdev: 1, min: 1, max: 3 });
    expect(s.stats.empty).toEqual({ count: 0, mean: 0, stdev: 0, min: 0, max: 0 });
    expect(JSON.parse(JSON.stringify(s)).stats.foo.max).toBe(3);
  });

  it('ratePerHour throws for a window longer than maxWindow', () => {
    const m = new Metrics();
    for (let t = 0; t < 7200; t += 0.5) m.mark('x', t);
    expect(() => m.ratePerHour('x', 7200, 7200)).toThrow(RangeError);
    expect(Math.abs(m.ratePerHour('x', 7200, 3600) - 7200)).toBeLessThanOrEqual(2);
  });

  it('Stat.add rejects non-finite values; quantile(NaN) is NaN', () => {
    const s = new Stat().keep();
    s.add(1);
    expect(() => s.add(Number.NaN)).toThrow(RangeError);
    expect(() => s.add(Number.POSITIVE_INFINITY)).toThrow(RangeError);
    s.add(3);
    expect([s.count, s.mean, s.min, s.max]).toEqual([2, 2, 1, 3]);
    expect(s.quantile(Number.NaN)).toBeNaN();
    expect(s.quantile(0.5)).toBe(2);
  });

  it('KpiRecorder, ShiftingBottleneck and Monitor reject intervals ≤ 0', () => {
    const sim = new Simulation();
    expect(() => new KpiRecorder(sim, [{ name: 'x', value: () => 1 }], 0)).toThrow(/every/);
    expect(() => new ShiftingBottleneck(sim, { interval: 0 })).toThrow(/interval/);
    expect(() => monitor(sim, { every: -1 })).toThrow(/every/);
  });

  it('monitor() with different options on a second call throws; same or none is fine', () => {
    const sim = new Simulation();
    const m = monitor(sim, { every: 5 });
    expect(monitor(sim)).toBe(m);
    expect(monitor(sim, { every: 5 })).toBe(m);
    expect(() => monitor(sim, { every: 1 })).toThrow(/already samples every 5 s/);
  });
});

// ---------------------------------------------------------------- failures

function line(sim: Simulation, processTime = 5) {
  const sink = new Sink(sim, { id: 'sink' });
  const st = new Station(sim, { id: 'st', position: vec3(5, 0.8, 0), processTime, output: sink, capacity: 1 });
  const t = sim.track({ id: 'in', path: Path.line(vec3(0, 0.8, 0), vec3(4, 0.8, 0)) }).connect(st);
  new Source(sim, { id: 'src', output: t, interval: 10 });
  return { sink, st };
}

describe('failures', () => {
  it('validates mtbf/mttr, at and duration with clear errors', () => {
    const sim = new Simulation();
    line(sim);
    const f = failures(sim);
    expect(() => f.random('st', { mtbf: { lognormal: [0, 1] }, mttr: 5 })).toThrow('Failures.random("st"): mtbf lognormal must be');
    expect(() => f.random('st', { mtbf: 100, mttr: 'x' as never })).toThrow('Failures.random("st"): mttr');
    expect(() => f.schedule('st', 10, -5)).toThrow('Failures.schedule("st"): duration');
    expect(() => f.schedule('st', Number.NaN, 5)).toThrow(/at must be/);
  });

  it('overlapping scheduled windows: up only when the last one ends', () => {
    const sim = new Simulation({ seed: 2 });
    line(sim);
    const f = failures(sim);
    f.schedule('st', 10, 50); // 10–60
    f.schedule('st', 30, 50); // 30–80
    sim.run(100);
    expect(f.downtime('st')).toBeCloseTo(70, 6);
    expect(f.log.map((e) => [e.t, e.down])).toEqual([
      [10, true],
      [80, false],
    ]);
  });

  it('random availability ≈ mtbf / (mtbf + mttr), reproducibly', { timeout: 60_000 }, () => {
    const run = () => {
      const sim = new Simulation({ seed: 2, dt: 0.5 });
      line(sim);
      const f = failures(sim);
      f.random('st', { mtbf: { exp: 100 }, mttr: { exp: 20 } });
      sim.run(200_000);
      return { avail: 1 - f.downtime('st') / sim.time, log: f.log.map((e) => e.t) };
    };
    const a = run();
    expect(a.avail).toBeGreaterThan(100 / 120 - 0.02);
    expect(a.avail).toBeLessThan(100 / 120 + 0.02);
    expect(run().log).toEqual(a.log);
  });

  it('random() returns a handle whose stop() ends further failures', () => {
    const sim = new Simulation({ seed: 3 });
    line(sim);
    const f = failures(sim);
    const h = f.random('st', { mtbf: 50, mttr: 10 });
    sim.run(200);
    const n = f.log.length;
    expect(n).toBeGreaterThan(0);
    h.stop();
    expect(h.stopped).toBe(true);
    sim.run(1000);
    // At most the repair of a failure under way.
    expect(f.log.length - n).toBeLessThanOrEqual(1);
    expect(f.isDown('st')).toBe(false);
  });
});

// ---------------------------------------------------------------- separate random streams

describe('separate random streams', () => {
  function arrivals(streams: 'shared' | 'separate', withFailures: boolean) {
    const sim = new Simulation({ seed: 5, streams });
    const sink = new Sink(sim, { id: 'k' });
    const times: number[] = [];
    new Source(sim, {
      id: 's',
      output: sink,
      interval: (_s, rng) => rng.exp(30),
      make: (s) => {
        times.push(s.time);
        return {};
      },
    });
    new Station(sim, { id: 'other', position: vec3(0, 0, 10), processTime: 1 });
    if (withFailures) failures(sim).random('other', { mtbf: { exp: 300 }, mttr: { exp: 10 } });
    sim.run(2000);
    return times;
  }

  it('with streams: "separate", failures elsewhere leave arrival times unchanged', () => {
    expect(arrivals('separate', true)).toEqual(arrivals('separate', false));
    // The default shares one generator, so they do shift (unchanged behaviour).
    expect(arrivals('shared', true)).not.toEqual(arrivals('shared', false));
  });

  it('order streams draw from demand:<id> when separate', () => {
    const orders = (streams: 'shared' | 'separate', extraDraws: number) => {
      const sim = new Simulation({ seed: 9, streams });
      const got: string[] = [];
      new OrderStream(sim, { id: 'o', rate: 120, skus: { count: 50 }, onOrder: (o) => got.push(`${o.createdAt.toFixed(3)}:${o.lines.map((l) => l.sku).join('+')}`) });
      for (let i = 0; i < extraDraws; i++) sim.rng.next();
      sim.run(600);
      return got;
    };
    expect(orders('separate', 7)).toEqual(orders('separate', 0));
    expect(orders('shared', 7)).not.toEqual(orders('shared', 0));
  });

  it('rejects an unknown streams mode', () => {
    expect(() => new Simulation({ streams: 'other' as never })).toThrow(/streams/);
  });
});

// ---------------------------------------------------------------- collision and proximity

describe('collision', () => {
  it('cylinder vs pitched box agrees with point sampling (no false negatives, few near-contact positives)', { timeout: 60_000 }, async () => {
    const pace = pacer(); // lets the test worker answer between pairs: 12 million samples in all
    let seed = 7;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    let falseNeg = 0;
    let positives = 0;
    let confirmed = 0;
    for (let k = 0; k < 3000; k++) {
      const b = box(0.5 + rnd() * 2, 0.3 + rnd() * 2, 0.2 + rnd());
      const pb = { x: rnd() * 2 - 1, y: rnd() * 1.5, z: rnd() * 2 - 1, yaw: rnd() * 6.28, pitch: (rnd() - 0.5) * 2.4 };
      const c = cylinder(0.1 + rnd() * 0.5, 0.3 + rnd() * 1.5);
      const pc = { x: rnd() * 2 - 1, y: rnd(), z: rnd() * 2 - 1 };
      const exact = overlap(c, pc, b, pb);
      const o = obbOf(b, pb);
      let hit = false;
      for (let i = 0; i < 4000 && !hit; i++) {
        const r = Math.sqrt(rnd()) * c.radius * 0.999;
        const a = rnd() * 2 * Math.PI;
        const y = pc.y + (0.001 + rnd() * 0.998) * c.height;
        if (pointInObb(o, pc.x + r * Math.cos(a), y, pc.z + r * Math.sin(a))) hit = true;
      }
      if (hit && !exact) falseNeg++;
      if (exact) {
        positives++;
        if (hit) confirmed++;
      }
      // Symmetric.
      expect(overlap(b, pb, c, pc)).toBe(exact);
      await pace();
    }
    expect(falseNeg).toBe(0);
    expect(positives).toBeGreaterThan(300);
    // Sampling misses only shallow overlaps (a box corner a few mm into the cylinder).
    expect(confirmed / positives).toBeGreaterThan(0.95);
  });

  it('exact on a hand-made case the old closest-point search missed', () => {
    const b = box(2.3239909959137397, 2.116668322224481, 0.5722458134276074);
    const pb = { x: -0.3292274444034451, y: 1.2557564334737865, z: -0.3354968080928069, yaw: 0.9581596463723852, pitch: -0.2428325005075114 };
    const c = cylinder(0.3142349876064039, 0.7423101024899212);
    const pc = { x: 0.874523397476656, y: 0.5573706950793837, z: 0.4585443984058426 };
    // A point of the cylinder inside the box.
    expect(pointInObb(obbOf(b, pb), 0.7551911490795993, 1.064433672455873, 0.22246189185485646)).toBe(true);
    expect(overlap(c, pc, b, pb)).toBe(true);
  });

  it('touching is not overlapping; level boxes still work', () => {
    expect(overlap(cylinder(0.5, 1), { x: 0, y: 0, z: 0 }, box(1, 1, 1), { x: 1, y: 0, z: 0 })).toBe(false);
    expect(overlap(cylinder(0.5, 1), { x: 0, y: 0, z: 0 }, box(1, 1, 1), { x: 0.99, y: 0, z: 0 })).toBe(true);
    expect(overlap(cylinder(0.5, 1), { x: 0, y: 1, z: 0 }, box(1, 1, 1), { x: 0, y: 0, z: 0 })).toBe(false);
    expect(overlap(cylinder(0, 1), { x: 0, y: 0, z: 0 }, box(1, 1, 1), { x: 0, y: 0, z: 0 })).toBe(true);
  });

  it('CollisionWorld rejects cell ≤ 0 and non-finite placements', () => {
    expect(() => new CollisionWorld({ cell: 0 })).toThrow(/cell/);
    expect(() => new CollisionWorld({ cell: Number.NaN })).toThrow(/cell/);
    const w = new CollisionWorld();
    expect(() => w.add('n', box(1, 1, 1), { x: Number.NaN, y: 0, z: 0 })).toThrow('CollisionWorld.add("n"): placement x');
    expect(() => w.add('n', box(1, Number.NaN, 1), { x: 0, y: 0, z: 0 })).toThrow(/width/);
    expect(() => w.overlaps(box(1, 1, 1), { x: 0, y: 0, z: 0, yaw: Number.NaN })).toThrow(/yaw/);
  });
});

describe('proximity', () => {
  /** A fake crew of one and fleet of one, moved by hand. */
  function scene(opts: { dy?: number } = {}) {
    const sim = new Simulation({ dt: 1 });
    const person = { index: 0, state: 'idle' as string, pos: vec3(0, 0, 0) };
    const vehicle = { index: 0, pos: vec3(5, 0, 0) };
    const crew = { id: 'crew', members: [person] } as unknown as Crew;
    const fleet = { id: 'amr', vehicles: [vehicle], lanes: [], waypoints: {} } as unknown as Fleet;
    const mon = new ProximityMonitor(sim, { crews: [crew], fleets: [fleet], radius: 1, ...opts });
    return { sim, person, vehicle, mon };
  }

  it('dy: a vehicle far below is not a near miss', () => {
    const a = scene({ dy: 1.5 });
    a.vehicle.pos = vec3(0.5, -4, 0);
    a.sim.run(2);
    expect(a.mon.count).toBe(0);
    a.vehicle.pos = vec3(0.5, -1, 0);
    a.sim.run(2);
    expect(a.mon.count).toBe(1);
    const b = scene();
    b.vehicle.pos = vec3(0.5, -4, 0);
    b.sim.run(2);
    expect(b.mon.count).toBe(1);
  });

  it('flush() closes open near misses and records their closest approach', () => {
    const { sim, vehicle, mon } = scene();
    vehicle.pos = vec3(0.4, 0, 0);
    sim.run(2);
    expect(mon.openCount).toBe(1);
    expect(sim.metrics.stat('safety.closestApproach').count).toBe(0);
    mon.flush();
    expect(mon.openCount).toBe(0);
    expect(mon.events[0]!.closed).toBe(true);
    expect(sim.metrics.stat('safety.closestApproach').mean).toBeCloseTo(0.4, 9);
  });

  it('a person going on a break or off shift closes their open near misses', () => {
    const { sim, person, vehicle, mon } = scene();
    vehicle.pos = vec3(0.4, 0, 0);
    sim.run(2);
    person.state = 'break';
    sim.run(2);
    expect(mon.openCount).toBe(0);
    expect(mon.events[0]!.closed).toBe(true);
    person.state = 'idle';
    sim.run(2);
    expect(mon.count).toBe(2);
  });
});
