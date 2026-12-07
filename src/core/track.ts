import type { Load, FlowNode, LoadSize } from './load.js';
import type { Pose } from './math.js';
import type { Path } from './path.js';
import type { Simulation } from './simulation.js';

/**
 * What a load does when the exit it wants is full:
 * - "wait": stop at the end of the track until that exit can take it (accumulate).
 * - "recirculate": take another exit that still leads to its destination, if one
 *   can take it now (for example, go round a loop and try again).
 */
export type BlockedPolicy = 'wait' | 'recirculate';

/** Custom exit choice for a track; return null to keep the load waiting. */
export type Router = (load: Load, track: Track, sim: Simulation) => FlowNode | null;

export interface TrackOptions {
  id: string;
  path: Path;
  /** Conveyor speed in m/s. Default 0.8. */
  speed?: number;
  /** Minimum clear gap between consecutive loads, in metres. Default 0.05. */
  spacing?: number;
  /** Behaviour when the preferred exit is full. Default "wait". */
  policy?: BlockedPolicy;
  /** Conveyor width in metres, for display. Default 0.56. */
  width?: number;
  /** Optional custom routing for this track's exits. */
  router?: Router;
  /** How it looks: rollers or a belt. Default "roller". */
  style?: 'roller' | 'belt';
}

const EPS = 1e-9;

/**
 * A conveyor segment. Loads move along its path at the conveyor speed, queue
 * behind each other without overlapping, and leave from the end into one of
 * its exits (other tracks or equipment).
 */
export class Track implements FlowNode {
  readonly id: string;
  readonly path: Path;
  speed: number;
  spacing: number;
  policy: BlockedPolicy;
  router: Router | undefined;
  /** Conveyor width in metres, for display. */
  width: number;
  /** How it looks. */
  readonly style: 'roller' | 'belt';
  /** Loads on the track, front (furthest along) first. */
  readonly loads: Load[] = [];
  /** Downstream nodes, in priority order. The first exit is the default route. */
  readonly exits: FlowNode[] = [];
  /** True if the front load reached the end but could not leave during the last step. */
  blocked = false;
  /** When false, nothing on this track moves (a stopped or failed conveyor). */
  running = true;
  /** True while failed: stopped, and routing sends loads around it. */
  down = false;

  constructor(
    readonly sim: Simulation,
    opts: TrackOptions,
  ) {
    this.id = opts.id;
    this.path = opts.path;
    this.speed = opts.speed ?? 0.8;
    this.spacing = opts.spacing ?? 0.05;
    this.policy = opts.policy ?? 'wait';
    this.width = opts.width ?? 0.56;
    this.style = opts.style ?? 'roller';
    this.router = opts.router;
    sim.add(this);
  }

  get length(): number {
    return this.path.length;
  }

  /** Add downstream exits. Returns this track for chaining. */
  connect(...nodes: FlowNode[]): this {
    for (const n of nodes) this.exits.push(n);
    this.sim.invalidateRoutes();
    return this;
  }

  canAccept(load: LoadSize): boolean {
    if (this.down) return false;
    const last = this.loads[this.loads.length - 1];
    if (!last) return true;
    return last.s - last.length / 2 - this.spacing >= load.length / 2 - EPS;
  }

  accept(load: Load): void {
    load.holder = this;
    load.s = 0;
    load.movedStep = this.sim.stepCount;
    this.loads.push(load);
    load.log(this.sim.time, this.id, 'enter');
  }

  /** Remove a specific load from this track (for example, a manual removal). */
  remove(load: Load): boolean {
    const i = this.loads.indexOf(load);
    if (i < 0) return false;
    this.loads.splice(i, 1);
    if (load.holder === this) load.holder = null;
    return true;
  }

  poseOf(load: Load, out: Pose): Pose {
    return this.path.pointAt(load.s, out);
  }

  /** Advance every load by one simulation step, then hand finished loads on. */
  step(): void {
    const loads = this.loads;
    if (!loads.length) {
      this.blocked = false;
      return;
    }
    const sim = this.sim;
    const step = sim.stepCount;
    const len = this.path.length;
    if (!this.running) return;
    {
      const advance = this.speed * sim.dt;
      for (let i = 0; i < loads.length; i++) {
        const load = loads[i] as Load;
        if (load.movedStep === step) continue;
        load.movedStep = step;
        let limit = len;
        if (i > 0) {
          const ahead = loads[i - 1] as Load;
          limit = ahead.s - ahead.length / 2 - this.spacing - load.length / 2;
        }
        const target = Math.min(load.s + advance, limit);
        if (target > load.s) load.s = target;
      }
    }
    this.blocked = false;
    while (loads.length) {
      const front = loads[0] as Load;
      if (front.s < len - EPS) break;
      const next = sim.route(this, front);
      if (!next || !next.canAccept(front)) {
        this.blocked = true;
        break;
      }
      loads.shift();
      next.accept(front);
    }
  }
}
