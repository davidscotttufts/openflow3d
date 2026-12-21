import { assertFinite, assertInteger, assertNonNegative, assertPositive, warnUnknownKeys } from '../core/equipment/check.js';
import { Crew, type CrewTask } from '../core/equipment/crew.js';
import { Fleet, type FleetOptions, type Vehicle } from '../core/equipment/fleet.js';
import type { Vec3 } from '../core/math.js';
import type { Simulation } from '../core/simulation.js';

/** Metres from a vehicle's middle to where its driver gets on and off. */
const BESIDE = 1.1;

/** Who drives a fleet's vehicles: people from a crew, one to a vehicle. */
export interface FleetDrivers {
  crew: Crew;
  /** A skill a driver must have. Default anyone. */
  needs?: string;
  /** Priority of driving among the crew's tasks. Default 0. */
  priority?: number;
  /** Seconds to get on and be ready to drive. Default 10. */
  boardTime?: number;
}

export interface FleetBattery {
  /** Seconds of driving and handling on a full battery. Standing still uses none. */
  runtime: number;
  /** Seconds to charge an empty battery to full. */
  chargeTime: number;
  /** Waypoints with a charger, each for one vehicle. Keep them off the lanes others drive through, and not at a pickup or drop-off. */
  chargers: readonly string[];
  /** Share of a full battery, 0 to 1, at which a vehicle goes to charge once its job is done. Default 0.2. */
  low?: number;
  /** Share at which a vehicle that went to charge may be given work again. Default 0.8. */
  resume?: number;
  /** Share each vehicle starts with, by index (the list repeats). Default 1. */
  start?: number | readonly number[];
  /**
   * Change the battery at a charger instead of charging it in the vehicle,
   * which leaves with a full one. The one taken out charges beside it and is
   * the next spare. Default: none, vehicles charge.
   */
  swap?: BatterySwap;
}

/**
 * The share of the time a fleet's vehicles can drive when they never stand
 * still for lack of work: the rest they charge, or have their battery changed.
 */
export function driveShare(b: FleetBattery, vehicles: number): number {
  const batteries = b.runtime / (b.runtime + b.chargeTime);
  if (!b.swap) return batteries;
  const drive = (1 - (b.low ?? 0.2)) * b.runtime;
  // Held up by the changing itself, or by how soon the batteries are charged again.
  return Math.min(drive / (drive + b.swap.time), ((vehicles + (b.swap.spares ?? 1)) / vehicles) * batteries);
}

export interface BatterySwap {
  /** Seconds to change one. */
  time: number;
  /** Batteries beyond those in the vehicles, all charged at the start. Default 1. */
  spares?: number;
}

export interface ManagedFleetOptions extends FleetOptions {
  drivers?: FleetDrivers;
  battery?: FleetBattery;
  /** Times a vehicle isn't used, such as for maintenance, or before it is hired. It finishes its job first. */
  away?: readonly VehicleAway[];
}

/** A time one vehicle isn't used, in seconds of simulated time. */
export interface VehicleAway {
  /** Its index, from 0. */
  vehicle: number;
  from: number;
  /** Default: to the end. */
  to?: number;
  /** Why, for people to read. */
  reason?: string;
}

interface Extra {
  charge: number;
  /** It ran low, and isn't charged up to `resume` yet. */
  low: boolean;
  /** Since when it has been charging, or null. */
  plugged: number | null;
  /** The request for a driver who isn't aboard yet. */
  asked: CrewTask | null;
  driver: { person: number; off: () => void } | null;
  /** When its battery will have been changed, once a charged one is at hand. */
  swapped: number | null;
}

/**
 * A fleet whose vehicles need a driver, a charged battery, or both.
 *
 * With `drivers`, a vehicle only moves loads with a person aboard: three
 * people with one truck do one truck's work, and so does one person with three
 * trucks. When loads wait, a free person walks to the nearest free vehicle. A
 * driver stays on while there is another load to move, and gets off when there
 * is none, or when a break, the end of the shift or more urgent work is due.
 *
 * With `battery`, a vehicle that is low goes to a free charger once its job is
 * done. One that stands at a charger with nothing to do charges as well, and
 * moves off by itself once it is charged and a low one needs the place.
 *
 * With `battery.swap`, it gets another battery there instead, and waits while
 * none is charged: `<id>.swaps` counts them and the statistic `<id>.swapWait`
 * has the seconds each waited for a charged one.
 *
 * Counters: `<id>.charges` (times a vehicle began to charge) and `<id>.flat`
 * (times one ran empty; it drives on all the same, with a warning). Statistic
 * `<id>.chargeTime`: seconds at a charger. Waiting for a driver is in the
 * crew's `taskWait` and `walkTime`.
 */
export class ManagedFleet extends Fleet {
  private readonly extras: Extra[];
  private people: FleetDrivers | undefined;
  private readonly gone: readonly VehicleAway[];
  private readonly battery: (Required<Omit<FleetBattery, 'chargers' | 'start' | 'swap'>> & { at: number[]; swap: Required<BatterySwap> | undefined }) | undefined;
  /** When each spare battery is charged, soonest first. */
  private spares: number[] = [];

  constructor(sim: Simulation, options: ManagedFleetOptions) {
    const { drivers, battery, away, ...rest } = options;
    super(sim, rest);
    const id = this.id;
    this.gone = away ?? [];
    this.gone.forEach((a, i) => {
      const f = `away[${i}]`;
      if (!a || !Number.isInteger(a.vehicle) || !this.vehicles[a.vehicle]) throw new RangeError(`"${id}": ${f}.vehicle must be from 0 to ${this.vehicles.length - 1} (got ${JSON.stringify(a?.vehicle)})`);
      warnUnknownKeys((m) => sim.warn(m), `"${id}" ${f}`, a, ['vehicle', 'from', 'to', 'reason']);
      if (a.from === undefined) throw new TypeError(`"${id}": ${f}.from is required (seconds)`);
      assertNonNegative(id, `${f}.from`, a.from);
      assertNonNegative(id, `${f}.to`, a.to);
      if (a.to !== undefined && a.to <= a.from) throw new RangeError(`"${id}": ${f}.to must be after from (got ${a.to} for ${a.from})`);
    });
    let start: readonly number[] = [1];
    if (battery !== undefined) {
      if (!battery || typeof battery !== 'object') throw new TypeError(`"${id}": battery must be { runtime, chargeTime, chargers }`);
      warnUnknownKeys((m) => sim.warn(m), `"${id}" battery`, battery, ['runtime', 'chargeTime', 'chargers', 'low', 'resume', 'start', 'swap']);
      for (const k of ['runtime', 'chargeTime'] as const) {
        if (battery[k] === undefined) throw new TypeError(`"${id}": battery.${k} is required (seconds)`);
        assertPositive(id, `battery.${k}`, battery[k]);
      }
      if (!Array.isArray(battery.chargers) || !battery.chargers.length) throw new TypeError(`"${id}": battery.chargers must list at least one waypoint`);
      const { runtime, chargeTime, low = 0.2, resume = 0.8 } = battery;
      start = typeof battery.start === 'number' ? [battery.start] : (battery.start ?? [1]);
      for (const [k, v] of [['low', low], ['resume', resume], ...start.map((s) => ['start', s] as const)] as const) if (!(typeof v === 'number' && v >= 0 && v <= 1)) throw new RangeError(`"${id}": battery.${k} must be from 0 to 1 (got ${v})`);
      if (!start.length) throw new TypeError(`"${id}": battery.start is an empty list`);
      if (low >= resume) throw new RangeError(`"${id}": battery.low (${low}) must be below battery.resume (${resume})`);
      const at = battery.chargers.map((c: string) => this.waypointIndex(c));
      let swap: Required<BatterySwap> | undefined;
      if (battery.swap !== undefined) {
        const w = battery.swap;
        if (!w || typeof w !== 'object') throw new TypeError(`"${id}": battery.swap must be { time, spares? }`);
        warnUnknownKeys((m) => sim.warn(m), `"${id}" battery.swap`, w, ['time', 'spares']);
        if (w.time === undefined) throw new TypeError(`"${id}": battery.swap.time is required (seconds)`);
        assertPositive(id, 'battery.swap.time', w.time);
        assertInteger(id, 'battery.swap.spares', w.spares);
        swap = { time: w.time, spares: w.spares ?? 1 };
        this.spares = new Array<number>(swap.spares).fill(0);
      }
      this.battery = { runtime, chargeTime, low, resume, at, swap };
    }
    this.extras = this.vehicles.map((_, i) => {
      const charge = start[i % start.length]!;
      return { charge, low: !!this.battery && charge <= this.battery.low, plugged: null, asked: null, driver: null, swapped: null };
    });
    if (drivers) this.drivers = drivers;
  }

  /** Who drives. Set it before the run starts. */
  get drivers(): FleetDrivers | undefined {
    return this.people;
  }

  set drivers(d: FleetDrivers | undefined) {
    const id = this.id;
    if (d) {
      if (!(d.crew instanceof Crew)) throw new TypeError(`"${id}": drivers.crew is required (a Crew)`);
      warnUnknownKeys((m) => this.sim.warn(m), `"${id}" drivers`, d, ['crew', 'needs', 'priority', 'boardTime']);
      assertFinite(id, 'drivers.priority', d.priority);
      assertNonNegative(id, 'drivers.boardTime', d.boardTime);
      if (d.needs !== undefined && !d.crew.hasSkill(d.needs)) throw new Error(`"${id}": drivers need skill "${d.needs}", which nobody in the crew "${d.crew.id}" has`);
    }
    if (this.extras.some((x) => x.asked || x.driver)) throw new Error(`"${id}": set drivers before the run starts`);
    this.people = d;
  }

  /** A vehicle's charge, 0 to 1 (always 1 without `battery`). */
  charge(vehicle: number): number {
    return this.extra(vehicle).charge;
  }

  /** Spare batteries that are charged now (0 without `battery.swap`). */
  get charged(): number {
    return this.spares.filter((t) => t <= this.sim.time).length;
  }

  /** True while a vehicle stands at a charger, charging or having its battery changed. */
  charging(vehicle: number): boolean {
    return this.extra(vehicle).plugged !== null;
  }

  /** Why a vehicle isn't used now (its `reason`, or "away"); null while it is. */
  away(vehicle: number): string | null {
    const t = this.sim.time;
    const a = this.gone.find((x) => x.vehicle === vehicle && t >= x.from && t < (x.to ?? Infinity));
    return a ? (a.reason ?? 'away') : null;
  }

  /** True while a vehicle is low and not charged up again: it is given no work. */
  needsCharge(vehicle: number): boolean {
    return this.extra(vehicle).low;
  }

  /** The person aboard a vehicle (a `CrewMember.index`), or null. */
  driver(vehicle: number): number | null {
    return this.extra(vehicle).driver?.person ?? null;
  }

  private extra(i: number): Extra {
    const x = this.extras[i];
    if (!x) throw new RangeError(`"${this.id}": no vehicle ${i}`);
    return x;
  }

  protected override ready(v: Vehicle): boolean {
    const x = this.extras[v.index]!;
    return !x.low && this.away(v.index) === null && (!this.people || (!!x.driver && !this.people.crew.due(x.driver.person, this.people.priority)));
  }

  /** Empty, working, and not on a job. */
  private spare(v: Vehicle): boolean {
    return !v.down && !v.load && (v.state === 'idle' || v.state === 'parking');
  }

  override step(): void {
    // Where each was: x and z both (x + z alone stays the same along a 45° lane, so a vehicle there seemed parked).
    const before = this.vehicles.map((v) => [v.pos.x, v.pos.z]);
    super.step();
    if (this.down) return;
    if (this.battery) this.vehicles.forEach((v, i) => this.drain(v, v.pos.x !== before[i]![0] || v.pos.z !== before[i]![1] || v.state === 'loading' || v.state === 'unloading'));
    for (const v of this.vehicles) this.tend(v);
    if (this.people) this.call();
  }

  private drain(v: Vehicle, working: boolean): void {
    const { sim, id } = this;
    const b = this.battery!;
    const x = this.extras[v.index]!;
    if (working) {
      if (x.plugged !== null) this.unplug(x);
      const was = x.charge;
      x.charge = Math.max(0, was - sim.dt / b.runtime);
      if (was > 0 && x.charge === 0) {
        sim.metrics.mark(`${id}.flat`, sim.time);
        sim.warn(`"${id}": a vehicle ran its battery flat before it got to a charger (it drives on all the same); raise battery.low, or add chargers`);
      }
      if (x.charge <= b.low) x.low = true;
    } else if (b.swap) {
      if (!v.down && v.state === 'idle' && b.at.includes(v.node) && x.low) this.swap(x, b.swap.time);
      else if (x.plugged !== null) this.unplug(x);
    } else if (!v.down && v.state === 'idle' && b.at.includes(v.node) && (x.plugged !== null || x.charge < 1)) {
      if (x.plugged === null) {
        x.plugged = sim.time;
        sim.metrics.mark(`${id}.charges`, sim.time);
      }
      x.charge = Math.min(1, x.charge + sim.dt / b.chargeTime);
      if (x.charge >= b.resume) x.low = false;
      if (x.charge === 1) this.unplug(x);
    } else if (x.plugged !== null) this.unplug(x);
  }

  /** One step of changing a vehicle's battery. */
  private swap(x: Extra, time: number): void {
    const { sim, id } = this;
    const t = sim.time;
    x.plugged ??= t;
    if (x.swapped === null) {
      const i = this.spares.findIndex((at) => at <= t);
      if (i < 0) return;
      this.spares.splice(i, 1);
      sim.metrics.stat(`${id}.swapWait`).add(t - x.plugged);
      x.swapped = t + time;
    }
    if (t + 1e-9 < x.swapped) return;
    this.spares.push(t + this.battery!.chargeTime * (1 - x.charge));
    this.spares.sort((a, b) => a - b);
    x.swapped = null;
    x.charge = 1;
    x.low = false;
    sim.metrics.mark(`${id}.swaps`, t);
    this.unplug(x);
  }

  private unplug(x: Extra): void {
    // It broke down halfway: the charged one goes back on its shelf.
    if (x.swapped !== null) {
      this.spares.unshift(this.sim.time);
      x.swapped = null;
    }
    this.sim.metrics.stat(`${this.id}.chargeTime`).add(this.sim.time - x.plugged!);
    x.plugged = null;
  }

  /** The nearest empty charger that no vehicle is on its way to. If there is none, a charged vehicle with nothing to do makes room. */
  private charger(v: Vehicle): number | null {
    const at = this.battery!.at.filter((w) => this.distance(v.node, w) < Infinity);
    if (!at.length) this.sim.warn(`"${this.id}": no lane leads from waypoint "${this.waypointIds[v.node]}" to a charger, so a vehicle there that is low stays low and gets no more work`);
    const taken = this.taken(v);
    const free = at.filter((w) => !taken.has(w)).sort((a, b) => this.distance(v.node, a) - this.distance(v.node, b));
    if (free.length) return free[0]!;
    // One on its way out already makes room enough.
    if (!this.vehicles.some((o) => at.includes(o.node) && this.goalOf(o) !== o.node)) {
      const done = this.vehicles.find((o) => at.includes(o.node) && o.state === 'idle' && !o.down && !o.load && !this.extras[o.index]!.low);
      if (done) this.makeRoom(done);
    }
    return null;
  }

  /** Waypoints where another vehicle than `v` stands or is going. */
  private taken(v: Vehicle): Set<number> {
    return new Set(this.vehicles.filter((o) => o !== v).flatMap((o) => [o.node, this.goalOf(o)]));
  }

  /** Move a vehicle off its charger, to the nearest free waypoint that is neither a charger nor a pickup or drop-off. */
  private makeRoom(v: Vehicle): void {
    const taken = this.taken(v);
    const no = new Set([...this.battery!.at, ...this.servicePoints()]);
    let best = -1;
    for (let w = 0; w < this.waypoints.length; w++) if (!no.has(w) && !taken.has(w) && this.distance(v.node, w) < (best < 0 ? Infinity : this.distance(v.node, best))) best = w;
    if (best >= 0) this.send(v, best);
  }

  /** Send a low vehicle to a charger, and let a driver off who isn't needed. */
  private tend(v: Vehicle): void {
    const x = this.extras[v.index]!;
    const aboard = x.driver;
    if (aboard) this.ride(v, aboard.person);
    if (!this.spare(v)) {
      // Broken down with nothing on it: no use sitting in it.
      if (aboard && v.down && !v.load) this.getOff(v, x);
      return;
    }
    if (x.low && (aboard || !this.people) && !this.battery!.at.includes(this.goalOf(v))) {
      const to = this.charger(v);
      if (to !== null) this.send(v, to);
    }
    if (!aboard || v.state !== 'idle') return;
    if (this.ready(v) && this.unclaimed().some((p) => this.distanceTo(v.index, p.waypoint) < Infinity)) return;
    this.getOff(v, x);
  }

  /** Beside a vehicle, where people get on and off. */
  private beside(v: Vehicle): Vec3 {
    return { x: v.pos.x - Math.sin(v.yaw) * BESIDE, y: v.pos.y, z: v.pos.z + Math.cos(v.yaw) * BESIDE };
  }

  private getOff(v: Vehicle, x: Extra): void {
    const { person, off } = x.driver!;
    Object.assign(this.people!.crew.members[person]!.pos, this.beside(v));
    x.driver = null;
    off();
  }

  /** The driver is where the vehicle is. */
  private ride(v: Vehicle, person: number): void {
    const m = this.people!.crew.members[person]!;
    m.pos.x = v.pos.x;
    m.pos.z = v.pos.z;
    m.yaw = v.yaw;
  }

  /** Ask for a driver for each vehicle that has something to do and none aboard. */
  private call(): void {
    // No loads are left for a vehicle nobody has set off for yet: don't make them walk there for nothing.
    const waiting = this.unclaimed().sort((a, b) => a.next!.createdAt - b.next!.createdAt);
    for (const [i, x] of this.extras.entries()) if (x.asked && !x.low && (!waiting.length || this.away(i) !== null) && this.people!.crew.cancel(x.asked)) x.asked = null;
    const free = this.vehicles.filter((v) => this.spare(v) && v.state === 'idle' && this.away(v.index) === null && !this.extras[v.index]!.driver && !this.extras[v.index]!.asked);
    if (!free.length) return;
    // Vehicles with a driver and no job, and those a driver is walking to for one, take a load each.
    let cover = this.vehicles.filter((v) => !this.extras[v.index]!.low && (this.extras[v.index]!.asked || (this.spare(v) && this.ready(v)))).length;
    for (const p of waiting) {
      for (let n = p.unclaimed; n > 0; n--) {
        if (cover > 0) {
          cover--;
          continue;
        }
        let best = -1;
        let bestD = Infinity;
        free.forEach((v, i) => {
          const d = this.extras[v.index]!.low ? Infinity : this.distanceTo(v.index, p.waypoint);
          if (d < bestD) {
            best = i;
            bestD = d;
          }
        });
        if (best < 0) break;
        this.ask(free.splice(best, 1)[0]!);
      }
    }
    // Low, away from a charger, and one is free now: someone has to drive it there.
    for (const v of free) if (this.extras[v.index]!.low && !this.battery!.at.includes(v.node) && this.charger(v) !== null) this.ask(v);
  }

  private ask(v: Vehicle): void {
    const d = this.people!;
    const x = this.extras[v.index]!;
    const task: CrewTask = {
      at: this.beside(v),
      work: d.boardTime ?? 10,
      needs: d.needs,
      priority: d.priority,
      from: this.id,
      about: { vehicle: v.index },
      until: (off, _sim, person) => {
        x.asked = null;
        x.driver = { person, off };
      },
    };
    x.asked = task;
    d.crew.request(task);
  }
}
