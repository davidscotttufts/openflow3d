import type { FailableParts } from './load.js';
import { type Dist, sample } from './dist.js';
import { Station } from './equipment/station.js';
import { StorageAisle } from './equipment/storage.js';
import type { Simulation } from './simulation.js';
import { Track } from './track.js';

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
  /** Time between failures (mean time between failures), in seconds. */
  mtbf: Dist;
  /** Time to repair, in seconds. */
  mttr: Dist;
  /** Don't fail before this time. Default 0. */
  startAfter?: number;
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

  constructor(readonly sim: Simulation) {}

  /** Check a target names something in the simulation; returns an error message or null. */
  check(target: FailureTarget): string | null {
    const [id, part, idx] = target.split('/');
    let node;
    try {
      node = this.sim.node(id ?? '');
    } catch {
      if (!this.sim.failable(id ?? '')) return `unknown node "${id}"`;
      return part === undefined ? null : `"${id}" has no parts that fail on their own`;
    }
    if (part === undefined) return null;
    const i = Number(idx);
    if (isFailableParts(node)) {
      if (!Number.isInteger(i)) return `"${target}": index must be a whole number`;
      return node.checkPart(part, i);
    }
    if (!(node instanceof StorageAisle)) return `"${id}" has no parts that fail on their own`;
    if (!Number.isInteger(i)) return `"${target}": index must be a whole number`;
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

  /** Fail (`down = true`) or repair (`false`) a target now. */
  set(target: FailureTarget, down: boolean): void {
    const err = this.check(target);
    if (err) throw new Error(`Failures: ${err}`);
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

  /** Fail a target at time `at` for `duration` seconds (or until repaired by hand if omitted). */
  schedule(target: FailureTarget, at: number, duration?: number): void {
    const err = this.check(target);
    if (err) throw new Error(`Failures: ${err}`);
    this.sim.at(at, () => this.set(target, true));
    if (duration !== undefined) this.sim.at(at + duration, () => this.set(target, false));
  }

  /** Fail and repair a target at random, forever. */
  random(target: FailureTarget, opts: RandomFailureOptions): void {
    const err = this.check(target);
    if (err) throw new Error(`Failures: ${err}`);
    const sim = this.sim;
    const fail = () => {
      this.set(target, true);
      sim.schedule(Math.max(1, sample(opts.mttr, sim.rng)), () => {
        this.set(target, false);
        sim.schedule(Math.max(1, sample(opts.mtbf, sim.rng)), fail);
      });
    };
    sim.at((opts.startAfter ?? 0) + Math.max(1, sample(opts.mtbf, sim.rng)), fail);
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
