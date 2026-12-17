import { assertInteger, assertNonNegative, assertPair, assertPositive, warnUnknownKeys } from '../core/equipment/check.js';
import { type PalletStack, palletPattern } from '../core/equipment/palletizer.js';
import type { FlowNode, Load } from '../core/load.js';
import { type Frame, type Pose, pose, toWorld } from '../core/math.js';
import type { Simulation } from '../core/simulation.js';
import { loadOrder } from './order-key.js';

/** Orders put together on pallets (`StagingOptions.pallets`). */
export interface OrderPallets {
  /** Orders that make a pallet full. */
  orders: number;
  /** Footprint, in metres. Default 1.2 × 0.8. */
  length?: number;
  width?: number;
}

export interface StagingOptions {
  /** Loads it holds. */
  capacity: number;
  /** Seconds to move one load from here onto the truck. Default 10. */
  loadTime?: number;
  /** Its first place, as an [x, z] offset from the door in the dock's frame (+x into the hall). Default [3, 0]. */
  at?: [x: number, z: number];
  /** Places side by side, along z. Default 6. */
  columns?: number;
  /** From one place to the next, in metres. Default 0.8, or 1.3 with `pallets`. */
  pitch?: number;
  /**
   * Put the orders for one truck together on pallets, here on the floor. A
   * pallet takes one place, one of the truck's `loads` and one `loadTime`,
   * however many orders are on it. Needs a shipping plan. Default: each order
   * is a load of its own.
   */
  pallets?: OrderPallets;
}

/** Pallet deck height, in metres. */
const DECK = 0.15;

/** How many orders are on a pallet that was stacked here; 0 for any other load. */
export const ordersOn = (load: Load): number => {
  const { orders } = load.data;
  return Array.isArray(orders) ? orders.length : 0;
};

/** Seconds a load is shown moving to its place. */
const SETTLE = 2;

/** The floor area of a `DockDoor` where loads wait for their truck. It holds the loads; the door decides when they go. */
export class Staging implements FlowNode {
  readonly capacity: number;
  readonly loadTime: number;
  readonly pallets: Readonly<Required<OrderPallets>> | undefined;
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
    if (!o || typeof o !== 'object') throw new TypeError(`"${id}": staging must be { capacity, loadTime?, at?, columns?, pitch?, pallets? }`);
    warnUnknownKeys((m) => sim.warn(m), id, o, ['capacity', 'loadTime', 'at', 'columns', 'pitch', 'pallets']);
    if (o.capacity === undefined) throw new TypeError(`"${id}": capacity is required (the loads it holds)`);
    assertInteger(id, 'capacity', o.capacity);
    assertInteger(id, 'columns', o.columns);
    assertNonNegative(id, 'loadTime', o.loadTime);
    assertPositive(id, 'pitch', o.pitch);
    assertPair(id, 'at', o.at);
    if (o.pallets !== undefined) {
      const p = o.pallets;
      if (!p || typeof p !== 'object') throw new TypeError(`"${id}": pallets must be { orders, length?, width? }`);
      warnUnknownKeys((m) => sim.warn(m), `${id}.pallets`, p, ['orders', 'length', 'width']);
      if (p.orders === undefined) throw new TypeError(`"${id}": pallets.orders is required (the orders that make one full)`);
      assertInteger(id, 'pallets.orders', p.orders);
      assertPositive(id, 'pallets.length', p.length);
      assertPositive(id, 'pallets.width', p.width);
      this.pallets = { orders: p.orders, length: p.length ?? 1.2, width: p.width ?? 0.8 };
    }
    this.capacity = o.capacity;
    this.loadTime = o.loadTime ?? 10;
    this.at = o.at ?? [3, 0];
    this.columns = o.columns ?? 6;
    this.pitch = o.pitch ?? (this.pallets ? 1.3 : 0.8);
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

  /** The pallet that takes another order for `truck`, if one stands here. */
  openPallet(truck: string, truckOf: (load: Load) => string | undefined): Load | undefined {
    return this.held.find((l) => {
      const n = ordersOn(l);
      return n > 0 && n < this.pallets!.orders && truckOf(l) === truck;
    });
  }

  /** Put an order's load on `pallet`, or on a new one, which is returned. The load itself is gone then, as at a palletizer. */
  stack(load: Load, pallet: Load | undefined): Load {
    const { sim } = this;
    const size = this.pallets!;
    const from = pallet ? undefined : load.holder?.poseOf(load, pose());
    let onto = pallet;
    if (!onto) {
      const { cols, rows, turned } = palletPattern(size.length, size.width, load);
      const stack: PalletStack = { cases: 0, size: [load.length, load.width, load.height], cols, rows, turned, deck: DECK };
      onto = sim.createLoad({ kind: 'pallet', length: size.length, width: size.width, height: DECK, dest: load.dest, data: { cases: [], orders: [], stack } }, this.id);
      this.add(onto);
      if (from) this.came.set(onto, { from, t: sim.time });
    }
    const on = onto.data as { cases: number[]; orders: string[]; stack: PalletStack };
    on.cases.push(load.id);
    on.orders.push(loadOrder(load) ?? String(load.id));
    const s = on.stack;
    s.cases++;
    // Read-only to everyone else: it grows only here, on the floor.
    (onto as { height: number }).height = s.deck + Math.ceil(s.cases / (s.cols * s.rows)) * s.size[2];
    load.holder = this;
    load.log(sim.time, this.id, 'staged');
    sim.removeLoad(load);
    return onto;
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
