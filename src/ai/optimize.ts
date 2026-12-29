import type { KpiDef } from '../core/export.js';
import { assertKnownKeys, pickKeys } from '../core/keys.js';
import { Rng } from '../core/rng.js';
import { Simulation } from '../core/simulation.js';
import { type BuiltScenario, buildScenario } from '../scenario/build.js';
import { type Summary, summaryOf } from '../scenario/replicate.js';
import { checkLevel, checkSeeds, checkWarmup } from '../scenario/options.js';
import { SCENARIO_LIMITS, assertScenario } from '../scenario/validate.js';
import { runMeasured } from '../scenario/warmup.js';

/** Something in a scenario an optimiser may change. */
export interface DecisionVariable {
  name: string;
  /**
   * Where it is: dot-separated keys, with `[n]` for a list index and
   * `[id=x]` for the list item with that id. E.g. `nodes[id=pick1].capacity`,
   * `demand.rate`, `nodes[id=forklifts].vehicles`, `failures[0].mttr`.
   */
  path: string;
  /** `int`, `float` (default) or `choice`. */
  type?: 'int' | 'float' | 'choice';
  min?: number;
  max?: number;
  /** For `choice`: the values to pick from (any JSON). */
  choices?: unknown[];
}

type Json = Record<string, unknown> | unknown[];

/** Keys that would reach an object's prototype instead of a scenario value. */
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** Throw if a JSON value has a `__proto__`, `constructor` or `prototype` key anywhere (for values put into a scenario). */
function assertSafeValue(v: unknown, where: string, depth = 0): void {
  if (!v || typeof v !== 'object' || depth > 64) return;
  if (Array.isArray(v)) return v.forEach((x, i) => assertSafeValue(x, `${where}[${i}]`, depth + 1));
  for (const k of Object.keys(v)) {
    if (UNSAFE_KEYS.has(k)) throw new Error(`${where}: the key "${k}" is not allowed`);
    assertSafeValue((v as Record<string, unknown>)[k], `${where}.${k}`, depth + 1);
  }
}

/** The longest variable path read: far over any real one, and short enough that reading one stays quick. */
const MAX_PATH = 1000;

function parsePath(path: string): (string | number | { id: string })[] {
  // The pattern below takes time growing with the square of the length of some malformed paths
  // (many "[id=" with no "]"), so a path from a model or a file is bounded first.
  if (path.length > MAX_PATH) throw new Error(`Bad path "${path.slice(0, 40)}…": it is ${path.length} characters; at most ${MAX_PATH}`);
  const out: (string | number | { id: string })[] = [];
  // Bare keys, [index], ["quoted key"] (as diffScenarios writes keys with
  // dots or brackets), [id=x] and [id="quoted id"].
  const re = /([^.[\]]+)|\[(\d+)\]|\[("(?:[^"\\]|\\.)*")\]|\[id=("(?:[^"\\]|\\.)*")\]|\[id=([^\]"]+)\]/g;
  let m: RegExpExecArray | null;
  let at = 0;
  while ((m = re.exec(path))) {
    if (m.index !== at && path[at] !== '.') throw new Error(`Bad path "${path}" near position ${at}`);
    if (m[1] !== undefined) out.push(m[1]);
    else if (m[2] !== undefined) out.push(Number(m[2]));
    else if (m[3] !== undefined) out.push(JSON.parse(m[3]) as string);
    else if (m[4] !== undefined) out.push({ id: JSON.parse(m[4]) as string });
    else out.push({ id: m[5]! });
    at = re.lastIndex;
    if (path[at] === '.') at++;
  }
  if (!out.length || at !== path.length) throw new Error(`Bad path "${path}"`);
  for (const k of out) if (typeof k === 'string' && UNSAFE_KEYS.has(k)) throw new Error(`Bad path "${path}": "${k}" is not allowed in a path (it would reach the object prototype)`);
  return out;
}

/** Set the value at a variable's path in a copy of the scenario (throws if the place doesn't exist). */
function setAt(root: Json, path: string, value: unknown): void {
  const keys = parsePath(path);
  let o: unknown = root;
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i]!;
    const last = i === keys.length - 1;
    if (typeof k === 'object') {
      if (!Array.isArray(o)) throw new Error(`${path}: [id=${k.id}] needs a list`);
      const j = o.findIndex((x) => x && typeof x === 'object' && (x as { id?: unknown }).id === k.id);
      if (j < 0) throw new Error(`${path}: no item with id "${k.id}"`);
      if (last) o[j] = value;
      else o = o[j];
    } else {
      if (!o || typeof o !== 'object') throw new Error(`${path}: "${String(k)}" is not inside an object or list`);
      const c = o as Record<string | number, unknown>;
      // In a list only an index: "length" would cut the list short.
      if (Array.isArray(o) && !(typeof k === 'number' || /^\d+$/.test(k))) throw new Error(`${path}: "${k}" is not an index into a list`);
      if (last) c[k] = value;
      else {
        if (!Object.hasOwn(c, k)) throw new Error(`${path}: no "${String(k)}"`);
        o = c[k];
      }
    }
  }
}

/** A value for each variable, from a number (for `choice`: the index). Clamps to the bounds; rounds `int` and `choice`. */
export function decodeValue(v: DecisionVariable, x: number): unknown {
  if (v.type === 'choice') {
    const n = v.choices?.length ?? 0;
    if (!n) throw new Error(`${v.name}: choice needs choices`);
    return v.choices![Math.min(n - 1, Math.max(0, Math.round(x)))];
  }
  let y = x;
  if (v.min !== undefined) y = Math.max(v.min, y);
  if (v.max !== undefined) y = Math.min(v.max, y);
  return v.type === 'int' ? Math.round(y) : y;
}

const VARIABLE_KEYS = ['name', 'path', 'type', 'min', 'max', 'choices'];
/** The options of `evaluateBatch`, `optimize` (with `CmaEs`) and `surrogateSearch`: a misspelt one is an error, not a silent default. */
export const EVALUATE_KEYS = ['seeds', 'duration', 'objective', 'maximize', 'level', 'warmup'];
const CMA_KEYS = ['seed', 'popSize', 'sigma', 'start'];

/** Check a variable's shape: a safe name and path, and bounds or choices that make sense. */
function checkVariable(v: DecisionVariable, i: number): void {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(`variables[${i}]: must be { name, path, … }`);
  // A misspelt bound ("mni") would otherwise leave the variable unbounded on that side.
  assertKnownKeys(v, VARIABLE_KEYS, `variables[${i}]${typeof v.name === 'string' && v.name ? ` (${v.name})` : ''}`, 'key');
  if (typeof v.name !== 'string' || !v.name) throw new Error(`variables[${i}]: name must be a non-empty string`);
  if (UNSAFE_KEYS.has(v.name)) throw new Error(`variables[${i}]: the name "${v.name}" is not allowed`);
  if (typeof v.path !== 'string' || !v.path) throw new Error(`${v.name}: path must be a non-empty string`);
  parsePath(v.path);
  if (v.type !== undefined && v.type !== 'int' && v.type !== 'float' && v.type !== 'choice') throw new Error(`${v.name}: type must be "int", "float" or "choice", not ${JSON.stringify(v.type)}`);
  if (v.type === 'choice') {
    if (!Array.isArray(v.choices) || !v.choices.length) throw new Error(`${v.name}: choice needs choices`);
    assertSafeValue(v.choices, `${v.name}.choices`);
  }
  for (const b of ['min', 'max'] as const) if (v[b] !== undefined && !Number.isFinite(v[b])) throw new Error(`${v.name}: ${b} must be a finite number, not ${String(v[b])}`);
  if (v.min !== undefined && v.max !== undefined && v.min > v.max) throw new Error(`${v.name}: min (${v.min}) is greater than max (${v.max})`);
  // Rounding a value inside [0.4, 3] can give 0, outside the range: whole bounds only.
  if (v.type === 'int') for (const b of ['min', 'max'] as const) if (v[b] !== undefined && !Number.isInteger(v[b])) throw new Error(`${v.name}: an int variable needs whole-number bounds; ${b} is ${v[b]} (use ${b === 'min' ? Math.ceil(v[b]!) : Math.floor(v[b]!)})`);
}

/** Check every variable, and that no two share a name (values are reported, and can be given, by name). */
export function checkVariables(vars: readonly DecisionVariable[]): void {
  vars.forEach(checkVariable);
  const seen = new Map<string, number>();
  vars.forEach((v, i) => {
    const j = seen.get(v.name);
    if (j !== undefined) throw new Error(`variables[${i}]: the name "${v.name}" is already used by variables[${j}]; names must be unique`);
    seen.set(v.name, i);
  });
}

/**
 * Check a candidate value for a variable, given as a number: finite, within
 * `min`–`max`, and for `choice` an index into `choices` (rounded).
 */
function checkCandidate(v: DecisionVariable, x: number): void {
  if (!Number.isFinite(x)) throw new Error(`${v.name}: value ${String(x)} is not a finite number`);
  if (v.type === 'choice') {
    const n = v.choices!.length;
    const j = Math.round(x);
    if (j < 0 || j >= n) throw new Error(`${v.name}: choice index ${x} is out of range (0 to ${n - 1})`);
    return;
  }
  const lo = v.min ?? -Infinity;
  const hi = v.max ?? Infinity;
  const tol = 1e-9 * Math.max(1, Math.abs(lo), Math.abs(hi));
  if (x < lo - tol || x > hi + tol) throw new Error(`${v.name}: value ${x} is outside its range [${v.min ?? '-∞'}, ${v.max ?? '∞'}]`);
}

/**
 * A copy of the scenario with the variables set. Numbers are checked against
 * the variable's range (an error if outside) and then decoded with
 * `decodeValue` (integers and choice indices are rounded). In an object by
 * name, a choice may also be given as one of its values (as
 * `Evaluation.values` reports it). Paths and values may not use the keys
 * `__proto__`, `constructor` or `prototype`.
 */
export function applyVariables(scenario: unknown, vars: readonly DecisionVariable[], values: readonly number[] | Record<string, unknown>): unknown {
  return applyDecoded(scenario, vars, values).spec;
}

/** `applyVariables`, also returning the decoded values by name. */
function applyDecoded(scenario: unknown, vars: readonly DecisionVariable[], values: readonly unknown[] | Record<string, unknown>): { spec: unknown; values: Record<string, unknown> } {
  if (!Array.isArray(vars)) throw new Error('applyVariables: vars must be a list of decision variables');
  checkVariables(vars);
  const byName = !Array.isArray(values);
  if (!byName) {
    if (values.length !== vars.length) throw new Error(`applyVariables: the candidate has ${values.length} value${values.length === 1 ? '' : 's'} but there ${vars.length === 1 ? 'is 1 variable' : `are ${vars.length} variables`} (${vars.map((v) => v.name).join(', ')})`);
  } else if (!values || typeof values !== 'object') throw new Error('applyVariables: values must be a list (in variable order) or an object by variable name');
  else for (const k of Object.keys(values)) if (!vars.some((v) => v.name === k)) throw new Error(`applyVariables: no variable named "${k}" (variables: ${vars.map((v) => v.name).join(', ')})`);
  const s = structuredClone(scenario) as Json;
  const decoded: Record<string, unknown> = {};
  vars.forEach((v, i) => {
    const rec = values as Record<string, unknown>;
    const raw = byName ? (Object.hasOwn(rec, v.name) ? rec[v.name] : undefined) : (values as readonly unknown[])[i];
    if (raw === undefined) throw new Error(`No value for ${v.name}`);
    let value: unknown;
    if (byName && v.type === 'choice' && v.choices!.some((c: unknown) => JSON.stringify(c) === JSON.stringify(raw))) value = raw;
    else if (typeof raw === 'number') {
      checkCandidate(v, raw);
      value = decodeValue(v, raw);
    } else {
      // Not a number, and (by name) not one of the choices: refuse it, never apply it unchecked.
      assertSafeValue(raw, v.name);
      const shown = (x: unknown) => (JSON.stringify(x) ?? String(x)).slice(0, 200);
      throw new Error(v.type === 'choice' ? `${v.name}: ${shown(raw)} is not one of its choices ${shown(v.choices)}, nor a choice index` : `${v.name}: takes a number (${v.type ?? 'float'}), not ${shown(raw)}`);
    }
    setAt(s, v.path, value);
    decoded[v.name] = value;
  });
  return { spec: s, values: decoded };
}

export interface EvaluateOptions {
  /** Seeds, the same for every candidate (common random numbers). Default [1, 2, 3]. */
  seeds?: number[];
  /** Seconds per run. Default: the scenario's duration, else 3600. */
  duration?: number;
  /**
   * Seconds at the start of each run that are not measured: the scenario's
   * KPIs cover (warmup, duration], as in `compareScenarios`, so a candidate
   * is judged on the system once it is working, not on its empty start. The
   * runs are the same either way. Default 0.
   */
  warmup?: number;
  /**
   * What to minimise: a KPI name, or a function of the KPI values and the
   * candidate's variable values (by name). Default: the first KPI.
   */
  objective?: string | ((kpis: Record<string, number>, values: Record<string, unknown>) => number);
  /**
   * Maximise instead. Default false. Used by `optimize` and `surrogateSearch`
   * to choose the best; `evaluateBatch` ignores it (it only reports the
   * objective as computed, whichever way it is to be optimised).
   */
  maximize?: boolean;
  /** Confidence level for the summaries. Default 0.95. */
  level?: number;
}

export interface Evaluation {
  /** The candidate's values, decoded, by variable name. */
  values: Record<string, unknown>;
  /** The objective over the seeds. */
  objective: Summary;
  /** Objective per seed, in seed order (for pairing). */
  perSeed: number[];
  /** Every KPI over the seeds. */
  kpis: Record<string, Summary>;
}

/**
 * One run of a candidate: its KPIs by name.
 * @internal
 */
export type RunCandidate = (spec: unknown, seed: number, duration?: number, warmup?: number) => { kpis: Record<string, number> };

function runOnce(spec: unknown, seed: number, duration?: number, warmup = 0): { kpis: Record<string, number> } {
  const s = assertScenario(spec);
  const sim = new Simulation({ seed, dt: s.dt, streams: s.streams });
  const built: BuiltScenario = buildScenario(sim, s);
  const values = runMeasured(sim, built, built.kpis, duration ?? s.duration ?? 3600, warmup);
  return { kpis: Object.fromEntries(built.kpis.map((k: KpiDef, i) => [k.name, values[i]!])) };
}

/**
 * Run each candidate over the same seeds and summarise its objective and KPIs.
 * Because every candidate sees the same seeds, differences between candidates
 * are paired: compare `perSeed` values seed by seed. The objective is reported
 * as computed; `maximize` has no effect here.
 */
export function evaluateBatch(scenario: unknown, vars: readonly DecisionVariable[], candidates: readonly (readonly number[] | Record<string, unknown>)[], opts: EvaluateOptions = {}): Evaluation[] {
  return evaluateWith(runOnce, scenario, vars, candidates, opts);
}

/**
 * `evaluateBatch` with another way to run a candidate.
 * @internal
 */
export function evaluateWith(run: RunCandidate, scenario: unknown, vars: readonly DecisionVariable[], candidates: readonly (readonly number[] | Record<string, unknown>)[], opts: EvaluateOptions): Evaluation[] {
  if (opts === null || typeof opts !== 'object' || Array.isArray(opts)) throw new Error('evaluateBatch: options must be an object');
  assertKnownKeys(opts, EVALUATE_KEYS, 'evaluateBatch');
  const seeds = opts.seeds ?? [1, 2, 3];
  if (!Array.isArray(seeds) || !seeds.length) throw new Error('evaluateBatch: seeds must list at least one seed');
  for (const s of seeds) if (!Number.isFinite(s)) throw new Error(`evaluateBatch: seed ${String(s)} is not a number`);
  // Distinct whole numbers: the same seed twice is the same run twice, a falsely narrow interval.
  checkSeeds(seeds, 'evaluateBatch');
  checkLevel(opts.level, 'evaluateBatch');
  // maximize changes nothing here (the objective is reported as computed), but "yes" or 0 is still a mistake worth naming.
  if (opts.maximize != null && typeof opts.maximize !== 'boolean') throw new Error(`evaluateBatch: maximize must be true or false (got ${JSON.stringify(opts.maximize) ?? String(opts.maximize)})`);
  if (!Array.isArray(candidates)) throw new Error('evaluateBatch: candidates must be a list');
  if (opts.duration != null && !(typeof opts.duration === 'number' && opts.duration > 0 && opts.duration <= SCENARIO_LIMITS.maxDuration)) throw new Error(`evaluateBatch: duration must be a number of seconds > 0 and at most ${SCENARIO_LIMITS.maxDuration} (30 days) (got ${String(opts.duration)})`);
  checkWarmup(opts.warmup, opts.duration ?? undefined, 'evaluateBatch');
  return candidates.map((c, ci) => {
    let applied: { spec: unknown; values: Record<string, unknown> };
    try {
      applied = applyDecoded(scenario, vars, c);
    } catch (e) {
      throw new Error(`evaluateBatch: candidates[${ci}]: ${e instanceof Error ? e.message.replace(/^applyVariables: /, '') : String(e)}`);
    }
    const { spec, values } = applied;
    const runs = seeds.map((s) => (opts.warmup ? run(spec, s, opts.duration, opts.warmup) : run(spec, s, opts.duration)));
    const names = Object.keys(runs[0]!.kpis);
    const obj = opts.objective ?? names[0];
    if (obj === undefined) throw new Error('evaluateBatch: the scenario has no KPIs; give an objective function');
    const perSeed = runs.map((r, k) => {
      const y = typeof obj === 'function' ? obj(r.kpis, values) : Object.hasOwn(r.kpis, obj) ? r.kpis[obj] : undefined;
      if (y === undefined) throw new Error(`evaluateBatch: no KPI "${obj}" (KPIs: ${names.join(', ')})`);
      // ±Infinity is refused too: the summary would have mean Infinity and a NaN half-width (null in JSON), and the optimisers can't rank it.
      if (typeof y !== 'number' || !Number.isFinite(y)) throw new Error(`evaluateBatch: candidates[${ci}]: the objective is ${typeof y === 'number' ? String(y) : typeof y}, not a finite number, for seed ${seeds[k]}`);
      return y;
    });
    return {
      values,
      objective: summaryOf(perSeed, opts.level),
      perSeed,
      kpis: Object.fromEntries(names.map((n) => [n, summaryOf(runs.map((r) => r.kpis[n]!), opts.level)])),
    };
  });
}

// ------------------------------------------------------------------ CMA-ES

export interface CmaOptions {
  /** Seed for the optimiser's own random numbers. Default 1. */
  seed?: number;
  /** Candidates per generation. Default 4 + ⌊3 ln n⌋. */
  popSize?: number;
  /** Initial step, as a share of each variable's range. Default 0.3. */
  sigma?: number;
  /** Start point, by variable (numbers in the variable's own units). Default: the middle of each range. */
  start?: number[];
}

/**
 * A small separable CMA-ES (diagonal covariance) with ask and tell, for
 * minimising over decision variables in the browser or Node. Works in [0, 1]
 * per variable (bounds needed: `min` and `max`, or `choices`); integers and
 * choices are rounded when decoded and keep a step of at least about one value.
 */
export class CmaEs {
  readonly n: number;
  readonly lambda: number;
  private readonly mu: number;
  private readonly w: number[];
  private readonly mueff: number;
  private readonly cs: number;
  private readonly ds: number;
  private readonly cc: number;
  private readonly c1: number;
  private readonly cmu: number;
  private readonly chiN: number;
  private readonly rng: Rng;
  private m: number[];
  private sigma: number;
  private C: number[];
  private ps: number[];
  private pc: number[];
  private readonly minStd: number[];
  private gen = 0;
  private asked: number[][] | null = null;
  /** The best candidate told so far (variable units) and its score. */
  best: { x: number[]; score: number } | null = null;

  constructor(
    readonly vars: readonly DecisionVariable[],
    opts: CmaOptions = {},
  ) {
    if (!Array.isArray(vars)) throw new Error('CmaEs: vars must be a list of decision variables');
    const n = vars.length;
    if (!n) throw new Error('CmaEs: no variables');
    if (opts === null || typeof opts !== 'object' || Array.isArray(opts)) throw new Error('CmaEs: options must be an object');
    assertKnownKeys(opts, CMA_KEYS, 'CmaEs');
    checkVariables(vars);
    if (opts.sigma !== undefined && !(Number.isFinite(opts.sigma) && opts.sigma > 0)) throw new Error(`CmaEs: sigma must be a number > 0 (a share of each range, e.g. 0.3), not ${opts.sigma}`);
    if (opts.popSize !== undefined && !(Number.isInteger(opts.popSize) && opts.popSize >= 2)) throw new Error(`CmaEs: popSize must be a whole number ≥ 2, not ${opts.popSize}`);
    if (opts.start !== undefined) {
      if (!Array.isArray(opts.start) || opts.start.length !== n) throw new Error(`CmaEs: start must list ${n} value${n === 1 ? '' : 's'}, one per variable`);
      vars.forEach((v, i) => checkCandidate(v, opts.start![i]!));
    }
    for (const v of vars) if (v.type !== 'choice' && (v.min === undefined || v.max === undefined || !(v.max > v.min))) throw new Error(`CmaEs: ${v.name} needs min < max`);
    this.n = n;
    this.lambda = opts.popSize ?? 4 + Math.floor(3 * Math.log(n));
    this.mu = Math.floor(this.lambda / 2);
    const raw = Array.from({ length: this.mu }, (_, i) => Math.log(this.mu + 0.5) - Math.log(i + 1));
    const sum = raw.reduce((a, b) => a + b, 0);
    this.w = raw.map((x) => x / sum);
    this.mueff = 1 / this.w.reduce((a, b) => a + b * b, 0);
    const me = this.mueff;
    this.cs = (me + 2) / (n + me + 5);
    this.ds = 1 + 2 * Math.max(0, Math.sqrt((me - 1) / (n + 1)) - 1) + this.cs;
    this.cc = (4 + me / n) / (n + 4 + (2 * me) / n);
    const c1 = 2 / ((n + 1.3) ** 2 + me);
    const cmu = Math.min(1 - c1, (2 * (me - 2 + 1 / me)) / ((n + 2) ** 2 + me));
    // Separable CMA-ES learns the diagonal faster (Ros and Hansen 2008).
    this.c1 = Math.min(1, (c1 * (n + 2)) / 3);
    this.cmu = Math.min(1 - this.c1, (cmu * (n + 2)) / 3);
    this.chiN = Math.sqrt(n) * (1 - 1 / (4 * n) + 1 / (21 * n * n));
    this.rng = new Rng(opts.seed ?? 1);
    this.m = vars.map((v, i) => (opts.start ? this.toUnit(v, opts.start[i]!) : 0.5));
    this.sigma = opts.sigma ?? 0.3;
    this.C = new Array(n).fill(1);
    this.ps = new Array(n).fill(0);
    this.pc = new Array(n).fill(0);
    this.minStd = vars.map((v) => {
      const span = v.type === 'choice' ? (v.choices?.length ?? 1) - 1 : v.max! - v.min!;
      return v.type === 'int' || v.type === 'choice' ? 0.3 / Math.max(1, span) : 0;
    });
  }

  private toUnit(v: DecisionVariable, x: number): number {
    if (v.type === 'choice') return (v.choices!.length > 1 ? x / (v.choices!.length - 1) : 0.5);
    return (x - v.min!) / (v.max! - v.min!);
  }

  /** A unit-space point in the variable's own units (an index for choices). */
  toValue(i: number, u: number): number {
    const v = this.vars[i]!;
    const c = Math.min(1, Math.max(0, u));
    if (v.type === 'choice') return Math.round(c * (v.choices!.length - 1));
    const x = v.min! + c * (v.max! - v.min!);
    return v.type === 'int' ? Math.round(x) : x;
  }

  private normal(): number {
    // Box–Muller from the optimiser's own stream.
    const u = Math.max(1e-300, this.rng.next());
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * this.rng.next());
  }

  /** The next generation's candidates, in variable units (pass each to `applyVariables`). */
  ask(): number[][] {
    const unit: number[][] = [];
    for (let k = 0; k < this.lambda; k++) unit.push(this.m.map((mi, i) => Math.min(1, Math.max(0, mi + this.sigma * Math.sqrt(this.C[i]!) * this.normal()))));
    this.asked = unit;
    return unit.map((u) => u.map((x, i) => this.toValue(i, x)));
  }

  /** Scores for the candidates `ask` returned, in the same order (lower is better). A NaN score ranks worst (as +Infinity) and never becomes `best`. */
  tell(scores: readonly number[]): void {
    const X = this.asked;
    if (!X || scores.length !== X.length) throw new Error('CmaEs: tell needs one score per asked candidate');
    this.asked = null;
    scores.forEach((s, i) => {
      if (typeof s !== 'number') throw new Error(`CmaEs: tell: score ${i} is ${typeof s}, not a number`);
    });
    // A NaN score (a failed run, an objective that couldn't be computed) ranks last, like +Infinity, and is never `best`.
    const ranked = scores.map((s) => (Number.isNaN(s) ? Infinity : s));
    const order = ranked.map((s, i) => [s, i] as const).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const [s0, i0] = order[0]!;
    if (!Number.isNaN(scores[i0]!) && (!this.best || s0 < this.best.score)) this.best = { x: X[i0]!.map((u, i) => this.toValue(i, u)), score: s0 };
    const n = this.n;
    const old = this.m;
    const m = new Array(n).fill(0);
    for (let k = 0; k < this.mu; k++) for (let i = 0; i < n; i++) m[i] += this.w[k]! * X[order[k]![1]]![i]!;
    const sig = this.sigma;
    const ym = m.map((x, i) => (x - old[i]!) / sig);
    const cs = this.cs;
    for (let i = 0; i < n; i++) this.ps[i] = (1 - cs) * this.ps[i]! + Math.sqrt(cs * (2 - cs) * this.mueff) * (ym[i]! / Math.sqrt(this.C[i]!));
    const psn = Math.sqrt(this.ps.reduce((a, b) => a + b * b, 0));
    this.gen++;
    const hs = psn / Math.sqrt(1 - (1 - cs) ** (2 * this.gen)) / this.chiN < 1.4 + 2 / (n + 1) ? 1 : 0;
    const cc = this.cc;
    for (let i = 0; i < n; i++) this.pc[i] = (1 - cc) * this.pc[i]! + hs * Math.sqrt(cc * (2 - cc) * this.mueff) * ym[i]!;
    for (let i = 0; i < n; i++) {
      let rankMu = 0;
      for (let k = 0; k < this.mu; k++) {
        const y = (X[order[k]![1]]![i]! - old[i]!) / sig;
        rankMu += this.w[k]! * y * y;
      }
      this.C[i] = (1 - this.c1 - this.cmu) * this.C[i]! + this.c1 * (this.pc[i]! ** 2 + (1 - hs) * cc * (2 - cc) * this.C[i]!) + this.cmu * rankMu;
    }
    this.sigma = Math.max(1e-12, sig * Math.exp((cs / this.ds) * (psn / this.chiN - 1)));
    // Keep integers and choices exploring at least about one value either way.
    for (let i = 0; i < n; i++) {
      const sd = this.sigma * Math.sqrt(this.C[i]!);
      if (sd < this.minStd[i]!) this.C[i] = (this.minStd[i]! / this.sigma) ** 2;
    }
    this.m = m;
  }

  /** The current mean, in variable units. */
  get mean(): number[] {
    return this.m.map((u, i) => this.toValue(i, u));
  }

  /** The overall step size, as a share of the ranges. */
  get stepSize(): number {
    return this.sigma;
  }
}

export interface OptimizeOptions extends EvaluateOptions, CmaOptions {
  /** Runs of the scenario allowed in total (candidates × seeds). Default 300. */
  budget?: number;
  /** Stop after this many generations in a row bring no new candidate (converged). Default 30. */
  patience?: number;
}

export interface OptimizeResult {
  best: Evaluation;
  /** Every candidate evaluated, in order. */
  history: Evaluation[];
  generations: number;
}

/**
 * Minimise (or maximise) an objective over decision variables with `CmaEs`,
 * evaluating each candidate over the same seeds. Repeated candidates (common
 * with integers) are evaluated once.
 */
export function optimize(scenario: unknown, vars: readonly DecisionVariable[], opts: OptimizeOptions = {}): OptimizeResult {
  return optimizeWith(runOnce, scenario, vars, opts);
}

/**
 * `optimize` with another way to run a candidate.
 * @internal
 */
export function optimizeWith(run: RunCandidate, scenario: unknown, vars: readonly DecisionVariable[], opts: OptimizeOptions): OptimizeResult {
  if (opts === null || typeof opts !== 'object' || Array.isArray(opts)) throw new Error('optimize: options must be an object');
  // A misspelt option ("budjet") would otherwise run with the default silently.
  assertKnownKeys(opts, [...EVALUATE_KEYS, ...CMA_KEYS, 'budget', 'patience'], 'optimize');
  const es = new CmaEs(vars, pickKeys(opts, CMA_KEYS));
  const seeds = opts.seeds ?? [1, 2, 3];
  if (!Array.isArray(seeds) || !seeds.length) throw new Error('optimize: seeds must list at least one seed');
  checkSeeds(seeds, 'optimize');
  const budget = opts.budget ?? 300;
  if (!(Number.isFinite(budget) && budget > 0)) throw new Error(`optimize: budget must be a number of runs > 0, not ${budget}`);
  if (opts.patience !== undefined && !(Number.isInteger(opts.patience) && opts.patience >= 1)) throw new Error(`optimize: patience must be a whole number ≥ 1, not ${opts.patience}`);
  const sign = opts.maximize ? -1 : 1;
  const seen = new Map<string, Evaluation>();
  const history: Evaluation[] = [];
  let runs = 0;
  let generations = 0;
  let stale = 0;
  while (runs + seeds.length <= budget && stale < (opts.patience ?? 30)) {
    const before = runs;
    const cands = es.ask();
    const scores = cands.map((c) => {
      const key = JSON.stringify(c);
      let e = seen.get(key);
      if (!e) {
        if (runs + seeds.length > budget) return Infinity;
        e = evaluateWith(run, scenario, vars, [c], { ...pickKeys(opts, EVALUATE_KEYS), seeds })[0]!;
        runs += seeds.length;
        seen.set(key, e);
        history.push(e);
      }
      return sign * e.objective.mean;
    });
    es.tell(scores);
    generations++;
    stale = runs === before ? stale + 1 : 0;
  }
  if (!history.length) throw new Error('optimize: the budget allows no runs');
  const best = history.reduce((a, b) => (sign * b.objective.mean < sign * a.objective.mean ? b : a));
  return { best, history, generations };
}
