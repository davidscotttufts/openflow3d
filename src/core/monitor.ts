import { busyTotals } from './bottleneck.js';
import { Station } from './equipment/station.js';
import { StorageAisle } from './equipment/storage.js';
import type { Simulation, Stepper } from './simulation.js';
import { Track } from './track.js';
import { warnUnknownKeys } from './equipment/check.js';

export type HeatKind = 'congestion' | 'utilisation';

export interface MonitorOptions {
  /** Seconds between samples. Default 5. */
  every?: number;
  /** Time constant of the moving average, in seconds: how far back "now" looks. Default 300. */
  window?: number;
}

/**
 * Samples equipment state over time for heat maps:
 * - congestion of each conveyor: how full it is (0 = empty, 1 = packed),
 *   as a moving average;
 * - utilisation of stations, shuttle levels and lifts, as a moving average.
 *
 * Keys are node ids, plus "<aisle>/shuttle/<level>" and "<aisle>/lift/<i>".
 *
 * It measures from when it is created: a monitor added to a simulation that
 * has already run (after a warm-up, or by a view built on a running
 * simulation) only counts busy time from then on.
 */
export class Monitor implements Stepper {
  readonly every: number;
  readonly window: number;
  private next = 0;
  private last = 0;
  private readonly ema = { congestion: new Map<string, number>(), utilisation: new Map<string, number>() };
  private readonly lastBusy = new Map<string, number>();
  private readonly mean = { congestion: new Map<string, number>(), blocked: new Map<string, number>() };
  private samples = 0;

  constructor(
    readonly sim: Simulation,
    opts: MonitorOptions = {},
  ) {
    warnUnknownKeys((m) => sim.warn(m), 'Monitor', opts, ['every', 'window']);
    this.every = opts.every ?? 5;
    this.window = opts.window ?? 300;
    if (!(Number.isFinite(this.every) && this.every > 0)) throw new RangeError(`Monitor: every must be a positive number of seconds, got ${opts.every}`);
    if (!(Number.isFinite(this.window) && this.window > 0)) throw new RangeError(`Monitor: window must be a positive number of seconds, got ${opts.window}`);
    // The first sample covers a whole `every` seconds, so one instant doesn't set the average.
    this.next = sim.time + this.every;
    this.last = sim.time;
    // Busy time before now isn't ours to count: start every part from its current total.
    for (const [k, total] of busyTotals(sim)) this.lastBusy.set(k, total);
    sim.add(this);
  }

  /** Current heat values in [0, 1], by key. */
  heat(kind: HeatKind): ReadonlyMap<string, number> {
    return this.ema[kind];
  }

  /** Average congestion of each conveyor since the start. */
  meanCongestion(): ReadonlyMap<string, number> {
    return this.avg(this.mean.congestion);
  }

  /** Share of samples in which each conveyor was blocked at its end. */
  blockedShare(): ReadonlyMap<string, number> {
    return this.avg(this.mean.blocked);
  }

  private avg(m: Map<string, number>): Map<string, number> {
    const out = new Map<string, number>();
    for (const [k, v] of m) out.set(k, this.samples ? v / this.samples : 0);
    return out;
  }

  step(): void {
    const sim = this.sim;
    if (sim.time + 1e-9 < this.next) return;
    const dt = Math.max(1e-6, sim.time - this.last);
    this.last = sim.time;
    this.next = sim.time + this.every;
    this.samples++;
    const a = 1 - Math.exp(-dt / this.window);
    const first = this.samples === 1;
    const put = (m: Map<string, number>, k: string, x: number) => {
      const prev = m.get(k);
      m.set(k, prev === undefined || first ? x : prev + (x - prev) * a);
    };
    const add = (m: Map<string, number>, k: string, x: number) => m.set(k, (m.get(k) ?? 0) + x);
    const busyShare = (key: string, total: number) => {
      const prev = this.lastBusy.get(key) ?? 0;
      this.lastBusy.set(key, total);
      return Math.min(1, Math.max(0, (total - prev) / dt));
    };

    for (const node of sim.nodes) {
      if (node instanceof Track) {
        let used = 0;
        for (const l of node.loads) used += l.length + node.spacing;
        const fill = Math.min(1, used / node.length);
        put(this.ema.congestion, node.id, fill);
        add(this.mean.congestion, node.id, fill);
        add(this.mean.blocked, node.id, node.blocked ? 1 : 0);
      } else if (node instanceof Station) {
        put(this.ema.utilisation, node.id, busyShare(node.id, node.busy.busyTime(sim.time)));
      } else if (node instanceof StorageAisle) {
        for (let l = 0; l < node.levels; l++) {
          const k = `${node.id}/shuttle/${l}`;
          put(this.ema.utilisation, k, busyShare(k, node.shuttleBusyTime(l)));
        }
        for (let i = 0; i < node.liftCount; i++) {
          const k = `${node.id}/lift/${i}`;
          put(this.ema.utilisation, k, busyShare(k, node.liftBusyTime(i)));
        }
      }
    }
    for (const src of sim.busySources) {
      for (const [k, total] of src.busyTimes(sim.time)) put(this.ema.utilisation, k, busyShare(k, total));
    }
  }
}

const registry = new WeakMap<Simulation, Monitor>();

/**
 * The monitor for a simulation (created on first use, sampling from then on).
 * Options only apply on the first call; a later call with different options
 * throws (create a `new Monitor(sim, opts)` for a second one).
 */
export function monitor(sim: Simulation, opts?: MonitorOptions): Monitor {
  let m = registry.get(sim);
  if (!m) {
    m = new Monitor(sim, opts);
    registry.set(sim, m);
  } else if (opts && ((opts.every !== undefined && opts.every !== m.every) || (opts.window !== undefined && opts.window !== m.window))) {
    throw new Error(`monitor: this simulation's monitor already samples every ${m.every} s with window ${m.window} s; got ${JSON.stringify(opts)}. Create a new Monitor(sim, opts) for different settings.`);
  }
  return m;
}
