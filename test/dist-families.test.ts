// v1.z: gamma, Weibull, beta, Erlang and empirical distributions, in scenarios
// and in fitting (docs/distributions.md).
import { describeScenarioSchema } from '../src/scenario/schema-help.js';
import { describe, expect, it } from 'vitest';
import { Rng, checkDist, distMean, runScenario, runFingerprint, sample, scenarioJsonSchema, validateScenario, type AnyDist as Dist } from '../src/core/index.js';
import { lnGamma } from '../src/core/dist.js';
import { FIT_FAMILIES, betaI, fitDistribution, gammaP } from '../src/data/fit.js';
import { proveScenario } from '../src/ai/proof.js';

const { readFileSync } = (await (import('node:fs' as string) as Promise<unknown>)) as { readFileSync: (p: URL, e: 'utf8') => string };

const draws = (d: Dist, n: number, seed = 1) => {
  const rng = new Rng(seed);
  return Array.from({ length: n }, () => sample(d, rng));
};
const moments = (xs: number[]) => {
  const m = xs.reduce((a, b) => a + b, 0) / xs.length;
  return { mean: m, variance: xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1) };
};
const G = (x: number) => Math.exp(lnGamma(x));

/** Largest gap between the sample's CDF and `cdf`. */
const ks = (xs: number[], cdf: (x: number) => number) => {
  const s = xs.slice().sort((a, b) => a - b);
  let d = 0;
  s.forEach((x, i) => (d = Math.max(d, Math.abs(cdf(x) - i / s.length), Math.abs(cdf(x) - (i + 1) / s.length))));
  return d;
};

describe('lnGamma and the CDFs used by the fitter', () => {
  it('match known values', () => {
    // Within 1e-10 everywhere.
    for (const [x, want] of [[1, 0], [0.5, Math.log(Math.sqrt(Math.PI))], [2.5, Math.log(1.329340388179137)], [7, Math.log(720)], [10, Math.log(362880)], [0.01, 4.599479878042022]])
      expect(Math.abs(lnGamma(x!) - want!), `lnGamma(${x})`).toBeLessThan(1e-10);
    expect(lnGamma(100)).toBeCloseTo(359.1342053695754, 9);
    expect(gammaP(1, 2)).toBeCloseTo(1 - Math.exp(-2), 10);
    expect(gammaP(3, 10)).toBeCloseTo(1 - Math.exp(-10) * (1 + 10 + 50), 10);
    expect(gammaP(0.5, 0.3)).toBeCloseTo(0.5614219739190003, 9); // erf(sqrt(0.3))
    expect(betaI(1, 1, 0.37)).toBeCloseTo(0.37, 10);
    expect(betaI(2, 3, 0.4)).toBeCloseTo(0.5248, 10);
    expect(betaI(2, 3, 0.9)).toBeCloseTo(0.9963, 10); // the symmetric branch
  });
});

describe('sampling the new distributions', () => {
  const N = 200_000;
  // [dist, mean, variance, excess kurtosis (sets the variance tolerance)]
  const cases: [Dist, number, number, number][] = [
    [{ gamma: [0.3, 10] }, 3, 30, 20],
    [{ gamma: [1, 5] }, 5, 25, 6],
    [{ gamma: [2.5, 4] }, 10, 40, 2.4],
    [{ gamma: [40, 0.5] }, 20, 10, 0.15],
    [{ erlang: [1, 12] }, 12, 144, 6],
    [{ erlang: [3, 12] }, 12, 48, 2],
    [{ erlang: [20, 60] }, 60, 180, 0.3],
    [{ weibull: [0.7, 10] }, 10 * G(1 + 1 / 0.7), 100 * (G(1 + 2 / 0.7) - G(1 + 1 / 0.7) ** 2), 15],
    [{ weibull: [1.5, 20] }, 20 * G(1 + 1 / 1.5), 400 * (G(1 + 2 / 1.5) - G(1 + 1 / 1.5) ** 2), 1],
    [{ weibull: [4, 8] }, 8 * G(1.25), 64 * (G(1.5) - G(1.25) ** 2), 0],
    [{ beta: [2, 5, 10, 20] }, 10 + (10 * 2) / 7, (100 * 10) / (49 * 8), 0],
    [{ beta: [0.5, 0.5, 0, 1] }, 0.5, 0.125, 0],
    [{ beta: [0.2, 3, -4, 4] }, -4 + (8 * 0.2) / 3.2, (64 * 0.6) / (3.2 ** 2 * 4.2), 8],
    [{ empirical: [1, 2, 4, 8] }, 3.75, (1 + 4 + 16 + 64) / 4 - 3.75 ** 2, 0],
    // Smooth: three straight pieces, each a third of the draws.
    [{ empirical: [8, 1, 4, 2], smooth: true }, 3.5, 147 / 9 - 3.5 ** 2, 0],
  ];
  for (const [d, mean, variance, kurt] of cases) {
    it(`${JSON.stringify(d)}: mean and variance as theory says`, () => {
      expect(distMean(d)).toBeCloseTo(mean, 9);
      const m = moments(draws(d, N));
      // Four standard errors.
      expect(Math.abs(m.mean - mean)).toBeLessThan((4 * Math.sqrt(variance)) / Math.sqrt(N));
      expect(Math.abs(m.variance - variance)).toBeLessThan(4 * variance * Math.sqrt((kurt + 2) / N));
    });
  }

  it('gamma with shape below 1 (the boost) and beta follow their CDFs, not only their moments', () => {
    const n = 50_000;
    const lim = 1.63 / Math.sqrt(n); // 1% level
    expect(ks(draws({ gamma: [0.3, 2] }, n, 3), (x) => gammaP(0.3, x / 2))).toBeLessThan(lim);
    expect(ks(draws({ gamma: [3.7, 1] }, n, 4), (x) => gammaP(3.7, x))).toBeLessThan(lim);
    expect(ks(draws({ erlang: [4, 8] }, n, 5), (x) => gammaP(4, x / 2))).toBeLessThan(lim);
    expect(ks(draws({ beta: [2, 5, 0, 1] }, n, 6), (x) => betaI(2, 5, x))).toBeLessThan(lim);
    expect(ks(draws({ weibull: [2, 3] }, n, 7), (x) => 1 - Math.exp(-((x / 3) ** 2)))).toBeLessThan(lim);
  });

  it('tiny beta shapes give values at the ends, not NaN', () => {
    const xs = draws({ beta: [0.01, 0.02, 0, 1] }, 20_000);
    expect(xs.every((x) => x >= 0 && x <= 1)).toBe(true);
    // P(X > 1/2) is about alpha / (alpha + beta) = 1/3 for shapes this small.
    expect(xs.filter((x) => x > 0.5).length / xs.length).toBeCloseTo(1 / 3, 1);
  });

  it('empirical draws only observed values; smooth stays between the smallest and largest', () => {
    expect(new Set(draws({ empirical: [3, 3, 7] }, 1000))).toEqual(new Set([3, 7]));
    const s = draws({ empirical: [5, 1, 9], smooth: true }, 1000);
    expect(Math.min(...s)).toBeGreaterThanOrEqual(1);
    expect(Math.max(...s)).toBeLessThanOrEqual(9);
    expect(new Set(s).size).toBeGreaterThan(900);
    expect(draws({ empirical: [4], smooth: true }, 5)).toEqual([4, 4, 4, 4, 4]);
    expect(draws({ empirical: [4], smooth: false }, 3)).toEqual([4, 4, 4]);
    expect(distMean({ empirical: [4], smooth: true })).toBe(4);
    // Plain resampling uses one random number a draw, from the existing stream.
    const rng = new Rng(11);
    const u = new Rng(11);
    expect(sample({ empirical: [10, 20, 30, 40] }, rng)).toBe([10, 20, 30, 40][Math.floor(u.next() * 4)]);
  });

  it('is deterministic: the same seed gives the same numbers', () => {
    for (const d of [{ gamma: [0.4, 3] }, { weibull: [1.2, 5] }, { beta: [2, 3, 1, 4] }, { erlang: [5, 9] }, { empirical: [1, 5, 2], smooth: true }] as Dist[]) {
      expect(draws(d, 500, 77)).toEqual(draws(d, 500, 77));
      expect(draws(d, 50, 77)).not.toEqual(draws(d, 50, 78));
    }
  });

  it('the existing distributions draw exactly the numbers they drew before', () => {
    // Recorded from the previous release's dist.ts with Rng(42).
    const old: Dist[] = [7, { const: 3 }, { uniform: [2, 9] }, { exp: 30 }, { normal: [10, 3] }, { triangular: [1, 4, 9] }, { lognormal: [20, 8] }, { choice: [[1, 1], [5, 3]] }];
    const rng = new Rng(42);
    expect(old.map((d) => [0, 1, 2].map(() => sample(d, rng)))).toEqual([
      [7, 7, 7],
      [3, 3, 3],
      [6.207726263441145, 5.138033912982792, 7.967260554432869],
      [33.23571042241941, 5.764390224255512, 22.4339648489092],
      [8.302502244361937, 4.081672308321189, 11.678543450486341],
      [5.81087827126556, 3.7144127030161913, 3.175796890973043],
      [15.571091427287314, 31.51612875283562, 23.294855360516365],
      [1, 5, 1],
    ]);
  });
});

describe('checking the new distributions', () => {
  it('accepts the valid forms', () => {
    for (const d of [{ gamma: [0.1, 0] }, { weibull: [3, 2] }, { beta: [1, 1, 2, 2] }, { erlang: [1, 0] }, { empirical: [0] }, { empirical: [1, 2], smooth: true }, { smooth: false, empirical: [3] }])
      expect(checkDist(d, { nonNegative: true }), JSON.stringify(d)).toBeNull();
    expect(checkDist({ beta: [2, 2, -1, 1] })).toBeNull();
    expect(checkDist({ empirical: [-3, 2] })).toBeNull();
  });

  it('refuses bad parameters, naming the problem', () => {
    const bad: [unknown, RegExp][] = [
      [{ gamma: [0, 1] }, /gamma must be \[shape, scale\] with shape > 0 and scale ≥ 0/],
      [{ gamma: [1, -1] }, /gamma must be \[shape, scale\]/],
      [{ gamma: [1] }, /gamma must be \[shape, scale\]/],
      [{ gamma: [1, Infinity] }, /gamma must be/],
      [{ weibull: [-1, 2] }, /weibull must be \[shape, scale\] with shape > 0/],
      [{ weibull: [1, NaN] }, /weibull must be/],
      [{ beta: [0, 1, 0, 1] }, /beta must be \[alpha, beta, min, max\] with alpha > 0, beta > 0 and min ≤ max/],
      [{ beta: [1, -2, 0, 1] }, /beta must be/],
      [{ beta: [1, 1, 5, 1] }, /min ≤ max/],
      [{ beta: [1, 1, 0] }, /beta must be/],
      [{ erlang: [2.5, 10] }, /erlang must be \[k, mean\] with k a whole number ≥ 1 and mean ≥ 0/],
      [{ erlang: [0, 10] }, /erlang must be/],
      [{ erlang: [2, -1] }, /erlang must be/],
      [{ empirical: [] }, /empirical must be a non-empty list of finite numbers/],
      [{ empirical: [1, 'x'] }, /empirical must be a non-empty list/],
      [{ empirical: 5 }, /empirical must be a non-empty list/],
      [{ empirical: [1], smooth: 'yes' }, /empirical smooth must be true or false/],
      [{ smooth: true }, /unknown distribution "smooth"/],
      [{ gamma: [1, 1], smooth: true }, /exactly one of .*gamma, weibull, beta, erlang, empirical \(got gamma, smooth\)/],
    ];
    for (const [d, re] of bad) {
      expect(checkDist(d), JSON.stringify(d)).toMatch(re);
      expect(() => sample(d as Dist, new Rng(1)), JSON.stringify(d)).toThrow(re);
    }
  });

  it('refuses draws below 0 for times and counts', () => {
    expect(checkDist({ beta: [2, 2, -1, 1] }, { nonNegative: true })).toBe('beta must not go below 0 here (a time or count): min must be ≥ 0');
    expect(checkDist({ empirical: [3, -1] }, { nonNegative: true })).toBe('empirical values must be ≥ 0 here (a time or count)');
    expect(checkDist({ smooth: true, empirical: [3, -1] }, { nonNegative: true })).toBe('empirical values must be ≥ 0 here (a time or count)');
    // The existing messages are unchanged.
    expect(checkDist({ uniform: [-1, 2] }, { nonNegative: true })).toBe('uniform must not go below 0 here (a time or count): min must be ≥ 0');
    expect(checkDist({ triangular: [-1, 0, 2] }, { nonNegative: true })).toBe('triangular must not go below 0 here (a time or count): min must be ≥ 0');
    expect(checkDist({ choice: [[-1, 1]] }, { nonNegative: true })).toBe('choice values must be ≥ 0 here (a time or count)');
    expect(checkDist({ choice: [[-1, 0], [2, 1]] }, { nonNegative: true })).toBeNull();
  });
});

/** Enough of JSON Schema for the `dist` alternatives: type, required, properties, additionalProperties, items, min/maxItems, minimum. */
type S = { type?: string; required?: string[]; properties?: Record<string, S>; additionalProperties?: boolean; items?: S; minItems?: number; maxItems?: number; minimum?: number; oneOf?: S[] };
function matches(s: S, v: unknown): boolean {
  if (s.oneOf) return s.oneOf.filter((a) => matches(a, v)).length === 1;
  if (s.type === 'number') return typeof v === 'number' && (s.minimum === undefined || v >= s.minimum);
  if (s.type === 'boolean') return typeof v === 'boolean';
  if (s.type === 'array') return Array.isArray(v) && v.length >= (s.minItems ?? 0) && v.length <= (s.maxItems ?? Infinity) && v.every((x) => !s.items || matches(s.items, x));
  if (s.type === 'object') {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
    const o = v as Record<string, unknown>;
    if (!(s.required ?? []).every((k) => k in o)) return false;
    return Object.entries(o).every(([k, x]) => (s.properties?.[k] ? matches(s.properties[k]!, x) : s.additionalProperties !== false));
  }
  return true;
}

describe('the scenario JSON Schema', () => {
  const dist = (scenarioJsonSchema.properties.nodes.items as unknown as { oneOf: S[] }).oneOf.find((n) => n.properties?.type && (n.properties.type as { const?: string }).const === 'source')!.properties!.interval as S;

  it('accepts each new form, and the old ones as before', () => {
    for (const d of [{ gamma: [2, 3] }, { weibull: [1.5, 10] }, { beta: [2, 5, 10, 20] }, { erlang: [3, 12] }, { empirical: [1, 2, 3] }, { empirical: [1, 2, 3], smooth: true }, 5, { exp: 3 }, { lognormal: [3, 1] }, { choice: [[1, 1]] }])
      expect(matches(dist, d), JSON.stringify(d)).toBe(true);
  });

  it('refuses wrong shapes of the new forms', () => {
    for (const d of [{ gamma: [2] }, { weibull: [1, 2, 3] }, { beta: [2, 5, 10] }, { erlang: 3 }, { empirical: [] }, { empirical: [1], smooth: 'yes' }, { gamma: [2, 3], smooth: true }, { smooth: true }])
      expect(matches(dist, d), JSON.stringify(d)).toBe(false);
  });

  it('the published schema/scenario-v1.json is the generated one', () => {
    const file = JSON.parse(readFileSync(new URL('../schema/scenario-v1.json', import.meta.url), 'utf8'));
    expect(file).toEqual(describeScenarioSchema(scenarioJsonSchema));
    expect(JSON.stringify(file)).toContain('"weibull"');
  });
});

describe('scenarios with the new distributions', () => {
  const scenario = (interval: unknown, processTime: unknown) => ({
    version: 1,
    duration: 1800,
    nodes: [
      { type: 'source', id: 'src', output: 'belt', interval },
      { type: 'track', id: 'belt', path: { start: [0, 0.8, 0], segments: [{ straight: 6 }] }, exits: ['st'] },
      { type: 'station', id: 'st', position: [6.5, 0.8, 0], processTime, output: 'out' },
      { type: 'track', id: 'out', path: { start: [7, 0.8, 0], segments: [{ straight: 4 }] }, exits: ['snk'] },
      { type: 'sink', id: 'snk' },
    ],
  });

  it('validate, run, and run the same twice', () => {
    for (const [iv, pt] of [
      [{ gamma: [2, 15] }, { weibull: [2, 10] }],
      [{ erlang: [3, 30] }, { beta: [2, 5, 5, 20] }],
      [{ empirical: [20, 35, 25, 60] }, { empirical: [8, 12, 10, 15], smooth: true }],
    ]) {
      const s = scenario(iv, pt);
      expect(validateScenario(s), JSON.stringify([iv, pt])).toEqual([]);
      const a = runScenario(s, { seed: 5 });
      const b = runScenario(s, { seed: 5 });
      expect(a.sim.time).toBe(1800);
      expect(runFingerprint(a.sim)).toBe(runFingerprint(b.sim));
      expect(runFingerprint(a.sim)).not.toBe(runFingerprint(runScenario(s, { seed: 6 }).sim));
    }
  });

  it('proofs know their means: the demand check expects duration / mean arrivals', () => {
    for (const [iv, mean] of [
      [{ gamma: [2, 15] }, 30],
      [{ erlang: [3, 30] }, 30],
      [{ weibull: [2, 30] }, 30 * G(1.5)],
      [{ beta: [2, 2, 20, 40] }, 30],
      [{ empirical: [20, 30, 40] }, 30],
      [{ empirical: [20, 30, 40], smooth: true }, 30],
    ] as const) {
      const p = proveScenario(scenario(iv, 10), { seeds: [1, 2, 3] });
      const demand = p.checks.find((c) => c.name === 'demand');
      expect(demand, JSON.stringify(iv)).toBeDefined();
      expect(demand!.values!.expected).toBeCloseTo(1800 / mean, 2);
      expect(demand!.status, JSON.stringify(iv)).toBe('pass');
    }
  });

  it('a bad one is a validation issue on its path', () => {
    const issues = validateScenario(scenario({ beta: [2, 2, -5, 5] }, { erlang: [1.5, 3] }));
    expect(issues.map((i) => [i.path, i.message])).toEqual(
      expect.arrayContaining([
        [expect.stringContaining('interval'), 'beta must not go below 0 here (a time or count): min must be ≥ 0'],
        [expect.stringContaining('processTime'), 'erlang must be [k, mean] with k a whole number ≥ 1 and mean ≥ 0'],
      ]),
    );
  });
});

describe('fitting the new families', () => {
  const N = 20_000;
  const close = (got: number, want: number, rel: number) => expect(Math.abs(got - want) / want).toBeLessThan(rel);

  it('gamma: recovers shape and scale by maximum likelihood', () => {
    for (const [k, th] of [[2.5, 4], [0.6, 10], [12, 0.5]] as const) {
      const f = fitDistribution(draws({ gamma: [k, th] }, N, 21), { families: ['gamma'] });
      const [ek, eth] = (f.dist as { gamma: [number, number] }).gamma;
      close(ek, k, 0.05);
      close(eth, th, 0.05);
      expect(f.candidates).toHaveLength(1);
      expect(f.p).toBeGreaterThan(0.01);
    }
  });

  it('gamma: the shape is the likelihood maximum, not just a close start', () => {
    const xs = draws({ gamma: [2.5, 4] }, 4000, 28);
    const m = xs.reduce((a, b) => a + b, 0) / xs.length;
    const sl = xs.reduce((a, b) => a + Math.log(b), 0);
    // Log-likelihood at shape k with scale mean / k (the scale's own maximum).
    const ll = (k: number) => (k - 1) * sl - (xs.length * m) / (m / k) - xs.length * (lnGamma(k) + k * Math.log(m / k));
    const k = (fitDistribution(xs, { families: ['gamma'] }).dist as { gamma: number[] }).gamma[0]!;
    expect(ll(k)).toBeGreaterThan(ll(k * 1.002));
    expect(ll(k)).toBeGreaterThan(ll(k / 1.002));
  });

  it('Weibull: recovers shape and scale by maximum likelihood', () => {
    for (const [k, l] of [[1.8, 10], [0.8, 100], [5, 2]] as const) {
      const f = fitDistribution(draws({ weibull: [k, l] }, N, 22), { families: ['weibull'] });
      const [ek, el] = (f.dist as { weibull: [number, number] }).weibull;
      close(ek, k, 0.04);
      close(el, l, 0.04);
      expect(f.p).toBeGreaterThan(0.01);
    }
  });

  it('Erlang: recovers k and the mean', () => {
    for (const [k, m] of [[3, 12], [1, 50], [8, 4]] as const) {
      const f = fitDistribution(draws({ erlang: [k, m] }, N, 23), { families: ['erlang'] });
      const [ek, em] = (f.dist as { erlang: [number, number] }).erlang;
      expect(ek).toBe(k);
      close(em, m, 0.03);
    }
  });

  it('beta: recovers the shapes over a range just wider than the sample', () => {
    const f = fitDistribution(draws({ beta: [2, 5, 10, 20] }, N, 24), { families: ['beta'] });
    const [a, b, lo, hi] = (f.dist as { beta: number[] }).beta as [number, number, number, number];
    expect(lo).toBeGreaterThanOrEqual(9.9);
    expect(lo).toBeLessThanOrEqual(10.5);
    expect(hi).toBeLessThanOrEqual(20.1);
    expect(hi).toBeGreaterThan(17);
    close(a / (a + b), 2 / 7, 0.1);
    expect(f.p).toBeGreaterThan(0.01);
    expect(checkDist(f.dist, { nonNegative: true })).toBeNull();
  });

  it('empirical: the samples themselves, smooth, ranked last (no likelihood)', () => {
    const xs = [4, 1, 3, 2, 5];
    const f = fitDistribution(xs, { families: ['empirical', 'exp'] });
    expect(f.candidates.map((c) => Object.keys(c.dist)[0])).toEqual(['exp', 'empirical']);
    const e = f.candidates[1]!;
    expect(e.dist).toEqual({ empirical: [1, 2, 3, 4, 5], smooth: true });
    expect(e.aic).toBe(Infinity);
    expect(e.ks).toBeLessThanOrEqual(1 / 5 + 1e-12);
    expect(fitDistribution(xs, { families: ['empirical'] }).dist).toEqual(e.dist);
  });

  it("'all' tries every family and picks the right one for clean data", () => {
    const g = fitDistribution(draws({ gamma: [3, 7] }, N, 25), { families: 'all' });
    expect(g.candidates.map((c) => Object.keys(c.dist)[0]).sort()).toEqual([...FIT_FAMILIES].sort());
    expect(['gamma', 'erlang']).toContain(Object.keys(g.dist)[0]);
    const w = fitDistribution(draws({ weibull: [0.6, 20] }, N, 26), { families: 'all' });
    expect(Object.keys(w.dist)[0]).toBe('weibull');
    // Every candidate drops straight into a scenario.
    for (const c of [...g.candidates, ...w.candidates]) expect(checkDist(c.dist, { nonNegative: true }), JSON.stringify(c.dist)).toBeNull();
  });

  it('without families, the same five as before', () => {
    const xs = draws({ gamma: [2, 3] }, 400, 27);
    const f = fitDistribution(xs);
    expect(f.candidates.map((c) => Object.keys(c.dist)[0]).sort()).toEqual(['exp', 'lognormal', 'normal', 'triangular', 'uniform']);
    expect(f).toEqual(fitDistribution(xs, { families: ['exp', 'normal', 'lognormal', 'uniform', 'triangular'] }));
  });

  it('families that need samples above 0 are left out, and an error when none is left', () => {
    const xs = [0, 1, 2, 3, 4, 5];
    expect(fitDistribution(xs, { families: 'all' }).candidates.map((c) => Object.keys(c.dist)[0])).not.toContain('gamma');
    expect(() => fitDistribution(xs, { families: ['gamma', 'weibull'] })).toThrow(/none of the families asked for \(gamma, weibull\) fits these samples: gamma needs samples above 0; weibull needs samples above 0/);
  });

  it('refuses bad options, naming them', () => {
    expect(() => fitDistribution([1, 2, 3], { families: ['gama' as never] })).toThrow(/unknown family "gama"; known: exp, normal/);
    expect(() => fitDistribution([1, 2, 3], { families: [] })).toThrow(/families must be 'all' or a non-empty list/);
    expect(() => fitDistribution([1, 2, 3], { familes: ['gamma'] } as never)).toThrow(/unknown option "familes" \(did you mean "families"\?\)/);
    expect(() => fitDistribution([1, 2, 3], 'all' as never)).toThrow(/options must be an object/);
  });
});
