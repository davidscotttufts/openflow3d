import type { Dist } from '../core/dist.js';

/** A point [x, y, z] in metres (y is up). */
export type Point = [number, number, number];

export type Segment = { straight: number } | { arc: [radius: number, degrees: number] } | { climb: [length: number, rise: number] } | { to: Point };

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
  dest?: string;
  /** "#rrggbb" or 0xRRGGBB. */
  color?: string | number;
  data?: Record<string, unknown>;
}

export interface TrackSpec {
  type: 'track';
  id: string;
  path: PathSpec;
  speed?: number;
  spacing?: number;
  width?: number;
  policy?: 'wait' | 'recirculate';
  /** Downstream node ids, in priority order. */
  exits?: string[];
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
  bayPitch?: number;
  levelHeight?: number;
  firstLevel?: number;
  transferHeight?: number;
  shuttle?: HandlerSpec;
  lift?: HandlerSpec;
  output?: string;
  /** Initial stock: `count` loads or a `share` of the slots, spread over `skus` SKUs. */
  fill?: { count?: number; share?: number; skus?: number; load?: LoadSpec };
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

export type NodeSpec = TrackSpec | StationSpec | AisleSpec | SourceSpec | SinkSpec;

export interface OrdersSpec {
  type: 'orders';
  id?: string;
  /** Orders per hour: a constant or a daily profile of [hour, per hour]. */
  rate: number | [number, number][];
  lines?: Dist;
  skus: { count: number; zipf?: number };
  /** Goods-to-person release: from these aisles to these stations. */
  release: { from: string[]; to: string[]; wip?: number };
}

export type DemandSpec = OrdersSpec;

export interface FailureSpec {
  /** "<node>", "<aisle>/shuttle/<level>" or "<aisle>/lift/<i>". */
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
  /** Busy share of a station, "<aisle>/shuttle/<level>" or "<aisle>/lift/<i>". */
  utilisation?: string;
}

export interface ScenarioSpec {
  version: 1;
  name?: string;
  description?: string;
  seed?: number;
  dt?: number;
  /** Default run length in seconds (for the CLI and comparisons). */
  duration?: number;
  nodes: NodeSpec[];
  demand?: DemandSpec[];
  failures?: FailureSpec[];
  kpis?: KpiSpec[];
}
