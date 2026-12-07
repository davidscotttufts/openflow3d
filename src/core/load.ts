import type { Pose } from './math.js';

/** What a load needs to look like for a node to decide whether it fits. */
export interface LoadSize {
  /** Length along the direction of travel, in metres. */
  length: number;
}

export interface LoadInit {
  /** Free-form category, e.g. "tote", "carton", "pallet". Default "load". */
  kind?: string;
  length?: number;
  width?: number;
  height?: number;
  /** Destination node id, used for routing. */
  dest?: string | null;
  /** Optional display colour (0xRRGGBB). */
  color?: number;
  /** Any application data (SKU, order id, ...). */
  data?: Record<string, unknown>;
}

export interface HistoryEntry {
  /** Simulation time in seconds. */
  t: number;
  /** Node id where the event happened. */
  at: string;
  /** What happened: "created", "enter", "stored", "retrieved", "processed", "consumed", ... */
  event: string;
}

/**
 * Anything that can hold loads and accept them from upstream: a conveyor track,
 * a station, a storage aisle, a sink.
 */
export interface FlowNode {
  readonly id: string;
  /** True if `load` could be handed to this node right now. */
  canAccept(load: LoadSize): boolean;
  /** Take ownership of `load`. Only called after `canAccept` returned true. */
  accept(load: Load): void;
  /** Write the world pose of a load this node holds into `out`. */
  poseOf(load: Load, out: Pose): Pose;
  /** True while the node is failed; routing avoids it. */
  down?: boolean;
}

export class Load {
  readonly id: number;
  readonly kind: string;
  readonly length: number;
  readonly width: number;
  readonly height: number;
  readonly createdAt: number;
  dest: string | null;
  color: number | undefined;
  data: Record<string, unknown>;
  /** The node currently holding this load, or null once it has left the system. */
  holder: FlowNode | null = null;
  /** Distance along the current track (only meaningful while on a track). */
  s = 0;
  /** Step counter of the last time this load moved, to avoid double moves in one step. */
  movedStep = -1;
  readonly history: HistoryEntry[] = [];
  /** Called for every history entry (set by the simulation when it records history). */
  onLog: ((e: HistoryEntry) => void) | undefined;

  constructor(id: number, createdAt: number, init: LoadInit = {}) {
    this.id = id;
    this.createdAt = createdAt;
    this.kind = init.kind ?? 'load';
    this.length = init.length ?? 0.6;
    this.width = init.width ?? 0.4;
    this.height = init.height ?? 0.3;
    this.dest = init.dest ?? null;
    this.color = init.color;
    this.data = init.data ?? {};
  }

  log(t: number, at: string, event: string): void {
    const e = { t, at, event };
    this.history.push(e);
    this.onLog?.(e);
  }
}
