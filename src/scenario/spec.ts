import type { PolicyRef } from '../core/policy.js';
import type { Dist } from '../core/dist.js';

/** A point [x, y, z] in metres (y is up). */
export type Point = [number, number, number];

export type Segment = { straight: number } | { arc: [radius: number, degrees: number] | [radius: number, degrees: number, rise: number] } | { climb: [length: number, rise: number] } | { to: Point };

export interface PathSpec {
  start: Point;
  /** Heading in degrees from +x toward +z. Default 0. */
  heading?: number;
  segments: Segment[];
}

export interface LoadSpec {
  kind?: string;
  length?: number;
  width?: number;
  height?: number;
  /** Destination node id; a list draws one at random for each load. */
  dest?: string | string[];
  /**
   * Stops in order, 1 to 16, instead of `dest`: each a node id, or a list of ids from which one is drawn when the
   * load is made. Stations and workstation ports anywhere; a sink or any other node only as the last stop.
   */
  route?: (string | string[])[];
  /** "#rrggbb" or 0xRRGGBB. */
  color?: string | number;
  data?: Record<string, unknown>;
}

export interface TrackSpec {
  type: 'track';
  id: string;
  path: PathSpec;
  speed?: number;
  /** Gap in metres kept between queued loads. Default 0.05; at most `SCENARIO_LIMITS.maxSpacing`. */
  spacing?: number;
  /**
   * Keep `spacing` as a real clear gap where loads queue on a bend (an arc or
   * a corner), not only along the belt (`TrackOptions.curveSpacing`). Default
   * true; false spaces loads along the belt only, so boxes may touch on bends.
   */
  curveSpacing?: boolean;
  width?: number;
  policy?: 'wait' | 'recirculate';
  /** Downstream node ids, in priority order. */
  exits?: string[];
  /** How it looks. Default "roller". */
  style?: 'roller' | 'belt';
  /** How a raised conveyor is held up: floor legs (kept clear of equipment below), ceiling hangers, or none. Default "legs". */
  supports?: 'legs' | 'hangers' | 'none';
  /** Where several tracks lead into this one: who goes first when loads wait on two at once. Default "alternate" (they take turns). */
  mergePolicy?: 'first-come' | 'alternate' | 'priority';
  /** This track's share of turns at an "alternate" merge it leads into. Default 1. */
  mergeWeight?: number;
  /** This track's rank at a "priority" merge it leads into; higher goes first. Default 0. */
  mergePriority?: number;
  /** As a merge: extra clear gap (m, 0 to 1) kept around loads in its merge zone (`TrackOptions.mergeClearance`). Default 0. Changes timing. */
  mergeClearance?: number;
  /** As a merge: keep loads in its zone clear by the square of their diagonal, all they sweep turning (`TrackOptions.mergeSweep`). Default false. Changes timing. */
  mergeSweep?: boolean;
  /** Seconds each load stops at this track's end to be transferred at a right angle (`TrackOptions.transferTime`), 0 to 600. Changes timing. */
  transferTime?: number;
  /** Braking into and speeding up out of the transfer, m/s², above 0 up to 50 (`TrackOptions.transferAccel`). Changes timing. */
  transferAccel?: number;
  /** Seconds a load takes to roll off this track's end onto the next node, 0 to 600, or "length" (`TrackOptions.handoverTime`). Changes timing. */
  handoverTime?: number | 'length';
}

export interface StationSpec {
  type: 'station';
  id: string;
  position: Point;
  /** Degrees. */
  yaw?: number;
  capacity?: number;
  /** Seconds per load. */
  processTime: Dist;
  output?: string;
  /** Spacing between load positions in metres. Default 0.7. */
  slotPitch?: number;
  /** Load positions across the station; the rest go in rows. Default 1. */
  columns?: number;
  /** "none" for a machine (drawn closed, with no person). Default "human". */
  operator?: 'human' | 'none';
  /** Where the operator stands, [x, z] in the station's frame. */
  operatorAt?: [number, number];
  /** Id of a crew whose people walk here to do the work (instead of a dedicated operator). */
  crew?: string;
  /** Priority of this station's work for the crew (higher first). Default 0. */
  crewPriority?: number;
  /** A skill the crew member must have to work here. */
  crewSkill?: string;
  /** Seconds each load takes to move into its place before work starts, 0 to 600 (`StationOptions.entryTime`). Changes timing. */
  entryTime?: number;
  /** Speed (m/s, above 0 up to 10) at which each load moves into its place: its length / entrySpeed seconds before work starts (`StationOptions.entrySpeed`). Changes timing. */
  entrySpeed?: number;
}

/** A pool of people who walk to stations that name it as their `crew`. */
export interface CrewSpec {
  type: 'crew';
  id: string;
  /** Where the crew waits. */
  home: Point;
  /** People. Default 1. */
  size?: number;
  /** Walking speed, m/s. Default 1.2. */
  speed?: number;
  /** "manhattan" (along aisles, default) or "straight". */
  route?: 'manhattan' | 'straight';
  /** Go home when idle. Default false. */
  returnHome?: boolean;
  /** Working hours as [start, end] seconds of the day. Default: always. */
  shifts?: [number, number][];
  /** A break of `length` s after `after` s of work. */
  breaks?: { after: number; length: number };
  /** Work slows by this share per hour since the last break. */
  fatigue?: number;
  /** The first task takes `first`× as long; the extra halves every `halfLife` tasks. */
  learning?: { first: number; halfLife: number };
  /** Skills per person (repeating). */
  skills?: string[][];
  /** Walk along these waypoints and two-way lanes. */
  walkGraph?: { waypoints: Record<string, Point>; lanes: [string, string][] };
  /** A named decision rule (docs/policies.md), e.g. "crew.nearestTask". Default: the built-in rule. */
  policy?: string | PolicyRef;
}

export interface HandlerSpec {
  speed?: number;
  accel?: number;
  handlingTime?: number;
  /** An aisle's `shuttle` only (since 1.4): each shuttle serves this many adjacent levels, from the bottom (the top band may be shorter). Default 1. */
  levels?: number;
  /** An aisle's `shuttle` only (since 1.4): the bands as inclusive level ranges, [[0, 3], [4, 7]], covering every level once. */
  bands?: [number, number][];
  /** An aisle's `shuttle` only (since 1.6): a telescopic load handler, m/s its arms reach out and back empty; a pull waits for them, within handlingTime. Default unset. */
  armSpeed?: number;
  /** An aisle's `shuttle` only (since 1.4): how a shuttle changes level in its band; "lift" rides the aisle's lift, "climb" climbs the rack where it stands. Default "lift". */
  change?: 'lift' | 'climb';
  /** An aisle's `shuttle` only (since 1.4): seconds to get on or off the lift, or to latch onto the level climbed to. Default 5. */
  changeTime?: number;
  /** An aisle's `shuttle` only, with change "climb" (since 1.4): climbing top speed in m/s. Default 1. */
  climbSpeed?: number;
  /** An aisle's `shuttle` only, with change "climb" (since 1.4): climbing acceleration in m/s². Default 1. */
  climbAccel?: number;
  /** An aisle's `shuttle` only (since 1.4): shuttles in each band, at most its levels; never two on one level. Default 1. */
  perBand?: number;
  /**
   * An aisle's `shuttle` only, with change "lift" (since 1.4): a lift at one end of the aisle for shuttles changing
   * level only, booked in place of the aisle's lifts. Defaults: the aisle's lift speed and accel, `changeTime`, "front-end".
   */
  changeLift?: { speed?: number; accel?: number; transferTime?: number; position?: 'front-end' | 'far-end' };
  /** An aisle's `shuttle` only (since 1.4): extra seconds per position deeper at each end of a move to or from a slot. Default 0. */
  deepTime?: number;
}

export interface AisleSpec {
  type: 'aisle';
  id: string;
  position: Point;
  yaw?: number;
  levels?: number;
  bays?: number;
  /** Loads per bay per side. Default 1. In a scenario file (since 1.4) a whole number up to 8, run in Node; the type stays `1 | 2` within 1.x. */
  depth?: 1 | 2;
  /** Where a new load goes (since 1.4): "front-first", "by-class" (by `data.class`, A/B/C) or "same-sku". Default "front-first". */
  placement?: 'front-first' | 'by-class' | 'same-sku';
  /** Where a load in front of one being retrieved is moved to (since 1.4): "first" or "nearest". Default "first". */
  rehandleTo?: 'first' | 'nearest';
  lifts?: 1 | 2;
  /** What the lifts do (since 1.5): "split" (with two lifts, an in lift and an out lift) or "both" (every lift stores and retrieves, oldest job first). Default "split". */
  liftRoles?: 'split' | 'both';
  /** Loads per lift trip (load-handling devices × loads each). Default 1. */
  liftLoads?: number;
  bayPitch?: number;
  levelHeight?: number;
  firstLevel?: number;
  transferHeight?: number;
  /** Rack depth per storage position in metres. Default 0.65. */
  slotDepth?: number;
  /** Distance from the lift to the first bay in metres. Default 3 (longer if the buffers need it). */
  frontLength?: number;
  /** In-rack buffer places per level, each direction. Default 2. */
  bufferCapacity?: number;
  /** Infeed and outfeed queue places at the front. Default 3. */
  queueCapacity?: number;
  /** The side (+1 or −1 on the aisle's local z) the in-feed, in-buffers and in-lift are on; the out ones are on the other side. Default −1. */
  inSide?: 1 | -1;
  /** Where along the front the feeds' first place is, in metres from the aisle's start; the lift(s) stand there too. Default −0.8, the lift 0.8 m further in. */
  feedX?: number;
  /** A load that fits a bay only crosswise stands crosswise in the feeds and on the lifts too. Default false. */
  frontCrosswise?: boolean;
  /** Each level's buffers in the rack line, this far from the aisle's centre; the shuttle hands over straight across. Default unset. */
  bufferBeside?: number;
  /** With bufferBeside: the feeds and lifts in the rack line too (StorageAisleOptions.feedBeside). */
  feedBeside?: boolean;
  /**
   * Front lanes F1, F2, … at several heights, in place of the one in- and out-feed at `transferHeight` (since 1.4).
   * Tracks feed lane k through "<aisle>.F<k>.in" (the aisle's own id is F1's); the aisle's own lifts reach every lane.
   */
  front?: FrontLaneSpec[];
  shuttle?: HandlerSpec;
  lift?: HandlerSpec;
  output?: string;
  /** Initial stock: `count` loads or a `share` of the slots, spread over `skus` SKUs. */
  fill?: { count?: number; share?: number; skus?: number; load?: LoadSpec };
  /** A named decision rule (docs/policies.md), e.g. "crew.nearestTask". Default: the built-in rule. */
  policy?: string | PolicyRef;
}

/** One front lane of an aisle (`AisleSpec.front`), named "F<k>" from 1. */
export interface FrontLaneSpec {
  /** Height in metres, as `transferHeight` (the aisle's own y): 0 up to the top of the rack. */
  height: number;
  /** "in": loads enter here; "out": they leave here; "both": either. */
  role: 'in' | 'out' | 'both';
  /** The aisle lift that serves it, from 0 (with `lifts: 2`, 0 is the in lift, 1 the out lift). Default: by role. */
  lift?: number;
  /** Side (+1 or −1 on the aisle's local z); for "both", of its in-feed. Default: its lift's side. */
  inSide?: 1 | -1;
  /** Metres along the aisle from the lift to the lane's first place. Default: as `feedX` gives (0.8 without it). */
  distance?: number;
  /** Queue places on the lane, each way. Default: the aisle's `queueCapacity`. */
  queueCapacity?: number;
  /** Id of the node loads leaving at this lane go to. Default: the aisle's `output`. */
  output?: string;
}

/** One level of a lift: its height, and where loads leave there. Level k (from 1) is named "L<k>"; tracks feed it through "<lift>.L<k>.in". */
export interface LiftLevelSpec {
  /** Height of the level in metres (world y). */
  height: number;
  /** Id of the node loads that leave at this level go to. None: loads only board here. */
  output?: string;
  /** The level ("L3") loads that board here leave at, when their dest doesn't decide. Default: the first other level with an output. */
  to?: string;
}

/**
 * A vertical conveyor lift: a carriage running between conveyor levels (since 1.4).
 * Not in the `NodeSpec` union, which stays as released: in TypeScript, list one in
 * `nodes` as `liftNode as unknown as NodeSpec`, as the openflow3d/equipment-extra types are.
 */
export interface LiftSpec {
  type: 'lift';
  id: string;
  /** Foot of the mast. Loads pass through along the lift's local x. */
  position: Point;
  yaw?: number;
  /** The levels, at different heights. */
  levels: LiftLevelSpec[];
  /** Loads the carriage takes at once (1–3) and their pitch in metres. Default 1 load, 0.7 m. */
  carriage?: { loads?: number; pitch?: number };
  /** Carriage speed in m/s. Default 2. */
  speed?: number;
  /** Carriage acceleration in m/s². Default 2. */
  accel?: number;
  /** Seconds to move one load onto or off the carriage. Default 1.5. */
  transferTime?: number;
  /** Loads that may wait at each level's inlet. Default 2. */
  queueCapacity?: number;
  /** With room left on the carriage, wait up to this many seconds for the next load at the level it boards from. Default: none. */
  boardingWait?: number;
}

export interface SourceSpec {
  type: 'source';
  id: string;
  output: string;
  /** Seconds between arrivals. Give this or `rate`. */
  interval?: Dist;
  /** Arrivals per hour: a constant or a daily profile of [hour, per hour]. */
  rate?: number | [number, number][];
  limit?: number;
  load?: LoadSpec;
}

export interface SinkSpec {
  type: 'sink';
  id: string;
  position?: Point;
}

/** A closed-loop tilt-tray or cross-belt sorter. Its inducts are nodes that tracks lead into. */
export interface SorterSpec {
  type: 'sorter';
  id: string;
  /** The loop; its end should meet its start. */
  path: PathSpec;
  carriers?: number;
  pitch?: number;
  speed?: number;
  style?: 'tilt-tray' | 'cross-belt';
  maxLaps?: number;
  /** Induct points, each a node id, at a distance along the loop (m). */
  inducts: { id: string; at: number; capacity?: number; place?: [number, number] }[];
  /** Discharge chutes: distance along the loop and the node they lead to. */
  chutes: { at: number; to: string; reject?: boolean }[];
  /** A named decision rule (docs/policies.md), e.g. "crew.nearestTask". Default: the built-in rule. */
  policy?: string | PolicyRef;
}
/** A goods-to-person workstation. Tracks lead into "<id>.source" and "<id>.order". */
export interface WorkstationSpec {
  type: 'workstation';
  id: string;
  position: Point;
  yaw?: number;
  orderPorts?: number;
  /** Keep a source load while an order that needs its SKU is on its way here. Default false. */
  holdSource?: boolean;
  /** Longest a source is held for an inbound order, in seconds. Default 120. */
  maxHold?: number;
  sourcePorts?: number;
  /** Seconds per unit picked. */
  pickTime?: Dist;
  sourceOutput?: string;
  orderOutput?: string;
  /** Let loads whose `dest` is elsewhere pass through each port to its output, with no pick. Default false. */
  passThrough?: boolean;
  operator?: 'human' | 'robot';
  /** Where the operator (or robot) stands, [x, z] in the station's frame. */
  operatorAt?: [number, number];
}
/** Mobile robots on a waypoint graph. Its pickups are nodes that tracks lead into. */
export interface FleetSpec {
  type: 'fleet';
  id: string;
  kind?: 'amr' | 'agv' | 'forklift';
  vehicles: number;
  speed?: number;
  handlingTime?: number;
  patience?: number;
  /** Traffic control: "reserve" (default) or "pibt" (central planner, for dense fleets). */
  traffic?: 'reserve' | 'pibt';
  waypoints: Record<string, Point>;
  /** [from, to] usable both ways, or [from, to, "one-way"]. */
  lanes: ([string, string] | [string, string, 'one-way'])[];
  homes?: string[];
  carry?: { ahead?: number; height?: number };
  pickups: { id: string; at: string; capacity?: number; place?: [number, number]; queueHeading?: number }[];
  dropoffs: { id: string; at: string; output: string; place?: [number, number] }[];
  /** A named decision rule (docs/policies.md), e.g. "crew.nearestTask". Default: the built-in rule. */
  policy?: string | PolicyRef;
}
export interface PalletizerSpec {
  type: 'palletizer';
  id: string;
  position: Point;
  yaw?: number;
  perLayer?: number;
  layers?: number;
  cycleTime?: number;
  output?: string;
  pallet?: LoadSpec;
  /** A case bigger than the pallet: "warn" (default) stacks it anyway; "refuse" leaves it waiting. */
  overhang?: 'warn' | 'refuse';
}
export interface DepalletizerSpec {
  type: 'depalletizer';
  id: string;
  position: Point;
  yaw?: number;
  cycleTime?: number;
  cases?: number;
  case?: LoadSpec;
  output?: string;
  palletOutput?: string;
}
/** A truck dock door: inbound trucks are unloaded, outbound trucks are loaded. */
export interface DockSpec {
  type: 'dock';
  id: string;
  position: Point;
  yaw?: number;
  mode: 'inbound' | 'outbound';
  /** Seconds between truck arrivals. */
  interval: Dist;
  firstAt?: number;
  capacity?: number;
  handlingTime?: number;
  load?: LoadSpec;
  output?: string;
  maxDwell?: number;
  maneuverTime?: number;
  unloadTo?: [number, number];
  /** Inside of the trailer in metres. Default 13.6 × 2.45 × 2.6. */
  trailer?: { length?: number; width?: number; height?: number };
}
export type NodeSpec =
  | TrackSpec
  | StationSpec
  | CrewSpec
  | AisleSpec
  | SourceSpec
  | SinkSpec
  | SorterSpec
  | WorkstationSpec
  | FleetSpec
  | PalletizerSpec
  | DepalletizerSpec
  | DockSpec;

export interface OrdersSpec {
  type: 'orders';
  id?: string;
  /** Orders per hour: a constant or a daily profile of [hour, per hour]. */
  rate: number | [number, number][];
  lines?: Dist;
  skus: { count: number; zipf?: number };
  /**
   * Goods-to-person release: from these aisles to these stations or workstations (a workstation's totes go to its source port). `returnTo: 'origin'` sends picked totes back to their own aisle.
   * `aisleChoice: 'rotate'` spreads retrievals over every aisle when their queues are equally short (the default); `'first'` takes aisles in `from` order.
   */
  release: { from: string[]; to: string[]; wip?: number; returnTo?: 'any' | 'origin'; aisleChoice?: 'first' | 'rotate'; policy?: string | PolicyRef };
}

export type DemandSpec = OrdersSpec;

export interface FailureSpec {
  /** "<node>", "<aisle>/shuttle/<level>", "<aisle>/lift/<i>", "<sorter>/chute/<i>" or "<fleet>/vehicle/<i>". */
  target: string;
  /** A planned failure: start time (s) and, optionally, how long it lasts. */
  at?: number;
  duration?: number;
  /** Random failures: time between failures and time to repair (s). */
  mtbf?: Dist;
  mttr?: Dist;
}

/** A KPI computed from the run. Exactly one of count, rate, mean, utilisation. */
export interface KpiSpec {
  name: string;
  /** A counter's value. */
  count?: string;
  /** A counter per hour over the run. */
  rate?: string;
  /** The mean of a statistic (e.g. "orders.cycleTime"). */
  mean?: string;
  /** Busy share of a station, workstation, sorter, palletizer, dock, fleet ("<fleet>/vehicle/<i>" for one), "<aisle>/shuttle/<level>" or "<aisle>/lift/<i>". */
  utilisation?: string;
}

/** An equipment record a node's values were taken from (see `applyEquipment`). */
export interface EquipmentUse {
  /** The node id. */
  node: string;
  /** The equipment record id. */
  id: string;
  /** The record's version. */
  version: string;
  /** SHA-256 of the record, so a changed record is noticed. */
  digest: string;
}

export interface ScenarioSpec {
  version: 1;
  name?: string;
  description?: string;
  seed?: number;
  dt?: number;
  /** Default run length in seconds (for the CLI and comparisons). */
  duration?: number;
  /** Seconds to run before a view shows the first frame, so it opens on a working system. Default 0. */
  warmup?: number;
  /**
   * Random streams (`SimulationOptions.streams`). `"separate"`
   * (default): demand and random failures draw from their own named streams, so
   * variants that differ in structure still see the same arrivals and failures
   * (tighter paired comparisons). `"shared"`: every draw comes from one generator.
   */
  streams?: 'shared' | 'separate';
  nodes: NodeSpec[];
  demand?: DemandSpec[];
  failures?: FailureSpec[];
  kpis?: KpiSpec[];
  /** The equipment records node values were taken from. A note: the build does not read it. */
  equipment?: EquipmentUse[];
  /** Lifts that share traffic (since 1.4): see `LiftGroupSpec`. */
  liftGroups?: LiftGroupSpec[];
}

/**
 * Lifts that share traffic (since 1.4; docs/equipment.md): in ends that lead to the same places share the loads that
 * would go through any of them. A load is given a member once, at the first divert from which two or more can be
 * reached and lead on to its dest, and goes there; it is chosen again only if that member goes down before it enters.
 */
export interface LiftGroupSpec {
  /** Names the counters "<id>.assigned", "<id>.assigned.<member>", "<id>.reassigned" and the stat "<id>.wait". */
  id: string;
  /** Two or more in ends: "<lift>.L<k>.in" or "<aisle>.F<k>.in", mixed freely; each in one group. */
  members: string[];
  /** "shortestQueue" (default), "nearest" (the fewest hops: as without the group), "roundRobin", or a registered "liftGroup.<name>". */
  rule?: string;
}
