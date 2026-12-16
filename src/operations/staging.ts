import { assertInteger, assertNonNegative, assertPair, assertPositive, warnUnknownKeys } from '../core/equipment/check.js';
import type { FlowNode, Load } from '../core/load.js';
import { type Frame, type Pose, pose, toWorld } from '../core/math.js';
import type { Simulation } from '../core/simulation.js';

export interface StagingOptions {
  /** Loads it holds. */
  capacity: number;
  /** Seconds to move one load from here onto the truck. Default 10. */
  loadTime?: number;
  /** Its first place, as an [x, z] offset from the door in the dock's frame (+x into the hall). Default [3, 0]. */
  at?: [x: number, z: number];
  /** Places side by side, along z. Default 6. */
  columns?: number;
  /** From one place to the next, in metres. Default 0.8. */
  pitch?: number;
}

/** Seconds a load is shown moving to its place. */
const SETTLE = 2;

/** The floor area of a `DockDoor` where loads wait for their truck. It holds the loads; the door decides when they go. */
export class Staging implements FlowNode {
  readonly capacity: number;
  readonly loadTime: number;
  private readonly slots: (Load | undefined)[] = [];
  private readonly came = new Map<Load, { from: Pose; t: number }>();
  private readonly at: readonly [number, number];
  private readonly columns: number;
  private readonly pitch: number;
  private readonly held: Load[] = [];

  constructor(
    private readonly sim: Simulation,
    readonly id: string,
    private readonly frame: Frame,
    o: StagingOptions,
  ) {
    if (!o || typeof o !== 'object') throw new TypeError(`"${id}": staging must be { capacity, loadTime?, at?, columns?, pitch? }`);
    warnUnknownKeys((m) => sim.warn(m), id, o, ['capacity', 'loadTime', 'at', 'columns', 'pitch']);
    if (o.capacity === undefined) throw new TypeError(`"${id}": capacity is required (the loads it holds)`);
    assertInteger(id, 'capacity', o.capacity);
    assertInteger(id, 'columns', o.columns);
    assertNonNegative(id, 'loadTime', o.loadTime);
    assertPositive(id, 'pitch', o.pitch);
    assertPair(id, 'at', o.at);
    this.capacity = o.capacity;
    this.loadTime = o.loadTime ?? 10;
    this.at = o.at ?? [3, 0];
    this.columns = o.columns ?? 6;
    this.pitch = o.pitch ?? 0.8;
    // It holds loads, so counts of what is where have to know it.
    sim.add(this);
  }

  /** The loads here, first come first. */
  get loads(): readonly Load[] {
    return this.held;
  }

  /** Places left. */
  get free(): number {
    return this.capacity - this.held.length;
  }

  add(load: Load): void {
    const from = load.holder ? load.holder.poseOf(load, pose()) : undefined;
    let i = this.slots.indexOf(undefined);
    if (i < 0) i = this.slots.length;
    this.slots[i] = load;
    this.held.push(load);
    load.holder = this;
    load.log(this.sim.time, this.id, 'staged');
    if (Math.max(load.length, load.width) > this.pitch) this.sim.warn(`"${this.id}": a load ${Math.max(load.length, load.width)} m long stands in places ${this.pitch} m apart, so loads are drawn inside each other; set staging.pitch`);
    if (from) this.came.set(load, { from, t: this.sim.time });
  }

  remove(load: Load): void {
    this.held.splice(this.held.indexOf(load), 1);
    this.slots[this.slots.indexOf(load)] = undefined;
    this.came.delete(load);
  }

  // The door takes loads for it (`DockDoor.accept`); nothing else hands it any.
  canAccept(): boolean {
    return false;
  }

  accept(): void {
    throw new Error(`"${this.id}" takes loads through its door`);
  }

  poseOf(load: Load, out: Pose): Pose {
    const i = Math.max(0, this.slots.indexOf(load));
    toWorld(this.frame, this.at[0] + Math.floor(i / this.columns) * this.pitch, 0, this.at[1] + (i % this.columns) * this.pitch, out);
    const c = this.came.get(load);
    const f = c ? (this.sim.time - c.t) / SETTLE : 1;
    if (c && f < 1) for (const k of ['x', 'y', 'z'] as const) out[k] = c.from[k] + (out[k] - c.from[k]) * f;
    return out;
  }
}
