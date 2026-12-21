import { Rng } from '../core/rng.js';
import { assertKnownKeys, pickKeys } from '../core/keys.js';
import { checkSeeds } from '../scenario/options.js';
import { type DecisionVariable, EVALUATE_KEYS, type EvaluateOptions, type Evaluation, checkVariables, decodeValue, evaluateBatch } from './optimize.js';

/** Predicts an objective from a point in unit space ([0, 1] per variable). */
export interface Surrogate {
  predict(x: readonly number[]): { mean: number; sd: number };
}

function cholesky(A: number[][]): number[][] | null {
  const n = A.length;
  const L = A.map(() => new Array<number>(n).fill(0));
  for (let i = 0; i < n; i++)
    for (let j = 0; j <= i; j++) {
      let s = A[i]![j]!;
      for (let k = 0; k < j; k++) s -= L[i]![k]! * L[j]![k]!;
      if (i === j) {
        if (s <= 0) return null;
        L[i]![i] = Math.sqrt(s);
      } else L[i]![j] = s / L[j]![j]!;
    }
  return L;
}
const solveL = (L: number[][], b: number[]) => {
  const y = b.slice();
  for (let i = 0; i < y.length; i++) {
    for (let k = 0; k < i; k++) y[i]! -= L[i]![k]! * y[k]!;
    y[i]! /= L[i]![i]!;
  }
  return y;
};
const solveLT = (L: number[][], b: number[]) => {
  const x = b.slice();
  for (let i = x.length - 1; i >= 0; i--) {
    for (let k = i + 1; k < x.length; k++) x[i]! -= L[k]![i]! * x[k]!;
    x[i]! /= L[i]![i]!;
  }
  return x;
};

/** A fitted Gaussian process, with its leave-one-out error. */
export interface GaussianProcess extends Surrogate {
  lengthscale: number;
  noise: number;
  /** Root-mean-square leave-one-out error, in objective units. */
  looRmse: number;
}

/**
 * Fit a Gaussian process (squared-exponential kernel, one length scale, noise)
 * to points in unit space by maximum marginal likelihood over a small grid.
 * Deterministic: no random restarts. Fine for the tens to a few hundred
 * evaluations an optimisation makes.
 */
export function fitGaussianProcess(X: readonly (readonly number[])[], y: readonly number[]): GaussianProcess {
  const n = X.length;
  if (!Array.isArray(X as unknown) || !Array.isArray(y as unknown)) throw new TypeError('fitGaussianProcess: X must be a list of points and y a list of values');
  if (n < 2 || y.length !== n) throw new Error('fitGaussianProcess: need at least 2 points, one value each');
  // A NaN or a ragged point would give a model that predicts NaN (or a wrong distance) with no error.
  const dim = Array.isArray(X[0] as unknown) ? X[0]!.length : 0;
  X.forEach((p, i) => {
    if (!Array.isArray(p as unknown) || p.length !== dim || !dim) throw new Error(`fitGaussianProcess: X[${i}] must be a list of ${dim || 'at least 1'} numbers, like X[0] (got ${Array.isArray(p as unknown) ? `${p.length} numbers` : JSON.stringify(p) ?? String(p)})`);
    p.forEach((v, k) => {
      if (!(typeof v === 'number' && Number.isFinite(v))) throw new Error(`fitGaussianProcess: X[${i}][${k}] is ${typeof v === 'number' ? String(v) : JSON.stringify(v) ?? String(v)}, not a finite number`);
    });
  });
  y.forEach((v, i) => {
    if (!(typeof v === 'number' && Number.isFinite(v))) throw new Error(`fitGaussianProcess: y[${i}] is ${typeof v === 'number' ? String(v) : JSON.stringify(v) ?? String(v)}, not a finite number`);
  });
  const mu = y.reduce((a, b) => a + b, 0) / n;
  const sy = Math.sqrt(y.reduce((a, b) => a + (b - mu) ** 2, 0) / n) || 1;
  const z = y.map((v) => (v - mu) / sy);
  const d2 = X.map((a) => X.map((b) => a.reduce((s, ai, k) => s + (ai - b[k]!) ** 2, 0)));
  let best: { l: number; s: number; L: number[][]; alpha: number[]; ll: number } | null = null;
  for (const l of [0.05, 0.1, 0.2, 0.3, 0.5, 0.8, 1.2, 2])
    for (const s of [1e-6, 1e-4, 1e-3, 1e-2, 0.03, 0.1, 0.3]) {
      const K = d2.map((row, i) => row.map((d, j) => Math.exp(-d / (2 * l * l)) + (i === j ? s + 1e-9 : 0)));
      const L = cholesky(K);
      if (!L) continue;
      const alpha = solveLT(L, solveL(L, z));
      let ll = -0.5 * z.reduce((a, zi, i) => a + zi * alpha[i]!, 0);
      for (let i = 0; i < n; i++) ll -= Math.log(L[i]![i]!);
      if (!best || ll > best.ll) best = { l, s, L, alpha, ll };
    }
  if (!best) throw new Error('fitGaussianProcess: could not fit (duplicate points with different values?)');
  const { l, s, L, alpha } = best;
  // Leave-one-out residuals in closed form: alpha_i / (K^-1)_ii.
  let loo = 0;
  for (let i = 0; i < n; i++) {
    const e = new Array<number>(n).fill(0);
    e[i] = 1;
    const kinv = solveLT(L, solveL(L, e))[i]!;
    loo += ((alpha[i]! / kinv) * sy) ** 2;
  }
  const Xs = X.map((r) => r.slice());
  return {
    lengthscale: l,
    noise: s,
    looRmse: Math.sqrt(loo / n),
    predict(x) {
      // A point of another length would compute a distance over the wrong coordinates and return NaN or a wrong value with no error.
      if (!Array.isArray(x as unknown) || x.length !== dim) throw new Error(`fitGaussianProcess: predict needs a point of ${dim} number${dim === 1 ? '' : 's'}, like the fitted X (got ${Array.isArray(x as unknown) ? `${x.length}` : JSON.stringify(x) ?? String(x)})`);
      const k = Xs.map((a) => Math.exp(-a.reduce((t, ai, j) => t + (ai - x[j]!) ** 2, 0) / (2 * l * l)));
      const m = k.reduce((a, ki, i) => a + ki * alpha[i]!, 0);
      const v = solveL(L, k);
      const varz = Math.max(1e-12, 1 - v.reduce((a, b) => a + b * b, 0));
      return { mean: mu + sy * m, sd: sy * Math.sqrt(varz) };
    },
  };
}

const erf = (x: number) => {
  const sgn = Math.sign(x);
  const a = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * a);
  return sgn * (1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-a * a));
};
const expectedImprovement = (best: number, m: number, sd: number) => {
  if (sd <= 1e-12) return Math.max(0, best - m);
  const u = (best - m) / sd;
  return (best - m) * 0.5 * (1 + erf(u / Math.SQRT2)) + sd * Math.exp(-u * u / 2) / Math.sqrt(2 * Math.PI);
};

export interface SurrogateSearchOptions extends EvaluateOptions {
  /** Runs allowed in total (candidates × seeds). Default 120. */
  budget?: number;
  /** Candidates simulated before the first fit. Default max(6, 2 × variables + 2). */
  initial?: number;
  /** Random points the surrogate screens per step. Default 2000. */
  screen?: number;
  /** Seed for sampling. Default 1. */
  seed?: number;
  /** Build another surrogate (for example an ONNX model) from the points so far. Default: a Gaussian process. */
  fit?: (X: number[][], y: number[]) => Surrogate;
}

export interface SurrogateSearchResult {
  /** The best candidate, as simulated (every pick is confirmed by the full simulation). */
  best: Evaluation;
  history: Evaluation[];
  /** The last surrogate, and its leave-one-out error when it is a Gaussian process. */
  surrogate: Surrogate;
  looRmse: number | null;
}

/**
 * Surrogate-assisted search (Bayesian optimisation): simulate a spread of
 * starting candidates, fit a fast stand-in model of the objective, let it
 * screen thousands of points and pick the most promising by expected
 * improvement, simulate that, and repeat. Every reported value comes from the
 * full simulation; the surrogate only chooses what to simulate next. Needs
 * bounds on every variable (min and max, or choices).
 */
export function surrogateSearch(scenario: unknown, vars: readonly DecisionVariable[], opts: SurrogateSearchOptions = {}): SurrogateSearchResult {
  if (!Array.isArray(vars)) throw new Error('surrogateSearch: vars must be a list of decision variables');
  if (opts === null || typeof opts !== 'object' || Array.isArray(opts)) throw new Error('surrogateSearch: options must be an object');
  assertKnownKeys(opts, [...EVALUATE_KEYS, 'budget', 'initial', 'screen', 'seed', 'fit'], 'surrogateSearch');
  const d = vars.length;
  if (!d) throw new Error('surrogateSearch: give at least one variable');
  for (const v of vars) {
    if (v.type === 'choice') {
      if (!v.choices?.length) throw new Error(`surrogateSearch: ${v.name} needs choices`);
    } else if (v.min === undefined || v.max === undefined || !(v.max >= v.min)) throw new Error(`surrogateSearch: ${v.name} needs min and max (min ≤ max)`);
  }
  checkVariables(vars);
  const seeds = opts.seeds ?? [1, 2, 3];
  if (!Array.isArray(seeds) || !seeds.length) throw new Error('surrogateSearch: seeds must list at least one seed');
  // Its own name in these errors, not evaluateBatch's.
  checkSeeds(seeds, 'surrogateSearch');
  if (opts.maximize != null && typeof opts.maximize !== 'boolean') throw new Error(`surrogateSearch: maximize must be true or false (got ${JSON.stringify(opts.maximize) ?? String(opts.maximize)})`);
  // NaN or a string would make every budget comparison false (no limit, no search); 0 or -3 initial candidates, or 0 screened points, would silently search nothing.
  for (const k of ['budget', 'initial', 'screen'] as const) {
    const v = opts[k];
    if (v !== undefined && !(Number.isInteger(v) && v > 0)) throw new Error(`surrogateSearch: ${k} must be a whole number > 0, not ${typeof v === 'string' ? JSON.stringify(v) : String(v)}`);
  }
  if (opts.fit !== undefined && typeof opts.fit !== 'function') throw new Error('surrogateSearch: fit must be a function (X, y) => surrogate with predict(x)');
  const budget = opts.budget ?? 120;
  // A space of one point (every variable has a single value) needs one candidate; anything else needs two to fit a surrogate.
  const single = vars.every((v) => (v.type === 'choice' ? v.choices!.length === 1 : v.max === v.min || (v.type === 'int' && Math.round(v.min!) === Math.round(v.max!))));
  const need = single ? 1 : 2;
  if (budget < need * seeds.length)
    throw new Error(`surrogateSearch: a budget of ${budget} runs can't cover ${need} starting candidate${need > 1 ? 's' : ''} × ${seeds.length} seed${seeds.length > 1 ? 's' : ''} (needs at least ${need * seeds.length})`);
  const sign = opts.maximize ? -1 : 1;
  const rng = new Rng(opts.seed ?? 1);
  const toValue = (u: number[]) =>
    u.map((x, i) => {
      const v = vars[i]!;
      const c = Math.min(1, Math.max(0, x));
      return v.type === 'choice' ? Math.round(c * (v.choices!.length - 1)) : (decodeValue(v, v.min! + c * (v.max! - v.min!)) as number);
    });
  const toUnit = (x: number[]) => x.map((xi, i) => {
    const v = vars[i]!;
    return v.type === 'choice' ? (v.choices!.length > 1 ? xi / (v.choices!.length - 1) : 0.5) : v.max! > v.min! ? (xi - v.min!) / (v.max! - v.min!) : 0.5;
  });
  const seen = new Map<string, Evaluation>();
  const history: Evaluation[] = [];
  const X: number[][] = [];
  const y: number[] = [];
  let runs = 0;
  const simulate = (u: number[]): boolean => {
    const x = toValue(u);
    const key = JSON.stringify(x);
    if (seen.has(key)) return false;
    if (runs + seeds.length > budget) return false;
    const e = evaluateBatch(scenario, vars, [x], { ...pickKeys(opts, EVALUATE_KEYS), seeds })[0]!;
    runs += seeds.length;
    seen.set(key, e);
    history.push(e);
    X.push(toUnit(x));
    y.push(sign * e.objective.mean);
    return true;
  };
  // Latin hypercube start.
  const n0 = opts.initial ?? Math.max(6, 2 * d + 2);
  const perms = vars.map(() => {
    const p = Array.from({ length: n0 }, (_, i) => i);
    for (let i = n0 - 1; i > 0; i--) {
      const j = Math.floor(rng.next() * (i + 1));
      [p[i], p[j]] = [p[j]!, p[i]!];
    }
    return p;
  });
  for (let i = 0; i < n0; i++) simulate(vars.map((_, k) => (perms[k]![i]! + rng.next()) / n0));
  // Small discrete spaces can repeat a point; try a few random ones to get the two a fit needs.
  for (let tries = 0; X.length < need && tries < 1000 && runs + seeds.length <= budget; tries++) simulate(vars.map(() => rng.next()));
  if (single) {
    const only = { predict: () => ({ mean: history[0]!.objective.mean, sd: 0 }) };
    return { best: history[0]!, history, surrogate: only, looRmse: null };
  }
  if (X.length < 2) throw new Error(`surrogateSearch: only ${X.length} distinct candidate${X.length === 1 ? '' : 's'} could be simulated within the budget of ${budget} runs; a surrogate needs at least 2`);
  const fit = opts.fit ?? fitGaussianProcess;
  let model: Surrogate = fit(X, y);
  let stale = 0;
  while (runs + seeds.length <= budget && stale < 20) {
    const bestY = Math.min(...y);
    const bestU = X[y.indexOf(bestY)]!;
    let pick: number[] | null = null;
    let pickEi = -1;
    const n = opts.screen ?? 2000;
    for (let i = 0; i < n; i++) {
      // Half global, half near the best so far.
      const u = i % 2 ? vars.map(() => rng.next()) : bestU.map((b) => Math.min(1, Math.max(0, b + 0.15 * (rng.next() * 2 - 1))));
      const snapped = toUnit(toValue(u));
      if (seen.has(JSON.stringify(toValue(u)))) continue;
      const p = model.predict(snapped);
      // A NaN would never beat pickEi, so the search would stop after the starting points with no error.
      if (!p || !Number.isFinite(p.mean) || !Number.isFinite(p.sd) || p.sd < 0) throw new Error(`surrogateSearch: the surrogate's predict returned ${JSON.stringify(p && { mean: String(p.mean), sd: String(p.sd) })}; it must return a finite mean and a finite sd of 0 or more`);
      const ei = expectedImprovement(bestY, p.mean, p.sd);
      if (ei > pickEi) {
        pickEi = ei;
        pick = snapped;
      }
    }
    if (!pick || !simulate(pick)) {
      stale++;
      if (!pick) break;
      continue;
    }
    stale = 0;
    model = fit(X, y);
  }
  const best = history.reduce((a, b) => (sign * b.objective.mean < sign * a.objective.mean ? b : a));
  return { best, history, surrogate: model, looRmse: 'looRmse' in model ? (model as GaussianProcess).looRmse : null };
}
