import { type DecisionContext, decisionContext } from '../policy.js';
import type { FlowNode, Load, LoadSize } from '../load.js';
import { type Frame, type Pose, type Vec3, toWorld } from '../math.js';
import { BusyTracker } from '../metrics.js';
import { type MotionLimits, Mover } from '../motion.js';
import type { Activity, ActivityWork, Simulation } from '../simulation.js';
import { assertFinite, assertId, assertInteger, assertNode, assertNonNegative, assertPoint, assertPositive, assertBounded, assertType, assertSizes, checkPolicy, warnUnknownKeys } from './check.js';
import { BAND_KEYS, SCENARIO_LIMITS, bufferBesideProblem, feedBesideProblem } from '../../scenario/limits.js';
import { type AisleLimits, TimeSplit, aisleLimits } from './storage-limits.js';

export interface HandlerSpec extends MotionLimits {
  /** Seconds to pick up or set down a load. */
  handlingTime: number;
  /**
   * An aisle's shuttle only (since 1.4; docs/equipment.md, "Shuttles that serve several levels"): each shuttle serves
   * a band of this many adjacent levels, counted from the bottom (the top band may be shorter). Default 1, a shuttle
   * per level.
   */
  levels?: number;
  /** An aisle's shuttle only (since 1.4): the bands as inclusive level ranges, [[0, 3], [4, 7]], covering every level once. */
  bands?: [number, number][];
  /**
   * An aisle's shuttle only (since 1.6): a telescopic load handler, its arms reaching out and back empty at this speed
   * (m/s). Given, a shuttle pulling a load in first reaches out to it (the load waits) and drops its far finger behind
   * it, and after pushing one out reaches back empty; both within `handlingTime`, so no timing changes. `armAt` gives
   * the arms' reach and fingers. Default: unset, the load moving for the whole handling time.
   */
  armSpeed?: number;
  /**
   * An aisle's shuttle only (since 1.4): how a shuttle changes level within its band. "lift": it rides the aisle's
   * lift. "climb": it climbs the rack where it stands (`climbSpeed`, `climbAccel`). Default "lift".
   */
  change?: 'lift' | 'climb';
  /**
   * An aisle's shuttle only (since 1.4): seconds to get on or off the lift when it changes level, or (`change:
   * "climb"`) to latch onto the level it climbed to. Default 5.
   */
  changeTime?: number;
  /** An aisle's shuttle only, with `change: "climb"` (since 1.4): climbing top speed in m/s. Default 1 (an assumption: docs/defaults.md). */
  climbSpeed?: number;
  /** An aisle's shuttle only, with `change: "climb"` (since 1.4): climbing acceleration and deceleration in m/s². Default 1 (an assumption). */
  climbAccel?: number;
  /**
   * An aisle's shuttle only (since 1.4): shuttles in each band, at most its levels; no two are ever on one level (each
   * holds a lock on its level, and a climbing one on every level it passes). Default 1.
   */
  perBand?: number;
  /**
   * An aisle's shuttle only, with `change: "lift"` (since 1.4; docs/equipment.md, "A lift for shuttles only"): a
   * dedicated lift at one end of the aisle that carries shuttles changing level and never loads; shuttles book it in
   * place of the aisle's lifts. `speed` and `accel` default to the aisle's `lift`, `transferTime` (seconds to get on or
   * off it) to `changeTime`, `position` to "front-end" (by the load lifts; "far-end": beyond the rack's far end). Left out,
   * shuttles ride the aisle's lifts.
   */
  changeLift?: { speed?: number; accel?: number; transferTime?: number; position?: 'front-end' | 'far-end' };
  /**
   * An aisle's shuttle only (since 1.4; docs/equipment.md, "Racks more than one load deep"): extra seconds per position
   * deeper, at each end of a move to or from a slot (the telescope reaching in). Default 0.
   */
  deepTime?: number;
}

/** A level an inbound load can go to, with the slot the built-in rule would use there. */
export interface StoreOption {
  level: number;
  slot: number;
  address: SlotAddress;
  /** Loads queued for and being handled by that level's shuttle. */
  busy: number;
}

/** A stored load that matches a retrieval request. */
export interface RetrieveOption {
  load: Load;
  address: SlotAddress;
  /** Retrievals already queued on its level. */
  levelQueue: number;
}

/**
 * Storage decisions a policy can take over. Return undefined to use the
 * built-in rule, null to decide against (store later, retrieve nothing).
 */
export interface StoragePolicy {
  /** Where an inbound load is stored (an index into `options`). Built-in: the least busy level. */
  store?(obs: { aisle: StorageAisle; load: Load; options: StoreOption[] }, ctx: DecisionContext): number | null | undefined;
  /** Which matching load to retrieve (an index into `candidates`). Built-in: quiet level, then front position, then near bay. */
  retrieve?(obs: { aisle: StorageAisle; candidates: RetrieveOption[] }, ctx: DecisionContext): number | null | undefined;
  /**
   * Which way an idle lift goes next, when it has work both ways or either.
   * Return 'in' or 'out' (only one that is possible), null to wait. Built-in:
   * alternate (`obs.alternate`) when both are possible.
   */
  lift?(obs: LiftDecision, ctx: DecisionContext): 'in' | 'out' | null | undefined;
  /**
   * What an idle shuttle does next: 'store' the next load in its level's
   * inbound buffer, retrieve the request at that index of `retrieveQueue`, or
   * null to wait. Built-in: alternate store and retrieve, requests in order.
   */
  shuttle?(obs: ShuttleDecision, ctx: DecisionContext): 'store' | number | null | undefined;
  /**
   * With front lanes (`front`): whether a load that entered at lane `from` and whose `dest` is reached from lane `to`
   * passes through without being stored. Return false to store it instead (to buffer it); asked once, when the load
   * enters. Built-in: it passes through.
   */
  passThrough?(obs: { aisle: StorageAisle; load: Load; from: string; to: string }, ctx: DecisionContext): boolean | undefined;
}

/** One front lane of an aisle (`StorageAisleOptions.front`): a conveyor at the front at its own height. */
export interface FrontLaneOptions {
  /** Height of the lane in metres, in the aisle's frame (as `transferHeight`): 0 up to the top of the rack. */
  height: number;
  /** "in": loads enter the aisle here; "out": they leave here; "both": either (an in-feed and, opposite, an out-feed). */
  role: 'in' | 'out' | 'both';
  /** The aisle lift that serves this lane (an index, from 0; with `lifts: 2`, 0 is the in lift and 1 the out lift, unless `liftRoles` is "both"). Default: every lift whose role fits. */
  lift?: number;
  /** The side (+1 or −1 on the aisle's local z) the lane is on; for "both", its in-feed (the out-feed is opposite). Default: the side of its lift (`inSide` for in, the other side for out). */
  inSide?: 1 | -1;
  /** Metres along the aisle from the lift to the lane's first place. Default: as `feedX` gives (0.8 without it). */
  distance?: number;
  /** Queue places on the lane, each way. Default `queueCapacity`. */
  queueCapacity?: number;
  /** Where loads leaving at this lane go. Default: the aisle's `output`. Can be set later (`aisle.front[k].output`). */
  output?: FlowNode;
}

/** A front lane of a built aisle (`aisle.front`). */
export interface AisleFrontLane {
  /** "F1", "F2", … */
  readonly name: string;
  readonly height: number;
  readonly role: 'in' | 'out' | 'both';
  readonly lift?: number;
  /** Where tracks hand loads in at this lane, id "<aisle>.F<k>.in" (null for an "out" lane). */
  readonly port: FlowNode | null;
  /** Where loads leaving at this lane go (undefined: the aisle's `output`). */
  output: FlowNode | undefined;
  /** Loads waiting on the lane's in-feed and out-feed now. */
  readonly waiting: { in: number; out: number };
  /** Loads that entered at this lane and left at another without being stored, by that lane's name. */
  readonly passedTo: Readonly<Record<string, number>>;
}

/**
 * Where one shuttle of an aisle is, for drawing (`aisle.shuttleStates()`, since 1.4), in the aisle's frame: `x` along
 * the aisle, `y` the height of the level its deck runs on (between levels while it climbs or rides a lift), `z` across.
 */
export interface AisleShuttleState {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  /** The level it is on (while it changes level, the one it left). */
  readonly level: number;
}

/** One shuttle of an aisle whose shuttles serve several levels (`aisle.shuttleBands`, since 1.4). */
export interface AisleShuttleBand {
  /** The levels it serves, [from, to] inclusive. */
  readonly band: readonly [number, number];
  /** The level it is on now (the one it is going to, while it rides the lift). */
  readonly level: number;
  /** Level changes it has made. */
  readonly changes: number;
}

/** What a lift sequencing policy sees. */
export interface LiftDecision {
  aisle: StorageAisle;
  /** Lift index and role. */
  lift: number;
  role: 'both' | 'in' | 'out';
  /** The lift's height now, in metres. */
  height: number;
  canIn: boolean;
  canOut: boolean;
  /** Loads waiting on the infeed (not yet claimed). */
  infeedWaiting: number;
  /** Levels with loads waiting in their outbound buffers, nearest first. */
  outLevels: number[];
  /** What the built-in rule would do. */
  alternate: 'in' | 'out';
}

/** What a shuttle sequencing policy sees. */
export interface ShuttleDecision {
  aisle: StorageAisle;
  level: number;
  canStore: boolean;
  canRetrieve: boolean;
  /** The next load to store, if any. */
  inbound: Load | null;
  /** Retrieval requests on this level, oldest first. */
  retrieveQueue: readonly Load[];
  /** What the built-in rule would do. */
  alternate: 'store' | 'retrieve';
}

export interface StorageAisleOptions {
  id: string;
  /** Front centre of the aisle at floor level. The aisle runs along local +x. */
  position: Vec3;
  /** Heading in radians (from +x toward +z). Default 0. */
  yaw?: number;
  /** Storage levels. Default 8. */
  levels?: number;
  /** Bays along the aisle, per side. Default 20. */
  bays?: number;
  /**
   * Loads per bay per side: 1 single-deep, 2 double-deep. Default 1. Since 1.4 up to 8 (docs/equipment.md, "Racks more
   * than one load deep"); the type stays `1 | 2` within 1.x, so cast a deeper one (`depth: 3 as number as 2`).
   */
  depth?: 1 | 2;
  /** Bay length along the aisle in metres. Default 0.75. */
  bayPitch?: number;
  /** Rack depth per storage position in metres. Default 0.65. */
  slotDepth?: number;
  /**
   * Storage heights one level's shuttle reaches (a shuttle with a lifting load handler serves its own rail height
   * and the ones above it). Default 1. Slots gain a `tier` (0 = the rail's own height).
   */
  tiers?: number;
  /** Vertical distance between a level's tiers in metres. Default `levelHeight / tiers`. */
  tierHeight?: number;
  /** Bays per rack section: an upright of `uprightGap` metres stands after every `bayGroup` bays. Default: no gaps. */
  bayGroup?: number;
  /** Extra length an upright between two rack sections takes, in metres. Default 0. */
  uprightGap?: number;
  /** Clear width of the shuttle aisle between the two racks' front positions, in metres. Default 1. */
  aisleWidth?: number;
  /** Height of a load's base above its level's rail height, in metres: in its slot, on the shuttle and on the level's in and out buffers (a shuttle that pulls loads along rather than lifting them). Default 0. */
  slotOffset?: number;
  /** Height of level 0 in metres. Default 0.6. */
  firstLevel?: number;
  /** Vertical distance between levels in metres. Default 0.5. */
  levelHeight?: number;
  /** Height of the infeed and outfeed conveyors at the front. Default 0.8. */
  transferHeight?: number;
  /** Distance from the lift (x = 0) to the first bay. Default 3. */
  frontLength?: number;
  /** The side of the aisle (+1 or −1 on its local z) the in-feed, in-buffers and in-lift are on; the out ones are on the other side. Default −1. */
  inSide?: 1 | -1;
  /**
   * Where along the front the lift(s) stand, in metres from the aisle's start. The in- and out-feed's places queue
   * towards the start behind the carriages: the first is 0.7 × ceil((liftHalf + 0.27) / 0.7) m before `feedX` (0.7 m
   * with `liftLoads` 1, 1.4 m with 2 or 3, 2.1 m with 4 or 5). Default: the feeds' first place at −0.8, the lift
   * 0.8 m further in.
   */
  feedX?: number;
  /** A load that fits a bay only crosswise stands crosswise in the feeds and on the lifts too, so nothing in the aisle turns it (a front that moves totes sideways). Default false: it turns where it enters the rack's buffers. */
  frontCrosswise?: boolean;
  /**
   * Each level's in- and out-buffer conveyors stand in the rack line, this far (metres) either side of the aisle's
   * centre, as on racks with buffers beside the shuttle: the in-buffer's front place is opposite where the shuttle stops, so it pulls a
   * load straight across onto its deck, and it sets a retrieved load straight across onto the out-buffer opposite it.
   * The buffers carry loads along the rack line, between there and their lift end (`bufferX`), where loads cross to and
   * from the lifts' line, clear of the shuttle's stop. From aisleWidth / 2 + slotDepth / 2 (clear of the shuttle's lane)
   * to aisleWidth / 2 + depth × slotDepth (the rack's back). Default: unset, the buffers 0.4 m from the centre and the
   * shuttle taking from (and giving to) the place 0.7 m nearer the lift.
   */
  bufferBeside?: number;
  /**
   * With `bufferBeside`: the in- and out-feeds and the aisle's lifts stand in the rack line too, as far from the centre
   * as the buffers, as on racks whose lifts stand beside the aisle in line with the level buffers. A load then goes
   * straight along the rack line from the feed and lift to the buffer and back, never across the front. Default false:
   * the feeds and lifts 0.4 m from the centre (where the buffers are without `bufferBeside`, so it changes nothing there).
   */
  feedBeside?: boolean;
  /**
   * Shuttle motion and handling. Defaults: 2 m/s, 2 m/s², 3 s. Since 1.4, also the levels each shuttle serves
   * (`levels` or `bands`) and how it changes level (`change`, `changeTime`): docs/equipment.md, "Shuttles that serve
   * several levels". Those need the banded-shuttle module, which the Node entry (the CLI and the npm package) loads;
   * in the standalone scripts (openflow3d.js, the workers, the pages) an aisle with them throws.
   */
  shuttle?: Partial<HandlerSpec>;
  /** Lift motion and handling. Defaults: 3 m/s, 2 m/s², 1.5 s. */
  lift?: Partial<HandlerSpec>;
  /** 1 lift serving both directions, or 2 lifts (one inbound, one outbound unless `liftRoles` is "both"). Default 1. */
  lifts?: 1 | 2;
  /**
   * What the lifts do (since 1.5; docs/equipment.md, "Lifts that work both ways"). "split": with `lifts: 2`, lift 0
   * stores and lift 1 retrieves (one lift does both). "both": every lift stores and retrieves, each taking the oldest
   * waiting job (ties: a retrieval); when both lifts are idle, the one nearer that job goes first (ties: lift 0).
   * Default "split".
   */
  liftRoles?: AisleLiftRoles;
  /**
   * Loads a lift carries per trip (load-handling devices × loads each). Default 1.
   * With more than one, an inbound trip drops loads at each of their levels on
   * the way, and an outbound trip collects from several levels before
   * returning; `lift.handlingTime` is spent once per stop (the devices work
   * in parallel).
   */
  liftLoads?: number;
  /** In-rack buffer positions per level, each direction. Default 2. */
  bufferCapacity?: number;
  /** Infeed and outfeed queue positions at the front, 0.7 m apart: end the feeding track 0.4 + 0.7 × (queueCapacity - 1) m before the first (x = -(1.2 + 0.7 × (queueCapacity - 1)) in the aisle's frame without `feedX`), or further out. Default 3. */
  queueCapacity?: number;
  /** Where retrieved loads are sent. */
  output?: FlowNode;
  /**
   * Where a new load goes (since 1.4; docs/equipment.md, "Racks more than one load deep"). "front-first": the first
   * lane from the front of the aisle with room, as deep in it as it can reach. "by-class": by `load.data.class` (A, B or
   * C): A loads in front positions near the lift, C loads in rear positions far from it, B (and loads with none) as
   * "front-first". "same-sku": a lane whose loads all have the load's `data.sku`, else an empty lane, else as
   * "front-first". Default "front-first".
   */
  placement?: 'front-first' | 'by-class' | 'same-sku';
  /**
   * Where a load in front of a deeper one being retrieved is moved to (since 1.4): "first", the first free place on
   * the level from the front of the aisle; "nearest", the free place nearest it (ties to the lower slot). Default
   * "first".
   */
  rehandleTo?: 'first' | 'nearest';
  /**
   * Front lanes F1, F2, … at several heights, in place of the one in- and out-feed at `transferHeight` (docs/equipment.md,
   * "Front lanes at several heights"). The aisle's own lifts reach every lane. Needs the front-lane module, which
   * `openflow3d` (and the worker.js and worker-extra.js scripts) load; without it an aisle with `front` throws.
   */
  front?: FrontLaneOptions[];
  onStored?: (load: Load, sim: Simulation) => void;
  onRetrieved?: (load: Load, sim: Simulation) => void;
  /** Decisions to replace (docs/policies.md). */
  policy?: StoragePolicy;
}

/** What an aisle's lifts do (`StorageAisleOptions.liftRoles`): "split" (an in lift and an out lift) or "both" (each lift both ways). */
export type AisleLiftRoles = 'split' | 'both';

/** Where a load is inside the aisle. */
export type AisleSpot =
  | { at: 'infeed'; index: number }
  | { at: 'outfeed'; index: number }
  | { at: 'lift'; lift: number }
  | { at: 'inBuffer'; level: number; index: number }
  | { at: 'outBuffer'; level: number; index: number }
  | { at: 'shuttle'; level: number }
  | { at: 'slot'; slot: number };

type Transfer = { t0: number; h: number; to: () => [number, number, number]; k1: number; from: [number, number, number]; spot: unknown; arm?: { level: number; kr: number; pull: boolean }; zFirst: boolean };

/** Seconds a telescopic handler's finger takes to drop behind a load or lift clear of it (0.13 s). */
const FINGER_TIME = 0.13;

type Spot =
  | { k: 'infeed' }
  | { k: 'outfeed' }
  | { k: 'lift'; lift: number; i: number }
  | { k: 'inBuffer'; level: number }
  | { k: 'outBuffer'; level: number }
  | { k: 'shuttle'; level: number }
  | { k: 'slot'; slot: number };

interface Lift {
  readonly mover: Mover;
  readonly role: 'both' | 'in' | 'out';
  readonly z: number;
  readonly busy: BusyTracker;
  readonly split: TimeSplit;
  active: boolean;
  preferOut: boolean;
  down: boolean;
  /** Two lifts: the height and half-band where it hands loads across the other's line (`moveThen`); waiting to; on a trip that does. */
  x?: number[];
  w?: Lift | false;
  c?: Lift;
}

interface Shuttle {
  readonly mover: Mover;
  readonly busy: BusyTracker;
  readonly split: TimeSplit;
  readonly retrieveQueue: Load[];
  active: boolean;
  preferRetrieve: boolean;
  down: boolean;
}

/** Location of a storage slot. */
export interface SlotAddress {
  level: number;
  /** -1 = left of the aisle (local -z), +1 = right (local +z). */
  side: -1 | 1;
  bay: number;
  /** 0 = next to the aisle, 1 = the deeper position (double-deep only). */
  deep: number;
  /** Storage height on the level's shuttle: 0 = its rail's own height (see `tiers`). Default 0. */
  tier?: number;
}

const BUFFER_PITCH = 0.7;
const SIDE_OFFSET = 0.4;
/** True when loads `a` at `p` and `b` at `q` (aisle frame) are within a load's length (plus 2 cm) along the floor and a load's height (plus 2 cm) apart. */
const near = (p: readonly number[], q: readonly number[], a: LoadSize, b: LoadSize): boolean =>
  Math.hypot(p[0]! - q[0]!, p[2]! - q[2]!) < Math.max(a.length, a.width ?? 0, b.length, b.width ?? 0) + 0.02 &&
  Math.abs(p[1]! - q[1]!) < Math.max(a.height ?? 0, b.height ?? 0) + 0.02;
/** Spacing of loads riding one lift together (a 0.6 m tote and a small gap). */
const LIFT_PITCH = 0.65;
/** How fast a load waiting in a feed or buffer moves up when the place in front of it frees, m/s. */
const QUEUE_SPEED = 0.5;

/**
 * @internal Set by storage-front.ts, storage-bands.ts and storage-deep.ts when they are loaded, so scripts that never
 * need front lanes, banded shuttles or racks more than two deep leave them out.
 */
export const aisleExtensions: {
  front?: (aisle: StorageAisle, lanes: readonly FrontLaneOptions[]) => void;
  bands?: (aisle: StorageAisle, shuttle: Partial<HandlerSpec>) => void;
  /** storage-deep.ts: racks more than two deep, `placement`, `rehandleTo` and `shuttle.deepTime`. */
  deep?: (aisle: StorageAisle, opts: StorageAisleOptions) => void;
} = {};

/**
 * An automated storage aisle: a rack on both sides, one shuttle per level, one or
 * two lifts at the front, in-rack buffers between lifts and shuttles, and infeed
 * and outfeed queues at conveyor height.
 *
 * Storing: infeed → lift → level in-buffer → shuttle → slot.
 * Retrieving (`retrieve`): slot → shuttle → level out-buffer → lift → outfeed → `output`.
 *
 * Double-deep racks: a load is stored in the deep position only when the front
 * one is free, and retrieving a deep load first moves the load in front of it
 * to another slot on the same level (counted in `<id>.relocations`). New loads
 * never take a level's last free slot, so there is always one to move it to.
 * Racks up to 8 deep, `placement`, `rehandleTo` and `shuttle.deepTime` (since
 * 1.4): docs/equipment.md, "Racks more than one load deep".
 *
 * Failures: `setShuttleDown(level)` stops one level (the others carry on);
 * `setLiftDown(i)` parks a lift at the bottom and any remaining lift serves
 * both directions on every level.
 */
export class StorageAisle implements FlowNode {
  readonly id: string;
  readonly frame: Frame;
  readonly levels: number;
  readonly bays: number;
  readonly depth: 1 | 2;
  readonly bayPitch: number;
  readonly slotDepth: number;
  readonly firstLevel: number;
  readonly levelHeight: number;
  /** Storage heights per level (see `StorageAisleOptions.tiers`). */
  readonly tiers: number;
  readonly tierHeight: number;
  readonly bayGroup: number;
  readonly uprightGap: number;
  readonly aisleWidth: number;
  readonly slotOffset: number;
  readonly transferHeight: number;
  readonly frontLength: number;
  readonly bufferCapacity: number;
  /** Loads a lift carries per trip. */
  readonly liftLoads: number;
  /** Where retrieved loads are sent. Can be set after construction. */
  output: FlowNode | undefined;
  /** The front lanes, when given (`StorageAisleOptions.front`). */
  declare readonly front?: readonly AisleFrontLane[];
  /** With shuttles that serve several levels (`shuttle.levels` or `shuttle.bands`): each shuttle, from the bottom band. */
  declare readonly shuttleBands?: readonly AisleShuttleBand[];
  /**
   * With shuttles that climb the rack (`shuttle.change: "climb"`, since 1.4): metres climbed upwards so far by shuttles
   * arriving at `level` (a climb is counted on the level it ends at). Energy counts `perMetreUp` for each.
   */
  declare readonly climbedTo?: (level: number) => number;
  private downFlag = false;
  /**
   * True while the whole aisle is failed. Routing avoids it. Setting it directly works like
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
  readonly queueCapacity: number;
  readonly shuttleSpec: HandlerSpec;
  readonly liftSpec: HandlerSpec;
  /** Shuttle hand-over point along the aisle (where it meets the buffers). */
  readonly handoverX: number;
  /**
   * Lift carriage along the aisle: centre and half-length. A carriage carrying
   * several loads is longer; its front edge stays at -0.4 (by the front queues)
   * and the in-rack buffers start behind it.
   */
  readonly liftX: number;
  private feedX: number;
  /** Local z of the in-side places (feed, buffers, in-lift); the out side is its negative. */
  private readonly inZ: number;
  /** Distance of the level buffers from the aisle's centre (`bufferBeside`, else 0.4). */
  readonly bufferZ: number;
  /** Whether `bufferBeside` is set: the level buffers stand in the rack line. */
  readonly beside: boolean;
  /** Whether `feedBeside` is set: the feeds and lifts stand in the rack line, in line with the buffers. */
  readonly feedBeside: boolean;
  readonly liftHalf: number;
  /** First in-rack buffer place along the aisle. */
  readonly bufferX: number;

  /** Load in each slot (null = empty). */
  readonly slots: (Load | null)[];
  private readonly reserved: boolean[];
  private readonly spot = new Map<Load, Spot>();
  private readonly xfer = new Map<Load, Transfer>();
  private readonly targetSlot = new Map<Load, number>();
  private readonly claimed = new Set<Load>();
  private readonly requested = new Set<Load>();
  private readonly held = new WeakMap<Load, string>();

  private readonly infeed: Load[] = [];
  /** Loads a lift has taken off the in-feed (or an in lane), while they ride it: see `clearOf`. */
  private readonly lifted = new Set<Load>();
  /** With `liftRoles: "both"`: lifts coming down with loads to a height where loads wait to come in, and that height (see `comeDown`). */
  private readonly holding = new Map<Lift, number>();
  /** Lifts waiting in `comeDown` for their places to clear, and the height they wait to go to. */
  private readonly waitingDown = new Map<Lift, number>();
  /** The loads waiting to come in (the in-feed; front lanes add theirs). */
  private inQueues: () => readonly Load[] = () => this.infeed;
  private readonly outfeed: Load[] = [];
  private outfeedReserved = 0;
  private readonly inBuf: Load[][];
  private readonly outBuf: Load[][];
  private readonly inBufReserved: number[];
  private readonly outBufReserved: number[];
  private readonly liftList: Lift[];
  private readonly shuttleList: Shuttle[];
  private storedCount = 0;
  private reservedCount = 0;
  /** Loads on a shuttle between two slots: stored, but in none (the place they go to is reserved). */
  private aloft = 0;
  // What limits the aisle (storage-limits.ts): read-only bookkeeping.
  private readonly startedAt: number;
  private readonly inSplit: TimeSplit;
  private readonly outSplit: TimeSplit;
  private readonly storedBy: number[];
  private readonly retrievedBy: number[];

  /** The policy in use, if any (`StorageAisleOptions.policy`). */
  readonly policy: StoragePolicy | null;
  private readonly ctx: Record<string, DecisionContext> = {};

  private context(point: string): DecisionContext {
    let c = this.ctx[point];
    if (!c) c = this.ctx[point] = decisionContext(this.sim, this.id, point);
    return c;
  }

  constructor(
    readonly sim: Simulation,
    private readonly opts: StorageAisleOptions,
  ) {
    this.id = assertId('StorageAisle', opts);
    warnUnknownKeys((m) => sim.warn(m), `StorageAisle "${opts.id}"`, opts, ['id', 'position', 'yaw', 'levels', 'bays', 'depth', 'bayPitch', 'slotDepth', 'firstLevel', 'levelHeight', 'tiers', 'tierHeight', 'bayGroup', 'uprightGap', 'aisleWidth', 'slotOffset', 'transferHeight', 'frontLength', 'inSide', 'feedX', 'frontCrosswise', 'bufferBeside', 'feedBeside', 'shuttle', 'lift', 'lifts', 'liftRoles', 'liftLoads', 'bufferCapacity', 'queueCapacity', 'output', 'front', 'onStored', 'onRetrieved', 'policy', 'placement', 'rehandleTo']);
    for (const h of ['shuttle', 'lift'] as const) warnUnknownKeys((m) => sim.warn(m), `StorageAisle "${opts.id}" ${h}`, opts[h], ['speed', 'accel', 'handlingTime', ...(h > 'm' ? ['armSpeed', ...BAND_KEYS] : [])]);
    const id = opts.id;
    assertPoint(id, 'position', opts.position, true);
    assertFinite(id, 'yaw', opts.yaw);
    assertNode(id, 'output', opts.output, false);
    // Bounded like a scenario's (SCENARIO_LIMITS), so a typo is an error rather than an out-of-memory crash.
    assertBounded(id, 'levels', opts.levels, 1, SCENARIO_LIMITS.maxLevels);
    assertBounded(id, 'bays', opts.bays, 1, SCENARIO_LIMITS.maxBays);
    for (const k of ['bufferCapacity', 'queueCapacity', 'liftLoads'] as const) assertBounded(id, k, opts[k], 1, SCENARIO_LIMITS.maxCapacity);
    for (const h of ['shuttle', 'lift'] as const) if (opts[h] !== undefined && (opts[h] === null || typeof opts[h] !== 'object')) throw new TypeError(`"${id}": ${h} must be { speed?, accel?, handlingTime? }`);
    assertType(id, 'onStored', opts.onStored, 'function');
    assertType(id, 'onRetrieved', opts.onRetrieved, 'function');
    assertBounded(id, 'depth', opts.depth, 1, 8);
    if (opts.lifts !== undefined && opts.lifts !== 1 && opts.lifts !== 2) throw new Error(`"${id}": lifts must be 1 or 2 (got ${opts.lifts})`);
    if (opts.liftRoles !== undefined && opts.liftRoles !== 'split' && opts.liftRoles !== 'both') throw new Error(`"${id}": liftRoles must be "split" or "both"`);
    for (const k of ['bayPitch', 'slotDepth', 'levelHeight', 'tierHeight', 'aisleWidth'] as const) assertPositive(id, k, opts[k]);
    assertBounded(id, 'tiers', opts.tiers, 1, 8);
    assertBounded(id, 'bayGroup', opts.bayGroup, 1, SCENARIO_LIMITS.maxBays);
    assertNonNegative(id, 'uprightGap', opts.uprightGap);
    assertFinite(id, 'slotOffset', opts.slotOffset);
    for (const k of ['firstLevel', 'transferHeight', 'feedX', 'bufferBeside'] as const) assertFinite(id, k, opts[k]);
    if (opts.inSide !== undefined && opts.inSide ** 2 !== 1) throw new RangeError(`"${id}": inSide must be 1 or -1`);
    assertNonNegative(id, 'frontLength', opts.frontLength);
    for (const h of ['shuttle', 'lift'] as const) {
      assertPositive(id, `${h}.speed`, opts[h]?.speed);
      assertPositive(id, `${h}.accel`, opts[h]?.accel);
      assertNonNegative(id, `${h}.handlingTime`, opts[h]?.handlingTime);
    }
    assertPositive(id, 'shuttle.armSpeed', opts.shuttle?.armSpeed);
    if (opts.shuttle?.armSpeed! > 20) throw new RangeError(`"${id}": shuttle.armSpeed must be at most 20 m/s (got ${opts.shuttle!.armSpeed})`);
    this.policy = checkPolicy((m) => sim.warn(m), `StorageAisle "${id}"`, id, opts.policy, ['store', 'retrieve', 'lift', 'shuttle', 'passThrough']);
    this.frame = { origin: { ...opts.position }, yaw: opts.yaw ?? 0 };
    this.levels = opts.levels ?? 8;
    this.bays = opts.bays ?? 20;
    this.depth = opts.depth ?? 1;
    this.bayPitch = opts.bayPitch ?? 0.75;
    this.slotDepth = opts.slotDepth ?? 0.65;
    this.firstLevel = opts.firstLevel ?? 0.6;
    this.levelHeight = opts.levelHeight ?? 0.5;
    this.tiers = opts.tiers ?? 1;
    this.tierHeight = opts.tierHeight ?? this.levelHeight / this.tiers;
    this.bayGroup = opts.bayGroup ?? this.bays;
    this.uprightGap = opts.uprightGap ?? 0;
    this.aisleWidth = opts.aisleWidth ?? 1;
    this.slotOffset = opts.slotOffset ?? 0;
    this.transferHeight = opts.transferHeight ?? 0.8;
    this.bufferCapacity = opts.bufferCapacity ?? 2;
    this.liftLoads = Math.max(1, Math.floor(opts.liftLoads ?? 1));
    this.queueCapacity = opts.queueCapacity ?? 3;
    this.output = opts.output;
    this.liftHalf = this.liftLoads > 1 ? ((this.liftLoads - 1) / 2) * LIFT_PITCH + 0.35 : 0.4;
    const liftX0 = this.liftHalf - 0.4;
    this.liftX = opts.feedX ?? liftX0;
    this.feedX = opts.feedX ?? -0.8;
    this.beside = opts.bufferBeside !== undefined;
    this.bufferZ = opts.bufferBeside ?? SIDE_OFFSET;
    const fbp = feedBesideProblem(opts.feedBeside, this.beside);
    if (fbp) throw new RangeError(`"${id}": feedBeside ${fbp}`);
    this.feedBeside = opts.feedBeside === true;
    this.inZ = (opts.inSide ?? -1) * (this.feedBeside ? this.bufferZ : SIDE_OFFSET);
    // a buffer's load (at most slotDepth across) clear of the shuttle's lane, no further out than the rack's back, at most 10 m
    const besideProblem = this.beside && bufferBesideProblem(this.bufferZ, this.aisleWidth / 2, this.slotDepth, this.depth, 'aisleWidth / 2');
    if (besideProblem) throw new RangeError(`"${id}": bufferBeside ${besideProblem}`);
    // (the buffers start behind the lift, as far from it as without feedX)
    this.bufferX = 0.8 + liftX0 + Math.max(liftX0, this.liftX);
    this.handoverX = this.bufferX + this.bufferCapacity * BUFFER_PITCH;
    this.frontLength = Math.max(opts.frontLength ?? 3, this.handoverX + 0.5);
    if (this.frontLength > SCENARIO_LIMITS.maxExtent) throw new RangeError(`"${id}": the front would be ${Math.round(this.frontLength)} m long; check frontLength, liftLoads and bufferCapacity`);
    // An option given as undefined keeps its default (spreading it would override the default with undefined).
    this.shuttleSpec = { speed: opts.shuttle?.speed ?? 2, accel: opts.shuttle?.accel ?? 2, handlingTime: opts.shuttle?.handlingTime ?? 3, ...(opts.shuttle?.armSpeed !== undefined ? { armSpeed: opts.shuttle.armSpeed } : {}) };
    this.liftSpec = { speed: opts.lift?.speed ?? 3, accel: opts.lift?.accel ?? 2, handlingTime: opts.lift?.handlingTime ?? 1.5 };

    const n = this.levels * 2 * this.bays * this.tiers * this.depth;
    this.slots = new Array<Load | null>(n).fill(null);
    this.reserved = new Array<boolean>(n).fill(false);
    this.inBuf = Array.from({ length: this.levels }, () => []);
    this.outBuf = Array.from({ length: this.levels }, () => []);
    this.inBufReserved = new Array<number>(this.levels).fill(0);
    this.outBufReserved = new Array<number>(this.levels).fill(0);
    this.startedAt = sim.time;
    this.inSplit = new TimeSplit(sim.time);
    this.outSplit = new TimeSplit(sim.time);
    this.storedBy = Array.from({ length: this.levels }, () => 0);
    this.retrievedBy = Array.from({ length: this.levels }, () => 0);

    const liftCount = opts.lifts ?? 1;
    const both = (this.liftsBoth = opts.liftRoles === 'both');
    const mkLift = (role: Lift['role'], z: number): Lift => ({
      mover: new Mover(this.transferHeight, this.liftSpec),
      role,
      z,
      busy: new BusyTracker(sim.time),
      split: new TimeSplit(sim.time),
      active: false,
      preferOut: false,
      down: false,
    });
    this.liftList =
      liftCount === 2 ? [mkLift(both ? 'both' : 'in', this.inZ), mkLift(both ? 'both' : 'out', -this.inZ)] : [mkLift('both', 0)];
    // the lift(s) at feedX stand by the feeds or in their line: loads wait behind the carriages (the first place clear of them)
    if (opts.feedX !== undefined) this.feedX -= Math.ceil((this.liftHalf + 0.27) / BUFFER_PITCH) * BUFFER_PITCH;
    this.shuttleList = Array.from({ length: this.levels }, () => ({
      mover: new Mover(this.handoverX, this.shuttleSpec),
      busy: new BusyTracker(sim.time),
      split: new TimeSplit(sim.time),
      retrieveQueue: [],
      active: false,
      preferRetrieve: true,
      down: false,
    }));
    sim.add(this);
    if (opts.front !== undefined) {
      const f = aisleExtensions.front;
      if (!f) throw new Error(`"${id}": front lanes are not in this script; import openflow3d (or use openflow3d.js, a worker script or a page script)`);
      f(this, opts.front);
    }
    const sb = opts.shuttle;
    if (opts.depth! > 2 || opts.placement || opts.rehandleTo || sb?.deepTime !== undefined) {
      const f = aisleExtensions.deep;
      if (!f) throw new Error(`"${id}": racks more than two deep, placement, rehandleTo and shuttle.deepTime are not in this script; import openflow3d (or use openflow3d.js, a worker script or a page script)`);
      f(this, opts);
    }
    if (sb && BAND_KEYS.some((k) => sb[k] !== undefined)) {
      const f = aisleExtensions.bands;
      if (!f) throw new Error(`"${id}": shuttles that serve several levels are not in this script; import openflow3d (or use openflow3d.js, a worker script or a page script)`);
      f(this, sb);
    }
  }

  // ------------------------------------------------------------ geometry

  get slotCount(): number {
    return this.slots.length;
  }

  /** Number of loads stored in slots. */
  get stored(): number {
    return this.storedCount;
  }

  levelY(level: number): number {
    return this.firstLevel + level * this.levelHeight;
  }

  /** The height of a load on `level`'s shuttle and buffers. */
  private loadY(level: number): number {
    return this.levelY(level) + this.slotOffset;
  }

  bayX(bay: number): number {
    return this.frontLength + (bay + 0.5) * this.bayPitch + Math.floor(bay / this.bayGroup) * this.uprightGap;
  }

  /** Length of the rack along the aisle, from the first bay to the last. */
  get rackLength(): number {
    return this.bays * this.bayPitch + Math.floor((this.bays - 1) / this.bayGroup) * this.uprightGap;
  }

  slotIndex(a: SlotAddress): number {
    const sideIdx = a.side < 0 ? 0 : 1;
    return (((a.level * 2 + sideIdx) * this.bays + a.bay) * this.tiers + (a.tier ?? 0)) * this.depth + a.deep;
  }

  slotAddress(slot: number): SlotAddress {
    const deep = slot % this.depth;
    let r = (slot - deep) / this.depth;
    const tier = r % this.tiers;
    r = (r - tier) / this.tiers;
    const bay = r % this.bays;
    r = (r - bay) / this.bays;
    const sideIdx = r % 2;
    const level = (r - sideIdx) / 2;
    return { level, side: sideIdx === 0 ? -1 : 1, bay, deep, tier };
  }

  /** Local coordinates of a slot centre: [x along aisle, y height, z across]. */
  slotLocal(slot: number): [number, number, number] {
    const a = this.slotAddress(slot);
    const z = a.side * (this.aisleWidth / 2 + (a.deep + 0.5) * this.slotDepth);
    return [this.bayX(a.bay), this.levelY(a.level) + this.slotOffset + (a.tier ?? 0) * this.tierHeight, z];
  }

  /** Lift states for rendering: local z and current height. */
  liftStates(): { z: number; y: number; role: string; down: boolean }[] {
    const t = this.sim.time;
    return this.liftList.map((l) => ({ z: l.z, y: l.mover.positionAt(t), role: this.roleOf(l), down: l.down }));
  }

  get liftCount(): number {
    return this.liftList.length;
  }

  /** The role a lift is playing now: once another lift is down and has finished its trip, the rest serve both directions. */
  private roleOf(lift: Lift): Lift['role'] {
    if (lift.role !== 'both' && this.liftList.some((l) => l !== lift && l.down && !l.active)) return 'both';
    return lift.role;
  }

  isLiftDown(i: number): boolean {
    return this.liftList[i]?.down ?? false;
  }

  isShuttleDown(level: number): boolean {
    return this.shuttleList[level]?.down ?? false;
  }

  /** Take a lift out of service (it finishes its current move, then parks at the bottom) or back in. */
  setLiftDown(i: number, down: boolean): void {
    const l = this.liftList[i];
    if (!l || l.down === down) return;
    l.down = down;
    if (down && !l.active) this.park(l);
    this.dispatch();
  }

  /** Take a level's shuttle out of service (it finishes its current task first) or back in. */
  setShuttleDown(level: number, down: boolean): void {
    const sh = this.shuttleList[level];
    if (!sh || sh.down === down) return;
    sh.down = down;
    this.dispatch();
  }

  /** Withdraw a retrieval request that has not started yet. Returns true if it was withdrawn. */
  cancelRetrieve(load: Load): boolean {
    const s = this.spot.get(load);
    if (!s || s.k !== 'slot' || !this.requested.has(load)) return false;
    const q = (this.shuttleList[this.slotAddress(s.slot).level] as Shuttle).retrieveQueue;
    const i = q.indexOf(load);
    if (i < 0) return false;
    q.splice(i, 1);
    this.requested.delete(load);
    return true;
  }

  /** Requested loads still waiting in their level's queue. */
  pendingRetrievals(): Load[] {
    return this.shuttleList.flatMap((s) => s.retrieveQueue);
  }

  /** Level a stored load is on, or -1. */
  levelOf(load: Load): number {
    const s = this.spot.get(load);
    return s && s.k === 'slot' ? this.slotAddress(s.slot).level : -1;
  }

  private park(l: Lift): void {
    this.moveThen(l.mover, 0, () => {});
  }

  /** Current position of each level's shuttle along the aisle (local x). */
  shuttlePositions(): number[] {
    const t = this.sim.time;
    return this.shuttleList.map((s) => s.mover.positionAt(t));
  }

  /**
   * Each shuttle, for drawing (since 1.4): one per level, or with shuttles that serve several levels one per shuttle in
   * `shuttleBands` order, climbing the rack or riding a lift between levels.
   */
  shuttleStates(): AisleShuttleState[] {
    return this.shuttlePositions().map((x, level) => ({ x, y: this.levelY(level), z: 0, level }));
  }

  /**
   * The lift for shuttles only (`shuttle.changeLift`, since 1.4), for drawing: where it stands along the aisle and the
   * height of the level its deck is at, in the aisle's frame; null without one.
   */
  shuttleLiftState(): { x: number; y: number } | null {
    return null;
  }

  /** Seconds a lift has been busy so far. */
  liftBusyTime(i: number): number {
    return this.liftList[i]?.busy.busyTime(this.sim.time) ?? 0;
  }

  /** Seconds a level's shuttle has been busy so far. */
  shuttleBusyTime(level: number): number {
    return this.shuttleList[level]?.busy.busyTime(this.sim.time) ?? 0;
  }

  liftUtilisation(i: number): number {
    const l = this.liftList[i];
    return l ? l.busy.utilisation(this.sim.time) : 0;
  }

  shuttleUtilisation(level: number): number {
    const s = this.shuttleList[level];
    return s ? s.busy.utilisation(this.sim.time) : 0;
  }

  /**
   * What limits the aisle so far: each shuttle's, lift's and front place's time split into busy, blocked, starved,
   * waiting and down; each group's score (busy plus blocked share of its most active member); `limitedBy`, the group
   * with the highest score and any other within `margin` (default 0.05, five percentage points), or `['work']` when
   * none is busy or blocked half the time; and storages and retrievals per hour per level and per shuttle
   * (docs/equipment.md, "What limits an aisle").
   */
  limits(opts: { margin?: number } = {}): AisleLimits {
    const t = this.sim.time;
    return aisleLimits({
      aisle: this.id, elapsed: t - this.startedAt, margin: opts.margin,
      shuttles: this.shuttleList.map((s) => s.split.read(t)), lifts: this.liftList.map((l) => l.split.read(t)),
      infeed: this.inSplit.read(t), outfeed: this.outSplit.read(t),
      stored: this.storedBy.slice(), retrieved: this.retrievedBy.slice(),
    });
  }

  /**
   * With front lanes (since 1.4): the name of the lane ("F2") whose in- or out-feed `load` is on, where `locate` says
   * `infeed` or `outfeed`; else null.
   */
  laneOf(_load: Load): string | null {
    return null;
  }

  /** Where a load is inside this aisle (or null if it is not here). With front lanes, `index` is the place on its lane (`laneOf`). */
  locate(load: Load): AisleSpot | null {
    const s = this.spot.get(load);
    if (!s) return null;
    switch (s.k) {
      case 'infeed':
        return { at: 'infeed', index: this.infeed.indexOf(load) };
      case 'outfeed':
        return { at: 'outfeed', index: this.outfeed.indexOf(load) };
      case 'lift':
        return { at: 'lift', lift: s.lift };
      case 'inBuffer':
        return { at: 'inBuffer', level: s.level, index: (this.inBuf[s.level] as Load[]).indexOf(load) };
      case 'outBuffer':
        return { at: 'outBuffer', level: s.level, index: (this.outBuf[s.level] as Load[]).indexOf(load) };
      case 'shuttle':
        return { at: 'shuttle', level: s.level };
      case 'slot':
        return { at: 'slot', slot: s.slot };
    }
  }

  poseOf(load: Load, out: Pose): Pose {
    const t = this.sim.time;
    const [lx, ly, lz] = this.seenLocal(load, t);
    // A load that fits a bay only crosswise stands crosswise in the rack (slots, shuttle, buffers) and, with
    // frontCrosswise, in the feeds and on the lifts too.
    const k = this.spot.get(load)?.k;
    const cross = k !== undefined && (this.opts.frontCrosswise || /^(slot|shuttle|inBuffer|outBuffer)$/.test(k));
    return toWorld(this.frame, lx, ly, lz, out, cross ? this.crossYaw(load) : 0);
  }

  /**
   * Where a load is seen, in the aisle's frame: its place, or on its way between two places. A shuttle pulls a tote
   * in or pushes it out square to the aisle while it stands still: along the conveyor first when coming off a buffer,
   * across first when leaving the shuttle; never diagonally through its front. Every move starts where the load was
   * seen when it began.
   */
  private seenLocal(load: Load, t: number): [number, number, number] {
    const x = this.xfer.get(load);
    if (!x || t < x.t0) return this.localPose(load, t);
    // a move that has ended leaves the load at its end until the load takes its new place
    if (t >= x.t0 + x.h) return this.spot.get(load) === x.spot ? x.to() : this.localPose(load, t);
    // the split between the two legs (k1) is fixed when the move starts: a place moving meanwhile moves the end of the
    // second leg, not the moment the legs change over
    // a telescopic handler pulls only once its arms are out and its finger is down, and after a push reaches back with
    // the load already in place
    const r = (t - x.t0) / x.h, u0 = !x.arm ? r : x.arm.pull ? Math.max(0, (r - x.arm.kr) / (1 - x.arm.kr)) : Math.min(1, r / (1 - x.arm.kr));
    const a = x.from, b = x.to(), k1 = x.k1, across = x.zFirst;
    // A change of height between the shuttle's deck and a slot (an upper tier) is made on the deck, as a shuttle's
    // load handler does: lifted (or lowered) first and then pushed in when storing, pulled out at the slot's height
    // and then lowered onto the deck when retrieving. Changing height on the way in or out would take the load
    // through the slot in front of it (a double-deep rack's front tote on the tier below). The height's share of the
    // move's time is its share of the distance; moves with neither end on the deck change height all the way.
    const dy = Math.abs(b[1] - a[1]), dxz = Math.abs(b[0] - a[0]) + Math.abs(b[2] - a[2]), onDeck = (q: number[]) => Math.abs(q[2]!) < 1e-6;
    // A short move starts and stops smoothly, peaking at 1.5 times its mean speed. A long one (a lift setting several
    // loads down along a buffer on its far side) blends in a steady speed so as to peak at 4.6 m/s (0.28 m in the up to
    // 0.06 s between two looks 0.05 s apart, on the simulation's 0.02 s steps), or moves steadily all the way if its
    // mean speed is more: k = 2 × (4.6 m/s ÷ mean speed − 1), from 0 to 1.
    const k = Math.max(0, Math.min(1, (9.2 * x.h) / (dy + dxz) - 2)), ease = (v: number) => k * v * v * (3 - 2 * v) + (1 - k) * v;
    const kv = dy > 1e-3 && dxz > 1e-6 && onDeck(a) !== onDeck(b) ? dy / (dy + dxz) : 0, first = kv > 0 && onDeck(a);
    const fy = kv === 0 ? ease(u0) : first ? ease(Math.min(1, u0 / kv)) : ease(Math.max(0, (u0 - (1 - kv)) / kv));
    const u = kv === 0 ? u0 : first ? Math.max(0, (u0 - kv) / (1 - kv)) : Math.min(1, u0 / (1 - kv));
    const f1 = ease(k1 > 0 ? Math.min(1, u / k1) : 1), f2 = ease(k1 < 1 ? Math.max(0, (u - k1) / (1 - k1)) : 1);
    return [a[0] + (b[0] - a[0]) * (across ? f2 : f1), a[1] + (b[1] - a[1]) * fy, a[2] + (b[2] - a[2]) * (across ? f1 : f2)];
  }

  /**
   * The arms of the shuttle serving `level` at time `t` (now by default), with `shuttle.armSpeed` (else null):
   * `reach`, metres the arms stand out from the deck across the aisle (signed, on the aisle's local z; 0 retracted);
   * `fingerNeg` and `fingerPos`, whether the finger at the arms' −z and +z end is down. A telescopic load handler: the fingers at
   * the arms' ends, 0.49 m either side of the deck's middle, hold a load between them on the deck; the one beyond a
   * load pulls it in, the one behind it pushes it out.
   */
  armAt(level: number, t = this.sim.time): { reach: number; fingerNeg: boolean; fingerPos: boolean } | null {
    const as = this.shuttleSpec.armSpeed;
    if (!as) return null;
    const arm = (reach: number, neg: boolean, pos: boolean) => ({ reach, fingerNeg: neg, fingerPos: pos });
    for (const [load, x] of this.xfer) {
      const m = x.arm;
      if (m?.level !== level || t < x.t0 || t >= x.t0 + x.h) continue;
      // the empty reach (pull: before the load moves; push: after it is in place), its finger down for the last of it
      const out = (m.pull ? x.from : x.to())[2], s = Math.sign(out), ht = m.kr * x.h, e = m.pull ? t - x.t0 : x.t0 + x.h - t;
      if (e >= ht) return m.pull ? arm(this.seenLocal(load, t)[2], s < 0, s > 0) : arm(this.seenLocal(load, t)[2], s > 0, s < 0);
      const k = Math.min(1, e / (ht - FINGER_TIME || 1e-9)), dn = m.pull && e >= ht - FINGER_TIME;
      return arm(out * k * k * (3 - 2 * k), dn && s < 0, dn && s > 0);
    }
    // riding the deck between moves: held between both fingers
    for (const [load, sp] of this.spot) {
      const x = this.xfer.get(load);
      if (sp.k === 'shuttle' && sp.level === level && (!x || t >= x.t0 + x.h)) return arm(0, true, true);
    }
    return arm(0, false, false);
  }


  /**
   * A level's in-buffer place `i` (0 is the one the shuttle takes next) and out-buffer place `i` (0 is the one the lift
   * takes next), in the aisle's frame: [x, z]. With `bufferBeside` the in-buffer's place 0 is opposite the shuttle's
   * stop (`handoverX`), and the out-buffer's place 0 at the lift end (`bufferX`), as without it.
   */
  inBufferPlace(i: number): [number, number] {
    return [this.handoverX - (this.beside ? i : i + 1) * BUFFER_PITCH, Math.sign(this.inZ) * this.bufferZ];
  }
  outBufferPlace(i: number): [number, number] {
    return [this.bufferX + i * BUFFER_PITCH, -Math.sign(this.inZ) * this.bufferZ];
  }
  /** Where a lift sets the `j`-th of `n` loads down on an in-buffer holding `len` (bufferBeside: from its lift end). */
  private inDrop(len: number, n: number, j: number): [number, number] {
    return this.inBufferPlace(this.beside ? this.bufferCapacity - n + 1 + j : len + j);
  }
  /** bufferBeside: a lift sets loads down on a level's in-buffer once those last set down there have moved off its lift end. */
  private entry(level: number, go: () => void): void {
    if (!this.beside) return go();
    const w = (this.entryAt[level] ?? 0) - this.sim.time;
    if (w > 0) return this.after(w, () => this.entry(level, go));
    this.entryAt[level] = this.sim.time + this.liftSpec.handlingTime + 1;
    go();
  }
  private readonly entryAt: number[] = [];
  /** Where a shuttle sets a load down on an out-buffer holding `len` (bufferBeside: opposite its stop). */
  private outDrop(len: number): [number, number] {
    return this.beside ? [this.handoverX, -Math.sign(this.inZ) * this.bufferZ] : this.outBufferPlace(len);
  }

  /**
   * Inside the rack a load that fits a bay only crosswise (longer than `bayPitch`, its width within it) stands
   * across the aisle, as it lies in its slot; others keep the aisle's heading.
   */
  private crossYaw(load: Load): number {
    return load.length > this.bayPitch + 1e-9 && (load.width ?? 0) <= this.bayPitch + 1e-9 ? Math.PI / 2 : 0;
  }

  /** Where a load is in the aisle's own frame (x along the aisle, z across it). */
  private localPose(load: Load, t: number): [number, number, number] {
    const s = this.spot.get(load);
    if (!s) return [0, 0, 0];
    const y = 'level' in s ? this.loadY(s.level) : this.transferHeight;
    switch (s.k) {
      case 'infeed':
        return [this.feedX - this.infeed.indexOf(load) * BUFFER_PITCH, y, this.inZ];
      case 'outfeed':
        // First out, furthest out: the first load waits at the far end, the output's end, and later ones (and the
        // places booked for loads on their way) nearer the lift; a load leaving moves straight on to the output
        return [this.feedX - (this.outfeed.length + this.outfeedReserved - 1 - this.outfeed.indexOf(load)) * BUFFER_PITCH, y, -this.inZ];
      case 'lift': {
        // Several loads ride side by side along the aisle.
        const l = this.liftList[s.lift] as Lift;
        return this.liftPlace(l, s.i, l.mover.positionAt(t));
      }
      case 'inBuffer':
        // First in, first out: the shuttle takes index 0, so it waits nearest the shuttle (a tote arriving from the
        // lift stops behind the ones already there instead of passing through them).
        { const [x, z] = this.inBufferPlace((this.inBuf[s.level] as Load[]).indexOf(load)); return [x, y, z]; }
      case 'outBuffer':
        { const [x, z] = this.outBufferPlace((this.outBuf[s.level] as Load[]).indexOf(load)); return [x, y, z]; }
      case 'shuttle':
        return [(this.shuttleList[s.level] as Shuttle).mover.positionAt(t), y, 0];
      case 'slot':
        return this.slotLocal(s.slot);
    }
  }

  /** The load moves from where it is to `to` (aisle frame) over the next `h` seconds, while a shuttle handles it. */
  private transfer(load: Load, h: number, to: [number, number, number] | (() => [number, number, number]), from?: [number, number, number], armLevel?: number): void {
    for (const [l, x] of this.xfer) if (this.sim.time >= x.t0 + x.h && this.spot.get(l) !== x.spot) this.xfer.delete(l);
    if (!(h > 0)) return;
    const f = typeof to === 'function' ? to : () => to, a = from ?? this.seenLocal(load, this.sim.time), b = f(), la = Math.abs(b[0] - a[0]), lz = Math.abs(b[2] - a[2]);
    // a shuttle's telescopic handler (armSpeed): the share of the handling time its arms reach out empty (a pull) or back
    // empty (a push), and its finger drops or lifts, between the deck (z 0) and a place beside it
    const as = this.shuttleSpec.armSpeed, onDeck = Math.abs(a[2]) < 1e-6, offDeck = Math.abs(b[2]) < 1e-6;
    const arm = armLevel !== undefined && as !== undefined && as > 0 && onDeck !== offDeck ? { level: armLevel, pull: !onDeck, kr: Math.min(0.6, (lz / as + FINGER_TIME) / h) } : undefined;
    // across first from the deck, and (bufferBeside) into a buffer in the rack line, by the lift: buffers carry loads
    // along the rack line to and from the lifts, clear of the shuttle's stop
    // and between the two sides always across by the lifts, through the other lift's line (`moveThen`): from a lift across
    // first, onto one along first; never along a line through the buffers or the feed beside it
    const zFirst = onDeck || (a[2] * b[2] < 0 ? this.spot.get(load)?.k === 'lift' : this.beside && Math.abs(Math.abs(b[2]) - this.bufferZ) < 1e-6);
    this.xfer.set(load, { t0: this.sim.time, h, to: f, k1: la + lz > 1e-9 ? (zFirst ? lz : la) / (la + lz) : 0, from: a, spot: this.spot.get(load), arm, zFirst });
  }

  /**
   * Changes a feed or buffer queue; the loads in it (and those `joining` it) move on to their new places instead of
   * jumping there.
   */
  private shifting(list: Load[], change: () => void, joining: Load[] = []): void {
    const t = this.sim.time, was = [...list, ...joining].map((l) => [l, this.seenLocal(l, t), joining.includes(l) ? NaN : this.localPose(l, t)[0]] as const);
    change();
    for (const [l, a, place] of was) {
      const b = this.localPose(l, t), d = Math.abs(b[0] - a[0]) + Math.abs(b[2] - a[2]);
      // (a load whose place is the same goes on with the move it is on)
      if (list.includes(l) && place !== b[0] && d > 1e-6) this.transfer(l, d / QUEUE_SPEED, () => this.localPose(l, this.sim.time), a);
    }
  }

  /** Seconds left of `load`'s move to its place (0: none, or ended). */
  private left(load: Load): number {
    const x = this.xfer.get(load);
    return x ? x.t0 + x.h - this.sim.time : 0;
  }

  /** All of a lift's places at height `y`. */
  private liftPlaces(lift: Lift, y: number): [number, number, number][] {
    return Array.from({ length: this.liftLoads }, (_, i) => this.liftPlace(lift, i, y));
  }

  /** A lift's place for the `i`-th load it carries, in the aisle's frame, at height `y`. */
  private liftPlace(lift: Lift, i: number, y: number): [number, number, number] {
    return [this.liftX + (i - (this.liftLoads - 1) / 2) * LIFT_PITCH, y, lift.z];
  }

  // ------------------------------------------------------------ inventory

  private freeUnreserved(): number {
    return this.slots.length - this.storedCount - this.reservedCount + this.aloft;
  }

  /**
   * Put a load straight into a slot (for setting up initial inventory): `slot`
   * (a whole-number slot index) or the first free one. Throws for a load that
   * is already here, one that doesn't fit the slots (`fits`), or a slot that
   * isn't a whole number in range.
   */
  place(load: Load, slot?: number): number {
    if (typeof load?.log !== 'function') throw new TypeError(`"${this.id}": place needs a load`);
    if (slot !== undefined && !(Number.isInteger(slot) && slot >= 0 && slot < this.slots.length)) throw new RangeError(`"${this.id}": place: slot must be a whole number below ${this.slots.length} (got ${slot})`);
    if (load.holder || this.spot.has(load)) throw new Error(`"${this.id}": place: load ${load.id} is already held`);
    if (!this.fits(load)) throw new RangeError(`"${this.id}": place: load ${load.id} doesn't fit the slots`);
    const target = slot ?? this.chooseFreeSlot(null);
    if (target === null || target < 0 || target >= this.slots.length) throw new Error(`${this.id}: no free slot`);
    if (this.slots[target] || this.reserved[target]) throw new Error(`${this.id}: slot ${target} is not free`);
    this.slots[target] = load;
    this.storedCount++;
    load.holder = this;
    this.spot.set(load, { k: 'slot', slot: target });
    load.log(this.sim.time, this.id, 'stored');
    return target;
  }

  /**
   * Fill `count` random free slots with new loads (uses the simulation RNG).
   * `count` must be a whole number, 0 or more (anything else throws). Asking
   * for more than there are free slots fills them all and raises a
   * `sim.warn`ing; the returned list holds the loads actually stored.
   */
  fill(count: number, make: (i: number) => Parameters<Simulation['createLoad']>[0] = () => ({})): Load[] {
    const free: number[] = [];
    for (let i = 0; i < this.slots.length; i++) if (!this.slots[i] && !this.reserved[i]) free.push(i);
    if (!(Number.isInteger(count) && count >= 0)) throw new RangeError(`"${this.id}": fill count must be a whole number, 0 or more (got ${count})`);
    if (count > free.length) this.sim.warn(`"${this.id}": fill(${count}) asks for more loads than the ${free.length} free slots (of ${this.slots.length}); it stores ${free.length}`);
    if (typeof make !== 'function') throw new TypeError(`"${this.id}": fill's make must be a function of the index`);
    const out: Load[] = [];
    // Draw the k-th of the remaining free slots, as `free.splice(k, 1)` would,
    // but through a Fenwick tree of "still free" flags, so filling a large aisle
    // (200 levels × 5000 bays) is O(n log n) and not O(n²). Same draws, same slots.
    const n = free.length;
    const tree = new Int32Array(n + 1);
    for (let i = 1; i <= n; i++) {
      tree[i]! += 1;
      const j = i + (i & -i);
      if (j <= n) tree[j]! += tree[i]!;
    }
    let top = 1;
    while (top * 2 <= n) top *= 2;
    let left = n;
    for (let i = 0; i < count && left; i++) {
      const k = Math.floor(this.sim.rng.next() * left);
      // Smallest index whose prefix count is k + 1.
      let pos = 0;
      let rem = k + 1;
      for (let step = top; step; step >>= 1) {
        if (pos + step <= n && tree[pos + step]! < rem) {
          pos += step;
          rem -= tree[pos]!;
        }
      }
      for (let j = pos + 1; j <= n; j += j & -j) tree[j]! -= 1;
      left--;
      const slot = free[pos] as number;
      const load = this.sim.createLoad(make(i), this.id);
      if (!this.fits(load)) {
        this.sim.removeLoad(load);
        throw new RangeError(`"${this.id}": fill: load ${i} is ${load.length} × ${load.width} × ${load.height} m, too big for the slots (${this.bayPitch} × ${this.slotDepth} m, ${this.levelHeight} m high)`);
      }
      this.place(load, slot);
      out.push(load);
    }
    return out;
  }

  /** Places with nothing in them and nothing on its way to them. */
  get freePlaces(): number {
    return this.freeUnreserved();
  }

  /**
   * Hold a load back, such as a damaged one: `retrieveWhere` and `available`
   * pass it over until `unhold`. One already requested still comes out, and
   * `retrieve` still fetches it.
   */
  hold(load: Load, reason: string): void {
    this.held.set(load, reason);
  }

  unhold(load: Load): void {
    this.held.delete(load);
  }

  /** Why a load is held back, if it is. */
  heldFor(load: Load): string | undefined {
    return this.held.get(load);
  }

  /** Loads currently stored in slots, not yet requested for retrieval and not held back. */
  available(): Load[] {
    const out: Load[] = [];
    for (const l of this.slots) if (l && !this.requested.has(l) && !this.held.has(l)) out.push(l);
    return out;
  }

  /**
   * Request retrieval of a stored load. Optionally set its destination.
   * Returns false if the load is not stored here or is already requested.
   */
  retrieve(load: Load, dest?: string | null): boolean {
    const s = this.spot.get(load);
    if (!s || s.k !== 'slot' || this.requested.has(load)) return false;
    if (dest !== undefined) load.dest = dest;
    this.requested.add(load);
    const level = this.slotAddress(s.slot).level;
    (this.shuttleList[level] as Shuttle).retrieveQueue.push(load);
    this.dispatch();
    return true;
  }

  /** Retrieve the best-placed stored load matching `match` (least busy level, nearest bay). */
  retrieveWhere(match: (load: Load) => boolean, dest?: string | null): Load | null {
    if (typeof match !== 'function') throw new TypeError(`"${this.id}": retrieveWhere needs a function`);
    if (this.policy?.retrieve) {
      const candidates: RetrieveOption[] = [];
      for (let i = 0; i < this.slots.length; i++) {
        const l = this.slots[i];
        if (!l || this.requested.has(l) || this.held.has(l) || !match(l)) continue;
        const a = this.slotAddress(i);
        const sh = this.shuttleList[a.level] as Shuttle;
        if (sh.down) continue;
        candidates.push({ load: l, address: a, levelQueue: sh.retrieveQueue.length });
      }
      if (candidates.length) {
        const pick = this.policy.retrieve({ aisle: this, candidates }, this.context('retrieve'));
        if (pick !== undefined) {
          if (pick === null) return null;
          const c = candidates[pick];
          if (!c) throw new Error(`${this.id}: policy chose retrieval candidate ${pick} of ${candidates.length}`);
          this.retrieve(c.load, dest);
          return c.load;
        }
      }
    }
    let best: Load | null = null;
    let bestScore = Infinity;
    for (let i = 0; i < this.slots.length; i++) {
      const l = this.slots[i];
      if (!l || this.requested.has(l) || this.held.has(l) || !match(l)) continue;
      const a = this.slotAddress(i);
      const sh = this.shuttleList[a.level] as Shuttle;
      if (sh.down) continue;
      // Prefer quiet levels, then front positions (no relocation), then near bays.
      const score = sh.retrieveQueue.length * 1000 + a.deep * 100 + a.bay;
      if (score < bestScore) {
        bestScore = score;
        best = l;
      }
    }
    if (best) this.retrieve(best, dest);
    return best;
  }

  private chooseFreeSlot(level: number | null, exclude?: { bay: number; side: number; tier?: number }, store = false): number | null {
    const levels = level === null ? [...Array(this.levels).keys()] : [level];
    for (const lv of levels) {
      for (let bay = 0; bay < this.bays; bay++) {
        for (let tier = 0; tier < this.tiers; tier++) for (const side of [-1, 1] as const) {
          if (exclude && exclude.bay === bay && exclude.side === side && (exclude.tier ?? 0) === tier) continue;
          const front = this.slotIndex({ level: lv, side, bay, deep: 0, tier });
          const frontFree = !this.slots[front] && !this.reserved[front];
          if (this.depth === 2) {
            const back = this.slotIndex({ level: lv, side, bay, deep: 1, tier });
            // The deep position is reachable only past an empty front position.
            if (frontFree && !this.slots[back] && !this.reserved[back]) return back;
            // Don't block a load that is on its way to the deep position, nor (`store`) one that was asked for.
            const asked = store && this.requested.has(this.slots[back] as Load);
            if (frontFree && !this.reserved[back] && !asked) return front;
          } else if (frontFree) return front;
        }
      }
    }
    return null;
  }

  // ------------------------------------------------------------ FlowNode

  /** Load sizes already warned about as too big for the slots. */
  private readonly tooBig = new Set<string>();

  /**
   * True if a load of this size fits a storage slot: length and width within
   * `bayPitch` × `slotDepth` (either way round) and height within
   * `levelHeight`. Sizes the asker doesn't know are taken to fit.
   */
  fits(load: LoadSize): boolean {
    return this.sizeFits(load, 'fits: load');
  }

  /** `fits`, with errors naming the method asked (`fits`, `canAccept`). */
  private sizeFits(load: LoadSize, field: string): boolean {
    if (load === undefined) throw new TypeError(`"${this.id}": ${field} must be a load description (an object) (got nothing)`);
    assertSizes(this.id, field, load);
    const L = load.length;
    const W = load.width ?? 0;
    const H = load.height ?? 0;
    const flat = (L <= this.bayPitch + 1e-9 && W <= this.slotDepth + 1e-9) || (W <= this.bayPitch + 1e-9 && L <= this.slotDepth + 1e-9);
    return flat && H <= (this.tiers > 1 ? this.tierHeight : this.levelHeight) + 1e-9;
  }

  canAccept(_load: LoadSize): boolean {
    const load = _load;
    if (!this.sizeFits(load, 'canAccept: load')) {
      // Turned away for good: count it once per size, with a warning naming the sizes.
      const key = `${load.length}×${load.width ?? '?'}×${load.height ?? '?'}`;
      if (!this.tooBig.has(key)) {
        this.tooBig.add(key);
        this.sim.metrics.inc(`${this.id}.oversize`);
        this.sim.warn(`"${this.id}": a ${key} m load doesn't fit its slots (${this.bayPitch} × ${this.slotDepth} m, ${this.levelHeight} m high), so the aisle won't take it; it waits where it is. Make the slots bigger (bayPitch, slotDepth, levelHeight) or send it elsewhere`);
      }
      return false;
    }
    if (this.liftList.every((l) => l.down)) return false;
    // the load before it in the in-feed must have moved up to its place first, or the new one would roll into it
    const last = this.infeed.at(-1);
    if (last && this.seenLocal(last, this.sim.time)[0] < this.localPose(last, this.sim.time)[0] - 0.02) return false;
    // ... and a load a lift has just taken off it must be clear of the new one's place
    if (!this.clearOf([this.feedX - this.infeed.length * BUFFER_PITCH, this.transferHeight, this.inZ], load)) return false;
    return this.infeed.length < this.queueCapacity && this.storable() - this.infeed.length > 0;
  }

  /**
   * True when no load a lift has taken off an in-feed still stands in the place `at` (aisle frame) that `load` would
   * take: a lifted load is clear of it once it is a load's length (plus 2 cm) away along the floor, or a load's height
   * (plus 2 cm) above or below it. Loads no longer on a lift are forgotten.
   */
  private clearOf(at: [number, number, number], load: LoadSize): boolean {
    let clear = true;
    for (const l of this.lifted) {
      if (this.spot.get(l)?.k !== 'lift') this.lifted.delete(l);
      else if (near(this.seenLocal(l, this.sim.time), at, l, load)) clear = false;
    }
    for (const [lift, y] of this.holding) for (const r of this.liftPlaces(lift, y)) if (near(r, at, load, load)) clear = false;
    // (nor, at that height, while a lift waits to come down there: the loads waiting clear first)
    for (const y of this.waitingDown.values()) if (Math.abs(y - at[1]) < (load.height ?? 0) + 0.02) clear = false;
    // (nor, at any height, in the other lift's places while a lift is on a trip across its line)
    for (const { c } of this.liftList) if (c) for (const r of this.liftPlaces(c, at[1])) if (near(r, at, load, load)) clear = false;
    return clear;
  }

  /**
   * With `liftRoles: "both"`, a lift carrying `loads` must not come down onto loads waiting to come in: before it moves
   * to height `y` it waits until no waiting load stands in or moves up to its places there (no new load is let in at
   * that height meanwhile, so the others clear), then holds those places (no load is let in to them) until `go`'s
   * `release` is called, after its loads are handed on. Another lift that needs its height moves it aside (`moveThen`);
   * a lift that is down is waited for; if every other lift is waiting too, it goes on, so lifts never wait for each
   * other for ever.
   */
  private comeDown(lift: Lift, y: number, loads: readonly Load[], go: (release: () => void) => void): void {
    const t = this.sim.time, w = this.waitingDown;
    lift.x = undefined;
    if (
      this.liftsBoth &&
      this.inWay(lift, y, loads) &&
      this.liftList.some((l) => l !== lift && !w.has(l))
    ) {
      w.set(lift, y);
      lift.split.set(t, 'blocked');
      return this.after(0.05, () => this.comeDown(lift, y, loads, go));
    }
    if (!w.delete(lift) && !this.liftsBoth) return go(() => {});
    lift.split.set(t, 'busy');
    this.holding.set(lift, y);
    go(() => this.holding.delete(lift));
  }

  accept(load: Load): void {
    load.holder = this;
    this.infeed.push(load);
    this.readyAt.set(load, this.sim.time);
    this.spot.set(load, { k: 'infeed' });
    load.log(this.sim.time, this.id, 'enter');
    this.dispatch();
  }

  step(): void {
    this.releaseOutfeed();
    this.dispatch();
  }

  private releaseOutfeed(): void {
    const out = this.output;
    if (!out) return;
    while (this.outfeed.length) {
      const load = this.outfeed[0] as Load;
      if (!out.canAccept(load)) return;
      // (the others stay where they are: the first was the furthest out)
      this.outfeed.shift();
      this.spot.delete(load); this.xfer.delete(load);
      this.requested.delete(load);
      load.log(this.sim.time, this.id, 'retrieved');
      this.sim.metrics.mark(`${this.id}.retrieved`, this.sim.time);
      this.opts.onRetrieved?.(load, this.sim);
      out.accept(load);
      // the place stays physically taken until the load has moved its own size away at the speed of what took it
      const speed = (out as { speed?: unknown }).speed;
      if (typeof speed === 'number' && speed > 0) this.outClearAt = Math.max(this.outClearAt, this.sim.time + (Math.max(load.length, load.width ?? 0) + 0.05) / speed);
    }
  }

  /** When the last load handed out has cleared the outfeed place (see releaseOutfeed). */
  private outClearAt = -Infinity;

  // ------------------------------------------------------------ dispatching

  /** When each load became ready for a lift: it entered the infeed, or its level's out-buffer (for `liftRoles: "both"`). */
  private readonly readyAt = new WeakMap<Load, number>();
  private readonly liftsBoth: boolean;

  /** When the first load not yet claimed in `level`'s out-buffer became ready for a lift (Infinity: none). */
  private headAge(level: number): number {
    const l = (this.outBuf[level] as Load[]).find((x) => !this.claimed.has(x));
    return l ? this.readyAt.get(l)! : Infinity;
  }

  /** The oldest store waiting: [when it became ready, the height the lift takes it at], or [Infinity]. */
  private inHead(): number[] {
    const l = this.infeed.find((x) => !this.claimed.has(x));
    return l ? [this.readyAt.get(l)!, this.transferHeight] : [Infinity];
  }

  /**
   * The lifts in the order they pick work: by index; with `liftRoles: "both"` and both idle, the one nearer the oldest
   * job first (ties: a retrieval, then lift 0).
   */
  private liftOrder(): readonly Lift[] {
    const L = this.liftList, t = this.sim.time;
    if (!this.liftsBoth || !L[1] || L.some((l) => l.active || l.down)) return L;
    let [a, y] = this.inHead();
    for (let v = 0; v < this.levels; v++) if (this.headAge(v) <= a!) (a = this.headAge(v)), (y = this.loadY(v));
    const d = (l: Lift) => Math.abs(l.mover.positionAt(t) - y!);
    return a! < Infinity && d(L[1]) < d(L[0]!) ? [L[1], L[0]!] : L;
  }

  private dispatch(): void {
    const t = this.sim.time;
    for (const lift of this.liftOrder()) {
      // ("split": not while the other, doing a down lift's work, waits to reach across its line: it stays idle, so it is
      // moved aside, and the other goes first)
      if (!lift.active && !lift.down) !this.liftsBoth && this.liftList.some((o) => o.w === lift) ? lift.split.set(t, 'waiting') : this.dispatchLift(lift);
      else if (!lift.active) lift.split.set(t, 'down');
    }
    for (let lv = 0; lv < this.levels; lv++) {
      const sh = this.shuttleList[lv] as Shuttle;
      if (!sh.active && !sh.down) this.dispatchShuttle(sh, lv);
      else if (!sh.active) sh.split.set(t, 'down');
    }
    this.trackFront();
  }

  /** The infeed waits while it holds loads; the outfeed is blocked while `output` won't take its first load, busy while that place clears. */
  private trackFront(): void {
    const t = this.sim.time;
    this.inSplit.set(t, this.infeed.length ? 'waiting' : 'starved');
    if (this.outfeed.length) this.outSplit.set(t, 'blocked');
    else if (t < this.outClearAt) this.outSplit.set(t, 'busy', this.outClearAt);
    else this.outSplit.set(t, 'starved');
  }

  /** Announce a shuttle's or a lift's move of `load` within the aisle. */
  private begin(part: string, work: ActivityWork, load: Load): Activity | undefined {
    return this.sim.begin(() => ({ kind: 'move', work, actor: `${this.id}/${part}`, place: this.id, to: this.id, load: load.id, began: this.sim.time }));
  }

  /** Note in each record that it got as far as `at` now. */
  private note(acts: readonly (Activity | undefined)[], at: 'reached' | 'lifted' | 'delivered' | 'ended'): void {
    for (const a of acts) if (a) a[at] = this.sim.time;
  }

  private after(delay: number, fn: () => void): void {
    this.sim.schedule(delay, fn);
  }

  /**
   * Moves `m` to `target`, then calls `fn`. A lift doesn't move into the height where the other lift holds its line
   * (`x`). Given the place `z` (aisle frame) it hands `loads` to or from there: on the other lift's side, across that
   * lift's line, it first waits until the other's carriage is a load's height (plus 2 cm) or more from `target` and
   * won't pass it and, unless the other is idle or waiting, no other load waits on a feed or lane in its places there;
   * it then holds that line till it moves on. The other lift idle or waiting there (here or in `comeDown`) moves aside
   * out of the band.
   */
  private moveThen(m: Mover, target: number, fn: () => void, z = 0, loads: readonly Load[] = []): void {
    const L = this.liftList, l = L.find((k) => k.mover === m)!, o = L[1 - L.indexOf(l)]!, cut = (a: number, b: number, [c, H]: number[] = [0, -1]) => Math.min(a, b) < c! + H! && Math.max(a, b) > c! - H!;
    if (o && ((l.x = undefined), cut(m.positionAt(this.sim.time), target, o.x))) return this.after(0.05, () => this.moveThen(m, target, fn, z, loads));
    const go = (): void => {
      const t = this.sim.time, p = o.mover.positionAt(t), b = [target, (loads[0]?.height ?? 0) + 0.02], idle = (!o.active && !o.down) || o.w || this.waitingDown.has(o);
      // (sent aside: back first)
      if (m.target !== target) return this.moveThen(m, target, fn, z, loads);
      l.w = l.c = o;
      if (!cut(p, o.mover.target, b) && (idle || !this.inWay(o, target, loads))) return (l.w = false), (l.x = b), fn();
      if (idle && !o.mover.isMoving(t) && !o.x) (l.x = b), o.mover.start(t, target > b[1]! ? target - b[1]! - 0.01 : target + b[1]! + 0.01);
      this.after(0.05, go);
    };
    this.after(m.start(this.sim.time, target), z * o?.z > 0 ? go : fn);
  }

  /** True if a load waiting to come in, other than `loads`, stands in or moves up to `lift`'s places for `loads` at height `y`. */
  private inWay(lift: Lift, y: number, loads: readonly Load[]): boolean {
    const t = this.sim.time;
    return this.inQueues().some((q) => !loads.includes(q) && loads.some((c) => [this.seenLocal(q, t), this.localPose(q, t)].some((p) => this.liftPlaces(lift, y).some((r) => near(p, r, q, c)))));
  }


  /** Slots on `level` with nothing in them and nothing on its way to them. */
  private freeOn(level: number): number {
    const n = 2 * this.bays * this.depth;
    let free = 0;
    for (let i = level * n; i < (level + 1) * n; i++) if (!this.slots[i] && !this.reserved[i]) free++;
    return free;
  }

  /**
   * Free slots new loads may take. Double-deep: one on each level is kept free,
   * so a front load can always be moved aside for the deep load behind it.
   */
  private storable(): number {
    const free = this.freeUnreserved();
    // At least `free - levels`; count level by level only when that is near 0.
    if (this.depth !== 2 || free - this.levels > this.queueCapacity) return free - (this.depth === 2 ? this.levels : 0);
    let n = 0;
    for (let lv = 0; lv < this.levels; lv++) n += Math.max(0, this.freeOn(lv) - 1);
    return n;
  }

  /**
   * Slot on `level` a new load may be stored in. Double-deep: never in front of
   * a requested deep load, and never the level's last free slot (see `storable`).
   */
  private storeSlot(level: number): number | null {
    if (this.depth === 2 && this.freeOn(level) < 2) return null;
    return this.chooseFreeSlot(level, undefined, true);
  }

  /** Level for the next inbound load: room in its in-buffer, a free slot, least busy. */
  private pickInboundLevel(load?: Load): { level: number; slot: number } | null {
    if (this.policy?.store && load) {
      const options: StoreOption[] = [];
      for (let lv = 0; lv < this.levels; lv++) {
        const sh = this.shuttleList[lv] as Shuttle;
        if (sh.down) continue;
        const queued = (this.inBuf[lv] as Load[]).length + (this.inBufReserved[lv] as number);
        if (queued >= this.bufferCapacity) continue;
        const slot = this.storeSlot(lv);
        if (slot === null) continue;
        options.push({ level: lv, slot, address: this.slotAddress(slot), busy: queued + sh.retrieveQueue.length + (sh.active ? 1 : 0) });
      }
      const pick = this.policy.store({ aisle: this, load, options }, this.context('store'));
      if (pick !== undefined) {
        if (pick === null) return null;
        const o = options[pick];
        if (!o) throw new Error(`${this.id}: policy chose storage option ${pick} of ${options.length}`);
        return { level: o.level, slot: o.slot };
      }
    }
    let best: { level: number; slot: number } | null = null;
    let bestLoad = Infinity;
    for (let lv = 0; lv < this.levels; lv++) {
      if ((this.shuttleList[lv] as Shuttle).down) continue;
      const queued = (this.inBuf[lv] as Load[]).length + (this.inBufReserved[lv] as number);
      if (queued >= this.bufferCapacity) continue;
      const slot = this.storeSlot(lv);
      if (slot === null) continue;
      const sh = this.shuttleList[lv] as Shuttle;
      const busy = queued + sh.retrieveQueue.length + (sh.active ? 1 : 0);
      if (busy < bestLoad) {
        bestLoad = busy;
        best = { level: lv, slot };
      }
    }
    return best;
  }

  private dispatchLift(lift: Lift): void {
    const liftIdx = this.liftList.indexOf(lift);
    const role = this.roleOf(lift);
    const cap = this.liftLoads;
    const y = lift.mover.positionAt(this.sim.time);

    // Inbound: the first unclaimed infeed loads that have a level to go to.
    const inbound: { load: Load; level: number; slot: number }[] = [];
    let inProbe = false, first: Load | undefined;
    if (role !== 'out') {
      // (not while the other lift still takes the first load: the next would pass through it)
      first = this.infeed.find((l, i) => !i && !this.claimed.has(l));
      inProbe = !!(first && this.pickInboundLevel(first));
    }
    // Outbound: the nearest levels (to the lift's height) with unclaimed loads, up to the room left at the outfeed.
    const outRoom = role !== 'in' ? this.queueCapacity - this.outfeed.length - this.outfeedReserved : 0;
    const outLevels: number[] = [];
    if (outRoom > 0) {
      for (let lv = 0; lv < this.levels; lv++) if ((this.outBuf[lv] as Load[]).some((l, i) => !i && !this.claimed.has(l))) outLevels.push(lv);
      outLevels.sort((p, q) => Math.abs(this.levelY(p) - y) - Math.abs(this.levelY(q) - y));
      // both ways: the level whose load has waited longest first (ties: the nearer)
      if (this.liftsBoth) outLevels.sort((p, q) => this.headAge(p) - this.headAge(q));
    }
    const canIn = inProbe;
    const canOut = outLevels.length > 0;
    if (!canIn && !canOut) {
      // waiting: a load on the infeed with no level to go to yet, or loads in the out-buffers and no room at the outfeed
      const wait = (role !== 'out' && this.infeed.some((l) => !this.claimed.has(l))) || (role !== 'in' && outRoom <= 0 && this.outBuf.some((b) => b.some((l) => !this.claimed.has(l))));
      lift.split.set(this.sim.time, wait ? 'waiting' : 'starved');
      return;
    }
    let doOut = canOut && (!canIn || lift.preferOut);
    // both ways: the oldest job (ties: the retrieval), one on the other lift's side as if 20 s younger
    if (this.liftsBoth && canIn && canOut) doOut = this.headAge(outLevels[0]!) + 20 * Math.sign(lift.z * this.inZ) <= this.readyAt.get(first!)!;
    if (this.policy?.lift) {
      const pick = this.policy.lift(
        { aisle: this, lift: liftIdx, role, height: y, canIn, canOut, infeedWaiting: this.infeed.filter((l) => !this.claimed.has(l)).length, outLevels: outLevels.slice(), alternate: doOut ? 'out' : 'in' },
        this.context('lift'),
      );
      if (pick === null) return lift.split.set(this.sim.time, 'waiting');
      if (pick !== undefined) {
        if ((pick === 'out' && !canOut) || (pick === 'in' && !canIn) || (pick !== 'in' && pick !== 'out')) throw new Error(`${this.id}: lift policy chose "${String(pick)}", which is not possible now`);
        doOut = pick === 'out';
      }
    }
    lift.preferOut = !doOut;
    lift.active = true;
    lift.busy.set(this.sim.time, true);
    lift.split.set(this.sim.time, 'busy');
    const h = this.liftSpec.handlingTime;

    if (!doOut) {
      for (const l of this.infeed) {
        if (inbound.length >= cap) break;
        if (this.claimed.has(l)) continue;
        const target = this.pickInboundLevel(l);
        // (the lift's far load gets off first, so a later load goes no lower: it would pass through the one ahead of it)
        if (!target || target.level < (inbound.at(-1)?.level ?? 0)) break;
        const { level, slot } = target;
        this.claimed.add(l);
        this.reserved[slot] = true;
        this.reservedCount++;
        this.targetSlot.set(l, slot);
        this.inBufReserved[level] = (this.inBufReserved[level] as number) + 1;
        inbound.push({ load: l, level, slot });
      }
      const acts = inbound.map((x) => this.begin(`lift/${liftIdx}`, 'store', x.load));
      this.moveThen(lift.mover, this.transferHeight, () => {
        this.note(acts, 'reached');
        // (the first load in goes furthest: to the lift's far place, along the aisle)
        const n = inbound.length - 1;
        inbound.forEach(({ load }, i) => this.transfer(load, h, this.liftPlace(lift, n - i, this.transferHeight)));
        this.after(h, () => {
          this.note(acts, 'lifted');
          this.shifting(this.infeed, () => inbound.forEach(({ load }, i) => {
            this.infeed.splice(this.infeed.indexOf(load), 1);
            this.spot.set(load, { k: 'lift', lift: liftIdx, i: n - i });
            this.lifted.add(load);
          }));
          // Drop off level by level, upward from the transfer height.
          const stops = [...new Set(inbound.map((x) => x.level))].sort((p, q) => this.levelY(p) - this.levelY(q));
          const next = (k: number): void => {
            if (k >= stops.length) return this.liftDone(lift);
            const level = stops[k] as number;
            const off = acts.filter((_, i) => inbound[i]!.level === level);
            const aboard = inbound.filter((x) => stops.indexOf(x.level) >= k).map((x) => x.load);
            const here = inbound.filter((x) => x.level === level).map((x) => x.load);
            this.comeDown(lift, this.loadY(level), aboard, (release) => this.moveThen(lift.mover, this.loadY(level), () => this.entry(level, () => {
              this.note(off, 'delivered');
              const buf = this.inBuf[level] as Load[];
              // set down on the buffer's places by the lift (bufferBeside: at its lift end; the buffer then carries them on to
              // the places they queue in, towards the shuttle's stop), else straight onto those places
              here.forEach((load, j) => { const [x, z] = this.inDrop(buf.length, here.length, j); this.transfer(load, h, [x, this.loadY(level), z]); });
              this.after(h, () => {
                this.note(off, 'ended');
                this.shifting(buf, () => {
                  for (const load of here) {
                    this.inBufReserved[level] = (this.inBufReserved[level] as number) - 1;
                    buf.push(load);
                    this.spot.set(load, { k: 'inBuffer', level });
                    this.claimed.delete(load);
                  }
                }, here);
                release();
                next(k + 1);
              });
            }), this.inZ, here));
          };
          next(0);
        });
      }, this.inZ, inbound.map((x) => x.load));
      return;
    }

    // Outbound: claim loads level by level, nearest level first, up to the lift's capacity and the outfeed's room.
    const take = Math.min(cap, outRoom);
    const picks: { load: Load; level: number }[] = [];
    for (const level of outLevels) {
      for (const l of this.outBuf[level] as Load[]) {
        if (picks.length >= take) break;
        if (this.claimed.has(l)) continue;
        this.claimed.add(l);
        picks.push({ load: l, level });
      }
    }
    // the loads on the outfeed move on out, making room by the lift for these
    this.shifting(this.outfeed, () => (this.outfeedReserved += picks.length));
    const loads = picks.map((x) => x.load);
    // Visit the levels in one sweep: from the nearest, away from the transfer height, then back down.
    const stops = [...new Set(picks.map((x) => x.level))].sort((p, q) => this.levelY(q) - this.levelY(p));
    if (stops.length > 1 && Math.abs(this.levelY(stops.at(-1) as number) - y) < Math.abs(this.levelY(stops[0] as number) - y)) stops.reverse();
    let carried = 0;
    const acts = picks.map((x) => this.begin(`lift/${liftIdx}`, 'retrieve', x.load));
    const next = (k: number): void => {
      if (k >= stops.length) {
        this.comeDown(lift, this.transferHeight, loads, (release) => this.moveThen(lift.mover, this.transferHeight, () => {
          this.note(acts, 'delivered');
          // (the load nearest the outfeed, ahead going out, goes furthest along it, to the first place booked, and
          // leaves first)
          const off = loads.sort((p, q) => (this.spot.get(p) as { i: number }).i - (this.spot.get(q) as { i: number }).i);
          off.forEach((load, j) => this.transfer(load, h, [this.feedX - (this.outfeedReserved - 1 - j) * BUFFER_PITCH, this.transferHeight, -this.inZ]));
          this.after(h, () => {
            release();
            this.note(acts, 'ended');
            this.shifting(this.outfeed, () => {
              for (const load of off) {
                this.outfeedReserved--;
                this.outfeed.push(load);
                this.spot.set(load, { k: 'outfeed' });
                this.claimed.delete(load);
              }
            }, off);
            this.liftDone(lift);
            this.releaseOutfeed();
            this.trackFront();
          });
        }, -this.inZ, loads));
        return;
      }
      const level = stops[k] as number;
      const on = acts.filter((_, i) => picks[i]!.level === level);
      const aboard = picks.filter((x) => stops.indexOf(x.level) <= k).map((x) => x.load);
      const here = picks.filter((x) => x.level === level);
      this.comeDown(lift, this.loadY(level), aboard, (release) => {
        const take = (): void => {
          // (bufferBeside: a load still rolling along the out-buffer to the lift gets to its place first)
          const w = this.beside ? Math.max(...here.map(({ load }) => this.left(load))) : 0;
          if (w > 0) return this.after(w, take);
          lift.split.set(this.sim.time, 'busy');
          this.note(on, 'reached');
          here.forEach(({ load }, j) => this.transfer(load, h, this.liftPlace(lift, carried + j, this.loadY(level))));
          this.after(h, () => {
            this.note(on, 'lifted');
            const buf = this.outBuf[level] as Load[];
            this.shifting(buf, () => {
              for (const { load } of here) {
                buf.splice(buf.indexOf(load), 1);
                this.spot.set(load, { k: 'lift', lift: liftIdx, i: carried++ });
                this.lifted.add(load);
              }
            });
            release();
            next(k + 1);
          });
        };
        this.moveThen(lift.mover, this.loadY(level), take, -this.inZ, here.map((x) => x.load));
      });
    };
    next(0);
  }

  private liftDone(lift: Lift): void {
    lift.x = lift.c = undefined;
    lift.active = false;
    lift.busy.set(this.sim.time, false);
    lift.split.set(this.sim.time, 'starved');
    if (lift.down) this.park(lift);
    this.dispatch();
  }

  /**
   * Double-deep: true if `load` sits behind a front load that nobody asked for
   * and that has nowhere to go on its level, so it can't come out yet.
   */
  private walledIn(load: Load, level: number): boolean {
    if (this.depth !== 2) return false;
    const s = this.spot.get(load);
    if (!s || s.k !== 'slot') return false;
    const a = this.slotAddress(s.slot);
    if (a.deep !== 1) return false;
    const blocker = this.slots[this.slotIndex({ ...a, deep: 0 })];
    if (!blocker || this.requested.has(blocker)) return false;
    return this.chooseFreeSlot(level, { bay: a.bay, side: a.side, tier: a.tier }, true) === null;
  }

  /** Deep loads counted in `<id>.relocationBlocked` (once each). */
  private readonly walled = new WeakSet<Load>();

  private dispatchShuttle(sh: Shuttle, level: number): void {
    const inbound = (this.inBuf[level] as Load[]).find((l) => !this.claimed.has(l));
    const outRoom = (this.outBuf[level] as Load[]).length + (this.outBufReserved[level] as number) < this.bufferCapacity;
    let stuck = false;
    if (outRoom && this.depth === 2 && sh.retrieveQueue.length) {
      // A deep load whose front load can't be moved aside waits (it never passes through it);
      // the first request that can be served goes first.
      const q = sh.retrieveQueue;
      const i = q.findIndex((l) => !this.walledIn(l, level));
      for (let k = 0; k < (i < 0 ? q.length : i); k++) {
        const l = q[k] as Load;
        if (!this.walled.has(l)) {
          this.walled.add(l);
          this.sim.metrics.inc(`${this.id}.relocationBlocked`);
        }
      }
      if (i > 0) q.unshift(...q.splice(i, 1));
      stuck = i < 0;
    }
    const canRetrieve = sh.retrieveQueue.length > 0 && outRoom && !stuck;
    const canStore = !!inbound;
    if (!canRetrieve && !canStore) {
      // waiting: requests it cannot serve yet (out-buffer full, deep loads walled in); else starved
      sh.split.set(this.sim.time, sh.retrieveQueue.length ? 'waiting' : 'starved');
      this.compact(sh, level);
      return;
    }
    let doRetrieve = canRetrieve && (!canStore || sh.preferRetrieve);
    if (this.policy?.shuttle) {
      const pick = this.policy.shuttle(
        { aisle: this, level, canStore, canRetrieve, inbound: inbound ?? null, retrieveQueue: sh.retrieveQueue.slice(), alternate: doRetrieve ? 'retrieve' : 'store' },
        this.context('shuttle'),
      );
      if (pick === null) return sh.split.set(this.sim.time, 'waiting');
      if (pick !== undefined) {
        if (pick === 'store') {
          if (!canStore) throw new Error(`${this.id}: shuttle policy chose to store on level ${level}, but nothing is waiting`);
          doRetrieve = false;
        } else {
          if (!canRetrieve || !Number.isInteger(pick) || pick < 0 || pick >= sh.retrieveQueue.length) throw new Error(`${this.id}: shuttle policy chose retrieval ${String(pick)} on level ${level}, which is not possible now`);
          if (pick > 0) sh.retrieveQueue.unshift(...sh.retrieveQueue.splice(pick, 1));
          doRetrieve = true;
        }
      }
    }
    sh.preferRetrieve = !doRetrieve;
    sh.active = true;
    sh.busy.set(this.sim.time, true);
    sh.split.set(this.sim.time, 'busy');

    if (!doRetrieve && inbound) {
      const load = inbound;
      const slot = this.targetSlot.get(load) as number;
      this.claimed.add(load);
      const act = [this.begin(`shuttle/${level}`, 'store', load)];
      this.moveThen(sh.mover, this.handoverX, () => {
        // (arms reach to the load's place: a load still moving up to it gets there first)
        const w = this.shuttleSpec.armSpeed ? this.left(load) : 0;
        if (w > 0) return this.after(w, () => this.shuttleStore(sh, level, load, slot, act));
        this.shuttleStore(sh, level, load, slot, act);
      });
      return;
    }

    const load = sh.retrieveQueue.shift() as Load;
    const s = this.spot.get(load);
    if (!s || s.k !== 'slot') {
      // No longer stored here; drop the request and look again.
      this.requested.delete(load);
      sh.active = false;
      sh.busy.set(this.sim.time, false);
      sh.split.set(this.sim.time, 'starved');
      this.dispatchShuttle(sh, level);
      return;
    }
    const slot = s.slot;
    const addr = this.slotAddress(slot);
    if (addr.deep === 1) {
      const front = this.slotIndex({ ...addr, deep: 0 });
      const blocker = this.slots[front];
      if (blocker) {
        if (this.requested.has(blocker)) {
          // Take the front load first; it was asked for too.
          const q = sh.retrieveQueue;
          const bi = q.indexOf(blocker);
          if (bi >= 0) q.splice(bi, 1);
          q.unshift(blocker, load);
          sh.active = false;
          sh.busy.set(this.sim.time, false);
          sh.split.set(this.sim.time, 'starved');
          this.dispatchShuttle(sh, level);
          return;
        }
        const to = this.chooseFreeSlot(level, { bay: addr.bay, side: addr.side, tier: addr.tier }, true);
        if (to === null) {
          // Nowhere to move the front load (walledIn rules this out): wait rather than pass through it.
          sh.retrieveQueue.unshift(load);
          sh.active = false;
          sh.busy.set(this.sim.time, false);
          sh.split.set(this.sim.time, 'waiting');
          return;
        }
        this.relocate(sh, level, front, to, () => this.retrieveFrom(sh, level, load, slot));
        return;
      }
    }
    this.retrieveFrom(sh, level, load, slot);
  }

  /**
   * Double-deep only: when an idle shuttle's level has no free position it can
   * store into (every free slot is a deep one behind a load), push one front
   * load back into the free deep slot behind it, so the front is free again.
   * Retrievals leave such gaps; without this a full-looking level never takes
   * another load even though it has room.
   */
  private compact(sh: Shuttle, level: number): void {
    if (this.depth !== 2 || this.chooseFreeSlot(level) !== null) return;
    for (let bay = 0; bay < this.bays; bay++) {
      for (let tier = 0; tier < this.tiers; tier++) for (const side of [-1, 1] as const) {
        const front = this.slotIndex({ level, side, bay, deep: 0, tier });
        const back = this.slotIndex({ level, side, bay, deep: 1, tier });
        const load = this.slots[front];
        if (!load || this.reserved[front] || this.slots[back] || this.reserved[back] || this.requested.has(load)) continue;
        sh.active = true;
        sh.busy.set(this.sim.time, true);
        sh.split.set(this.sim.time, 'busy');
        this.sim.metrics.inc(`${this.id}.compactions`);
        this.relocate(sh, level, front, back, () => this.shuttleDone(sh));
        return;
      }
    }
  }

  /** Move the load in `from` to the free slot `to` on the same level, then continue. */
  private relocate(sh: Shuttle, level: number, from: number, to: number, then: () => void): void {
    const h = this.shuttleSpec.handlingTime;
    const blocker = this.slots[from] as Load;
    this.reserved[to] = true;
    this.reservedCount++;
    const act = [this.begin(`shuttle/${level}`, 'relocate', blocker)];
    this.moveThen(sh.mover, this.slotLocal(from)[0], () => {
      this.note(act, 'reached');
      this.transfer(blocker, h, [this.slotLocal(from)[0], this.loadY(level), 0], undefined, level);
      this.after(h, () => {
        this.note(act, 'lifted');
        this.slots[from] = null;
        this.aloft++;
        this.spot.set(blocker, { k: 'shuttle', level });
        this.moveThen(sh.mover, this.slotLocal(to)[0], () => {
          this.note(act, 'delivered');
          this.transfer(blocker, h, this.slotLocal(to), undefined, level);
          this.after(h, () => {
            this.note(act, 'ended');
            this.slots[to] = blocker;
            this.aloft--;
            this.reserved[to] = false;
            this.reservedCount--;
            this.spot.set(blocker, { k: 'slot', slot: to });
            blocker.log(this.sim.time, this.id, 'relocated');
            this.sim.metrics.inc(`${this.id}.relocations`);
            then();
          });
        });
      });
    });
  }

  private retrieveFrom(sh: Shuttle, level: number, load: Load, slot: number): void {
    const h = this.shuttleSpec.handlingTime;
    this.outBufReserved[level] = (this.outBufReserved[level] as number) + 1;
    const act = [this.begin(`shuttle/${level}`, 'retrieve', load)];
    this.moveThen(sh.mover, this.slotLocal(slot)[0], () => {
      this.note(act, 'reached');
      this.transfer(load, h, [this.slotLocal(slot)[0], this.loadY(level), 0], undefined, level); // onto the deck, from any tier
      this.after(h, () => {
        this.note(act, 'lifted');
        this.slots[slot] = null;
        this.storedCount--;
        this.spot.set(load, { k: 'shuttle', level });
        this.moveThen(sh.mover, this.handoverX, () => {
          this.note(act, 'delivered');
          const buf = this.outBuf[level] as Load[];
          // set down across from the shuttle (beside: opposite its stop, then carried along to its place)
          { const [x, z] = this.outDrop(buf.length); this.transfer(load, h, [x, this.loadY(level), z], undefined, level); }
          this.after(h, () => {
            this.note(act, 'ended');
            this.outBufReserved[level] = (this.outBufReserved[level] as number) - 1;
            this.shifting(buf, () => { buf.push(load); this.spot.set(load, { k: 'outBuffer', level }); }, [load]);
            this.readyAt.set(load, this.sim.time);
            this.retrievedBy[level]!++;
            this.shuttleDone(sh);
          });
        });
      });
    });
  }

  /** A shuttle at its stop takes `load` off the in-buffer and stores it in `slot`. */
  private shuttleStore(sh: Shuttle, level: number, load: Load, slot: number, act: (Activity | undefined)[]): void {
    const h = this.shuttleSpec.handlingTime;
    this.note(act, 'reached');
    this.transfer(load, h, [this.handoverX, this.loadY(level), 0], undefined, level);
    this.after(h, () => {
      this.note(act, 'lifted');
      const buf = this.inBuf[level] as Load[];
      this.shifting(buf, () => buf.splice(buf.indexOf(load), 1));
      this.spot.set(load, { k: 'shuttle', level });
      this.moveThen(sh.mover, this.slotLocal(slot)[0], () => {
        this.note(act, 'delivered');
        this.transfer(load, h, this.slotLocal(slot), undefined, level);
        this.after(h, () => {
          this.note(act, 'ended');
          this.slots[slot] = load;
          this.reserved[slot] = false;
          this.reservedCount--;
          this.storedCount++;
          this.targetSlot.delete(load);
          this.claimed.delete(load);
          this.spot.set(load, { k: 'slot', slot });
          load.log(this.sim.time, this.id, 'stored');
          this.sim.metrics.mark(`${this.id}.stored`, this.sim.time);
          this.storedBy[level]!++;
          this.opts.onStored?.(load, this.sim);
          this.shuttleDone(sh);
        });
      });
    });
  }

  private shuttleDone(sh: Shuttle): void {
    sh.active = false;
    sh.busy.set(this.sim.time, false);
    sh.split.set(this.sim.time, 'starved');
    this.dispatch();
  }
}
