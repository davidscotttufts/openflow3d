import { type Dist, sample } from '../core/dist.js';
import type { Load, LoadInit } from '../core/load.js';
import type { Simulation } from '../core/simulation.js';
import { TruckDock, type TruckDockOptions } from '../core/equipment/dock.js';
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
 * that went out). Statistic `<id>.lateness`: seconds after `leaveBy`, 0 when in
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
  private readonly closures: readonly DoorClosure[];
  /** The trucks in the yard, first come first. */
  private readonly waiting: Truck[] = [];
  private truck: Truck | undefined;
  private visitors = 0;

  constructor(sim: Simulation, options: DockDoorOptions) {
    const { mode, interval, appointments, closures, ...rest } = options;
    // The base needs an interval even if no truck comes by one; startArrivals below ignores it.
    super(sim, { ...rest, mode: mode === 'both' ? 'inbound' : mode, interval: interval ?? 3600 });
    this.kind = mode;
    const id = this.id;
    const booked = checkAppointments(sim, `DockDoor "${id}"`, id, appointments, [this]);
    this.closures = checkClosures(sim, `DockDoor "${id}"`, id, closures);
    const arrive = (truck: Truck) => {
      truck.visit.arrived = sim.time;
      this.receive(truck);
      sim.metrics.stat(`${id}.yardMax`).add(this.yard);
    };
    if (interval !== undefined) {
      const next = () => {
        arrive({ visit: this.newVisit() });
        sim.schedule(Math.max(1, sample(interval, this.rng)), next);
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

  override accept(load: Load): void {
    super.accept(load);
    if (this.visit) this.visit.loaded++;
    if (this.kind === 'both') this.sim.metrics.mark(`${this.id}.loaded`, this.sim.time);
  }

  override step(): void {
    const was = this.phase;
    const unloading = was === 'docked' && this.way === 'inbound' ? this.loads.length : 0;
    super.step();
    const v = this.visit;
    if (v && unloading) v.unloaded += unloading - this.loads.length;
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
