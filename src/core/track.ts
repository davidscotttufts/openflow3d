import { type Obb, box, newObb, obbOf, obbOverlap } from './collide/shapes.js';
import type { Load, FlowNode, LoadSize } from './load.js';
import { type Pose, pose } from './math.js';
import type { Path } from './path.js';
import { assertOneOf, warnUnknownKeys } from './equipment/check.js';
import type { Simulation } from './simulation.js';

/**
 * What a load does when the exit it wants is full:
 * - "wait": stop at the end of the track until that exit can take it (accumulate).
 * - "recirculate": take another exit that still leads to its destination, if one
 *   can take it now (for example, go round a loop and try again).
 */
export type BlockedPolicy = 'wait' | 'recirculate';

/** Custom exit choice for a track: return one of its exits, or null to keep the load waiting (anything else throws). */
export type Router = (load: Load, track: Track, sim: Simulation) => FlowNode | null;

export interface TrackOptions {
  id: string;
  path: Path;
  /** Conveyor speed in m/s. Default 0.8. */
  speed?: number;
  /** Minimum clear gap between consecutive loads, in metres. Default 0.05. */
  spacing?: number;
  /** Behaviour when the preferred exit is full. Default "wait". */
  policy?: BlockedPolicy;
  /** Conveyor width in metres, for display. Default 0.56. */
  width?: number;
  /** Optional custom routing for this track's exits. */
  router?: Router;
  /** How it looks: rollers or a belt. Default "roller". */
  style?: 'roller' | 'belt';
  /**
   * How a raised conveyor is held up, for display: floor legs (skipped or
   * moved where they would hit equipment below), hangers from the ceiling,
   * or nothing. Default "legs".
   */
  supports?: 'legs' | 'hangers' | 'none';
}

const EPS = 1e-9;

/**
 * A conveyor segment. Loads move along its path at the conveyor speed, queue
 * behind each other without overlapping, and leave from the end into one of
 * its exits (other tracks or equipment).
 */
export class Track implements FlowNode {
  readonly id: string;
  readonly path: Path;
  speed: number;
  spacing: number;
  policy: BlockedPolicy;
  router: Router | undefined;
  /** Conveyor width in metres, for display. */
  width: number;
  /** How it looks. */
  readonly style: 'roller' | 'belt';
  /** How a raised conveyor is held up, for display. */
  readonly supports: 'legs' | 'hangers' | 'none';
  /** Loads on the track, front (furthest along) first. */
  readonly loads: Load[] = [];
  /** Downstream nodes, in priority order. The first exit is the default route. */
  readonly exits: FlowNode[] = [];
  /** Tracks that lead into this one (filled in by `connect`). */
  readonly feeders: Track[] = [];
  /** True if the front load reached the end but could not leave during the last step. */
  blocked = false;
  /** When false, nothing on this track moves (a stopped or failed conveyor). */
  running = true;
  private downFlag = false;
  /**
   * True while failed: stopped, and routing sends loads around it. Setting it directly works like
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

  constructor(
    readonly sim: Simulation,
    opts: TrackOptions,
  ) {
    if (!opts || typeof opts.id !== 'string' || !opts.id) throw new TypeError(`Track: id must be a non-empty string, got ${JSON.stringify(opts?.id)}`);
    if (!opts.path || typeof (opts.path as Partial<Path>).pointAt !== 'function') throw new TypeError(`Track "${opts.id}": path is required (a Path, e.g. Path.line(a, b))`);
    assertOneOf(opts.id, 'policy', opts.policy, ['wait', 'recirculate'] as const);
    assertOneOf(opts.id, 'style', opts.style, ['roller', 'belt'] as const);
    assertOneOf(opts.id, 'supports', opts.supports, ['legs', 'hangers', 'none'] as const);
    if (opts.router !== undefined && typeof opts.router !== 'function') throw new TypeError(`Track "${opts.id}": router must be a function`);
    warnUnknownKeys((m) => sim.warn(m), `Track "${opts.id}"`, opts, ['id', 'path', 'speed', 'spacing', 'policy', 'width', 'router', 'style', 'supports']);
    this.id = opts.id;
    this.path = opts.path;
    this.speed = opts.speed ?? 0.8;
    this.spacing = opts.spacing ?? 0.05;
    this.policy = opts.policy ?? 'wait';
    this.width = opts.width ?? 0.56;
    // Speed 0 is a stopped conveyor (allowed); spacing 0 packs loads nose to tail.
    for (const k of ['speed', 'spacing'] as const) {
      const v = this[k];
      if (!(Number.isFinite(v) && v >= 0)) throw new Error(`Track "${opts.id}": ${k} must be a finite number ≥ 0, got ${v}`);
    }
    if (!(Number.isFinite(this.width) && this.width > 0)) throw new Error(`Track "${opts.id}": width must be a positive finite number, got ${this.width}`);
    this.style = opts.style ?? 'roller';
    this.supports = opts.supports ?? 'legs';
    this.router = opts.router;
    sim.add(this);
  }

  get length(): number {
    return this.path.length;
  }

  /** Add downstream exits. Returns this track for chaining. */
  connect(...nodes: FlowNode[]): this {
    nodes.forEach((n, i) => {
      if (!n || typeof n.canAccept !== 'function' || typeof n.accept !== 'function') throw new TypeError(`Track "${this.id}": connect argument ${i + 1} is not a node (got ${n === undefined ? 'undefined' : String(n)}); was it created yet?`);
    });
    for (const n of nodes) {
      this.exits.push(n);
      if (n instanceof Track && !n.feeders.includes(this)) n.feeders.push(this);
    }
    // Junction clearances and merge zones depend on the neighbours.
    for (const e of this.exits) {
      if (!(e instanceof Track)) continue;
      e.clearCache.clear();
      for (const f of e.feeders) f.entryCache.clear();
    }
    this.sim.invalidateRoutes();
    return this;
  }

  /**
   * True when there is room at the start for the whole load: it enters with
   * its centre at the start and must be able to move fully onto this track,
   * so it never stands across a junction.
   */
  canAccept(load: LoadSize): boolean {
    if (this.down) return false;
    const last = this.loads[this.loads.length - 1];
    if (!last) return true;
    const room = last.s - last.length / 2 - this.spacing - load.length / 2;
    return room >= Math.max(load.length / 2, this.junctionClear(load)) - EPS;
  }

  private readonly clearCache = new Map<string, number>();

  /**
   * How far along this track a load of this size must get before it is
   * clear of the junction at its start: of the other tracks leaving the same
   * feeder (a divert), and of the ends of the other tracks leading in (a
   * merge). 0 for a plain continuation. Worked out once per load size.
   */
  junctionClear(load: LoadSize): number {
    const L = load.length;
    const W = (load as Partial<Load>).width ?? L;
    const H = (load as Partial<Load>).height ?? 0.3;
    const key = `${L}|${W}|${H}`;
    const hit = this.clearCache.get(key);
    if (hit !== undefined) return hit;
    const probe = { length: L, width: W, height: H } as Load;
    // Where other loads pass near the start: along sibling exits, and the last stretch of other feeders.
    const refs: Obb[] = [];
    const p = pose();
    const step = 0.1;
    for (const f of this.feeders) {
      for (const sib of f.exits) {
        if (sib === this || !(sib instanceof Track)) continue;
        for (let u = 0; u <= Math.min(sib.length, L + 0.5); u += step) refs.push(loadBox(probe, sib.path.pointAt(u, p), newObb()));
      }
    }
    for (const f of this.feeders) {
      // The feeder's own end, for every feeder but one: a load ahead never waits there for itself.
      if (this.feeders.length < 2) break;
      for (let u = 0; u <= Math.min(f.length, L + 0.5); u += step) refs.push(loadBox(probe, f.path.pointAt(f.length - u, p), newObb()));
    }
    let clear = 0;
    if (refs.length) {
      const mine = newObb();
      const max = Math.min(this.path.length, 5);
      for (clear = 0; clear < max; clear += 0.05) {
        loadBox(probe, this.path.pointAt(clear, p), mine);
        // A feeder's end touches this track's start; only count overlaps beyond the load's own half length.
        if (!refs.some((r) => obbOverlap(mine, r))) break;
      }
    }
    this.clearCache.set(key, clear);
    return clear;
  }

  /**
   * How far the front load may go: it stops short of the end while a load on
   * the exit it will take (or one still standing across the start of any
   * other exit, as at a divert) is in the way, so loads never overlap at a
   * junction.
   */
  private frontLimit(front: Load): number {
    const len = this.path.length;
    let limit = len;
    const next = this.nextFor(front);
    for (const e of this.exits) {
      if (!(e instanceof Track)) continue;
      const last = e.loads[e.loads.length - 1];
      if (!last) continue;
      const back = last.s - last.length / 2;
      if (e === next || back < 0) limit = Math.min(limit, len + back - this.spacing - front.length / 2);
    }
    return limit;
  }

  /**
   * True when `load`, placed at `at`, is clear in 3D of the loads at the
   * start of this track's exits. Catches what spacing along one belt can't,
   * such as corners at a right-angle junction. (Approaches to a merge take
   * turns through `mayEnter`.)
   */
  private clearAt(load: Load, at: Pose, from?: Pose): boolean {
    loadBox(load, at, _mine);
    if (from) loadBox(load, from, _was);
    // A load already touching another may move on as long as it hits nothing new: no deadlocks.
    const blocks = (o: Load, on: Track) => hits(o, on, _mine) && !(from && hits(o, on, _was));
    for (const e of this.exits) {
      if (!(e instanceof Track)) continue;
      for (let i = e.loads.length - 1; i >= 0; i--) {
        const o = e.loads[i] as Load;
        if (o.s - o.length / 2 > 3) break;
        if (o !== load && blocks(o, e)) return false;
      }
    }
    return true;
  }

  private readonly entryCache = new Map<string, number>();

  /**
   * Where, along this track, a load of this size starts to cross the path of
   * another track leading into `exit` (a merge whose approaches overlap),
   * assuming the loads on the other approaches are `other`-sized (default:
   * the same size as `load`). Infinity when the approaches never meet before
   * the junction.
   */
  mergeEntry(exit: Track, load: LoadSize, other: LoadSize = load): number {
    const L = load.length;
    const W = (load as Partial<Load>).width ?? L;
    const H = (load as Partial<Load>).height ?? 0.3;
    const oL = other.length;
    const oW = (other as Partial<Load>).width ?? oL;
    const oH = (other as Partial<Load>).height ?? 0.3;
    const key = `${exit.id}|${L}|${W}|${H}|${oL}|${oW}|${oH}`;
    const hit = this.entryCache.get(key);
    if (hit !== undefined) return hit;
    const probe = { length: L, width: W, height: H } as Load;
    const oProbe = { length: oL, width: oW, height: oH } as Load;
    const refs: Obb[] = [];
    const p = pose();
    for (const g of exit.feeders) {
      if (g === this) continue;
      for (let u = 0; u <= Math.min(g.length, 3); u += 0.1) refs.push(loadBox(oProbe, g.path.pointAt(g.length - u, p), newObb()));
    }
    // Where a load from another approach lands, turned along the exit.
    if (refs.length) for (let u = 0; u <= Math.min(exit.length, oL / 2 + 0.1); u += 0.1) refs.push(loadBox(oProbe, exit.path.pointAt(u, p), newObb()));
    let entry = Infinity;
    if (refs.length) {
      const mine = newObb();
      for (let s = Math.max(0, this.length - 3); s <= this.length + 1e-9; s += 0.05) {
        if (refs.some((r) => obbOverlap(loadBox(probe, this.path.pointAt(Math.min(s, this.length), p), mine), r))) {
          entry = Math.max(0, s - 0.05);
          break;
        }
      }
    }
    this.entryCache.set(key, entry);
    return entry;
  }

  /**
   * True while a load on this track is past its merge entry for `exit` (it
   * holds the merge). With `against`, entries are worked out for meeting a
   * load of that size, so a big load on one approach and a small one on the
   * other keep clear of each other.
   */
  holdsMerge(exit: Track, against?: LoadSize): boolean {
    for (const o of this.loads) if (o.s > this.mergeEntry(exit, o, against ?? o)) return true;
    return false;
  }

  /**
   * May `load` move from s to `target`? Not into a merge zone another
   * approach holds. Entries are worked out per pair of load sizes, so a
   * small load keeps clear of a big one on the other approach (and the
   * other way round).
   */
  private mayEnter(load: Load, target: number): boolean {
    for (const e of this.exits) {
      if (!(e instanceof Track) || e.feeders.length < 2) continue;
      for (const g of e.feeders) {
        if (g === this) continue;
        for (const o of g.loads) {
          if (!(o.s > g.mergeEntry(e, o, load))) continue;
          const entry = this.mergeEntry(e, load, o);
          if (load.s <= entry && target > entry) return false;
        }
      }
    }
    return true;
  }

  /**
   * May the load behind the front one move to `target`? Not into where the
   * front load will stand once it has turned onto its exit: a load wider
   * than it is long, or turned at an angle, sticks out further back then.
   */
  private clearOfTurn(front: Load, load: Load, target: number): boolean {
    const next = this.nextFor(front);
    if (!(next instanceof Track)) return true;
    const end = this.path.pointAt(this.path.length, _at);
    const land = next.path.pointAt(0, _from);
    // Same heading at the junction: the front load lands where it stands, ahead of this one.
    if (Math.abs(angleDiff(end.yaw, land.yaw)) < 1e-6 && Math.abs(end.pitch - land.pitch) < 1e-6) return true;
    loadBox(front, land, _other);
    if (!obbOverlap(loadBox(load, this.path.pointAt(target, _at), _mine), _other)) return true;
    // Already overlapping where it is (a very short track): it may move as long as it was in the way anyway.
    return obbOverlap(loadBox(load, this.path.pointAt(load.s, _at), _was), _other);
  }

  /** The exit `load` will take, worked out without side effects; null if a custom router decides. */
  private nextFor(load: Load): FlowNode | null {
    const exits = this.exits;
    if (!exits.length || this.router) return null;
    if (exits.length === 1) return exits[0] as FlowNode;
    if (!load.dest) return exits.find((e) => !e.down) ?? null;
    const dist = this.sim.distancesTo(load.dest);
    let best: FlowNode | null = null;
    let bestD = Infinity;
    for (const e of exits) {
      const d = dist.get(e);
      if (!e.down && d !== undefined && d < bestD) {
        best = e;
        bestD = d;
      }
    }
    return best;
  }

  accept(load: Load): void {
    load.holder = this;
    load.s = 0;
    load.movedStep = this.sim.stepCount;
    this.loads.push(load);
    load.log(this.sim.time, this.id, 'enter');
  }

  /**
   * Put a load on the track at distance `s` (its centre, metres from the start),
   * for example to start a run from observed positions; a distance outside
   * the track is clamped to it. Throws if it would overlap a load already
   * there, or if `s` is not a finite number.
   */
  place(load: Load, s: number): void {
    if (!(typeof s === 'number' && Number.isFinite(s))) throw new RangeError(`${this.id}: place needs a finite distance along the track in metres, got ${s}`);
    const len = this.path.length;
    const at = Math.min(Math.max(s, 0), len);
    for (const other of this.loads)
      if (Math.abs(other.s - at) < (other.length + load.length) / 2 - 1e-9) throw new Error(`${this.id}: a load at ${at.toFixed(2)} m would overlap load ${other.id} at ${other.s.toFixed(2)} m`);
    load.holder = this;
    load.s = at;
    load.movedStep = this.sim.stepCount;
    // Front (largest s) first, as the track keeps them.
    let i = 0;
    while (i < this.loads.length && (this.loads[i] as Load).s > at) i++;
    this.loads.splice(i, 0, load);
    load.log(this.sim.time, this.id, 'enter');
  }

  /** Remove a specific load from this track (for example, a manual removal). */
  remove(load: Load): boolean {
    const i = this.loads.indexOf(load);
    if (i < 0) return false;
    this.loads.splice(i, 1);
    if (load.holder === this) load.holder = null;
    return true;
  }

  poseOf(load: Load, out: Pose): Pose {
    return this.path.pointAt(load.s, out);
  }

  /** Advance every load by one simulation step, then hand finished loads on. */
  step(): void {
    const loads = this.loads;
    if (!loads.length) {
      this.blocked = false;
      return;
    }
    const sim = this.sim;
    const step = sim.stepCount;
    const len = this.path.length;
    if (!this.running) return;
    {
      const advance = this.speed * sim.dt;
      for (let i = 0; i < loads.length; i++) {
        const load = loads[i] as Load;
        if (load.movedStep === step) continue;
        load.movedStep = step;
        let limit = len;
        // Near the end, the front load also keeps clear of loads on its exits.
        if (i === 0) {
          if (load.s + advance > len - load.length - this.spacing - 1.5) limit = this.frontLimit(load);
        } else {
          const ahead = loads[i - 1] as Load;
          limit = ahead.s - ahead.length / 2 - this.spacing - load.length / 2;
        }
        const target = Math.min(load.s + advance, limit);
        if (target <= load.s) continue;
        // Within 3 m of the end: into a merge zone only when no other approach holds it, and
        // only where the load is clear in 3D of the loads at the start of the exits.
        const near = target + load.length / 2 > len - 3 && this.exits.length > 0;
        if (!near) {
          load.s = target;
          continue;
        }
        if (i === 1 && !this.clearOfTurn(loads[0] as Load, load, target)) continue;
        if (this.mayEnter(load, target) && this.clearAt(load, this.path.pointAt(target, _at), this.path.pointAt(load.s, _from))) load.s = target;
      }
    }
    this.blocked = false;
    while (loads.length) {
      const front = loads[0] as Load;
      if (front.s < len - EPS) break;
      const next = sim.route(this, front);
      if (!next || !next.canAccept(front) || (next instanceof Track && !this.clearAt(front, next.path.pointAt(0, _at), this.path.pointAt(front.s, _from)))) {
        this.blocked = true;
        break;
      }
      loads.shift();
      next.accept(front);
    }
  }
}

const _at = pose();
const _from = pose();
const _was = newObb();
const _mine = newObb();
const _other = newObb();
const _box = box(1, 1, 1);
const _p = pose();

/** A load's box at a pose, shrunk 5 mm on every side so loads that only touch don't count. */
function loadBox(load: Load, at: Pose, out: Obb): Obb {
  _box.length = Math.max(0.001, load.length - 0.01);
  _box.width = Math.max(0.001, load.width - 0.01);
  _box.height = Math.max(0.001, load.height - 0.01);
  return obbOf(_box, { x: at.x, y: at.y + 0.005, z: at.z, yaw: at.yaw, pitch: at.pitch }, out);
}

function angleDiff(a: number, b: number): number {
  const d = (a - b) % (2 * Math.PI);
  return d > Math.PI ? d - 2 * Math.PI : d < -Math.PI ? d + 2 * Math.PI : d;
}

function hits(other: Load, on: Track, mine: Obb): boolean {
  return obbOverlap(mine, loadBox(other, on.path.pointAt(other.s, _p), _other));
}
