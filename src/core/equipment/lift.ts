import type { BusySource, FlowNode, Load, LoadSize } from '../load.js';
import { type Frame, type Pose, type Vec3, toWorld } from '../math.js';
import { BusyTracker } from '../metrics.js';
import { Mover } from '../motion.js';
import type { ScheduledEvent } from '../events.js';
import type { Activity, Simulation } from '../simulation.js';
import { assertFinite, assertId, assertInteger, assertNode, assertNonNegative, assertPoint, assertPositive, warnUnknownKeys } from './check.js';

export interface VerticalLiftOptions {
  id: string;
  /** Foot of the mast. Loads pass through along the lift's local x. */
  position: Vec3;
  /** Heading in radians. Default 0. */
  yaw?: number;
  /** Heights of the transfer levels, in metres (world y): finite and all different (any order; a level's index is its place in this list). Required. */
  levels: number[];
  /** Loads the carriage takes at once (a whole number, 1–3), placed along local x. Default 1. */
  carriage?: { loads?: number; pitch?: number };
  /** Carriage speed in m/s. Default 2. */
  speed?: number;
  /** Carriage acceleration in m/s². Default 2. */
  accel?: number;
  /** Seconds to move one load onto or off the carriage. Default 1.5. */
  transferTime?: number;
  /** Loads that may wait at each inlet. Default 2. */
  queueCapacity?: number;
  /**
   * With room left on the carriage and nobody else waiting at the level it
   * boards from: wait up to this many seconds for the next load there before
   * setting off (counted afresh after each load boards). Seconds, 0 to 86400.
   * Changes timing. Default: none (it sets off at once).
   */
  boardingWait?: number;
  /** Where loads leave at each level (by level index); none means no outlet there. */
  output?: (level: number) => FlowNode | null | undefined;
  /**
   * Which level a load leaves at. Default: toward `load.dest` (the outlet
   * fewest hops from it), else the first outlet that is not the level it came in at.
   */
  route?: (load: Load, from: number, lift: VerticalLift) => number | null;
}

/** Where loads wait to board a vertical lift at one level. Connect tracks to it. */
export class LiftInlet implements FlowNode {
  readonly loads: Load[] = [];

  constructor(
    readonly lift: VerticalLift,
    readonly id: string,
    readonly level: number,
    readonly capacity: number,
  ) {}

  get down(): boolean {
    return this.lift.down;
  }

  outlets(): readonly FlowNode[] {
    return [this.lift];
  }

  canAccept(_load: LoadSize): boolean {
    return !this.lift.down && this.loads.length < this.capacity;
  }

  accept(load: Load): void {
    load.holder = this;
    load.log(this.lift.sim.time, this.id, 'enter');
    this.loads.push(load);
    this.lift.arrivedAt(load);
    this.lift.kick();
  }

  poseOf(load: Load, out: Pose): Pose {
    return this.lift.queuePose(this, load, out);
  }
}

/**
 * A vertical conveyor lift: a carriage running up and down a mast between
 * transfer levels. Loads wait at a level's inlet; the carriage fetches them
 * (oldest first, up to its capacity when they leave at the same level),
 * travels with trapezoid motion, and hands them to that level's outlet.
 */
export class VerticalLift implements FlowNode, BusySource {
  readonly id: string;
  readonly frame: Frame;
  readonly levels: readonly number[];
  readonly carriageLoads: number;
  readonly pitch: number;
  readonly transferTime: number;
  readonly busy: BusyTracker;
  private downFlag = false;
  /**
   * True while failed: inlets take nothing and the carriage stops after its current move. Routing avoids it. Setting it directly works like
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
  readonly inlets: LiftInlet[];
  private readonly outputs: (FlowNode | null)[];
  private readonly mover: Mover;
  /** Loads on the carriage, with the level each leaves at. */
  private readonly carried: { load: Load; to: number; act?: Activity }[] = [];
  /** The record of fetching the load that has waited longest, until it is aboard. */
  private fetching: Activity | undefined;
  private phase: 'idle' | 'moving' | 'transfer' = 'idle';
  /** While waiting for another load to board (`boardingWait`): the inlet, and the event that ends the wait. */
  private waitAt: LiftInlet | null = null;
  private waitEnd: ScheduledEvent | undefined;
  private readonly arrived = new Map<Load, number>();
  private trips = 0;

  constructor(
    readonly sim: Simulation,
    private readonly opts: VerticalLiftOptions,
  ) {
    assertId('VerticalLift', opts);
    warnUnknownKeys((m) => sim.warn(m), `VerticalLift "${opts.id}"`, opts, ['id', 'position', 'yaw', 'levels', 'carriage', 'speed', 'accel', 'transferTime', 'queueCapacity', 'output', 'route', 'boardingWait']);
    warnUnknownKeys((m) => sim.warn(m), `VerticalLift "${opts.id}" carriage`, opts.carriage, ['loads', 'pitch']);
    if (!Array.isArray(opts.levels) || !opts.levels.length) throw new Error(`VerticalLift "${opts.id}" needs levels: a list of at least one height in metres (got ${JSON.stringify(opts.levels)})`);
    opts.levels.forEach((y, k) => {
      if (typeof y !== 'number') throw new Error(`"${opts.id}": levels[${k}] must be a finite number (got ${JSON.stringify(y)})`);
      assertFinite(opts.id, `levels[${k}]`, y);
      const j = opts.levels.indexOf(y);
      if (j !== k) throw new Error(`"${opts.id}": levels[${k}] and levels[${j}] are both at ${y} m; each level needs its own height`);
    });
    assertFinite(opts.id, 'yaw', opts.yaw);
    if (opts.carriage?.loads !== undefined && !(Number.isInteger(opts.carriage.loads) && opts.carriage.loads >= 1 && opts.carriage.loads <= 3)) throw new Error(`"${opts.id}": carriage.loads must be a whole number from 1 to 3 (got ${opts.carriage.loads})`);
    if (opts.queueCapacity !== Infinity) assertInteger(opts.id, 'queueCapacity', opts.queueCapacity);
    if (opts.output !== undefined && typeof opts.output !== 'function') throw new TypeError(`"${opts.id}": output must be a function of the level index`);
    if (opts.route !== undefined && typeof opts.route !== 'function') throw new TypeError(`"${opts.id}": route must be a function`);
    assertPoint(opts.id, 'position', opts.position, true);
    assertPositive(opts.id, 'speed', opts.speed);
    assertPositive(opts.id, 'accel', opts.accel);
    assertNonNegative(opts.id, 'transferTime', opts.transferTime);
    assertNonNegative(opts.id, 'boardingWait', opts.boardingWait);
    if (opts.boardingWait !== undefined && opts.boardingWait > 86400) throw new RangeError(`"${opts.id}": boardingWait must be at most 86400 seconds (got ${opts.boardingWait})`);
    assertPositive(opts.id, 'carriage.pitch', opts.carriage?.pitch);
    this.id = opts.id;
    this.frame = { origin: { ...opts.position }, yaw: opts.yaw ?? 0 };
    this.levels = [...opts.levels];
    this.carriageLoads = opts.carriage?.loads ?? 1;
    this.pitch = opts.carriage?.pitch ?? 0.7;
    this.transferTime = opts.transferTime ?? 1.5;
    this.mover = new Mover(this.levels[0] as number, { speed: opts.speed ?? 2, accel: opts.accel ?? 2 });
    this.busy = new BusyTracker(sim.time);
    this.outputs = this.levels.map((_, k) => {
      const node = opts.output?.(k) ?? null;
      if (node !== null) assertNode(this.id, `output(${k})`, node);
      return node;
    });
    sim.add(this);
    this.inlets = this.levels.map((_, k) => sim.add(new LiftInlet(this, `${opts.id}.in${k}`, k, opts.queueCapacity ?? 2)));
  }

  /** The inlet at level `k` (connect a track to it). */
  inlet(level: number): LiftInlet {
    const i = this.inlets[level];
    if (!i) throw new Error(`VerticalLift "${this.id}" has no level ${level}`);
    return i;
  }

  /** Set (or clear) the outlet at level `k`. */
  setOutput(level: number, node: FlowNode | null): void {
    if (!(Number.isInteger(level) && level >= 0 && level < this.levels.length)) throw new Error(`VerticalLift "${this.id}" has levels 0–${this.levels.length - 1}; setOutput got ${level}`);
    if (node !== null) assertNode(this.id, `output at level ${level}`, node);
    this.outputs[level] = node;
    this.sim.invalidateRoutes();
    this.kick();
  }

  output(level: number): FlowNode | null {
    return this.outputs[level] ?? null;
  }

  outlets(): readonly FlowNode[] {
    return this.outputs.filter((o): o is FlowNode => !!o);
  }

  /** The carriage never takes loads directly: tracks connect to an inlet. */
  canAccept(_load: LoadSize): boolean {
    return false;
  }

  accept(load: Load): void {
    throw new Error(`VerticalLift "${this.id}": connect to lift.inlet(level), not to the lift (load ${load.id})`);
  }

  /** Height of the carriage floor at time `t`. */
  carriageY(t = this.sim.time): number {
    return this.mover.positionAt(t);
  }

  /** Loads on the carriage now. */
  get onCarriage(): readonly Load[] {
    return this.carried.map((c) => c.load);
  }

  /** Loads waiting at level `k`. */
  queueLength(level: number): number {
    return this.inlets[level]?.loads.length ?? 0;
  }

  /** @internal Called by an inlet when a load arrives. */
  arrivedAt(load: Load): void {
    this.arrived.set(load, this.sim.time);
  }

  /** Completed carriage trips with loads. */
  get tripCount(): number {
    return this.trips;
  }

  busyTimes(now: number): Iterable<[string, number]> {
    return [[this.id, this.busy.busyTime(now)]];
  }

  utilisation(): number {
    return this.busy.utilisation(this.sim.time);
  }

  // ------------------------------------------------------------ control

  private levelOf(load: Load, from: number): number | null {
    const r = this.opts.route?.(load, from, this);
    if (r !== undefined && r !== null) {
      // A load sent where it can't get off would block its inlet for good: say so.
      if (!this.outputs[r]) throw new Error(`VerticalLift "${this.id}": route sent load ${load.id} to level ${r}, which ${Number.isInteger(r) && r >= 0 && r < this.levels.length ? 'has no outlet' : `doesn't exist (levels 0–${this.levels.length - 1})`}`);
      return r;
    }
    if (load.dest) {
      const own = this.outputs.findIndex((o) => o?.id === load.dest);
      if (own >= 0) return own;
      const best = this.sim.wayOut(this, this.outputs.filter((o): o is FlowNode => !!o), load.dest);
      if (best) return this.outputs.indexOf(best);
    }
    let first: number | null = null;
    for (let k = 0; k < this.outputs.length; k++) {
      if (!this.outputs[k]) continue;
      if (k !== from) return k;
      first ??= k;
    }
    return first;
  }

  private atLevel(k: number): boolean {
    return !this.mover.isMoving(this.sim.time) && Math.abs(this.mover.positionAt(this.sim.time) - (this.levels[k] as number)) < 1e-6;
  }

  /** Announce the ride of a load, from when the carriage sets off for it. */
  private begin(load: Load, inl: LiftInlet): Activity | undefined {
    const asked = this.arrived.get(load);
    return this.sim.begin(() => ({ kind: 'move', work: 'ride', actor: this.id, place: inl.id, load: load.id, ...(asked !== undefined && { asked }), began: this.sim.time }));
  }

  private moveTo(k: number): void {
    const sim = this.sim;
    this.phase = 'moving';
    this.busy.set(sim.time, true);
    const dur = this.mover.start(sim.time, this.levels[k] as number);
    sim.schedule(dur, () => {
      this.phase = 'idle';
      this.kick();
    });
  }

  /** Decide the next action; called whenever something changes. */
  kick(): void {
    const w = this.waitAt;
    // Waiting to board more (boardingWait): a load there now ends the wait.
    if (w?.loads.length) {
      this.waitAt = null;
      this.sim.cancel(this.waitEnd!);
      this.phase = 'idle';
      this.board(w);
      return;
    }
    if (this.phase !== 'idle') return;
    const sim = this.sim;
    // Deliver what is on board.
    const first = this.carried[0];
    if (first) {
      if (!this.atLevel(first.to)) {
        this.moveTo(first.to);
        return;
      }
      const out = this.outputs[first.to];
      if (!out || out.down || !out.canAccept(first.load)) {
        this.busy.set(sim.time, false);
        return; // wait for room (step retries)
      }
      this.phase = 'transfer';
      this.busy.set(sim.time, true);
      if (first.act) first.act.delivered = sim.time;
      sim.schedule(this.transferTime, () => {
        this.phase = 'idle';
        if (!out.canAccept(first.load)) {
          this.kick();
          return;
        }
        this.carried.shift();
        if (first.act) first.act.ended = sim.time;
        out.accept(first.load);
        sim.metrics.mark(`${this.id}.moved`, sim.time);
        if (!this.carried.length) this.trips++;
        this.kick();
      });
      return;
    }
    if (this.down) {
      this.busy.set(sim.time, false);
      return;
    }
    // Empty: fetch from the inlet whose front load has waited longest.
    let pick: LiftInlet | null = null;
    let since = Infinity;
    for (const inl of this.inlets) {
      const l = inl.loads[0];
      if (!l) continue;
      if (this.levelOf(l, inl.level) === null) {
        // Only when the lift has no outlet at all: then nothing can ever leave it.
        if (!this.outputs.some((o) => o)) this.sim.warn(`VerticalLift "${this.id}" has no outlet at any level, so loads wait at its inlets for good; give it output (or call setOutput)`);
        continue;
      }
      const t = this.arrived.get(l) ?? sim.time;
      if (t < since) {
        since = t;
        pick = inl;
      }
    }
    if (!pick) {
      this.busy.set(sim.time, false);
      return;
    }
    if (!this.atLevel(pick.level)) {
      this.fetchLoad(pick.loads[0] as Load, pick);
      this.moveTo(pick.level);
      return;
    }
    this.board(pick);
  }

  /** The record of fetching `load`; one begun for another load that it turned from is given up. */
  private fetchLoad(load: Load, inl: LiftInlet): Activity | undefined {
    if (this.fetching && this.fetching.load !== load.id) {
      this.fetching.ended = this.sim.time;
      this.fetching.dropped = true;
      this.fetching = undefined;
    }
    return (this.fetching ??= this.begin(load, inl));
  }

  /** Take loads from `inl` one by one while they leave at the same level. */
  private board(inl: LiftInlet): void {
    const sim = this.sim;
    const load = inl.loads[0];
    if (!load) {
      this.kick();
      return;
    }
    const to = this.levelOf(load, inl.level);
    if (to === null) {
      // Nowhere to go: leave it; the carriage serves the other levels.
      this.busy.set(sim.time, false);
      return;
    }
    const lead = this.carried[0];
    if (lead && lead.to !== to) {
      this.kick();
      return;
    }
    this.phase = 'transfer';
    this.busy.set(sim.time, true);
    const act = this.fetchLoad(load, inl);
    if (act) act.reached = sim.time;
    sim.schedule(this.transferTime, () => {
      this.fetching = undefined;
      if (act) {
        act.lifted = sim.time;
        act.to = this.outputs[to]?.id;
      }
      inl.loads.shift();
      this.arrived.delete(load);
      load.holder = this;
      load.log(sim.time, this.id, 'enter');
      this.carried.push({ load, to, act });
      this.phase = 'idle';
      const room = this.carried.length < this.carriageLoads, bw = this.opts.boardingWait;
      if (room && inl.loads.length) this.board(inl);
      else if (room && bw) {
        // The carriage stays taken ("transfer") while it waits.
        this.phase = 'transfer';
        this.waitAt = inl;
        this.waitEnd = sim.schedule(bw, () => {
          this.waitAt = null;
          this.phase = 'idle';
          this.kick();
        });
      } else this.kick();
    });
  }

  step(): void {
    if (this.phase === 'idle') this.kick();
  }

  // ------------------------------------------------------------ poses

  poseOf(load: Load, out: Pose): Pose {
    const i = this.carried.findIndex((c) => c.load === load);
    const lx = ((i < 0 ? 0 : i) - (this.carriageLoads - 1) / 2) * this.pitch;
    return toWorld(this.frame, lx, this.carriageY() - this.frame.origin.y, 0, out);
  }

  /** A waiting load: in line before the carriage, on the inlet's level (local −x). */
  queuePose(inl: LiftInlet, load: Load, out: Pose): Pose {
    const i = Math.max(0, inl.loads.indexOf(load));
    const lx = -((this.carriageLoads * this.pitch) / 2 + 0.1 + (i + 0.5) * this.pitch);
    return toWorld(this.frame, lx, (this.levels[inl.level] as number) - this.frame.origin.y, 0, out);
  }
}
