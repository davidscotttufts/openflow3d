import { type DecisionContext, decisionContext } from '../policy.js';
import type { BusySource, FailableParts, FlowNode, Load, LoadSize } from '../load.js';
import { type Pose, pose } from '../math.js';
import type { Path } from '../path.js';
import type { Simulation } from '../simulation.js';
import { assertId, assertInteger, assertNode, assertOneOf, assertPair, assertPositive, assertType, checkPolicy, warnUnknownKeys } from './check.js';

/** Closest carriers may be, centre to centre, in metres: closer ones would overlap. */
const MIN_CARRIER_PITCH = 0.3;

/**
 * The sorter decision a policy can take over: which chute a load goes to (a
 * chute node id), null for none (the reject chute takes it, if there is one),
 * or undefined for the built-in rule (the chute nearest the load's destination).
 */
export interface SorterPolicy {
  chute?(obs: { sorter: LoopSorter; load: Load; chutes: string[] }, ctx: DecisionContext): string | null | undefined;
}

export interface LoopSorterOptions {
  id: string;
  /** Decisions to replace (docs/policies.md). */
  policy?: SorterPolicy;
  /** The closed loop the carriers run on (its end should meet its start). */
  path: Path;
  /**
   * Number of carriers (trays or cross-belt cells), evenly spaced. Default:
   * one per `pitch` metres. They must be at least 0.3 m
   * apart, or they would overlap.
   */
  carriers?: number;
  /** Carrier pitch in metres when `carriers` is not given. Default 1.0. */
  pitch?: number;
  /** Loop speed in m/s. Default 2.0. */
  speed?: number;
  /** How carriers look and discharge. Default "tilt-tray". */
  style?: 'tilt-tray' | 'cross-belt';
  /** Laps a load may make before it goes to the reject chute (if there is one). Default 3. */
  maxLaps?: number;
}

export interface InductOptions {
  id: string;
  /** Distance along the loop where loads are put onto carriers, in metres. */
  at: number;
  /** Loads that can wait at the induct. Default 1. */
  capacity?: number;
  /**
   * Where waiting loads stand, as an [x, z] offset in metres from the induct
   * point, e.g. at the end of the feed conveyor beside the loop. Further loads
   * queue on, away from the loop. Default: on the loop, queued back along it,
   * where passing loaded carriers go through them.
   */
  place?: [dx: number, dz: number];
}

export interface ChuteOptions {
  /** Distance along the loop where the chute takes loads off, in metres. */
  at: number;
  /** Where discharged loads go (usually a short track leading away). */
  node: FlowNode;
  /** Loads that make `maxLaps` laps, or can't reach their destination, go here. */
  reject?: boolean;
}

interface Carrier {
  load: Load | null;
  /** Chute this load is meant for, chosen at induction. */
  target: Chute | null;
  laps: number;
  inductAt: number;
}

interface Chute {
  at: number;
  node: FlowNode;
  reject: boolean;
}

const EPS = 1e-9;

/**
 * A closed-loop sorter (tilt-tray or cross-belt): evenly spaced carriers run
 * round a loop at constant speed. Loads wait at an induct until an empty
 * carrier passes, ride to the chute that leads to their destination, and are
 * discharged if that chute has room; otherwise they go round again. After
 * `maxLaps` laps, or if no chute reaches their destination, they go to the
 * reject chute. A sorter without a reject chute keeps such a load at its
 * induct until a chute can take it (counted once in `<id>.noChute`), so it
 * doesn't ride the loop for ever; a load already on the loop whose chute
 * fails goes round until it is repaired.
 *
 * Inducts are separate nodes (`addInduct`), so conveyors can lead into them.
 * Counters: `<id>.inducted`, `<id>.sorted`, `<id>.recirculated` (a load passing its full chute
 * that will pass it again; not its last pass before the reject chute), `<id>.rejected`.
 * Utilisation is the share of carriers that are loaded.
 */
/** How far apart, in metres, a sorter loop's end may be from its start. */
const LOOP_GAP = 0.05;

/**
 * Carriers ride round and round: a path that doesn't end where it starts would make them jump the gap.
 * Returns how far apart its ends are (for a message), or null when it closes. The scenario validator uses it too.
 */
export function openLoop(path: Path): string | null {
  const a0 = path.pointAt(0, { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 });
  const a1 = path.pointAt(path.length, { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 });
  const gap = Math.hypot(a1.x - a0.x, a1.y - a0.y, a1.z - a0.z);
  return gap <= LOOP_GAP ? null : `ends ${gap.toFixed(2)} m from where it starts (at most ${LOOP_GAP} m)`;
}

export class LoopSorter implements FlowNode, BusySource, FailableParts {
  readonly id: string;
  readonly path: Path;
  readonly style: 'tilt-tray' | 'cross-belt';
  readonly carrierCount: number;
  readonly pitch: number;
  speed: number;
  readonly maxLaps: number;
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
  /** Distance of carrier 0 along the loop. */
  private offset = 0;
  private readonly carriers: Carrier[];
  private readonly chutes: Chute[] = [];
  private readonly inductList: SorterInduct[] = [];
  private busy = 0;
  /** Loads counted in `<id>.noChute` (once each). */
  private readonly noChute = new WeakSet<Load>();
  private readonly chuteDown = new Set<number>();

  /** The policy in use, if any (`LoopSorterOptions.policy`). */
  readonly policy: SorterPolicy | null;
  private ctx: DecisionContext | null = null;

  constructor(
    readonly sim: Simulation,
    opts: LoopSorterOptions,
  ) {
    this.id = assertId('LoopSorter', opts);
    warnUnknownKeys((m) => sim.warn(m), `LoopSorter "${opts.id}"`, opts, ['id', 'policy', 'path', 'carriers', 'pitch', 'speed', 'style', 'maxLaps']);
    assertPositive(opts.id, 'speed', opts.speed);
    assertPositive(opts.id, 'pitch', opts.pitch);
    assertInteger(opts.id, 'carriers', opts.carriers);
    if (opts.maxLaps !== undefined && opts.maxLaps !== Infinity) assertInteger(opts.id, 'maxLaps', opts.maxLaps);
    if (!opts.path || typeof opts.path.pointAt !== 'function') throw new TypeError(`"${opts.id}": path is required (the closed loop, a Path)`);
    if (!(opts.path.length > 0)) throw new Error(`"${opts.id}": the loop path has no length`);
    const open = openLoop(opts.path);
    if (open) throw new Error(`"${opts.id}": the loop path must be closed, but it ${open}`);
    assertOneOf(opts.id, 'style', opts.style, ['tilt-tray', 'cross-belt'] as const);
    const count = opts.carriers ?? Math.floor(opts.path.length / (opts.pitch ?? 1));
    if (count >= 1 && opts.path.length / count < MIN_CARRIER_PITCH - 1e-9)
      throw new Error(`"${opts.id}": ${count} carriers on a ${opts.path.length.toFixed(1)} m loop are ${((opts.path.length / count) * 100).toFixed(1)} cm apart; they need at least ${MIN_CARRIER_PITCH} m (at most ${Math.floor(opts.path.length / MIN_CARRIER_PITCH + 1e-9)} carriers)`);
    this.policy = checkPolicy((m) => sim.warn(m), `LoopSorter "${opts.id}"`, opts.id, opts.policy, ['chute']);
    this.path = opts.path;
    this.style = opts.style ?? 'tilt-tray';
    this.speed = opts.speed ?? 2;
    this.maxLaps = opts.maxLaps ?? 3;
    const len = this.path.length;
    this.carrierCount = Math.max(1, opts.carriers ?? Math.floor(len / (opts.pitch ?? 1)));
    this.pitch = len / this.carrierCount;
    this.carriers = Array.from({ length: this.carrierCount }, () => ({ load: null, target: null, laps: 0, inductAt: 0 }));
    sim.add(this);
  }

  get length(): number {
    return this.path.length;
  }

  /** Add an induct point; returns the node that conveyors lead into. */
  addInduct(opts: InductOptions): FlowNode {
    assertId(`LoopSorter "${this.id}" induct`, opts);
    warnUnknownKeys((m) => this.sim.warn(m), `LoopSorter "${this.id}" induct "${opts.id}"`, opts, ['id', 'at', 'capacity', 'place']);
    this.checkAt(opts.at, 'induct');
    assertInteger(opts.id, 'capacity', opts.capacity);
    assertPair(opts.id, 'place', opts.place, 'dx, dz');
    const induct = new SorterInduct(this, opts);
    this.inductList.push(induct);
    this.sim.add(induct);
    return induct;
  }

  /** Add a discharge chute. Returns this sorter for chaining. */
  addChute(opts: ChuteOptions): this {
    warnUnknownKeys((m) => this.sim.warn(m), `LoopSorter "${this.id}" chute at ${opts.at} m`, opts, ['at', 'node', 'reject']);
    this.checkAt(opts.at, 'chute');
    assertNode(this.id, `chute at ${opts.at} m: node`, opts.node);
    assertType(this.id, `chute at ${opts.at} m: reject`, opts.reject, 'boolean');
    this.chutes.push({ at: opts.at, node: opts.node, reject: !!opts.reject });
    this.sim.invalidateRoutes();
    return this;
  }

  private checkAt(at: number, what: string): void {
    if (!(typeof at === 'number' && at >= 0 && at < this.length)) throw new Error(`${this.id}: ${what} position ${at} is outside the loop (0–${this.length.toFixed(1)} m)`);
    // Two inducts or chutes in one place would hand loads on and off the same carrier spot.
    const len = this.length;
    const near = (b: number) => {
      const d = Math.abs(at - b) % len;
      return Math.min(d, len - d) < MIN_CARRIER_PITCH;
    };
    if (this.chutes.some((c) => near(c.at)) || this.inductList.some((i) => near(i.at))) this.sim.warn(`"${this.id}": the ${what} at ${at} m is within ${MIN_CARRIER_PITCH} m of another chute or induct`);
  }

  get inducts(): readonly FlowNode[] {
    return this.inductList;
  }

  /** Chute positions and nodes, in the order they were added. */
  get chuteList(): readonly { at: number; node: FlowNode; reject: boolean }[] {
    return this.chutes;
  }

  outlets(): readonly FlowNode[] {
    return this.chutes.map((c) => c.node);
  }

  /** Loads enter through inducts only. */
  canAccept(_load: LoadSize): boolean {
    return false;
  }

  accept(_load: Load): void {
    throw new Error(`${this.id}: loads enter a sorter through an induct`);
  }

  /** Distance of carrier `i` along the loop. */
  carrierAt(i: number): number {
    return (this.offset + i * this.pitch) % this.length;
  }

  /** World pose of carrier `i`. */
  carrierPose(i: number, out: Pose = pose()): Pose {
    return this.path.pointAt(this.carrierAt(i), out);
  }

  /** The load on carrier `i`, if any. */
  carrierLoad(i: number): Load | null {
    return this.carriers[i]?.load ?? null;
  }

  poseOf(load: Load, out: Pose): Pose {
    const i = this.carriers.findIndex((c) => c.load === load);
    return this.carrierPose(Math.max(0, i), out);
  }

  /** Share of carriers loaded right now. */
  get fill(): number {
    let n = 0;
    for (const c of this.carriers) if (c.load) n++;
    return n / this.carrierCount;
  }

  *busyTimes(): Iterable<[string, number]> {
    yield [this.id, this.busy];
  }

  checkPart(part: string, index: number): string | null {
    if (part !== 'chute') return `"${this.id}" parts are chute/<index>`;
    return index >= 0 && index < this.chutes.length ? null : `"${this.id}" has chutes 0–${this.chutes.length - 1}`;
  }

  /** A failed chute takes no loads; they go round until it is repaired or reach their lap limit. */
  setPartDown(_part: string, index: number, down: boolean): void {
    if (down) this.chuteDown.add(index);
    else this.chuteDown.delete(index);
  }

  /** Indices of carriers that pass distance `p` while carrier 0 moves from `from` by `adv`. */
  private *passing(p: number, from: number, adv: number): Generator<number> {
    const len = this.length;
    let d = (((p - from) % len) + len) % len;
    // A carrier a hair past p (by rounding) is on p: it wasn't counted last step (r ≥ adv − EPS), so count it now.
    if (d > len - EPS) d -= len;
    const top = Math.floor((d + EPS) / this.pitch);
    // Carrier k is at from + k·pitch; it passes p if −EPS ≤ (p − its position) mod len < adv − EPS.
    for (let k = top; k >= 0; k--) {
      const r = d - k * this.pitch;
      if (r >= adv - EPS) break;
      if (r >= -EPS) yield k;
    }
    // Wrap-around: carriers behind carrier 0.
    for (let k = this.carrierCount - 1; k > top; k--) {
      const r = d + len - k * this.pitch;
      if (r >= adv - EPS) break;
      if (r >= -EPS) yield k;
    }
  }

  private chooseChute(load: Load): Chute | null {
    if (this.policy?.chute) {
      const open = this.chutes.filter((c, i) => !c.reject && !this.chuteDown.has(i));
      const pick = this.policy.chute({ sorter: this, load, chutes: open.map((c) => c.node.id) }, this.ctx ?? (this.ctx = decisionContext(this.sim, this.id, 'chute')));
      if (pick !== undefined) {
        if (pick === null) return null;
        const c = open.find((x) => x.node.id === pick);
        if (!c) throw new Error(`${this.id}: policy chose chute "${pick}", which isn't open`);
        return c;
      }
    }
    const nodes = this.chutes.filter((c, i) => !c.reject && !this.chuteDown.has(i)).map((c) => c.node);
    const node = this.sim.closestTo(nodes, load.dest);
    return this.chutes.find((c) => c.node === node) ?? null;
  }

  private rejectChute(): Chute | null {
    return this.chutes.find((c, i) => c.reject && !this.chuteDown.has(i)) ?? null;
  }

  step(): void {
    const sim = this.sim;
    if (this.down) return;
    const adv = this.speed * sim.dt;
    const from = this.offset;
    let loaded = 0;

    // Discharge: each chute, the carriers passing it this step.
    for (let ci = 0; ci < this.chutes.length; ci++) {
      const chute = this.chutes[ci] as Chute;
      if (this.chuteDown.has(ci)) continue;
      for (const k of this.passing(chute.at, from, adv)) {
        const c = this.carriers[k] as Carrier;
        const load = c.load;
        if (!load) continue;
        const wanted = c.target === chute || (chute.reject && (c.target === null || c.laps >= this.maxLaps));
        if (!wanted) continue;
        if (chute.node.canAccept(load)) {
          c.load = null;
          c.target = null;
          load.log(sim.time, this.id, chute.reject ? 'rejected' : 'sorted');
          sim.metrics.mark(chute.reject ? `${this.id}.rejected` : `${this.id}.sorted`, sim.time);
          chute.node.accept(load);
        } else if (!chute.reject && (c.laps < this.maxLaps || !this.rejectChute())) {
          // Not on its last lap: it goes round again (on its last, it leaves at the reject chute).
          sim.metrics.mark(`${this.id}.recirculated`, sim.time);
        }
      }
    }

    // Laps: a load passing its induct point again has made one more lap.
    for (const induct of this.inductList) {
      for (const k of this.passing(induct.at, from, adv)) {
        const c = this.carriers[k] as Carrier;
        if (c.load && c.inductAt === induct.at) {
          c.laps++;
          // The wanted chute may be up again, or another may reach the destination now.
          if (c.laps < this.maxLaps || !this.rejectChute()) c.target = this.chooseChute(c.load);
        }
      }
    }

    // Induction: an empty carrier passing an induct takes its first waiting load.
    const hasReject = this.chutes.some((c) => c.reject);
    for (const induct of this.inductList) {
      if (!induct.waiting.length) continue;
      for (const k of this.passing(induct.at, from, adv)) {
        const c = this.carriers[k] as Carrier;
        const load = induct.waiting[0];
        if (c.load || !load) continue;
        const target = this.chooseChute(load);
        if (!target && !hasReject) {
          // No chute can take it and there is no reject chute: on the loop it would ride for
          // ever and fill the sorter. It waits at the induct (holding up the loads behind it)
          // until a chute can take it, e.g. once a failed chute is repaired.
          if (!this.noChute.has(load)) {
            this.noChute.add(load);
            sim.metrics.inc(`${this.id}.noChute`);
            load.log(sim.time, this.id, 'no-chute');
          }
          break;
        }
        induct.waiting.shift();
        c.load = load;
        c.target = target;
        c.laps = 0;
        c.inductAt = induct.at;
        load.holder = this;
        load.log(sim.time, this.id, 'inducted');
        sim.metrics.mark(`${this.id}.inducted`, sim.time);
        if (!c.target) sim.metrics.inc('route.unreachable');
      }
    }

    this.offset = (from + adv) % this.length;
    for (const c of this.carriers) if (c.load) loaded++;
    this.busy += (loaded / this.carrierCount) * sim.dt;
  }
}

/** An induct point of a loop sorter: loads wait here for an empty carrier. */
export class SorterInduct implements FlowNode {
  readonly id: string;
  readonly at: number;
  readonly capacity: number;
  readonly waiting: Load[] = [];

  constructor(
    readonly sorter: LoopSorter,
    opts: InductOptions,
  ) {
    this.id = opts.id;
    this.at = opts.at;
    this.capacity = opts.capacity ?? 1;
    this.place = opts.place ?? null;
  }

  /** Where waiting loads stand, as an offset from the induct point, or null for on the loop. */
  readonly place: readonly [number, number] | null;

  get down(): boolean {
    return this.sorter.down;
  }

  outlets(): readonly FlowNode[] {
    return [this.sorter];
  }

  canAccept(_load: LoadSize): boolean {
    return !this.sorter.down && this.waiting.length < this.capacity;
  }

  accept(load: Load): void {
    load.holder = this;
    load.log(this.sorter.sim.time, this.id, 'enter');
    this.waiting.push(load);
  }

  poseOf(load: Load, out: Pose): Pose {
    this.sorter.path.pointAt(this.at, out);
    const i = Math.max(0, this.waiting.indexOf(load));
    const pl = this.place;
    if (pl) {
      // Beside the loop, queued on away from it.
      const d = Math.hypot(pl[0], pl[1]) || 1;
      const k = 1 + (i * 0.7) / d;
      out.x += pl[0] * k;
      out.z += pl[1] * k;
      return out;
    }
    // Queue back along the loop, so waiting loads don't overlap.
    if (i > 0) {
      out.x -= Math.cos(out.yaw) * i * 0.7;
      out.z -= Math.sin(out.yaw) * i * 0.7;
    }
    return out;
  }
}
