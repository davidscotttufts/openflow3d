import { type AnyDist, checkDist, type Dist, lnGamma } from '../core/dist.js';
import { assertKnownKeys } from '../core/keys.js';

/** A family `fitDistribution` can try, by its scenario name. */
export type FitFamily = 'exp' | 'normal' | 'lognormal' | 'uniform' | 'triangular' | 'gamma' | 'weibull' | 'beta' | 'erlang' | 'empirical';

/** Every family `fitDistribution` knows, in the order it adds them. */
export const FIT_FAMILIES: readonly FitFamily[] = ['exp', 'normal', 'lognormal', 'uniform', 'triangular', 'gamma', 'weibull', 'beta', 'erlang', 'empirical'];

/** The families tried when none are named: the original five. */
const DEFAULT_FAMILIES: readonly FitFamily[] = ['exp', 'normal', 'lognormal', 'uniform', 'triangular'];

/** Options for `fitDistribution`. */
export interface FitOptions {
  /**
   * The families to try: a list, or 'all' for every one in `FIT_FAMILIES`.
   * Default: exponential, normal, lognormal, uniform and triangular.
   */
  families?: readonly FitFamily[] | 'all';
}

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

/** A `FitCandidate` whose `dist` may be any family, from `fitDistribution(samples, { families })`. */
export interface AnyFitCandidate {
  dist: AnyDist;
  /** Akaike information criterion (lower is better); Infinity for `empirical`, which has no likelihood. */
  aic: number;
  /** Kolmogorov–Smirnov statistic: largest gap between the sample's and the fitted CDF. */
  ks: number;
  /** Approximate p-value of the KS statistic (parameters estimated from the same data: optimistic). */
  p: number;
}

/** A `Fit` over any families, from `fitDistribution(samples, { families })`. */
export interface AnyFit extends AnyFitCandidate {
  /** Every family tried, best first. */
  candidates: AnyFitCandidate[];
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
  name: FitFamily;
  k: number;
  dist: AnyDist;
  logpdf: (x: number) => number;
  cdf: (x: number) => number;
}

/**
 * Fit a distribution to observed durations (process times, inter-arrival
 * times): exponential, normal, lognormal, uniform and triangular, by maximum
 * likelihood (triangular: its mode from the mean, its ends just outside the
 * sample's), ranked by AIC, each with a KS test.
 * `opts.families` tries others too, or instead: gamma, Weibull and Erlang (by
 * maximum likelihood, for samples above 0), beta (by moments, over the
 * uniform's range) and empirical (the samples themselves, `smooth: true`;
 * it has no likelihood, so its AIC is Infinity and it ranks last).
 * The result's `dist` drops straight into a scenario file. Every sample must
 * be a finite number (NaN or Infinity is an error, naming the first).
 */
export function fitDistribution(samples: readonly number[]): Fit;
export function fitDistribution(samples: readonly number[], opts: FitOptions): AnyFit;
export function fitDistribution(samples: readonly number[], opts: FitOptions = {}): AnyFit {
  if (!opts || typeof opts !== 'object' || Array.isArray(opts)) throw new Error('fitDistribution: options must be an object, e.g. { families: ["gamma", "weibull"] }');
  assertKnownKeys(opts, ['families'], 'fitDistribution');
  const want = opts.families === undefined ? DEFAULT_FAMILIES : opts.families === 'all' ? FIT_FAMILIES : opts.families;
  if (!Array.isArray(want) || !want.length) throw new Error(`fitDistribution: families must be 'all' or a non-empty list of ${FIT_FAMILIES.join(', ')}`);
  for (const f of want) if (!FIT_FAMILIES.includes(f)) throw new Error(`fitDistribution: unknown family ${JSON.stringify(f)}; known: ${FIT_FAMILIES.join(', ')}`);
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
  if (min >= 0) fams.push({ name: 'exp', k: 1, dist: { exp: r(mean) }, logpdf: (x) => -Math.log(mean) - x / mean, cdf: (x) => 1 - Math.exp(-Math.max(0, x) / mean) });
  // Scored with the parameters it reports (the sample sd), not the MLE.
  fams.push({ name: 'normal', k: 2, dist: { normal: [r(mean), r(sd)] }, logpdf: (x) => -Math.log(sd * Math.sqrt(2 * Math.PI)) - ((x - mean) / sd) ** 2 / 2, cdf: (x) => phi((x - mean) / sd) });
  if (min > 0) {
    const ls = xs.map(Math.log);
    const mu = ls.reduce((a, b) => a + b, 0) / n;
    const s = Math.sqrt(ls.reduce((a, b) => a + (b - mu) ** 2, 0) / n);
    const m = Math.exp(mu + (s * s) / 2);
    const v = Math.sqrt((Math.exp(s * s) - 1) * Math.exp(2 * mu + s * s));
    fams.push({ name: 'lognormal', k: 2, dist: { lognormal: [r(m), r(v)] }, logpdf: (x) => -Math.log(x * s * Math.sqrt(2 * Math.PI)) - (Math.log(x) - mu) ** 2 / (2 * s * s), cdf: (x) => (x <= 0 ? 0 : phi((Math.log(x) - mu) / s)) });
  }
  // Uniform and triangular: widen the observed range by one spacing so the extremes have density.
  const pad = (max - min) / (n - 1);
  const a = min - pad;
  const b = max + pad;
  // Scored on the range it reports (clamped at 0 for non-negative data).
  const ua = Math.max(min >= 0 ? 0 : -Infinity, a);
  fams.push({ name: 'uniform', k: 2, dist: { uniform: [r(ua), r(b)] }, logpdf: () => -Math.log(b - ua), cdf: (x) => Math.min(1, Math.max(0, (x - ua) / (b - ua))) });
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
    name: 'triangular',
    k: 3,
    dist: { triangular: [r(ta), r(c), r(tb)] },
    logpdf: (x) => {
      const d = x < c ? (2 * (x - ta)) / ((tb - ta) * (c - ta || 1e-12)) : (2 * (tb - x)) / ((tb - ta) * (tb - c || 1e-12));
      return Math.log(Math.max(d, 1e-300));
    },
    cdf: (x) => (x <= ta ? 0 : x >= tb ? 1 : x < c ? (x - ta) ** 2 / ((tb - ta) * (c - ta || 1e-12)) : 1 - (tb - x) ** 2 / ((tb - ta) * (tb - c || 1e-12))),
  });
  const tries = (...f: FitFamily[]) => f.some((x) => want.includes(x));
  if (min > 0 && tries('gamma', 'erlang')) {
    // Gamma, by maximum likelihood: solve ln k − ψ(k) = ln(mean) − mean(ln x)
    // by Newton's method from Minka's starting value; scale = mean / k.
    const ml = xs.reduce((t, x) => t + Math.log(x), 0) / n;
    const g = Math.log(mean) - ml;
    if (g > 0) {
      let k = (3 - g + Math.sqrt((g - 3) ** 2 + 24 * g)) / (12 * g);
      for (let i = 0; i < 50; i++) {
        const step = (Math.log(k) - digamma(k) - g) / (1 / k - trigamma(k));
        k = k - step > 0 ? k - step : k / 2;
        if (Math.abs(step) < 1e-12 * k) break;
      }
      const theta = mean / k;
      const gam = (k: number, th: number, name: FitFamily, dist: AnyDist, params: number): Family => ({
        name,
        k: params,
        dist,
        logpdf: (x) => (k - 1) * Math.log(x) - x / th - lnGamma(k) - k * Math.log(th),
        cdf: (x) => gammaP(k, Math.max(0, x) / th),
      });
      fams.push(gam(k, theta, 'gamma', { gamma: [r(k), r(theta)] }, 2));
      // Erlang: the whole k next to the gamma's with the higher likelihood; mean = sample mean.
      let best: Family | undefined;
      let bestLl = -Infinity;
      for (const kk of new Set([Math.max(1, Math.floor(k)), Math.max(1, Math.ceil(k))])) {
        const f = gam(kk, mean / kk, 'erlang', { erlang: [kk, r(mean)] }, 2);
        const ll = xs.reduce((t, x) => t + f.logpdf(x), 0);
        if (ll > bestLl) (best = f), (bestLl = ll);
      }
      fams.push(best!);
    }
  }
  if (min > 0 && tries('weibull')) {
    // Weibull, by maximum likelihood: Newton's method on the shape k for
    // Σ xᵏ ln x / Σ xᵏ − 1/k = mean(ln x), on x / max (the same k, no overflow).
    const ys = xs.map((x) => Math.log(x / max));
    const ym = ys.reduce((t, y) => t + y, 0) / n;
    const lsd = Math.sqrt(ys.reduce((t, y) => t + (y - ym) ** 2, 0) / n);
    if (lsd > 0) {
      let k = Math.PI / (Math.sqrt(6) * lsd);
      for (let i = 0; i < 100; i++) {
        let s0 = 0;
        let s1 = 0;
        let s2 = 0;
        for (const y of ys) {
          const e = Math.exp(k * y);
          s0 += e;
          s1 += e * y;
          s2 += e * y * y;
        }
        const f = s1 / s0 - 1 / k - ym;
        const df = (s2 * s0 - s1 * s1) / (s0 * s0) + 1 / (k * k);
        const step = f / df;
        k = k - step > 0 ? k - step : k / 2;
        if (Math.abs(step) < 1e-12 * k) break;
      }
      const lam = max * (ys.reduce((t, y) => t + Math.exp(k * y), 0) / n) ** (1 / k);
    fams.push({
        name: 'weibull',
        k: 2,
        dist: { weibull: [r(k), r(lam)] },
        logpdf: (x) => Math.log(k / lam) + (k - 1) * Math.log(x / lam) - (x / lam) ** k,
        cdf: (x) => 1 - Math.exp(-((Math.max(0, x) / lam) ** k)),
      });
    }
  }
  if (tries('beta')) {
    // Beta, by moments over the uniform's range [ua, b]. A sample at an end
    // (ua is clamped at 0) is scored half a spacing inside, where the density is finite.
    const w = b - ua;
    const m = (mean - ua) / w;
    const v = (sd / w) ** 2;
    const c = (m * (1 - m)) / v - 1;
    if (c > 0) {
      const al = m * c;
      const be = (1 - m) * c;
      const lnB = lnGamma(al) + lnGamma(be) - lnGamma(al + be);
    fams.push({
        name: 'beta',
        k: 4,
        dist: { beta: [r(al), r(be), r(ua), r(b)] },
        logpdf: (x) => {
          const y = Math.min(1 - pad / (2 * w), Math.max(pad / (2 * w), (x - ua) / w));
          return (al - 1) * Math.log(y) + (be - 1) * Math.log(1 - y) - lnB - Math.log(w);
        },
        cdf: (x) => betaI(al, be, Math.min(1, Math.max(0, (x - ua) / w))),
      });
    }
  }
  // Empirical: the samples themselves, smooth. No likelihood to compare, so
  // AIC is Infinity (ranked last); its KS is against its own straight-line CDF.
  if (tries('empirical')) {
    fams.push({
      name: 'empirical',
      k: Infinity,
      dist: { empirical: xs.map(r), smooth: true },
      logpdf: () => 0,
      cdf: (x) => {
        if (x <= min) return 0;
        if (x >= max) return 1;
        let lo = 0;
        let hi = n - 1;
        while (hi - lo > 1) {
          const mid = (lo + hi) >> 1;
          if (xs[mid]! <= x) lo = mid;
          else hi = mid;
        }
        return (lo + (x - xs[lo]!) / (xs[hi]! - xs[lo]! || 1)) / (n - 1);
      },
    });
  }
  // Only a dist a scenario accepts is offered (rounding can make one invalid,
  // e.g. a lognormal mean that rounds to 0 for tiny samples).
  const asked = fams.filter((f) => want.includes(f.name));
  const cands = asked.filter((f) => checkDist(f.dist, { nonNegative: min >= 0 }) === null).map((f): AnyFitCandidate => {
    let ll = 0;
    for (const x of xs) ll += f.logpdf(x);
    let d = 0;
    xs.forEach((x, i) => {
      const F = f.cdf(x);
      d = Math.max(d, Math.abs(F - i / n), Math.abs(F - (i + 1) / n));
    });
    return { dist: f.dist, aic: 2 * f.k - 2 * ll, ks: d, p: ksP(d, n) };
  });
  if (!cands.length) {
    const why = want.filter((f) => !asked.some((a) => a.name === f)).map((f) => `${f} needs ${f === 'beta' ? 'samples with some spread' : f === 'exp' ? 'samples ≥ 0' : 'samples above 0'}`);
    throw new Error(`fitDistribution: none of the families asked for (${want.join(', ')}) fits these samples${why.length ? `: ${why.join('; ')}` : ''}`);
  }
  cands.sort((x, y) => (x.aic === y.aic ? 0 : x.aic - y.aic));
  return { ...cands[0]!, candidates: cands, n, mean, sd, warnings: warn };
}

/** ψ(x), the digamma function, for x > 0 (recurrence above 6, then its asymptotic series). */
function digamma(x: number): number {
  let r = 0;
  for (; x < 6; x++) r -= 1 / x;
  const f = 1 / (x * x);
  return r + Math.log(x) - 0.5 / x - f * (1 / 12 - f * (1 / 120 - f * (1 / 252 - f * (1 / 240 - f / 132))));
}

/** ψ′(x), the trigamma function, for x > 0. */
function trigamma(x: number): number {
  let r = 0;
  for (; x < 6; x++) r += 1 / (x * x);
  const f = 1 / (x * x);
  return r + 1 / x + f / 2 + (f / x) * (1 / 6 - f * (1 / 30 - f * (1 / 42 - f / 30)));
}

/** The regularized lower incomplete gamma function P(a, x): its series below a + 1, its continued fraction above. */
export function gammaP(a: number, x: number): number {
  if (!(x > 0)) return 0;
  const lead = a * Math.log(x) - x - lnGamma(a);
  if (x < a + 1) {
    let sum = 1 / a;
    let term = sum;
    for (let n = 1; n < 1000; n++) {
      term *= x / (a + n);
      sum += term;
      if (Math.abs(term) < Math.abs(sum) * 1e-15) break;
    }
    return Math.min(1, sum * Math.exp(lead));
  }
  // Lentz's method for the continued fraction of Q(a, x).
  let b = x + 1 - a;
  let c = 1e300;
  let d = 1 / b;
  let h = d;
  for (let i = 1; i < 1000; i++) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b;
    if (Math.abs(d) < 1e-300) d = 1e-300;
    c = b + an / c;
    if (Math.abs(c) < 1e-300) c = 1e-300;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < 1e-15) break;
  }
  return Math.max(0, 1 - Math.exp(lead) * h);
}

/** The regularized incomplete beta function I_x(a, b), by its continued fraction. */
export function betaI(a: number, b: number, x: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const front = Math.exp(lnGamma(a + b) - lnGamma(a) - lnGamma(b) + a * Math.log(x) + b * Math.log(1 - x));
  // The fraction converges fast for x below (a + 1) / (a + b + 2); use the symmetry above it.
  if (x > (a + 1) / (a + b + 2)) return 1 - betaI(b, a, 1 - x);
  let c = 1;
  let d = 1 - ((a + b) * x) / (a + 1);
  if (Math.abs(d) < 1e-300) d = 1e-300;
  d = 1 / d;
  let h = d;
  for (let m = 1; m < 1000; m++) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((a + m2 - 1) * (a + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < 1e-300) d = 1e-300;
    c = 1 + aa / c;
    if (Math.abs(c) < 1e-300) c = 1e-300;
    d = 1 / d;
    h *= d * c;
    aa = (-(a + m) * (a + b + m) * x) / ((a + m2) * (a + m2 + 1));
    d = 1 + aa * d;
    if (Math.abs(d) < 1e-300) d = 1e-300;
    c = 1 + aa / c;
    if (Math.abs(c) < 1e-300) c = 1e-300;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < 1e-15) break;
  }
  return Math.min(1, Math.max(0, (front * h) / a));
}
