import type { ScenarioSpec } from '../scenario/spec.js';
import { type ObservedState, startFromState } from './state.js';

export interface ForecastOptions {
  /** Replications. Default [1, 2, 3, 4, 5, 6, 7, 8]. */
  seeds?: number[];
  /** Seconds ahead. Default: the scenario's duration, else 3600. */
  horizon?: number;
  /** Window length in seconds. Default 600. */
  every?: number;
  /** Counters to forecast. Default: every sink's `.consumed`. */
  counters?: string[];
}

/** Expected increments of each counter per window, over replications. */
export interface Forecast {
  every: number;
  counters: string[];
  /** One entry per window, ending at `t`: mean and standard deviation of each counter's increment. */
  windows: { t: number; mean: Record<string, number>; sd: Record<string, number> }[];
}

/**
 * Forecast a system from an observed state: replicate the run from that state
 * and record how much each counter is expected to grow per window, with its
 * spread. The start for shadow mode.
 */
export function forecast(scenario: unknown, state: ObservedState = {}, opts: ForecastOptions = {}): Forecast {
  const seeds = opts.seeds ?? [1, 2, 3, 4, 5, 6, 7, 8];
  const every = opts.every ?? 600;
  const spec = scenario as ScenarioSpec;
  const horizon = opts.horizon ?? spec.duration ?? 3600;
  if (!(Number.isFinite(every) && every > 0)) throw new Error(`forecast: every must be a positive number of seconds (got ${every})`);
  if (!(Number.isFinite(horizon) && horizon >= every)) throw new Error(`forecast: horizon (${horizon} s) must be at least one window (every = ${every} s)`);
  if (!seeds.length) throw new Error('forecast: give at least one seed');
  const n = Math.floor(horizon / every + 1e-9);
  let counters = opts.counters;
  const runs: number[][][] = []; // seed → window → counter increment
  for (const seed of seeds) {
    const { sim } = startFromState(scenario, state, { seed });
    counters ??= spec.nodes.filter((x) => x.type === 'sink').map((x) => `${x.id}.consumed`);
    if (!counters.length) throw new Error('forecast: no counters (the scenario has no sinks; give counters)');
    let last = counters.map((c) => sim.metrics.count(c));
    const rows: number[][] = [];
    for (let w = 0; w < n; w++) {
      sim.run(every);
      const now = counters.map((c) => sim.metrics.count(c));
      rows.push(now.map((v, i) => v - last[i]!));
      last = now;
    }
    runs.push(rows);
  }
  const cs = counters!;
  return {
    every,
    counters: cs,
    windows: Array.from({ length: n }, (_, w) => {
      const mean: Record<string, number> = {};
      const sd: Record<string, number> = {};
      cs.forEach((c, i) => {
        const xs = runs.map((r) => r[w]![i]!);
        const m = xs.reduce((a, b) => a + b, 0) / xs.length;
        mean[c] = m;
        sd[c] = xs.length > 1 ? Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1)) : 0;
      });
      return { t: (w + 1) * every, mean, sd };
    }),
  };
}

export interface DriftAlarm {
  /** End of the window that raised it, seconds from the start. */
  t: number;
  counter: string;
  /** "low": less than forecast (a stoppage); "high": more. */
  direction: 'low' | 'high';
  /** Expected and observed increments in that window. */
  expected: number;
  observed: number;
}

export interface ShadowOptions {
  /** CUSUM allowance, in standard deviations. Default 1. */
  k?: number;
  /** CUSUM threshold. Default 4. */
  h?: number;
}

/**
 * Shadow mode: the simulation forecasts, live data observes, and drift raises an
 * alarm. Feed it the live counters at the end of each window; a two-sided CUSUM
 * on the standardised gap (observed − forecast) / sd raises an alarm when the
 * system runs persistently below or above its forecast. The spread is at least
 * √mean (Poisson), so a quiet forecast does not alarm on single loads. With the
 * defaults, on a test queue with 10-minute windows: no false alarm in 40 healthy
 * 6-hour runs, and every stoppage caught within 30 minutes.
 */
export class ShadowTwin {
  private readonly k: number;
  private readonly h: number;
  private readonly hi = new Map<string, number>();
  private readonly lo = new Map<string, number>();
  private last: Record<string, number> | null = null;
  /** Per counter: windows since its last usable reading (their means and variances add up). */
  private readonly open = new Map<string, { mean: number; variance: number }>();
  private window = 0;
  readonly alarms: DriftAlarm[] = [];
  /**
   * Readings skipped per counter because they were not finite numbers (NaN,
   * Infinity, a string). The next good reading is compared with the forecast
   * for every window since the last good one, so one bad reading neither
   * raises an alarm nor turns the counter's alarms off.
   */
  readonly skipped: Record<string, number> = {};

  constructor(
    readonly forecast: Forecast,
    opts: ShadowOptions = {},
    /** Live counter values at the start (time 0 of the forecast). Default all 0. */
    start: Record<string, number> = {},
  ) {
    if (!forecast || typeof forecast !== 'object' || !Array.isArray(forecast.counters) || !Array.isArray(forecast.windows) || !(forecast.every > 0))
      throw new Error('ShadowTwin: needs a Forecast from forecast(scenario, state, opts): { every, counters, windows }');
    this.k = opts.k ?? 1;
    this.h = opts.h ?? 4;
    if (!(typeof this.k === 'number' && Number.isFinite(this.k) && this.k >= 0)) throw new Error(`ShadowTwin: k (the CUSUM allowance) must be a number 0 or more, got ${String(opts.k)}`);
    if (!(typeof this.h === 'number' && Number.isFinite(this.h) && this.h > 0)) throw new Error(`ShadowTwin: h (the CUSUM threshold) must be a number greater than 0, got ${String(opts.h)}`);
    for (const c of forecast.counters)
      if (start[c] !== undefined && !(typeof start[c] === 'number' && Number.isFinite(start[c])))
        throw new Error(`ShadowTwin: start.${c} must be a finite number, got ${String(start[c])}`);
    this.last = Object.fromEntries(forecast.counters.map((c) => [c, start[c] ?? 0]));
  }

  /** Live (cumulative) counter values at the end of the next window. Returns the alarms it raised. */
  observe(counters: Record<string, number>): DriftAlarm[] {
    if (!counters || typeof counters !== 'object') throw new Error('ShadowTwin.observe: give the live counters as an object { name: cumulative value }');
    const w = this.forecast.windows[this.window];
    if (!w) throw new Error('ShadowTwin: past the forecast horizon; forecast again from the current state');
    this.window++;
    const raised: DriftAlarm[] = [];
    for (const c of this.forecast.counters) {
      // This window's forecast, added to any windows whose readings were missing or bad.
      const acc = this.open.get(c) ?? { mean: 0, variance: 0 };
      const wm = w.mean[c]!;
      acc.mean += wm;
      acc.variance += Math.max(w.sd[c]!, Math.sqrt(wm), 1) ** 2;
      this.open.set(c, acc);
      const now = counters[c];
      if (now === undefined) continue;
      if (typeof now !== 'number' || !Number.isFinite(now)) {
        this.skipped[c] = (this.skipped[c] ?? 0) + 1;
        continue;
      }
      this.open.delete(c);
      const inc = now - this.last![c]!;
      this.last![c] = now;
      const m = acc.mean;
      const z = (inc - m) / Math.sqrt(acc.variance);
      const hi = Math.max(0, (this.hi.get(c) ?? 0) + z - this.k);
      const lo = Math.max(0, (this.lo.get(c) ?? 0) - z - this.k);
      this.hi.set(c, hi > this.h ? 0 : hi);
      this.lo.set(c, lo > this.h ? 0 : lo);
      if (hi > this.h || lo > this.h) {
        const a: DriftAlarm = { t: w.t, counter: c, direction: lo > this.h ? 'low' : 'high', expected: m, observed: inc };
        raised.push(a);
        this.alarms.push(a);
      }
    }
    return raised;
  }
}
