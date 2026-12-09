// Core engine: bugs and gaps found by the fourth independent review (rg4c).
// Every test here failed before its fix.
import { describe, expect, it } from 'vitest';
import {
  Failures,
  KpiRecorder,
  OrderStream,
  Path,
  ProximityMonitor,
  RateProfile,
  Rng,
  Simulation,
  Source,
  Stat,
  loadOverlaps,
  vec3,
} from '../src/core/index.js';
import { runScenario } from '../src/scenario/index.js';
import { type ArcMergeResult, arcMergeCase } from './helpers/arc-merge-fuzz.js';
import { inChild } from './helpers/child.js';
import { runYielding } from './helpers/yielding.js';

const mod = (m: string) => import(m) as Promise<any>;
const { readFileSync } = await mod('node:fs');

const quiet = (opts: ConstructorParameters<typeof Simulation>[0] = {}) => {
  const sim = new Simulation(opts);
  sim.on('warning', () => {});
  return sim;
};

describe('curveSpacing: loads queueing on a bend keep their gap', () => {
  const accumulate = (path: Path, curveSpacing: boolean | undefined, spacing?: number, size = { length: 0.6, width: 0.4 }) => {
    const sim = quiet(curveSpacing === undefined ? {} : { curveSpacing });
    const t = sim.track({ id: 't', path, ...(spacing === undefined ? {} : { spacing }) });
    // No exit: loads queue back from the end, over the bend.
    new Source(sim, { id: 's', output: t, interval: 0.5, make: () => size });
    sim.run(60);
    return { sim, t };
  };
  const arcs = [0.6, 1, 1.5, 3].map((r) => Path.from(vec3(0, 0, 0), 0).straight(1).arc(r, 90).build());
  const corner = Path.from(vec3(0, 0, 0), 0).straight(2).to(vec3(2 + 3 * Math.SQRT1_2, 0, 3 * Math.SQRT1_2)).build();

  it('on by default; off, queued loads on an arc overlap (as in 1.0-rc.5)', () => {
    const on = accumulate(arcs[1]!, undefined);
    expect(on.t.curveSpacing).toBe(true);
    expect(loadOverlaps(on.sim, 0.001)).toEqual([]);
    const { sim, t } = accumulate(arcs[1]!, false);
    expect(t.curveSpacing).toBe(false);
    expect(loadOverlaps(sim).length).toBeGreaterThan(0);
  });

  it('on: no overlaps on arcs of any radius, at a 45° corner, or at spacing 0', () => {
    for (const p of [...arcs, corner]) {
      const { sim, t } = accumulate(p, true);
      expect(t.loads.length).toBeGreaterThanOrEqual(3);
      expect(loadOverlaps(sim, 0.001)).toEqual([]);
    }
    expect(loadOverlaps(accumulate(arcs[1]!, true, 0).sim, 0.001)).toEqual([]);
    expect(loadOverlaps(accumulate(arcs[0]!, true, 0.05, { length: 0.4, width: 0.4 }).sim, 0.001)).toEqual([]);
  }, 60_000); // about a second alone, past the 5 s default under load

  it('on: a straight track is unchanged (no extra gap)', () => {
    const line = Path.line(vec3(0, 0, 0), vec3(6, 0, 0));
    const a = accumulate(line, false).t.loads.map((l) => l.s);
    const b = accumulate(line, true).t.loads.map((l) => l.s);
    expect(b).toEqual(a);
  });

  it('the track option overrides the simulation default, and is checked', () => {
    const sim = quiet({ curveSpacing: true });
    expect(sim.track({ id: 'a', path: arcs[0]! }).curveSpacing).toBe(true);
    expect(sim.track({ id: 'b', path: arcs[0]!, curveSpacing: false }).curveSpacing).toBe(false);
    expect(() => sim.track({ id: 'c', path: arcs[0]!, curveSpacing: 'yes' as never })).toThrow(/curveSpacing must be true or false/);
    expect(() => new Simulation({ curveSpacing: 1 as never })).toThrow(/curveSpacing must be true or false/);
  });
});

describe('RateProfile: a long stretch at rate 0 never stops arrivals', () => {
  it('a weekend at zero: next() from Saturday is just after Monday 06:00', () => {
    const pts: [number, number][] = [[0, 0]];
    for (let d = 0; d < 5; d++) pts.push([d * 24 + 6, 0], [d * 24 + 6, 3000], [d * 24 + 22, 3000], [d * 24 + 22, 0]);
    pts.push([168, 0]);
    const t = new RateProfile(pts, 168).next(120 * 3600, new Rng(1));
    expect(t).toBeGreaterThan(174 * 3600);
    expect(t).toBeLessThan(174 * 3600 + 60);
  });

  it('an order stream at 20000/h by day, 0 at night, keeps going every day', async () => {
    const sim = quiet();
    const perDay = [0, 0];
    new OrderStream(sim, { rate: [[0, 0], [6, 0], [6, 20000], [22, 20000], [22, 0], [24, 0]], skus: { count: 5 }, onOrder: (_o, s) => void perDay[Math.floor(s.time / 86400)]!++ });
    await runYielding(sim, 2 * 86400 - 1); // sim.run, letting the test worker answer: 700 000 orders
    for (const n of perDay) expect(n).toBeGreaterThan(300000);
  }, 60_000);

  it('profiles that never ran out keep the same draws', () => {
    // Crosses two hours at rate 0 (16:00–18:00), well under the old give-up point.
    const p = new RateProfile([[0, 100], [8, 400], [16, 0], [18, 0], [20, 50]]);
    const rng = new Rng(7);
    const got: number[] = [];
    let t = 15.9 * 3600;
    for (let i = 0; i < 6; i++) got.push((t = p.next(t, rng)));
    // Pinned from the thinning loop before the fix.
    expect(got.map((x) => Math.round(x * 1000) / 1000)).toEqual(PINNED);
  });
});
const PINNED = [66423.082, 66529.391, 66568.552, 67150.172, 67235.994, 67375.581];

describe('runScenario, KpiRecorder', () => {
  it('runScenario(spec, { duration }) raises no warning about "duration"', () => {
    const spec = JSON.parse(readFileSync(new URL('../docs/cookbook/merge.json', import.meta.url), 'utf8'));
    const { sim } = runScenario(spec, { duration: 30 });
    expect(sim.time).toBeCloseTo(30);
    expect(sim.warnings.filter((w) => w.includes('duration'))).toEqual([]);
  });

  it('a tiny every costs one row per step, not every/dt work', () => {
    const sim = quiet();
    const rec = new KpiRecorder(sim, [{ name: 'x', value: () => 1 }], 1e-6);
    // Counted, not timed (a 2 s wall-clock limit could fail under load): how often the
    // recorder reads its interval. Stepping the next sample time one interval at a time reads
    // it dt / every = 20 000 times a step; jumping there reads it a few dozen times at most.
    let reads = 0;
    Object.defineProperty(rec, 'every', { get: () => (reads++, 1e-6) });
    const steps = sim.stepCount;
    sim.run(2);
    expect(rec.rows.length).toBe(100);
    expect(reads / (sim.stepCount - steps)).toBeLessThan(100);
  });

  it('more than maxRows rows throws a clear error', () => {
    const sim = quiet();
    new KpiRecorder(sim, [{ name: 'x', value: () => 1 }], 0.02);
    const old = KpiRecorder.maxRows;
    KpiRecorder.maxRows = 10;
    try {
      expect(() => sim.run(1)).toThrow(/over 10 rows/);
    } finally {
      KpiRecorder.maxRows = old;
    }
  });
});

describe('strict checks: clock, RNG, paths, loads, metrics, failures, proximity', () => {
  it('Simulation options', () => {
    expect(() => new Simulation(null as never)).toThrow(/options must be an object/);
    expect(() => new Simulation({ loadHistory: '5' as never })).toThrow(/loadHistory must be a whole number/);
    expect(() => new Simulation({ loadHistory: 1.5 })).toThrow(/loadHistory must be a whole number/);
    expect(new Simulation({ loadHistory: Infinity }).loadHistory).toBe(Infinity);
    expect(() => new Simulation({ recordHistory: 'yes' as never })).toThrow(/recordHistory must be true or false/);
    expect(() => new Simulation({ keepSamples: 'no' as never })).toThrow(/keepSamples must be true or false/);
  });

  it('run(1e308) throws instead of never returning', () => {
    expect(() => new Simulation().run(1e308)).toThrow(/never finish/);
  });

  it('Rng.setState and pick', () => {
    const r = new Rng(1);
    expect(() => r.setState(Number.NaN)).toThrow(/setState/);
    expect(() => r.setState('abc' as never)).toThrow(/setState/);
    r.setState(r.getState());
    expect(() => r.pick({} as never)).toThrow(/expected an array/);
    expect(['b']).toContain(r.pick('b' as never));
  });

  it('Path.pointAt without out, and a string heading', () => {
    const p = Path.line(vec3(0, 0, 0), vec3(2, 0, 0));
    expect(p.pointAt(1).x).toBeCloseTo(1);
    expect(() => Path.from(vec3(0, 0, 0), '90' as never)).toThrow(/heading must be a finite number/);
  });

  it('createLoad: null throws, a misspelt key warns', () => {
    const sim = quiet();
    expect(() => sim.createLoad(null as never)).toThrow(/createLoad: expected/);
    sim.createLoad({ lenght: 1 } as never);
    expect(sim.warnings.join()).toMatch(/createLoad: unknown option "lenght".*"length"/);
  });

  it('metrics: a window ≤ 0 and q outside 0–1 throw', () => {
    const sim = quiet();
    sim.metrics.mark('a', 0);
    expect(() => sim.metrics.ratePerHour('a', 1, -5)).toThrow(/window/);
    expect(() => sim.metrics.ratePerHour('a', 1, 0)).toThrow(/window/);
    const s = new Stat().keep();
    s.add(1);
    expect(() => s.quantile(2)).toThrow(/0 to 1/);
    expect(() => s.quantile(-1)).toThrow(/0 to 1/);
    expect(s.quantile(1)).toBe(1);
    expect(s.quantile(Number.NaN)).toBeNaN();
  });

  it('failures.random and ProximityMonitor warn on a misspelt option', () => {
    const sim = quiet();
    const t = sim.track({ id: 'k', path: Path.line(vec3(0, 0, 0), vec3(2, 0, 0)) });
    new Failures(sim).random(t.id, { mtbf: 100, mttr: 10, startAftr: 5 } as never);
    new ProximityMonitor(sim, { crews: [], fleets: [], radus: 2 } as never);
    expect(sim.warnings.join('\n')).toMatch(/unknown option "startAftr".*"startAfter"/);
    expect(sim.warnings.join('\n')).toMatch(/unknown option "radus".*"radius"/);
  });
});

describe('merge layout: a feeder whose belt runs over its exit warns', () => {
  const warnsFor = (feeder: Path) => {
    const sim = quiet();
    const out = sim.track({ id: 'out', path: Path.line(vec3(0, 0, 0), vec3(8, 0, 0)) });
    sim.track({ id: 'f', path: feeder }).connect(out);
    return sim.warnings.filter((w) => w.includes('runs over the belt'));
  };
  it('an arc feeder that comes back over the exit warns', () => {
    // Runs back along "out" (heading -x, right over its belt), then turns 40° to join at the origin at 140°: under the 150° turn warning.
    const mk = (x: number, z: number) => Path.from(vec3(x, 0, z), 180).straight(3).arc(1, -40).build();
    const end = mk(0, 0).end;
    const shifted = mk(-end.x, -end.z);
    expect(warnsFor(shifted)[0]).toMatch(/Track "f" runs over the belt of its exit "out" .* m before it joins/);
  });
  it('side-on, behind-the-start and up-to-150° feeders, and a closed loop, do not warn', () => {
    expect(warnsFor(Path.line(vec3(2, 0, -3), vec3(2, 0, 0)))).toEqual([]);
    expect(warnsFor(Path.line(vec3(-3, 0, 0), vec3(0, 0, 0)))).toEqual([]);
    const a = (150 * Math.PI) / 180;
    expect(warnsFor(Path.line(vec3(-Math.cos(a) * 3, 0, -Math.sin(a) * 3), vec3(0, 0, 0)))).toEqual([]);
    const sim = quiet();
    const la = sim.track({ id: 'la', path: Path.from(vec3(0, 0, 0), 0).straight(4).arc(1, 180).build() });
    const lb = sim.track({ id: 'lb', path: Path.from(la.path.end, 180).straight(4).arc(1, 180).build() });
    la.connect(lb);
    lb.connect(la);
    expect(sim.warnings.filter((w) => w.includes('runs over the belt'))).toEqual([]);
  });
});

describe('arc-feeder merge fuzz (the review\'s own, seeds 101 and 202)', () => {
  it('layouts whose feeder crosses the exit or a sub-merge\'s belt now warn', () => {
    // Seed 101: cases 10, 17, 21, 39 (an arc feeder over the exit) and 37 (a sub-merge feeder over another feeder).
    for (const i of [10, 17, 21, 37, 39]) expect(arcMergeCase(101, i, { seconds: 0 }).warned, `case ${i}`).toBe(true);
  });
  it('with curveSpacing, queued loads on arc feeders no longer overlap', async () => {
    // In a child process: each case is seconds of solid work, which held the test worker long
    // enough under load for Vitest's own messages to it to time out.
    for (const [seed, i] of [[101, 3], [202, 33]] as const) {
      const r = await inChild<ArcMergeResult>(new URL('./helpers/arc-merge-fuzz.ts', import.meta.url), 'arcMergeCase', seed, i, { curveSpacing: true, seconds: 200 });
      expect(r.overlaps, `seed ${seed} case ${i}`).toBe(0);
      expect(r.late).toBeGreaterThan(10);
    }
  }, 300_000);
});
