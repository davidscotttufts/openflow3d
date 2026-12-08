import { EventQueue, type ScheduledEvent } from './events.js';
import type { HistoryEntry } from './load.js';
import { Load, type BusySource, type Failable, type FlowNode, type LoadInit } from './load.js';
import { type Pose, pose } from './math.js';
import { Metrics } from './metrics.js';
import { Rng } from './rng.js';
import { Track, type TrackOptions } from './track.js';

export interface SimulationOptions {
  /** Seed for the random number generator. Default 1. */
  seed?: number;
  /** Keep every load's history in `sim.historyLog`, even after loads leave. Default false. */
  recordHistory?: boolean;
  /** Keep every value of every statistic, for percentiles (`Stat.quantile`). Default false. */
  keepSamples?: boolean;
  /** Fixed simulation step in seconds. Default 0.02 (50 steps per simulated second). */
  dt?: number;
  /**
   * Most history entries each load keeps (`load.history`); older ones are
   * dropped first. Default Infinity (keep all). `historyLog` is not affected.
   */
  loadHistory?: number;
  /**
   * Random streams. `"shared"` (default): everything draws from `sim.rng`.
   * `"separate"`: sources and order streams draw from `sim.stream('demand:<id>')`
   * and random failures from `sim.stream('failures:<target>')`, so adding or
   * changing failures (or other random draws) never shifts arrivals, and the
   * other way round (common random numbers across variants).
   */
  streams?: 'shared' | 'separate';
}

/** Events the simulation announces to listeners. */
export interface SimEvents {
  /** A failure target went down or came back. */
  availability: { target: string; down: boolean };
  /** A station finished processing a load (before it is released). */
  processed: { station: string; load: Load };
}

/** One row of the global history log. */
export interface HistoryRow extends HistoryEntry {
  load: number;
  kind: string;
}

/** Equipment that needs to act every step (release finished loads, poll queues). */
export interface Stepper {
  step(): void;
}

/**
 * The simulation kernel: a fixed-step clock, a timed event queue, a seeded RNG,
 * the registry of nodes and loads, and routing over the track graph.
 *
 * Each step runs, in order: due events → equipment steppers → track movement.
 * Everything is deterministic for a given seed and build order.
 */
export class Simulation {
  readonly dt: number;
  readonly seed: number;
  readonly rng: Rng;
  readonly metrics = new Metrics();
  /** Current simulation time in seconds. */
  time = 0;
  /** Number of completed steps. */
  stepCount = 0;

  private readonly events = new EventQueue();
  private readonly nodeMap = new Map<string, FlowNode>();
  private readonly trackList: Track[] = [];
  private readonly busyList: BusySource[] = [];
  private readonly steppers: Stepper[] = [];
  private readonly loadMap = new Map<number, Load>();
  private nextLoadId = 1;
  private routeCache = new Map<string, Map<FlowNode, number>>();
  private readonly scratch: Pose = pose();
  private readonly listeners = new Map<keyof SimEvents, ((e: never) => void)[]>();
  /** Every history entry of every load, when `recordHistory` is on. */
  readonly historyLog: HistoryRow[] = [];
  readonly recordHistory: boolean;
  /** Most history entries each load keeps (`SimulationOptions.loadHistory`). */
  readonly loadHistory: number;
  /** How random draws are split into streams (`SimulationOptions.streams`). */
  readonly streamMode: 'shared' | 'separate';

  constructor(opts: SimulationOptions = {}) {
    this.dt = opts.dt ?? 0.02;
    if (!(this.dt > 0) || !Number.isFinite(this.dt)) throw new Error(`dt must be a positive finite number, got ${opts.dt}`);
    this.seed = opts.seed ?? 1;
    this.rng = new Rng(this.seed);
    this.recordHistory = opts.recordHistory ?? false;
    this.loadHistory = opts.loadHistory ?? Infinity;
    if (!(this.loadHistory >= 1)) throw new Error(`loadHistory must be at least 1, got ${opts.loadHistory}`);
    this.streamMode = opts.streams ?? 'shared';
    if (this.streamMode !== 'shared' && this.streamMode !== 'separate') throw new Error(`streams must be "shared" or "separate", got ${JSON.stringify(opts.streams)}`);
    if (opts.keepSamples) this.metrics.keepSamples = true;
  }

  private readonly streams = new Map<string, Rng>();

  /**
   * A named random stream, independent of `rng` and of every other stream:
   * the same seed and name always give the same numbers, and drawing from it
   * never shifts the draws of `rng` or other streams. Use one per decision
   * maker (e.g. `policy:dispatch`) so that changing a policy keeps demand and
   * failures identical (common random numbers).
   */
  stream(name: string): Rng {
    let r = this.streams.get(name);
    if (!r) {
      r = Rng.derive(this.seed, name);
      this.streams.set(name, r);
    }
    return r;
  }

  /**
   * The generator a component should draw from for `name` (e.g. `demand:src1`):
   * `rng` by default, or `stream(name)` when the simulation was created with
   * `streams: 'separate'`.
   */
  rngFor(name: string): Rng {
    return this.streamMode === 'separate' ? this.stream(name) : this.rng;
  }

  /** Listen for a simulation event. Returns a function that stops listening. */
  on<K extends keyof SimEvents>(event: K, fn: (e: SimEvents[K]) => void): () => void {
    let list = this.listeners.get(event);
    if (!list) {
      list = [];
      this.listeners.set(event, list);
    }
    list.push(fn as (e: never) => void);
    return () => {
      const i = list.indexOf(fn as (e: never) => void);
      if (i >= 0) list.splice(i, 1);
    };
  }

  /**
   * Announce an event to its listeners, in the order they subscribed. A
   * listener added or removed during the call takes effect from the next one.
   */
  emit<K extends keyof SimEvents>(event: K, e: SimEvents[K]): void {
    const list = this.listeners.get(event);
    if (!list?.length) return;
    // A copy, so a listener that unsubscribes (itself or another) doesn't make us skip one.
    for (const fn of list.slice()) (fn as (x: SimEvents[K]) => void)(e);
  }

  // ---------------------------------------------------------------- registry

  /**
   * Register a node and/or stepper. Equipment constructors call this for you;
   * call it yourself only for custom components.
   */
  add<T extends object>(item: T): T {
    if (item instanceof Track) {
      this.registerNode(item);
      this.trackList.push(item);
      return item;
    }
    if (isFlowNode(item)) this.registerNode(item);
    else if (typeof (item as Partial<Failable>).setDown === 'function' && typeof (item as Partial<Failable>).id === 'string') {
      const f = item as unknown as Failable;
      if (this.nodeMap.has(f.id) || this.failableMap.has(f.id)) throw new Error(`Duplicate node id "${f.id}"`);
      this.failableMap.set(f.id, f);
    }
    if (isStepper(item)) this.steppers.push(item);
    if (typeof (item as Partial<BusySource>).busyTimes === 'function') this.busyList.push(item as BusySource);
    return item;
  }

  private registerNode(node: FlowNode): void {
    if (this.nodeMap.has(node.id) || this.failableMap.has(node.id)) throw new Error(`Duplicate node id "${node.id}"`);
    this.nodeMap.set(node.id, node);
    this.invalidateRoutes();
  }

  /** Create and register a conveyor track. */
  track(opts: TrackOptions): Track {
    return new Track(this, opts);
  }

  node<T extends FlowNode = FlowNode>(id: string): T {
    const n = this.nodeMap.get(id);
    if (!n) throw new Error(`Unknown node "${id}"`);
    return n as T;
  }

  /** Equipment that can fail as a whole but isn't a FlowNode (e.g. a workstation), by id. */
  failable(id: string): Failable | undefined {
    return this.failableMap.get(id);
  }

  private readonly failableMap = new Map<string, Failable>();

  get nodes(): IterableIterator<FlowNode> {
    return this.nodeMap.values();
  }

  get tracks(): readonly Track[] {
    return this.trackList;
  }

  /** Equipment that reports busy time per part (see BusySource). */
  get busySources(): readonly BusySource[] {
    return this.busyList;
  }

  // ---------------------------------------------------------------- loads

  /** Create a load. It exists but is not placed anywhere until a node accepts it. */
  createLoad(init: LoadInit = {}, createdBy = 'sim'): Load {
    const load = new Load(this.nextLoadId++, this.time, init);
    if (this.loadHistory !== Infinity) load.historyLimit = this.loadHistory;
    this.loadMap.set(load.id, load);
    if (this.recordHistory) {
      const log = this.historyLog;
      load.onLog = (e) => log.push({ load: load.id, kind: load.kind, ...e });
    }
    load.log(this.time, createdBy, 'created');
    return load;
  }

  /** Remove a load from the system (for example, after it is consumed). */
  removeLoad(load: Load): void {
    if (this.loadMap.delete(load.id)) {
      this.removedCount++;
      this.removedSeconds += this.time - load.createdAt;
    }
    load.holder = null;
  }

  private removedCount = 0;
  private removedSeconds = 0;

  /** Loads removed from the system so far, by any equipment (sinks, stations, docks, palletizers…). */
  get loadsRemoved(): number {
    return this.removedCount;
  }

  /** Total time in the system of the loads removed so far, seconds (for Little's law). */
  get removedLoadSeconds(): number {
    return this.removedSeconds;
  }

  getLoad(id: number): Load | undefined {
    return this.loadMap.get(id);
  }

  get loads(): IterableIterator<Load> {
    return this.loadMap.values();
  }

  get loadCount(): number {
    return this.loadMap.size;
  }

  /** Loads created since the start (ids are given out in order from 1). */
  get loadsCreated(): number {
    return this.nextLoadId - 1;
  }

  /** World pose of a load (or null if it is not held by any node). */
  poseOf(load: Load, out: Pose = pose()): Pose | null {
    return load.holder ? load.holder.poseOf(load, out) : null;
  }

  /** Call `fn` for every placed load with its current world pose. The pose object is reused. */
  forEachLoad(fn: (load: Load, pose: Pose) => void): void {
    const p = this.scratch;
    for (const load of this.loadMap.values()) {
      if (!load.holder) continue;
      load.holder.poseOf(load, p);
      fn(load, p);
    }
  }

  // ---------------------------------------------------------------- time

  /**
   * Run `fn` after `delay` seconds of simulation time. A negative delay runs
   * it now (at the current time). Throws if `delay` is not a finite number.
   */
  schedule(delay: number, fn: () => void): ScheduledEvent {
    if (!Number.isFinite(delay)) throw new Error(`schedule: delay must be a finite number, got ${delay}`);
    return this.events.push(this.time + Math.max(0, delay), fn);
  }

  /**
   * Run `fn` at absolute simulation time `t`. A time already past is clamped
   * to now (it runs at the current time, after events already due). Throws if
   * `t` is not a finite number.
   */
  at(t: number, fn: () => void): ScheduledEvent {
    if (!Number.isFinite(t)) throw new Error(`at: time must be a finite number, got ${t}`);
    return this.events.push(Math.max(this.time, t), fn);
  }

  /** Cancel a scheduled event: it won't run. Cancelling twice, or after it ran, does nothing. */
  cancel(ev: ScheduledEvent): void {
    ev.cancelled = true;
  }

  /** Advance the simulation by one fixed step. */
  step(): void {
    // Derive time from the step count so it never drifts (20 ms × 1,000 is exactly 20 s).
    const end = (this.stepCount + 1) * this.dt;
    const ev = this.events;
    while (ev.peekTime() <= end) {
      const e = ev.pop();
      if (!e) break;
      if (e.cancelled) continue;
      this.time = Math.max(this.time, e.time);
      e.fn();
    }
    this.time = end;
    this.stepCount++;
    for (const s of this.steppers) s.step();
    for (const t of this.trackList) t.step();
  }

  /**
   * Step until simulation time reaches `t`. Returns the number of steps taken.
   * `maxSteps` caps the work done in one call (useful to keep a frame responsive).
   */
  advanceTo(t: number, maxSteps = Infinity): number {
    let n = 0;
    while (this.time + this.dt / 2 < t && n < maxSteps) {
      this.step();
      n++;
    }
    return n;
  }

  /** Run for `duration` seconds of simulation time. */
  run(duration: number): number {
    return this.advanceTo(this.time + duration);
  }

  // ---------------------------------------------------------------- routing

  /** Forget cached routes; called automatically when the graph changes. */
  invalidateRoutes(): void {
    this.routeCache = new Map();
  }

  /** Number of hops from each node to `destId` (only nodes that can reach it). */
  distancesTo(destId: string): Map<FlowNode, number> {
    const cached = this.routeCache.get(destId);
    if (cached) return cached;
    const dist = new Map<FlowNode, number>();
    const dest = this.nodeMap.get(destId);
    if (dest) {
      // Reverse adjacency: which tracks lead into each node.
      const into = new Map<FlowNode, FlowNode[]>();
      for (const n of this.nodeMap.values()) {
        const outs = n instanceof Track ? n.exits : n.outlets?.();
        if (!outs) continue;
        for (const e of outs) {
          let list = into.get(e);
          if (!list) {
            list = [];
            into.set(e, list);
          }
          list.push(n);
        }
      }
      dist.set(dest, 0);
      const queue: FlowNode[] = [dest];
      for (let i = 0; i < queue.length; i++) {
        const n = queue[i] as FlowNode;
        const d = dist.get(n) as number;
        for (const prev of into.get(n) ?? []) {
          if (prev.down) continue;
          if (!dist.has(prev)) {
            dist.set(prev, d + 1);
            queue.push(prev);
          }
        }
      }
    }
    this.routeCache.set(destId, dist);
    return dist;
  }

  /**
   * Of `candidates`, the one that is up and fewest hops from `dest`
   * (ties: the earlier candidate). Null if none reaches it. Without a
   * destination, the first candidate that is up.
   */
  closestTo(candidates: readonly FlowNode[], dest: string | null): FlowNode | null {
    if (!dest) return candidates.find((c) => !c.down) ?? null;
    const dist = this.distancesTo(dest);
    let best: FlowNode | null = null;
    let bestD = Infinity;
    for (const c of candidates) {
      if (c.down) continue;
      const d = dist.get(c);
      if (d !== undefined && d < bestD) {
        best = c;
        bestD = d;
      }
    }
    return best;
  }

  /**
   * Choose the exit a load should take from the end of `track`; null means wait.
   * With a destination: the exit that is up and fewest hops (graph edges, not
   * metres) from it, ties to the earlier exit. If that exit is full and the
   * track's policy is `recirculate`, the next-fewest-hops exit with room.
   * Without one: the first exit that is up. A track `router` overrides all of this.
   */
  route(track: Track, load: Load): FlowNode | null {
    const exits = track.exits;
    if (exits.length === 0) return null;
    if (track.router) return track.router(load, track, this);
    if (exits.length === 1) return exits[0] as FlowNode;
    if (!load.dest) {
      // No destination: the first exit that is up.
      for (const e of exits) if (!e.down) return e;
      return exits[0] as FlowNode;
    }

    const dist = this.distancesTo(load.dest);
    let best: FlowNode | null = null;
    let bestD = Infinity;
    for (const e of exits) {
      if (e.down) continue;
      const d = dist.get(e);
      if (d !== undefined && d < bestD) {
        best = e;
        bestD = d;
      }
    }
    if (!best) {
      this.metrics.inc('route.unreachable');
      // No exit leads there even when all are up: a modelling error on this track.
      if (!exits.some((e) => dist.has(e))) this.metrics.inc(`${track.id}.unreachable`);
      for (const e of exits) if (!e.down) return e;
      return null;
    }
    if (track.policy === 'wait' || best.canAccept(load)) return best;

    // Recirculate: the closest other exit that still reaches the destination and has room.
    let alt: FlowNode | null = null;
    let altD = Infinity;
    for (const e of exits) {
      if (e === best || e.down) continue;
      const d = dist.get(e);
      if (d !== undefined && d < altD && e.canAccept(load)) {
        alt = e;
        altD = d;
      }
    }
    if (alt) {
      this.metrics.inc('route.recirculated');
      return alt;
    }
    return best;
  }
}

function isFlowNode(x: object): x is FlowNode {
  const n = x as Partial<FlowNode>;
  return typeof n.id === 'string' && typeof n.canAccept === 'function' && typeof n.accept === 'function';
}

function isStepper(x: object): x is Stepper {
  return typeof (x as Partial<Stepper>).step === 'function';
}
