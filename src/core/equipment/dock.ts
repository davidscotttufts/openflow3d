import { type Dist, checkDist, mean, sample } from '../dist.js';
import type { BusySource, FlowNode, Load, LoadInit, LoadSize } from '../load.js';
import { type Frame, type Pose, type Vec3, toWorld } from '../math.js';
import { BusyTracker } from '../metrics.js';
import type { Simulation } from '../simulation.js';
import { assertFinite, assertId, assertInteger, assertNode, assertNonNegative, assertPair, assertPoint, assertPositive, assertSizes, warnUnknownKeys } from './check.js';
import type { Rng } from '../rng.js';

/** A truck booked to come to a dock door. Times are seconds of simulated time. */
export interface TruckAppointment {
  /** Name of the truck, unique at its dock. Default `<dock id>/<n>`, n counting the list from 1. */
  id?: string;
  /** When it is booked to arrive. */
  at: number;
  /**
   * Seconds it arrives after `at`; below 0 is early, e.g. `{ uniform: [-600, 1800] }`.
   * A plain number, `const`, `exp`, `normal` and `lognormal` are never below 0. Default 0.
   */
  late?: Dist;
  /** Chance that it never comes, 0 to 1. Default 0. */
  noShow?: number;
  /** Inbound: loads it brings. Outbound: loads it leaves with. Default and most: the dock's `capacity`. */
  loads?: number;
  /** Inbound: what it brings, in place of the dock's `load` and `make`. */
  load?: LoadInit;
  /** Inbound: describe each load it brings (overrides `load`). */
  make?: (sim: Simulation) => LoadInit;
  /**
   * When it has to have left. A truck that leaves later counts in
   * `<dock id>.leftLate`; it isn't sent off part-full (that is `maxDwell`).
   */
  leaveBy?: number;
}

/** What happened to one truck, in `dock.visits`. A time is missing until it happens. */
export interface TruckVisit {
  readonly id: string;
  /** Booked time; missing for a truck that came by `interval`. */
  readonly booked?: number;
  readonly leaveBy?: number;
  /** Loads it was booked with; missing when the booking doesn't say. */
  readonly planned?: number;
  /** True for a booked truck that never came (known from its booked time on). */
  noShow?: boolean;
  /** Reached the yard. */
  arrived?: number;
  /** Stood at the door, ready to be unloaded or loaded. */
  docked?: number;
  /** Finished, and began to pull away from the door. */
  left?: number;
  /** Loads taken off it so far. */
  unloaded: number;
  /** Loads put on it so far. */
  loaded: number;
}

export interface TruckDockOptions {
  id: string;
  /** The dock door, at hall floor level; trucks back up to it along −x in the dock's frame, in a well `DOCK_HEIGHT` below. */
  position: Vec3;
  /** Heading in radians. Default 0. */
  yaw?: number;
  /** "inbound": trucks arrive full and are unloaded; "outbound": trucks arrive empty and are loaded. */
  mode: 'inbound' | 'outbound';
  /**
   * Seconds between truck arrivals (a `Dist`; draws under 1 s count as 1 s).
   * Drawn from `sim.rng`, or from the stream `demand:<id>` when the simulation
   * uses `streams: 'separate'`. Required unless `appointments` is given; with
   * both, these trucks come as well as the booked ones.
   */
  interval?: Dist;
  /**
   * Trucks booked to come, in any order. Lateness and no-shows are drawn when
   * the dock is built, from the same generator as `interval`. Trucks are
   * served in the order they arrive, not in the order they were booked.
   */
  appointments?: readonly TruckAppointment[];
  /** Time of the first arrival. Default 0. */
  firstAt?: number;
  /**
   * Loads per truck. Default 26 (pallets in a 13.6 m trailer). A truck never
   * takes more than fit in its trailer, packed by the loads' own size.
   */
  capacity?: number;
  /** Inside of the trailer in metres. Default 13.6 × 2.45 × 2.6. */
  trailer?: { length?: number; width?: number; height?: number };
  /** Inbound: seconds to unload one load. Default 30. */
  handlingTime?: number;
  /** Inbound: the loads to create. Default: a pallet, 1.2 × 0.8 × 1.2 m. */
  load?: LoadInit;
  /** Inbound: describe each load (overrides `load`). */
  make?: (sim: Simulation) => LoadInit;
  /**
   * Inbound: where unloaded loads go. Can be set later (`dock.output = node`).
   * An inbound dock with no output when a truck is unloaded removes the
   * loads from the simulation (they still count in `<id>.loads`) and raises a
   * `sim.warn`ing once, since that is rarely meant.
   */
  output?: FlowNode;
  /** Outbound: seconds a truck waits at the door before it leaves part-full. Default: until full. */
  maxDwell?: number;
  /** Seconds to dock or pull away. Default 60. */
  maneuverTime?: number;
  /**
   * Inbound: where unloaded loads are shown arriving on the hall floor, as an
   * [x, z] offset from the door in the dock's own frame (+x into the hall).
   * Set it to where the output holds them, so they move there without a jump.
   * Default [1.4, 0], just inside the dock leveler.
   */
  unloadTo?: [x: number, z: number];
}

/**
 * A truck dock door. Trucks arrive at `interval`; if the door is busy they
 * queue in the yard (`<id>.yardMax`). Inbound trucks are unloaded one load
 * every `handlingTime` seconds onto `output`; outbound trucks take loads
 * until full (or until `maxDwell`), then leave with them.
 *
 * A truck is full at `capacity` loads, or sooner when the trailer is: loads
 * go in rows across it and up, from the front, and a load of another size
 * starts a new row. With mixed sizes it is also full once it turns a load
 * away for lack of room. Without `maxDwell`, a truck that takes no load for
 * an hour and isn't full raises a warning.
 *
 * With `appointments`, booked trucks come at their own times, with their own
 * loads. `visits` tells what happened to each truck.
 *
 * Counters: `<id>.trucks`, `<id>.loads`, and for booked trucks `<id>.noShows`
 * and `<id>.leftLate` (left after `leaveBy`); statistics `<id>.fill` (share of
 * the truck's room used, outbound: of `capacity` or the booked `loads`, or of
 * what fits if fewer), `<id>.dwell` (seconds at the door) and `<id>.lateness`
 * (seconds after `leaveBy`, 0 when in time, for trucks that have one).
 * Utilisation is the share of time a truck is at the door.
 */
export class TruckDock implements FlowNode, BusySource {
  readonly id: string;
  readonly frame: Frame;
  readonly mode: 'inbound' | 'outbound';
  readonly capacity: number;
  readonly busy: BusyTracker;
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
  /** Loads in the truck at the door. */
  readonly loads: Load[] = [];
  /** Trucks waiting in the yard. */
  yard = 0;
  /** Every truck so far, in order of arrival (a no-show at its booked time). Booked trucks still to come are not in it. */
  readonly visits: TruckVisit[] = [];
  /** The truck at the door, or docking or pulling away. */
  visit: TruckVisit | undefined;
  /** The trucks in the yard, first come first. */
  private readonly waiting: Truck[] = [];
  private truck: Truck | undefined;
  private visitors = 0;
  /** True while a truck is at the door (docked, not maneuvering). */
  docked = false;
  /** Inside of the trailer in metres. */
  readonly trailer: { readonly length: number; readonly width: number; readonly height: number };
  /** 0 = no truck, 1 = truck at the door; in between while docking or pulling away. */
  truckPosition = 0;
  private phase: 'empty' | 'arriving' | 'docked' | 'leaving' = 'empty';
  private phaseUntil = 0;
  private dockedAt = 0;
  private nextHandle = 0;
  private toUnload = 0;
  /** Loads moving between the door and their place in the trailer: where they started (local) and when. */
  private readonly moving = new Map<Load, { from: [number, number, number, number]; t0: number; t1: number }>();
  /** When the load nearest the door became the next to unload. */
  private nextSince = 0;

  constructor(
    readonly sim: Simulation,
    private readonly opts: TruckDockOptions,
  ) {
    this.id = assertId('TruckDock', opts);
    warnUnknownKeys((m) => sim.warn(m), `TruckDock "${opts.id}"`, opts, ['id', 'position', 'yaw', 'mode', 'interval', 'appointments', 'firstAt', 'capacity', 'trailer', 'handlingTime', 'load', 'make', 'output', 'maxDwell', 'maneuverTime', 'unloadTo']);
    const id = opts.id;
    warnUnknownKeys((m) => sim.warn(m), `TruckDock "${id}" trailer`, opts.trailer, ['length', 'width', 'height']);
    if (opts.mode !== 'inbound' && opts.mode !== 'outbound') throw new Error(`"${id}": mode must be "inbound" or "outbound" (got ${String(opts.mode)})`);
    assertPoint(id, 'position', opts.position, true);
    if (opts.interval === undefined) {
      if (opts.appointments === undefined) throw new TypeError(`"${id}": interval is required (seconds between trucks), or appointments`);
    } else if (typeof opts.interval === 'number') assertPositive(id, 'interval', opts.interval);
    else {
      const err = checkDist(opts.interval, { nonNegative: true });
      if (err) throw new Error(`"${id}": interval ${err} (got ${JSON.stringify(opts.interval)})`);
      // A distribution that averages 0 s would bring a truck every step, as `interval: 0` would.
      if (!(mean(opts.interval) > 0)) throw new RangeError(`"${id}": interval must average more than 0 s (got ${JSON.stringify(opts.interval)})`);
    }
    if (opts.trailer !== undefined && (opts.trailer === null || typeof opts.trailer !== 'object' || Array.isArray(opts.trailer)))
      throw new TypeError(`"${id}": trailer must be { length?, width?, height? } (got ${JSON.stringify(opts.trailer)})`);
    assertFinite(id, 'yaw', opts.yaw);
    assertNode(id, 'output', opts.output, false);
    if (opts.make !== undefined && typeof opts.make !== 'function') throw new TypeError(`"${id}": make must be a function`);
    assertPair(id, 'unloadTo', opts.unloadTo);
    assertSizes(id, 'load', opts.load);
    assertInteger(id, 'capacity', opts.capacity);
    for (const k of ['length', 'width', 'height'] as const) assertPositive(id, `trailer.${k}`, opts.trailer?.[k]);
    for (const k of ['firstAt', 'handlingTime', 'maxDwell', 'maneuverTime'] as const) assertNonNegative(id, k, opts[k]);
    this.frame = { origin: { ...opts.position }, yaw: opts.yaw ?? 0 };
    this.mode = opts.mode;
    this.capacity = opts.capacity ?? 26;
    this.trailer = { length: opts.trailer?.length ?? 13.6, width: opts.trailer?.width ?? 2.45, height: opts.trailer?.height ?? 2.6 };
    this.busy = new BusyTracker(sim.time);
    if (opts.mode === 'inbound' && !opts.make) {
      const l = { length: 1.2, width: 0.8, height: 1.2, ...opts.load };
      if (this.fitCount(l) === 0) throw new RangeError(`"${id}": load doesn't fit the trailer`);
    }
    const booked = this.checkAppointments(opts.appointments);
    sim.add(this);
    this.rng = sim.rngFor(`demand:${id}`);
    const interval = opts.interval;
    if (interval !== undefined) {
      const arrive = () => {
        this.arrive({ visit: this.newVisit() });
        sim.schedule(Math.max(1, sample(interval, this.rng)), arrive);
      };
      sim.at(opts.firstAt ?? 0, arrive);
    }
    booked.forEach((a, i) => {
      // Both drawn for every truck that has them, so one truck's luck doesn't move the next one's.
      const missing = a.noShow !== undefined && this.rng.next() < a.noShow;
      const late = a.late === undefined ? 0 : sample(a.late, this.rng);
      const visit: TruckVisit = {
        id: a.id ?? `${id}/${i + 1}`,
        booked: a.at,
        ...(a.leaveBy !== undefined && { leaveBy: a.leaveBy }),
        ...(a.loads !== undefined && { planned: a.loads }),
        unloaded: 0,
        loaded: 0,
      };
      if (missing)
        sim.at(Math.max(sim.time, a.at), () => {
          visit.noShow = true;
          this.visits.push(visit);
          sim.metrics.mark(`${id}.noShows`, sim.time);
        });
      else sim.at(Math.max(sim.time, a.at + late), () => this.arrive({ visit, booking: a }));
    });
  }

  private checkAppointments(list: readonly TruckAppointment[] | undefined): readonly TruckAppointment[] {
    if (list === undefined) return [];
    const id = this.id;
    if (!Array.isArray(list)) throw new TypeError(`"${id}": appointments must be a list of { at, ... } (got ${JSON.stringify(list)})`);
    const names = new Set<string>();
    (list as readonly TruckAppointment[]).forEach((a, i) => {
      const f = `appointments[${i}]`;
      if (a === null || typeof a !== 'object' || Array.isArray(a)) throw new TypeError(`"${id}": ${f} must be { at, ... } (got ${JSON.stringify(a)})`);
      warnUnknownKeys((m) => this.sim.warn(m), `TruckDock "${id}" ${f}`, a, ['id', 'at', 'late', 'noShow', 'loads', 'load', 'make', 'leaveBy']);
      if (a.at === undefined) throw new TypeError(`"${id}": ${f}.at is required (the booked time in seconds)`);
      assertNonNegative(id, `${f}.at`, a.at);
      assertNonNegative(id, `${f}.leaveBy`, a.leaveBy);
      if (a.leaveBy !== undefined && a.leaveBy <= a.at) throw new RangeError(`"${id}": ${f}.leaveBy must be after at (got ${a.leaveBy} for ${a.at})`);
      if (a.noShow !== undefined && !(a.noShow >= 0 && a.noShow <= 1)) throw new RangeError(`"${id}": ${f}.noShow must be a number from 0 to 1 (got ${a.noShow})`);
      assertInteger(id, `${f}.loads`, a.loads);
      if (a.loads !== undefined && a.loads > this.capacity) throw new RangeError(`"${id}": ${f}.loads must be at most the dock's capacity, ${this.capacity} (got ${a.loads})`);
      if (a.late !== undefined) {
        const err = checkDist(a.late);
        if (err) throw new Error(`"${id}": ${f}.late ${err} (got ${JSON.stringify(a.late)})`);
      }
      if (a.make !== undefined && typeof a.make !== 'function') throw new TypeError(`"${id}": ${f}.make must be a function`);
      assertSizes(id, `${f}.load`, a.load);
      if (this.mode === 'outbound' && (a.load !== undefined || a.make !== undefined)) throw new Error(`"${id}": ${f}: load and make are for inbound docks`);
      if (a.load && !a.make && this.fitCount({ ...PALLET, ...a.load }) === 0) throw new RangeError(`"${id}": ${f}.load doesn't fit the trailer`);
      if (a.id !== undefined && (typeof a.id !== 'string' || a.id === '')) throw new TypeError(`"${id}": ${f}.id must be a non-empty string`);
      const name = a.id ?? `${id}/${i + 1}`;
      if (names.has(name)) throw new Error(`"${id}": ${f}.id "${name}" is used twice`);
      names.add(name);
    });
    return list;
  }

  /** A truck that isn't booked. */
  private newVisit(): TruckVisit {
    return { id: `${this.id}#${++this.visitors}`, unloaded: 0, loaded: 0 };
  }

  private arrive(truck: Truck): void {
    const sim = this.sim;
    this.yard++;
    truck.visit.arrived = sim.time;
    this.visits.push(truck.visit);
    this.waiting.push(truck);
    sim.metrics.mark(`${this.id}.arrivals`, sim.time);
    sim.metrics.stat(`${this.id}.yardMax`).add(this.yard);
  }

  /** Loads the truck at the door brings or takes at most. */
  private get limit(): number {
    return this.truck?.booking?.loads ?? this.capacity;
  }

  /** Generator for truck arrivals: `sim.rngFor('demand:<id>')` (`sim.rng` unless streams are separate). */
  readonly rng: Rng;

  get output(): FlowNode | undefined {
    return this.opts.output;
  }

  set output(n: FlowNode | undefined) {
    this.opts.output = n;
    this.sim.invalidateRoutes();
  }

  outlets(): readonly FlowNode[] {
    return this.opts.output ? [this.opts.output] : [];
  }

  canAccept(load: LoadSize): boolean {
    if (this.mode !== 'outbound') return false;
    const fit = this.fitCount(load);
    if (fit === 0) this.tooBig(load);
    const n = this.loads.length;
    if (!this.docked || this.down || n >= this.limit || fit === 0) return false;
    if (this.row(n, load).depth <= this.trailer.length + 1e-6) return true;
    // Turned away for lack of room: the truck is full, as this load is next and nothing gets in ahead of it.
    this.refused = true;
    return false;
  }

  /** The truck at the door has turned a load away for lack of room; when it docked or last took a load; the warning about a truck that never fills was given. */
  private refused = false;
  private lastLoad = 0;
  private warned = false;

  /**
   * Rows from the front of the trailer: a load joins the row before it if it
   * is the same size and the row has room, else starts a new row. Returns
   * where load `i` (`next` for the one after the last) goes: the depth its
   * row starts at and its place in the row, and the depth the rows take up.
   */
  private row(i: number, next?: LoadSize): { x0: number; k: number; depth: number } {
    let x0 = 0;
    let k = 0;
    let depth = 0;
    let key = '';
    for (let j = 0; j <= i; j++) {
      const l = this.loads[j] ?? next!;
      const p = this.packing(l);
      const s = `${l.length} ${l.width} ${l.height}`;
      if (j && s === key && ++k < Math.max(1, p.across) * Math.max(1, p.up)) continue;
      x0 = depth;
      depth += p.pitchDeep;
      k = 0;
      key = s;
    }
    return { x0, k, depth };
  }

  /** Warn (once per size) about a load no trailer here can take. */
  private tooBig(load: LoadSize): void {
    this.sim.warn(`"${this.id}": a ${load.length} × ${load.width} × ${load.height} m load doesn't fit the trailer; no truck takes it`);
  }

  /** How loads of this size are packed: across the trailer, then up in layers, then deeper. */
  packing(load: LoadSize): { across: number; up: number; deep: number; turned: boolean; pitchAcross: number; pitchDeep: number; height: number } {
    const L = load.length;
    const W = load.width ?? L;
    const H = load.height ?? 1;
    const T = this.trailer;
    const count = (a: number, n: number) => Math.max(0, Math.floor((n + 1e-6) / a));
    // Lengthwise along the trailer, or turned across it: whichever gets more on the floor.
    const along = count(W, T.width) * count(L, T.length);
    const turned = count(L, T.width) * count(W, T.length) > along;
    const wide = turned ? L : W;
    const deepDim = turned ? W : L;
    return {
      across: count(wide, T.width),
      up: count(H, T.height),
      deep: count(deepDim, T.length),
      turned,
      pitchAcross: wide,
      pitchDeep: deepDim,
      height: H,
    };
  }

  /** How many loads of this size fit in the trailer: 0 for a load bigger than the trailer. Throws unless `length`, `width` and `height` are all numbers above 0. */
  fits(load: LoadSize): number {
    assertSizes(this.id, 'fits: load', load ?? null);
    if (load.width === undefined || load.height === undefined) throw new TypeError(`"${this.id}": fits needs a length, width and height`);
    return this.fitCount(load);
  }

  private fitCount(load: LoadSize): number {
    const p = this.packing(load);
    return p.across * p.up * p.deep;
  }

  accept(load: Load): void {
    // Remember where the load was, so it can be shown moving in through the door to its place.
    const prev = load.holder;
    if (prev && prev !== this) {
      const w = prev.poseOf(load, { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 });
      const f = this.frame;
      const c = Math.cos(f.yaw);
      const sn = Math.sin(f.yaw);
      const dx = w.x - f.origin.x;
      const dz = w.z - f.origin.z;
      this.moving.set(load, { from: [dx * c + dz * sn, w.y - f.origin.y, -dx * sn + dz * c, w.yaw - f.yaw], t0: this.sim.time, t1: this.sim.time });
    }
    load.holder = this;
    load.log(this.sim.time, this.id, 'loaded');
    this.loads.push(load);
    if (this.visit) this.visit.loaded++;
    this.lastLoad = this.sim.time;
    this.sim.metrics.mark(`${this.id}.loads`, this.sim.time);
    const m = this.moving.get(load);
    if (m) m.t1 = m.t0 + length(this.inWay(load, m.from)) / MOVE_SPEED;
  }

  /** Slot of a load in the trailer at the door, in the dock's frame: x, y, z, yaw, and the point just in front. */
  private slot(load: Load): { at: Way; front: Way; yaw: number } {
    const r = this.row(Math.max(0, this.loads.indexOf(load)), load);
    const p = this.packing(load);
    // At least one across, so a load that doesn't fit (which no truck takes) still has a place to be drawn.
    const across = Math.max(1, p.across);
    const a = r.k % across;
    const u = Math.floor(r.k / across);
    const x = -(this.trailer.length - r.x0 - p.pitchDeep / 2);
    const z = (a - (across - 1) / 2) * p.pitchAcross;
    const y = u * p.height;
    return { at: [x, y, z], front: [Math.min(x + p.pitchDeep, SILL), y, z], yaw: p.turned ? Math.PI / 2 : 0 };
  }

  /** The way in for an outbound load: from where it was, over the sill, to the front of its slot, then in. */
  private inWay(load: Load, from: readonly number[]): Way[] {
    const s = this.slot(load);
    return [[from[0] as number, from[1] as number, from[2] as number], [SILL, 0, 0], s.front, s.at];
  }

  /** The way out for an inbound load: from its slot to the front, over the sill and the dock leveler, to the hall floor. */
  private outWay(load: Load): Way[] {
    const s = this.slot(load);
    const to = this.opts.unloadTo ?? [RAMP_FOOT, 0];
    return [s.at, s.front, [SILL, 0, 0], [RAMP_FOOT, 0, 0], [to[0], 0, to[1]]];
  }

  step(): void {
    const sim = this.sim;
    const t = sim.time;
    const man = this.opts.maneuverTime ?? 60;
    switch (this.phase) {
      case 'empty':
        if (this.yard > 0 && !this.down) {
          // `yard` can be set from outside (an observed state): those trucks have no record yet, and were there first.
          this.truck = this.yard > this.waiting.length ? undefined : this.waiting.shift();
          this.yard--;
          if (!this.truck) {
            this.truck = { visit: this.newVisit() };
            this.visits.push(this.truck.visit);
          }
          this.visit = this.truck.visit;
          this.phase = 'arriving';
          this.phaseUntil = t + man;
          this.busy.set(t, true);
          if (this.mode === 'inbound') {
            // As many as the truck carries and the trailer holds.
            let room = this.limit;
            const b = this.truck.booking;
            const make = b?.make ?? (b?.load ? undefined : this.opts.make);
            for (let i = 0; i < room; i++) {
              const l = sim.createLoad({ ...PALLET, ...(make ? make(sim) : (b?.load ?? this.opts.load)) }, this.id);
              if (i === 0) room = Math.min(room, this.fitCount(l));
              if (room === 0 || this.row(i, l).depth > this.trailer.length + 1e-6) {
                // A load from `make` that is bigger than the trailer: the truck can't bring it. Or, with mixed sizes, the trailer is full.
                if (room === 0) this.tooBig(l);
                sim.removeLoad(l);
                break;
              }
              l.holder = this;
              this.loads.push(l);
            }
            this.toUnload = this.loads.length;
          }
        }
        this.truckPosition = 0;
        return;
      case 'arriving':
        this.truckPosition = man > 0 ? Math.min(1, 1 - (this.phaseUntil - t) / man) : 1;
        if (t + 1e-9 < this.phaseUntil) return;
        this.phase = 'docked';
        this.docked = true;
        this.dockedAt = t;
        if (this.visit) this.visit.docked = t;
        this.lastLoad = t;
        this.refused = false;
        this.nextSince = t;
        this.nextHandle = t + (this.opts.handlingTime ?? 30);
        this.truckPosition = 1;
        return;
      case 'docked':
        if (this.mode === 'inbound') {
          const out = this.opts.output;
          const next = this.loads[this.loads.length - 1];
          if (next && t + 1e-9 >= this.nextHandle && !this.down && (!out || out.canAccept(next))) {
            this.loads.pop();
            this.moving.delete(next);
            this.nextSince = t;
            this.toUnload--;
            if (this.visit) this.visit.unloaded++;
            sim.metrics.mark(`${this.id}.loads`, sim.time);
            next.log(t, this.id, 'unloaded');
            if (out) out.accept(next);
            else {
              sim.warn(`"${this.id}": an inbound dock with no output removes the loads it unloads; set its output`);
              sim.removeLoad(next);
            }
            this.nextHandle = t + (this.opts.handlingTime ?? 30);
          }
          if (this.loads.length === 0) this.depart();
        } else {
          const n = this.loads.length;
          // Full: at capacity, a load turned away, or no room for another like the last.
          const full = n >= this.limit || this.refused || (n > 0 && this.row(n, this.loads[n - 1]).depth > this.trailer.length + 1e-6);
          const late = this.opts.maxDwell !== undefined && t - this.dockedAt >= this.opts.maxDwell;
          if (!full && this.opts.maxDwell === undefined && !this.warned && t - this.lastLoad >= 3600) {
            this.warned = true;
            sim.warn(`"${this.id}": a truck has waited an hour at the door for a load; set maxDwell to let it leave part-full`);
          }
          // Leave only once every load has finished moving into place.
          let settling = false;
          for (const m of this.moving.values()) if (m.t1 > t + 1e-9) settling = true;
          if ((full || late) && !settling) this.depart();
        }
        return;
      case 'leaving':
        this.truckPosition = man > 0 ? Math.max(0, (this.phaseUntil - t) / man) : 0;
        if (t + 1e-9 < this.phaseUntil) return;
        for (const l of this.loads.splice(0)) sim.removeLoad(l);
        this.phase = 'empty';
        this.truck = undefined;
        this.visit = undefined;
        this.truckPosition = 0;
        this.busy.set(t, false);
        return;
    }
  }

  private depart(): void {
    const sim = this.sim;
    this.moving.clear();
    const t = sim.time;
    this.docked = false;
    this.phase = 'leaving';
    this.phaseUntil = t + (this.opts.maneuverTime ?? 60);
    sim.metrics.mark(`${this.id}.trucks`, sim.time);
    sim.metrics.stat(`${this.id}.dwell`).add(t - this.dockedAt);
    const v = this.visit;
    if (v) {
      v.left = t;
      if (v.leaveBy !== undefined) {
        sim.metrics.stat(`${this.id}.lateness`).add(Math.max(0, t - v.leaveBy));
        if (t > v.leaveBy + 1e-9) sim.metrics.mark(`${this.id}.leftLate`, t);
      }
    }
    if (this.mode === 'outbound') {
      // Of capacity, or of how many fit if fewer; with mixed sizes, of the trailer's length if more.
      const n = this.loads.length;
      const fit = n ? this.fitCount(this.loads[0]!) : 1;
      sim.metrics.stat(`${this.id}.fill`).add(Math.max(n / this.limit, this.loads.every((l) => this.fitCount(l) === fit) ? n / fit : this.row(n - 1).depth / this.trailer.length));
      for (const l of this.loads) l.log(t, this.id, 'shipped');
    }
  }

  *busyTimes(now: number): Iterable<[string, number]> {
    yield [this.id, this.busy.busyTime(now)];
  }

  utilisation(): number {
    return this.busy.utilisation(this.sim.time);
  }

  /**
   * Loads are packed inside the trailer by their own size: across it, then up
   * in layers, then deeper toward the door, starting at the front (far end).
   */
  poseOf(load: Load, out: Pose): Pose {
    const sl = this.slot(load);
    if (this.docked) {
      const t = this.sim.time;
      const m = this.mode === 'outbound' ? this.moving.get(load) : undefined;
      if (m && t < m.t1) {
        const way = this.inWay(load, m.from);
        const s = (t - m.t0) * MOVE_SPEED;
        return this.along(way, s, s < seg(way[0] as Way, way[1] as Way) ? m.from[3] : sl.yaw, out);
      }
      if (this.mode === 'inbound' && load === this.loads[this.loads.length - 1]) {
        // The next load to unload moves out over the dock leveler, arriving as it is handed on.
        const way = this.outWay(load);
        const len = length(way);
        const start = Math.max(this.nextSince, this.nextHandle - len / MOVE_SPEED);
        const f = Math.min(1, Math.max(0, (t - start) / Math.max(1e-6, this.nextHandle - start)));
        if (f > 0) return this.along(way, f * len, sl.yaw, out);
      }
    }
    const away = (1 - this.truckPosition) * (this.trailer.length + 4);
    return toWorld(this.frame, sl.at[0] - away, sl.at[1], sl.at[2], out, sl.yaw);
  }

  /** True while `load` is moving between the door and its place in the trailer (it may be in the air). */
  isMoving(load: Load): boolean {
    if (!this.docked) return false;
    const t = this.sim.time;
    const m = this.moving.get(load);
    if (m) return t < m.t1;
    if (this.mode !== 'inbound' || load !== this.loads[this.loads.length - 1]) return false;
    const start = Math.max(this.nextSince, this.nextHandle - length(this.outWay(load)) / MOVE_SPEED);
    return t > start;
  }

  private along(way: Way[], s: number, yaw: number, out: Pose): Pose {
    for (let k = 1; k < way.length; k++) {
      const a = way[k - 1] as Way;
      const b = way[k] as Way;
      const l = seg(a, b);
      if (s <= l || k === way.length - 1) {
        const f = l > 1e-9 ? Math.min(1, s / l) : 1;
        return toWorld(this.frame, a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f, out, yaw);
      }
      s -= l;
    }
    return out;
  }
}

/**
 * Dock height: the hall floor stands this far (1.2 m, about 48 in) above the yard at the dock
 * face, so a docked trailer's floor is level with the hall floor and loads roll straight in and
 * out over the dock leveler. Trucks back down a sloped approach into a well this deep.
 */
export const DOCK_HEIGHT = 1.2;
/** Where loads cross the door, just inside the trailer (local x). */
const SILL = -0.3;
/** Inner edge of the dock leveler (local x), where unloaded loads are clear of the door. */
export const RAMP_FOOT = 1.4;
/** Speed of loads moving in and out of the trailer, in m/s. */
const MOVE_SPEED = 1.2;

/** A truck in the yard or at the door, with its booking if it has one. */
type Truck = { visit: TruckVisit; booking?: TruckAppointment };
const PALLET = { kind: 'pallet', length: 1.2, width: 0.8, height: 1.2 };

type Way = [number, number, number];
const seg = (a: Way, b: Way) => Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
const length = (w: Way[]) => w.slice(1).reduce((n, b, k) => n + seg(w[k] as Way, b), 0);
