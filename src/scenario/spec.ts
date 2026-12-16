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
  /** Where several tracks lead into this one: who goes first when loads wait on two at once. Default "first-come". */
  mergePolicy?: 'first-come' | 'alternate' | 'priority';
  /** This track's share of turns at an "alternate" merge it leads into. Default 1. */
  mergeWeight?: number;
  /** This track's rank at a "priority" merge it leads into; higher goes first. Default 0. */
  mergePriority?: number;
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
}

export interface AisleSpec {
  type: 'aisle';
  id: string;
  position: Point;
  yaw?: number;
  levels?: number;
  bays?: number;
  depth?: 1 | 2;
  lifts?: 1 | 2;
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
  shuttle?: HandlerSpec;
  lift?: HandlerSpec;
  output?: string;
  /** Initial stock: `count` loads or a `share` of the slots, spread over `skus` SKUs. */
  fill?: { count?: number; share?: number; skus?: number; load?: LoadSpec };
  /** A named decision rule (docs/policies.md), e.g. "crew.nearestTask". Default: the built-in rule. */
  policy?: string | PolicyRef;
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
/** A truck booked to come to a dock door; times in seconds. */
export interface AppointmentSpec {
  id?: string;
  /** Booked arrival. */
  at: number;
  /** Seconds it arrives after `at`; below 0 is early. Default 0. */
  late?: Dist;
  /** Chance that it never comes, 0 to 1. */
  noShow?: number;
  /** Loads it brings (inbound) or leaves with (outbound). Default: the dock's capacity. */
  loads?: number;
  /** Inbound: what it brings, in place of the dock's `load`. */
  load?: LoadSpec;
  /** When it has to have left; later counts in `<dock>.leftLate`. */
  leaveBy?: number;
  /** In a yard: the doors it may go to. Default any that can take it. */
  doors?: string[];
  /** At a "both" door: loads it leaves with once unloaded. Default: the dock's capacity. */
  takes?: number;
  /** Only unload it, only load it, or both; required in a yard whose doors differ. */
  direction?: 'inbound' | 'outbound' | 'both';
}
/** One queue of trucks for a group of dock doors. */
export interface YardSpec {
  type: 'yard';
  id: string;
  /** Docks, each with `appointments: []` so it brings no trucks of its own. */
  doors: string[];
  appointments?: AppointmentSpec[];
  /** Seconds between trucks that aren't booked. Needs doors of one kind. */
  interval?: Dist;
  firstAt?: number;
  /** Which waiting truck goes first. Default "arrival". */
  serve?: 'arrival' | 'leaveBy';
  /** Which free door it gets: the first listed (default), or the one free the longest. */
  doorChoice?: 'listed' | 'idle';
}
/** A truck dock door: inbound trucks are unloaded, outbound trucks are loaded. */
export interface DockSpec {
  type: 'dock';
  id: string;
  position: Point;
  yaw?: number;
  /** "both": a truck is unloaded and then loaded again at the same door. */
  mode: 'inbound' | 'outbound' | 'both';
  /** Seconds between truck arrivals. Required unless `appointments` is given. */
  interval?: Dist;
  /** Trucks booked to come, with their own times and loads. */
  appointments?: AppointmentSpec[];
  /** Times (seconds) the door takes no new truck, and why. */
  closures?: { from: number; to: number; reason?: string }[];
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
  | DockSpec
  | YardSpec;

export interface OrdersSpec {
  type: 'orders';
  id?: string;
  /** Orders per hour: a constant or a daily profile of [hour, per hour]. */
  rate: number | [number, number][];
  lines?: Dist;
  skus: { count: number; zipf?: number };
  /**
   * Goods-to-person release: from these aisles to these stations. `returnTo: 'origin'` sends picked totes back to their own aisle.
   * `aisleChoice: 'rotate'` spreads retrievals over every aisle when their queues are equally short (default `'first'`: aisles in `from` order).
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
   * Random streams (`SimulationOptions.streams`). `"shared"` (default): every
   * draw comes from one generator. `"separate"`: demand and random failures
   * draw from their own named streams, so variants that differ in structure
   * still see the same arrivals and failures (tighter paired comparisons).
   */
  streams?: 'shared' | 'separate';
  nodes: NodeSpec[];
  demand?: DemandSpec[];
  failures?: FailureSpec[];
  kpis?: KpiSpec[];
  /** The equipment records node values were taken from. A note: the build does not read it. */
  equipment?: EquipmentUse[];
}
