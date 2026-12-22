import type { Rng } from './rng.js';

/**
 * A random quantity, written as plain data so it can live in JSON scenarios.
 * - a number: always that value
 * - { const: x }
 * - { uniform: [min, max] }
 * - { exp: mean } (exponential; Poisson arrivals)
 * - { normal: [mean, sd] } (clamped at 0: draws below 0 become exactly 0, so
 *   with a mean near 0 the sample mean is higher than `mean` and many values are 0)
 * - { triangular: [min, mode, max] }
 * - { lognormal: [mean, sd] } (of the value itself, not of its log; mean > 0)
 * - { choice: [[value, weight], ...] }
 *
 * Scenarios also take the forms in `AnyDist` (gamma, Weibull, beta, Erlang,
 * empirical); this type stays as it was while the API is frozen.
 */
export type Dist =
  | number
  | { const: number }
  | { uniform: [number, number] }
  | { exp: number }
  | { normal: [number, number] }
  | { triangular: [number, number, number] }
  | { lognormal: [number, number] }
  | { choice: [number, number][] };

/**
 * A `Dist`, or one of the forms added in v1.z:
 * - { gamma: [shape, scale] } (mean shape × scale)
 * - { weibull: [shape, scale] }
 * - { beta: [alpha, beta, min, max] } (a beta distribution stretched over [min, max])
 * - { erlang: [k, mean] } (the sum of k exponentials, k a whole number ≥ 1)
 * - { empirical: [values], smooth?: true } (observed values, drawn back at
 *   random; with `smooth: true`, a straight line between the sorted values)
 */
export type AnyDist =
  | Dist
  | { gamma: [number, number] }
  | { weibull: [number, number] }
  | { beta: [number, number, number, number] }
  | { erlang: [number, number] }
  | { empirical: number[]; smooth?: boolean };

/** Distribution objects already checked by `sample` (each is checked once, on first use). */
const checked = new WeakSet<object>();
/** Empirical distributions' values, sorted once. */
const sorted = new WeakMap<object, number[]>();
const sortedOf = (d: { empirical: number[] }): number[] => sorted.get(d) ?? (sorted.set(d, d.empirical.slice().sort((x, y) => x - y)), sorted.get(d)!);

/**
 * Draw a value. Throws on an invalid distribution (the message from
 * `checkDist`), e.g. `{ exp: -1 }` or `{ lognormal: [0, 1] }`, rather than
 * returning NaN. Each distribution object is checked once, the first time it
 * is sampled. A plain number, `const`, `exp`, `gamma`, `weibull` and `erlang`
 * are never negative; `uniform`, `triangular`, `choice`, `beta` and `empirical`
 * may describe negative quantities here (an offset,
 * a temperature). Equipment taking a time or a count checks its distributions
 * with `checkDist(d, { nonNegative: true })` when it is built, so a negative
 * interval or repair time throws there.
 */
export function sample(d: Dist, rng: Rng): number;
export function sample(d: AnyDist, rng: Rng): number;
export function sample(d: AnyDist, rng: Rng): number {
  if (typeof d === 'number') {
    if (!(Number.isFinite(d) && d >= 0)) throw new RangeError(`sample: distribution must be a non-negative number, got ${d}`);
    return d;
  }
  if (!checked.has(d as object)) {
    const err = checkDist(d);
    if (err) throw new RangeError(`sample: distribution ${safeJson(d)} ${err}`);
    checked.add(d as object);
  }
  const v = draw(d, rng);
  // Values near the largest number can overflow (a normal with a huge sd, a triangular spanning ±1e308).
  if (!Number.isFinite(v)) throw new RangeError(`sample: distribution ${safeJson(d)} gave ${v}`);
  return v;
}

function draw(d: Exclude<AnyDist, number>, rng: Rng): number {
  if ('const' in d) return d.const;
  if ('uniform' in d) return rng.range(d.uniform[0], d.uniform[1]);
  if ('exp' in d) return rng.exp(d.exp);
  if ('normal' in d) return Math.max(0, d.normal[0] + d.normal[1] * gauss(rng));
  if ('triangular' in d) {
    const [a, c, b] = d.triangular;
    const u = rng.next();
    const f = (c - a) / (b - a || 1);
    return u < f ? a + Math.sqrt(u * (b - a) * (c - a)) : b - Math.sqrt((1 - u) * (b - a) * (b - c));
  }
  if ('lognormal' in d) {
    const [m, s] = d.lognormal;
    const sigma2 = Math.log(1 + (s * s) / (m * m));
    const mu = Math.log(m) - sigma2 / 2;
    return Math.exp(mu + Math.sqrt(sigma2) * gauss(rng));
  }
  if ('choice' in d) {
    let total = 0;
    for (const [, w] of d.choice) total += w;
    let u = rng.next() * total;
    for (const [v, w] of d.choice) {
      u -= w;
      if (u < 0) return v;
    }
    return d.choice[d.choice.length - 1]?.[0] ?? 0;
  }
  if ('gamma' in d) return d.gamma[1] * Math.exp(lnGammaDraw(d.gamma[0], rng));
  if ('erlang' in d) return (d.erlang[1] / d.erlang[0]) * Math.exp(lnGammaDraw(d.erlang[0], rng));
  if ('weibull' in d) return d.weibull[1] * (-Math.log(1 - rng.next())) ** (1 / d.weibull[0]);
  if ('beta' in d) {
    // X / (X + Y) for X ~ Gamma(alpha), Y ~ Gamma(beta), in logs so tiny shapes don't give 0 / 0.
    const [a, b, lo, hi] = d.beta;
    const x = lnGammaDraw(a, rng);
    return lo + (hi - lo) / (1 + Math.exp(lnGammaDraw(b, rng) - x));
  }
  if ('empirical' in d) {
    if (!d.smooth) return d.empirical[Math.floor(rng.next() * d.empirical.length)]!;
    const s = sortedOf(d);
    const p = rng.next() * (s.length - 1);
    const i = Math.floor(p);
    return s[i]! + (p - i) * (s[Math.min(i + 1, s.length - 1)]! - s[i]!);
  }
  throw new Error(`Unknown distribution ${JSON.stringify(d)}`);
}

/**
 * The mean of a distribution (for sizing and labels). For `normal` this is the
 * stated mean, before clamping at 0 (the mean of `sample` is a little higher
 * when the mean is within a few sd of 0).
 */
export function mean(d: Dist): number;
export function mean(d: AnyDist): number;
export function mean(d: AnyDist): number {
  if (typeof d === 'number') return d;
  if ('const' in d) return d.const;
  if ('uniform' in d) return (d.uniform[0] + d.uniform[1]) / 2;
  if ('exp' in d) return d.exp;
  if ('normal' in d) return d.normal[0];
  if ('triangular' in d) return (d.triangular[0] + d.triangular[1] + d.triangular[2]) / 3;
  if ('lognormal' in d) return d.lognormal[0];
  if ('choice' in d) {
    let t = 0;
    let s = 0;
    for (const [v, w] of d.choice) {
      t += w;
      s += v * w;
    }
    return t ? s / t : 0;
  }
  if ('gamma' in d) return d.gamma[0] * d.gamma[1];
  if ('erlang' in d) return d.erlang[1];
  if ('weibull' in d) return d.weibull[1] * Math.exp(lnGamma(1 + 1 / d.weibull[0]));
  if ('beta' in d) return d.beta[2] + ((d.beta[3] - d.beta[2]) * d.beta[0]) / (d.beta[0] + d.beta[1]);
  if ('empirical' in d) {
    const s = sortedOf(d);
    const n = s.length;
    const t = s.reduce((a, b) => a + b, 0);
    // Smooth: the average of the straight lines between sorted values, so the ends count half.
    return d.smooth && n > 1 ? (t - (s[0]! + s[n - 1]!) / 2) / (n - 1) : t / n;
  }
  return NaN;
}

/** Options for `checkDist`. */
export interface CheckDistOptions {
  /**
   * The value is a time or a count: also refuse distributions that can draw
   * a negative value (a `uniform`, `triangular`, `choice`, `beta` or
   * `empirical` below 0).
   * Default false.
   */
  nonNegative?: boolean;
}

/**
 * Check a value is a valid distribution; returns an error message or null.
 * With `{ nonNegative: true }` (times and counts) a distribution that can
 * draw below 0 is an error too.
 */
export function checkDist(d: unknown, opts: CheckDistOptions = {}): string | null {
  const err = checkShape(d);
  if (err || !opts.nonNegative || typeof d === 'number') return err;
  const o = d as Record<string, unknown>;
  const k = Object.keys(o).find((x) => x !== 'smooth')!;
  const v = o[k] as number[];
  // The min: first, but third for beta ([alpha, beta, min, max]).
  if ((k === 'uniform' || k === 'triangular' || k === 'beta') && v[k === 'beta' ? 2 : 0]! < 0) return `${k} must not go below 0 here (a time or count): min must be ≥ 0`;
  if (k === 'choice' ? (v as unknown as [number, number][]).some(([x, w]) => x < 0 && w > 0) : k === 'empirical' && v.some((x) => x < 0)) return `${k} values must be ≥ 0 here (a time or count)`;
  return null;
}

function checkShape(d: unknown): string | null {
  if (typeof d === 'number') return Number.isFinite(d) && d >= 0 ? null : 'must be a non-negative number';
  if (!d || typeof d !== 'object' || Array.isArray(d)) return 'must be a number or a distribution object';
  const o = d as Record<string, unknown>;
  // `smooth` goes with `empirical`.
  const keys = Object.keys(d).filter((x) => x !== 'smooth' || !('empirical' in o));
  if (keys.length !== 1) return `must have exactly one of const, uniform, exp, normal, triangular, lognormal, choice, gamma, weibull, beta, erlang, empirical (got ${keys.join(', ') || 'none'})`;
  const k = keys[0]!;
  const v = o[k];
  const nums = (n: number) => Array.isArray(v) && v.length === n && v.every((x) => typeof x === 'number' && Number.isFinite(x));
  switch (k) {
    case 'const':
    case 'exp':
      return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? null : `${k} must be a non-negative finite number`;
    case 'uniform':
      return nums(2) && (v as number[])[0]! <= (v as number[])[1]! ? null : 'uniform must be [min, max] with min ≤ max';
    case 'normal':
      return nums(2) && (v as number[])[1]! >= 0 ? null : 'normal must be [mean, sd] with sd ≥ 0';
    case 'lognormal':
      return nums(2) && (v as number[])[0]! > 0 && (v as number[])[1]! >= 0 ? null : 'lognormal must be [mean, sd] with mean > 0 and sd ≥ 0';
    case 'triangular': {
      if (!nums(3)) return 'triangular must be [min, mode, max]';
      const [a, c, b] = v as number[];
      return a! <= c! && c! <= b! ? null : 'triangular must have min ≤ mode ≤ max';
    }
    case 'choice': {
      if (!(Array.isArray(v) && v.length > 0 && v.every((p) => Array.isArray(p) && p.length === 2 && p.every((x) => typeof x === 'number' && Number.isFinite(x)))))
        return 'choice must be a non-empty list of [value, weight] with finite numbers';
      const pairs = v as [number, number][];
      if (pairs.some(([, w]) => w < 0)) return 'choice weights must be ≥ 0';
      if (!(pairs.reduce((t, [, w]) => t + w, 0) > 0)) return 'choice weights must add up to more than 0';
      return null;
    }
    case 'gamma':
    case 'weibull':
      return nums(2) && (v as number[])[0]! > 0 && (v as number[])[1]! >= 0 ? null : `${k} must be [shape, scale] with shape > 0 and scale ≥ 0`;
    case 'erlang':
      return nums(2) && Number.isInteger((v as number[])[0]) && (v as number[])[0]! >= 1 && (v as number[])[1]! >= 0 ? null : 'erlang must be [k, mean] with k a whole number ≥ 1 and mean ≥ 0';
    case 'beta': {
      const [a, b, lo, hi] = v as number[];
      return nums(4) && a! > 0 && b! > 0 && lo! <= hi! ? null : 'beta must be [alpha, beta, min, max] with alpha > 0, beta > 0 and min ≤ max';
    }
    case 'empirical':
      if (!(Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === 'number' && Number.isFinite(x)))) return 'empirical must be a non-empty list of finite numbers';
      return o.smooth === undefined || typeof o.smooth === 'boolean' ? null : 'empirical smooth must be true or false';
    default:
      return `unknown distribution "${k}"`;
  }
}

function safeJson(d: unknown): string {
  try {
    return JSON.stringify(d) ?? String(d);
  } catch {
    return String(d);
  }
}

function gauss(rng: Rng): number {
  // Box-Muller
  const u = 1 - rng.next();
  const v = rng.next();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/**
 * The log of a Gamma(a, 1) draw: Marsaglia and Tsang (2000), with a draw for
 * a + 1 times u^(1/a) when a < 1. In logs so that tiny shapes, whose draws
 * fall below the smallest number, still give a usable value.
 */
function lnGammaDraw(a: number, rng: Rng): number {
  let boost = 0;
  if (a < 1) {
    boost = Math.log(1 - rng.next()) / a;
    a++;
  }
  const d = a - 1 / 3;
  const c = 1 / Math.sqrt(9 * d);
  for (;;) {
    const x = gauss(rng);
    const v = (1 + c * x) ** 3;
    if (v > 0 && Math.log(1 - rng.next()) < (x * x) / 2 + d * (1 - v + Math.log(v))) return boost + Math.log(d * v);
  }
}

/** ln Γ(x) for x > 0 (Stirling's series after moving x to 10 or more; error below 1e-10). @internal */
export function lnGamma(x: number): number {
  let p = 1;
  for (; x < 10; x++) p *= x;
  return (x - 0.5) * Math.log(x) - x + 0.9189385332046728 + 1 / (12 * x) - 1 / (360 * x ** 3) + 1 / (1260 * x ** 5) - Math.log(p);
}
