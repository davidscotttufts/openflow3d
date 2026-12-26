import { type FlowNode, type Load, type LoadSize, stopOver } from '../load.js';
import { type Pose, type Vec3, setPose } from '../math.js';
import type { Simulation } from '../simulation.js';
import { assertId, assertPoint, warnUnknownKeys } from './check.js';

export interface SinkOptions {
  id: string;
  /** Where loads disappear, for display. Default origin. */
  position?: Vec3;
  /** Called with each load just before it is removed. */
  onConsume?: (load: Load, sim: Simulation) => void;
}

/**
 * Takes any load and removes it from the system, recording throughput
 * (`<id>.consumed`) and time in system (`stat('<id>.timeInSystem')`).
 */
export class Sink implements FlowNode {
  readonly id: string;
  private readonly position: Vec3;

  constructor(
    readonly sim: Simulation,
    private readonly opts: SinkOptions,
  ) {
    this.id = assertId('Sink', opts);
    warnUnknownKeys((m) => sim.warn(m), `Sink "${opts.id}"`, opts, ['id', 'position', 'onConsume']);
    assertPoint(opts.id, 'position', opts.position);
    if (opts.onConsume !== undefined && typeof opts.onConsume !== 'function') throw new TypeError(`"${opts.id}": onConsume must be a function`);
    this.position = opts.position ?? { x: 0, y: 0, z: 0 };
    sim.add(this);
  }

  canAccept(_load: LoadSize): boolean {
    return true;
  }

  accept(load: Load): void {
    const sim = this.sim;
    load.holder = this;
    load.log(sim.time, this.id, 'consumed');
    sim.metrics.mark(`${this.id}.consumed`, sim.time);
    sim.metrics.stat(`${this.id}.timeInSystem`).add(sim.time - load.createdAt);
    stopOver(sim, load, this.id);
    this.opts.onConsume?.(load, sim);
    sim.removeLoad(load);
  }

  poseOf(_load: Load, out: Pose): Pose {
    const p = this.position;
    return setPose(out, p.x, p.y, p.z);
  }
}
