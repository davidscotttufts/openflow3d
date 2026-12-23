import { failures } from '../core/failures.js';
import { Load } from '../core/load.js';
import type { FlowNode } from '../core/load.js';
import type { Pose } from '../core/math.js';
import { monitor } from '../core/monitor.js';
import { Simulation } from '../core/simulation.js';
import { type CheckpointOptions, Timeline } from '../core/timeline.js';
import { assertKnownKeys } from '../core/keys.js';
import { buildScenario } from '../scenario/build.js';
import type { BuiltScenario } from '../scenario/assemble.js';
import { checkSeed } from '../scenario/options.js';
import { assertScenario } from '../scenario/validate.js';
import type { WorkerEventLike, WorkerLike } from './pool.js';
import {
  ALIVE,
  CONTROL_WORDS,
  CREATED,
  FLAGS,
  HOLD,
  HOLDER,
  ID,
  type LiveCommand,
  type LiveInfo,
  type LiveMessage,
  type LoadStyle,
  META_KEYS,
  META_WORDS,
  RING,
  SLOT_FREE,
  SLOT_PUBLISHED,
  STRIDE,
  STYLE,
  type SnapMeta,
  type SnapViews,
  interpolate,
  ringViews,
  snapViews,
} from './live-protocol.js';
import { EquipmentLayout } from './live-equipment.js';

export type { LiveInfo } from './live-protocol.js';

const OPTIONS = ['worker', 'seed', 'transport', 'lead', 'publishEvery', 'infoEvery', 'checkpoints'];
const EVENTS = ['snapshot', 'info', 'error'] as const;
/** No frame for this long (ms): the view is paused or gone, and new snapshots are shown as they come. */
const IDLE_MS = 100;

/** A Node `worker_threads` Worker, as far as WorkerTimeline uses it. */
interface NodeWorkerLike {
  postMessage(m: unknown, transfer?: unknown[]): void;
  on(event: string, fn: (v: unknown) => void): unknown;
  terminate(): unknown;
}

export interface WorkerTimelineOptions {
  /**
   * The worker that runs the simulation: a Worker running `serveLive()` (such
   * as `openflow3d/standalone/live-worker.js`), a function that makes one, or a
   * Node `worker_threads` Worker. The WorkerTimeline owns it and ends it in
   * `dispose()`.
   */
  worker: WorkerLike | NodeWorkerLike | (() => WorkerLike | NodeWorkerLike);
  /** Override the scenario's seed. */
  seed?: number;
  /**
   * How poses come over: "shared" (a SharedArrayBuffer ring, no copies; needs a
   * cross-origin isolated page in browsers), "transfer" (buffers handed back
   * and forth) or "auto" (shared when the page is cross-origin isolated).
   * Default "auto".
   */
  transport?: 'auto' | 'shared' | 'transfer';
  /** Wall-clock seconds of motion the worker runs ahead of the picture, so there is always a later snapshot to move toward. Default 0.05. */
  lead?: number;
  /** Least wall-clock milliseconds between pose snapshots while the worker runs (the view interpolates between them). Default 30. */
  publishEvery?: number;
  /** Wall-clock milliseconds between updates of everything but poses (`info`). Default 250. */
  infoEvery?: number;
  /** Checkpoints of the worker's run, for faster backward seeks (`TimelineOptions.checkpoints`); the worker prepares them while idle. */
  checkpoints?: CheckpointOptions;
}

interface Snap {
  meta: SnapMeta;
  views: SnapViews;
  release(): void;
}

type Listener<E> = (e: E) => void;

/**
 * The simulation a WorkerTimeline shows: the scenario built on the main thread
 * (for its layout: nodes, equipment, ids) but never stepped. Its loads, their
 * poses and the time come from the worker's snapshots, interpolated between
 * the last two; heat values, failures and warnings from the worker's slower
 * `info` updates. Everything else it holds stays as built (see docs/performance.md).
 */
class LiveSimulation extends Simulation {
  /** Set by WorkerTimeline once built. */
  live!: WorkerTimeline;

  override advanceTo(t: number, maxSteps = Infinity): number {
    if (typeof t !== 'number' || Number.isNaN(t)) throw new RangeError(`advanceTo: time must be a number of seconds, got ${t}`);
    void maxSteps;
    // During construction the base class may call this; there is nothing to show yet.
    if (this.live) internals(this.live).frame(t);
    return 0;
  }

  override step(): void {
    throw new Error('WorkerTimeline: its simulation runs in the worker and is not stepped here; seek the timeline or advance it with advanceTo(t)');
  }

  override forEachLoad(fn: (load: Load, pose: Pose) => void): void {
    internals(this.live).forEachLoad(fn);
  }

  override getLoad(id: number): Load | undefined {
    return internals(this.live).getLoad(id);
  }

  override get loads(): IterableIterator<Load> {
    return internals(this.live).loads();
  }

  override get loadCount(): number {
    return this.live ? internals(this.live).count() : 0;
  }

  override get loadsCreated(): number {
    return this.live?.info?.loadsCreated ?? 0;
  }

  override get loadsRemoved(): number {
    return this.live?.info?.loadsRemoved ?? 0;
  }
}

/** The private side of a WorkerTimeline that its simulation uses. */
interface Internals {
  frame(t: number): void;
  forEachLoad(fn: (load: Load, pose: Pose) => void): void;
  getLoad(id: number): Load | undefined;
  loads(): IterableIterator<Load>;
  count(): number;
}
const internalsOf = new WeakMap<WorkerTimeline, Internals>();
const internals = (w: WorkerTimeline): Internals => internalsOf.get(w)!;

function describe(e: WorkerEventLike | undefined): string {
  if (!e) return 'unknown';
  if (e.error instanceof Error) return e.error.message;
  if (typeof e.message === 'string' && e.message) return e.message;
  if (e.error !== undefined) return String(e.error);
  return 'unknown';
}

/** A Node worker_threads Worker as a WorkerLike that also passes a transfer list on. */
function wrapNode(w: NodeWorkerLike): WorkerLike {
  const fns: Record<string, ((e: WorkerEventLike) => void)[]> = { message: [], error: [], messageerror: [] };
  const emit = (type: string, e: WorkerEventLike) => {
    for (const fn of fns[type] ?? []) fn(e);
  };
  let stopping = false;
  w.on('message', (data) => emit('message', { data }));
  w.on('error', (error) => emit('error', { error, message: error instanceof Error ? error.message : String(error) }));
  w.on('messageerror', (error) => emit('messageerror', { error }));
  w.on('exit', (code) => {
    if (!stopping) emit('error', { message: `worker thread exited (code ${String(code)})` });
  });
  return {
    postMessage: ((m: unknown, transfer?: unknown[]) => (transfer ? w.postMessage(m, transfer) : w.postMessage(m))) as WorkerLike['postMessage'],
    addEventListener: (type, fn) => void fns[type]?.push(fn),
    terminate: () => {
      stopping = true;
      void w.terminate();
    },
  };
}

const isNodeWorker = (w: unknown): w is NodeWorkerLike => typeof (w as Partial<WorkerLike>).addEventListener !== 'function' && typeof (w as Partial<NodeWorkerLike>).on === 'function';
const isWorker = (w: unknown): w is WorkerLike | NodeWorkerLike =>
  !!w && typeof w === 'object' && typeof (w as Partial<WorkerLike>).postMessage === 'function' && typeof (w as Partial<WorkerLike>).terminate === 'function' && (typeof (w as Partial<WorkerLike>).addEventListener === 'function' || typeof (w as Partial<NodeWorkerLike>).on === 'function');

function positive(name: string, v: unknown, max: number): number | undefined {
  if (v === undefined) return undefined;
  if (!(typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= max)) throw new RangeError(`WorkerTimeline: ${name} must be a number from 0 to ${max}, got ${typeof v === 'number' ? String(v) : JSON.stringify(v)}`);
  return v;
}

/**
 * A scenario timeline whose simulation runs in a Web Worker (or a Node worker
 * thread), for a live view of a very large site: the main thread only draws.
 * Give it to FlowView as its `source`, in place of `scenarioTimeline(...)`:
 *
 * ```ts
 * const worker = new Worker(new URL('openflow3d/standalone/live-worker.js', import.meta.url));
 * const source = new WorkerTimeline(scenario, { worker });
 * const view = new FlowView({ container, source });
 * ```
 *
 * The worker builds the same model from the same scenario and seed and steps
 * it toward the time the view asks for (plus a short lead). Load poses come
 * back as packed snapshots (a SharedArrayBuffer ring when the page is
 * cross-origin isolated, otherwise buffers handed back and forth), and the
 * view's simulation interpolates between the last two. KPIs, counters, heat
 * values, failures and warnings come a few times a second in `info`.
 *
 * Results are the worker's run, so they are the main-thread run's bit for
 * bit; the picture between two snapshots is interpolated. For an exact frame
 * at `t` (video capture), `seek(t)`, `await ready()`, then draw: the view
 * then shows the snapshot taken at that step. Seeking back replays the run in
 * the worker (from a checkpoint if `checkpoints` is set), as a Timeline does.
 */
export class WorkerTimeline extends Timeline<BuiltScenario> {
  private shownInfo: LiveInfo | null = null;
  /** Infos of the current run, oldest first (the worker may be ahead of the picture). */
  private infos: LiveInfo[] = [];
  /** The error that stopped the worker, if one did. */
  error: Error | null = null;
  /** "shared" or "transfer": how poses come over. */
  readonly transport!: 'shared' | 'transfer';

  private mirror!: LiveSimulation;
  private built!: BuiltScenario;
  private worker!: WorkerLike;
  private disposed = false;
  private epoch = 0;
  private speedValue = 1;
  private playingValue = false;
  private readonly hooks = new Map<(sim: Simulation) => void, number>();
  private listeners: { snapshot: Listener<WorkerTimeline>[]; info: Listener<LiveInfo>[]; error: Listener<Error>[] } = { snapshot: [], info: [], error: [] };
  private waiters: { epoch: number; t: number; resolve: () => void; reject: (e: Error) => void }[] = [];
  // Snapshots of the current epoch, oldest first; `held` is what was on show before a seek, kept until the first new one.
  private snaps: Snap[] = [];
  private held: Snap | null = null;
  private a: Snap | null = null;
  private b: Snap | null = null;
  private alpha = 1;
  /** Steps the worker has been asked to reach (0 when it is only to stay put). */
  private wantStep = 0;
  private sentTarget = 0;
  private lastWall = 0;
  /** A seek showed a snapshot already here: keep it on show while no view moves the clock. */
  private pinned = false;
  /** When a view last asked for a time (performance.now()). */
  private frameAt = -Infinity;
  private rate = 0;
  private leadSeconds = 0.05;
  private styles: LoadStyle[] = [];
  private names: string[] = [];
  private slotLoads: (Load | undefined)[] = [];
  private slotHolders: FlowNode[] = [];
  private lastFound = { id: -1, slot: -1 };
  // Shared ring
  private ring: SharedArrayBuffer | null = null;
  private ringCapacity = 0;
  private ringHeld = new Set<number>();
  private freedPending = false;
  private readonly scratch: Pose = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 };
  // Moving parts of equipment
  private equipment!: EquipmentLayout;
  private applyEquipment!: (a: Float64Array | null, b: Float64Array, alpha: number) => void;
  /** Counts the pictures shown (caches of what is on show compare it). */
  private shownStamp = 0;
  private heldCache: { stamp: number; map: Map<string, Load[]> } = { stamp: -1, map: new Map() };

  constructor(scenario: unknown, opts: WorkerTimelineOptions) {
    // The base class builds a throwaway run here; this class shows `mirror` instead.
    super(() => undefined as unknown as BuiltScenario);
    if (!opts || typeof opts !== 'object') throw new TypeError(`WorkerTimeline: options must be an object with a worker, got ${opts === null ? 'null' : typeof opts}`);
    assertKnownKeys(opts, OPTIONS, 'WorkerTimeline');
    if (opts.seed !== undefined) checkSeed(opts.seed, 'WorkerTimeline');
    const transport = opts.transport ?? 'auto';
    if (!['auto', 'shared', 'transfer'].includes(transport)) throw new RangeError(`WorkerTimeline: transport must be "auto", "shared" or "transfer", got ${JSON.stringify(transport)}`);
    const shared = typeof SharedArrayBuffer === 'function' && typeof Atomics === 'object';
    if (transport === 'shared' && !shared) throw new Error('WorkerTimeline: transport "shared" needs SharedArrayBuffer, which this page does not have (it must be cross-origin isolated); use "transfer" or "auto"');
    const isolated = (globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated === true;
    (this as { transport: 'shared' | 'transfer' }).transport = transport === 'auto' ? (isolated && shared ? 'shared' : 'transfer') : transport;
    this.leadSeconds = positive('lead', opts.lead, 10) ?? 0.05;
    const publishEvery = positive('publishEvery', opts.publishEvery, 60_000) ?? 30;
    const infoEvery = positive('infoEvery', opts.infoEvery, 3_600_000) ?? 250;
    const cp = opts.checkpoints;
    if (cp !== undefined) {
      if (!cp || typeof cp !== 'object') throw new TypeError('WorkerTimeline: checkpoints must be { every, keep?, horizon? }');
      assertKnownKeys(cp, ['every', 'keep', 'horizon'], 'WorkerTimeline checkpoints');
      // The same checks as a Timeline's (throws now rather than in the worker).
      void new Timeline(() => undefined, { checkpoints: cp });
    }
    const spec = assertScenario(opts.seed === undefined ? scenario : { ...(scenario as object), seed: opts.seed });
    this.mirror = new LiveSimulation({ seed: spec.seed, dt: spec.dt, streams: spec.streams });
    this.built = buildScenario(this.mirror, spec);
    this.mirror.live = this;
    // Vehicles, shuttles, lifts, sorter trays, people and the rest: the worker sends them in this layout.
    this.equipment = new EquipmentLayout(this.mirror);
    const self = this;
    this.applyEquipment = this.equipment.bind(this.mirror, {
      load: (id) => this.findLoad(id),
      held: (id) => this.heldBy(id),
      get stamp() {
        return self.shownStamp;
      },
    });
    internalsOf.set(this, {
      frame: (t) => this.frame(t),
      forEachLoad: (fn) => this.forEachLoad(fn),
      getLoad: (id) => this.findLoad(id),
      loads: () => this.allLoads(),
      count: () => this.b?.meta.count ?? 0,
    });

    // The worker last: nothing above may leave it running if it throws.
    const w = opts.worker;
    let made: unknown;
    if (typeof w === 'function') made = w();
    else made = w;
    if (!isWorker(made)) throw new TypeError(`WorkerTimeline: worker must be a Worker (or a Node worker_threads Worker), or a function that makes one; got ${made === null ? 'null' : typeof made}`);
    this.worker = isNodeWorker(made) ? wrapNode(made) : made;
    const failed = (why: string) => (e: WorkerEventLike) => this.fail(`${why}: ${describe(e)}`);
    this.worker.addEventListener('error', failed('worker error'));
    this.worker.addEventListener('messageerror', failed('worker message could not be read'));
    this.worker.addEventListener('message', (e) => this.receive(e.data as LiveMessage));
    this.send({ of3dLive: 1, type: 'init', scenario, seed: opts.seed, transport: this.transport, publishEvery, infoEvery, ...(cp ? { checkpoints: cp } : {}) });
  }

  /**
   * KPIs, counters, heat values and failures from the worker: the newest it
   * sent for a step at or before the one on show (null until the first). It
   * comes every `infoEvery` ms, so while playing it can be that much behind
   * the picture; when the worker has stopped (after `ready()`), it is for the
   * step on show exactly.
   */
  get info(): LiveInfo | null {
    // The picture can step back (a seek, or a snapshot taken for an earlier step):
    // never hand out info for a step the picture hasn't reached.
    if (this.shownInfo && this.mirror && this.shownInfo.step > this.mirror.stepCount) this.showInfo();
    return this.shownInfo;
  }

  // ------------------------------------------------------------ Timeline

  /** The simulation the view draws: built here for its layout, with loads and time from the worker. */
  override get sim(): Simulation {
    return this.mirror ?? super.sim;
  }

  /** The scenario as built on the main thread (its nodes and KPI definitions; KPI values are in `info`). */
  override get context(): BuiltScenario {
    return this.built ?? super.context;
  }

  /**
   * The time on show. Just after a `seek` it is already the time sought,
   * while the loads, `sim.stepCount` and `info` are still those of the
   * picture before, until the first snapshot of the new run arrives (await
   * `ready()` for it).
   */
  override get time(): number {
    return this.mirror?.time ?? 0;
  }

  /** None on this side: the worker keeps its own (see `checkpoints` in the options). */
  override get checkpoints(): number[] {
    return [];
  }

  /** `fn` runs once on the simulation on show (FlowView adds its heat-map monitor this way). */
  override onBuild(fn: (sim: Simulation) => void): void {
    const n = this.hooks.get(fn) ?? 0;
    this.hooks.set(fn, n + 1);
    if (!n) fn(this.mirror);
  }

  override offBuild(fn: (sim: Simulation) => void): boolean {
    const n = this.hooks.get(fn);
    if (!n) return false;
    if (n > 1) this.hooks.set(fn, n - 1);
    else this.hooks.delete(fn);
    return true;
  }

  /** Start the run again from time 0 (in the worker). */
  override reset(): void {
    // The base class calls this while it is being built, before this class is.
    if (!this.mirror) return super.reset();
    this.assertLive('reset');
    this.newEpoch(0);
    this.send({ of3dLive: 1, type: 'reset', epoch: this.epoch });
  }

  /**
   * Show time `t`. The worker steps there (seeking back replays its run); the
   * picture moves when its snapshot arrives (await `ready()` for that). A
   * time already on show as a snapshot of its own is shown at once.
   */
  override seek(t: number): Simulation {
    if (!(typeof t === 'number' && Number.isFinite(t))) throw new RangeError(`WorkerTimeline.seek: time must be a finite number of seconds, got ${t}`);
    this.assertLive('seek');
    t = Math.max(0, t);
    const half = this.mirror.dt / 2;
    // The step advanceTo(t) ends on, if a snapshot of it and its info are here: show it, nothing to ask.
    const exact = this.snaps.find((s) => s.meta.time + half >= t && s.meta.time - half < t);
    if (exact && this.infos.some((i) => i.step === exact.meta.step)) {
      this.pin(exact);
      this.pinned = true;
      return this.mirror;
    }
    this.newEpoch(t);
    this.send({ of3dLive: 1, type: 'seek', epoch: this.epoch, t });
    return this.mirror;
  }

  /** Ready at once: the worker prepares its own checkpoints when idle. */
  override warm(budgetMs = 8): boolean {
    void budgetMs;
    return true;
  }

  override warmAll(): void {}

  // ------------------------------------------------------------ commands

  /**
   * Let the worker run on its own clock at `speed` simulated seconds per
   * second (without a view asking). A FlowView drives the worker itself while
   * it plays; use these without one, or to let the worker run ahead.
   */
  play(speed = this.speedValue): void {
    this.assertLive('play');
    this.speed = speed;
    this.playingValue = true;
    this.pinned = false;
    this.send({ of3dLive: 1, type: 'play', epoch: this.epoch, speed: this.speedValue });
  }

  /** Stop the worker's own clock (it still goes where a view asks). */
  pause(): void {
    this.assertLive('pause');
    this.playingValue = false;
    this.send({ of3dLive: 1, type: 'pause', epoch: this.epoch });
  }

  get playing(): boolean {
    return this.playingValue;
  }

  /** Simulated seconds per second of the worker's own clock. Default 1. */
  get speed(): number {
    return this.speedValue;
  }

  set speed(v: number) {
    if (!(typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= 1e6)) throw new RangeError(`WorkerTimeline: speed must be a number of simulated seconds per second, above 0 and at most 1000000, got ${typeof v === 'number' ? String(v) : JSON.stringify(v)}`);
    this.assertLive('speed');
    this.speedValue = v;
    if (this.playingValue) this.send({ of3dLive: 1, type: 'speed', epoch: this.epoch, speed: v });
  }

  /** Simulation time of the newest snapshot here (the worker may be further on). */
  get workerTime(): number {
    return this.snaps.length ? this.snaps[this.snaps.length - 1]!.meta.time : this.mirror.time;
  }

  /**
   * Resolves when the worker has reached the last time it was sent to (by
   * `seek`, `reset` or a view) and that snapshot and its `info` are here.
   * While the worker runs on its own clock (`play()`), it resolves at the
   * first snapshot at or past that time whose `info` is here; the picture
   * then moves on with the clock. Rejects if the worker fails or the
   * timeline is disposed.
   */
  ready(): Promise<void> {
    if (this.error) return Promise.reject(this.error);
    if (this.disposed) return Promise.reject(new Error('WorkerTimeline has been disposed'));
    const t = Math.max(this.sentTarget, this.mirror.time);
    // A seek that showed a snapshot already here waits for nothing more.
    if (this.pinned && this.b && this.infos.some((i) => i.step === this.b!.meta.step)) return Promise.resolve();
    return new Promise((resolve, reject) => {
      this.waiters.push({ epoch: this.epoch, t, resolve, reject });
      this.checkReady();
    });
  }

  /** Listen for a new snapshot ("snapshot"), new `info` ("info") or a failure ("error"). Returns a function that stops listening. */
  on(event: 'snapshot', fn: Listener<WorkerTimeline>): () => void;
  on(event: 'info', fn: Listener<LiveInfo>): () => void;
  on(event: 'error', fn: Listener<Error>): () => void;
  on(event: 'snapshot' | 'info' | 'error', fn: Listener<never>): () => void {
    if (!(EVENTS as readonly string[]).includes(event)) throw new RangeError(`WorkerTimeline.on: unknown event ${JSON.stringify(event)}; events are ${EVENTS.map((e) => JSON.stringify(e)).join(', ')}`);
    if (typeof fn !== 'function') throw new TypeError(`WorkerTimeline.on: the listener must be a function, got ${typeof fn}`);
    const list = this.listeners[event] as Listener<never>[];
    list.push(fn);
    return () => {
      const i = list.indexOf(fn);
      if (i >= 0) list.splice(i, 1);
    };
  }

  /** End the worker and let go of its buffers. The timeline can't be used after. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    try {
      this.worker.postMessage({ of3dLive: 1, type: 'close' } satisfies LiveCommand);
    } catch {
      // already gone
    }
    this.worker.terminate();
    const err = new Error('WorkerTimeline has been disposed');
    for (const w of this.waiters.splice(0)) w.reject(err);
    this.snaps = [];
    this.a = this.b = this.held = null;
    this.ring = null;
  }

  // ------------------------------------------------------------ inside

  private assertLive(what: string): void {
    if (this.disposed) throw new Error(`WorkerTimeline.${what}: the timeline has been disposed; make a new one`);
  }

  private send(m: LiveCommand, transfer?: Transferable[]): void {
    if (this.disposed) return;
    try {
      if (transfer) (this.worker.postMessage as (m: unknown, t: Transferable[]) => void)(m, transfer);
      else this.worker.postMessage(m);
    } catch (e) {
      this.fail(`could not send to the worker: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /** A seek or reset: a new run generation; what is on show stays until its first snapshot. */
  private newEpoch(t: number): void {
    this.epoch++;
    this.pinned = false;
    const keep = this.b ?? this.held;
    for (const s of this.snaps) if (s !== keep) s.release();
    if (this.held && this.held !== keep) this.held.release();
    this.held = keep;
    this.snaps = [];
    this.infos = [];
    this.a = null;
    this.b = keep;
    this.alpha = 1;
    this.mirror.time = t;
    this.sentTarget = t;
    this.rate = 0;
    this.lastWall = 0;
    this.flushFreed();
  }

  /** Show snapshot `s` exactly. */
  private pin(s: Snap): void {
    this.a = null;
    this.b = s;
    this.alpha = 1;
    this.mirror.time = s.meta.time;
    this.mirror.stepCount = s.meta.step;
    this.showInfo();
    this.showEquipment();
  }

  /** A view's frame asks for time `t`: ask the worker to run a little beyond it, then show `t` from the snapshots here. */
  private frame(t: number): void {
    if (this.disposed) return;
    if (this.error) throw this.error;
    this.collect();
    const now = performance.now();
    const shown = this.mirror.time;
    if (t > shown && this.lastWall) {
      const wall = (now - this.lastWall) / 1000;
      // Only frame-like gaps measure the clock's rate: two calls in a row (a jump) or a long pause say nothing about it.
      if (wall >= 0.004 && wall <= 0.25) {
        const r = (t - shown) / wall;
        this.rate = this.rate ? this.rate + (r - this.rate) * 0.2 : r;
      }
    }
    this.lastWall = now;
    this.frameAt = now;
    if (t !== shown) this.pinned = false;
    const dt = this.mirror.dt;
    // A clock that moves: run ahead of it, so there is a later snapshot to move toward. A still one (paused): just reach it.
    const target = t > shown ? t + this.rate * this.leadSeconds + dt : t;
    if (target > this.sentTarget + dt / 2) {
      this.sentTarget = target;
      this.send({ of3dLive: 1, type: 'to', epoch: this.epoch, t: target });
    }
    this.show(t);
  }

  /** Choose the two snapshots around `t` and how far between them; let go of older ones. */
  private show(t: number): void {
    const snaps = this.snaps;
    if (!snaps.length) return; // nothing of this run yet: keep what is on show
    if (this.held) {
      this.held.release();
      this.held = null;
      this.flushFreed();
    }
    let i = -1;
    for (let k = 0; k < snaps.length; k++) if (snaps[k]!.meta.time <= t + 1e-9) i = k;
    let a: Snap | null;
    let b: Snap;
    let shown: number;
    if (i < 0) {
      a = null;
      b = snaps[0]!;
      shown = b.meta.time;
    } else if (i === snaps.length - 1) {
      a = null;
      b = snaps[i]!;
      shown = b.meta.time;
    } else if (snaps[i]!.meta.time >= t) {
      // On a snapshot's own time: show it exactly (its loads, its step).
      a = null;
      b = snaps[i]!;
      shown = b.meta.time;
    } else {
      a = snaps[i]!;
      b = snaps[i + 1]!;
      shown = t;
    }
    // Older snapshots aren't needed again; keep at most HOLD so the worker always has room to write.
    const first = Math.max(0, i);
    for (const s of snaps.slice(0, first)) s.release();
    this.snaps = snaps.slice(first);
    while (this.snaps.length > HOLD) this.snaps.shift()!.release();
    if (a && !this.snaps.includes(a)) a = null;
    this.flushFreed();
    this.a = a;
    this.b = b;
    this.alpha = a ? (shown - a.meta.time) / (b.meta.time - a.meta.time) : 1;
    this.mirror.time = shown;
    this.mirror.stepCount = a ? a.meta.step : b.meta.step;
    this.showInfo();
    this.showEquipment();
  }

  /** Put the moving parts of equipment, interpolated like the loads, on the nodes the view draws. */
  private showEquipment(): void {
    const b = this.b;
    if (!b) return;
    this.shownStamp++;
    try {
      this.applyEquipment(this.a?.views.eq ?? null, b.views.eq, this.alpha);
    } catch (e) {
      this.fail(`could not show the equipment's state: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /** The loads on show held by node `id` (built once per picture, when first asked). */
  private heldBy(id: string): readonly Load[] {
    const c = this.heldCache;
    if (c.stamp !== this.shownStamp) {
      c.stamp = this.shownStamp;
      c.map = new Map();
      const b = this.b;
      if (b) {
        const i32 = b.views.i32;
        for (let s = 0; s < b.meta.slots; s++) {
          if ((i32[s * STRIDE + FLAGS]! & ALIVE) === 0) continue;
          const name = this.names[i32[s * STRIDE + HOLDER]!] ?? '';
          let list = c.map.get(name);
          if (!list) c.map.set(name, (list = []));
          list.push(this.loadAt(s, b));
        }
      }
    }
    return c.map.get(id) ?? [];
  }

  /** The worker must lay equipment out as this side does (the same openflow3d, the same scenario). */
  private sameLayout(equip: number): boolean {
    if (equip === this.equipment.words) return true;
    this.fail(`the worker sent ${equip} words of equipment state per snapshot where this page expects ${this.equipment.words}; are the worker script and the page from the same openflow3d version?`);
    return false;
  }

  private receive(m: LiveMessage): void {
    if (this.disposed || !m || m.of3dLive !== 1) return;
    switch (m.type) {
      case 'snap': {
        this.addTables(m.styles, m.names);
        if (!this.sameLayout(m.equip)) break;
        const buffer = m.buffer;
        const snap: Snap = {
          meta: m.meta,
          views: snapViews(buffer, Math.floor((buffer.byteLength - m.equip * 8) / (STRIDE * 4)), m.equip),
          release: () => this.send({ of3dLive: 1, type: 'give', buffer }, [buffer]),
        };
        this.take(snap);
        break;
      }
      case 'ring':
        if (!this.sameLayout(m.equip)) break;
        // The worker moved to a larger ring: what is held in the old one stays readable (it no longer writes there).
        this.ring = m.buffer;
        this.ringCapacity = m.capacity;
        this.ringHeld = new Set();
        break;
      case 'pub':
        this.addTables(m.styles, m.names);
        this.collect();
        break;
      case 'info':
        this.applyInfo(m.info);
        break;
      case 'error':
        this.fail(m.message);
        break;
    }
  }

  private addTables(styles: LoadStyle[], names: string[]): void {
    for (const s of styles) this.styles.push(s);
    for (const n of names) this.names.push(n);
  }

  /** A snapshot arrived: keep it if it belongs to the current run. */
  private take(s: Snap): void {
    if (s.meta.epoch !== this.epoch) {
      s.release();
      return;
    }
    this.snaps.push(s);
    // Nothing of this run on show yet (just after a seek), or no view is asking for times (paused, or none):
    // show the newest now. A playing view chooses in its next frame.
    if (!this.b || this.b === this.held || this.b.meta.epoch !== this.epoch || (!this.pinned && performance.now() - this.frameAt > IDLE_MS)) {
      if (this.held) {
        this.held.release();
        this.held = null;
      }
      this.pin(s);
    }
    // Keep at most HOLD, so the worker always has room to write. A snapshot a seek pinned stays on show:
    // the worker may still be running toward a target sent before the seek, and its later snapshots must
    // not push the pinned one out (that showed a time past the seek).
    while (this.snaps.length > HOLD) {
      const drop = this.pinned && this.snaps[0] === this.b && this.snaps.length > 1 ? 1 : 0;
      const old = this.snaps.splice(drop, 1)[0]!;
      if (old === this.a) {
        this.a = null;
        this.alpha = 1;
      }
      if (old === this.b) this.pin(this.snaps[this.snaps.length - 1]!);
      old.release();
    }
    this.flushFreed();
    this.checkReady();
    this.emit('snapshot', this);
  }

  /** Shared ring: take the slots the worker has published since the last look. */
  private collect(): void {
    const ring = this.ring;
    if (!ring || this.transport !== 'shared') return;
    const control = new Int32Array(ring, 0, CONTROL_WORDS);
    const found: Snap[] = [];
    for (let slot = 0; slot < RING; slot++) {
      if (this.ringHeld.has(slot) || Atomics.load(control, slot) !== SLOT_PUBLISHED) continue;
      const m = new Float64Array(ring, CONTROL_WORDS * 4 + slot * META_WORDS * 8, META_WORDS);
      const meta = {} as SnapMeta;
      META_KEYS.forEach((k, i) => (meta[k] = m[i]!));
      // Its tables are on their way (posted just after): take it at the next look.
      if (meta.styles > this.styles.length || meta.names > this.names.length) continue;
      const held = this.ringHeld;
      held.add(slot);
      found.push({
        meta,
        views: ringViews(ring, this.ringCapacity, slot, this.equipment.words),
        release: () => {
          if (!held.delete(slot)) return;
          Atomics.store(control, slot, SLOT_FREE);
          this.freedPending = true;
        },
      });
    }
    found.sort((x, y) => x.meta.epoch - y.meta.epoch || x.meta.step - y.meta.step);
    for (const s of found) this.take(s);
  }

  /** Tell the worker slots were freed (it may be waiting for one). */
  private flushFreed(): void {
    if (!this.freedPending) return;
    this.freedPending = false;
    this.send({ of3dLive: 1, type: 'freed' });
  }

  private applyInfo(info: LiveInfo): void {
    if (info.epoch !== this.epoch) return;
    this.infos.push(info);
    if (this.infos.length > 16) this.infos.shift();
    for (const w of info.warnings) this.mirror.warn(w);
    this.showInfo();
    this.checkReady();
    this.emit('info', info);
  }

  /** Call every listener of `event`; one that throws is reported and does not stop the others. */
  private emit<K extends 'snapshot' | 'info'>(event: K, value: K extends 'info' ? LiveInfo : WorkerTimeline): void {
    for (const fn of (this.listeners[event] as Listener<typeof value>[]).slice()) {
      try {
        fn(value);
      } catch (e) {
        console.error(`openflow3d: WorkerTimeline: ${event === 'info' ? 'an' : 'a'} "${event}" listener threw: ${e instanceof Error ? e.message : String(e)}`, e);
      }
    }
  }

  /** Make `info` the newest for a step at or before the one on show, and put its heat values and failures on the simulation the view draws. */
  private showInfo(): void {
    const step = this.mirror.stepCount;
    let pick: LiveInfo | null = null;
    for (const i of this.infos) if (i.step <= step) pick = i;
    if (!pick) {
      // Nothing at or before the step on show: drop info that is now ahead of the picture.
      if (this.shownInfo && this.shownInfo.step > step) this.shownInfo = null;
      return;
    }
    if (pick === this.shownInfo) return;
    this.shownInfo = pick;
    const sim = this.mirror;
    // Heat values into the monitor the view reads (its maps are the ones heat() returns).
    const m = monitor(sim);
    for (const kind of ['congestion', 'utilisation'] as const) {
      const map = m.heat(kind) as Map<string, number>;
      map.clear();
      for (const [k, v] of pick.heat[kind]) map.set(k, v);
    }
    const f = failures(sim);
    const down = new Set(pick.down);
    for (const t of f.downTargets) if (!down.has(t)) f.set(t, false);
    for (const t of down) if (!f.isDown(t)) f.set(t, true);
  }

  private checkReady(): void {
    if (!this.waiters.length) return;
    const half = this.mirror.dt / 2;
    const newest = this.snaps[this.snaps.length - 1] ?? (this.b && this.b.meta.epoch === this.epoch ? this.b : null);
    this.waiters = this.waiters.filter((w) => {
      if (w.epoch !== this.epoch) {
        // A later seek replaced the run it was waiting for: wait for that one instead.
        w.epoch = this.epoch;
        w.t = this.sentTarget;
      }
      const reached = (s: Snap) => s.meta.epoch === w.epoch && s.meta.time + half >= w.t - 1e-9 && this.infos.some((i) => i.step === s.meta.step);
      // Settled: the worker reached the target it was given and stopped there. On its own clock it
      // never stops: any snapshot at or past the target, with its info, will do.
      const ok = this.playingValue ? this.snaps.some(reached) || (!!newest && reached(newest)) : !!newest && newest.meta.settled === 1 && reached(newest);
      if (ok) w.resolve();
      return !ok;
    });
  }

  private fail(message: string): void {
    if (this.error || this.disposed) return;
    const err = new Error(`WorkerTimeline: ${message}`);
    this.error = err;
    for (const w of this.waiters.splice(0)) w.reject(err);
    const list = this.listeners.error.slice();
    for (const fn of list) fn(err);
    if (!list.length) console.error(`openflow3d: ${err.message}`);
  }

  // ------------------------------------------------------------ loads on show

  private loadAt(slot: number, snap: Snap): Load {
    const i32 = snap.views.i32;
    const o = slot * STRIDE;
    const id = i32[o + ID]!;
    const style = this.styles[i32[o + STYLE]!] ?? { kind: 'load', length: 0.6, width: 0.4, height: 0.3, dest: null };
    let load = this.slotLoads[slot];
    if (!load || load.id !== id) {
      if (load) load.holder = null; // it has left
      load = new Load(id, snap.views.f32[o + CREATED]!, { kind: style.kind, length: style.length, width: style.width, height: style.height });
      this.slotLoads[slot] = load;
    }
    load.color = style.color;
    load.dest = style.dest;
    load.holder = this.holderOf(slot);
    return load;
  }

  /** A stand-in holder per slot: its id is the holder's in the snapshot on show, its pose the interpolated one. */
  private holderOf(slot: number): FlowNode {
    let h = this.slotHolders[slot];
    if (!h) {
      const self = this;
      h = {
        get id() {
          const b = self.b;
          return b ? (self.names[b.views.i32[slot * STRIDE + HOLDER]!] ?? '') : '';
        },
        canAccept: () => false,
        accept: () => {
          throw new Error('WorkerTimeline: loads on show are read-only copies of the worker\'s');
        },
        poseOf: (_load: Load, out: Pose) => self.poseAt(slot, out),
      };
      this.slotHolders[slot] = h;
    }
    return h;
  }

  private poseAt(slot: number, out: Pose): Pose {
    const b = this.b!;
    return interpolate(this.a?.views ?? null, this.a?.meta.slots ?? 0, b.views, slot, this.alpha, out);
  }

  private forEachLoad(fn: (load: Load, pose: Pose) => void): void {
    const b = this.b;
    if (!b) return;
    const i32 = b.views.i32;
    const p = this.scratch;
    const n = b.meta.slots;
    for (let s = 0; s < n; s++) {
      if ((i32[s * STRIDE + FLAGS]! & ALIVE) === 0) continue;
      const load = this.loadAt(s, b);
      fn(load, this.poseAt(s, p));
    }
  }

  private findLoad(id: number): Load | undefined {
    const b = this.b;
    if (!b || !(Number.isInteger(id) && id > 0)) return undefined;
    const i32 = b.views.i32;
    const hit = (s: number) => s >= 0 && s < b.meta.slots && i32[s * STRIDE + ID] === id && (i32[s * STRIDE + FLAGS]! & ALIVE) !== 0;
    let slot = this.lastFound.id === id && hit(this.lastFound.slot) ? this.lastFound.slot : -1;
    if (slot < 0) for (let s = 0; s < b.meta.slots && slot < 0; s++) if (hit(s)) slot = s;
    if (slot < 0) return undefined;
    this.lastFound = { id, slot };
    return this.loadAt(slot, b);
  }

  private *allLoads(): IterableIterator<Load> {
    const b = this.b;
    if (!b) return;
    for (let s = 0; s < b.meta.slots; s++) if ((b.views.i32[s * STRIDE + FLAGS]! & ALIVE) !== 0) yield this.loadAt(s, b);
  }
}
