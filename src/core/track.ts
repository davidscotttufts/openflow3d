import { type Obb, box, newObb, obbOf, obbOverlap } from './collide/shapes.js';
import type { Load, FlowNode, LoadSize } from './load.js';
import { type Pose, type Vec3, pose } from './math.js';
import type { Path } from './path.js';
import { assertFinite, assertNonNegative, assertOneOf, assertPositive, assertType, warnUnknownKeys } from './equipment/check.js';
import type { Simulation } from './simulation.js';
import type { Station } from './equipment/station.js';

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
  /**
   * For a track that several tracks lead into (a merge): who goes first when
   * loads on two approaches wait to cross at the same time. "alternate"
   * (default): the approaches take turns, in proportion to their
   * `mergeWeight`. "first-come" (the default in 1.0-rc.8 and earlier): the
   * approach whose load got there first, which keeps the merge while its loads
   * keep coming, so on a saturated merge another approach can wait for long.
   * "priority": the approach with the higher `mergePriority` goes first (ties:
   * first come).
   */
  mergePolicy?: MergePolicy;
  /** This track's share of turns where it leads into an "alternate" merge: a finite number above 0. Default 1. */
  mergeWeight?: number;
  /** This track's rank where it leads into a "priority" merge; higher goes first. A finite number. Default 0. */
  mergePriority?: number;
  /**
   * As a merge: an extra clear gap (m) kept around loads in its merge zone, so a
   * load waiting on one approach stops this much further short of a load on
   * another (or of one landing on this track). For loads drawn turning as they
   * come in, whose corners swing beyond their box: a 0.6 × 0.4 m tote turning
   * on the spot reaches 0.06 m past its length. A number from 0 to 1. Default 0
   * (results as before).
   */
  mergeClearance?: number;
  /**
   * As a merge: count the swept footprint of a load turning into it, not
   * only its box. Each load in the merge zone is kept clear as a square as
   * wide as its diagonal (a 0.6 × 0.4 m tote: 0.72 m each way), so a load
   * waiting on one approach stops (diagonal − length) / 2 further short of a
   * load on another; `mergeClearance` adds to that. Changes timing (gaps a
   * merge accepts). Default false (results as before).
   */
  mergeSweep?: boolean;
  /**
   * The end of this track is a right-angle transfer with a stopper: each load
   * stops there and, once its exit can take it, is lifted and turned for this
   * many seconds, then leaves (at 90°, onto its exit). The next load waits
   * behind it. A number of seconds, 0 or more (the scenario format: up to
   * 600). Changes timing. Default: none (loads run straight on).
   */
  transferTime?: number;
  /**
   * With a transfer (`transferTime`): braking into the stopper and speeding up
   * out of it, in m/s². Each load loses speed / (2 × transferAccel) seconds
   * braking (this track's speed) and as much again speeding up (its exit's
   * speed) against running straight through. Setting it alone makes a stop
   * with no turn time. A number above 0, at most 50. Default: none (loads stop and start at once).
   */
  transferAccel?: number;
  /**
   * Timed roll-off at this track's end: a load takes this many seconds to
   * move from here onto the next node (a track, a station, any equipment),
   * starting once that node can take it. Both are occupied meanwhile: the
   * load holds this track's end (the next load waits behind it) and its room
   * on the next node, which no other track hands a load into until it is over
   * (a station starts work then). Each load pays it, also again round a loop;
   * if the next node can't take the load after all (it broke down), the
   * hand-over starts again once it can. "length": the time its length takes at the slower of this
   * track's and the next track's speeds (this track's speed for equipment).
   * Seconds, 0 or more (the scenario format: up to 600), or "length". Adds
   * to a transfer's time. Changes timing. Default: none (hand-overs take no time).
   */
  handoverTime?: number | 'length';
  /**
   * Keep `spacing` as a real clear gap where loads queue on a bend (an arc or
   * a corner): a load stops the extra distance its corners need to clear the
   * load ahead. Default `SimulationOptions.curveSpacing` (true); false spaces
   * loads by distance along the path only, so on a bend they overlap by a few centimetres.
   */
  curveSpacing?: boolean;
}

/** How a merge chooses between approaches whose loads wait to cross at the same time (see `TrackOptions.mergePolicy`). */
export type MergePolicy = 'first-come' | 'alternate' | 'priority';

const EPS = 1e-9;
const DEG_RAD = Math.PI / 180;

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
  /** How this track, as a merge, chooses between approaches waiting at the same time (`TrackOptions.mergePolicy`). */
  mergePolicy: MergePolicy;
  /** Share of turns at an "alternate" merge this track leads into (`TrackOptions.mergeWeight`). */
  mergeWeight: number;
  /** Rank at a "priority" merge this track leads into (`TrackOptions.mergePriority`). */
  mergePriority: number;
  /** As a merge: the extra clear gap kept around loads in its merge zone (`TrackOptions.mergeClearance`). */
  readonly mergeClearance: number;
  /** Whether queueing loads keep their gap on bends (`TrackOptions.curveSpacing`). */
  curveSpacing: boolean;
  /** As a merge: whether loads in its zone are kept clear by their swept footprint (`TrackOptions.mergeSweep`). */
  readonly mergeSweep: boolean;
  /** Seconds a load stops at this track's end to be transferred at a right angle; 0: none (`TrackOptions.transferTime`). */
  readonly transferTime: number;
  /** Braking and speeding up at the transfer, m/s²; 0: at once (`TrackOptions.transferAccel`). */
  readonly transferAccel: number;
  /** Seconds a load takes to roll off this track's end onto the next node, "length", or 0: none (`TrackOptions.handoverTime`). */
  readonly handoverTime: number | 'length';
  /** The load standing at the end for a transfer or a hand-over, and when it may leave (only with one of those). */
  declare private xfer: Load | undefined;
  declare private xferAt: number;
  /** The node `xfer` is being handed to, whose room is held for it meanwhile. */
  declare private xferTo: FlowNode | undefined;
  /**
   * As a merge: how far back (m) from the junction its approaches must take turns, and the largest
   * load (length, width, height) seen on them so far, which that distance is worked out for.
   */
  private mergeWin = MERGE_REACH;
  private readonly zoneDims = [0, 0, 0];
  /** "alternate" merges: each approach's finish tag (weighted fair queueing), and the tag of the last one served. */
  private readonly mergeTags = new Map<Track, number>();
  private mergeClock = 0;
  /** Loads on the track, front (furthest along) first. */
  readonly loads: Load[] = [];
  /** Downstream nodes, in priority order. The first exit is the default route. */
  readonly exits: FlowNode[] = [];
  /** Tracks that lead into this one (filled in by `connect`). */
  readonly feeders: Track[] = [];
  /** True if the front load reached the end but could not leave during the last step. */
  blocked = false;
  /** The front load last counted in `<id>.divertBlocked`, so a load held for many steps counts once. */
  private divertHeld: Load | null = null;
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
    warnUnknownKeys((m) => sim.warn(m), `Track "${opts.id}"`, opts, ['id', 'path', 'speed', 'spacing', 'policy', 'width', 'router', 'style', 'supports', 'mergePolicy', 'mergeWeight', 'mergePriority', 'mergeClearance', 'curveSpacing', 'mergeSweep', 'transferTime', 'transferAccel', 'handoverTime']);
    assertOneOf(opts.id, 'mergePolicy', opts.mergePolicy, ['first-come', 'alternate', 'priority'] as const);
    assertPositive(opts.id, 'mergeWeight', opts.mergeWeight);
    assertFinite(opts.id, 'mergePriority', opts.mergePriority);
    this.mergePolicy = opts.mergePolicy ?? 'alternate';
    this.mergeWeight = opts.mergeWeight ?? 1;
    this.mergePriority = opts.mergePriority ?? 0;
    if (opts.mergeClearance !== undefined && !(typeof opts.mergeClearance === 'number' && opts.mergeClearance >= 0 && opts.mergeClearance <= 1)) throw new Error(`Track "${opts.id}": mergeClearance must be a number from 0 to 1, got ${opts.mergeClearance}`);
    this.mergeClearance = opts.mergeClearance ?? 0;
    assertType(opts.id, 'mergeSweep', opts.mergeSweep, 'boolean');
    assertNonNegative(opts.id, 'transferTime', opts.transferTime);
    assertPositive(opts.id, 'transferAccel', opts.transferAccel);
    if (opts.handoverTime !== 'length') assertNonNegative(opts.id, 'handoverTime', opts.handoverTime);
    this.mergeSweep = !!opts.mergeSweep;
    this.transferTime = opts.transferTime ?? 0;
    this.transferAccel = opts.transferAccel ?? 0;
    this.handoverTime = opts.handoverTime ?? 0;
    if (opts.curveSpacing !== undefined && typeof opts.curveSpacing !== 'boolean') throw new TypeError(`Track "${opts.id}": curveSpacing must be true or false, got ${JSON.stringify(opts.curveSpacing)}`);
    this.curveSpacing = opts.curveSpacing ?? sim.curveSpacing;
    this.id = opts.id;
    this.path = opts.path;
    this.bendCells = this.path.points.length < 3 ? 0 : Math.ceil(this.path.length / BEND_CELL) + 2;
    this.speed = opts.speed ?? 0.8;
    this.spacing = opts.spacing ?? 0.05;
    this.policy = opts.policy ?? 'wait';
    this.width = opts.width ?? 0.56;
    // Speed 0 is a stopped conveyor (allowed); spacing 0 packs loads nose to tail.
    for (const k of ['speed', 'spacing'] as const) {
      const v = this[k];
      if (!(Number.isFinite(v) && v >= 0)) throw new Error(`Track "${opts.id}": ${k} must be a finite number ≥ 0, got ${v}`);
    }
    if (this.spacing > 100) throw new RangeError(`Track "${opts.id}": spacing must be at most 100 m, got ${this.spacing}`);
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
      if (n instanceof Track) {
        const turn = this.turnInto(n);
        if (turn > 150 + 1e-6) this.sim.warn(`Track "${this.id}" joins "${n.id}" at a ${Math.round(turn)}° turn, running back over it: loads can touch. To fix the layout, make "${this.id}" meet "${n.id}" at 150° or less: end it with an arc, or join it further along from the side`);
      }
      this.exits.push(n);
      if (n instanceof Track && !n.feeders.includes(this)) {
        const cross = beltCrossesExit(this, n);
        if (cross !== null) this.overWarned.add(n);
        if (cross !== null)
          this.sim.warn(`Track "${this.id}" runs over the belt of its exit "${n.id}" ${cross.toFixed(1)} m before it joins, so loads on "${n.id}" will run into its loads. To fix the layout, bring "${this.id}" in from the side of "${n.id}" or from behind its start`);
        for (const g of n.feeders) {
          // Where n is a loop leading back into itself, its start is the junction: only the other belt is checked against it.
          const o = this === n ? g : g === n ? this : null;
          const back = g === this ? null : o ? beltsOverlapEarly(o, n) : beltsOverlapEarly(this, g) ?? beltsOverlapEarly(g, this);
          if (back === null) continue;
          const need = Math.ceil((2 * Math.asin(Math.min(1, (this.width + g.width) / 2 / (2 * MERGE_REACH))) * 180) / Math.PI);
          this.sim.warn(
            `Tracks "${g.id}" and "${this.id}" both lead into "${n.id}", but their belts overlap ${back.toFixed(1)} m before it, so their loads will touch. To fix the layout, spread them so the belts only meet in the last ${MERGE_REACH} m (about ${need}° apart), or join one into the other first`,
          );
        }
        // Belts one merge further away (feeders of a feeder of n, and other feeders of n's exits) may cross too.
        const near = [...n.feeders.flatMap((g) => (g === n ? [] : g.feeders)), ...n.exits.flatMap((e) => (e instanceof Track && e !== n ? e.feeders : []))];
        for (const h of new Set(near)) {
          if (h === this || h === n) continue;
          const back = beltsOverlapEarly(this, h) ?? beltsOverlapEarly(h, this);
          if (back !== null) this.sim.warn(`The belts of tracks "${h.id}" and "${this.id}" overlap, so their loads will touch. To fix the layout, move one clear of the other`);
        }
        n.feeders.push(this);
      }
    }
    this.warnEndOnStart();
    // Junction clearances and merge zones depend on the neighbours.
    for (const e of this.exits) {
      if (!(e instanceof Track)) continue;
      e.clearCache.clear();
      e.mergeWin = MERGE_REACH;
      e.zoneDims.fill(0);
      for (const f of e.feeders) f.entryCache.clear();
    }
    this.sim.invalidateRoutes();
    return this;
  }

  /**
   * True when there is room at the start for the load, which enters with its
   * centre there. At a plain start (fed by a source, or by one track with no
   * other exit) loads follow each other at their length plus the spacing. At a
   * merge, a divert or an equipment output the load must also be able to move
   * fully onto this track, so it never stands across a junction or in the
   * equipment's next load. Where only belts and sources lead in, that room may
   * still be opening up, except in a loop: it is enough that the load would come to rest clear
   * of the junction with every load here queued to the end (`queueRoom`).
   */
  canAccept(load: LoadSize): boolean {
    if (this.down || this.startHeld(load)) return false;
    const last = this.loads[this.loads.length - 1];
    if (!last) return true;
    const room = last.s - last.length / 2 - this.spacing - load.length / 2 - this.bendGap(last, load);
    if (room < -EPS) return false;
    if (this.plainStart()) return true;
    const clear = Math.max(load.length / 2, this.junctionClear(load));
    return room >= clear - EPS || (this.beltFed() && this.running && this.speed > 0 && this.queueRoom(load) >= clear - EPS);
  }

  /**
   * How far past this track's start `load` would come to rest if every load
   * here ran on and queued at the end: room that will open up even if nothing
   * leaves. With `then`: how far that load would, coming after `load`.
   * It counts as if this track runs, also while it stands still.
   */
  private queueRoom(load: LoadSize, then?: LoadSize): number {
    const more = then ? [load, then] : [load];
    const front = (this.loads[0] ?? more.shift()) as Load;
    // Where the front load may have to wait: short of a merge it leads into, or of a load just on the next belt.
    let at = this.path.length;
    for (const e of this.exits) {
      if (!(e instanceof Track)) at = Math.min(at, this.path.length - front.length);
      else at = Math.min(at, this.path.length - front.length - this.spacing, e.feeders.length > 1 ? this.firstEntry(e, front) : Infinity);
    }
    // A load already further on than that stays where it is.
    let pos = Math.max(front.s ?? 0, at);
    let ahead = front;
    const here = Math.max(this.loads.length, 1);
    for (let i = 1; i < here + more.length; i++) {
      const b = (i < here ? this.loads[i] : more[i - here]) as Load;
      _ahead.s = pos;
      _ahead.length = ahead.length;
      _ahead.width = ahead.width;
      _ahead.height = ahead.height;
      pos -= ahead.length / 2 + this.spacing + b.length / 2 + this.bendGap(_ahead as Load, b);
      ahead = b as Load;
    }
    return pos;
  }

  /**
   * For a `Source` that outputs here: false while the front load of a track
   * leading in reaches to within the spacing of where `load` would stand at
   * this track's start (it would be placed inside or against that load), or
   * while a load that went the other way at a divert there still touches it.
   */
  private feedersClear(load: LoadSize): boolean {
    loadBox(load as Load, this.path.pointAt(0, _at), _mine);
    for (const f of this.feeders) {
      const o = f.loads[0];
      if (o && o.s + o.length / 2 + f.spacing + load.length / 2 > f.path.length + EPS) return false;
      for (const sib of f.exits) if (sib !== this && sib instanceof Track) for (const q of sib.loads) if (q.s - q.length / 2 < 3 && hits(q, sib, _mine)) return false;
    }
    return true;
  }

  /** Set by a `Source` that outputs here. */
  private sourceFed = false;
  private plain = false;
  /** The simulation's route cache when `plain` was worked out: a new one means the graph changed. */
  private plainAt: unknown = null;

  /** Nothing else stands or crosses at this track's start: only sources lead in, or one track whose only exit this is. */
  private plainStart(): boolean {
    if (this.plainAt !== this.sim['routeCache']) {
      this.plainAt = this.sim['routeCache'];
      const f = this.feeders;
      this.belts = f.length > 0 || this.sourceFed;
      // Equipment holds its next load at the start.
      if (this.belts) for (const n of this.sim.nodes) if (!(n instanceof Track) && ((n as { output?: unknown }).output === this || n.outlets?.().includes(this))) this.belts = false;
      this.plain = this.belts && (f.length ? f.length === 1 && (f[0] as Track).exits.length === 1 : this.sourceFed);
      if (this.belts && !this.plain && this.loop().length) this.belts = false;
    }
    return this.plain;
  }

  private belts = false;

  private loopAt: unknown = null;
  private loopTracks: readonly Track[] = [];

  /** The tracks of the recirculating loops this track is in (it and every track that leads to it and back); empty if none. */
  private loop(): readonly Track[] {
    if (this.loopAt !== this.sim['routeCache']) {
      this.loopAt = this.sim['routeCache'];
      const reach = (from: Track, next: (t: Track) => readonly unknown[]): Set<Track> => {
        const seen = new Set<Track>();
        const todo: Track[] = [from];
        for (let t = todo.pop(); t; t = todo.pop())
          for (const n of next(t)) if (n instanceof Track && !seen.has(n)) (seen.add(n), todo.push(n));
        return seen;
      };
      const on = reach(this, (t) => t.exits);
      this.loopTracks = on.has(this) ? [...reach(this, (t) => t.feeders)].filter((t) => on.has(t)) : [];
    }
    return this.loopTracks;
  }

  /** Where `load` enters the merge zone of `e` against a load as big each way as any seen there: before its entry against any of them. */
  private widestEntry(e: Track, load: Load): number {
    const [length, width, height] = e.zoneDims;
    return this.zoneEntry(e, load, { length, width, height } as Load);
  }

  /** How far before this track's end its front load may have to wait for a merge it leads into. */
  private mergeZone(): number {
    let zone = 0;
    for (const e of this.exits) if (e instanceof Track && e.feeders.length > 1) zone = Math.max(zone, e.mergeWin + 0.05);
    return zone;
  }

  /**
   * May `load`, from a track outside the loop that `e` is in, join it there?
   * Only if the loop keeps enough free length for its loads to move. A full
   * one can stand still for good, as the loads at its exits may all be for
   * another exit than theirs. Each track takes its next load only with some
   * free length at its start, so with that much for all of them together one
   * always has it, however the loads are spread: going round changes nothing
   * in the sum. The loop is always open to its first load.
   */
  private leavesRoom(e: Track, load: Load, target: number): boolean {
    const loop = e.loop();
    let big: Load = load;
    let empty = true;
    for (const t of loop)
      for (const o of t.loads) {
        empty = false;
        if (o.length > big.length) big = o;
      }
    if (empty) return true;
    // Cheap first, as nearly always there is plenty: at least this much is free, with every front load as far back as it can wait.
    let least = -load.length - e.spacing;
    for (const t of loop) {
      if (t.curveSpacing && t.bendCells > 0) {
        least = -Infinity;
        break;
      }
      least += t.path.length - Math.max(t.mergeZone(), big.length + t.spacing) - big.length * 2 - t.spacing - t.junctionClear(big);
      for (const o of t.loads) least -= o.length + t.spacing;
      for (const f of t.feeders) if (!loop.includes(f)) for (const o of f.loads) if (f.length - o.s < t.mergeWin + 0.1) least -= o.length + t.spacing;
    }
    if (least >= 0) return true;
    // Only where it would cross into the merge: before that it may move up, and once in it has to go on.
    const entry = this.widestEntry(e, load);
    if (load.s > entry || target <= entry) return true;
    let spare = 0;
    for (const t of loop) {
      spare += (t === e ? t.queueRoom(load, big) : t.queueRoom(big)) - Math.max(big.length / 2, t.junctionClear(big));
      // Loads already let in from outside, here or at another of the loop's merges, take up room too.
      for (const f of t.feeders)
        if (!loop.includes(f)) for (const o of f.loads) if (o !== load && f.length - o.s < t.mergeWin + 0.1 && inZone(o.s, f.widestEntry(t, o)) && f.nextFor(o) === t) spare -= o.length + t.spacing;
    }
    return spare >= 0;
  }

  /**
   * Only tracks and sources lead in, so no equipment holds a load at this
   * track's start, and it isn't part of a loop: a loop filled that tightly
   * locks up sooner, as every load then waits for the one ahead.
   */
  private beltFed(): boolean {
    this.plainStart();
    return this.belts;
  }

  /** True if `load` would start inside a merge zone another approach holds against it (a short approach whose start lies in the merge). */
  private startHeld(load: LoadSize): boolean {
    for (const e of this.exits)
      if (e instanceof Track)
        for (const g of e.feeders)
          if (g !== this)
            for (const o of g.loads) if (this.zoneEntry(e, load, o, g) === 0 && inZone(o.s, g.zoneEntry(e, o, load, this))) return true;
    return false;
  }

  private readonly clearCache = new Map<string, number>();
  private readonly bendCache = new Map<string, Float32Array>();
  /** The sizes (a's, then b's) and table of the last `bendGap` lookup. */
  private readonly bendLast = { tab: null as Float32Array | null, al: 0, aw: 0, ah: 0, bl: 0, bw: 0, bh: 0 };

  /**
   * With `curveSpacing`: how much further back than on a straight a load of
   * size `b` must stop behind `a` (at `a.s`) so their boxes stay `spacing`
   * apart on a bend. Worked out once per 5 cm of track and pair of sizes.
   */
  private bendGap(a: Load, b: LoadSize): number {
    if (!this.curveSpacing || this.bendCells === 0) return 0;
    const W = (b as Partial<Load>).width ?? b.length;
    const H = (b as Partial<Load>).height ?? 0.3;
    // Nearly every call is for the same pair of sizes as the last one: skip building the key then.
    const m = this.bendLast;
    const tab = m.tab && m.al === a.length && m.aw === a.width && m.ah === a.height && m.bl === b.length && m.bw === W && m.bh === H ? m.tab : this.bendTable(a, b, W, H);
    const n = this.bendCells;
    const k = Math.floor(Math.min(Math.max(a.s, 0), this.path.length) / BEND_CELL);
    const v = tab[n + k]!;
    return v >= 0 ? v : this.bendFill(tab, k, a, b.length, W, H);
  }

  private readonly reachLast = { l: NaN, w: NaN, h: NaN, r: 0 };

  /** A load's box in bendGapAt, lengthened by the spacing: its diagonal. */
  private bendReach(x: Load): number {
    const m = this.reachLast;
    if (m.l === x.length && m.w === x.width && m.h === x.height) return m.r;
    m.l = x.length;
    m.w = x.width;
    m.h = x.height;
    return (m.r = Math.hypot(x.length + (this.spacing + 0.008), x.width + 0.01, x.height));
  }

  /** Cells in each half of a `bendCache` table; 0 for a path with no inner points (one straight piece). */
  private readonly bendCells: number;

  /** The `bendCache` table for loads of size `a` (ahead) and L × W × H (behind), made the last one looked up. */
  private bendTable(a: Load, b: LoadSize, W: number, H: number): Float32Array {
    // The gap each 5 cm cell needs (first n), and what a load must keep while the one ahead is in that cell (last n).
    const key = `${sizeKey(a)}/${sizeKey(b)}`;
    let tab = this.bendCache.get(key);
    if (!tab) this.bendCache.set(key, (tab = new Float32Array(2 * this.bendCells).fill(-1)));
    const m = this.bendLast;
    m.tab = tab;
    m.al = a.length;
    m.aw = a.width;
    m.ah = a.height;
    m.bl = b.length;
    m.bw = W;
    m.bh = H;
    return tab;
  }

  /** Work out (and keep) what a load of size L × W × H must keep behind `a` while `a` is in cell `k`. */
  private bendFill(tab: Float32Array, k: number, a: Load, L: number, W: number, H: number): number {
    const n = this.bendCells;
    const ra = Math.sqrt(a.length * a.length + a.width * a.width + a.height * a.height);
    const rb = Math.sqrt(L * L + W * W + H * H);
    // The load ahead moves on while this one waits: where a wide load swings round a bend (most of all a corner)
    // it can need more room further on. So keep the most any cell ahead needs, less how far ahead it is.
    const look = Math.ceil((2 * (ra + rb)) / BEND_CELL) + 2;
    let need = 0;
    for (let i = k; i < Math.min(n - 1, k + look); i++) {
      if (tab[i]! < 0) tab[i] = bendGapAt(this, i * BEND_CELL, a, L, W, H);
      need = Math.max(need, tab[i]! - Math.max(0, i - k - 1) * BEND_CELL);
    }
    return (tab[n + k] = need);
  }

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
    let next: FlowNode | null | undefined;
    for (const e of this.exits) {
      if (!(e instanceof Track)) continue;
      // At a merge with a clearance (mergeClearance), this load's box grows by it on every side.
      const c = e.feeders.length > 1 ? e.mergeClearance : 0;
      // With mergeSweep, it is first grown to a square as wide as its diagonal: all it can sweep turning on the spot.
      const D = e.feeders.length > 1 && e.mergeSweep ? Math.hypot(load.length, load.width) : 0;
      const grown = c > 0 || D ? ({ length: (D || load.length) + 2 * c, width: (D || load.width) + 2 * c, height: load.height } as Load) : null;
      const mine = grown ? loadBox(grown, at, _mineC) : _mine, was = grown && from ? loadBox(grown, from, _wasC) : _was;
      // A load already touching another may move on as long as it hits nothing new: no deadlocks.
      const blocks = (o: Load, on: Track) => hits(o, on, mine) && !(from && hits(o, on, was));
      // An exit this load won't take, that another track leads into too: also clear of where its loads will be
      // in a moment, as one that came from there turns away along it (it could swing into this load).
      const ahead = e.feeders.length > 1 && (next ??= this.nextFor(load)) !== e && next !== null;
      for (let i = e.loads.length - 1; i >= 0; i--) {
        const o = e.loads[i] as Load;
        if (o.s - o.length / 2 > 3) break;
        if (o === load) continue;
        if (blocks(o, e)) return false;
        if (ahead)
          for (let d = e.speed * this.sim.dt; d < LOOK; d += 0.02) {
            loadBox(o, e.path.pointAt(Math.min(o.s + d, e.path.length), _p), _other);
            if (obbOverlap(mine, _other) && !(from && obbOverlap(was, _other))) return false;
          }
      }
    }
    return true;
  }

  /**
   * May the front load move to `target` when its exit is a station? Not into a load the station
   * holds (each at its own size and position) while it can't take this one, nor into a load
   * still leaving along the station's output. As in clearAt, a load already touching one may move on.
   */
  private clearOfStation(load: Load, target: number, i: number): boolean {
    const st = this.nextFor(load) as Station | null;
    const q = (st as { infeed?: Load[] } | null)?.infeed;
    if (!st || (!q && !('slotPitch' in st)) || (i && q)) return true;
    loadBox(load, this.path.pointAt(target, _at), _mine);
    loadBox(load, this.path.pointAt(load.s, _from), _was);
    // A storage aisle: while it can't take this load, clear of the loads queued on its infeed.
    if (q) {
      if (!st.canAccept(load)) for (const o of q) if (obbOverlap(_mine, loadBox(o, st.poseOf(o, _from), _sib)) && !obbOverlap(_was, _sib)) return false;
      return true;
    }
    const out = st.output;
    const s = st as unknown as { slots: Map<Load, number>; capacity: number };
    // While it can't take this load (the `i` loads ahead of it take the free places first): clear of each load
    // it holds, at its own size and position, and of where that one will leave from.
    if (!st.canAccept(load) || s.slots.size + i >= s.capacity) {
      for (const o of s.slots.keys())
        for (const at of [st.poseOf(o, _from), out instanceof Track && out.path.pointAt(0, _at)]) if (at && obbOverlap(_mine, loadBox(o, at, _sib)) && !obbOverlap(_was, _sib)) return false;
    }
    if (!i && out instanceof Track) for (const o of out.loads) if (o.s - o.length / 2 < 3 && hits(o, out, _mine) && !hits(o, out, _was)) return false;
    return true;
  }

  private readonly entryCache = new Map<string, number>();

  /**
   * Just after a divert: may `load` move to `target` without running into a
   * load on another exit of the same feeder that is still near its start (a
   * slower spur's load whose back still hangs over this track)? As in
   * clearAt, a load already touching one may move on if it hits nothing new.
   */
  private clearOfSiblings(load: Load, target: number): boolean {
    for (const f of this.feeders)
      for (const sib of f.exits)
        if (sib !== this && sib instanceof Track)
          for (const o of sib.loads)
            if (o.s - o.length / 2 < 3 && hits(o, sib, loadBox(load, this.path.pointAt(target, _at), _sib)) && !hits(o, sib, loadBox(load, this.path.pointAt(load.s, _from), _was))) return false;
    return true;
  }

  /**
   * Just after a divert whose exits bend at once: may `load` move to `target`?
   * Not where a load further along another exit of the same feeder will still
   * swing into it as it turns (its back corner sweeps back over the
   * junction). Only the load behind waits, so two never wait for each other.
   */
  private clearOfSiblingSweep(load: Load, target: number): boolean {
    for (const f of this.feeders)
      for (const sib of f.exits) {
        if (sib === this || !(sib instanceof Track) || !(sib.bends(true) || this.bends(true))) continue;
        for (let i = sib.loads.length - 1; i >= 0; i--) {
          const o = sib.loads[i] as Load;
          if (o.s >= 5.05) break;
          // Only a load further from the junction: the one behind waits, so two never wait for each other.
          if (o.s < load.s || (o.s === load.s && o.id > load.id)) continue;
          const [from, to] = this.exitSpan(sib, load, o, target, SWEEP_PAD);
          if (!(from !== Infinity && o.s < to)) continue;
          if (hits(o, sib, loadBox(load, this.path.pointAt(load.s, _at), _mine))) continue;
          const [nf, nt] = this.exitSpan(sib, load, o, load.s);
          if (nf !== Infinity && o.s < nt) continue;
          return false;
        }
      }
    return true;
  }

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
    const c = exit.mergeClearance;
    const D = exit.mergeSweep ? Math.hypot(L, W) : 0;
    const key = `${exit.id}|${L}|${W}|${H}|${oL}|${oW}|${oH}|${c}${D ? 's' : ''}`;
    const hit = this.entryCache.get(key);
    if (hit !== undefined) return hit;
    // (with a clearance, this load's box grows by it on every side: it then meets the others that much sooner;
    // with mergeSweep it is first a square as wide as its diagonal, all it sweeps turning on the spot)
    const probe = { length: (D || L) + 2 * c, width: (D || W) + 2 * c, height: H } as Load;
    const oProbe = { length: oL, width: oW, height: oH } as Load;
    const refs: Obb[] = [];
    const p = pose();
    for (const g of exit.feeders) {
      if (g === this) continue;
      for (let u = 0; u <= Math.min(g.length, exit.mergeWin); u += 0.02) refs.push(loadBox(oProbe, g.path.pointAt(g.length - u, p), newObb()));
    }
    // Where a load from another approach lands, turned along the exit, and moves on along it (an
    // approach at more than 90° leans over the exit beyond the landing spot).
    if (refs.length) for (let u = 0; u <= Math.min(exit.length, 5); u += 0.02) refs.push(loadBox(oProbe, exit.path.pointAt(u, p), newObb()));
    let entry = Infinity;
    if (refs.length) {
      const mine = newObb();
      for (let s = Math.max(0, this.length - exit.mergeWin); s <= this.length + 1e-9; s += 0.05) {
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
   * other keep clear of each other. Where this track and another approach to
   * `exit` both lead into a second exit too, the two merge zones count as
   * one: the entry is the nearer of the two.
   */
  holdsMerge(exit: Track, against?: LoadSize): boolean {
    for (const o of this.loads) if (inZone(o.s, this.zoneEntry(exit, o, against ?? o))) return true;
    return false;
  }

  /**
   * `mergeEntry`, the nearest over `e` and every other exit of this track
   * that approach `g` (default: any other approach to `e`) also leads into.
   * Where two approaches share two exits, the merge zones overlap at the
   * fork and count as one; taken one by one, each approach could hold one
   * zone and wait for the other, for ever.
   */
  private zoneEntry(e: Track, load: LoadSize, o: LoadSize = load, g?: Track): number {
    let entry = this.mergeEntry(e, load, o);
    if (this.exits.length > 1)
      for (const x of this.exits) if (x !== e && x instanceof Track && x.feeders.some((h) => h !== this && (g ? h === g : e.feeders.includes(h)))) entry = Math.min(entry, this.mergeEntry(x, load, o));
    return entry;
  }

  /**
   * May `load` move from s to `target`? Not into a merge zone another
   * approach holds. Entries are worked out per pair of load sizes, so a
   * small load keeps clear of a big one on the other approach (and the
   * other way round).
   */
  private mayEnter(load: Load, target: number): boolean {
    const nx = this.exits.length > 1 ? this.nextFor(load) : null;
    for (const e of this.exits) {
      if (!(e instanceof Track) || e.feeders.length < 2) continue;
      let heldBy: Track | null = null;
      for (const g of e.feeders) {
        if (g === this) continue;
        for (const o of g.loads) {
          const oe = g.zoneEntry(e, o, load, this);
          const entry = this.zoneEntry(e, load, o, g);
          // A load at the start of an approach that lies wholly in the merge zone holds it too (ties: the earlier approach).
          if (!(o.s > oe || (oe === 0 && !(load.s <= 0 && entry === 0 && e.feeders.indexOf(this) < e.feeders.indexOf(g))))) continue;
          heldBy = g;
          if (load.s <= entry && target > entry) return false;
        }
      }
      // Held against by one approach: not into the way of loads on any third approach either. Otherwise
      // three approaches can each hold the merge against the next and wait for the one after, for ever.
      if (heldBy && e.feeders.length > 2) {
        for (const g of e.feeders) {
          if (g === this || g === heldBy) continue;
          for (const o of g.loads) {
            const entry = this.zoneEntry(e, load, o, g);
            if (load.s <= entry && target > entry) return false;
          }
        }
      }
      // Only the rules of the exit the load takes (another's could contradict them and lock up).
      if (nx && nx !== e) continue;
      if (e.mergePolicy !== 'first-come' && !this.winsMerge(e, load, target)) return false;
      // Joining a loop: only with room left on it.
      if (e.loop().length && !e.loop().includes(this)) {
        if (!this.leavesRoom(e, load, target)) return false;
      }
    }
    return true;
  }

  /**
   * At an "alternate" or "priority" merge: may `load`, about to cross into
   * the merge zone, go before the loads waiting at the crossing on the other
   * approaches? (Under "first-come" it always may.)
   */
  private winsMerge(e: Track, load: Load, target: number): boolean {
    if (e.granted.has(load)) return true;
    const entry = this.firstEntry(e, load);
    if (!(target > entry)) return true;
    // Already in the way of a load on another approach: it goes on, to clear the merge (yielding now could lock up).
    for (const g of e.feeders)
      if (g !== this && g.loads.some((o) => inZone(load.s, this.zoneEntry(e, load, o, g)))) return true;
    for (const g of e.feeders) {
      if (g === this) continue;
      // The next load on g to take its turn: its furthest load not let in yet.
      let w: Load | undefined;
      for (const o of g.loads)
        if (!e.granted.has(o)) {
          w = o;
          break;
        }
      if (!w) continue;
      // Waiting: within a metre of where it would cross this load's way.
      if (!(w.s >= g.zoneEntry(e, w, load, this) - Math.max(1, 2 * g.speed * this.sim.dt))) continue;
      // g can't come yet anyway (another approach holds the merge against its front load or w): no point waiting for it.
      const lead = g.loads[0] as Load;
      if (e.feeders.some((h) => h !== g && h !== this && (h.holdsMerge(e, w) || h.holdsMerge(e, lead)))) continue;
      // The exit w takes (where g also leads into another exit of this track, it may be that one).
      const wx = g.exits.length > 1 ? (g.nextFor(w) ?? e) : e;
      // Nor if w joins a loop that g leads into from outside, and has to wait for room on it: this load may be what fills it.
      if (wx instanceof Track && wx.loop().length && !wx.loop().includes(g) && !g.leavesRoom(wx, w, g.path.length + 1)) continue;
      // Nor if a load behind this one holds the merge against w: w would wait for it, and it for this load.
      if (this.loads.some((o) => o.s < load.s && o.s > this.zoneEntry(e, o, w, g))) continue;
      // Nor if w is bound for another exit we share, whose rules have w wait for this load: don't both wait.
      if (wx !== e && wx instanceof Track && wx.feeders.includes(this) && g.yieldsTo(wx, this)) continue;
      if (this.yieldsTo(e, g)) return false;
    }
    return true;
  }

  /** Where `load` first enters the merge zone of `e`: the nearest of its entries against its own size and every load now on another approach. */
  private firstEntry(e: Track, load: Load): number {
    let entry = this.zoneEntry(e, load);
    for (const g of e.feeders) {
      if (g === this) continue;
      for (const o of g.loads) entry = Math.min(entry, this.zoneEntry(e, load, o, g));
    }
    return entry;
  }

  /** True if approach `g` goes before this track at merge `e` (by `e.mergePolicy`; never under "first-come"). */
  private yieldsTo(e: Track, g: Track): boolean {
    if (e.mergePolicy === 'priority') return g.mergePriority > this.mergePriority;
    if (e.mergePolicy !== 'alternate') return false;
    const a = e.mergeTagOf(this);
    const b = e.mergeTagOf(g);
    return b < a - 1e-12 || (Math.abs(a - b) <= 1e-12 && e.feeders.indexOf(g) < e.feeders.indexOf(this));
  }

  /**
   * At an "alternate" or "priority" merge, when the merge has room: may this
   * track's front load go, or does another approach whose front load also
   * waits at the end of its track go first?
   */
  private winsHandoff(e: Track): boolean {
    if (e.mergePolicy === 'first-come' || e.feeders.length < 2) return true;
    for (const g of e.feeders) {
      if (g === this || g.down || !g.running) continue;
      const f = g.loads[0];
      // "priority": also a front load still coming up to the end (within a metre), as a gap-detecting merge does.
      const near = e.mergePolicy === 'priority' ? 1 : EPS;
      if (!f || f.s < g.path.length - near || g.nextFor(f) !== e) continue;
      if (f.s >= g.path.length - EPS && !e.canAccept(f)) continue;
      // A load of ours already in the merge zone keeps it: g's load can't come before it anyway.
      if (f.s < g.path.length - EPS && this.holdsMerge(e, f)) continue;
      if (this.yieldsTo(e, g)) return false;
    }
    return true;
  }

  /** The start tag of the approach's next turn at this "alternate" merge. */
  private mergeTagOf(f: Track): number {
    return Math.max(this.mergeTags.get(f) ?? 0, this.mergeClock);
  }

  /** Loads let into this merge's zone under "alternate" or "priority" (each takes one turn). */
  private readonly granted = new WeakSet<Load>();

  /**
   * Charge approach `f` a turn at this "alternate" merge for `load`: when it
   * crosses into the merge zone (so the next decision sees it), or at the
   * hand-over if it never had to cross one.
   */
  private chargeMerge(f: Track, load: Load): void {
    if (this.mergePolicy === 'first-come' || this.feeders.length < 2 || this.granted.has(load)) return;
    this.granted.add(load);
    if (this.mergePolicy !== 'alternate') return;
    const start = this.mergeTagOf(f);
    this.mergeTags.set(f, start + 1 / f.mergeWeight);
    this.mergeClock = start;
  }


  /**
   * May the load behind the front one move to `target`? Not into where the
   * front load will stand once it has turned onto its exit: a load wider
   * than it is long, or turned at an angle, sticks out further back then.
   */
  private clearOfTurn(front: Load, load: Load, target: number): boolean {
    // One that goes round when its way is full can take another exit at the last moment: keep clear of each.
    if (this.policy === 'recirculate' && this.exits.length > 1) {
      for (const e of this.exits) if (e instanceof Track && !this.clearOfLanding(front, e, load, target)) return false;
      return true;
    }
    // With a custom router the exit isn't known ahead (nextFor gives null): one exit is the one it takes; with more,
    // keep clear of each, as above. Skipping the check let the load behind lean over a sharp turn's landing and lock it.
    const next = this.nextFor(front) ?? (this.exits.length === 1 ? this.exits[0] : null);
    if (!next && this.router) {
      for (const e of this.exits) if (e instanceof Track && !this.clearOfLanding(front, e, load, target)) return false;
      return true;
    }
    return !(next instanceof Track) || this.clearOfLanding(front, next, load, target);
  }

  /** `clearOfTurn` for one exit. */
  private clearOfLanding(front: Load, next: Track, load: Load, target: number): boolean {
    // Turning onto the exit at more than 90°, this load can lean over the exit ahead of its start, where the front load
    // goes once it has landed: the hand-over then waits for this load (feederInTheWay), which waits behind the front one,
    // for ever. Keep out of that, by the hand-over's own test, unless it was in the way already.
    if (this.leansOver(next, load, front)) {
      const z = this.exitZone(next, load, front, target);
      if (z !== Infinity && z > 0) {
        const was = this.exitZone(next, load, front, load.s);
        if (!(was !== Infinity && was > 0)) return false;
      }
    }
    const end = this.path.pointAt(this.path.length, _at);
    const land = next.path.pointAt(0, _from);
    // Same heading at the junction: the front load lands where it stands, ahead of this one.
    if (Math.abs(angleDiff(end.yaw, land.yaw)) < 1e-6 && Math.abs(end.pitch - land.pitch) < 1e-6) return true;
    loadBox(front, land, _other);
    if (!obbOverlap(loadBox(load, this.path.pointAt(target, _at), _mine), _other)) return true;
    // Already overlapping where it is (a very short track): it may move as long as it was in the way anyway.
    return obbOverlap(loadBox(load, this.path.pointAt(load.s, _at), _was), _other);
  }

  private readonly zoneCache = new Map<string, Map<number, [number, number]>>();
  /** The exit, pad, sizes and spans of the last four `exitSpan` tables looked up (sizes unpadded, as in the key). */
  private readonly zoneLast = [0, 1, 2, 3].map(() => ({ spans: null as Map<number, [number, number]> | null, exit: '', pad: 0, L: 0, W: 0, H: 0, oL: 0, oW: 0, oH: 0 }));
  private zoneNext = 0;

  /**
   * How far along `exit` a load of size `other` first touches a load of size
   * `load` standing at `s` on this track; Infinity if it never does within
   * 5 m. 0 is the ordinary junction contact; a value above 0 means this
   * track leans over the exit ahead of its start (a feeder at more than 90°),
   * so a load moving along the exit from behind that point would run into it.
   */
  private exitZone(exit: Track, load: LoadSize, other: LoadSize, s: number): number {
    return this.exitSpan(exit, load, other, s)[0];
  }

  /**
   * The stretch [from, to] of `exit` (metres) where an `other`-sized load would touch a `load` at `s`; from is Infinity if none.
   * Where the exit turns, the back of a long load swings out, so contact can stop and start again: `to` is the last of it.
   * With `pad`, the load at `s` counts as that much bigger on every side (a safety margin against near-misses).
   */
  private exitSpan(exit: Track, load: LoadSize, other: LoadSize, s: number, pad = 0): [number, number] {
    const L = load.length + 2 * pad;
    const W = ((load as Partial<Load>).width ?? load.length) + 2 * pad;
    const H = (load as Partial<Load>).height ?? 0.3;
    const oL = other.length;
    const oW = (other as Partial<Load>).width ?? oL;
    const oH = (other as Partial<Load>).height ?? 0.3;
    // Rounded down: a load stopped at its merge entry (where contact begins) must not count as past it.
    const mm = Math.floor(s * 1000);
    // Spans by mm, for one exit, pad and pair of sizes. Calls cycle through a few of these (one per pad, say): keep the last four.
    const w = (load as Partial<Load>).width ?? load.length;
    let spans: Map<number, [number, number]> | null = null;
    for (const z of this.zoneLast)
      if (z.spans && z.exit === exit.id && z.pad === pad && z.L === load.length && z.W === w && z.H === H && z.oL === oL && z.oW === oW && z.oH === oH) {
        spans = z.spans;
        break;
      }
    if (!spans) {
      const key = `${exit.id}|${sizeKey(load)}|${pad}|${sizeKey(other)}`;
      let m = this.zoneCache.get(key);
      if (!m) this.zoneCache.set(key, (m = new Map()));
      spans = m;
      const z = this.zoneLast[this.zoneNext]!;
      this.zoneNext = (this.zoneNext + 1) & 3;
      Object.assign(z, { spans, exit: exit.id, pad, L: load.length, W: w, H, oL, oW, oH });
    }
    const hit = spans.get(mm);
    if (hit !== undefined) return hit;
    const p = pose();
    const mine = loadBox({ length: L, width: W, height: H } as Load, this.path.pointAt(mm / 1000, p), newObb());
    const probe = { length: oL, width: oW, height: oH } as Load;
    const theirs = newObb();
    let from = Infinity;
    let to = -Infinity;
    const max = Math.min(exit.length, 5);
    // The boxes can only meet where the exit's path point is within R of mine's centre (theirs sits at most 5 mm up plus half
    // its height from the point; 1 mm spare). A point moves no further than the distance along the path, so while it is
    // further away than that, skip the samples that can't come close enough.
    const R = Math.hypot(mine.h[0]!, mine.h[1]!, mine.h[2]!) + Math.hypot(oL, oW, oH) / 2 + oH / 2 + 0.006;
    const [cx, cy, cz] = mine.c as [number, number, number];
    let skip = 0;
    for (let u = 0; u <= max + 1e-9; u += 0.02) {
      if (skip > 0) {
        skip--;
        continue;
      }
      exit.path.pointAt(u, p);
      const D = Math.hypot(p.x - cx, p.y - cy, p.z - cz);
      if (D > R) {
        skip = Math.floor((D - R) / 0.02);
        continue;
      }
      if (obbOverlap(mine, loadBox(probe, p, theirs))) {
        // The samples either side: the contact starts and ends somewhere in between.
        if (from === Infinity) from = Math.max(0, u - 0.02);
        to = u + 0.02;
      }
    }
    const span: [number, number] = [from, to];
    spans.set(mm, span);
    return span;
  }

  /**
   * May `load` move to `target`? Not where it would stand in the way of a
   * load on its exit that is still behind it (a feeder at more than 90°,
   * leaning over the exit): that load would run into it.
   */
  private clearOfExitTraffic(load: Load, target: number, ahead = 0): boolean {
    const front = ahead ? (this.loads[0] as Load) : undefined;
    const next = this.nextFor(front ?? load);
    // Each load ahead on this track will land at the start of its exit and then move along it, like a load already there.
    for (let j = 0; j < ahead; j++) {
      const a = this.loads[j] as Load;
      const to = this.nextFor(a);
      if (!(to instanceof Track)) continue;
      const leans = this.leansOver(to, load, a);
      if (!leans && !to.bends(true) && !this.bends(false)) continue;
      // Anywhere along the exit (the sampled start of the contact may round down to 0), with a margin against near-misses.
      if (this.exitSpan(to, load, a, target, leans ? EXIT_PAD : BEND_PAD)[0] !== Infinity && this.exitZone(to, load, a, load.s) === Infinity) return false;
    }
    for (const e of this.exits) {
      if (!(e instanceof Track) || !e.loads.length) continue;
      const other = next !== null && e !== next;
      if (other && !e.bends(true)) continue;
      const bends = e.bends(true) || this.bends(false);
      // Back to front: exitSpan only looks along the exit's first 5 m.
      for (let i = e.loads.length - 1; i >= 0; i--) {
        const o = e.loads[i] as Load;
        if (o.s >= 5.05) break;
        const leans = !other && this.leansOver(e, load, o);
        if (!bends && !leans) continue;
        const [from, to] = this.exitSpan(e, load, o, target, leans ? EXIT_PAD : BEND_PAD);
        // Only a load not yet past.
        if (!(from !== Infinity && o.s < to)) continue;
        // Already touching it: clearAt decides.
        if (hits(o, e, loadBox(load, this.path.pointAt(load.s, _at), _mine))) continue;
        // Already in its way where it is (it got there first): moving on along its own track is no worse.
        const [nf, nt] = this.exitSpan(e, load, o, load.s);
        if (nf > 0 && nf !== Infinity && o.s < nt) continue;
        return false;
      }
    }
    return true;
  }

  /**
   * True if this track's start already lies over `exit` for these load
   * sizes (a feeder running back along its exit, joining at nearly 180°).
   * No order of moves keeps such loads apart, so the checks for an approach
   * at more than 90° are skipped there, rather than locking up (connect
   * warns about such a junction).
   */
  private liesOver(exit: Track, load: LoadSize, other: LoadSize): boolean {
    const over = this.exitSpan(exit, load, other, 0)[0] !== Infinity;
    if (over && exit !== this && !this.overWarned.has(exit)) {
      this.overWarned.add(exit);
      this.sim.warn(`Track "${this.id}" starts so close beside its exit "${exit.id}" that loads on the two can touch. To fix the layout, start "${this.id}" further from "${exit.id}", or join it at 90° or less`);
    }
    return over;
  }

  private readonly overWarned = new Set<Track>();
  /** Tracks starting where this one ends that it has warned of. */
  private readonly endWarned = new Set<Track>();

  /**
   * Around this track's junctions: a track that ends where another starts but doesn't lead into it (an infeed
   * at the point where a spur leaves) has loads waiting on the spur's first metre, and no clearance check
   * compares the two. Warn once for each such pair.
   */
  private warnEndOnStart(): void {
    const tracks = (xs: FlowNode[]) => xs.filter((x): x is Track => x instanceof Track);
    const exits = tracks(this.exits);
    const group = new Set<Track>([this, ...exits, ...exits.flatMap((e) => e.feeders), ...exits.flatMap((e) => e.feeders.flatMap((f) => tracks(f.exits)))]);
    for (const f of group)
      for (const x of group) {
        // A track not connected yet is checked when it is (a loop is built one track at a time).
        if (f === x || !f.exits.length || f.exits.includes(x) || f.endWarned.has(x)) continue;
        const a = f.path.pointAt(f.length);
        const b = x.path.pointAt(0);
        if (Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) > 0.1) continue;
        f.endWarned.add(x);
        this.sim.warn(
          `Track "${f.id}" ends where "${x.id}" starts but doesn't lead into it, so its loads waiting at the end can touch loads coming onto "${x.id}". To fix the layout, connect "${f.id}" to "${x.id}" too, or move the start of one of them`,
        );
      }
  }
  /** Whether it has warned of a load longer than itself. */
  private shortWarned = false;

  private readonly bendFlags: boolean[] = [];

  /**
   * True if this track turns within its first 5 m (`start`) or its last 3 m. Then a load on it
   * stands, or swings, at an angle to the way it goes into or out of a junction, so a load moving
   * along the exit can run into one waiting on a track leading in, even at less than 90°.
   */
  private bends(start: boolean): boolean {
    const at = (u: number) => this.path.pointAt(start ? u : this.length - u, _p).yaw;
    if (this.bendFlags[+start] === undefined) {
      const yaw = at(0);
      let bent = false;
      for (let u = 0.1; u <= Math.min(this.length, start ? 5 : 3) + 1e-9; u += 0.1) bent ||= Math.abs(angleDiff(at(u), yaw)) > 1e-6;
      this.bendFlags[+start] = bent;
    }
    return this.bendFlags[+start]!;
  }

  private readonly turnCache = new Map<Track, number>();

  /** The turn, in degrees (0 to 180), from the end of this track onto the start of `exit`. */
  private turnInto(exit: Track): number {
    let t = this.turnCache.get(exit);
    if (t === undefined) {
      const end = this.path.pointAt(this.path.length, pose());
      const start = exit.path.pointAt(0, pose());
      t = Math.abs(angleDiff(end.yaw, start.yaw)) / DEG_RAD;
      this.turnCache.set(exit, t);
    }
    return t;
  }

  /**
   * True if loads on this track can stand in the way of loads moving along
   * `exit` from behind them: the junction turns more than 90° (the track
   * leans over the exit beyond its start), and the track doesn't simply lie
   * over the exit (liesOver). False for straight-on and right-angle
   * junctions, which then cost nothing.
   */
  private leansOver(exit: Track, load: LoadSize, other: LoadSize): boolean {
    return this.turnInto(exit) > 90 + 1e-6 && !this.liesOver(exit, load, other);
  }

  /**
   * True if a load on another track leading into this one stands where
   * `load`, once on this track, would run into it (a feeder at more than
   * 90°, leaning over this track ahead of its start).
   */
  private feederInTheWay(from: Track, load: Load): boolean {
    for (const g of this.feeders) {
      for (const o of g.loads) {
        if (o === load || !g.leansOver(this, o, load)) continue;
        const z = g.exitZone(this, o, load, o.s);
        // On another approach, any contact counts; on its own track only a load the turn doesn't already keep back.
        if (z !== Infinity && (g !== from || z > 0)) return true;
      }
    }
    return false;
  }

  /** The exit `load` will take, worked out without side effects; null if a custom router decides. */
  private nextFor(load: Load): FlowNode | null {
    const exits = this.exits;
    if (!exits.length || this.router) return null;
    if (exits.length === 1) return exits[0] as FlowNode;
    // The same fallbacks as Simulation.route: the clearance checks need the exit a load really takes.
    if (!load.dest) return exits.find((e) => !e.down) ?? (exits[0] as FlowNode);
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
    // Every way to the destination down: the load takes the first exit that is up (see Simulation.route).
    return best ?? exits.find((e) => !e.down) ?? null;
  }

  /** How far before its end (m) loads on this track take part in merges and junctions (3 m, or more where a merge reaches further). */
  private reach = MERGE_REACH;

  /**
   * A load is coming onto this track: if it is bigger than any seen so far at a track this one
   * leads into, work out again how far back that merge's approaches can touch, and warn where
   * loads this big reach over the exit beyond the merge.
   */
  private noteSize(load: Load): void {
    for (const e of this.exits) {
      if (!(e instanceof Track)) continue;
      const d = e.zoneDims;
      const dims = [load.length, load.width, load.height];
      if (dims.every((v, i) => v <= d[i]!)) continue;
      dims.forEach((v, i) => (d[i] = Math.max(d[i]!, v)));
      const probe = { length: d[0], width: d[1], height: d[2] } as Load;
      const R = Math.hypot(...d);
      const ex = boxesAlong(e, probe, e.length);
      const lines = e.feeders.map((f) => boxesAlong(f, probe, f.length, true));
      // A merge: from the far end of each approach towards the junction, the first place a load on it can touch one
      // on another approach or in the exit's first 5 m. The merge zone must reach that far back (3 m at least).
      let win = 0;
      if (lines[1]) {
        win = MERGE_REACH;
        lines.forEach((mine, i) => {
          for (let j = mine.length - 1; j >= 0 && (j + 1) * 0.05 > win; j--) {
            const near = (o: Sample) => meet(mine[j]!, o);
            if (ex.some((o) => o[0] <= 5 && near(o)) || lines.some((other, k) => k !== i && other.some(near))) {
              win = (j + 1) * 0.05;
              break;
            }
          }
        });
      }
      e.mergeWin = Math.max(e.mergeWin, win);
      lines.forEach((mine, i) => {
        const f = e.feeders[i]!;
        f.entryCache.clear();
        f.reach = Math.max(f.reach, win);
        // A track leading back into itself is a loop, not a merge of two belts.
        if (f === e || f.overWarned.has(e)) return;
        // Where a load on f touches one on e that neither the merge nor the junction keeps apart: f beyond the merge
        // zone, or e beyond its first 5 m (in a ring, not where e's end leads back into f's start).
        const loop = ring(f, e);
        const zone = Math.max(win, 2 * R);
        // A loop feeding itself is the merge's other approach: its end, in the merge zone too, is kept apart by the merge.
        const self = e.feeders.includes(e);
        const hit = [...mine].reverse().find((m) => ex.some((o) => !((m[0] <= zone && (o[0] <= 5 || (self && e.length - o[0] <= zone))) || (loop && e.length - o[0] + f.length - m[0] < 2 * R)) && meet(m, o)));
        if (!hit) return;
        f.overWarned.add(e);
        this.sim.warn(`Loads ${+d[0]!.toFixed(2)} × ${+d[1]!.toFixed(2)} m on track "${f.id}" can touch loads on its exit "${e.id}" ${hit[0].toFixed(1)} m before they join. To fix the layout, move "${f.id}" further from "${e.id}"`);
      });
    }
  }

  accept(load: Load): void {
    this.noteSize(load);
    // A load longer than the belt reaches over both its ends, where the clearance checks of the belts
    // before and after don't look: it can touch their loads.
    if (!this.shortWarned && load.length > this.path.length + 1e-6) {
      this.shortWarned = true;
      this.sim.warn(
        `Track "${this.id}" is ${+this.path.length.toFixed(2)} m long, shorter than the ${+load.length.toFixed(2)} m load ${load.id} on it: a load reaching over both its ends can touch loads on the belts before and after. To fix the layout, make "${this.id}" at least ${+load.length.toFixed(2)} m long`,
      );
    }
    load.holder = this;
    load.s = 0;
    load.movedStep = this.sim.stepCount;
    this.loads.push(load);
    load.log(this.sim.time, this.id, 'enter');
  }

  /**
   * Put a load on the track at distance `s` (its centre, metres from the start),
   * for example to start a run from observed positions; a distance outside
   * the track is clamped to it. A load already on a track (this one or
   * another) is moved. Throws if it would overlap a load already there, if
   * something other than a track holds the load, or if `s` is not a finite number.
   */
  place(load: Load, s: number): void {
    if (!(typeof s === 'number' && Number.isFinite(s))) throw new RangeError(`${this.id}: place needs a finite distance along the track in metres, got ${s}`);
    const was = load.holder;
    if (was && !(was instanceof Track)) throw new Error(`${this.id}: load ${load.id} is held by "${was.id}"; only a load on a track, or on nothing, can be placed`);
    const len = this.path.length;
    const at = Math.min(Math.max(s, 0), len);
    for (const other of this.loads)
      if (other !== load && Math.abs(other.s - at) < (other.length + load.length) / 2 - 1e-9) throw new Error(`${this.id}: a load at ${at.toFixed(2)} m would overlap load ${other.id} at ${other.s.toFixed(2)} m`);
    was?.remove(load);
    this.noteSize(load);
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
    if (this.xfer === load) this.endXfer();
    this.loads.splice(i, 1);
    if (load.holder === this) load.holder = null;
    return true;
  }

  poseOf(load: Load, out: Pose): Pose {
    return this.path.pointAt(load.s, out);
  }

  /** Hold points, metres from the start; null while there are none (the usual case: nothing is checked then). */
  private holdList: number[] | null = null;

  /**
   * Hold loads at `at` metres from the start, as a stopper raised across the
   * belt does: a load whose front has not passed `at` stops with its front
   * there; a load already across it carries on. Holding the same point twice
   * is one hold. Opt-in, for plant emulation (`openflow3d/emulate`: stoppers
   * and jams); a track holds nothing unless this is called, and results are
   * then as before. Throws unless `at` is a number from 0 to the track's length.
   */
  hold(at: number): void {
    if (!(typeof at === 'number' && at >= 0 && at <= this.path.length + EPS)) throw new RangeError(`Track "${this.id}": hold ${at} m is not on the track`);
    const list = (this.holdList ??= []);
    if (!list.includes(at)) list.push(at);
  }

  /** Lift the hold at `at` (the same number given to `hold`). Returns false if there was none there. */
  unhold(at: number): boolean {
    const list = this.holdList ?? [];
    const i = list.indexOf(at);
    if (i >= 0) list.splice(i, 1);
    if (!list.length) this.holdList = null;
    return i >= 0;
  }

  /** The hold points (`hold`), metres from the start. Empty unless something holds loads here. */
  get holds(): readonly number[] {
    return this.holdList ?? [];
  }

  /** Stop the transfer or hand-over in progress, and let go of the room it held on the next node. */
  private endXfer(): void {
    const to = this.xferTo, load = this.xfer;
    if (to && load) releaseRoom(to, load);
    this.xfer = undefined;
    this.xferTo = undefined;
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
      const holds = this.holdList;
      const bent = this.curveSpacing && this.bendCells > 0;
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
          // Far enough behind that no bend gap could hold it back this step (the bound is as in the loop below):
          // the limit can't come below load.s + advance, so leave it out.
          if (bent && ahead.s - this.bendReach(ahead) - this.bendReach(load) - 0.011 > load.s + advance) limit = Infinity;
          else limit = ahead.s - ahead.length / 2 - this.spacing - load.length / 2 - this.bendGap(ahead, load);
          // On a bend, a wide load can reach past a small one ahead to the load in front of that.
          for (let j = i - 2; this.curveSpacing && j >= 0 && loads[j]!.s - load.s < 3; j--) {
            const o = loads[j]!;
            // bendGap(o, load) is at most bendReach(o) + bendReach(load) - (o.length / 2 + spacing + load.length / 2)
            // + 1 cm (see bendGapAt): skip it where even that leaves o further on than this load can go anyway.
            if (o.s - this.bendReach(o) - this.bendReach(load) - 0.011 > Math.min(load.s + advance, limit)) continue;
            limit = Math.min(limit, o.s - o.length / 2 - this.spacing - load.length / 2 - this.bendGap(o, load));
          }
        }
        // A hold point (a raised stopper, an emulated jam) ahead of the load's front stops it there.
        if (holds) for (const h of holds) if (load.s + load.length / 2 <= h + EPS) limit = Math.min(limit, h - load.length / 2);
        const target = Math.min(load.s + advance, limit);
        if (target <= load.s) continue;
        // Just after a divert: not into a load that went the other way and is still beside this track's start.
        if (load.s - load.length / 2 < 3 && !(this.clearOfSiblings(load, target) && this.clearOfSiblingSweep(load, target))) continue;
        // Within 3 m of the end: into a merge zone only when no other approach holds it, and
        // only where the load is clear in 3D of the loads at the start of the exits.
        const near = target + load.length / 2 > len - this.reach && this.exits.length > 0;
        if (!near) {
          load.s = target;
          continue;
        }
        if (i === 1 && !this.clearOfTurn(loads[0] as Load, load, target)) continue;
        if (!this.clearOfExitTraffic(load, target, i)) continue;
        if (!this.clearOfStation(load, target, i)) continue;
        if (this.mayEnter(load, target) && this.clearAt(load, this.path.pointAt(target, _at), this.path.pointAt(load.s, _from))) {
          load.s = target;
          for (const e of this.exits) if (e instanceof Track && e.mergePolicy !== 'first-come' && e.feeders.length > 1 && target > this.firstEntry(e, load)) e.chargeMerge(this, load);
        }
      }
    }
    this.blocked = false;
    while (loads.length) {
      const front = loads[0] as Load;
      if (front.s < len - EPS) break;
      const next = sim.route(this, front);
      if (!next || !next.canAccept(front) || (handingCount > 0 && heldForOther(next, front)) || (next instanceof Track && (!this.clearAt(front, next.path.pointAt(0, _at), this.path.pointAt(front.s, _from)) || next.feederInTheWay(this, front) || !this.winsHandoff(next)))) {
        this.blocked = true;
        // A transfer or hand-over not yet over: it starts again once the exit can take the load.
        if (this.xfer === front) this.endXfer();
        // At a divert, a load held because the exit its route chose is full (not broken down): counted once per load.
        if (next && this.exits.length > 1 && this.divertHeld !== front && !next.canAccept(front) && !(next as { down?: boolean }).down) {
          this.divertHeld = front;
          sim.metrics.inc(`${this.id}.divertBlocked`);
        }
        break;
      }
      // A transfer or a timed hand-over: once the exit can take it, the load stands at the end for
      // transferTime, plus v / (2a) braking from this track's speed v and w / (2a) speeding up to the
      // exit's speed w against running through (transferAccel a), plus the hand-over time (handoverTime;
      // "length": its length at the slower of v and w). Off (all 0), nothing here runs.
      if (this.transferTime || this.transferAccel || this.handoverTime) {
        if (this.xfer !== front || this.xferTo !== next) {
          if (this.xfer) this.endXfer();
          this.xfer = front;
          this.xferTo = next;
          holdRoom(next, front, this);
          const v = this.speed, w = next instanceof Track ? next.speed : v, a = this.transferAccel, h = this.handoverTime;
          this.xferAt = sim.time + this.transferTime + (a && (v + w) / (2 * a)) + (h === 'length' ? front.length / Math.min(v, w) : h);
        }
        if (sim.time < this.xferAt - EPS) break;
        // Over: the next load (or this one, round a loop) pays it afresh.
        this.endXfer();
      }
      loads.shift();
      next.accept(front);
      if (next instanceof Track) next.chargeMerge(this, front);
    }
  }
}

/**
 * Transfers and timed hand-overs in progress, by the node receiving them: each holds room there for its
 * load until it is over, so no other track hands that node a load meanwhile. Empty unless a track uses
 * `transferTime`, `transferAccel` or `handoverTime` (then nothing here is looked at).
 */
const handing = new WeakMap<FlowNode, Map<Load, Track>>();
let handingCount = 0;

function holdRoom(node: FlowNode, load: Load, by: Track): void {
  let m = handing.get(node);
  if (!m) handing.set(node, (m = new Map()));
  if (!m.has(load)) handingCount++;
  m.set(load, by);
}

function releaseRoom(node: FlowNode, load: Load): void {
  const m = handing.get(node);
  if (m?.delete(load)) handingCount--;
}

/**
 * True when hand-overs of other loads in progress hold all the room `node` has left: a node with a
 * capacity (a station) has `capacity - occupancy` places, anything else (a track's start) one.
 */
function heldForOther(node: FlowNode, load: Load): boolean {
  const m = handing.get(node);
  if (!m) return false;
  const others = m.size - (m.has(load) ? 1 : 0);
  if (others <= 0) return false;
  const n = node as { occupancy?: unknown; capacity?: unknown };
  const room = typeof n.occupancy === 'number' && typeof n.capacity === 'number' ? n.capacity - n.occupancy : 1;
  return others >= room;
}

/** How far ahead (m) along an exit `clearAt` looks for where a load there will be in a moment. */
const LOOK = 1;

const BEND_CELL = 0.05;

/**
 * Extra distance (m) a load of size L × W × H must keep behind `a` with `a` anywhere in the cell from `s` to
 * `s + BEND_CELL`, so boxes lengthened by the spacing don't meet. Arcs are polylines whose heading steps at each
 * vertex (and a corner is one big step), so the need isn't smooth: sample the cell, find the furthest place back
 * where the boxes meet in 2.5 mm steps, and add 5 mm on a bend.
 */
function bendGapAt(t: Track, s: number, a: LoadSize & { width: number; height: number }, L: number, W: number, H: number): number {
  // loadBox shrinks 5 mm a side: undo that, and lengthen both boxes by the spacing (less 2 mm, so a straight needs nothing extra).
  const sp = t.spacing + 0.008;
  const A = { length: a.length + sp, width: a.width + 0.01, height: a.height } as Load;
  const B = { length: L + sp, width: W + 0.01, height: H } as Load;
  // Along a bend the centres are closer than the distance along the path: look back as far as twice the
  // distance at which the boxes could touch on a straight (enough for any turn up to about 120° between them).
  const far = Math.ceil((Math.hypot(A.length, A.width, A.height) + Math.hypot(B.length, B.width, B.height) - (a.length / 2 + t.spacing + L / 2)) / 0.0025);
  // Every pose sampled below lies within one straight piece of the path: both boxes then share their axes and
  // stand at least 2 mm further apart along them than their half lengths, so none meet and the answer is 0.
  if (straightBetween(t.path, s - a.length / 2 - t.spacing - L / 2 - far * 0.0025, Math.min(s + BEND_CELL, t.path.length))) return 0;
  // Boxes can only meet where the path points (not the box centres) are within R: each centre sits at most
  // 5 mm up plus half the height from its point, and each box lies within its half diagonal of its centre. 1 mm spare.
  const R = Math.hypot(A.length, A.width, A.height) / 2 + Math.hypot(B.length, B.width, B.height) / 2 + A.height / 2 + B.height / 2 + 0.011;
  let need = 0;
  for (let j = 0; j <= 4; j++) {
    const at = Math.min(s + (j * BEND_CELL) / 4, t.path.length);
    const base = at - a.length / 2 - t.spacing - L / 2;
    const box = loadBox(A, t.path.pointAt(at, _p), _bend);
    const ax = _p.x;
    const ay = _p.y;
    const az = _p.z;
    // The furthest place back where they meet: at a corner (or each vertex of an arc) the load behind turns at once,
    // so it can be clear just behind the load ahead and meet it again further back.
    for (let k = far; k * 0.0025 > need; k--) {
      const x = base - k * 0.0025;
      if (!(x > 0)) continue;
      t.path.pointAt(x, _p);
      // A point along the path moves no further than the distance along it: while the points are more than R
      // apart here, the next few samples back are still too far apart for the boxes to meet. Skip them.
      const D = Math.hypot(_p.x - ax, _p.y - ay, _p.z - az);
      if (D > R) {
        k -= Math.floor((D - R) / 0.0025);
        continue;
      }
      if (obbOverlap(box, loadBox(B, _p, _other))) {
        need = (k + 1) * 0.0025;
        break;
      }
    }
  }
  return need > 0 ? need + 0.005 : 0;
}

/** Each path's cumulative distance at its points, as `Path` works it out. */
const cumCache = new WeakMap<Path, Float64Array>();

function cumOf(path: Path): Float64Array {
  let cum = cumCache.get(path);
  if (cum) return cum;
  const pts = path.points;
  cum = new Float64Array(pts.length);
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1] as Vec3;
    const b = pts[i] as Vec3;
    cum[i] = (cum[i - 1] as number) + Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
  }
  cumCache.set(path, cum);
  return cum;
}

/**
 * True when no inner point of `path` lies within 1 µm of [from, to]: `pointAt` then gives every distance in
 * that span the same heading and pitch (from one straight piece). A turn of any size, even 0°, counts as a point.
 */
function straightBetween(path: Path, from: number, to: number): boolean {
  const cum = cumOf(path);
  const last = cum.length - 1;
  // The first inner point at or past `from` (less the margin).
  let lo = 0;
  let hi = last;
  const f = from - 1e-6;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if ((cum[mid] as number) < f) lo = mid;
    else hi = mid;
  }
  // cum[hi] is the first point at or past f (or the end): straight when it is the end or lies beyond `to`.
  return hi === last || (cum[hi] as number) > to + 1e-6;
}

/** How far back from a junction (m) the merge keeps loads on different approaches apart, at least. */
const MERGE_REACH = 3;

/** Do `f` and its exit `n` form a ring (n leads back into f, or ends where f starts)? */
function ring(f: Track, n: Track): boolean {
  const a = f.path.start;
  const e = n.path.end;
  return n.exits.includes(f) || Math.hypot(a.x - e.x, a.y - e.y, a.z - e.z) < 0.05;
}

/** A load-sized box every 5 cm along `t` (from its end with `back`), up to `n` m: [distance, box]. */
type Sample = [number, Obb];

function boxesAlong(t: Track, probe: Load, n: number, back = false): Sample[] {
  const out: Sample[] = [];
  for (let u = 0; u <= n + 1e-9; u += 0.05) out.push([u, loadBox(probe, t.path.pointAt(back ? t.length - u : u, _p), newObb())]);
  return out;
}

/** Do two sampled boxes of the same size touch (a cheap test on their centres first)? */
function meet([, a]: Sample, [, b]: Sample): boolean {
  const R = 2 * Math.hypot(...a.h);
  return a.c.every((v, i) => Math.abs(v - b.c[i]!) < R) && obbOverlap(a, b);
}

/**
 * How far before the junction (m) the belt of `a` overlaps the belt of `b` where the merge doesn't
 * reach: at a's start, or further back than MERGE_REACH; null if nowhere. Both lead into the same track.
 */
function beltsOverlapEarly(a: Track, b: Track): number | null {
  const step = 0.1;
  const bp: Pose[] = [];
  for (let u = 0; u <= b.length + 1e-9; u += step) bp.push(b.path.pointAt(Math.min(u, b.length), pose()));
  const reach = (a.width + b.width) / 2 - 1e-6;
  const p = pose();
  for (let s = 0; s <= Math.max(0, a.length - MERGE_REACH) + 1e-9; s += step) {
    a.path.pointAt(s, p);
    for (const q of bp) if (Math.abs(q.y - p.y) < 0.5 && Math.hypot(q.x - p.x, q.z - p.z) < reach) return a.length - s;
  }
  return null;
}

/**
 * How far before its end (m) feeder `f`'s belt crosses the belt of its exit `n`, away from where they join
 * (more than twice the belts' half widths back, which any feeder meeting `n` at 150° or less keeps clear); null if nowhere.
 */
function beltCrossesExit(f: Track, n: Track): number | null {
  // A track leading back into itself is a loop, not a merge of two belts.
  if (f === n) return null;
  const reach = (f.width + n.width) / 2 - 1e-6;
  // In a loop, the exit's end may also lead back into the feeder's start: that joint is not a crossing.
  const loop = ring(f, n);
  const np: Pose[] = [];
  for (let u = 0; u <= n.length - (loop ? 2 * reach : -0.05); u += 0.1) np.push(n.path.pointAt(u, pose()));
  const p = pose();
  for (let s = loop ? 2 * reach : 0; s <= f.length - 2 * reach - 0.05; s += 0.1) {
    f.path.pointAt(s, p);
    for (const q of np) if (Math.abs(q.y - p.y) < 0.5 && Math.hypot(q.x - p.x, q.z - p.z) < reach) return f.length - s;
  }
  return null;
}

/** Margin (m) a load leaning over its exit keeps from the path of exit loads behind it: the exit may move them on in the same step. */
const EXIT_PAD = 0.01;
/** The same where a junction bends: the back of a long load swinging round sweeps a thin sliver the 2 cm samples can miss. */
const BEND_PAD = 0.025;
/** The margin (m) a load just after a divert keeps from the swing of one further along another exit (clearOfSiblingSweep); more holds loads back at spur entries for nothing. */
const SWEEP_PAD = 0.01;

const _ahead = { s: 0, length: 0, width: 0, height: 0 };
const _at = pose();
const _from = pose();
const _was = newObb();
const _bend = newObb();
const _sib = newObb();
const _mine = newObb();
const _mineC = newObb();
const _wasC = newObb();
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

/** A load's size as a cache key. */
const sizeKey = (l: LoadSize) => `${l.length}|${(l as Partial<Load>).width ?? l.length}|${(l as Partial<Load>).height ?? 0.3}`;

/** Is a load at `s` in the merge zone that starts at `entry`: past it, or (an approach wholly in the zone) at its start? */
const inZone = (s: number, entry: number) => s > entry || (entry === 0 && s <= 0);

function angleDiff(a: number, b: number): number {
  const d = (a - b) % (2 * Math.PI);
  return d > Math.PI ? d - 2 * Math.PI : d < -Math.PI ? d + 2 * Math.PI : d;
}

function hits(other: Load, on: Track, mine: Obb): boolean {
  return obbOverlap(mine, loadBox(other, on.path.pointAt(other.s, _p), _other));
}
