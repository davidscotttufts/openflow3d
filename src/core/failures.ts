import type { FailableParts } from './load.js';
import { type Dist, checkDist, sample } from './dist.js';
import { Station } from './equipment/station.js';
import { StorageAisle } from './equipment/storage.js';
import type { Simulation } from './simulation.js';
import { Track } from './track.js';
import { warnUnknownKeys } from './equipment/check.js';

/**
 * A failure target, written as a string so it can live in JSON:
 * - "<nodeId>": a conveyor, a station, a whole storage aisle, or any node
 * - "<aisleId>/shuttle/<level>": one level's shuttle
 * - "<aisleId>/lift/<index>": one lift
 */
export type FailureTarget = string;

export interface FailureEvent {
  t: number;
  target: FailureTarget;
  down: boolean;
}

export interface RandomFailureOptions {
  /** Time between failures (mean time between failures), in seconds. Draws under 1 s count as 1 s. */
  mtbf: Dist;
  /** Time to repair, in seconds. Draws under 1 s count as 1 s. */
  mttr: Dist;
  /** Don't fail before this time (seconds, ≥ 0). The first up-time is drawn from this time, or from now if later. Default 0. */
  startAfter?: number;
}

/** Random failures of one target, from `Failures.random`. */
export interface RandomFailureHandle {
  /** No more failures from now on. A repair under way still happens. */
  stop(): void;
  /** True once stopped. */
  readonly stopped: boolean;
}

/**
 * Takes equipment out of service and brings it back, by hand, on a schedule or
 * at random. Routing avoids failed conveyors and stations; storage aisles keep
 * working on their remaining shuttles and lifts. Listen with
 * `sim.on('availability', ...)` to react (for example, to redirect work).
 */
export class Failures {
  readonly log: FailureEvent[] = [];
  private readonly downSince = new Map<FailureTarget, number>();
  private readonly downTotal = new Map<FailureTarget, number>();
  /**
   * Why each target is down: by hand, scheduled windows open now, random
   * failures under way. It is down while any cause is active.
   */
  private readonly causes = new Map<FailureTarget, { manual: boolean; windows: Set<number>; random: Set<number> }>();
  private nextCause = 1;

  private causesOf(target: FailureTarget) {
    let c = this.causes.get(target);
    if (!c) {
      c = { manual: false, windows: new Set(), random: new Set() };
      this.causes.set(target, c);
    }
    return c;
  }

  /** Bring the target's state in line with its causes. */
  private apply(target: FailureTarget): void {
    const c = this.causesOf(target);
    this.change(target, c.manual || c.windows.size > 0 || c.random.size > 0);
  }

  constructor(readonly sim: Simulation) {}

  /** Check a target names something in the simulation; returns an error message or null. */
  check(target: FailureTarget): string | null {
    if (typeof target !== 'string') return `a target must be a string such as "belt-3" or "aisle-1/lift/0", got ${target === null ? 'null' : typeof target}`;
    const [id, part, idx, extra] = target.split('/');
    // One spelling per target: "a/shuttle/01" or "a/shuttle/1.0" would be a second name for "a/shuttle/1".
    if (extra !== undefined || (part !== undefined && !/^(0|[1-9]\d*)$/.test(idx ?? ''))) return `"${target}": expected "<node>" or "<node>/<part>/<index>", the index a whole number written plainly (0, 1, 2…)`;
    let node;
    try {
      node = this.sim.node(id ?? '');
    } catch {
      if (!this.sim.failable(id ?? '')) return `unknown node "${id}"`;
      return part === undefined ? null : `"${id}" has no parts that fail on their own`;
    }
    if (part === undefined) return null;
    const i = Number(idx);
    if (isFailableParts(node)) return node.checkPart(part, i);
    if (!(node instanceof StorageAisle)) return `"${id}" has no parts that fail on their own`;
    if (part === 'shuttle') return i >= 0 && i < node.levels ? null : `"${id}" has levels 0–${node.levels - 1}`;
    if (part === 'lift') return i >= 0 && i < node.liftCount ? null : `"${id}" has lifts 0–${node.liftCount - 1}`;
    return `"${target}": expected /shuttle/<level> or /lift/<index>`;
  }

  isDown(target: FailureTarget): boolean {
    return this.downSince.has(target);
  }

  /** Targets that are down right now. */
  get downTargets(): FailureTarget[] {
    return [...this.downSince.keys()];
  }

  /** Total seconds a target has been down so far. */
  downtime(target: FailureTarget): number {
    const since = this.downSince.get(target);
    return (this.downTotal.get(target) ?? 0) + (since !== undefined ? this.sim.time - since : 0);
  }

  private record(target: FailureTarget, down: boolean): void {
    const t = this.sim.time;
    if (down) this.downSince.set(target, t);
    else {
      const since = this.downSince.get(target) ?? t;
      this.downTotal.set(target, (this.downTotal.get(target) ?? 0) + t - since);
      this.downSince.delete(target);
    }
    this.log.push({ t, target, down });
  }

  /**
   * Fail (`down = true`) or repair (`false`) a target by hand, now. A target
   * failed by hand stays down until repaired by hand, whatever random
   * repairs or scheduled windows do meanwhile. A repair by hand ends every
   * cause: open scheduled windows and a random failure under way too (random
   * failures then carry on with their next draw). `down` must be a boolean
   * (the string "false" would fail it).
   */
  set(target: FailureTarget, down: boolean): void {
    if (typeof down !== 'boolean') throw new TypeError(`Failures.set("${String(target)}"): down must be true or false, got ${JSON.stringify(down)}`);
    const err = this.check(target);
    if (err) throw new Error(`Failures: ${err}`);
    const c = this.causesOf(target);
    if (down) c.manual = true;
    else {
      c.manual = false;
      c.windows.clear();
      c.random.clear();
    }
    this.apply(target);
  }

  /** Make the target's actual state `down` (no checks; causes are kept by the callers). */
  private change(target: FailureTarget, down: boolean): void {
    if (down === this.isDown(target)) return;
    const sim = this.sim;
    const [id, part, idx] = target.split('/') as [string, string | undefined, string | undefined];
    const whole = sim.failable(id);
    if (whole) {
      whole.setDown(down);
      this.record(target, down);
      sim.invalidateRoutes();
      sim.metrics.inc(down ? 'failures' : 'repairs');
      sim.emit('availability', { target, down });
      return;
    }
    const node = sim.node(id);
    if (part !== undefined && isFailableParts(node)) node.setPartDown(part, Number(idx), down);
    else if (part === 'shuttle') (node as StorageAisle).setShuttleDown(Number(idx), down);
    else if (part === 'lift') (node as StorageAisle).setLiftDown(Number(idx), down);
    else if (node instanceof StorageAisle) {
      for (let i = 0; i < node.liftCount; i++) node.setLiftDown(i, down);
      for (let l = 0; l < node.levels; l++) node.setShuttleDown(l, down);
      node.down = down;
    } else if (node instanceof Track) {
      node.down = down;
      node.running = !down;
    } else if (node instanceof Station) {
      node.down = down;
    } else node.down = down;

    this.record(target, down);
    if (!part) sim.invalidateRoutes();
    sim.metrics.inc(down ? 'failures' : 'repairs');
    sim.emit('availability', { target, down });
  }

  /**
   * Fail a target at time `at` for `duration` seconds (or until repaired by
   * hand if omitted). Overlapping windows on one target add up: it comes back
   * only when the last one ends, and not while it is failed by hand or by a
   * random failure under way. An `at` already past starts the failure now
   * (and raises a `sim.warn`ing); the window still ends at `at + duration`.
   */
  schedule(target: FailureTarget, at: number, duration?: number): void {
    const err = this.check(target);
    if (err) throw new Error(`Failures: ${err}`);
    if (!Number.isFinite(at)) throw new Error(`Failures.schedule("${target}"): at must be a finite time, got ${at}`);
    if (duration !== undefined && !(Number.isFinite(duration) && duration >= 0)) throw new Error(`Failures.schedule("${target}"): duration must be a finite number ≥ 0, got ${duration}`);
    if (at < this.sim.time - 1e-9) this.sim.warn(`Failures.schedule("${target}"): at ${at} s is already past (now ${this.sim.time} s); the failure starts now`);
    if (duration === undefined) {
      this.sim.at(at, () => this.set(target, true));
      return;
    }
    const w = this.nextCause++;
    this.sim.at(at, () => {
      this.causesOf(target).windows.add(w);
      this.apply(target);
    });
    this.sim.at(at + duration, () => {
      this.causesOf(target).windows.delete(w);
      this.apply(target);
    });
  }

  /**
   * Fail and repair a target at random until stopped: up for a draw of `mtbf`,
   * then down for a draw of `mttr`, and so on (each draw at least 1 s). A
   * random repair ends only this random failure: a target also failed by
   * hand or in a scheduled window stays down. Draws
   * come from `sim.rng`, or from the stream `failures:<target>` when the
   * simulation uses `streams: 'separate'`.
   */
  random(target: FailureTarget, opts: RandomFailureOptions): RandomFailureHandle {
    const err = this.check(target);
    if (err) throw new Error(`Failures: ${err}`);
    if (!opts || typeof opts !== 'object') throw new TypeError(`Failures.random("${target}"): expected options { mtbf, mttr, startAfter? }, got ${String(opts)}`);
    warnUnknownKeys((m) => this.sim.warn(m), `Failures.random("${target}")`, opts, ['mtbf', 'mttr', 'startAfter']);
    for (const k of ['mtbf', 'mttr'] as const) {
      const e = checkDist(opts[k], { nonNegative: true });
      if (e) throw new Error(`Failures.random("${target}"): ${k} ${e}`);
    }
    const startAfter = opts.startAfter ?? 0;
    if (!(Number.isFinite(startAfter) && startAfter >= 0)) throw new Error(`Failures.random("${target}"): startAfter must be a finite time ≥ 0, got ${startAfter}`);
    const sim = this.sim;
    const rng = sim.rngFor(`failures:${target}`);
    let stopped = false;
    let cancel: (() => void) | null = null;
    const cause = this.nextCause++;
    const failAfter = (from: number) => {
      cancel = sim.atDrawn(() => [from + Math.max(1, sample(opts.mtbf, rng)), fail]);
    };
    const fail = () => {
      cancel = null;
      if (stopped) return;
      this.causesOf(target).random.add(cause);
      this.apply(target);
      const from = sim.time;
      const repaired = () => {
        this.causesOf(target).random.delete(cause);
        this.apply(target);
        if (!stopped) failAfter(sim.time);
      };
      sim.atDrawn(() => [from + Math.max(1, sample(opts.mttr, rng)), repaired]);
    };
    // The first up-time counts from now (or from startAfter, if later), so random() called mid-run keeps it.
    failAfter(Math.max(sim.time, startAfter));
    return {
      stop() {
        stopped = true;
        cancel?.();
        cancel = null;
      },
      get stopped() {
        return stopped;
      },
    };
  }
}

const registry = new WeakMap<Simulation, Failures>();

/** The failure manager for a simulation (created on first use). */
export function failures(sim: Simulation): Failures {
  let f = registry.get(sim);
  if (!f) {
    f = new Failures(sim);
    registry.set(sim, f);
  }
  return f;
}

function isFailableParts(n: unknown): n is FailableParts {
  return typeof (n as Partial<FailableParts>).setPartDown === 'function';
}
