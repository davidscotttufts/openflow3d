// Phase 0 of the AI roadmap: named random streams, richer statistics,
// replication confidence intervals and the shifting-bottleneck method.
import { describe, expect, it } from 'vitest';
import { runYielding } from './helpers/yielding.js';
import { Buffer, Rng, ShiftingBottleneck, Simulation, Sink, Source, Stat, Station, streamSeed, vec3 } from '../src/core/index.js';
import { pairedComparison, replicateScenario, summarize, summarizeResults, tCritical } from '../src/scenario/index.js';

import { goodsToPersonSpec } from '../examples/scenarios/goods-to-person.js';
import { inChild } from './helpers/child.js';

const g2p = goodsToPersonSpec();

describe('random streams', () => {
  it('getState/setState replays the same numbers', () => {
    const r = new Rng(42);
    r.next();
    const s = r.getState();
    const a = [r.next(), r.next(), r.next()];
    r.setState(s);
    expect([r.next(), r.next(), r.next()]).toEqual(a);
  });

  it('named streams are stable, distinct and leave the root stream untouched', () => {
    const a = new Simulation({ seed: 7 });
    const b = new Simulation({ seed: 7 });
    const rootA = Array.from({ length: 50 }, () => a.rng.next());
    // b draws heavily from a policy stream between root draws: the root sequence must not change.
    const rootB = Array.from({ length: 50 }, () => {
      for (let i = 0; i < 3; i++) b.stream('policy:test').next();
      return b.rng.next();
    });
    expect(rootB).toEqual(rootA);
    expect(a.stream('x').next()).toBe(new Simulation({ seed: 7 }).stream('x').next());
    expect(a.stream('x')).toBe(a.stream('x'));
    expect(streamSeed(7, 'demand')).not.toBe(streamSeed(7, 'failures'));
    expect(streamSeed(7, 'demand')).not.toBe(streamSeed(8, 'demand'));
  });

  it('a policy that draws from its own stream keeps a scenario identical (common random numbers)', () => {
    const run = (extraDraws: boolean) => {
      const sim = new Simulation({ seed: 3, dt: 1 });
      const out = new Sink(sim, { id: 'out' });
      const st = new Station(sim, { id: 's', position: vec3(), processTime: (_l, s) => s.rng.exp(50), output: out });
      const q = new Buffer(sim, { id: 'q', output: st });
      new Source(sim, { id: 'src', output: q, interval: (s) => s.rng.exp(60) });
      if (extraDraws) sim.add({ step: () => void sim.stream('policy:noise').next() });
      sim.run(20 * 3600);
      return [sim.metrics.count('out.received'), sim.metrics.stat('q.wait').mean, sim.metrics.stat('out.timeInSystem').mean];
    };
    expect(run(true)).toEqual(run(false));
  });
});

describe('Stat', () => {
  it('variance and stdev (Welford) match the textbook formula', () => {
    const s = new Stat();
    for (const v of [2, 4, 4, 4, 5, 5, 7, 9]) s.add(v);
    expect(s.mean).toBe(5);
    expect(s.variance).toBeCloseTo(32 / 7, 12);
    expect(s.stdev).toBeCloseTo(Math.sqrt(32 / 7), 12);
    expect(new Stat().variance).toBe(0);
  });

  it('quantiles need keep(); then interpolate linearly', () => {
    const s = new Stat();
    s.add(1);
    expect(Number.isNaN(s.quantile(0.5))).toBe(true);
    const k = new Stat().keep();
    for (const v of [5, 1, 4, 2, 3]) k.add(v);
    expect(k.quantile(0)).toBe(1);
    expect(k.quantile(0.5)).toBe(3);
    expect(k.quantile(1)).toBe(5);
    expect(k.quantile(0.25)).toBe(2);
    expect(k.quantile(0.9)).toBeCloseTo(4.6, 12);
  });

  it('M/M/1 sojourn time is exponential: its 90th percentile is ln(10)/(μ−λ)', async () => {
    const sim = new Simulation({ seed: 11, dt: 1, keepSamples: true });
    const out = new Sink(sim, { id: 'out' });
    const st = new Station(sim, { id: 's', position: vec3(), processTime: (_l, s) => s.rng.exp(60), output: out });
    const q = new Buffer(sim, { id: 'q', output: st });
    new Source(sim, { id: 'src', output: q, interval: (s) => s.rng.exp(120) });
    await runYielding(sim, 3000 * 3600);
    // μ = 1/60, λ = 1/120: sojourn ~ Exp(rate 1/120), p90 = 120 ln 10 = 276 s.
    const p90 = sim.metrics.stat('out.timeInSystem').quantile(0.9);
    expect(p90).toBeGreaterThan(276 * 0.93);
    expect(p90).toBeLessThan(276 * 1.07);
  }, 60_000); // about a second alone, past the 5 s default under load
});

describe('confidence intervals', () => {
  it('t critical values', () => {
    expect(tCritical(9)).toBe(2.262);
    expect(tCritical(1000)).toBe(1.98);
    expect(tCritical(35)).toBe(2.042); // conservative: df 30
    expect(() => tCritical(5, 0.8)).toThrow();
  });

  it('about 95% of intervals contain the true mean', () => {
    const r = new Rng(5);
    let hit = 0;
    const trials = 2000;
    for (let t = 0; t < trials; t++) {
      // Exponential(mean 10) samples of size 20.
      const s = summarize(Array.from({ length: 20 }, () => r.exp(10)));
      if (s.low <= 10 && 10 <= s.high) hit++;
    }
    expect(hit / trials).toBeGreaterThan(0.9);
    expect(hit / trials).toBeLessThan(0.98);
  });

  it('replicateScenario and pairedComparison: an identical variant differs by exactly zero', async () => {
    // In a child process (test/helpers/child.ts): nine runs held the test worker for seconds
    // under load, long enough for Vitest's own messages to it to time out.
    const opts = { seeds: [1, 2, 3], duration: 600 };
    const scenario = new URL('../src/scenario/index.ts', import.meta.url);
    const rep = await inChild<ReturnType<typeof replicateScenario>>(scenario, 'replicateScenario', g2p, opts);
    expect(rep.kpis.length).toBeGreaterThan(0);
    expect(rep.values[0]!.length).toBe(3);
    const diff = await inChild<ReturnType<typeof pairedComparison>>(scenario, 'pairedComparison', g2p, structuredClone(g2p), opts);
    expect(diff.length).toBeGreaterThan(0);
    for (const d of diff) {
      expect(d.diff.mean).toBe(0);
      expect(d.significant).toBe(false);
    }
  }, 120_000);

  it('summarizeResults reads ScenarioPool-shaped results', () => {
    const res = [1, 2, 3].map((v) => ({ kpis: [{ name: 'x', value: v }] }));
    const [s] = summarizeResults(res);
    expect(s!.kpi).toBe('x');
    expect(s!.summary.mean).toBe(2);
    expect(s!.summary.half).toBeCloseTo((4.303 * 1) / Math.sqrt(3), 6);
  });
});

describe('ShiftingBottleneck', () => {
  it('finds the bottleneck moving from the first station to the second at a known time', () => {
    const sim = new Simulation({ seed: 1, dt: 1 });
    const out = new Sink(sim, { id: 'out' });
    // Before 2 h station a is slow (deterministic 50 s per load); after, b is.
    const slowA = (s: Simulation) => (s.time < 7200 ? 50 : 20);
    const slowB = (s: Simulation) => (s.time < 7200 ? 20 : 50);
    const b = new Station(sim, { id: 'b', position: vec3(5, 0, 0), processTime: (_l, s) => slowB(s), output: out });
    const qb = new Buffer(sim, { id: 'qb', output: b });
    const a = new Station(sim, { id: 'a', position: vec3(), processTime: (_l, s) => slowA(s), output: qb });
    const qa = new Buffer(sim, { id: 'qa', output: a });
    new Source(sim, { id: 'src', output: qa, interval: 30 });
    const bn = new ShiftingBottleneck(sim, { interval: 60 });
    sim.run(8 * 3600);
    const shares = bn.shares();
    const byId = new Map(shares.map((s) => [s.id, s]));
    // a limits until its backlog clears (about 3.6 h), then b does.
    expect(byId.get('a')!.total).toBeGreaterThan(0.3);
    expect(byId.get('b')!.total).toBeGreaterThan(0.3);
    expect(byId.get('a')!.total + byId.get('b')!.total).toBeGreaterThan(0.95);
    expect(bn.measuredTime).toBeGreaterThan(8 * 3600 - 200);
  });
});
