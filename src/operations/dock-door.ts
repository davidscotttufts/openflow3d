import { type Dist, sample } from '../core/dist.js';
import type { Load, LoadInit, LoadSize } from '../core/load.js';
import type { Simulation } from '../core/simulation.js';
import { TruckDock, type TruckDockOptions } from '../core/equipment/dock.js';
import { Staging, type StagingOptions, ordersOn } from './staging.js';
import { type DoorClosure, type Truck, type TruckAppointment, type TruckVisit, bookTrucks, checkAppointments, checkClosures } from './truck.js';

export interface DockDoorOptions extends Omit<TruckDockOptions, 'mode' | 'interval'> {
  /**
   * "inbound": trucks arrive full and are unloaded; "outbound": trucks arrive empty and are loaded;
   * "both": a truck is unloaded and then loaded again at the same door, unless its booking says only one of them.
   */
  mode: 'inbound' | 'outbound' | 'both';
  /** Seconds between trucks that aren't booked, as for a `TruckDock`. Default: none come. */
  interval?: Dist;
  /**
   * Trucks booked to come, in any order. Lateness and no-shows are drawn when
   * the door is built, from the same generator as `interval`. Trucks are
   * served in the order they arrive, not in the order they were booked.
   */
  appointments?: readonly TruckAppointment[];
  /**
   * Times the door takes no new truck (a repair, a door kept for something
   * else). A truck already at the door is finished first.
   */
  closures?: readonly DoorClosure[];
  /** A floor area inside an outbound door where loads wait for their truck. Default: loads wait on the conveyor. */
  staging?: StagingOptions;
}

/** Says which truck each staged load is for, and when a truck is finished (`ShipPlan`). */
export interface DoorPlan {
  /** Id of the truck this load goes on; undefined for any truck. */
  truckFor(load: Load): string | undefined;
  staged(load: Load): void;
  loaded(load: Load): void;
  /** The load of an order was put on a pallet. */
  stacked?(load: Load, pallet: Load): void;
  /** Will no more orders come for this truck, or too late to be loaded if that takes `seconds`? Then a pallet that isn't full goes too. */
  complete?(truck: string, seconds: number): boolean;
  /** May this truck leave? `waiting` is how many loads for it are still staged here. Undefined: the plan doesn't know the truck. */
  finished(visit: TruckVisit, waiting: number): boolean | undefined;
  /** Loads planned on this truck so far; undefined if the plan doesn't know it. */
  planned?(truck: string): number | undefined;
  /** Was this load staged for the truck after its cut-off (its `leaveBy`, or when it docked if later)? Then it waits for another. */
  stagedAfterCutoff?(load: Load, truck: string, docked?: number): boolean;
}

/**
 * A truck dock whose trucks can be booked, each with its own time, loads and
 * time to leave by. `visits` tells what happened to every truck. It is a
 * `TruckDock` in everything else, and is drawn as one.
 *
 * A "both" door unloads a truck and then loads it again, so a slow unload
 * makes the truck's next load late. `maxDwell` counts from when it was empty.
 *
 * Counters beyond a `TruckDock`'s: `<id>.noShows`, `<id>.leftLate` (left after
 * `leaveBy`) and, at a "both" door, `<id>.loaded` (the part of `<id>.loads`
 * that went out) and, with `staging.pallets`, `<id>.pallets` (pallets of orders
 * loaded), with the statistic `<id>.palletOrders` (orders on each). Statistic `<id>.lateness`: seconds after `leaveBy`, 0 when in
 * time, for trucks that have one. `<id>.fill` is the share of the booked
 * `loads`, where a booking gives them.
 */
export class DockDoor extends TruckDock {
  /** What the door is for. `mode` is what it does now: a "both" door is "outbound" while its truck is being loaded, else "inbound". */
  readonly kind: 'inbound' | 'outbound' | 'both';
  /** Every truck so far, in order of arrival (a no-show at its booked time). Booked trucks still to come are not in it. */
  readonly visits: TruckVisit[] = [];
  /** The truck at the door, or docking or pulling away. */
  visit: TruckVisit | undefined;
  /** The trucks booked at this door, each with its name. */
  readonly booked: readonly (TruckAppointment & { id: string })[];
  /** Where loads wait for their truck, if the door has such an area. */
  readonly staging: Staging | undefined;
  /** Set by a `ShipPlan`. */
  plan: DoorPlan | undefined;
  private nextLoad = 0;
  private readonly closures: readonly DoorClosure[];
  /** The trucks in the yard, first come first. */
  private readonly waiting: Truck[] = [];
  private truck: Truck | undefined;
  private visitors = 0;

  constructor(sim: Simulation, options: DockDoorOptions) {
    const { mode, interval, appointments, closures, staging, ...rest } = options;
    // The base needs an interval even if no truck comes by one; startArrivals below ignores it.
    super(sim, { ...rest, mode: mode === 'both' ? 'inbound' : mode, interval: interval ?? 3600 });
    this.kind = mode;
    const id = this.id;
    const booked = checkAppointments(sim, `DockDoor "${id}"`, id, appointments, [this]);
    this.booked = booked.map((a, i) => ({ ...a, id: a.id ?? `${id}/${i + 1}` }));
    if (staging && mode === 'inbound') throw new Error(`"${id}": staging is for doors that load trucks (mode "outbound" or "both")`);
    this.staging = staging && new Staging(sim, `${id}.staging`, this.frame, staging);
    this.closures = checkClosures(sim, `DockDoor "${id}"`, id, closures);
    const arrive = (truck: Truck) => {
      truck.visit.arrived = sim.time;
      this.receive(truck);
      sim.metrics.stat(`${id}.yardMax`).add(this.yard);
    };
    if (interval !== undefined) {
      const next = () => {
        arrive({ visit: this.newVisit() });
        const from = sim.time;
        sim.atDrawn(() => [from + Math.max(1, sample(interval, this.rng)), next]);
      };
      sim.at(options.firstAt ?? 0, next);
    }
    bookTrucks(sim, this.rng, id, booked, {
      arrive,
      missing: (visit) => {
        this.visits.push(visit);
        sim.metrics.mark(`${id}.noShows`, sim.time);
      },
    });
  }

  /** Why the door is closed now (the closure's `reason`, or "closed"); null while it is open. */
  get closed(): string | null {
    const t = this.sim.time;
    for (const c of this.closures) if (t + 1e-9 >= c.from && t + 1e-9 < c.to) return c.reason ?? 'closed';
    return null;
  }

  /** True when a truck could back up to the door now: nothing at it or waiting for it, open and not failed. */
  get free(): boolean {
    return this.phase === 'empty' && this.yard === 0 && !this.down && this.open;
  }

  /**
   * How far the truck at the door is with what it does now (unloading, or
   * loading): loads done, loads in all as far as is known, and the seconds the
   * rest takes with nothing in the way (missing where loads come straight onto
   * the truck, without a staging area). Undefined while there is none, or it is
   * still backing up or has finished.
   */
  get work(): { done: number; total: number; seconds?: number } | undefined {
    const v = this.visit;
    if (!v || v.docked === undefined || v.left !== undefined) return undefined;
    if (this.way === 'inbound') return { done: v.unloaded, total: v.unloaded + this.loads.length, seconds: this.loads.length * (this.opts.handlingTime ?? 60) };
    const total = Math.max(v.loaded, this.plannedLoads(v.id) ?? this.limit);
    return { done: v.loaded, total, ...(this.staging && { seconds: (total - v.loaded) * this.staging.loadTime }) };
  }

  /** Loads planned on this truck. Orders that are still on their way to a pallet count as full pallets, after those that top up the open one. */
  private plannedLoads(truck: string): number | undefined {
    const n = this.plan?.planned?.(truck);
    const full = this.staging?.pallets?.orders;
    if (n === undefined || !full) return n;
    const here = this.staging!.loads.filter((l) => this.plan!.truckFor(l) === truck);
    const on = [...this.loads, ...here];
    const room = here.reduce((s, l) => s + (ordersOn(l) ? full - ordersOn(l) : 0), 0);
    return on.length + Math.ceil(Math.max(0, n - on.reduce((s, l) => s + (ordersOn(l) || 1), 0) - room) / full);
  }

  /** Send a truck to this door from elsewhere (a `TruckYard`). It counts as an arrival here. */
  receive(truck: Truck): void {
    this.yard++;
    this.visits.push(truck.visit);
    this.waiting.push(truck);
    this.sim.metrics.mark(`${this.id}.arrivals`, this.sim.time);
  }

  /** Nothing yet: the constructor above schedules the trucks, once this class's own fields are set. */
  protected override startArrivals(): void {}

  protected override get open(): boolean {
    return this.closed === null;
  }

  protected override called(): void {
    // `yard` can be set from outside (an observed state): those trucks have no record yet, and were there first.
    this.truck = this.yard >= this.waiting.length ? undefined : this.waiting.shift();
    if (!this.truck) {
      this.truck = { visit: this.newVisit() };
      this.visits.push(this.truck.visit);
    }
    this.visit = this.truck.visit;
    this.visit.called = this.sim.time;
    if (this.kind === 'both') this.way = this.truck.booking?.direction === 'outbound' ? 'outbound' : 'inbound';
  }

  /** A truck that isn't booked. */
  private newVisit(): TruckVisit {
    return { id: `${this.id}#${++this.visitors}`, unloaded: 0, loaded: 0 };
  }

  /** True when the truck here is to be unloaded and then loaded again. */
  private get turns(): boolean {
    return this.kind === 'both' && (this.truck?.booking?.direction ?? 'both') === 'both';
  }

  protected override get limit(): number {
    const b = this.truck?.booking;
    return (this.way === 'outbound' && this.turns ? b?.takes : b?.loads) ?? this.capacity;
  }

  protected override brings(): LoadInit | undefined {
    const b = this.truck?.booking;
    return b?.make ? b.make(this.sim) : (b?.load ?? super.brings());
  }

  /** The truck at the door is being loaded, and this load is for it. */
  private takes(load: Load): boolean {
    const id = this.plan?.truckFor(load);
    if (!((id === undefined || id === this.visit?.id) && this.fits(load) > 0)) return false;
    // From its leaveBy (or from when it docked, if later) a plan's truck takes only what was staged for it by then.
    return !(id && this.plan!.stagedAfterCutoff?.(load, id, this.visit?.docked));
  }

  /** A pallet goes on the truck once it is full, or once no other order is coming for it. */
  private ready(load: Load): boolean {
    const s = this.staging!;
    const n = s.pallets ? ordersOn(load) : 0;
    if (!n || n >= s.pallets!.orders) return true;
    const mine = s.loads.filter((l) => this.takes(l)).length;
    return this.plan?.complete?.(this.visit!.id, mine * s.loadTime) ?? true;
  }

  protected override get finished(): boolean {
    const v = this.visit;
    if (!v || !this.plan) return false;
    return this.plan.finished(v, this.staging!.loads.filter((l) => this.takes(l)).length) ?? false;
  }

  /** With a staging area, a load is taken whenever there is room in it, truck or no truck. */
  override canAccept(load: LoadSize): boolean {
    const s = this.staging;
    return s ? s.free > 0 || (!!s.pallets && !!this.palletFor(load as Load)) : super.canAccept(load);
  }

  /** The pallet this order goes on: undefined to start one, null if the load isn't an order's. */
  private palletFor(load: Load): Load | undefined | null {
    const truck = this.plan?.truckFor(load);
    return truck === undefined || ordersOn(load) ? null : this.staging!.openPallet(truck, (l) => this.plan!.truckFor(l));
  }

  override accept(load: Load): void {
    if (!this.staging) return this.putOn(load);
    const pallet = this.staging.pallets ? this.palletFor(load) : null;
    if (pallet !== null) {
      this.plan!.staged(load);
      const onto = this.staging.stack(load, pallet);
      this.plan!.stacked?.(load, onto);
      if (this.fits(onto) === 0) this.sim.warn(`"${this.id}": a pallet of ${ordersOn(onto)} orders is ${onto.height} m high and doesn't fit the trailer; put fewer orders on one (staging.pallets.orders)`);
      return;
    }
    if (this.fits(load) === 0) this.sim.warn(`"${this.id}": a ${load.length} × ${load.width} × ${load.height} m load doesn't fit the trailer; it stays in the staging area`);
    this.staging.add(load);
    this.plan?.staged(load);
  }

  /** Move the next staged load for this truck onto it, one every `loadTime` seconds. */
  private loadNext(): void {
    const s = this.staging;
    const t = this.sim.time;
    if (!s || !this.docked || this.way !== 'outbound' || this.down) return;
    // Waiting for its own loads is no sign of a truck that never fills.
    if (this.plan) this.lastLoad = t;
    if (t + 1e-9 < this.nextLoad) return;
    const next = s.loads.find((l) => this.takes(l) && this.ready(l));
    if (!next && !s.free) this.sim.warn(`"${this.id}": the staging area is full of loads for other trucks while one waits at the door; its own loads can't get in. Give it more capacity, or release orders later`);
    if (!next || !super.canAccept(next)) return;
    this.nextLoad = t + s.loadTime;
    s.remove(next);
    this.putOn(next);
    this.plan?.loaded(next);
    const n = s.pallets ? ordersOn(next) : 0;
    if (n) {
      this.sim.metrics.mark(`${this.id}.pallets`, t);
      this.sim.metrics.stat(`${this.id}.palletOrders`).add(n);
    }
  }

  private putOn(load: Load): void {
    super.accept(load);
    if (this.visit) this.visit.loaded++;
    if (this.kind === 'both') this.sim.metrics.mark(`${this.id}.loaded`, this.sim.time);
  }

  override step(): void {
    const was = this.phase;
    const unloading = was === 'docked' && this.way === 'inbound' ? this.loads.length : 0;
    super.step();
    // Count what came off before loading: in the step that empties a truck that is then loaded again,
    // a staged load may go straight on, and would be taken for one still to come off.
    const v = this.visit;
    if (v && unloading) v.unloaded += unloading - this.loads.length;
    this.loadNext();
    if (v && was === 'arriving' && this.phase === 'docked') v.docked = this.sim.time;
    if (was === 'leaving' && this.phase === 'empty') {
      this.truck = undefined;
      this.visit = undefined;
      if (this.kind === 'both') this.way = 'inbound';
    }
  }

  protected override emptied(): void {
    const t = this.sim.time;
    if (this.visit) this.visit.emptied = t;
    if (!this.turns) return this.depart();
    // The same truck now takes loads.
    this.way = 'outbound';
    this.loadingSince = t;
    this.lastLoad = t;
  }

  protected override depart(): void {
    super.depart();
    const v = this.visit;
    if (!v) return;
    const { sim, id } = this;
    v.left = sim.time;
    if (v.leaveBy !== undefined) {
      sim.metrics.stat(`${id}.lateness`).add(Math.max(0, sim.time - v.leaveBy));
      if (sim.time > v.leaveBy + 1e-9) sim.metrics.mark(`${id}.leftLate`, sim.time);
    }
    this.truck?.onLeft?.(v);
  }
}
