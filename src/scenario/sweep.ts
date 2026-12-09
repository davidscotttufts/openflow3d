// Capacity sweeps: run a model at a range of offered loads (and several seeds),
// and find where achieved throughput stops keeping up — the knee — and which
// resource is busiest there.

import { assertKnownKeys } from '../core/keys.js';
import { checkLevel, checkSeeds } from './options.js';
import { type Summary, summaryOf } from './replicate.js';

/** What one run at one offered load reports. */
export interface SweepSample {
  /** Achieved throughput, in the same unit as the offered load (e.g. orders/h). */
  throughput: number;
  /** Busy share (0–1) of each resource worth naming as a bottleneck. */
  utilisation?: Record<string, number>;
  /** Any other figures to average per load (order time, queue length…). */
  values?: Record<string, number>;
}

export interface SweepOptions {
  /** Offered loads to try (e.g. orders/h): distinct, finite and ≥ 0; they are run in increasing order. */
  loads: number[];
  /** Seeds (replications) per load: distinct whole numbers. Default [1, 2, 3]. */
  seeds?: number[];
  /** Run the model once. May return a promise (a worker pool), so runs go in parallel. */
  run: (load: number, seed: number) => SweepSample | Promise<SweepSample>;
  /** Throughput at or above this share of the offered load counts as keeping up: more than 0, at most 1. Default 0.95. */
  keepUp?: number;
  /** Confidence level of each point's `summary`: 0.9, 0.95 (default) or 0.99. */
  level?: number;
}

/** Mean and range over the seeds. */
export interface Spread {
  mean: number;
  min: number;
  max: number;
}

export interface SweepPoint {
  load: number;
  throughput: Spread;
  /** Mean throughput over the seeds with a Student-t confidence interval (`half` is NaN with one seed). */
  summary: Summary;
  /** Mean throughput ÷ offered load. */
  ratio: number;
  /** Mean busy share per resource. */
  utilisation: Record<string, number>;
  values: Record<string, Spread>;
  /** The busiest resource at this load, if any were reported. */
  busiest: string | null;
  /**
   * Figures some runs at this load did not report, as "utilisation.<name>" or
   * "values.<name>": the number of runs without it. Those runs are left out of
   * that figure's mean (a missing figure is not a 0). Absent when every run
   * reported everything.
   */
  missing?: Record<string, number>;
  /** Mean throughput kept up with the offered load (ratio ≥ keepUp). */
  keepsUp: boolean;
}

export interface SweepResult {
  points: SweepPoint[];
  /**
   * The highest offered load that is still kept up with, or null if none is. A
   * lower load that falls short (throughput at a light load is noisy in short
   * runs) does not hide a higher one that keeps up.
   */
  knee: number | null;
  /** The highest mean throughput seen: what the system can do at most, within the loads tried. */
  capacity: number;
  /** The busiest resource at the first load above the knee that is not kept up with (else at the highest load): the likely bottleneck. */
  binding: string | null;
}

const spread = (xs: number[]): Spread => ({
  mean: xs.reduce((s, x) => s + x, 0) / (xs.length || 1),
  min: Math.min(...xs),
  max: Math.max(...xs),
});

/**
 * Run `run` at every load × seed (all started at once, so a worker pool runs
 * them in parallel) and summarise. Deterministic when `run` is.
 *
 * ```ts
 * const pool = new ScenarioPool(() => new Worker('openflow3d-worker.js'));
 * const result = await capacitySweep({
 *   loads: [200, 400, 600, 800],
 *   run: async (rate, seed) => {
 *     const r = await pool.run(withRate(spec, rate), { seed, duration: 4 * 3600 });
 *     const kpi = (n: string) => r.kpis.find((k) => k.name === n)!.value;
 *     return { throughput: kpi('Orders/h'), utilisation: { stations: kpi('Station use'), lifts: kpi('Lift use') } };
 *   },
 * });
 * ```
 */
export async function capacitySweep(opts: SweepOptions): Promise<SweepResult> {
  // A misspelt option (`keepup`) would otherwise run with the default silently.
  assertKnownKeys(opts, ['loads', 'seeds', 'run', 'keepUp', 'level'], 'capacitySweep');
  if (typeof opts?.run !== 'function') throw new TypeError(`capacitySweep: run must be a function, not ${typeof opts?.run}`);
  checkLevel(opts.level, 'capacitySweep');
  if (opts.seeds !== undefined && !(Array.isArray(opts.seeds) && opts.seeds.length))
    throw new Error('capacitySweep: seeds must be a non-empty list (leave it out for [1, 2, 3])');
  const seeds = opts.seeds ?? [1, 2, 3];
  const keepUp = opts.keepUp ?? 0.95;
  if (!(typeof keepUp === 'number' && Number.isFinite(keepUp) && keepUp > 0 && keepUp <= 1))
    throw new Error(`capacitySweep: keepUp must be a share of the offered load, more than 0 and at most 1 (e.g. 0.95), not ${String(keepUp)}`);
  checkSeeds(seeds, 'capacitySweep');
  if (!Array.isArray(opts.loads) || !opts.loads.length) throw new Error('capacitySweep: loads is empty or not a list; give the offered loads to try');
  opts.loads.forEach((l, i) => {
    if (typeof l !== 'number' || !Number.isFinite(l) || l < 0) throw new Error(`capacitySweep: loads[${i}] must be a finite number ≥ 0, not ${String(l)}`);
  });
  // Taken in increasing order; a load given twice would make two points at one load.
  const loads = [...opts.loads].sort((a, b) => a - b);
  loads.forEach((l, i) => {
    if (i > 0 && l === loads[i - 1]) throw new Error(`capacitySweep: load ${l} is given twice; loads must be distinct (they are run in increasing order)`);
  });
  const samples = await Promise.all(loads.map((load) => Promise.all(seeds.map((seed) => opts.run(load, seed)))));
  samples.forEach((runs, i) =>
    runs.forEach((r, j) => {
      if (!r || typeof r.throughput !== 'number' || !Number.isFinite(r.throughput))
        throw new Error(`capacitySweep: run(${loads[i]}, ${seeds[j]}) returned throughput ${String(r?.throughput)}; it must be a finite number (is a KPI name wrong?)`);
      for (const [k, v] of Object.entries(r.utilisation ?? {}))
        if (typeof v !== 'number' || !Number.isFinite(v) || v < 0)
          throw new Error(`capacitySweep: run(${loads[i]}, ${seeds[j]}) returned utilisation "${k}" = ${String(v)}; it must be a finite busy share ≥ 0 (is a KPI name wrong?)`);
      for (const [k, v] of Object.entries(r.values ?? {}))
        if (typeof v !== 'number' || Number.isNaN(v)) throw new Error(`capacitySweep: run(${loads[i]}, ${seeds[j]}) returned value "${k}" = ${String(v)}; it must be a number`);
    }),
  );
  const gaps: string[] = [];
  const points: SweepPoint[] = loads.map((load, i) => {
    const runs = samples[i]!;
    const throughput = spread(runs.map((r) => r.throughput));
    // A figure a run does not report is left out of that figure's mean (a missing
    // utilisation is not idle, a missing value is not 0), and counted in `missing`.
    const missing: Record<string, number> = {};
    const present = (field: 'utilisation' | 'values', n: string) => {
      const xs = runs.flatMap((r) => (r[field] && n in r[field]! ? [r[field]![n]!] : []));
      if (xs.length < runs.length) {
        missing[`${field}.${n}`] = runs.length - xs.length;
        gaps.push(`${field === 'values' ? 'value' : 'utilisation'} "${n}" in ${runs.length - xs.length} of ${runs.length} runs at load ${load}`);
      }
      return xs;
    };
    const utilisation: Record<string, number> = {};
    const names = new Set(runs.flatMap((r) => Object.keys(r.utilisation ?? {})));
    for (const n of names) utilisation[n] = spread(present('utilisation', n)).mean;
    const values: Record<string, Spread> = {};
    const vnames = new Set(runs.flatMap((r) => Object.keys(r.values ?? {})));
    for (const n of vnames) values[n] = spread(present('values', n));
    let busiest: string | null = null;
    for (const n of names) if (busiest === null || utilisation[n]! > utilisation[busiest]!) busiest = n;
    const ratio = load > 0 ? throughput.mean / load : 1;
    const summary = summaryOf(runs.map((r) => r.throughput), opts.level);
    return { load, throughput, summary, ratio, utilisation, values, busiest, keepsUp: ratio >= keepUp, ...(Object.keys(missing).length ? { missing } : {}) };
  });
  if (gaps.length) console.warn(`capacitySweep: left out of the mean, not counted as 0 (see each point's missing): ${gaps.slice(0, 9).join('; ')}${gaps[9] ? '; …' : ''}`);
  // The highest load kept up with, not the last before the first miss: one noisy low load must not
  // make the knee null while higher loads keep up (as the docs say).
  let knee: number | null = null;
  for (const p of points) if (p.keepsUp) knee = p.load;
  const capacity = Math.max(0, ...points.map((p) => p.throughput.mean));
  const firstShort = points.find((p) => !p.keepsUp && (knee === null || p.load > knee)) ?? points[points.length - 1];
  return { points, knee, capacity, binding: firstShort?.busiest ?? null };
}
