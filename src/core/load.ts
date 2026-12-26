import type { Pose } from './math.js';
import type { Simulation } from './simulation.js';

/** What a load needs to look like for a node to decide whether it fits. */
export interface LoadSize {
  /** Length along the direction of travel, in metres. */
  length: number;
  /** Width across the direction of travel, in metres, when the asker knows it. */
  width?: number;
  /** Height in metres, when the asker knows it. */
  height?: number;
}

export interface LoadInit {
  /** Free-form category, e.g. "tote", "carton", "pallet". Default "load". */
  kind?: string;
  length?: number;
  width?: number;
  height?: number;
  /** Destination node id, used for routing: a non-empty string or null (anything else throws). */
  dest?: string | null;
  /**
   * Stops to visit in order, 1 to 16 node ids: `dest` is the first, and moves to the next when a stop is
   * over (see `Load.route`). Not with `dest`.
   */
  route?: readonly string[];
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
  /**
   * Nodes this one can pass loads to, for routing by destination. Tracks use
   * their exits; equipment with several outlets (sorter chutes, vehicle
   * drop-offs) lists them here.
   */
  outlets?(): readonly FlowNode[];
  /**
   * Extra hops a route through this node counts, on top of 1 (default 0).
   * A station counts 1000, so with `routeThroughStations` a load is sent
   * through one only when no way around it leads to its destination.
   */
  readonly routeCost?: number;
  /** Solid boxes it stands on the floor as, for the walk view: `at` is the middle of the base. Equipment the view knows needs none. */
  solids?(): readonly { length: number; width: number; height: number; at: { x: number; y: number; z: number; yaw: number } }[];
}

/** What a route through a station counts (`FlowNode.routeCost`): more than any way around. */
export const STATION_COST = 1000;

/** Something with busy time to report per part (for utilisation heat and KPIs). */
export interface BusySource {
  /** [key, cumulative busy seconds] for each part, e.g. ["sorter", 812.5]. */
  busyTimes(now: number): Iterable<[string, number]>;
}

/** Equipment with parts that can fail on their own ("<id>/<part>/<index>"). */
export interface FailableParts {
  /** Null if `<part>/<index>` exists, else a message. */
  checkPart(part: string, index: number): string | null;
  setPartDown(part: string, index: number, down: boolean): void;
}

/**
 * Equipment that isn't a FlowNode but can fail as a whole (its id is a
 * failure target). Registered by `sim.add`.
 */
export interface Failable {
  readonly id: string;
  readonly down: boolean;
  /** Fail or repair. Resume work on repair. */
  setDown(down: boolean): void;
}

export class Load {
  readonly id: number;
  readonly kind: string;
  readonly length: number;
  readonly width: number;
  readonly height: number;
  readonly createdAt: number;
  dest: string | null;
  /**
   * The stops it visits in order (`LoadInit.route`). `dest` is the current one. A stop is over at a station when
   * processing ends, at a workstation's order port when the order is complete, at its source port when nothing
   * more is picked from it, at a sink when consumed; then `dest` moves to the next stop, except after the last.
   */
  readonly route?: readonly string[];
  /** Index in `route` of the current stop; `route.length` once the last is over. */
  stop = 0;
  /** With a route: who made it, when the last stop ended (or it was made), when it entered the current stop. */
  private trip?: [string, number, number?];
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
  /** Most entries `history` keeps; older ones are dropped first. Set from `SimulationOptions.loadHistory`. */
  historyLimit = Infinity;

  constructor(id: number, createdAt: number, init: LoadInit = {}) {
    this.id = id;
    this.createdAt = createdAt;
    this.kind = init.kind ?? 'load';
    this.length = init.length ?? 0.6;
    this.width = init.width ?? 0.4;
    this.height = init.height ?? 0.3;
    for (const k of ['length', 'width', 'height'] as const) {
      const v = this[k];
      if (!(Number.isFinite(v) && v > 0)) throw new Error(`Load ${id}: ${k} must be a positive finite number, got ${v}`);
    }
    if (init.dest !== undefined && init.dest !== null && !(typeof init.dest === 'string' && init.dest)) throw new TypeError(`Load ${id}: dest must be a node id (a non-empty string) or null, got ${JSON.stringify(init.dest)}`);
    if (init.kind !== undefined && typeof init.kind !== 'string') throw new TypeError(`Load ${id}: kind must be a string, got ${JSON.stringify(init.kind)}`);
    this.dest = init.dest ?? null;
    const r = init.route;
    if (r !== undefined) {
      if (!(Array.isArray(r) && r.length && r.length <= 16 && r.every((x) => x && typeof x === 'string')) || init.dest != null) throw new TypeError(`Load ${id}: route must be 1 to 16 node ids, without dest`);
      this.route = [...r];
      this.dest = r[0]!;
      this.trip = ['', createdAt];
    }
    this.color = init.color;
    this.data = init.data ?? {};
  }

  log(t: number, at: string, event: string): void {
    if (this.trip && event === 'enter' && at === this.route![this.stop]) this.trip[2] = t;
    const e = { t, at, event };
    this.history.push(e);
    if (this.history.length > this.historyLimit) this.history.splice(0, this.history.length - this.historyLimit);
    this.onLog?.(e);
  }
}

/**
 * @internal The stop of `load` at node `at` is over (a no-op unless `at` is its current stop): counts
 * `<maker>.stop<k>`, stats `<maker>.leg<k>` and `<maker>.at<k>`, logs "stop" and moves `dest` to the next stop.
 */
export function stopOver(sim: Simulation, load: Load, at: string): void {
  const r = load.route;
  const tr = load['trip'];
  if (!tr || r![load.stop] !== at) return;
  const k = ++load.stop;
  const t = sim.time;
  const m = sim.metrics;
  const p = `${tr[0]}.`;
  const e = tr[2];
  m.mark(`${p}stop${k}`, t);
  m.stat(`${p}leg${k}`).add((e ?? t) - tr[1]);
  if (e !== undefined) m.stat(`${p}at${k}`).add(t - e);
  load['trip'] = [tr[0], t];
  load.log(t, at, 'stop');
  if (k < r!.length) load.dest = r![k]!;
}
