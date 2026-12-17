import type { KpiDef } from '../core/export.js';
import { Simulation } from '../core/simulation.js';
import { type BuiltScenario, buildScenario } from './build.js';
import { assertKnownKeys } from '../core/keys.js';
import { checkDuration, checkSeed, checkStreams, checkWarmup } from './options.js';
import { assertScenario } from './validate.js';
import { runMeasured } from './warmup.js';

export interface Variant {
  name: string;
  /** A scenario (JSON object). */
  scenario: unknown;
}

export interface Comparison {
  kpis: string[];
  runs: { name: string; values: number[] }[];
  /** A plain-text table, the first run as the baseline with % changes. */
  table(format?: (kpi: string, v: number) => string): string;
}

export interface CompareOptions {
  /** Seconds to run each variant. Default: the first scenario's duration, else 3600. */
  duration?: number;
  /** Seed for every run (the default is the first scenario's seed), so the comparison is fair. */
  seed?: number;
  /** KPIs to compare. Default: the first scenario's `kpis`. */
  kpis?: (built: BuiltScenario) => KpiDef[];
  /** Seconds at the start of each run that the scenario's KPIs ignore (see `ReplicateOptions.warmup`). Default 0. */
  warmup?: number;
  /**
   * Random streams for every run: `"separate"` puts demand and random failures
   * on their own named streams, so variants that differ in structure still see
   * the same arrivals and failures (see docs/statistics.md). Default: the
   * scenario's `streams`, else `"separate"`.
   */
  streams?: 'shared' | 'separate';
}

/** Run each variant on the same seed and duration and collect the same KPIs. */
export function compareScenarios(variants: Variant[], opts: CompareOptions = {}): Comparison {
  if (!Array.isArray(variants) || !variants.length) throw new Error('compareScenarios: variants must be a non-empty list of { name, scenario }');
  // A misspelt key (`nmae`, `sed`) would otherwise give an unnamed run or a silent default.
  assertKnownKeys(opts, ['duration', 'seed', 'kpis', 'warmup', 'streams'], 'compareScenarios');
  variants.forEach((v, i) => {
    const at = `compareScenarios: variants[${i}]`;
    assertKnownKeys(v, ['name', 'scenario'], at, 'key');
    if (typeof v?.name !== 'string' || !v.name) throw new TypeError(`${at}.name must be a non-empty string`);
    // Runs are told apart by name (in the table and in `runs`): two alike would be indistinguishable.
    const j = variants.findIndex((w) => w?.name === v.name);
    if (j < i) throw new Error(`${at}.name "${v.name}" is also the name of variants[${j}]; give each variant its own name`);
  });
  const first = assertScenario(variants[0]!.scenario);
  const seed = opts.seed ?? first.seed ?? 1;
  const duration = opts.duration ?? first.duration ?? 3600;
  checkSeed(seed, 'compareScenarios');
  checkDuration(opts.duration, 'compareScenarios');
  checkStreams(opts.streams, 'compareScenarios');
  checkWarmup(opts.warmup, duration, 'compareScenarios');
  let names: string[] | null = null;
  const runs = variants.map((v) => {
    const spec = assertScenario(v.scenario);
    const sim = new Simulation({ seed, dt: spec.dt, streams: opts.streams ?? spec.streams });
    const built = buildScenario(sim, spec);
    const defs = opts.kpis ? opts.kpis(built) : built.kpis;
    const measured = runMeasured(sim, built, defs, duration, opts.warmup);
    if (!names) names = defs.map((d) => d.name);
    const byName = new Map(defs.map((d, i) => [d.name, measured[i]!]));
    return { name: v.name, values: names.map((n) => byName.get(n) ?? Number.NaN) };
  });
  return comparisonOf(names ?? [], runs);
}

/** A comparison of runs already made, the first as the baseline. */
export function comparisonOf(kpis: string[], runs: { name: string; values: number[] }[]): Comparison {
  return {
    kpis,
    runs,
    table(format = (_k, v) => (Math.abs(v) < 10 && v % 1 !== 0 ? v.toFixed(2) : Math.round(v).toLocaleString('en-US'))) {
      const head = ['KPI', ...runs.map((r, i) => (i === 0 ? `${r.name} (baseline)` : r.name))];
      const rows = kpis.map((k, ki) => {
        const base = runs[0]!.values[ki]!;
        return [
          k,
          ...runs.map((r, ri) => {
            const v = r.values[ki]!;
            if (ri === 0 || !Number.isFinite(v)) return Number.isFinite(v) ? format(k, v) : '—';
            // A baseline of 0 has no % change (unless the variant is 0 too).
            if (base === 0) return `${format(k, v)}${v === 0 ? ' (+0.0%)' : ' (baseline 0)'}`;
            const pct = ((v - base) / Math.abs(base)) * 100;
            return `${format(k, v)} (${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%)`;
          }),
        ];
      });
      const widths = head.map((_, c) => Math.max(...[head, ...rows].map((r) => r[c]!.length)));
      const line = (r: string[]) => r.map((x, c) => (c === 0 ? x.padEnd(widths[c]!) : x.padStart(widths[c]!))).join('  ');
      return [line(head), widths.map((w) => '-'.repeat(w)).join('  '), ...rows.map(line)].join('\n');
    },
  };
}
