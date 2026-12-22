import { type DecisionVariable, type EvaluateOptions, type Evaluation, type OptimizeOptions, type OptimizeResult, evaluateBatch, optimize } from '../ai/optimize.js';

export interface CalibrationTarget {
  /** KPI name in the scenario. */
  kpi: string;
  /** The observed value. */
  observed: number;
  /** Weight in the fit. Default 1. */
  weight?: number;
}

export interface CalibrateOptions {
  /** Seeds for fitting. Default [1, 2, 3]. */
  seeds?: number[];
  /** Different seeds to report the error of the fitted model on (holdout): none may be in `seeds`. Default [101, 102, 103]. */
  holdoutSeeds?: number[];
  duration?: number;
  /** Runs allowed for the search. Default 300. */
  budget?: number;
  /** The optimiser's seed. Default 1. */
  seed?: number;
}

export interface Calibration {
  /** The fitted values by variable name. */
  values: Record<string, unknown>;
  /** Per target: observed, simulated (fit seeds and holdout seeds) and relative error. */
  targets: { kpi: string; observed: number; fitted: number; holdout: number; error: number; holdoutError: number }[];
  /** Weighted mean squared relative error on the fit seeds, and on the holdout seeds. */
  loss: number;
  holdoutLoss: number;
  evaluated: number;
  /**
   * How tightly the data pin each variable down: the range of its values over
   * the best tenth of the evaluated candidates (at least 5, or all of them
   * when fewer were evaluated), with their losses.
   * A wide range means several values fit about as well (the variable is
   * poorly identified by these targets).
   */
  spread: { variables: Record<string, { min: number; max: number } | { values: unknown[] }>; candidates: number; worstLoss: number };
}

const loss = (kpis: Record<string, number>, targets: readonly CalibrationTarget[], who = 'calibrate') => {
  let sum = 0;
  let w = 0;
  for (const t of targets) {
    const v = kpis[t.kpi];
    if (v === undefined) {
      const have = Object.keys(kpis);
      throw new Error(`${who}: no KPI "${t.kpi}" (${have.length ? `the KPIs are ${have.map((k) => `"${k}"`).join(', ')}` : 'the scenario has no KPIs'})`);
    }
    const e = (v - t.observed) / (Math.abs(t.observed) || 1);
    sum += (t.weight ?? 1) * e * e;
    w += t.weight ?? 1;
  }
  return sum / w;
};

const means = (e: Evaluation) => Object.fromEntries(Object.entries(e.kpis).map(([k, s]) => [k, s.mean]));

function spreadOf(history: readonly Evaluation[], vars: readonly DecisionVariable[]): Calibration['spread'] {
  const best = [...history].sort((a, b) => a.objective.mean - b.objective.mean).slice(0, Math.max(5, Math.ceil(history.length / 10)));
  const variables: Calibration['spread']['variables'] = {};
  for (const v of vars) {
    const xs = best.map((e) => e.values[v.name]);
    variables[v.name] = xs.every((x) => typeof x === 'number') ? { min: Math.min(...(xs as number[])), max: Math.max(...(xs as number[])) } : { values: [...new Set(xs)] };
  }
  return { variables, candidates: best.length, worstLoss: best.length ? best[best.length - 1]!.objective.mean : NaN };
}

/**
 * Whole-system calibration: find values of the decision variables (rates,
 * process times, speeds, counts) for which the scenario's KPIs match observed
 * ones, by minimising the mean squared relative error with CMA-ES over common
 * seeds. Reports the error on separate holdout seeds as well, so a fit that only
 * matches its own random draws shows up.
 */
export function calibrate(scenario: unknown, vars: readonly DecisionVariable[], targets: readonly CalibrationTarget[], opts: CalibrateOptions = {}): Calibration {
  return calibrateWith('calibrate', (v, o) => optimize(scenario, v, o), (v, c, o) => evaluateBatch(scenario, v, c, o), vars, targets, opts);
}

/**
 * `calibrate` with another way to search and run candidates (e.g. a scenario
 * with its operations file). `who` starts every error message.
 * @internal
 */
export function calibrateWith(
  who: string,
  search: (vars: readonly DecisionVariable[], opts: OptimizeOptions) => OptimizeResult,
  evaluate: (vars: readonly DecisionVariable[], candidates: readonly Record<string, unknown>[], opts: EvaluateOptions) => Evaluation[],
  vars: readonly DecisionVariable[],
  targets: readonly CalibrationTarget[],
  opts: CalibrateOptions = {},
): Calibration {
  if (!Array.isArray(targets) || !targets.length) throw new Error(`${who}: no targets (give a list of { kpi, observed, weight? })`);
  // Bad targets are refused here, naming the target, not deep inside the search.
  targets.forEach((t, i) => {
    if (!t || typeof t !== 'object') throw new Error(`${who}: targets[${i}] must be an object { kpi, observed, weight? }`);
    if (typeof t.kpi !== 'string' || !t.kpi) throw new Error(`${who}: targets[${i}].kpi must be a KPI name`);
    if (typeof t.observed !== 'number' || !Number.isFinite(t.observed)) throw new Error(`${who}: targets[${i}] ("${t.kpi}"): observed must be a finite number, got ${String(t.observed)}`);
    if (t.weight !== undefined && !(typeof t.weight === 'number' && Number.isFinite(t.weight) && t.weight > 0))
      throw new Error(`${who}: targets[${i}] ("${t.kpi}"): weight must be a number greater than 0, got ${String(t.weight)}`);
  });
  if (!opts || typeof opts !== 'object' || Array.isArray(opts)) throw new Error(`${who}: options must be an object { seeds, holdoutSeeds, duration, budget, seed }`);
  // A misspelt option (budjet) would otherwise be ignored and its default used.
  const OPTS = ['seeds', 'holdoutSeeds', 'duration', 'budget', 'seed'];
  for (const k of Object.keys(opts)) if (!OPTS.includes(k)) throw new Error(`${who}: unknown option "${k}" (options: ${OPTS.join(', ')})`);
  targets.forEach((t, i) => {
    for (const k of Object.keys(t)) if (!['kpi', 'observed', 'weight'].includes(k)) throw new Error(`${who}: targets[${i}] ("${t.kpi}"): unknown key "${k}" (a target is { kpi, observed, weight? })`);
  });
  const fitSeeds = opts.seeds ?? [1, 2, 3];
  const holdSeeds = opts.holdoutSeeds ?? [101, 102, 103];
  for (const [name, list] of [['seeds', fitSeeds], ['holdoutSeeds', holdSeeds]] as const) {
    if (!Array.isArray(list) || !list.length) throw new Error(`${who}: ${name} must be a non-empty list of seeds`);
    const seen = new Set<unknown>();
    list.forEach((x, i) => {
      if (seen.has(x)) throw new Error(`${who}: ${name}[${i}]: seed ${String(x)} is listed twice; repeated seeds are not independent replications`);
      seen.add(x);
    });
  }
  // The holdout error is only a check on new runs if none of its seeds was fitted to.
  const shared = holdSeeds.filter((x) => fitSeeds.includes(x));
  if (shared.length) throw new Error(`${who}: holdoutSeeds must differ from seeds (both have ${shared.join(', ')}): the holdout error would measure the runs the fit was tuned on`);
  if (!Array.isArray(vars) || !vars.length) throw new Error(`${who}: no variables to fit (give a list of decision variables, such as { name, path, min, max })`);
  // Errors from the search and the runs under it (optimize:, evaluateBatch:, CmaEs:) are given as this function's own.
  const own = <T>(f: () => T): T => {
    try {
      return f();
    } catch (e) {
      if (e instanceof Error && /^(optimize|evaluateBatch|CmaEs): /.test(e.message)) throw new Error(`${who}: ${e.message.replace(/^(optimize|evaluateBatch|CmaEs): /, '')}`, { cause: e });
      throw e;
    }
  };
  const r = own(() => search(vars, {
    seeds: fitSeeds,
    duration: opts.duration,
    budget: opts.budget ?? 300,
    seed: opts.seed ?? 1,
    objective: (kpis) => loss(kpis, targets, who),
  }));
  const fit = means(r.best);
  const [hold] = own(() => evaluate(vars, [r.best.values], { seeds: holdSeeds, duration: opts.duration, objective: (k) => loss(k, targets, who) }));
  const ho = means(hold!);
  const rel = (v: number, o: number) => (v - o) / (Math.abs(o) || 1);
  return {
    values: r.best.values,
    targets: targets.map((t) => ({ kpi: t.kpi, observed: t.observed, fitted: fit[t.kpi]!, holdout: ho[t.kpi]!, error: rel(fit[t.kpi]!, t.observed), holdoutError: rel(ho[t.kpi]!, t.observed) })),
    loss: loss(fit, targets, who),
    holdoutLoss: loss(ho, targets, who),
    evaluated: r.history.length,
    spread: spreadOf(r.history, vars),
  };
}
