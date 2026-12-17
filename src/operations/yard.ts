import { type Dist, checkDist, mean, sample } from '../core/dist.js';
import type { Rng } from '../core/rng.js';
import type { Simulation } from '../core/simulation.js';
import { assertId, assertNonNegative, assertOneOf, assertType, warnUnknownKeys } from '../core/equipment/check.js';
import { DockDoor } from './dock-door.js';
import { type Truck, type TruckAppointment, type TruckVisit, bookTrucks, checkAppointments, suits } from './truck.js';

export interface TruckYardOptions {
  id: string;
  /** The doors it sends trucks to. Build them with `appointments: []`, so they bring none of their own. */
  doors: readonly DockDoor[];
  /** Trucks booked to come; `doors` and `direction` in an appointment narrow down where it may go. */
  appointments?: readonly TruckAppointment[];
  /** Seconds between trucks that aren't booked, as for a dock. Needs doors of one kind. */
  interval?: Dist;
  /** Time of the first of those. Default 0. */
  firstAt?: number;
  /**
   * Which waiting truck goes first: "arrival" (default), or "leaveBy", the one
   * that has to leave soonest (trucks without a `leaveBy` last). A truck that
   * no free door can take doesn't hold up the ones behind it.
   */
  serve?: 'arrival' | 'leaveBy';
  /** Which free door it gets: "listed" (default), the first in `doors`, or "idle", the one free the longest. */
  doorChoice?: 'listed' | 'idle';
  /** Choose the door yourself, from the free doors that can take the truck. Return undefined to keep it waiting. */
  choose?: (truck: TruckVisit, doors: readonly DockDoor[]) => DockDoor | undefined;
}

const yards = new WeakMap<Simulation, TruckYard[]>();

/** The truck yards of a simulation, in the order they were made. */
export function yardsOf(sim: Simulation): readonly TruckYard[] {
  return yards.get(sim) ?? [];
}

/**
 * One queue of trucks for a group of dock doors. A truck waits here until a
 * door that can take it is free: not failed, not closed, with no truck at it.
 *
 * Counters: `<id>.arrivals`, `<id>.trucks` (left), `<id>.noShows`,
 * `<id>.leftLate`; statistics `<id>.wait` (seconds from arriving to being sent
 * to a door), `<id>.yardMax` and `<id>.lateness` (seconds after `leaveBy`, 0
 * when in time).
 */
export class TruckYard {
  readonly id: string;
  readonly doors: readonly DockDoor[];
  /** Every truck so far, in order of arrival (a no-show at its booked time). */
  readonly visits: TruckVisit[] = [];
  /** Generator for arrivals: `sim.rngFor('demand:<id>')`. */
  readonly rng: Rng;
  private readonly queue: Truck[] = [];
  private readonly freeSince = new Map<DockDoor, number>();
  private visitors = 0;

  constructor(
    readonly sim: Simulation,
    private readonly opts: TruckYardOptions,
  ) {
    const id = (this.id = assertId('TruckYard', opts));
    warnUnknownKeys((m) => sim.warn(m), `TruckYard "${id}"`, opts, ['id', 'doors', 'appointments', 'interval', 'firstAt', 'serve', 'doorChoice', 'choose']);
    if (!Array.isArray(opts.doors) || !opts.doors.length || !opts.doors.every((d) => d instanceof DockDoor)) throw new TypeError(`"${id}": doors must be a list of one or more DockDoors`);
    if (new Set(opts.doors).size !== opts.doors.length) throw new Error(`"${id}": doors lists a door twice`);
    for (const y of yardsOf(sim)) for (const d of opts.doors) if (y.doors.includes(d)) throw new Error(`"${id}": door "${d.id}" already belongs to the yard "${y.id}"`);
    if (opts.interval === undefined && opts.appointments === undefined) throw new TypeError(`"${id}": appointments or interval is required`);
    assertOneOf(id, 'serve', opts.serve, ['arrival', 'leaveBy']);
    assertOneOf(id, 'doorChoice', opts.doorChoice, ['listed', 'idle']);
    if (opts.choose !== undefined) assertType(id, 'choose', opts.choose, 'function');
    assertNonNegative(id, 'firstAt', opts.firstAt);
    const interval = opts.interval;
    if (interval !== undefined) {
      const err = checkDist(interval, { nonNegative: true });
      if (err) throw new Error(`"${id}": interval ${err} (got ${JSON.stringify(interval)})`);
      if (!(mean(interval) > 0)) throw new RangeError(`"${id}": interval must average more than 0 s (got ${JSON.stringify(interval)})`);
      if (new Set(opts.doors.map((d) => d.kind)).size > 1) throw new Error(`"${id}": interval needs doors of one kind (mode); use appointments with a direction, or a yard for each`);
    }
    this.doors = [...opts.doors];
    const booked = checkAppointments(sim, `TruckYard "${id}"`, id, opts.appointments, this.doors, true);
    sim.add(this);
    yards.set(sim, [...yardsOf(sim), this]);
    this.rng = sim.rngFor(`demand:${id}`);
    if (interval !== undefined) {
      const arrive = () => {
        this.arrive({ visit: { id: `${id}#${++this.visitors}`, unloaded: 0, loaded: 0 } });
        const from = sim.time;
        sim.atDrawn(() => [from + Math.max(1, sample(interval, this.rng)), arrive]);
      };
      sim.at(opts.firstAt ?? 0, arrive);
    }
    bookTrucks(sim, this.rng, id, booked, {
      arrive: (t) => this.arrive(t),
      missing: (v) => {
        this.visits.push(v);
        sim.metrics.mark(`${id}.noShows`, sim.time);
      },
    });
  }

  /** Trucks waiting for a door, in the order they will be offered one. */
  get waiting(): readonly TruckVisit[] {
    return this.inOrder().map((t) => t.visit);
  }

  private arrive(truck: Truck): void {
    const { sim, id } = this;
    const v = truck.visit;
    v.arrived = sim.time;
    this.visits.push(v);
    this.queue.push(truck);
    truck.onLeft = () => {
      sim.metrics.mark(`${id}.trucks`, sim.time);
      if (v.leaveBy === undefined) return;
      sim.metrics.stat(`${id}.lateness`).add(Math.max(0, sim.time - v.leaveBy));
      if (sim.time > v.leaveBy + 1e-9) sim.metrics.mark(`${id}.leftLate`, sim.time);
    };
    sim.metrics.mark(`${id}.arrivals`, sim.time);
    sim.metrics.stat(`${id}.yardMax`).add(this.queue.length);
  }

  private inOrder(): readonly Truck[] {
    if (this.opts.serve !== 'leaveBy') return this.queue;
    return [...this.queue].sort((a, b) => {
      const x = a.visit.leaveBy ?? Infinity;
      const y = b.visit.leaveBy ?? Infinity;
      return x === y ? 0 : x - y; // the sort is stable: equal ones stay in order of arrival
    });
  }

  step(): void {
    const t = this.sim.time;
    const free: DockDoor[] = [];
    for (const d of this.doors) {
      if (!d.free) this.freeSince.delete(d);
      else {
        if (!this.freeSince.has(d)) this.freeSince.set(d, t);
        free.push(d);
      }
    }
    if (!free.length || !this.queue.length) return;
    for (const truck of [...this.inOrder()]) {
      const able = free.filter((d) => suits(d, truck.booking));
      if (!able.length) continue;
      const door = this.pick(truck.visit, able);
      if (!door) continue;
      this.queue.splice(this.queue.indexOf(truck), 1);
      free.splice(free.indexOf(door), 1);
      this.freeSince.delete(door);
      truck.visit.door = door.id;
      this.sim.metrics.stat(`${this.id}.wait`).add(t - truck.visit.arrived!);
      door.receive(truck);
      if (!free.length) return;
    }
  }

  private pick(visit: TruckVisit, able: readonly DockDoor[]): DockDoor | undefined {
    if (this.opts.choose) {
      const d = this.opts.choose(visit, able);
      if (d !== undefined && !able.includes(d)) throw new Error(`"${this.id}": choose must return one of the doors it was given, or undefined`);
      return d;
    }
    if (this.opts.doorChoice !== 'idle') return able[0];
    return able.reduce((a, b) => (this.freeSince.get(b)! < this.freeSince.get(a)! ? b : a));
  }
}
