import type { Order } from '../core/demand.js';
import { assertId, assertNonNegative, assertPositive, assertType, warnUnknownKeys } from '../core/equipment/check.js';
import type { Load, LoadInit } from '../core/load.js';
import type { Rng } from '../core/rng.js';
import type { Simulation } from '../core/simulation.js';
import { DockDoor, type DoorPlan } from './dock-door.js';
import type { TruckVisit } from './truck.js';

/** A promise to customers: how long after it is placed an order may leave, at the earliest. */
export interface ServiceLevel {
  name: string;
  /** Its part of the orders, relative to the others'. Default 1. */
  share?: number;
  /** Seconds an order needs, at least, between being placed and its truck's `leaveBy`. It goes on the first truck after that. */
  lead: number;
  /** Doors whose trucks it may go on, by id. Default all of the plan's. */
  doors?: readonly string[];
}

export interface ShipPlanOptions {
  id: string;
  /** Doors that load trucks, each with `staging` and with booked trucks that have a `leaveBy`. */
  doors: readonly DockDoor[];
  services: readonly ServiceLevel[];
  /**
   * Release orders for picking together, every `every` seconds: those whose
   * truck has to leave within `ahead` seconds, soonest first. Default: each
   * order is released when it is placed.
   */
  waves?: { every: number; ahead: number };
  /** True: a truck waits for all its orders, and may leave late. Default false: it leaves at `leaveBy` with what is staged for it. */
  hold?: boolean;
}

/** One order's way out, in `plan.records`. A time is missing until it happens. */
export interface ShipRecord {
  readonly order: Order;
  readonly service: string;
  readonly placed: number;
  /** `leaveBy` of the truck it was first planned on: what was promised. */
  readonly shipBy: number;
  /** The truck it was first planned on. */
  readonly promised: string;
  /** The truck it is planned on now, and its door; undefined if no truck is left that could take it. */
  truck: string | undefined;
  door: string | undefined;
  /** Times it was moved to a later truck. */
  moved: number;
  released?: number;
  picked?: number;
  staged?: number;
  loaded?: number;
  /** Its truck pulled away. */
  left?: number;
}

interface Departure {
  readonly id: string;
  readonly door: DockDoor;
  readonly leaveBy: number;
  readonly room: number;
  readonly records: Set<ShipRecord>;
  visit?: TruckVisit;
  gone: boolean;
  /** Orders it left without. */
  behind: number;
}

/** Key in a load's `data` that says which record it is. */
const KEY = 'shipment';

/**
 * Plans each order onto a booked truck, releases orders for picking in waves,
 * and tells the doors which staged load goes on which truck.
 *
 * An order goes on the first truck that has room and leaves at least its
 * service's `lead` after it is placed. If that truck never comes, or leaves
 * without it, the order moves to the next one; once it is picked, to the next
 * at the same door.
 *
 * Counters: `<id>.orders`, `<id>.unplanned` (no truck could take it, so it
 * isn't picked), `<id>.waves`, `<id>.shipped`, `<id>.late` (its truck left
 * after the time first promised), `<id>.moved`, and `<id>.stranded` (no later
 * truck). `<id>.<service>.shipped` and `<id>.<service>.late` count one
 * service. Statistic `<id>.lateness`: seconds after the promised time, 0 when
 * in time.
 */
export class ShipPlan implements DoorPlan {
  readonly id: string;
  /** Every order that was planned on a truck, in the order they were placed. */
  readonly records: ShipRecord[] = [];
  /** Generator for service levels: `sim.rngFor('demand:<id>')`. */
  readonly rng: Rng;
  private readonly departures: Departure[] = [];
  private readonly byTruck = new Map<string, Departure>();
  private readonly waiting: { r: ShipRecord; to: (o: Order) => void }[] = [];
  private readonly byOrder = new Map<Order, ShipRecord>();
  private readonly seen = new Map<DockDoor, number>();
  /** The pallet an order was stacked on. */
  private readonly palletOf = new Map<ShipRecord, Load>();
  /** Orders still to come that name their truck. */
  private readonly expected = new Map<string, number>();
  private readonly total: number;

  constructor(
    readonly sim: Simulation,
    private readonly opts: ShipPlanOptions,
  ) {
    const id = (this.id = assertId('ShipPlan', opts));
    warnUnknownKeys((m) => sim.warn(m), `ShipPlan "${id}"`, opts, ['id', 'doors', 'services', 'waves', 'hold']);
    if (!Array.isArray(opts.doors) || !opts.doors.length || !opts.doors.every((d) => d instanceof DockDoor)) throw new TypeError(`"${id}": doors must be a list of one or more DockDoors`);
    if (!Array.isArray(opts.services) || !opts.services.length) throw new TypeError(`"${id}": services must list at least one { name, lead }`);
    if (opts.hold !== undefined) assertType(id, 'hold', opts.hold, 'boolean');
    if (opts.waves) {
      for (const k of ['every', 'ahead'] as const) {
        if (opts.waves[k] === undefined) throw new TypeError(`"${id}": waves.${k} is required (seconds)`);
        assertPositive(id, `waves.${k}`, opts.waves[k]);
      }
    }
    const names = new Set<string>();
    opts.services.forEach((s, i) => {
      const f = `services[${i}]`;
      if (!s || typeof s.name !== 'string' || !s.name) throw new TypeError(`"${id}": ${f}.name must be a non-empty string`);
      if (names.has(s.name)) throw new Error(`"${id}": ${f}.name "${s.name}" is used twice`);
      names.add(s.name);
      if (s.lead === undefined) throw new TypeError(`"${id}": ${f}.lead is required (seconds)`);
      assertNonNegative(id, `${f}.lead`, s.lead);
      assertNonNegative(id, `${f}.share`, s.share);
      for (const d of s.doors ?? []) if (!opts.doors.some((x) => x.id === d)) throw new Error(`"${id}": ${f}.doors: "${d}" is not one of its doors`);
    });
    this.total = opts.services.reduce((n, s) => n + (s.share ?? 1), 0);
    if (!(this.total > 0)) throw new RangeError(`"${id}": at least one service needs a share above 0`);
    for (const door of opts.doors) {
      if (!door.staging) throw new Error(`"${id}": door "${door.id}" needs a staging area`);
      if (door.plan) throw new Error(`"${id}": door "${door.id}" already has a plan`);
    }
    for (const door of opts.doors) {
      door.plan = this;
      this.seen.set(door, 0);
      for (const a of door.booked) {
        const job = a.direction ?? door.kind;
        if (job === 'inbound' || a.leaveBy === undefined) continue;
        if (this.byTruck.has(a.id)) throw new Error(`"${id}": two trucks are called "${a.id}"`);
        const d: Departure = { id: a.id, door, leaveBy: a.leaveBy, room: ((job === 'both' ? a.takes : a.loads) ?? door.capacity) * (door.staging!.pallets?.orders ?? 1), records: new Set(), gone: false, behind: 0 };
        this.departures.push(d);
        this.byTruck.set(a.id, d);
      }
    }
    if (!this.departures.length) throw new Error(`"${id}": its doors have no booked trucks to load with a leaveBy`);
    this.departures.sort((a, b) => a.leaveBy - b.leaveBy);
    sim.add(this);
    this.rng = sim.rngFor(`demand:${id}`);
    const w = opts.waves;
    if (w) {
      const wave = () => {
        this.release(sim.time + w.ahead);
        sim.schedule(w.every, wave);
      };
      sim.schedule(w.every, wave);
    }
  }

  /** Say that an order for this truck is still to come, so the truck waits for it until its `leaveBy`. */
  expect(truck: string): void {
    if (!this.byTruck.has(truck)) throw new Error(`"${this.id}": no truck "${truck}" is booked at its doors with a leaveBy`);
    this.expected.set(truck, (this.expected.get(truck) ?? 0) + 1);
  }

  /**
   * Plan a new order; `release` is called when it is to be picked. `truck`
   * asks for a booked truck by id; if that is full or gone, or without one,
   * it goes on the first that can take it. Returns its record, or undefined
   * if no truck can.
   */
  add(order: Order, release: (order: Order) => void, truck?: string): ShipRecord | undefined {
    const { sim, id } = this;
    let u = this.rng.next() * this.total;
    const service = this.opts.services.find((s) => (u -= s.share ?? 1) < 0) ?? this.opts.services.at(-1)!;
    sim.metrics.mark(`${id}.orders`, sim.time);
    const named = truck === undefined ? undefined : this.byTruck.get(truck);
    const left = truck === undefined ? 0 : (this.expected.get(truck) ?? 0);
    if (left) this.expected.set(truck!, left - 1);
    const d = named && !named.gone && named.records.size < named.room ? named : this.next(service, sim.time + service.lead);
    if (!d) {
      sim.metrics.mark(`${id}.unplanned`, sim.time);
      return undefined;
    }
    const r: ShipRecord = { order, service: service.name, placed: sim.time, shipBy: d.leaveBy, promised: d.id, truck: d.id, door: d.door.id, moved: 0 };
    d.records.add(r);
    this.records.push(r);
    this.byOrder.set(order, r);
    this.waiting.push({ r, to: release });
    if (!this.opts.waves) this.release(Infinity);
    return r;
  }

  /** What the picked order's load needs to find its truck: spread it into the load. */
  label(order: Order): Pick<LoadInit, 'dest' | 'data'> {
    const r = this.byOrder.get(order);
    if (!r) return {};
    r.picked = this.sim.time;
    // With no truck left it still goes to a door's staging area, where it stands.
    return { dest: r.door ?? this.opts.doors[0]!.id, data: { [KEY]: this.records.indexOf(r) } };
  }

  /** True if this truck is one of the plan's, at this door. */
  hasTruck(truck: string, door: string): boolean {
    return this.byTruck.get(truck)?.door.id === door;
  }

  /** Orders planned on this truck that it left without, or undefined while it hasn't gone (or isn't one of the plan's). */
  leftBehind(truck: string): number | undefined {
    const d = this.byTruck.get(truck);
    return d?.gone ? d.behind : undefined;
  }

  /** Orders planned on this truck now, those on board included. */
  planned(truck: string): number | undefined {
    return this.byTruck.get(truck)?.records.size;
  }

  /** What was promised and done for an order, if this plan has it. */
  recordFor(order: Order): ShipRecord | undefined {
    return this.byOrder.get(order);
  }

  /** The orders a load is, or a pallet carries: those on one pallet are always for the same truck. */
  private recordsOf(load: Load): ShipRecord[] {
    const i = (load.data as Record<string, unknown> | undefined)?.[KEY];
    return (Array.isArray(i) ? i : [i]).flatMap((k) => (typeof k === 'number' && this.records[k]) || []);
  }

  /**
   * True if `load` was staged for `truck` after its cut-off: its `leaveBy`, or when it docked if later. Such a
   * load waits for another truck, as the docs say ("at its leaveBy, with what is staged for it by then"); a truck
   * late at its door kept taking loads while it was still loading. Never with `hold`.
   */
  stagedAfterCutoff(load: Load, truck: string, docked?: number): boolean {
    const d = this.byTruck.get(truck);
    if (!d || this.opts.hold) return false;
    const cut = Math.max(d.leaveBy, docked ?? -Infinity);
    return this.recordsOf(load).some((r) => r.staged !== undefined && r.staged > cut + 1e-9);
  }

  truckFor(load: Load): string | undefined {
    const r = this.recordsOf(load)[0];
    // A stranded order is for no truck at all, not for any.
    return r ? (r.truck ?? '') : undefined;
  }

  staged(load: Load): void {
    for (const r of this.recordsOf(load)) r.staged = this.sim.time;
  }

  stacked(load: Load, pallet: Load): void {
    const all = ((pallet.data as Record<string, unknown>)[KEY] ??= []) as number[];
    for (const r of this.recordsOf(load)) {
      all.push(this.records.indexOf(r));
      this.palletOf.set(r, pallet);
    }
  }

  complete(truck: string, seconds: number): boolean {
    const d = this.byTruck.get(truck);
    if (!d) return false;
    if (!this.opts.hold && this.sim.time + seconds + 1e-9 >= d.leaveBy) return true;
    return !this.mayGrow(d) && [...d.records].every((r) => r.staged !== undefined);
  }

  loaded(load: Load): void {
    for (const r of this.recordsOf(load)) r.loaded = this.sim.time;
  }

  finished(visit: TruckVisit, waiting: number): boolean | undefined {
    const d = this.byTruck.get(visit.id);
    if (!d) return undefined;
    if (waiting) return false;
    const t = this.sim.time;
    if (!this.opts.hold && t + 1e-9 >= d.leaveBy) return true;
    // Nothing more can be planned on it, and all of it is on board.
    if (this.mayGrow(d)) return false;
    for (const r of d.records) if (r.loaded === undefined) return false;
    return true;
  }

  /** Can another order still be planned on it? */
  private mayGrow(d: Departure): boolean {
    return d.records.size < d.room && (this.leads(d).some((lead) => this.sim.time + lead <= d.leaveBy) || !!this.expected.get(d.id));
  }

  private leads(d: Departure): number[] {
    return this.opts.services.filter((s) => (s.share ?? 1) > 0 && (!s.doors || s.doors.includes(d.door.id))).map((s) => s.lead);
  }

  /** The first truck that leaves at `from` or later, isn't gone, and has room for `orders` more. */
  private next(service: ServiceLevel, from: number, door?: DockDoor, orders = 1): Departure | undefined {
    return this.departures.find((d) => !d.gone && d.leaveBy >= from && d.records.size + orders <= d.room && (door ? d.door === door : !service.doors || service.doors.includes(d.door.id)));
  }

  private release(until: number): void {
    const { sim } = this;
    const due = (r: ShipRecord) => this.byTruck.get(r.truck ?? '')?.leaveBy ?? r.shipBy;
    const now = this.waiting.filter(({ r }) => due(r) <= until).sort((a, b) => due(a.r) - due(b.r));
    if (!now.length) return;
    if (this.opts.waves) sim.metrics.mark(`${this.id}.waves`, sim.time);
    const out = new Set(now);
    this.waiting.splice(0, Infinity, ...this.waiting.filter((w) => !out.has(w)));
    for (const { r, to } of now) {
      r.released = sim.time;
      to(r.order);
    }
  }

  step(): void {
    for (const door of this.opts.doors) {
      for (let i = this.seen.get(door)!; i < door.visits.length; i++) {
        const v = door.visits[i]!;
        const d = this.byTruck.get(v.id);
        if (d) d.visit = v;
        if (d && v.noShow) this.gone(d);
        this.seen.set(door, i + 1);
      }
      const v = door.visit;
      const d = v && this.byTruck.get(v.id);
      if (d && !d.gone && v.left !== undefined) this.gone(d);
    }
  }

  /** A truck has left, or won't come: count what it took, and move the rest to later ones. */
  private gone(d: Departure): void {
    const { sim, id } = this;
    const m = sim.metrics;
    d.gone = true;
    /** Where each pallet goes: all its orders move together. */
    const moves = new Map<Load, Departure | undefined>();
    const left = new Map<Load, number>();
    for (const r of d.records) {
      const p = this.palletOf.get(r);
      if (p && r.loaded === undefined) left.set(p, (left.get(p) ?? 0) + 1);
    }
    for (const r of [...d.records]) {
      if (r.loaded !== undefined) {
        r.left = d.visit!.left!;
        m.mark(`${id}.shipped`, sim.time);
        m.mark(`${id}.${r.service}.shipped`, sim.time);
        m.stat(`${id}.lateness`).add(Math.max(0, r.left - r.shipBy));
        if (r.left > r.shipBy + 1e-9) {
          m.mark(`${id}.late`, sim.time);
          m.mark(`${id}.${r.service}.late`, sim.time);
        }
        continue;
      }
      d.records.delete(r);
      d.behind++;
      const service = this.opts.services.find((s) => s.name === r.service)!;
      const pallet = this.palletOf.get(r);
      if (pallet && !moves.has(pallet)) moves.set(pallet, this.next(service, sim.time, d.door, left.get(pallet)));
      const to = pallet ? moves.get(pallet) : this.next(service, sim.time, r.picked === undefined ? undefined : d.door);
      r.truck = to?.id;
      if (to) {
        r.door = to.door.id;
        r.moved++;
        to.records.add(r);
        m.mark(`${id}.moved`, sim.time);
      } else {
        m.mark(`${id}.stranded`, sim.time);
        // Not picked yet: it never is.
        const i = this.waiting.findIndex((w) => w.r === r);
        if (i >= 0) this.waiting.splice(i, 1);
      }
    }
  }
}
