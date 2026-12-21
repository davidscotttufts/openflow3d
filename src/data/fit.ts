import { checkDist, type Dist } from '../core/dist.js';

export interface FitCandidate {
  dist: Dist;
  /** Akaike information criterion (lower is better). */
  aic: number;
  /** Kolmogorov–Smirnov statistic: largest gap between the sample's and the fitted CDF. */
  ks: number;
  /** Approximate p-value of the KS statistic (parameters estimated from the same data: optimistic). */
  p: number;
}

export interface Fit extends FitCandidate {
  /** Every family tried, best first. */
  candidates: FitCandidate[];
  n: number;
  mean: number;
  sd: number;
  /** Cautions about the fit, e.g. too few samples to tell the families apart. */
  warnings: string[];
}

const erf = (x: number) => {
  // Abramowitz and Stegun 7.1.26.
  const s = Math.sign(x);
  const a = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * a);
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-a * a);
  return s * y;
};
const phi = (z: number) => 0.5 * (1 + erf(z / Math.SQRT2));

/**
 * P(K > λ) for the Kolmogorov distribution at λ = (√n + 0.12 + 0.11/√n)·d
 * (Stephens' correction). The alternating series converges fast for large λ;
 * for small λ it does not, so the Jacobi-theta form is used there.
 */
export function ksP(d: number, n: number): number {
  const l = (Math.sqrt(n) + 0.12 + 0.11 / Math.sqrt(n)) * d;
  if (!(l > 0.2)) return 1;
  let p: number;
  if (l < 1.18) {
    // P(K ≤ λ) = √(2π)/λ Σ exp(−(2k−1)² π² / (8λ²)).
    let cdf = 0;
    for (let k = 1; k <= 20; k++) cdf += Math.exp(-((2 * k - 1) ** 2) * Math.PI ** 2 / (8 * l * l));
    p = 1 - (Math.sqrt(2 * Math.PI) / l) * cdf;
  } else {
    p = 0;
    for (let k = 1; k <= 100; k++) p += 2 * (-1) ** (k - 1) * Math.exp(-2 * k * k * l * l);
  }
  return Math.min(1, Math.max(0, p));
}

interface Family {
  k: number;
  dist: Dist;
  logpdf: (x: number) => number;
  cdf: (x: number) => number;
}

/**
 * Fit a distribution to observed durations (process times, inter-arrival
 * times): exponential, normal, lognormal, uniform and triangular, by maximum
 * likelihood (triangular: its mode from the mean, its ends just outside the
 * sample's), ranked by AIC, each with a KS test.
 * The result's `dist` drops straight into a scenario file. Every sample must
 * be a finite number (NaN or Infinity is an error, naming the first).
 */
export function fitDistribution(samples: readonly number[]): Fit {
  if (!Array.isArray(samples)) throw new Error('fitDistribution: samples must be a list of numbers');
  const bad = samples.findIndex((x) => typeof x !== 'number' || !Number.isFinite(x));
  if (bad >= 0) throw new Error(`fitDistribution: samples[${bad}] is ${String(samples[bad])}, not a finite number (${samples.filter((x) => typeof x !== 'number' || !Number.isFinite(x)).length} of ${samples.length} samples); drop or fix them first`);
  const xs = samples.slice().sort((a, b) => a - b);
  const n = xs.length;
  if (n < 2) throw new Error('fitDistribution: need at least 2 samples');
  const mean = xs.reduce((a, b) => a + b, 0) / n;
  const sd = Math.sqrt(xs.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1));
  const min = xs[0]!;
  const max = xs[n - 1]!;
  // Samples near the largest double overflow the sums: an error, not {exp: null}.
  if (!Number.isFinite(mean) || !Number.isFinite(sd) || !Number.isFinite(max - min))
    throw new Error(`fitDistribution: the samples are too large to fit (from ${min} to ${max}): their mean or spread overflows a number; rescale them first (e.g. to hours)`);
  // Four decimals, but never fewer than four significant figures: samples of
  // about 1e-5 (hours, say) must not round to { exp: 0 }.
  const r = (x: number) => (Math.abs(x) >= 0.1 ? Math.round(x * 1e4) / 1e4 : +x.toPrecision(4));
  const warn: string[] = [];
  if (n < 20) warn.push(`Only ${n} samples: the ranking and the KS p-values are unreliable below about 20.`);
  // Real logs often stamp a batch of events with one time, so many gaps are
  // exactly 0. No family tried has a mass at 0, so the "best" fit can be far off
  // (its KS statistic shows it) while still winning on AIC.
  let zeros = 0;
  for (const x of xs) if (x === 0) zeros++;
  if (zeros >= 0.05 * n && zeros < n)
    warn.push(`${zeros} of ${n} samples (${Math.round((100 * zeros) / n)}%) are exactly 0, often events logged together in one batch: no family tried has a mass at 0, so every fit is poor. Fit the gaps over 0 and model the batch size separately.`);
  if (max - min < 1e-12) {
    const c: FitCandidate = { dist: { const: r(min) }, aic: -Infinity, ks: 0, p: 1 };
    return { ...c, candidates: [c], n, mean, sd: 0, warnings: warn };
  }
  const fams: Family[] = [];
  if (min >= 0) fams.push({ k: 1, dist: { exp: r(mean) }, logpdf: (x) => -Math.log(mean) - x / mean, cdf: (x) => 1 - Math.exp(-Math.max(0, x) / mean) });
  // Scored with the parameters it reports (the sample sd), not the MLE.
  fams.push({ k: 2, dist: { normal: [r(mean), r(sd)] }, logpdf: (x) => -Math.log(sd * Math.sqrt(2 * Math.PI)) - ((x - mean) / sd) ** 2 / 2, cdf: (x) => phi((x - mean) / sd) });
  if (min > 0) {
    const ls = xs.map(Math.log);
    const mu = ls.reduce((a, b) => a + b, 0) / n;
    const s = Math.sqrt(ls.reduce((a, b) => a + (b - mu) ** 2, 0) / n);
    const m = Math.exp(mu + (s * s) / 2);
    const v = Math.sqrt((Math.exp(s * s) - 1) * Math.exp(2 * mu + s * s));
    fams.push({ k: 2, dist: { lognormal: [r(m), r(v)] }, logpdf: (x) => -Math.log(x * s * Math.sqrt(2 * Math.PI)) - (Math.log(x) - mu) ** 2 / (2 * s * s), cdf: (x) => (x <= 0 ? 0 : phi((Math.log(x) - mu) / s)) });
  }
  // Uniform and triangular: widen the observed range by one spacing so the extremes have density.
  const pad = (max - min) / (n - 1);
  const a = min - pad;
  const b = max + pad;
  // Scored on the range it reports (clamped at 0 for non-negative data).
  const ua = Math.max(min >= 0 ? 0 : -Infinity, a);
  fams.push({ k: 2, dist: { uniform: [r(ua), r(b)] }, logpdf: () => -Math.log(b - ua), cdf: (x) => Math.min(1, Math.max(0, (x - ua) / (b - ua))) });
  // Triangular: near an end its density falls to 0, so the sample's extremes
  // sit about sqrt((b - a)(c - a) / (n + 1)) inside the true ends (where the CDF
  // is 1 / (n + 1)), not one spacing: widen each end by that gap (at least one
  // spacing), with the mode from the mean, until the ends settle.
  let ta = a;
  let tb = b;
  const mode = () => Math.min(tb, Math.max(ta, 3 * mean - ta - tb));
  for (let i = 0; i < 50; i++) {
    const m = mode();
    ta = min - Math.max(pad, Math.sqrt(((tb - ta) * (m - ta)) / (n + 1)));
    tb = max + Math.max(pad, Math.sqrt(((tb - ta) * (tb - m)) / (n + 1)));
  }
  // The mode lies within the range it reports: [ta, tb], with ta clamped at 0
  // for non-negative data (clamping it to [a, b] let it fall below ta).
  ta = Math.max(min >= 0 ? 0 : -Infinity, ta);
  const c = mode();
  fams.push({
    k: 3,
    dist: { triangular: [r(ta), r(c), r(tb)] },
    logpdf: (x) => {
      const d = x < c ? (2 * (x - ta)) / ((tb - ta) * (c - ta || 1e-12)) : (2 * (tb - x)) / ((tb - ta) * (tb - c || 1e-12));
      return Math.log(Math.max(d, 1e-300));
    },
    cdf: (x) => (x <= ta ? 0 : x >= tb ? 1 : x < c ? (x - ta) ** 2 / ((tb - ta) * (c - ta || 1e-12)) : 1 - (tb - x) ** 2 / ((tb - ta) * (tb - c || 1e-12))),
  });
  // Only a dist a scenario accepts is offered (rounding can make one invalid,
  // e.g. a lognormal mean that rounds to 0 for tiny samples).
  const cands = fams.filter((f) => checkDist(f.dist, { nonNegative: min >= 0 }) === null).map((f): FitCandidate => {
    let ll = 0;
    for (const x of xs) ll += f.logpdf(x);
    let d = 0;
    xs.forEach((x, i) => {
      const F = f.cdf(x);
      d = Math.max(d, Math.abs(F - i / n), Math.abs(F - (i + 1) / n));
    });
    return { dist: f.dist, aic: 2 * f.k - 2 * ll, ks: d, p: ksP(d, n) };
  });
  cands.sort((x, y) => x.aic - y.aic);
  return { ...cands[0]!, candidates: cands, n, mean, sd, warnings: warn };
}
