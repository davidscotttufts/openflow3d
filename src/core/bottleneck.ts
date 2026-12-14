import { Station } from './equipment/station.js';
import { StorageAisle } from './equipment/storage.js';
import type { Simulation } from './simulation.js';
import { assertKnownKeys } from './keys.js';

/** Cumulative busy seconds of every busy-reporting part, keyed like failure targets ("pick1", "aisle/lift/0", "amr/vehicle/2"). */
export function busyTotals(sim: Simulation): Map<string, number> {
  return totals(sim);
}

/** `busyTotals`; with `perServer`, a station of capacity n counts its server-seconds ÷ n (busy only when every server works). */
function totals(sim: Simulation, perServer?: boolean): Map<string, number> {
  const out = new Map<string, number>();
  for (const node of sim.nodes) {
    if (node instanceof Station) out.set(node.id, perServer ? node.serverBusyTime() / node.capacity : node.busy.busyTime(sim.time));
    else if (node instanceof StorageAisle) {
      for (let l = 0; l < node.levels; l++) out.set(`${node.id}/shuttle/${l}`, node.shuttleBusyTime(l));
      for (let i = 0; i < node.liftCount; i++) out.set(`${node.id}/lift/${i}`, node.liftBusyTime(i));
    }
  }
  for (const src of sim.busySources) for (const [k, t] of src.busyTimes(sim.time)) out.set(k, t);
  return out;
}

/** A point to measure utilisation from (e.g. the end of a warm-up). */
export interface BusyMark {
  time: number;
  totals: Map<string, number>;
}

/** Remember busy totals now, to measure utilisation from here (`utilisationReport(sim, mark)`). */
export function markBusy(sim: Simulation): BusyMark {
  return { time: sim.time, totals: busyTotals(sim) };
}

export interface BusyShare {
  /** Part id, as a failure target. */
  id: string;
  /** Busy share over the period, 0–1. */
  busy: number;
}

/**
 * Busy share of every part since `from` (default: time 0), busiest first. The
 * top of the list is where a bottleneck usually is; parts above ~85% leave
 * little room for peaks.
 */
export function utilisationReport(sim: Simulation, from?: BusyMark): BusyShare[] {
  const t0 = from?.time ?? 0;
  const span = sim.time - t0;
  if (span <= 0) return [];
  const out: BusyShare[] = [];
  for (const [id, total] of busyTotals(sim)) {
    const before = from?.totals.get(id) ?? 0;
    out.push({ id, busy: Math.min(1, Math.max(0, (total - before) / span)) });
  }
  return out.sort((a, b) => b.busy - a.busy || (a.id < b.id ? -1 : 1));
}

export interface ShiftingOptions {
  /** Seconds between samples, at least the time step `dt`. Default 60. */
  interval?: number;
  /** Busy share within a sample at or above which a part counts as active (not waiting). Default 0.98. */
  active?: number;
  /** Only parts whose id passes this test. Default: all. */
  include?: (id: string) => boolean;
}

export interface BottleneckShare {
  id: string;
  /** Share of the measured time this part was the only bottleneck. */
  sole: number;
  /** Share of the time it was a shifting bottleneck (handing over to or from another). */
  shifting: number;
  /** sole + shifting. */
  total: number;
}

/**
 * The shifting-bottleneck (active-period) method, sampled: every `interval`
 * seconds each part is active if it was busy for at least `active` of the
 * interval (a station with several servers: its capacity in use, so all of them), and the part with the longest unbroken active period is the
 * bottleneck at that moment. Where the bottleneck changes and the old and new
 * parts are both active, the overlap counts as shifting for both. Shows which
 * parts limit the system and how often the limit moves, not just which is busiest.
 *
 * ```ts
 * const bn = new ShiftingBottleneck(sim);
 * sim.run(8 * 3600);
 * bn.shares(); // [{ id: 'aisle/lift/0', sole: 0.61, shifting: 0.07, total: 0.68 }, …]
 * ```
 */
export class ShiftingBottleneck {
  readonly interval: number;
  private readonly activeAt: number;
  private readonly include: (id: string) => boolean;
  private last: Map<string, number> | null = null;
  private lastTime = 0;
  private next: number;
  private readonly runStart = new Map<string, number>();
  private readonly sole = new Map<string, number>();
  private readonly shift = new Map<string, number>();
  private prev: string | null = null;
  private measured = 0;
  private started: number;

  constructor(
    readonly sim: Simulation,
    opts: ShiftingOptions = {},
  ) {
    if (!opts || typeof opts !== 'object' || Array.isArray(opts)) throw new TypeError('ShiftingBottleneck: options must be an object, { interval?, active?, include? }');
    // A misspelt option ("intervall") would otherwise run with the default: an error, as for replicateScenario.
    assertKnownKeys(opts, ['interval', 'active', 'include'], 'ShiftingBottleneck');
    this.interval = opts.interval ?? 60;
    if (!(Number.isFinite(this.interval) && this.interval > 0)) throw new RangeError(`ShiftingBottleneck: interval must be a positive number of seconds, got ${opts.interval}`);
    // One sample per step at most: a shorter interval would silently sample once a step instead.
    if (this.interval < sim.dt - 1e-12) throw new RangeError(`ShiftingBottleneck: interval (${this.interval} s) must be at least the time step (dt = ${sim.dt} s)`);
    this.activeAt = opts.active ?? 0.98;
    if (!(typeof this.activeAt === 'number' && this.activeAt > 0 && this.activeAt <= 1)) throw new RangeError(`ShiftingBottleneck: active must be a share above 0 and at most 1, got ${opts.active}`);
    if (opts.include !== undefined && typeof opts.include !== 'function') throw new TypeError('ShiftingBottleneck: include must be a function of the part id');
    this.include = opts.include ?? (() => true);
    this.started = sim.time;
    this.next = sim.time + this.interval;
    // Measure from now: the first interval counts too.
    this.last = totals(sim, true);
    this.lastTime = sim.time;
    sim.add(this);
  }

  /** Forget everything measured so far (e.g. after a warm-up). */
  reset(): void {
    this.last = totals(this.sim, true);
    this.lastTime = this.sim.time;
    this.runStart.clear();
    this.sole.clear();
    this.shift.clear();
    this.prev = null;
    this.measured = 0;
    this.started = this.sim.time;
    this.next = this.sim.time + this.interval;
  }

  step(): void {
    const now = this.sim.time;
    if (now + 1e-9 < this.next) return;
    // With an interval under the step size, sample once per step without falling behind.
    while (this.next <= now + 1e-9) this.next += this.interval;
    const cur = totals(this.sim, true);
    if (!this.last) {
      this.last = cur;
      this.lastTime = now;
      return;
    }
    const span = now - this.lastTime;
    if (span <= 0) return;
    let best: string | null = null;
    let bestLen = -1;
    const active = new Set<string>();
    for (const [id, total] of cur) {
      if (!this.include(id)) continue;
      const share = (total - (this.last.get(id) ?? 0)) / span;
      if (share >= this.activeAt) {
        active.add(id);
        if (!this.runStart.has(id)) this.runStart.set(id, this.lastTime);
        const len = now - (this.runStart.get(id) as number);
        if (len > bestLen || (len === bestLen && best !== null && id < best)) {
          best = id;
          bestLen = len;
        }
      } else this.runStart.delete(id);
    }
    if (best) {
      if (this.prev && this.prev !== best && active.has(this.prev)) {
        this.shift.set(best, (this.shift.get(best) ?? 0) + span);
        this.shift.set(this.prev, (this.shift.get(this.prev) ?? 0) + span);
      } else this.sole.set(best, (this.sole.get(best) ?? 0) + span);
    }
    this.prev = best;
    this.measured += span;
    this.last = cur;
    this.lastTime = now;
  }

  /** Each part's share of the measured time as bottleneck, most first. */
  shares(): BottleneckShare[] {
    const T = this.measured;
    if (T <= 0) return [];
    const ids = new Set([...this.sole.keys(), ...this.shift.keys()]);
    return [...ids]
      .map((id) => {
        const sole = (this.sole.get(id) ?? 0) / T;
        const shifting = (this.shift.get(id) ?? 0) / T;
        return { id, sole, shifting, total: sole + shifting };
      })
      .sort((a, b) => b.total - a.total || (a.id < b.id ? -1 : 1));
  }

  /** Seconds measured so far. */
  get measuredTime(): number {
    return this.measured;
  }

  /** Simulation time measuring started (construction or last `reset`). */
  get since(): number {
    return this.started;
  }
}
