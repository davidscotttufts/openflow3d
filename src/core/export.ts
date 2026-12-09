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
 * export. KPI names must be unique and not "t" (the time column). Samples
 * are taken at step ends, so with `every` shorter than the simulation step
 * there is one row per step (and a `sim.warn`ing says so). A KPI that
 * returns NaN or a non-number raises a `sim.warn`ing and is recorded as NaN.
 * More than `KpiRecorder.maxRows` rows throws.
 */
export class KpiRecorder implements Stepper {
  /** Most rows one recorder keeps; one more throws, so a tiny `every` over a long run fails clearly instead of filling memory. */
  static maxRows = 1_000_000;
  readonly rows: KpiRow[] = [];
  private next: number;
  private readonly badKpis = new Set<string>();

  constructor(
    readonly sim: Simulation,
    readonly kpis: KpiDef[],
    readonly every = 60,
  ) {
    if (!(Number.isFinite(every) && every > 0)) throw new RangeError(`KpiRecorder: every must be a positive number of seconds, got ${every}`);
    if (!Array.isArray(kpis)) throw new TypeError(`KpiRecorder: kpis must be an array, got ${kpis}`);
    const seen = new Set<string>();
    for (const k of kpis) {
      if (!k || typeof k.name !== 'string' || !k.name) throw new TypeError(`KpiRecorder: each KPI needs a name, got ${JSON.stringify(k?.name)}`);
      if (k.name === 't') throw new Error('KpiRecorder: a KPI can\'t be named "t": that is the time column');
      if (seen.has(k.name)) throw new Error(`KpiRecorder: two KPIs are named "${k.name}"`);
      if (typeof k.value !== 'function') throw new TypeError(`KpiRecorder: KPI "${k.name}" needs a value function`);
      seen.add(k.name);
    }
    if (every < sim.dt) sim.warn(`KpiRecorder: every ${every} s is shorter than the simulation step (${sim.dt} s), so it records one row per step`);
    this.next = sim.time + every;
    sim.add(this);
  }

  step(): void {
    const sim = this.sim;
    if (sim.time + 1e-9 < this.next) return;
    // One row per step at most: with `every` under the step size, the next sample is due after this one
    // (jumped to in one go when many intervals fit in a step, so a tiny `every` costs no more than one row a step).
    const now = sim.time + 1e-9;
    for (let i = 0; i < 64 && this.next <= now; i++) this.next += this.every;
    if (this.next <= now) this.next += (Math.floor((now - this.next) / this.every) + 1) * this.every;
    if (this.next <= now) this.next = now + sim.dt / 2;
    if (this.rows.length >= KpiRecorder.maxRows)
      throw new RangeError(`KpiRecorder: over ${KpiRecorder.maxRows} rows (every ${this.every} s); sample less often (a larger every) or raise KpiRecorder.maxRows`);
    const row: KpiRow = { t: Math.round(sim.time * 1000) / 1000 };
    for (const k of this.kpis) {
      let v: number;
      try {
        v = k.value(sim);
      } catch (err) {
        throw new Error(`KpiRecorder: KPI "${k.name}" threw at t=${row.t} s: ${(err as Error)?.message ?? err}`, { cause: err });
      }
      if (typeof v !== 'number' || Number.isNaN(v)) {
        if (!this.badKpis.has(k.name)) sim.warn(`KpiRecorder: KPI "${k.name}" returned ${typeof v === 'number' ? 'NaN' : JSON.stringify(v)} (first at t=${row.t} s); it is recorded as NaN (check its value function)`);
        this.badKpis.add(k.name);
        row[k.name] = NaN;
      } else row[k.name] = v;
    }
    this.rows.push(row);
  }

  toCSV(): string {
    return toCSV(this.rows, ['t', ...this.kpis.map((k) => k.name)]);
  }
}

/**
 * Rows of objects as CSV (RFC 4180 quoting). Columns default to the first
 * row's keys. Numbers are written to 15 significant digits, which drops
 * floating-point noise (0.30000000000000004 is written 0.3) but keeps very
 * large and very small values (1e303, 1e-7) as they are. Text that a
 * spreadsheet would run as a formula (starting with =, +, -, @, a tab or a
 * carriage return, and not a number) is written with a leading `'`.
 */
export function toCSV(rows: readonly object[], columns?: string[]): string {
  for (const [k, v] of [['rows', rows], ['columns', columns ?? []]] as const) if (!Array.isArray(v)) throw new TypeError(`toCSV: ${k} must be an array, got ${v}`);
  const cols = columns ?? (rows[0] ? Object.keys(rows[0]) : []);
  const cell = (v: unknown) => {
    if (v === undefined || v === null) return '';
    let s = typeof v === 'number' ? (Number.isFinite(v) ? String(Number(v.toPrecision(15))) : String(v)) : String(v);
    if (typeof v !== 'number' && /^[=+\-@\t\r]/.test(s) && !Number.isFinite(Number(s))) s = `'${s}`;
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
