// A unit-load stacker crane (AS/RS): one crane in one aisle, racks on both
// sides, a pickup/drop-off (P/D) station at the aisle end. The crane travels
// and lifts at once (Chebyshev travel), so a move takes the longer of the two
// axis times. Single-command cycles store or retrieve one load; a dual-command
// cycle stores one and retrieves another on the same trip. Checked against the
// Bozer–White formulas in test/equipment-extra-stacker.test.ts (docs/equipment-extra.md).
import type { BusySource, FailableParts, FlowNode, Load, LoadInit } from '../core/load.js';
import { type Frame, type Pose, type Vec3, toWorld } from '../core/math.js';
import { BusyTracker } from '../core/metrics.js';
import type { Rng } from '../core/rng.js';
import type { Simulation } from '../core/simulation.js';
import { assertFinite, assertId, assertInteger, assertNode, assertNonNegative, assertOneOf, assertPoint, assertPositive } from '../core/equipment/check.js';

/** How a stacker crane chooses where to put a load. */
export type StackerAssignment = 'random' | 'closest' | 'class';

export interface StackerCraneOptions {
  id: string;
  /** The aisle end, where the P/D station is; the aisle runs along local +x. */
  position: Vec3;
  /** Heading in radians. Default 0. */
  yaw?: number;
  /** Bays along the aisle, on each side. Default 40. */
  bays?: number;
  /** Levels. Default 10. */
  levels?: number;
  /** Metres from one bay to the next. Default 1.4. */
  bayPitch?: number;
  /** Metres from one level to the next. Default 1.5. */
  levelHeight?: number;
  /** Height of the P/D station, metres. Default 0.5. Level j is (j + ½) levels above it. */
  pdHeight?: number;
  /** Travel speed along the aisle, m/s. Default 3. */
  travelSpeed?: number;
  /** Lift speed, m/s. Default 1. */
  liftSpeed?: number;
  /** Seconds to pick up or set down one load with the forks. Default 5. */
  handlingTime?: number;
  /** Where loads go: a random open location (default), the closest open one, or by class (`data.class` "A", "B" or "C"). */
  assignment?: StackerAssignment;
  /** With `class`: the shares of locations, closest first, for classes A and B (C has the rest). Default [0.2, 0.3]. */
  classShares?: [number, number];
  /** With `class`: the shares of retrievals that ask for a class A and a class B load (C has the rest). Default [0.7, 0.2]. */
  classDemand?: [number, number];
  /** Combine a waiting store and a waiting retrieval into one dual-command cycle. Default true. */
  dual?: boolean;
  /** Seconds between retrieval requests, drawn each time; leave out for none (call `requestRetrieval`). */
  retrieveInterval?: (rng: Rng) => number;
  /** Where retrieved loads go. Without one, they leave the simulation. */
  output?: FlowNode;
  /** Loads that can wait at the P/D input. Default 2. */
  inputCapacity?: number;
  /** Retrieved loads that can wait at the P/D output. Default 2. */
  outputCapacity?: number;
}

type Phase = 'idle' | 'move' | 'pick' | 'drop';

/**
 * One crane in one aisle (experimental, `openflow3d/equipment-extra`). Loads
 * sent to it wait at the P/D input and are stored; retrieval requests take a
 * stored load (uniformly at random, or by class) to the P/D output and on to
 * `output`. Single-deep racks on both sides of the aisle, `2 × bays × levels`
 * locations.
 *
 * Statistics: `<id>.cycle.single`, `<id>.cycle.dual` (seconds from the start
 * of a cycle to the crane back at the P/D station), `<id>.wait` (retrieval
 * request to retrieved). Counters: `<id>.stored`, `<id>.retrieved`.
 */
export class StackerCrane implements FlowNode, BusySource, FailableParts {
  /** Its kind in the energy model (openflow3d/energy): "stacker". */
  readonly energyKind = 'stacker';
  readonly id: string;
  readonly frame: Frame;
  readonly bays: number;
  readonly levels: number;
  readonly bayPitch: number;
  readonly levelHeight: number;
  readonly pdHeight: number;
  readonly travelSpeed: number;
  readonly liftSpeed: number;
  readonly handlingTime: number;
  readonly assignment: StackerAssignment;
  readonly dual: boolean;
  readonly inputCapacity: number;
  readonly outputCapacity: number;
  /** A load in each location (index: (level × bays + bay) × 2 + side), or null. */
  readonly slots: (Load | null)[];
  /** Loads waiting at the P/D input, first in first. */
  readonly input: Load[] = [];
  /** Retrieved loads waiting at the P/D output. */
  readonly outputQueue: Load[] = [];
  /** The load on the forks, if any. */
  carried: Load | null = null;
  /** Retrieval requests not yet served, with the time each was made. */
  readonly requests: number[] = [];
  readonly busy: BusyTracker;
  private readonly reserved: boolean[];
  private readonly classOf: number[];
  private readonly order: number[];
  private readonly rng: Rng;
  private readonly demandRng: Rng;
  private downFlag = false;
  private phase: Phase = 'idle';
  private outReserved = 0;
  private lastStored = false;
  // The crane's move now: from (x0, y0) at t0 to (x1, y1), each axis at its own speed.
  private x0 = 0;
  private y0 = 0;
  private x1 = 0;
  private y1 = 0;
  private t0 = 0;
  /** The forks' side and reach (m, ±z) and the load of the pick or set-down under way (read by `equipmentPose`). */
  private hand: [number, Load | null] = [0, null];

  constructor(
    readonly sim: Simulation,
    private readonly opts: StackerCraneOptions,
  ) {
    this.id = assertId('StackerCrane', opts);
    assertPoint(opts.id, 'position', opts.position, true);
    assertFinite(opts.id, 'yaw', opts.yaw);
    assertInteger(opts.id, 'bays', opts.bays);
    assertInteger(opts.id, 'levels', opts.levels);
    for (const k of ['bayPitch', 'levelHeight', 'travelSpeed', 'liftSpeed'] as const) assertPositive(opts.id, k, opts[k]);
    assertNonNegative(opts.id, 'pdHeight', opts.pdHeight);
    assertNonNegative(opts.id, 'handlingTime', opts.handlingTime);
    assertOneOf(opts.id, 'assignment', opts.assignment, ['random', 'closest', 'class'] as const);
    assertInteger(opts.id, 'inputCapacity', opts.inputCapacity);
    assertInteger(opts.id, 'outputCapacity', opts.outputCapacity);
    assertNode(opts.id, 'output', opts.output, false);
    this.frame = { origin: { ...opts.position }, yaw: opts.yaw ?? 0 };
    this.bays = opts.bays ?? 40;
    this.levels = opts.levels ?? 10;
    this.bayPitch = opts.bayPitch ?? 1.4;
    this.levelHeight = opts.levelHeight ?? 1.5;
    this.pdHeight = opts.pdHeight ?? 0.5;
    this.travelSpeed = opts.travelSpeed ?? 3;
    this.liftSpeed = opts.liftSpeed ?? 1;
    this.handlingTime = opts.handlingTime ?? 5;
    this.assignment = opts.assignment ?? 'random';
    this.dual = opts.dual ?? true;
    this.inputCapacity = opts.inputCapacity ?? 2;
    this.outputCapacity = opts.outputCapacity ?? 2;
    const n = 2 * this.bays * this.levels;
    this.slots = new Array<Load | null>(n).fill(null);
    this.reserved = new Array<boolean>(n).fill(false);
    // Locations by one-way time from the P/D station, closest first (ties by index): for `closest` and the class zones.
    this.order = Array.from({ length: n }, (_, i) => i).sort((a, b) => this.oneWay(a) - this.oneWay(b) || a - b);
    const [sa, sb] = opts.classShares ?? [0.2, 0.3];
    this.classOf = new Array<number>(n);
    this.order.forEach((s, k) => (this.classOf[s] = k < sa * n ? 0 : k < (sa + sb) * n ? 1 : 2));
    this.rng = sim.rngFor(`storage:${this.id}`);
    this.demandRng = sim.rngFor(`demand:${this.id}`);
    this.busy = new BusyTracker(sim.time);
    this.x0 = this.x1 = 0;
    this.y0 = this.y1 = this.pdHeight;
    sim.add(this);
    const iv = opts.retrieveInterval;
    if (iv) {
      const next = () => sim.schedule(Math.max(1e-6, iv(this.demandRng)), () => (this.requestRetrieval(), next()));
      next();
    }
  }

  // ------------------------------------------------------------ geometry

  /** Local x of a bay's centre: (bay + ½) bays from the P/D station. */
  bayX(bay: number): number {
    return (bay + 0.5) * this.bayPitch;
  }

  /** Local y of a level: (level + ½) levels above the P/D station. */
  levelY(level: number): number {
    return this.pdHeight + (level + 0.5) * this.levelHeight;
  }

  /** Bay, level and side (0 left, 1 right) of a location. */
  where(slot: number): { bay: number; level: number; side: number } {
    const side = slot % 2;
    const k = (slot - side) / 2;
    return { bay: k % this.bays, level: Math.floor(k / this.bays), side };
  }

  /** Seconds to travel between two points of the aisle: the longer of the two axis times. */
  travel(xa: number, ya: number, xb: number, yb: number): number {
    return Math.max(Math.abs(xb - xa) / this.travelSpeed, Math.abs(yb - ya) / this.liftSpeed);
  }

  private oneWay(slot: number): number {
    const w = this.where(slot);
    return this.travel(0, this.pdHeight, this.bayX(w.bay), this.levelY(w.level));
  }

  /**
   * The rack shape of the Bozer–White model: T, the longer of the full-length
   * and full-height travel times, and b ≤ 1, the shorter over the longer.
   */
  rackShape(): { T: number; b: number } {
    const th = (this.bays * this.bayPitch) / this.travelSpeed;
    const tv = (this.levels * this.levelHeight) / this.liftSpeed;
    const T = Math.max(th, tv);
    return { T, b: Math.min(th, tv) / T };
  }

  /** Where the carriage is now, in the crane's frame: x along the aisle, y up. */
  carriage(now = this.sim.time): { x: number; y: number } {
    const dt = Math.max(0, now - this.t0);
    const ax = (from: number, to: number, v: number) => from + Math.sign(to - from) * Math.min(Math.abs(to - from), v * dt);
    return { x: ax(this.x0, this.x1, this.travelSpeed), y: ax(this.y0, this.y1, this.liftSpeed) };
  }

  /** Locations in use or reserved. */
  get occupied(): number {
    let n = 0;
    for (let i = 0; i < this.slots.length; i++) if (this.slots[i] || this.reserved[i]) n++;
    return n;
  }

  /** Stored loads. */
  get stored(): number {
    let n = 0;
    for (const s of this.slots) if (s) n++;
    return n;
  }

  get slotCount(): number {
    return this.slots.length;
  }

  /** Where loads are taken on, in the crane's frame [x, z]: the P/D input (for the "connected" sanity check). */
  readonly inputPoint: [number, number] = [-1.2, -0.7];
  /** Where retrieved loads are handed on, [x, z]: the P/D output. */
  readonly outputPoint: [number, number] = [-1.2, 0.7];

  /** Retrieval requests waiting, and those served (for the "requests waiting" sanity check). */
  backlog(): { what: string; count: number; served: number } {
    return { what: 'retrieval requests', count: this.requests.length, served: this.sim.metrics.count(`${this.id}.retrieved`) };
  }

  // ------------------------------------------------------------ flow

  /**
   * True while failed: the crane finishes its cycle and then waits. Setting it
   * directly works like `failures(sim).set(id, ...)` for routing.
   */
  get down(): boolean {
    return this.downFlag;
  }
  set down(v: boolean) {
    if (v === this.downFlag) return;
    this.downFlag = v;
    this.sim.invalidateRoutes();
    if (!v) this.dispatch();
  }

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

  canAccept(): boolean {
    return !this.downFlag && this.input.length < this.inputCapacity && this.occupied + this.input.length < this.slots.length;
  }

  accept(load: Load): void {
    load.holder = this;
    load.log(this.sim.time, this.id, 'enter');
    this.input.push(load);
    this.dispatch();
  }

  /** Ask for one stored load (any, or by class with `assignment: 'class'`). */
  requestRetrieval(): void {
    this.requests.push(this.sim.time);
    this.dispatch();
  }

  /** Put `count` loads in random open locations at once (initial stock; in their class's zone with `assignment: 'class'`), made by `make(i)`. */
  fill(count: number, make: (i: number) => LoadInit = () => ({})): Load[] {
    const out: Load[] = [];
    for (let i = 0; i < count; i++) {
      const load = this.sim.createLoad({ kind: 'pallet', length: 1.2, width: 0.8, height: 1, ...make(i) }, this.id);
      const s = this.chooseSlot(load, this.assignment === 'class' ? 'class' : 'random');
      if (s < 0) {
        this.sim.removeLoad(load);
        this.sim.warn(`"${this.id}": fill(${count}) asks for more loads than its ${this.slots.length} locations`);
        break;
      }
      this.slots[s] = load;
      load.holder = this;
      load.log(this.sim.time, this.id, 'stored');
      out.push(load);
    }
    return out;
  }

  poseOf(load: Load, out: Pose): Pose {
    const qi = this.input.indexOf(load);
    if (qi >= 0) return toWorld(this.frame, -1.2 - qi * 1.4, this.pdHeight, -0.7, out);
    const qo = this.outputQueue.indexOf(load);
    if (qo >= 0) return toWorld(this.frame, -1.2 - qo * 1.4, this.pdHeight, 0.7, out);
    if (load === this.carried) {
      const c = this.carriage();
      return toWorld(this.frame, c.x, c.y, 0, out);
    }
    const s = this.slots.indexOf(load);
    if (s >= 0) {
      const w = this.where(s);
      return toWorld(this.frame, this.bayX(w.bay), this.levelY(w.level), (w.side ? 1 : -1) * 1.25, out);
    }
    return toWorld(this.frame, 0, this.pdHeight, 0, out);
  }

  busyTimes(now: number): Iterable<[string, number]> {
    return [[`${this.id}/crane/0`, this.busy.busyTime(now)]];
  }

  /** Utilisation of the crane: the share of time in a cycle. */
  utilisation(now = this.sim.time): number {
    return this.busy.utilisation(now);
  }

  checkPart(part: string, index: number): string | null {
    return part === 'crane' && index === 0 ? null : `"${this.id}" has one part, crane/0`;
  }

  setPartDown(_part: string, _index: number, down: boolean): void {
    this.down = down;
  }

  step(): void {
    // Hand retrieved loads on as soon as the next node takes them.
    while (this.outputQueue.length) {
      const load = this.outputQueue[0]!;
      const next = this.opts.output;
      if (next) {
        if (!next.canAccept(load)) break;
        this.outputQueue.shift();
        next.accept(load);
      } else {
        this.outputQueue.shift();
        this.sim.removeLoad(load);
      }
      this.dispatch();
    }
  }

  // ------------------------------------------------------------ the crane

  private freeSlots(): number[] {
    const free: number[] = [];
    for (let i = 0; i < this.slots.length; i++) if (!this.slots[i] && !this.reserved[i]) free.push(i);
    return free;
  }

  private chooseSlot(load: Load, how: StackerAssignment = this.assignment): number {
    if (how === 'closest') {
      for (const s of this.order) if (!this.slots[s] && !this.reserved[s]) return s;
      return -1;
    }
    let free = this.freeSlots();
    if (!free.length) return -1;
    if (how === 'class') {
      const want = classIndex(load);
      // Its own zone, else the next one out, else any.
      for (let c = want; c < 3; c++) {
        const zone = free.filter((s) => this.classOf[s] === c);
        if (zone.length) {
          free = zone;
          break;
        }
      }
    }
    return this.rng.pick(free);
  }

  private chooseRetrieval(): number {
    const full: number[] = [];
    for (let i = 0; i < this.slots.length; i++) if (this.slots[i] && !this.reserved[i]) full.push(i);
    if (!full.length) return -1;
    if (this.assignment === 'class') {
      const [da, db] = this.opts.classDemand ?? [0.7, 0.2];
      const u = this.rng.next();
      const want = u < da ? 0 : u < da + db ? 1 : 2;
      const of = full.filter((s) => classIndex(this.slots[s]!) === want);
      if (of.length) return this.rng.pick(of);
    }
    return this.rng.pick(full);
  }

  private dispatch(): void {
    if (this.phase !== 'idle' || this.downFlag) return;
    const canStore = this.input.length > 0 && this.freeSlots().length > 0;
    const canRetrieve = this.requests.length > 0 && this.outputQueue.length + this.outReserved < this.outputCapacity && this.slots.some((l, i) => l && !this.reserved[i]);
    if (!canStore && !canRetrieve) return;
    const start = this.sim.time;
    this.busy.set(start, true);
    const pdX = 0;
    const pdY = this.pdHeight;
    const steps: (() => number)[] = [];
    const goTo = (x: number, y: number) => steps.push(() => this.moveTo(x, y));
    let store = -1;
    let fetch = -1;
    if (canStore) {
      const load = this.input[0]!;
      store = this.chooseSlot(load);
      this.reserved[store] = true;
    }
    // Without dual cycles, stores and retrievals that both wait take turns.
    if (canStore && canRetrieve && !this.dual && this.lastStored) {
      this.reserved[store] = false;
      store = -1;
    }
    if (canRetrieve && (store < 0 || this.dual)) {
      fetch = this.chooseRetrieval();
      this.reserved[fetch] = true;
      this.outReserved++;
    }
    const isDual = store >= 0 && fetch >= 0;
    this.lastStored = store >= 0;
    if (store >= 0) {
      steps.push(() => this.pickInput());
      const w = this.where(store);
      goTo(this.bayX(w.bay), this.levelY(w.level));
      steps.push(() => this.dropAt(store));
    }
    if (fetch >= 0) {
      const w = this.where(fetch);
      goTo(this.bayX(w.bay), this.levelY(w.level));
      steps.push(() => this.pickAt(fetch));
    }
    goTo(pdX, pdY);
    if (fetch >= 0) steps.push(() => this.dropOutput());
    const run = () => {
      const s = steps.shift();
      if (!s) {
        const took = this.sim.time - start;
        this.sim.metrics.stat(`${this.id}.cycle.${isDual ? 'dual' : 'single'}`).add(took);
        this.phase = 'idle';
        this.busy.set(this.sim.time, false);
        this.dispatch();
        return;
      }
      this.sim.schedule(s(), run);
    };
    run();
  }

  private moveTo(x: number, y: number): number {
    const c = this.carriage();
    this.phase = 'move';
    this.x0 = c.x;
    this.y0 = c.y;
    this.x1 = x;
    this.y1 = y;
    this.t0 = this.sim.time;
    return this.travel(c.x, c.y, x, y);
  }

  private hold(): void {
    // Stand still where the last move ended.
    const c = this.carriage();
    this.x0 = this.x1 = c.x;
    this.y0 = this.y1 = c.y;
    this.t0 = this.sim.time;
  }

  private pickInput(): number {
    this.hold();
    this.phase = 'pick';
    const load = this.input.shift()!;
    this.carried = load;
    this.hand = [-0.7, load];
    return this.handlingTime;
  }

  private dropAt(slot: number): number {
    this.hold();
    this.phase = 'drop';
    const load = this.carried!;
    this.hand = [this.where(slot).side ? 1.25 : -1.25, load];
    // The load is in its place once the forks are back: count it from now.
    this.sim.schedule(this.handlingTime, () => {
      this.reserved[slot] = false;
      this.sim.metrics.inc(`${this.id}.stored`);
      load.log(this.sim.time, this.id, 'stored');
    });
    this.carried = null;
    this.slots[slot] = load;
    return this.handlingTime;
  }

  private pickAt(slot: number): number {
    this.hold();
    this.phase = 'pick';
    const load = this.slots[slot]!;
    this.hand = [this.where(slot).side ? 1.25 : -1.25, load];
    this.slots[slot] = null;
    this.reserved[slot] = false;
    this.carried = load;
    return this.handlingTime;
  }

  private dropOutput(): number {
    this.hold();
    this.phase = 'drop';
    const load = this.carried!;
    this.hand = [0.7, load];
    this.sim.schedule(this.handlingTime, () => {
      this.carried = null;
      this.outReserved--;
      this.outputQueue.push(load);
      const asked = this.requests.shift();
      if (asked !== undefined) this.sim.metrics.stat(`${this.id}.wait`).add(this.sim.time - asked);
      this.sim.metrics.inc(`${this.id}.retrieved`);
      load.log(this.sim.time, this.id, 'retrieved');
    });
    return this.handlingTime;
  }
}

/** 0, 1 or 2 for a load's `data.class` "A", "B" or anything else. */
function classIndex(load: Load): number {
  const c = load.data.class;
  return c === 'A' ? 0 : c === 'B' ? 1 : 2;
}

/**
 * The Bozer–White expected cycle times of a unit-load AS/RS with a continuous
 * rack, randomised storage and the P/D station at the lower corner (Bozer and
 * White 1984): single command T(1 + b²/3) + 2h, dual command
 * (T/30)(40 + 15b² − b³) + 4h, where T is the longer of the full-length and
 * full-height travel times, b ≤ 1 the shorter over the longer, and h the
 * time to pick up or set down a load.
 */
export function bozerWhite(T: number, b: number, handlingTime: number): { single: number; dual: number } {
  return { single: T * (1 + (b * b) / 3) + 2 * handlingTime, dual: (T / 30) * (40 + 15 * b * b - b * b * b) + 4 * handlingTime };
}
