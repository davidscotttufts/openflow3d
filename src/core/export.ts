import type { HistoryRow, Simulation, Stepper } from './simulation.js';

/**
 * What a KPI value measures, for display: 'percent' is a fraction 0–1 shown
 * as a percentage; 'count' a whole number; 'perHour' a rate per hour;
 * 'seconds' a duration. Unset: a plain number (never guessed to be a percentage).
 */
export type KpiUnit = 'percent' | 'count' | 'perHour' | 'seconds';

export interface KpiDef {
  name: string;
  value: (sim: Simulation) => number;
  /** How to show the value (see `KpiUnit`). Optional. */
  unit?: KpiUnit;
}

export interface KpiRow {
  t: number;
  [kpi: string]: number;
}

/**
 * Samples KPIs every `every` simulated seconds into rows, for charts and
 * export. KPI names must be unique and not "t" (the time column).
 */
export class KpiRecorder implements Stepper {
  readonly rows: KpiRow[] = [];
  private next: number;

  constructor(
    readonly sim: Simulation,
    readonly kpis: KpiDef[],
    readonly every = 60,
  ) {
    if (!(Number.isFinite(every) && every > 0)) throw new RangeError(`KpiRecorder: every must be a positive number of seconds, got ${every}`);
    const seen = new Set<string>();
    for (const k of kpis) {
      if (!k || typeof k.name !== 'string' || !k.name) throw new TypeError(`KpiRecorder: each KPI needs a name, got ${JSON.stringify(k?.name)}`);
      if (k.name === 't') throw new Error('KpiRecorder: a KPI can\'t be named "t": that is the time column');
      if (seen.has(k.name)) throw new Error(`KpiRecorder: two KPIs are named "${k.name}"`);
      if (typeof k.value !== 'function') throw new TypeError(`KpiRecorder: KPI "${k.name}" needs a value function`);
      seen.add(k.name);
    }
    this.next = sim.time + every;
    sim.add(this);
  }

  step(): void {
    const sim = this.sim;
    if (sim.time + 1e-9 < this.next) return;
    this.next += this.every;
    const row: KpiRow = { t: Math.round(sim.time * 1000) / 1000 };
    for (const k of this.kpis) row[k.name] = k.value(sim);
    this.rows.push(row);
  }

  toCSV(): string {
    return toCSV(this.rows, ['t', ...this.kpis.map((k) => k.name)]);
  }
}

/** Rows of objects as CSV (RFC 4180 quoting). Columns default to the first row's keys. */
export function toCSV(rows: readonly object[], columns?: string[]): string {
  const cols = columns ?? (rows[0] ? Object.keys(rows[0]) : []);
  const cell = (v: unknown) => {
    if (v === undefined || v === null) return '';
    const s = typeof v === 'number' ? String(Math.round(v * 1e6) / 1e6) : String(v);
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [cols.map(cell).join(',')];
  for (const r of rows) lines.push(cols.map((c) => cell((r as Record<string, unknown>)[c])).join(','));
  return `${lines.join('\n')}\n`;
}

/** Every recorded load history entry as CSV (needs `recordHistory: true`). */
export function historyCSV(sim: Simulation): string {
  if (!sim.recordHistory) throw new Error('historyCSV: create the Simulation with recordHistory: true');
  return toCSV(sim.historyLog as readonly HistoryRow[], ['t', 'load', 'kind', 'at', 'event']);
}

/** Summary figures of one statistic. */
export interface StatSummary {
  count: number;
  mean: number;
  stdev: number;
  min: number;
  max: number;
}

/** A JSON-ready summary of a run: time, seed, every counter and every statistic (`stats`, by name). */
export function summary(sim: Simulation): { time: number; seed: number; counters: Record<string, number>; stats: Record<string, StatSummary> } {
  const stats: Record<string, StatSummary> = {};
  for (const name of sim.metrics.statNames()) {
    const s = sim.metrics.stat(name);
    // An empty stat has min Infinity / max -Infinity, which JSON can't hold: report 0.
    stats[name] = { count: s.count, mean: s.mean, stdev: s.stdev, min: s.count ? s.min : 0, max: s.count ? s.max : 0 };
  }
  return { time: sim.time, seed: sim.seed, counters: sim.metrics.snapshot(), stats };
}
