import type { Order } from './demand.js';
import { EventQueue, type ScheduledEvent } from './events.js';
import type { HistoryEntry } from './load.js';
import { Load, STATION_COST, type BusySource, type Failable, type FlowNode, type LoadInit } from './load.js';
import { type Pose, pose } from './math.js';
import { Metrics } from './metrics.js';
import { Rng, streamSeed } from './rng.js';
import { Track, type TrackOptions } from './track.js';
import { warnUnknownKeys } from './equipment/check.js';

export interface SimulationOptions {
  /**
   * Seed for the random number generator. Default 1. A whole number (negative
   * and large ones are fine: the generator uses it modulo 2^32, so seeds that
   * differ by a multiple of 2^32 give the same run). Anything else throws, so
   * NaN, 1.5 or "abc" can't silently give the same stream as another seed.
   */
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
   * Random streams. `"separate"` (default): sources and order streams draw
   * from `sim.stream('demand:<id>')` and random failures from
   * `sim.stream('failures:<target>')`, so adding or changing failures (or
   * other random draws) never shifts arrivals, and the other way round (common
   * random numbers across variants). `"shared"`: everything draws from
   * `sim.rng`, as 1.0-rc.8 and earlier did by default.
   */
  streams?: 'shared' | 'separate';
  /**
   * Route by destination through stations: a station's output counts as its
   * exit, so a load for a node beyond parallel stations takes a branch whose
   * station is up, and a failed station is routed around. A way through a
   * station counts 1000 extra hops, so a load is sent through one only when
   * no way around it leads to its destination. Default true; false routes as
   * 1.0-rc.5 and earlier did (routing stops at a station, so a destination
   * beyond one is unreachable and loads take the first exit that is up).
   */
  routeThroughStations?: boolean;
  /**
   * Default `TrackOptions.curveSpacing` for every track: keep the spacing between queueing loads on bends.
   * Default true; false spaces loads by distance along the path only, as 1.0-rc.5 and earlier did (they overlap a little on bends).
   */
  curveSpacing?: boolean;
}

/** The keys of SimulationOptions (for warnings about misspelt ones). */
export const SIM_OPTIONS: readonly string[] = ['seed', 'recordHistory', 'keepSamples', 'dt', 'loadHistory', 'streams', 'routeThroughStations', 'curveSpacing'];
const LOAD_KEYS: readonly string[] = ['kind', 'length', 'width', 'height', 'dest', 'route', 'color', 'data'];
const SIM_EVENTS: readonly (keyof SimEvents)[] = ['availability', 'processed', 'activity', 'ordered', 'warning', 'end'];

/**
 * One piece of work by a person, a vehicle or a station. It is announced when
 * the work starts (`SimEvents.activity`), and the engine fills in the rest as
 * it happens, so a time is missing until then. Times are simulation seconds.
 */
export interface Activity {
  /** A person's task, a move of one load by a vehicle or machine, or the work of a station or machine on one. */
  readonly kind: 'task' | 'move' | 'process';
  /** What a machine or a dock door does with the load; absent for crews, fleets and stations. */
  readonly work?: ActivityWork;
  /** Who does it, spelled like a failure target: "crew/person/0", "amr/vehicle/2", "aisle1/shuttle/3", "pick1". */
  readonly actor: string;
  /** Task: who asked for it (`CrewTask.from`). Move: the pickup. Process: the station. */
  readonly place: string | undefined;
  /** Move: the drop-off, once the load is aboard. */
  to?: string;
  /** Id of the load it is about. */
  load?: number;
  /** What else the task is about (`CrewTask.about`). */
  readonly about?: Readonly<Record<string, unknown>>;
  /** Task: when it was asked for. Move: when the load, or one like it, came to the pickup. */
  readonly asked?: number;
  /** Task that another led to (`CrewTask.then`): the first of them. */
  readonly first?: Activity;
  /** Set off, or began to process. */
  readonly began: number;
  /** Arrived where the work or the load is. */
  reached?: number;
  /** Move: set off with the load. */
  lifted?: number;
  /** Move: at the drop-off, with room there to set the load down. */
  delivered?: number;
  ended?: number;
  /** True if it ended before it was done: the vehicle failed or handed the job over, or there was nothing to collect. */
  dropped?: boolean;
}

/** See `Activity.work`. `ride` is a lift's or a sorter's. */
export type ActivityWork = 'store' | 'retrieve' | 'relocate' | 'ride' | 'stack' | 'unstack' | 'pick' | 'load' | 'unload';

/** Events the simulation announces to listeners. */
export interface SimEvents {
  /** A failure target went down or came back. */
  availability: { target: string; down: boolean };
  /** A station finished processing a load (before it is released). */
  processed: { station: string; load: Load };
  /** A person, a vehicle, a station or a machine started a piece of work. Keep the record: its later times are filled in as they happen. */
  activity: Activity;
  /** An `OrderStream` created an order. Sent before its `onOrder`. */
  ordered: Order;
  /**
   * Something looks like a modelling mistake but the run can go on (an
   * unknown destination id, a fleet that has stopped moving, ...). Each
   * distinct message is announced once; all are kept in `sim.warnings`.
   * With no listener, warnings also go to `console.warn`.
   */
  warning: { message: string };
  /** A `run()` call has finished (`time` is the simulation time it reached). Not sent by `advanceTo`, which views and timelines call in small pieces. */
  end: { time: number };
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
  /** Whether routing looks through stations (`SimulationOptions.routeThroughStations`). */
  readonly routeThroughStations: boolean;
  /** Default for `TrackOptions.curveSpacing` (`SimulationOptions.curveSpacing`). */
  readonly curveSpacing: boolean;
  /** @internal Set by `liftGroup` (src/core/lift-groups.ts): the exit toward a load's lift-group member, or undefined for the usual rule. */
  declare groupRoute?: (track: Track, load: Load) => FlowNode | undefined;

  constructor(opts: SimulationOptions = {}) {
    if (!opts || typeof opts !== 'object') throw new TypeError(`Simulation: options must be an object such as { seed: 1 }, got ${String(opts)}`);
    this.dt = opts.dt ?? 0.02;
    if (!(this.dt > 0) || !Number.isFinite(this.dt)) throw new Error(`dt must be a positive finite number, got ${typeof opts.dt === 'string' ? JSON.stringify(opts.dt) : opts.dt}`);
    this.seed = opts.seed ?? 1;
    if (!Number.isSafeInteger(this.seed)) throw new Error(`seed must be a whole number, got ${typeof opts.seed === 'string' ? JSON.stringify(opts.seed) : opts.seed}`);
    this.rng = new Rng(this.seed);
    this.luck = this.seed;
    this.recordHistory = opts.recordHistory ?? false;
    this.loadHistory = opts.loadHistory ?? Infinity;
    if (!(typeof this.loadHistory === 'number' && this.loadHistory >= 1 && (Number.isInteger(this.loadHistory) || this.loadHistory === Infinity)))
      throw new Error(`loadHistory must be a whole number, at least 1, got ${JSON.stringify(opts.loadHistory)}`);
    for (const k of ['recordHistory', 'keepSamples'] as const)
      if (opts[k] !== undefined && typeof opts[k] !== 'boolean') throw new TypeError(`${k} must be true or false, got ${JSON.stringify(opts[k])}`);
    this.streamMode = opts.streams ?? 'separate';
    if (this.streamMode !== 'shared' && this.streamMode !== 'separate') throw new Error(`streams must be "shared" or "separate", got ${JSON.stringify(opts.streams)}`);
    if (opts.keepSamples) this.metrics.keepSamples = true;
    if (opts.routeThroughStations !== undefined && typeof opts.routeThroughStations !== 'boolean') throw new TypeError(`routeThroughStations must be true or false, got ${JSON.stringify(opts.routeThroughStations)}`);
    this.routeThroughStations = opts.routeThroughStations ?? true;
    if (opts.curveSpacing !== undefined && typeof opts.curveSpacing !== 'boolean') throw new TypeError(`curveSpacing must be true or false, got ${JSON.stringify(opts.curveSpacing)}`);
    this.curveSpacing = opts.curveSpacing ?? true;
    warnUnknownKeys((m) => this.warn(m), 'Simulation', opts, SIM_OPTIONS);
  }

  private readonly streams = new Map<string, Rng>();
  /** Seed that named streams are derived from: `seed`, or that of the last `reseed`. */
  private luck: number;

  /**
   * A named random stream, independent of `rng` and of every other stream:
   * the same seed and name always give the same numbers, and drawing from it
   * never shifts the draws of `rng` or other streams. Use one per decision
   * maker (e.g. `policy:dispatch`) so that changing a policy keeps demand and
   * failures identical (common random numbers).
   */
  stream(name: string): Rng {
    // A name that isn't a non-empty string (5, '') is a mistake: stream(5) and stream('5') would be the same stream.
    if (typeof name !== 'string' || !name) throw new TypeError(`stream: name must be a non-empty string (got ${typeof name === 'string' ? '""' : JSON.stringify(name) ?? typeof name})`);
    let r = this.streams.get(name);
    if (!r) {
      r = Rng.derive(this.luck, name);
      this.streams.set(name, r);
    }
    return r;
  }

  /**
   * The generator a component should draw from for `name` (e.g. `demand:src1`):
   * `stream(name)`, or `rng` when the simulation was created with
   * `streams: 'shared'`.
   */
  rngFor(name: string): Rng {
    return this.streamMode === 'separate' ? this.stream(name) : this.rng;
  }

  /** Warnings so far, each distinct message once, in the order they were raised (see `SimEvents.warning`). */
  readonly warnings: string[] = [];
  private readonly warned = new Set<string>();

  /**
   * Raise a warning: a likely modelling mistake that doesn't stop the run.
   * Each distinct message is kept once in `warnings` and announced to
   * `on('warning')` listeners (or `console.warn` when there are none).
   */
  warn(message: string): void {
    if (this.warned.has(message)) return;
    this.warned.add(message);
    this.warnings.push(message);
    this.metrics.inc('warnings');
    if (this.listeners.get('warning')?.length) this.emit('warning', { message });
    else console.warn(`openflow3d: ${message}`);
  }

  /**
   * Listen for a simulation event. Returns a function that stops listening.
   * Throws for an unknown event name (`"warnings"` for `"warning"`) or a
   * listener that isn't a function.
   */
  on<K extends keyof SimEvents>(event: K, fn: (e: SimEvents[K]) => void): () => void {
    if (!SIM_EVENTS.includes(event)) throw new RangeError(`on: unknown event ${JSON.stringify(event)}; events are ${SIM_EVENTS.map((e) => JSON.stringify(e)).join(', ')}`);
    if (typeof fn !== 'function') throw new TypeError(`on("${event}"): listener must be a function, got ${fn === null ? 'null' : typeof fn}`);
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
   * A listener that throws doesn't stop the run or the other listeners: its
   * first error is reported with `console.error` and the rest are ignored.
   */
  emit<K extends keyof SimEvents>(event: K, e: SimEvents[K]): void {
    const list = this.listeners.get(event);
    if (!list?.length) return;
    // A copy, so a listener that unsubscribes (itself or another) doesn't make us skip one.
    for (const fn of list.slice()) {
      try {
        (fn as (x: SimEvents[K]) => void)(e);
      } catch (err) {
        if (this.failedListeners.has(fn)) continue;
        this.failedListeners.add(fn);
        console.error(`openflow3d: a "${event}" listener threw at t=${this.time.toFixed(2)} s (later errors from it are not reported):`, err);
      }
    }
  }

  private readonly failedListeners = new WeakSet<object>();

  /** Announce the start of a piece of work. Undefined if nobody listens; else the record to fill in. For equipment to call. */
  begin(make: () => Activity): Activity | undefined {
    if (!this.listeners.get('activity')?.length) return undefined;
    const a = make();
    this.emit('activity', a);
    return a;
  }

  // ---------------------------------------------------------------- registry

  /**
   * Register a node and/or stepper. Equipment constructors call this for you;
   * call it yourself only for custom components.
   */
  add<T extends object>(item: T): T {
    if (item === null || typeof item !== 'object') throw new Error(`sim.add: expected equipment (an object), got ${String(item)}`);
    if (item instanceof Track) {
      this.registerNode(item);
      this.trackList.push(item);
      return item;
    }
    if (isFlowNode(item)) this.registerNode(item);
    else if (typeof (item as Partial<Failable>).setDown === 'function' && typeof (item as Partial<Failable>).id === 'string') {
      const f = item as unknown as Failable;
      this.claimId(f.id);
      this.failableMap.set(f.id, f);
    } else {
      // Anything else with an id (a source, a proximity monitor): its id names its metrics, so it must be unique too.
      const id = (item as { id?: unknown }).id;
      if (typeof id === 'string') {
        this.claimId(id);
        this.otherIds.add(id);
      }
    }
    if (isStepper(item)) this.steppers.push(item);
    if (typeof (item as Partial<BusySource>).busyTimes === 'function') this.busyList.push(item as BusySource);
    return item;
  }

  private readonly otherIds = new Set<string>();

  /** Throws if `id` is already used by a node, failable equipment, or a source. */
  private claimId(id: string): void {
    if (this.nodeMap.has(id) || this.failableMap.has(id) || this.otherIds.has(id)) throw new Error(`Duplicate node id "${id}": every node, source and piece of equipment in a simulation needs its own id`);
  }

  /** True if something in the simulation (a node, failable equipment or a source) has this id. */
  hasId(id: string): boolean {
    return this.nodeMap.has(id) || this.failableMap.has(id) || this.otherIds.has(id);
  }

  private registerNode(node: FlowNode): void {
    this.claimId(node.id);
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
    if (!init || typeof init !== 'object') throw new TypeError(`createLoad: expected { length, width, height, dest, kind, ... }, got ${String(init)}`);
    warnUnknownKeys((m) => this.warn(m), 'createLoad', init, LOAD_KEYS);
    const load = new Load(this.nextLoadId++, this.time, init);
    if (this.loadHistory !== Infinity) load.historyLimit = this.loadHistory;
    if (load['trip']) load['trip'][0] = createdBy;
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
    if (typeof fn !== 'function') throw new TypeError(`schedule: fn must be a function, got ${typeof fn}`);
    return this.events.push(this.time + Math.max(0, delay), fn);
  }

  /**
   * Run `fn` at absolute simulation time `t`. A time already past is clamped
   * to now (it runs at the current time, after events already due). Throws if
   * `t` is not a finite number.
   */
  at(t: number, fn: () => void): ScheduledEvent {
    if (!Number.isFinite(t)) throw new Error(`at: time must be a finite number, got ${t}`);
    if (typeof fn !== 'function') throw new TypeError(`at: fn must be a function, got ${typeof fn}`);
    return this.events.push(Math.max(this.time, t), fn);
  }

  private readonly drawn = new Set<{ ev?: ScheduledEvent; draw: () => readonly [time: number, run: () => void] }>();

  /**
   * Schedule something whose time is drawn at random: `draw` gives the time and
   * what to run then (Infinity: nothing). It is called now, and again by
   * `reseed` if that comes before the time. Returns a function that cancels it.
   */
  atDrawn(draw: () => readonly [time: number, run: () => void]): () => void {
    if (typeof draw !== 'function') throw new TypeError(`atDrawn: draw must be a function giving [time, run], got ${draw === null ? 'null' : typeof draw}`);
    const wait: { ev?: ScheduledEvent; draw: typeof draw } = { draw };
    this.setDrawn(wait, draw());
    return () => {
      this.drawn.delete(wait);
      if (wait.ev) this.cancel(wait.ev);
    };
  }

  private setDrawn(wait: { ev?: ScheduledEvent; draw: () => readonly [number, () => void] }, got: readonly [number, () => void]): void {
    if (!Array.isArray(got) || got.length !== 2) throw new TypeError(`atDrawn: draw must return [time, run], got ${got === null ? 'null' : Array.isArray(got) ? `a list of ${got.length}` : typeof got}`);
    const [t, run] = got;
    // Kept even when it is never to come (Infinity): reseed draws it again, and with other luck it may come.
    this.drawn.add(wait);
    wait.ev = undefined;
    if (t === Infinity) return;
    wait.ev = this.at(t, () => {
      this.drawn.delete(wait);
      run();
    });
  }

  /**
   * Give the rest of the run other luck: what has happened stays, and every
   * random draw from now on comes from `seed`. A time that was already drawn
   * with `atDrawn` (a booked truck, a random failure or its repair, the next
   * order or unbooked truck) is drawn again, given that it hasn't come yet.
   * Work under way keeps the end it was given, and so does the next load of a
   * `Source`. For "what can still happen from here?": run to a moment, then
   * reseed, once for each future. Give it other seeds than the run's own: with
   * that one, its random streams start over and draw the same numbers again.
   */
  reseed(seed: number): void {
    if (!Number.isSafeInteger(seed)) throw new Error(`reseed: seed must be a whole number, got ${String(seed)}`);
    this.luck = seed;
    this.rng.setState(streamSeed(seed, 'reseed'));
    for (const [name, r] of this.streams) r.setState(Rng.derive(seed, name).getState());
    for (const wait of [...this.drawn]) {
      for (let n = 0; n < 1000; n++) {
        const next = wait.draw();
        // Not over yet: before the first step nothing is.
        if (!(next[0] > this.time || this.stepCount === 0)) continue;
        if (wait.ev) this.cancel(wait.ev);
        this.drawn.delete(wait);
        this.setDrawn(wait, next);
        break;
      }
      // A thousand draws all in the past: it is later than it could be, so it keeps its time.
    }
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
   * A time already past does nothing. Throws if `t` is NaN, or Infinity
   * without a finite `maxSteps` (it would never return).
   */
  advanceTo(t: number, maxSteps = Infinity): number {
    if (typeof t !== 'number' || Number.isNaN(t)) throw new RangeError(`advanceTo: time must be a number of seconds, got ${t}`);
    if (typeof maxSteps !== 'number' || Number.isNaN(maxSteps) || maxSteps < 0) throw new RangeError(`advanceTo: maxSteps must be a number, 0 or more, got ${maxSteps}`);
    if (t === Infinity && maxSteps === Infinity) throw new RangeError('advanceTo: time Infinity needs a finite maxSteps, or it would never return');
    let n = 0;
    while (this.time + this.dt / 2 < t && n < maxSteps) {
      this.step();
      n++;
    }
    return n;
  }

  /**
   * Run for `duration` seconds of simulation time. Throws unless it is a
   * finite number, 0 or more. The run stops at the step nearest to
   * `time + duration`, so a duration that isn't a whole number of steps is
   * rounded, and repeated short calls can drift (`run(0.03)` twice with dt
   * 0.02 ends at 0.04). To end at an absolute time, use `advanceTo(t)`.
   */
  run(duration: number): number {
    if (!(typeof duration === 'number' && Number.isFinite(duration) && duration >= 0)) throw new RangeError(`run: duration must be a finite number of seconds, 0 or more, got ${duration}`);
    if (duration / this.dt > Number.MAX_SAFE_INTEGER) throw new RangeError(`run: duration ${duration} s is more than 2^53 steps of ${this.dt} s; it would never finish`);
    const n = this.advanceTo(this.time + duration);
    this.emit('end', { time: this.time });
    return n;
  }

  // ---------------------------------------------------------------- routing

  /** Forget cached routes; called automatically when the graph changes. */
  invalidateRoutes(): void {
    this.routeCache = new Map();
    this.topoCache = new Map();
  }

  /** Number of hops from each node to `destId` (only nodes that can reach it). */
  distancesTo(destId: string): Map<FlowNode, number> {
    return this.hopsTo(destId, false);
  }

  /** The same, also through equipment that is down if `evenDown` (kept until the graph changes; the rest also until something fails or is repaired). */
  private hopsTo(destId: string, evenDown: boolean): Map<FlowNode, number> {
    const cache = evenDown ? this.topoCache : this.routeCache;
    const cached = cache.get(destId);
    if (cached) return cached;
    const dist = new Map<FlowNode, number>();
    const dest = this.nodeMap.get(destId);
    if (!dest && !this.hasId(destId)) this.warn(`a load's destination "${destId}" is not the id of any node, so it can't be routed there (a typo?)`);
    if (dest) {
      const into = this.reverseGraph();
      dist.set(dest, 0);
      // Dijkstra: every hop counts 1, plus the routeCost of a node passed through (all 1 by default, as a plain BFS).
      const heap: [number, FlowNode][] = [[0, dest]];
      const done = new Set<FlowNode>();
      while (heap.length) {
        const [d, n] = heapPop(heap);
        if (done.has(n)) continue;
        done.add(n);
        for (const prev of into.get(n) ?? []) {
          if (prev.down && !evenDown) continue;
          const nd = d + 1 + (prev instanceof Track ? 0 : (prev.routeCost ?? 0));
          const old = dist.get(prev);
          if (old === undefined || nd < old) {
            dist.set(prev, nd);
            heapPush(heap, [nd, prev]);
          }
        }
      }
    }
    cache.set(destId, dist);
    return dist;
  }

  private topoCache = new Map<string, Map<FlowNode, number>>();

  /**
   * A load for `dest` at the end of `track` has no exit that leads there:
   * warn once per track and destination, saying whether it is the layout
   * (nothing leads there) or failures (every way there is down right now).
   */
  private warnUnreachable(track: Track, dest: string, took: FlowNode | null): void {
    if (!this.nodeMap.has(dest)) return; // not a node: distancesTo already warned about the id
    const where = took ? `it takes the first exit that is up ("${took.id}")` : 'it waits';
    if (track.exits.some((e) => this.hopsTo(dest, true).has(e))) {
      this.warn(`Track "${track.id}": every way to destination "${dest}" is down (failed equipment), so ${where}; it may queue in front of the failure`);
    } else {
      const hint = this.routeThroughStations ? '' : ' (this simulation has routeThroughStations: false, so routing stops at stations)';
      this.warn(`Track "${track.id}": no exit leads to destination "${dest}", so loads for it take the first exit that is up${hint}`);
    }
  }

  /** Which nodes lead into each node: track exits and equipment outlets. */
  private reverseGraph(): Map<FlowNode, FlowNode[]> {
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
    return into;
  }

  /**
   * Of `candidates`, the one that is up and fewest hops from `dest`
   * (ties: the earlier candidate). Null if none reaches it. Without a
   * destination, the first candidate that is up.
   */
  closestTo(candidates: readonly FlowNode[], dest: string | null): FlowNode | null {
    return this.closest(candidates, dest, false);
  }

  /**
   * Where a machine with several ways out (a lift, a fleet) takes a load: as
   * `closestTo`, but if the ways to its destination are only down, the closest
   * of those, where the load waits for the repair rather than go astray. Null
   * if nothing leads there, with a warning: a mistake in the layout.
   */
  wayOut(from: { id: string }, candidates: readonly FlowNode[], dest: string | null): FlowNode | null {
    const best = this.closest(candidates, dest, false) ?? this.closest(candidates, dest, true);
    if (!best && dest && candidates.length > 1 && this.nodeMap.has(dest)) this.warn(`"${from.id}": no way out leads to destination "${dest}", so loads for it take the first one`);
    return best;
  }

  private closest(candidates: readonly FlowNode[], dest: string | null, evenDown: boolean): FlowNode | null {
    if (!dest) return candidates.find((c) => evenDown || !c.down) ?? null;
    const dist = this.hopsTo(dest, evenDown);
    let best: FlowNode | null = null;
    let bestD = Infinity;
    for (const c of candidates) {
      if (c.down && !evenDown) continue;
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
   * track's policy is `recirculate`, the next-fewest-hops exit with room that
   * doesn't lead through a station the best way avoids.
   * Without one: the first exit that is up. A track `router` overrides all of this.
   */
  route(track: Track, load: Load): FlowNode | null {
    const exits = track.exits;
    if (exits.length === 0) return null;
    if (track.router) {
      const r = track.router(load, track, this);
      if (r !== null && !exits.includes(r)) throw new Error(`Track "${track.id}": its router returned ${r === undefined ? 'undefined' : `"${(r as FlowNode).id}"`} for load ${load.id}; it must return one of the track's exits, or null to wait`);
      return r;
    }
    if (exits.length === 1) {
      // Only one way on, but still say so if the destination is not an id at all (as a choice of exits would).
      if (load.dest && !this.hasId(load.dest)) this.distancesTo(load.dest);
      return exits[0] as FlowNode;
    }
    if (!load.dest) {
      // No destination: the first exit that is up.
      for (const e of exits) if (!e.down) return e;
      return exits[0] as FlowNode;
    }
    // A lift group's member (src/core/lift-groups.ts): set only when the simulation has a group.
    const g = this.groupRoute?.(track, load);
    if (g) return g;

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
      let fallback: FlowNode | null = null;
      for (const e of exits)
        if (!e.down) {
          fallback = e;
          break;
        }
      this.warnUnreachable(track, load.dest, fallback);
      return fallback;
    }
    if (track.policy === 'wait' || best.canAccept(load)) return best;

    // Recirculate: the closest other exit that still reaches the destination and has room.
    let alt: FlowNode | null = null;
    let altD = Infinity;
    for (const e of exits) {
      if (e === best || e.down) continue;
      const d = dist.get(e);
      // Not through a station it has no work at: a full exit is worth waiting for, or another way round, but not that.
      if (d !== undefined && d < altD && d < bestD + STATION_COST && e.canAccept(load)) {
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

/** Min-heap by distance (the order of equal distances doesn't change the result). */
function heapPush(h: [number, FlowNode][], e: [number, FlowNode]): void {
  h.push(e);
  let i = h.length - 1;
  while (i > 0) {
    const p = (i - 1) >> 1;
    if ((h[p] as [number, FlowNode])[0] <= e[0]) break;
    h[i] = h[p] as [number, FlowNode];
    i = p;
  }
  h[i] = e;
}
function heapPop(h: [number, FlowNode][]): [number, FlowNode] {
  const top = h[0] as [number, FlowNode];
  const last = h.pop() as [number, FlowNode];
  if (h.length) {
    let i = 0;
    for (;;) {
      const l = 2 * i + 1;
      if (l >= h.length) break;
      const c = l + 1 < h.length && (h[l + 1] as [number, FlowNode])[0] < (h[l] as [number, FlowNode])[0] ? l + 1 : l;
      if ((h[c] as [number, FlowNode])[0] >= last[0]) break;
      h[i] = h[c] as [number, FlowNode];
      i = c;
    }
    h[i] = last;
  }
  return top;
}

function isFlowNode(x: object): x is FlowNode {
  const n = x as Partial<FlowNode>;
  return typeof n.id === 'string' && typeof n.canAccept === 'function' && typeof n.accept === 'function';
}

function isStepper(x: object): x is Stepper {
  return typeof (x as Partial<Stepper>).step === 'function';
}
