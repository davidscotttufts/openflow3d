// Accuracy against queueing theory: the engine's waits and utilisations match
// closed-form results for standard queues. docs/validation.md has the long runs
// (scripts/validation.mjs); these are shorter runs with wider tolerances, for CI.
import { describe, expect, it } from 'vitest';
import { runYielding } from './helpers/yielding.js';
import { Buffer, LoopSorter, Path, Simulation, Sink, Source, Station, VerticalLift, buildScenario, vec3 } from '../src/core/index.js';

type Service = (s: Simulation) => number;

/** A queue run for `hours`, yielding to the test worker as it runs (1500 h is seconds of work under load). */
async function queue(opts: { seed: number; hours: number; lambda: number; servers?: number; service: Service; tandem?: Service }) {
  const sim = new Simulation({ seed: opts.seed, dt: 1 });
  const out = new Sink(sim, { id: 'out' });
  let next: Station | Sink = out;
  let q2: Buffer | null = null;
  if (opts.tandem) {
    const s2 = new Station(sim, { id: 's2', position: vec3(5, 0, 0), processTime: (_l, s) => opts.tandem!(s), output: out });
    q2 = new Buffer(sim, { id: 'q2', output: s2 });
  }
  const st = new Station(sim, { id: 's1', position: vec3(), capacity: opts.servers ?? 1, processTime: (_l, s) => opts.service(s), output: q2 ?? next });
  const q = new Buffer(sim, { id: 'q1', output: st });
  new Source(sim, { id: 'arrivals', output: q, interval: (s) => s.rng.exp(1 / opts.lambda) });
  await runYielding(sim, opts.hours * 3600);
  const wait = sim.metrics.stat('q1.wait').mean + (q2 ? sim.metrics.stat('q2.wait').mean : 0);
  return { wait, lq: q.meanLength(), util: st.utilisation(), lambda: sim.metrics.stat('q1.wait').count / sim.time };
}

const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
const seeds = [1, 2, 3, 4, 5, 6];
/** seeds.map(f), one run after another. */
const perSeed = async <T>(f: (seed: number) => Promise<T>) => {
  const out: T[] = [];
  for (const seed of seeds) out.push(await f(seed));
  return out;
};
const lam = 1 / 75;

describe('validation against queueing theory', { timeout: 60_000 }, () => {
  it('M/M/1 at 80% load: Wq = ρ/(μ−λ) = 240 s, utilisation 0.8, Little’s law', async () => {
    const r = await perSeed((seed) => queue({ seed, hours: 1500, lambda: lam, service: (s) => s.rng.exp(60) }));
    expect(avg(r.map((x) => x.wait))).toBeGreaterThan(240 * 0.9);
    expect(avg(r.map((x) => x.wait))).toBeLessThan(240 * 1.1);
    expect(avg(r.map((x) => x.util))).toBeCloseTo(0.8, 2);
    for (const x of r) expect(x.lq / (x.lambda * x.wait)).toBeCloseTo(1, 2); // L = λW, exactly
  });

  it('M/D/1: Wq = ρ/(2μ(1−ρ)) = 120 s', async () => {
    const w = avg((await perSeed((seed) => queue({ seed, hours: 1500, lambda: lam, service: () => 60 }))).map((x) => x.wait));
    expect(w).toBeGreaterThan(120 * 0.92);
    expect(w).toBeLessThan(120 * 1.08);
  });

  it('M/G/1 with uniform 30–90 s service (Pollaczek–Khinchine): Wq = λE[S²]/(2(1−ρ)) = 130 s', async () => {
    const w = avg((await perSeed((seed) => queue({ seed, hours: 1500, lambda: lam, service: (s) => 30 + 60 * s.rng.next() }))).map((x) => x.wait));
    expect(w).toBeGreaterThan(130 * 0.92);
    expect(w).toBeLessThan(130 * 1.08);
  });

  it('M/M/2 (Erlang C): Wq = 77.1 s at 75% load', async () => {
    const w = avg((await perSeed((seed) => queue({ seed, hours: 1500, lambda: 1 / 40, servers: 2, service: (s) => s.rng.exp(60) }))).map((x) => x.wait));
    expect(w).toBeGreaterThan(77.14 * 0.9);
    expect(w).toBeLessThan(77.14 * 1.1);
  });

  it('two M/M/1 in series (Jackson network): total wait = 240 + 240 s', async () => {
    const w = avg((await perSeed((seed) => queue({ seed, hours: 1500, lambda: lam, service: (s) => s.rng.exp(60), tandem: (s) => s.rng.exp(60) }))).map((x) => x.wait));
    expect(w).toBeGreaterThan(480 * 0.88);
    expect(w).toBeLessThan(480 * 1.12);
  });
});

// Equipment against hand calculations: deterministic, so tolerances are tight.
describe('validation against analytic equipment capacity', { timeout: 60_000 }, () => {
  /** Loads per hour through `out` between t = warm and t = warm + span. */
  const rate = async (sim: Simulation, counter: string, warm: number, span: number) => {
    await runYielding(sim, warm); // sim.run, letting the test worker answer as it runs
    const c0 = sim.metrics.count(counter);
    await runYielding(sim, span);
    return ((sim.metrics.count(counter) - c0) * 3600) / span;
  };

  it('loop sorter: capacity = speed / carrier pitch when the inducts are saturated', async () => {
    for (const [speed, pitch, inducts] of [[2, 1.2, 4], [1.5, 1, 6], [2, 1.2, 1]] as const) {
      const ind = Array.from({ length: inducts }, (_, i) => ({ id: `in${i}`, at: 1 + i * 6, capacity: 2 }));
      const spec = {
        version: 1,
        dt: 0.02,
        nodes: [
          { type: 'sink', id: 'out' },
          ...ind.map((x, i) => ({ type: 'source', id: `s${i}`, output: x.id, interval: 0.05 })),
          { type: 'sorter', id: 'so', speed, pitch, maxLaps: 3, path: { start: [0, 0.8, 0], segments: [{ straight: 40 }, { arc: [5, 180] }, { straight: 40 }, { arc: [5, 180] }] }, inducts: ind, chutes: [{ at: 60, to: 'out' }] },
        ],
      };
      // Built, not run: the test steps it itself (runScenario refuses a duration of 0).
      const sim = new Simulation({ dt: spec.dt });
      buildScenario(sim, spec);
      const so = sim.node('so') as LoopSorter;
      const cap = (3600 * speed) / so.pitch; // the pitch evens out to a whole number of carriers on the loop
      expect((await rate(sim, 'out.consumed', 600, 3600)) / cap).toBeCloseTo(1, 2);
    }
  });

  it('vertical lift: throughput = 3600 / (2 trapezoid travels + 2 transfers)', async () => {
    for (const [h, speed, accel, tt] of [[4, 2, 2, 1.5], [1, 2, 2, 1.5], [6, 3, 1.5, 2]] as const) {
      const sim = new Simulation({ seed: 1, dt: 0.01 });
      const out = new Sink(sim, { id: 'out' });
      const lift = new VerticalLift(sim, { id: 'l', position: vec3(0, 0, 0), levels: [1, 1 + h], speed, accel, transferTime: tt });
      lift.setOutput(1, out);
      const feed = sim.track({ id: 'f', path: Path.line(vec3(-5, 1, 0), vec3(-1, 1, 0)), speed: 2 }).connect(lift.inlet(0));
      new Source(sim, { id: 'src', output: feed, interval: 0.01 });
      // Trapezoid move: cruise if the distance allows reaching full speed, else a triangle.
      const travel = h >= (speed * speed) / accel ? h / speed + speed / accel : 2 * Math.sqrt(h / accel);
      expect((await rate(sim, 'out.consumed', 600, 3600)) / (3600 / (2 * travel + 2 * tt))).toBeCloseTo(1, 2);
    }
  });

  it('conveyor: queued loads sit at pitch = length + spacing; free flow = speed / (1.5 length + spacing)', async () => {
    for (const [v, len, sp] of [[1, 0.6, 0.05], [0.5, 0.4, 0.2], [2, 0.6, 0.1]] as const) {
      // Accumulation behind a station that never finishes.
      const a = new Simulation({ seed: 1, dt: 0.01 });
      const st = new Station(a, { id: 'st', position: vec3(21, 1, 0), processTime: 1e6, output: new Sink(a, { id: 'o' }) });
      const belt = a.track({ id: 't', path: Path.line(vec3(0, 1, 0), vec3(20, 1, 0)), speed: v, spacing: sp }).connect(st);
      new Source(a, { id: 'src', output: belt, interval: 0.5, make: () => ({ length: len }) });
      await runYielding(a, 120);
      expect(belt.loads.length).toBeGreaterThan(20);
      for (let i = 1; i < belt.loads.length; i++) expect(belt.loads[i - 1]!.s - belt.loads[i]!.s).toBeCloseTo(len + sp, 6);
      // Free flow from a saturated source: a load enters with its centre at the
      // start and needs room to move fully on, so loads enter 1.5 lengths + spacing apart.
      const f = new Simulation({ seed: 1, dt: 0.01 });
      const t = f.track({ id: 't', path: Path.line(vec3(0, 1, 0), vec3(20, 1, 0)), speed: v, spacing: sp }).connect(new Sink(f, { id: 'out' }));
      new Source(f, { id: 'src', output: t, interval: 0.001, make: () => ({ length: len }) });
      const expected = (3600 * v) / (1.5 * len + sp);
      const r = (await rate(f, 'out.consumed', 60, 900)) / expected;
      expect(r).toBeGreaterThan(0.97); // up to a couple of steps of latency per load
      expect(r).toBeLessThanOrEqual(1.002);
    }
  });
});
