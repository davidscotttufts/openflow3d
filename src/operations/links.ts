import type { Order } from '../core/demand.js';
import { assertKnownKeys } from '../core/keys.js';
import { Depalletizer } from '../core/equipment/palletizer.js';
import type { Load } from '../core/load.js';
import type { Simulation } from '../core/simulation.js';
import { DockDoor } from './dock-door.js';
import { loadOrder, orderKey, sameOrder } from './order-key.js';
import type { ShipPlan, ShipRecord } from './ship-plan.js';
import type { TruckVisit } from './truck.js';

/** A load, with what it came and went on and what it carries. It stays known after it has left. */
export interface LinkedLoad {
  id: number;
  kind: string;
  created: number;
  /** The truck that brought it, and the one it was put on. */
  broughtBy?: string;
  takenBy?: string;
  /** The order it was picked for. */
  order?: string;
  sku?: string;
  /** Loads stacked on it (the cases of a pallet). */
  carries: readonly number[];
  /** The pallet it was taken off. */
  from?: number;
}

export interface LinkedTruck {
  id: string;
  door: string;
  visit: TruckVisit;
}

export interface LinkedOrder {
  key: string;
  order: Order;
  /** What a `ShipPlan` promised and did for it. */
  shipping?: ShipRecord;
}

/** What to start from. */
export type LinkFrom = { truck: string } | { load: number } | { order: string | number } | { sku: string };

/** Everything tied to one record, itself included. */
export interface Links {
  trucks: LinkedTruck[];
  loads: LinkedLoad[];
  orders: LinkedOrder[];
  skus: string[];
}

export interface RecordLinksOptions {
  /** Plans whose promises are shown with the orders. `buildOperations` gives them as `shipping`. */
  shipping?: readonly ShipPlan[];
  /** Most loads, and most orders, kept. Past it the oldest are forgotten, and counted in `dropped`. Default 100,000. */
  maxRecords?: number;
}

/** Which truck, load, order and item belong together, from `recordLinks`. */
export class SiteLinks {
  private readonly loadsById = new Map<number, LinkedLoad>();
  private readonly ordersByKey = new Map<string, Order>();
  private readonly trucksById = new Map<string, LinkedTruck>();
  private readonly doors: DockDoor[];
  private readonly emptiers: Depalletizer[];
  private readonly plans: readonly ShipPlan[];
  private readonly max: number;
  /** Loads looked at so far: ids count up from 1. */
  private seen: number;
  private forgotten = 0;

  constructor(
    readonly sim: Simulation,
    opts: RecordLinksOptions = {},
  ) {
    if (!opts || typeof opts !== 'object' || Array.isArray(opts)) throw new TypeError('recordLinks: options must be an object, { shipping?, maxRecords? }');
    assertKnownKeys(opts, ['shipping', 'maxRecords'], 'recordLinks');
    this.max = opts.maxRecords ?? 100_000;
    if (!(Number.isInteger(this.max) && this.max >= 1)) throw new RangeError(`recordLinks: maxRecords must be a whole number of 1 or more, got ${opts.maxRecords}`);
    this.plans = opts.shipping ?? [];
    const nodes = [...sim.nodes];
    this.doors = nodes.filter((n) => n instanceof DockDoor);
    this.emptiers = nodes.filter((n) => n instanceof Depalletizer);
    this.seen = 0;
    sim.on('ordered', (o) => this.keep(this.ordersByKey, orderKey(o), o));
    sim.add(this);
    this.step();
  }

  /** Loads and orders forgotten so far to keep within `maxRecords`. */
  get dropped(): number {
    return this.forgotten;
  }

  private keep<K, V>(map: Map<K, V>, key: K, value: V): void {
    map.set(key, value);
    if (map.size <= this.max) return;
    map.delete(map.keys().next().value!);
    this.forgotten++;
  }

  /** Called by the simulation every step. */
  step(): void {
    for (const door of this.doors) if (door.visit && !this.trucksById.has(door.visit.id)) this.trucksById.set(door.visit.id, { id: door.visit.id, door: door.id, visit: door.visit });
    while (this.seen < this.sim.loadsCreated) {
      const load = this.sim.getLoad(++this.seen);
      if (load) this.keep(this.loadsById, load.id, this.describe(load));
    }
    for (const door of this.doors) {
      if (!door.visit || door.mode !== 'outbound') continue;
      // Loads are added at the end, so stop at the first one known.
      for (let i = door.loads.length - 1; i >= 0; i--) {
        const l = this.loadsById.get(door.loads[i]!.id);
        if (l?.takenBy !== undefined) break;
        if (l) l.takenBy = door.visit.id;
      }
    }
  }

  private describe(load: Load): LinkedLoad {
    const by = load.history[0]?.event === 'created' ? load.history[0].at : undefined;
    const door = this.doors.find((d) => d.id === by);
    const from = this.emptiers.find((d) => d.id === by)?.palletHere?.id;
    const { cases, sku } = load.data;
    const order = loadOrder(load);
    return {
      id: load.id,
      kind: load.kind,
      created: load.createdAt,
      ...(door?.visit && { broughtBy: door.visit.id }),
      ...(order !== undefined && { order }),
      ...(typeof sku === 'string' && { sku }),
      // The list itself, not a copy: a pallet built at a door gets its cases after it is made.
      carries: Array.isArray(cases) ? (cases.every((c) => typeof c === 'number') ? (cases as number[]) : cases.filter((c): c is number => typeof c === 'number')) : [],
      ...(from !== undefined && { from }),
    };
  }

  load(id: number): LinkedLoad | undefined {
    return this.loadsById.get(id);
  }

  truck(id: string): LinkedTruck | undefined {
    return this.trucksById.get(id);
  }

  /** An order by its key ("orders/12"), or by its number: then the first with it, in any stream. */
  order(key: string | number): LinkedOrder | undefined {
    const k = this.ordersByKey.has(String(key)) ? String(key) : [...this.ordersByKey.keys()].find((x) => sameOrder(x, key));
    const order = k === undefined ? undefined : this.ordersByKey.get(k);
    if (!order) return undefined;
    const shipping = this.plans.map((p) => p.recordFor(order)).find((r) => r);
    return { key: k!, order, ...(shipping && { shipping }) };
  }

  /**
   * Everything tied to a truck, a load, an order or an item. It looks down
   * (truck → its loads → what they carry → their orders → those orders'
   * items) and up (item → orders → loads → trucks), not back down again: an
   * item's orders are found, but not every other item in them.
   */
  related(from: LinkFrom): Links {
    const keys = Object.keys(from ?? {});
    if (keys.length !== 1 || !['truck', 'load', 'order', 'sku'].includes(keys[0]!)) throw new TypeError(`related: give one of { truck }, { load }, { order } or { sku }, got ${JSON.stringify(from)}`);
    const trucks = new Set<string>();
    const loads = new Set<number>();
    const orders = new Set<string>();
    const skus = new Set<string>();
    const all = [...this.loadsById.values()];
    /** Loads taken off a pallet, and the pallets a load was stacked on. */
    const off = new Map<number, number[]>();
    const on = new Map<number, number[]>();
    const add = (m: Map<number, number[]>, k: number, v: number) => m.set(k, [...(m.get(k) ?? []), v]);
    for (const l of all) {
      if (l.from !== undefined) add(off, l.from, l.id);
      for (const c of l.carries) add(on, c, l.id);
    }
    const down = (ids: Iterable<number>) => {
      const todo = [...ids];
      for (let id = todo.pop(); id !== undefined; id = todo.pop()) {
        if (loads.has(id) || !this.loadsById.has(id)) continue;
        loads.add(id);
        const l = this.loadsById.get(id)!;
        todo.push(...l.carries, ...(off.get(id) ?? []));
        if (l.order !== undefined) orders.add(l.order);
        if (l.sku !== undefined) skus.add(l.sku);
      }
    };
    const items = () => {
      for (const k of orders) for (const line of this.ordersByKey.get(k)?.lines ?? []) skus.add(line.sku);
    };
    const up = (ids: Iterable<number>) => {
      const done = new Set<number>();
      const todo = [...ids];
      for (let id = todo.pop(); id !== undefined; id = todo.pop()) {
        const l = this.loadsById.get(id);
        if (!l || done.has(id)) continue;
        done.add(id);
        loads.add(id);
        for (const t of [l.broughtBy, l.takenBy]) if (t !== undefined) trucks.add(t);
        if (l.from !== undefined) todo.push(l.from);
        todo.push(...(on.get(id) ?? []));
      }
    };
    const promised = () => {
      for (const k of orders) {
        const t = this.order(k)?.shipping?.truck;
        if (t !== undefined) trucks.add(t);
      }
    };
    if ('truck' in from) {
      if (this.trucksById.has(from.truck)) trucks.add(from.truck);
      for (const p of this.plans) for (const r of p.records) if (r.truck === from.truck && this.ordersByKey.has(orderKey(r.order))) orders.add(orderKey(r.order));
      down(all.filter((l) => l.broughtBy === from.truck || l.takenBy === from.truck).map((l) => l.id));
      items();
    } else if ('load' in from) {
      down([from.load]);
      items();
      up([from.load]);
      promised();
    } else {
      if ('order' in from) {
        const o = this.order(from.order);
        if (o) orders.add(o.key);
        items();
      } else {
        for (const [k, o] of this.ordersByKey) if (o.lines.some((l) => l.sku === from.sku)) orders.add(k);
        if (orders.size || all.some((l) => l.sku === from.sku)) skus.add(from.sku);
      }
      up(all.filter((l) => (l.order !== undefined && orders.has(l.order)) || ('sku' in from && l.sku === from.sku)).map((l) => l.id));
      promised();
    }
    return {
      trucks: [...trucks].flatMap((t) => this.trucksById.get(t) ?? []),
      loads: [...loads].sort((a, b) => a - b).map((id) => this.loadsById.get(id)!),
      orders: [...orders].flatMap((k) => this.order(k) ?? []),
      skus: [...skus].sort(),
    };
  }
}

/**
 * Keep track of which truck, load, order and item belong together, so that
 * selecting one finds the others. Call it once the site is built and before it
 * runs. It only watches, so the run's results are the same.
 *
 * ```ts
 * const site = buildOperations(sim, scenario, operations);
 * const links = recordLinks(sim, { shipping: site.shipping });
 * sim.run(8 * 3600);
 * links.related({ truck: 'noon' }); // { trucks, loads, orders, skus }
 * links.related({ sku: 'SKU-0007' });
 * ```
 */
export function recordLinks(sim: Simulation, opts?: RecordLinksOptions): SiteLinks {
  return new SiteLinks(sim, opts);
}
