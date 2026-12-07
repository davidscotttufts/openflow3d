import type { FlowNode, Load, LoadSize } from '../load.js';
import { type Frame, type Pose, type Vec3, toWorld } from '../math.js';
import { BusyTracker } from '../metrics.js';
import type { Simulation } from '../simulation.js';

export interface StationOptions {
  id: string;
  /** Where the station stands. */
  position: Vec3;
  /** Heading in radians (from +x toward +z). Default 0. */
  yaw?: number;
  /** Loads processed at the same time. Default 1. */
  capacity?: number;
  /** Processing time in seconds: a constant or a function of the load. */
  processTime: number | ((load: Load, sim: Simulation) => number);
  /** Where finished loads go. Without an output, finished loads are removed. */
  output?: FlowNode;
  /** Called when a load finishes processing, before release; set `load.dest` here. */
  onDone?: (load: Load, sim: Simulation) => void;
  /** Spacing between load positions at the station, in metres. Default 0.7. */
  slotPitch?: number;
}

/**
 * A workstation: accepts up to `capacity` loads, holds each for its processing
 * time, then releases it to `output` as soon as there is room. Utilisation is
 * the fraction of time at least one load is being processed.
 */
export class Station implements FlowNode {
  readonly id: string;
  readonly frame: Frame;
  readonly capacity: number;
  private readonly processing: Load[] = [];
  private readonly finished: Load[] = [];
  readonly busy: BusyTracker;
  /** When false the station takes no new loads (for example, staff on a break). */
  open = true;
  /** True while failed: takes no new loads; loads already here finish. */
  down = false;
  /** Where finished loads go (can be set after construction). Without one, they are removed. */
  output: FlowNode | undefined;

  constructor(
    readonly sim: Simulation,
    private readonly opts: StationOptions,
  ) {
    this.id = opts.id;
    this.frame = { origin: { ...opts.position }, yaw: opts.yaw ?? 0 };
    this.capacity = opts.capacity ?? 1;
    this.output = opts.output;
    this.busy = new BusyTracker(sim.time);
    sim.add(this);
  }

  /** Loads currently at the station (processing or waiting to leave). */
  get occupancy(): number {
    return this.processing.length + this.finished.length;
  }

  canAccept(_load: LoadSize): boolean {
    return this.open && !this.down && this.occupancy < this.capacity;
  }

  accept(load: Load): void {
    const sim = this.sim;
    load.holder = this;
    load.log(sim.time, this.id, 'enter');
    this.processing.push(load);
    this.busy.set(sim.time, true);
    const pt = this.opts.processTime;
    const dur = typeof pt === 'number' ? pt : pt(load, sim);
    sim.schedule(dur, () => this.finish(load));
  }

  private finish(load: Load): void {
    const sim = this.sim;
    const i = this.processing.indexOf(load);
    if (i >= 0) this.processing.splice(i, 1);
    if (!this.processing.length) this.busy.set(sim.time, false);
    load.log(sim.time, this.id, 'processed');
    sim.metrics.mark(`${this.id}.processed`, sim.time);
    this.opts.onDone?.(load, sim);
    sim.emit('processed', { station: this.id, load });
    this.finished.push(load);
    this.release();
  }

  private release(): void {
    const out = this.output;
    while (this.finished.length) {
      const load = this.finished[0] as Load;
      if (!out) {
        this.finished.shift();
        this.sim.removeLoad(load);
        continue;
      }
      if (!out.canAccept(load)) return;
      this.finished.shift();
      out.accept(load);
    }
  }

  step(): void {
    if (this.finished.length) this.release();
  }

  utilisation(): number {
    return this.busy.utilisation(this.sim.time);
  }

  poseOf(load: Load, out: Pose): Pose {
    let idx = this.processing.indexOf(load);
    if (idx < 0) idx = this.processing.length + this.finished.indexOf(load);
    const pitch = this.opts.slotPitch ?? 0.7;
    const offset = (idx - (this.capacity - 1) / 2) * pitch;
    return toWorld(this.frame, 0, 0, offset, out);
  }
}
