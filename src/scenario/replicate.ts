import type { KpiDef } from '../core/export.js';
import { Simulation } from '../core/simulation.js';
import { type BuiltScenario, buildScenario } from './build.js';
import { assertKnownKeys } from '../core/keys.js';
import { checkDuration, checkLevel, checkSeeds, checkStreams, checkWarmup } from './options.js';
import { assertScenario } from './validate.js';
import { runMeasured } from './warmup.js';

/** Mean and confidence interval of a set of replications. */
export interface Summary {
  /** Number of values. */
  n: number;
  mean: number;
  /** Sample standard deviation. */
  sd: number;
  /** Half-width of the confidence interval (Student t); NaN with fewer than two values (no interval can be given). */
  half: number;
  low: number;
  high: number;
  /** Confidence level, e.g. 0.95. */
  level: number;
}

// Two-sided Student t critical values for df 1–30, then 40, 60, 120 and ∞.
const T_DF = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 40, 60, 120, Infinity];
const T_TABLE: Record<string, number[]> = {
  '0.9': [6.314, 2.92, 2.353, 2.132, 2.015, 1.943, 1.895, 1.86, 1.833, 1.812, 1.796, 1.782, 1.771, 1.761, 1.753, 1.746, 1.74, 1.734, 1.729, 1.725, 1.721, 1.717, 1.714, 1.711, 1.708, 1.706, 1.703, 1.701, 1.699, 1.697, 1.684, 1.671, 1.658, 1.645],
  '0.95': [12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228, 2.201, 2.179, 2.16, 2.145, 2.131, 2.12, 2.11, 2.101, 2.093, 2.086, 2.08, 2.074, 2.069, 2.064, 2.06, 2.056, 2.052, 2.048, 2.045, 2.042, 2.021, 2.0, 1.98, 1.96],
  '0.99': [63.657, 9.925, 5.841, 4.604, 4.032, 3.707, 3.499, 3.355, 3.25, 3.169, 3.106, 3.055, 3.012, 2.977, 2.947, 2.921, 2.898, 2.878, 2.861, 2.845, 2.831, 2.819, 2.807, 2.797, 2.787, 2.779, 2.771, 2.763, 2.756, 2.75, 2.704, 2.66, 2.617, 2.576],
};

/** The two-sided Student t critical value for `df` degrees of freedom at `level` (0.9, 0.95 or 0.99). */
export function tCritical(df: number, level = 0.95): number {
  const row = T_TABLE[String(level)];
  if (!row) throw new Error(`tCritical: level must be 0.9, 0.95 or 0.99 (got ${level})`);
  // Degrees of freedom are a count (n − 1): 1.5 is a mistake, not a table lookup.
  if (typeof df !== 'number' || (Number.isFinite(df) && !Number.isInteger(df))) throw new TypeError(`tCritical: df must be a whole number of degrees of freedom (n − 1), not ${typeof df === 'number' ? df : JSON.stringify(df) ?? typeof df}`);
  if (!(df >= 1)) return Number.NaN;
  // Between tabulated df, use the next lower one (conservative).
  let i = 0;
  while (i + 1 < T_DF.length && (T_DF[i + 1] as number) <= df) i++;
  return row[i] as number;
}

/**
 * Mean, standard deviation and a Student-t confidence interval of independent
 * replications. Every value must be a finite number: a NaN or Infinity is an
 * error naming its index (a summary over it would be NaN).
 */
export function summarize(values: readonly number[], level = 0.95): Summary {
  checkLevel(level, 'summarize');
  if (!Array.isArray(values)) throw new TypeError(`summarize: values must be a list of numbers (got ${values === null ? 'null' : typeof values})`);
  values.forEach((v, i) => {
    if (!(typeof v === 'number' && Number.isFinite(v))) throw new TypeError(`summarize: values[${i}] is ${typeof v === 'number' ? String(v) : JSON.stringify(v) ?? typeof v}, not a finite number`);
  });
  return summaryOf(values, level);
}

/** `summarize` without the check: a NaN value gives a NaN summary (replications warn about it instead). */
export function summaryOf(values: readonly number[], level = 0.95): Summary {
  const n = values.length;
  let mean = n ? values.reduce((a, b) => a + b, 0) / n : Number.NaN;
  let sd = n > 1 ? Math.sqrt(values.reduce((a, v) => a + (v - mean) ** 2, 0) / (n - 1)) : 0;
  // Values near the largest double overflow the sum (1e308 + 1e308): scale them
  // down by the largest magnitude first. Only then, so ordinary results keep
  // the plain sum's rounding.
  const finite = values.every((v) => Number.isFinite(v));
  if (finite && !(Number.isFinite(mean) && Number.isFinite(sd))) {
    const k = values.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
    const ms = values.reduce((a, v) => a + v / k, 0) / n;
    mean = ms * k;
    sd = n > 1 ? Math.sqrt(values.reduce((a, v) => a + (v / k - ms) ** 2, 0) / (n - 1)) * k : 0;
  }
  const half = n > 1 ? (tCritical(n - 1, level) * sd) / Math.sqrt(n) : Number.NaN;
  return { n, mean, sd, half, low: mean - half, high: mean + half, level };
}

export interface ReplicateOptions {
  /** Seeds, one run each: distinct whole numbers from 0 to 2^32 − 1. Default 1–10. */
  seeds?: number[];
  /** Seconds to run. Default: the scenario's duration, else 3600. */
  duration?: number;
  /** KPIs to collect. Default: the scenario's `kpis`. */
  kpis?: (built: BuiltScenario) => KpiDef[];
  /**
   * Random streams for every run: `"separate"` puts demand and random failures
   * on their own named streams, so variants that differ in structure still see
   * the same arrivals and failures (see docs/statistics.md). Default: the
   * scenario's `streams`, else `"separate"`.
   */
  streams?: 'shared' | 'separate';
  /** Confidence level: 0.9, 0.95 (default) or 0.99. */
  level?: number;
  /**
   * Seconds at the start of each run that KPIs ignore (the warm-up), within
   * `duration`: the scenario's KPIs measure (warmup, duration], as if counters,
   * statistics and busy times were reset then. Default 0 (measure the whole run).
   */
  warmup?: number;
}

const REPLICATE_OPTIONS = ['seeds', 'duration', 'kpis', 'streams', 'level', 'warmup'];

export interface Replication {
  kpis: string[];
  seeds: number[];
  /** values[kpi][seed index]. */
  values: number[][];
  summary: Summary[];
}

function runOnce(scenario: unknown, seed: number, duration: number | undefined, kpis?: (b: BuiltScenario) => KpiDef[], warmup = 0, streams?: 'shared' | 'separate'): { names: string[]; values: number[] } {
  const spec = assertScenario(scenario);
  const d = duration ?? spec.duration ?? 3600;
  checkWarmup(warmup, d, 'replicateScenario');
  const sim = new Simulation({ seed, dt: spec.dt, streams: streams ?? spec.streams });
  const built = buildScenario(sim, spec);
  const defs = kpis ? kpis(built) : built.kpis;
  const values = runMeasured(sim, built, defs, d, warmup);
  return { names: defs.map((d) => d.name), values };
}

/** Warn (once per KPI) when some runs gave no number: a summary over NaN is NaN. */
function warnNaN(where: string, names: readonly string[], values: readonly (readonly number[])[]): void {
  names.forEach((k, i) => {
    const bad = (values[i] ?? []).filter((v) => !Number.isFinite(v)).length;
    if (bad) console.warn(`${where}: KPI "${k}" is not a finite number in ${bad} of ${values[i]!.length} runs (missing in a result, or NaN); its summary is NaN`);
  });
}

/**
 * Run a scenario once per seed and summarise every KPI with a confidence
 * interval. Runs in this thread; for many or long runs, use `ScenarioPool` and
 * `summarizeResults`.
 */
export function replicateScenario(scenario: unknown, opts: ReplicateOptions = {}): Replication {
  if (opts === null || typeof opts !== 'object' || Array.isArray(opts)) throw new TypeError('replicateScenario: options must be an object');
  // A misspelt option (`seds`) would otherwise run with the default silently.
  assertKnownKeys(opts, REPLICATE_OPTIONS, 'replicateScenario');
  const seeds = opts.seeds ?? [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  checkSeeds(seeds, 'replicateScenario');
  checkDuration(opts.duration, 'replicateScenario');
  checkWarmup(opts.warmup, opts.duration, 'replicateScenario');
  checkLevel(opts.level, 'replicateScenario');
  checkStreams(opts.streams, 'replicateScenario');
  const runs = seeds.map((s) => runOnce(scenario, s, opts.duration, opts.kpis, opts.warmup, opts.streams));
  const kpis = runs[0]!.names;
  const values = kpis.map((_, k) => runs.map((r) => r.values[k] as number));
  warnNaN('replicateScenario', kpis, values);
  return { kpis, seeds, values, summary: values.map((v) => summaryOf(v, opts.level)) };
}

export interface PairedDifference {
  kpi: string;
  /** Baseline mean. */
  base: Summary;
  /** Variant mean. */
  variant: Summary;
  /** Variant minus baseline, paired by seed (common random numbers). */
  diff: Summary;
  /**
   * Mean difference as a share of the baseline mean. NaN when the baseline
   * mean is 0 (no share of nothing; `null` in JSON), with `note` saying so.
   */
  relative: number;
  /** Why a figure is missing, e.g. "baseline mean is 0, so there is no relative change". */
  note?: string;
  /** True when the interval of the difference excludes zero; never from two seeds whose differences are the same (an interval of ± 0). */
  significant: boolean;
}

/**
 * Compare a variant with a baseline over the same seeds, pairing runs by seed
 * (common random numbers), so the difference's interval is much tighter than
 * comparing two independent sets when the runs in a pair see the same random
 * draws. That holds when the variants differ only in parameters; a variant
 * with a different structure (more stations, another route) consumes random
 * numbers in another order, so its demand and failures are not the same draws
 * with `streams: "shared"`. Pairing is still valid then, just less tight; the
 * default, separate random streams, keeps them the same.
 */
export function pairedComparison(baseline: unknown, variant: unknown, opts: ReplicateOptions = {}): PairedDifference[] {
  const a = replicateScenario(baseline, opts);
  const b = replicateScenario(variant, opts);
  return pairValues(a.kpis, a.values, b.kpis, b.values, opts.level);
}

function pairValues(namesA: string[], valsA: number[][], namesB: string[], valsB: number[][], level?: number, who = 'pairedComparison'): PairedDifference[] {
  const out: PairedDifference[] = [];
  // Pairing is by KPI name: a name in only one arm can't be compared. None in
  // common is an error (a renamed KPI, or the wrong file); some is a warning.
  const onlyA = namesA.filter((n) => !namesB.includes(n));
  const onlyB = namesB.filter((n) => !namesA.includes(n));
  const list = (ns: string[]) => ns.map((n) => `"${n}"`).join(', ');
  if (namesA.length && namesB.length && onlyA.length === namesA.length)
    throw new Error(`${who}: the baseline and the variant have no KPI names in common (baseline: ${list(namesA)}; variant: ${list(namesB)})`);
  if (onlyA.length || onlyB.length) console.warn(`${who}: KPIs are paired by name; left out (in one arm only): ${list([...onlyA, ...onlyB])}`);
  namesA.forEach((kpi, i) => {
    const j = namesB.indexOf(kpi);
    if (j < 0) return;
    const av = valsA[i]!;
    const bv = valsB[j]!;
    const n = Math.min(av.length, bv.length);
    const d = Array.from({ length: n }, (_, k) => (bv[k] as number) - (av[k] as number));
    const base = summaryOf(av.slice(0, n), level);
    const diff = summaryOf(d, level);
    out.push({
      kpi,
      base,
      variant: summaryOf(bv.slice(0, n), level),
      diff,
      relative: base.mean !== 0 ? diff.mean / Math.abs(base.mean) : Number.NaN,
      // Two runs that differ by exactly the same amount give an interval of ± 0, which would call any
      // difference real; with whole counts that happens often by chance (about 1 in 12, not 1 in 20).
      significant: n > 1 && !(n === 2 && diff.sd === 0) && (diff.low > 0 || diff.high < 0),
      ...(base.mean === 0
        ? { note: 'baseline mean is 0, so there is no relative change' }
        : n === 2 && diff.sd === 0 && diff.mean !== 0
          ? { note: 'both pairs differ by the same amount, so two seeds can not say whether the difference is real: use more seeds' }
          : {}),
    });
  });
  return out;
}

/** A list of `ScenarioPool` results ({ kpis: [{ name, value }] }), or an error naming the bad entry. */
function checkResults(results: unknown, who: string, what: string): void {
  if (!Array.isArray(results)) throw new TypeError(`${who}: ${what} must be a list of ScenarioPool results ({ kpis: [{ name, value }] }), not ${results === null ? 'null' : typeof results}`);
  results.forEach((r, i) => {
    const kpis = (r as { kpis?: unknown } | null)?.kpis;
    if (!r || typeof r !== 'object' || !Array.isArray(kpis))
      throw new TypeError(`${who}: ${what}[${i}] must be a ScenarioPool result ({ kpis: [{ name, value }] }), not ${r === null ? 'null' : JSON.stringify(r)?.slice(0, 80) ?? typeof r}`);
    kpis.forEach((k, j) => {
      if (!k || typeof k !== 'object' || typeof (k as { name?: unknown }).name !== 'string')
        throw new TypeError(`${who}: ${what}[${i}].kpis[${j}] must be { name, value }, not ${k === null ? 'null' : JSON.stringify(k)?.slice(0, 80) ?? typeof k}`);
    });
  });
}

/** Summarise `ScenarioPool` results (one per seed) KPI by KPI. */
export function summarizeResults(results: readonly { kpis: { name: string; value: number }[] }[], level = 0.95): { kpi: string; summary: Summary }[] {
  checkLevel(level, 'summarizeResults');
  checkResults(results, 'summarizeResults', 'results');
  if (!results.length) return [];
  const names = results[0]!.kpis.map((k) => k.name);
  const values = names.map((n) => results.map((r) => r.kpis.find((x) => x.name === n)?.value ?? Number.NaN));
  warnNaN('summarizeResults', names, values);
  return names.map((kpi, i) => ({ kpi, summary: summaryOf(values[i]!, level) }));
}

/**
 * Paired differences between two sets of `ScenarioPool` results. Results that
 * carry their `seed` (every `ScenarioPool` result does) are paired by seed, in
 * any order; a seed in one set only is left out with a warning, and a seed
 * given twice in one set is an error. Results
 * without seeds are paired by position, so give them in the same seed order.
 * Some with a seed and some without is an error.
 */
export function pairResults(
  baseline: readonly { kpis: { name: string; value: number }[] }[],
  variant: readonly { kpis: { name: string; value: number }[] }[],
  level = 0.95,
): PairedDifference[] {
  checkLevel(level, 'pairResults');
  checkResults(baseline, 'pairResults', 'baseline');
  checkResults(variant, 'pairResults', 'variant');
  if (!baseline.length || !variant.length) return [];
  // ScenarioPool results carry `seed` (RunResult.seed).
  const seedOf = (r: object) => (r as { seed?: unknown }).seed;
  const odd = [...baseline, ...variant].find((r) => seedOf(r) !== undefined && typeof seedOf(r) !== 'number');
  if (odd) throw new Error(`pairResults: a seed must be a number, not ${JSON.stringify(seedOf(odd))}`);
  const seeded = [...baseline, ...variant].every((r) => typeof seedOf(r) === 'number');
  // Some with seeds and some without would pair the seeded ones by position too: a wrong statistic, silently.
  if (!seeded && [...baseline, ...variant].some((r) => seedOf(r) !== undefined)) throw new Error('pairResults: some results have a seed and some do not; give every result its seed (to pair by seed) or none (to pair by position)');
  if (seeded) {
    // A seed given twice would be paired twice, and the interval would be falsely narrow (as
    // replicateScenario and capacitySweep refuse repeated seeds).
    for (const [set, rs] of [['baseline', baseline], ['variant', variant]] as const) {
      const seen = new Set<unknown>();
      for (const r of rs) {
        if (seen.has(seedOf(r))) throw new Error(`pairResults: the ${set} has seed ${String(seedOf(r))} more than once; give each seed once (a repeated run would make the interval falsely narrow)`);
        seen.add(seedOf(r));
      }
    }
    const vs = new Map(variant.map((r) => [seedOf(r), r]));
    const bs = new Set(baseline.map(seedOf));
    const only = [...baseline.filter((r) => !vs.has(seedOf(r))), ...variant.filter((r) => !bs.has(seedOf(r)))].map((r) => seedOf(r) as number);
    if (only.length) console.warn(`pairResults: paired by seed; left out (in one set only): seeds ${only.sort((a, b) => a - b).join(', ')}`);
    const b2 = baseline.filter((r) => vs.has(seedOf(r)));
    baseline = b2;
    variant = b2.map((r) => vs.get(seedOf(r))!);
    if (!baseline.length) return [];
  } else if (baseline.length !== variant.length) console.warn(`pairResults: ${baseline.length} baseline results but ${variant.length} variant results; pairing the first ${Math.min(baseline.length, variant.length)} by position`);
  const names = (rs: readonly { kpis: { name: string }[] }[]) => rs[0]!.kpis.map((k) => k.name);
  const vals = (rs: readonly { kpis: { name: string; value: number }[] }[], ns: string[]) => ns.map((n) => rs.map((r) => r.kpis.find((k) => k.name === n)?.value ?? Number.NaN));
  const na = names(baseline);
  const nb = names(variant);
  warnNaN('pairResults (baseline)', na, vals(baseline, na));
  warnNaN('pairResults (variant)', nb, vals(variant, nb));
  return pairValues(na, vals(baseline, na), nb, vals(variant, nb), level, 'pairResults');
}
