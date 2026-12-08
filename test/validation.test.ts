// Accuracy against queueing theory: the engine's waits and utilisations match
// closed-form results for standard queues. docs/validation.md has the long runs
// (scripts/validation.mjs); these are shorter runs with wider tolerances, for CI.
import { describe, expect, it } from 'vitest';
import { Buffer, Simulation, Sink, Source, Station, vec3 } from '../src/core/index.js';

type Service = (s: Simulation) => number;

function queue(opts: { seed: number; hours: number; lambda: number; servers?: number; service: Service; tandem?: Service }) {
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
  sim.run(opts.hours * 3600);
  const wait = sim.metrics.stat('q1.wait').mean + (q2 ? sim.metrics.stat('q2.wait').mean : 0);
  return { wait, lq: q.meanLength(), util: st.utilisation(), lambda: sim.metrics.stat('q1.wait').count / sim.time };
}

const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
const seeds = [1, 2, 3, 4, 5, 6];
const lam = 1 / 75;

describe('validation against queueing theory', { timeout: 60_000 }, () => {
  it('M/M/1 at 80% load: Wq = ρ/(μ−λ) = 240 s, utilisation 0.8, Little’s law', () => {
    const r = seeds.map((seed) => queue({ seed, hours: 1500, lambda: lam, service: (s) => s.rng.exp(60) }));
    expect(avg(r.map((x) => x.wait))).toBeGreaterThan(240 * 0.9);
    expect(avg(r.map((x) => x.wait))).toBeLessThan(240 * 1.1);
    expect(avg(r.map((x) => x.util))).toBeCloseTo(0.8, 2);
    for (const x of r) expect(x.lq / (x.lambda * x.wait)).toBeCloseTo(1, 2); // L = λW, exactly
  });

  it('M/D/1: Wq = ρ/(2μ(1−ρ)) = 120 s', () => {
    const w = avg(seeds.map((seed) => queue({ seed, hours: 1500, lambda: lam, service: () => 60 }).wait));
    expect(w).toBeGreaterThan(120 * 0.92);
    expect(w).toBeLessThan(120 * 1.08);
  });

  it('M/G/1 with uniform 30–90 s service (Pollaczek–Khinchine): Wq = λE[S²]/(2(1−ρ)) = 130 s', () => {
    const w = avg(seeds.map((seed) => queue({ seed, hours: 1500, lambda: lam, service: (s) => 30 + 60 * s.rng.next() }).wait));
    expect(w).toBeGreaterThan(130 * 0.92);
    expect(w).toBeLessThan(130 * 1.08);
  });

  it('M/M/2 (Erlang C): Wq = 77.1 s at 75% load', () => {
    const w = avg(seeds.map((seed) => queue({ seed, hours: 1500, lambda: 1 / 40, servers: 2, service: (s) => s.rng.exp(60) }).wait));
    expect(w).toBeGreaterThan(77.14 * 0.9);
    expect(w).toBeLessThan(77.14 * 1.1);
  });

  it('two M/M/1 in series (Jackson network): total wait = 240 + 240 s', () => {
    const w = avg(seeds.map((seed) => queue({ seed, hours: 1500, lambda: lam, service: (s) => s.rng.exp(60), tandem: (s) => s.rng.exp(60) }).wait));
    expect(w).toBeGreaterThan(480 * 0.88);
    expect(w).toBeLessThan(480 * 1.12);
  });
});
