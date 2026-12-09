// Core engine: bugs and gaps found by the third independent review (rg3a).
// Every test here failed before its fix.
import { describe, expect, it, vi } from 'vitest';
import { pacer, warmAllYielding } from './helpers/yielding.js';
import {
  KpiRecorder,
  Metrics,
  Path,
  PickRelease,
  Rng,
  Simulation,
  Sink,
  Source,
  Station,
  Timeline,
  TruckDock,
  checkDist,
  failures,
  loadOverlaps,
  pose,
  sample,
  toCSV,
  vec3,
} from '../src/core/index.js';
import type { LoadInit } from '../src/core/load.js';

/** Simulations that collect warnings instead of printing them. */
const quiet = (opts?: ConstructorParameters<typeof Simulation>[0]) => {
  const sim = new Simulation(opts);
  sim.on('warning', () => {});
  return sim;
};

describe('merges with mixed load sizes and loads wider than long', () => {
  /** Two 3 m feeders at the given angles into one 8 m exit; samples loadOverlaps every 0.2 s for 300 s. */
  const run = async (angles: number[], size: (n: number, feeder: number) => LoadInit) => {
    const sim = quiet({ seed: 1 });
    const k = new Sink(sim, { id: 'k' });
    const out = sim.track({ id: 'out', path: Path.line(vec3(0, 0, 0), vec3(8, 0, 0)) }).connect(k);
    angles.forEach((deg, i) => {
      const a = (deg * Math.PI) / 180;
      const f = sim.track({ id: `f${i}`, path: Path.line(vec3(-Math.cos(a) * 3, 0, -Math.sin(a) * 3), vec3(0, 0, 0)) }).connect(out);
      new Source(sim, { id: `s${i}`, output: f, interval: 1.5, make: (_s, n) => size(n, i) });
    });
    let overlaps = 0;
    const pace = pacer(); // lets the test worker answer during the run (seconds of work under load)
    for (let t = 0; t < 300; t += 0.2) {
      sim.advanceTo(t);
      if (loadOverlaps(sim).length) overlaps++;
      await pace();
    }
    return { overlaps, consumed: sim.metrics.count('k.consumed') };
  };

  it('a small load on one approach keeps clear of a big one on the other (0°/90°)', async () => {
    const r = await run([0, 90], (_n, i) => (i ? { length: 0.9, width: 0.5 } : { length: 0.35, width: 0.3 }));
    expect(r.overlaps).toBe(0);
    expect(r.consumed).toBeGreaterThan(100);
  }, 60_000);

  it('mixed sizes on both approaches never overlap', async () => {
    const r = await run([0, 90], (n) => ({ length: [0.4, 0.9, 0.6][n % 3], width: [0.3, 0.6, 0.45][n % 3] }));
    expect(r.overlaps).toBe(0);
    expect(r.consumed).toBeGreaterThan(100);
  }, 60_000);

  it('the load behind one turning at a right angle keeps clear of where it lands (wider than long)', async () => {
    const r = await run([0, -90], () => ({ length: 0.3, width: 0.5 }));
    expect(r.overlaps).toBe(0);
    expect(r.consumed).toBeGreaterThan(200);
  }, 60_000);

  it('45° approaches with mixed sizes never overlap', async () => {
    const r = await run([-45, 45], (n, i) => ({ length: 0.3 + ((n * 7 + i * 3) % 6) * 0.1, width: 0.25 + ((n * 5 + i) % 5) * 0.1 }));
    expect(r.overlaps).toBe(0);
  }, 60_000);
});

describe('routing by destination through stations', () => {
  /** Track m splits to a1 → s1 → o1 → k and a2 → s2 → o2 → k. */
  const build = (opts?: ConstructorParameters<typeof Simulation>[0]) => {
    const sim = quiet(opts);
    const k = new Sink(sim, { id: 'k' });
    const o1 = sim.track({ id: 'o1', path: Path.line(vec3(10, 0, 0), vec3(12, 0, 0)) }).connect(k);
    const o2 = sim.track({ id: 'o2', path: Path.line(vec3(10, 0, 2), vec3(12, 0, 2)) }).connect(k);
    const s1 = new Station(sim, { id: 's1', position: vec3(10, 0, 0), processTime: 1, output: o1 });
    const s2 = new Station(sim, { id: 's2', position: vec3(10, 0, 2), processTime: 1, output: o2 });
    const a1 = sim.track({ id: 'a1', path: Path.line(vec3(5, 0, 0), vec3(10, 0, 0)) }).connect(s1);
    const a2 = sim.track({ id: 'a2', path: Path.line(vec3(5, 0, 0), vec3(10, 0, 2)) }).connect(s2);
    const m = sim.track({ id: 'm', path: Path.line(vec3(0, 0, 0), vec3(5, 0, 0)) }).connect(a1, a2);
    new Source(sim, { id: 'src', output: m, interval: 5, make: () => ({ dest: 'k' }) });
    return { sim, a1, s1, s2 };
  };

  it('a failed station is routed around: loads for a node beyond it take the other branch', () => {
    const { sim, a1 } = build();
    failures(sim).set('s1', true);
    sim.run(600);
    expect(sim.metrics.count('k.consumed')).toBeGreaterThan(100);
    expect(sim.metrics.count('s2.processed')).toBeGreaterThan(100);
    expect(a1.loads.length).toBe(0);
    expect(sim.metrics.count('route.unreachable')).toBe(0);
  }, 60_000);

  it('a station whose output is set later is routed through too', () => {
    const sim = quiet();
    const k = new Sink(sim, { id: 'k' });
    const st = new Station(sim, { id: 'st', position: vec3(5, 0, 0), processTime: 1 });
    const a = sim.track({ id: 'a', path: Path.line(vec3(0, 0, 0), vec3(5, 0, 0)) }).connect(st);
    expect(sim.distancesTo('k').has(a)).toBe(false);
    st.output = k;
    expect(sim.distancesTo('k').get(a)).toBeGreaterThan(0);
  });

  it('prefers a way round a station to a way through one', () => {
    const sim = quiet();
    const k = new Sink(sim, { id: 'k' });
    const via = new Station(sim, { id: 'via', position: vec3(5, 0, 0), processTime: 1, output: k });
    const short = sim.track({ id: 'short', path: Path.line(vec3(0, 0, 0), vec3(5, 0, 0)) }).connect(via);
    const l3 = sim.track({ id: 'l3', path: Path.line(vec3(5, 0, 4), vec3(9, 0, 4)) }).connect(k);
    const l2 = sim.track({ id: 'l2', path: Path.line(vec3(5, 0, 2), vec3(5, 0, 4)) }).connect(l3);
    const long = sim.track({ id: 'long', path: Path.line(vec3(0, 0, 0), vec3(5, 0, 2)) }).connect(l2);
    const m = sim.track({ id: 'm', path: Path.line(vec3(-5, 0, 0), vec3(0, 0, 0)) }).connect(short, long);
    new Source(sim, { id: 'src', output: m, interval: 4, make: () => ({ dest: 'k' }) });
    sim.run(300);
    expect(sim.metrics.count('via.processed')).toBe(0);
    expect(sim.metrics.count('k.consumed')).toBeGreaterThan(50);
  }, 60_000);

  it('routeThroughStations: false routes as before, and warns that no exit leads there', () => {
    const { sim, a1 } = build({ routeThroughStations: false });
    failures(sim).set('s1', true);
    sim.run(100);
    expect(sim.metrics.count('k.consumed')).toBe(0);
    expect(a1.loads.length).toBeGreaterThan(0);
    expect(sim.warnings.some((w) => w.includes('Track "m": no exit leads to destination "k"') && w.includes('routeThroughStations: false'))).toBe(true);
    expect(() => new Simulation({ routeThroughStations: 'yes' as unknown as boolean })).toThrow(/routeThroughStations must be true or false/);
  }, 60_000);

  it('warns once when every way to a destination is down', () => {
    const { sim } = build();
    failures(sim).set('s1', true);
    failures(sim).set('s2', true);
    sim.run(100);
    const w = sim.warnings.filter((m) => m.includes('every way to destination "k" is down'));
    expect(w).toHaveLength(1);
    expect(w[0]).toContain('Track "m"');
  }, 60_000);
});

describe('failures with several causes', () => {
  const build = () => {
    const sim = quiet({ seed: 3 });
    const k = new Sink(sim, { id: 'k' });
    sim.track({ id: 'a', path: Path.line(vec3(0, 0, 0), vec3(5, 0, 0)) }).connect(k);
    return { sim, f: failures(sim) };
  };

  it('a random repair inside a scheduled window leaves the target down until the window ends', () => {
    const { sim, f } = build();
    f.schedule('a', 100, 1000);
    f.random('a', { mtbf: 50, mttr: 5 });
    const upInWindow: number[] = [];
    sim.on('availability', (e) => {
      if (!e.down && sim.time > 100 && sim.time < 1100 - 1e-9) upInWindow.push(sim.time);
    });
    sim.run(1200);
    expect(upInWindow).toEqual([]);
    expect(f.downtime('a')).toBeGreaterThanOrEqual(1000);
  }, 60_000);

  it('a random repair does not undo a failure by hand; a repair by hand ends every cause', () => {
    const { sim, f } = build();
    f.random('a', { mtbf: 50, mttr: 5 });
    sim.run(10);
    f.set('a', true);
    sim.run(500);
    expect(f.isDown('a')).toBe(true);
    f.schedule('a', sim.time + 1, 1000);
    sim.run(5);
    f.set('a', false);
    expect(f.isDown('a')).toBe(false);
  }, 60_000);

  it('a non-string target gets a clear error', () => {
    const { f } = build();
    expect(f.check(5 as unknown as string)).toMatch(/must be a string/);
    expect(() => f.set(5 as unknown as string, true)).toThrow(/must be a string/);
  });
});

describe('distributions: negative times', () => {
  it('checkDist with nonNegative refuses distributions that can draw below 0; sample allows them', () => {
    expect(checkDist({ uniform: [-5, -1] })).toBeNull();
    expect(checkDist({ uniform: [-5, -1] }, { nonNegative: true })).toMatch(/uniform/);
    expect(checkDist({ triangular: [-1, 0, 1] }, { nonNegative: true })).toMatch(/triangular/);
    expect(checkDist({ choice: [[-1, 1], [2, 1]] }, { nonNegative: true })).toMatch(/choice/);
    expect(checkDist({ choice: [[-1, 0], [2, 1]] }, { nonNegative: true })).toBeNull();
    expect(checkDist({ uniform: [0, 1] }, { nonNegative: true })).toBeNull();
    expect(sample({ uniform: [-5, -1] }, new Rng(1))).toBeLessThan(0);
  });

  it('a dock interval or a repair time that can be negative throws at build', () => {
    const sim = quiet();
    expect(() => new TruckDock(sim, { id: 'd', position: vec3(0, 0, 0), mode: 'inbound', interval: { uniform: [-10, -5] } })).toThrow(/interval.*uniform/);
    const k = new Sink(sim, { id: 'k' });
    void k;
    expect(() => failures(sim).random('k', { mtbf: { uniform: [-10, 5] }, mttr: 5 })).toThrow(/mtbf.*uniform/);
  });

  it('chance(NaN) throws', () => {
    expect(() => new Rng(1).chance(NaN)).toThrow(/chance/);
    expect(new Rng(1).chance(2)).toBe(true);
  });
});

describe('PickRelease options', () => {
  const build = () => {
    const sim = quiet();
    const st = new Station(sim, { id: 'pick', position: vec3(0, 0, 0), processTime: 1 });
    return { sim, st };
  };

  it('every 0, negative or NaN throws instead of hanging the run', () => {
    const { sim, st } = build();
    for (const every of [0, -1, NaN, Infinity]) expect(() => new PickRelease(sim, { id: 'r', storage: [], stations: [st], every })).toThrow(/"r": every must be a finite number above 0/);
  });

  it('every other option is checked, naming the release', () => {
    const { sim, st } = build();
    expect(() => new PickRelease(sim, { id: 'r', storage: [], stations: [st], wip: NaN })).toThrow(/"r": wip must be a whole number/);
    expect(() => new PickRelease(sim, { id: 'r', storage: [], stations: [st], lookahead: 0 })).toThrow(/"r": lookahead must be a whole number/);
    expect(() => new PickRelease(sim, { id: 'r', storage: [], stations: [st], returnTo: 'orgin' as 'origin' })).toThrow(/"r": returnTo must be one of/);
    expect(() => new PickRelease(sim, { id: 'r', storage: [] } as never)).toThrow(/PickRelease "r": stations must be a non-empty list/);
    expect(() => new PickRelease(sim, { id: 'r', stations: [st] } as never)).toThrow(/PickRelease "r": storage must be a list/);
    expect(() => new PickRelease(sim, { id: 'r', storage: [{}], stations: [st] } as never)).toThrow(/storage\[0\] is not a storage aisle/);
    expect(() => new PickRelease(sim, { id: 'r', storage: [], stations: [st], skuOf: 'sku' as never })).toThrow(/skuOf must be a function/);
    expect(() => new PickRelease(sim, { id: 'r', storage: [], stations: [st], policy: { station: 5 } as never })).toThrow(/policy.station must be a function/);
    expect(() => new PickRelease(sim, { id: '', storage: [], stations: [st] })).toThrow(/id must be a non-empty string/);
  });

  it('a misspelt option warns', () => {
    const { sim, st } = build();
    new PickRelease(sim, { id: 'r', storage: [], stations: [st], evry: 2 } as never);
    expect(sim.warnings).toContain('PickRelease "r": unknown option "evry" is ignored (did you mean "every"?)');
  });
});

describe('clock: Timeline.warm, sim.on and option keys', () => {
  const build = (sim: Simulation) => {
    const k = new Sink(sim, { id: 'k' });
    const t = sim.track({ id: 't', path: Path.line(vec3(0, 0, 0), vec3(10, 0, 0)) }).connect(k);
    new Source(sim, { id: 's', output: t, interval: 2 });
  };

  it('checkpoints.keep is capped with a clear error, and warm keeps to its budget', async () => {
    expect(() => new Timeline(build, { checkpoints: { every: 0.001, keep: 1e9, horizon: 100 } })).toThrow(/keep must be a whole number from 1 to 1000/);
    const tl = new Timeline(build, { checkpoints: { every: 0.001, keep: 1000, horizon: 100 } });
    // Before: every spare run was built up front, whatever the budget (531 ms for 100k on a 5 ms budget).
    // Counted, not timed (a 150 ms wall-clock limit failed under load): on a clock that moves
    // 1 ms each time it is read, a 5 ms budget leaves room to start only a handful of runs.
    let clock = 0;
    const tick = vi.spyOn(performance, 'now').mockImplementation(() => ++clock);
    const fresh = vi.spyOn(tl as unknown as { fresh: () => unknown }, 'fresh');
    tl.warm(5);
    expect(fresh.mock.calls.length).toBeGreaterThan(0);
    expect(fresh.mock.calls.length).toBeLessThanOrEqual(5);
    tick.mockRestore();
    fresh.mockRestore();
    await warmAllYielding(tl); // warmAll, letting the test worker answer: a thousand spare runs
    expect(tl.checkpoints.length).toBeGreaterThan(500);
    expect(() => tl.warm(NaN)).toThrow(/budgetMs/);
  }, 60_000);

  it('on() throws for an unknown event or a listener that is not a function', () => {
    const sim = new Simulation();
    expect(() => sim.on('warnings' as 'warning', () => {})).toThrow(/unknown event "warnings"/);
    expect(() => sim.on('warning', 5 as never)).toThrow(/listener must be a function/);
  });

  it('misspelt option keys warn, with the likely key; a Timeline warns once, not on every rebuild', () => {
    const spy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const sim = new Simulation({ sed: 3 } as never);
      expect(sim.warnings).toEqual(['Simulation: unknown option "sed" is ignored (did you mean "seed"?)']);
      const tr = quiet().track({ id: 't', path: Path.line(vec3(0, 0, 0), vec3(1, 0, 0)), sped: 2 } as never);
      expect(tr.sim.warnings).toContain('Track "t": unknown option "sped" is ignored (did you mean "speed"?)');
      spy.mockClear();
      const tl = new Timeline(build, { chekpoints: { every: 5 } } as never);
      tl.seek(20);
      tl.seek(5);
      tl.seek(1);
      expect(spy.mock.calls.map((c) => String(c[0]))).toEqual(['openflow3d: Timeline: unknown option "chekpoints" is ignored (did you mean "checkpoints"?)']);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('metrics', () => {
  it('toCSV keeps very large and very small numbers', () => {
    expect(toCSV([{ a: 1e303, b: 1e-7, c: 0.1 + 0.2, d: -2.5 }])).toBe('a,b,c,d\n1e+303,1e-7,0.3,-2.5\n');
  });

  it('ratePerHour counts marks made out of time order', () => {
    const m = new Metrics();
    m.mark('a', 100);
    m.mark('a', 5);
    expect(m.ratePerHour('a', 100, 50)).toBe(72);
    expect(m.ratePerHour('a', 100, 100)).toBe(72);
  });

  it('KpiRecorder warns when every is under the step, and about a NaN KPI', () => {
    const sim = quiet();
    const rec = new KpiRecorder(sim, [{ name: 'x', value: () => NaN }], 0.005);
    sim.run(1);
    expect(rec.rows).toHaveLength(50);
    expect(sim.warnings.some((w) => w.includes('every 0.005 s is shorter than the simulation step'))).toBe(true);
    expect(sim.warnings.filter((w) => w.includes('KPI "x" returned NaN'))).toHaveLength(1);
  });
});

describe('paths, loads and listeners', () => {
  it('a path ending in a zero-length straight keeps its heading at the end', () => {
    const p = Path.from(vec3(0, 0, 0), 90).straight(2).straight(0).build();
    expect(p.pointAt(p.length, pose()).yaw).toBeCloseTo(Math.PI / 2, 9);
    const q = Path.from(vec3(0, 0, 0), 90).straight(2).to(vec3(0, 0, 2)).build();
    expect(q.pointAt(q.length, pose()).yaw).toBeCloseTo(Math.PI / 2, 9);
  });

  it('track.place with NaN throws', () => {
    const sim = quiet();
    const tr = sim.track({ id: 'a', path: Path.line(vec3(0, 0, 0), vec3(5, 0, 0)) });
    expect(() => tr.place(sim.createLoad(), NaN)).toThrow(/a: place needs a finite distance/);
  });

  it('a load dest must be a node id or null', () => {
    const sim = quiet();
    expect(() => sim.createLoad({ dest: 5 as unknown as string })).toThrow(/dest must be a node id/);
    expect(() => sim.createLoad({ dest: '' })).toThrow(/dest must be a node id/);
    expect(sim.createLoad({ dest: null }).dest).toBeNull();
  });

  it('a listener that throws does not stop the run; its first error is reported once', () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const sim = quiet();
      const k = new Sink(sim, { id: 'k' });
      sim.track({ id: 'a', path: Path.line(vec3(0, 0, 0), vec3(5, 0, 0)) }).connect(k);
      const seen: boolean[] = [];
      sim.on('availability', () => {
        throw new Error('listener bug');
      });
      sim.on('availability', (e) => seen.push(e.down));
      failures(sim).schedule('a', 1, 1);
      failures(sim).schedule('a', 5, 1);
      expect(() => sim.run(10)).not.toThrow();
      expect(seen).toEqual([true, false, true, false]);
      expect(err).toHaveBeenCalledTimes(1);
      expect(String(err.mock.calls[0]?.[0])).toContain('"availability" listener threw');
    } finally {
      err.mockRestore();
    }
  });
});
