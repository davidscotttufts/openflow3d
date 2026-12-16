import type { FlowNode, Load, LoadSize } from '../load.js';
import { type Pose, type Vec3, toWorld } from '../math.js';
import type { Simulation } from '../simulation.js';
import { assertId, assertInteger, assertNode, assertPoint, assertPositive, warnUnknownKeys } from './check.js';

export interface BufferOptions {
  id: string;
  /** Where waiting loads go next. Required. */
  output: FlowNode;
  /** Loads it holds at most. Default unlimited. */
  capacity?: number;
  /**
   * Where the buffer is drawn; waiting loads line up along +x from here. Default the origin.
   * Keep that line clear of other equipment: place the buffer beside its output track, or
   * `capacity` × `pitch` back from the track's start.
   */
  position?: Vec3;
  /** Spacing of waiting loads when drawn, in metres. Default 0.7. */
  pitch?: number;
}

/**
 * A first-in, first-out waiting area with no travel time: loads wait here until
 * the output has room, and move on the moment it does. Use it for abstract
 * queues (a waiting area, an order pool, a model's inbound backlog), where a
 * conveyor's length and speed would get in the way. Waiting time is recorded in
 * `stat('<id>.wait')`; the number waiting is `length`.
 */
export class Buffer implements FlowNode {
  readonly id: string;
  readonly capacity: number;
  output: FlowNode;
  private downFlag = false;
  /**
   * True while failed; routing avoids it. Setting it directly works like
   * `failures(sim).set(id, ...)` for routing: cached routes are re-planned.
   */
  get down(): boolean {
    return this.downFlag;
  }
  set down(v: boolean) {
    if (v === this.downFlag) return;
    this.downFlag = v;
    this.sim.invalidateRoutes();
  }
  private readonly queue: { load: Load; since: number }[] = [];
  /** Arrival number of each waiting load; its place in the queue is that minus `served`. */
  private readonly seqOf = new Map<Load, number>();
  private arrivals = 0;
  private served = 0;
  private readonly origin: Vec3;
  private readonly pitch: number;
  private tight = false;
  private area = 0;
  private lastChange = 0;

  constructor(
    readonly sim: Simulation,
    opts: BufferOptions,
  ) {
    this.id = assertId('Buffer', opts);
    warnUnknownKeys((m) => sim.warn(m), `Buffer "${opts.id}"`, opts, ['id', 'output', 'capacity', 'position', 'pitch']);
    assertNode(opts.id, 'output', opts.output);
    if (opts.capacity !== Infinity) assertInteger(opts.id, 'capacity', opts.capacity);
    assertPositive(opts.id, 'pitch', opts.pitch);
    assertPoint(opts.id, 'position', opts.position);
    this.output = opts.output;
    this.capacity = opts.capacity ?? Infinity;
    this.origin = { ...(opts.position ?? { x: 0, y: 0, z: 0 }) };
    this.pitch = opts.pitch ?? 0.7;
    sim.add(this);
    // Downstream equipment frees room when it finishes something: try again then.
    sim.on('processed', () => {
      if (this.queue.length) sim.schedule(0, () => this.push());
    });
  }

  /** Loads waiting now. */
  get length(): number {
    return this.queue.length;
  }

  /** Time-average number waiting since the start. */
  meanLength(): number {
    const now = this.sim.time;
    const area = this.area + this.queue.length * (now - this.lastChange);
    return now > 0 ? area / now : 0;
  }

  private changed(): void {
    const now = this.sim.time;
    this.area += this.queue.length * (now - this.lastChange);
    this.lastChange = now;
  }

  outlets(): readonly FlowNode[] {
    return [this.output];
  }

  canAccept(_load: LoadSize): boolean {
    return !this.down && this.queue.length < this.capacity;
  }

  accept(load: Load): void {
    this.changed();
    load.holder = this;
    load.log(this.sim.time, this.id, 'enter');
    this.queue.push({ load, since: this.sim.time });
    this.seqOf.set(load, this.arrivals++);
    this.push();
    if (!this.tight && this.queue.length > 1 && load.length > this.pitch + 1e-9) {
      this.tight = true;
      this.sim.warn(`"${this.id}": waiting loads ${+load.length.toFixed(2)} m long overlap at a pitch of ${this.pitch} m. Results are not affected; to draw them apart, set pitch to ${+load.length.toFixed(2)} or more`);
    }
  }

  private push(): void {
    while (this.queue.length && this.output.canAccept(this.queue[0]!.load)) {
      this.changed();
      const { load, since } = this.queue.shift()!;
      this.seqOf.delete(load);
      this.served++;
      this.sim.metrics.stat(`${this.id}.wait`).add(this.sim.time - since);
      this.output.accept(load);
    }
  }

  step(): void {
    if (this.queue.length) this.push();
  }

  poseOf(load: Load, out: Pose): Pose {
    const seq = this.seqOf.get(load);
    const i = seq === undefined ? 0 : seq - this.served;
    return toWorld({ origin: this.origin, yaw: 0 }, Math.max(0, i) * this.pitch, 0, 0, out);
  }
}
