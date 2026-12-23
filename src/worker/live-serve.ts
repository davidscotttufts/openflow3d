import { failures } from '../core/failures.js';
import { monitor } from '../core/monitor.js';
import type { Simulation } from '../core/simulation.js';
import { Timeline } from '../core/timeline.js';
import { buildScenario } from '../scenario/build.js';
import { checkSeed } from '../scenario/options.js';
import { assertScenario } from '../scenario/validate.js';
import type { BuiltScenario } from '../scenario/assemble.js';
import {
  CONTROL_WORDS,
  HOLD,
  type LiveCommand,
  type LiveInfo,
  type LiveMessage,
  META_KEYS,
  META_WORDS,
  RING,
  SLOT_FREE,
  SLOT_PUBLISHED,
  SLOT_WRITING,
  STRIDE,
  type SnapMeta,
  PosePacker,
  ringBytes,
  ringViews,
  snapBytes,
  snapViews,
} from './live-protocol.js';
import { EquipmentLayout } from './live-equipment.js';
import { workerError } from './scripts.js';

/** What the worker side talks through: a worker's global scope, a `worker_threads` parentPort, or a test double. */
export interface LiveScope {
  addEventListener(type: 'message', fn: (e: { data: unknown }) => void): void;
  postMessage(m: unknown, transfer?: Transferable[]): void;
}

const now = () => performance.now();
/** Longest the worker steps before it looks at its messages again, ms. */
const SLICE_MS = 8;

/**
 * The worker side of a WorkerTimeline: holds the real run (a Timeline of the
 * scenario, so it can seek back), steps it toward the target the main thread
 * asks for, and publishes pose snapshots and, less often, everything else.
 * Exported for tests; `serveLive()` is what a worker script calls.
 */
export class LiveRunner {
  private tl: Timeline<BuiltScenario> | null = null;
  private readonly packer = new PosePacker();
  /** Where the moving parts of equipment go in a snapshot (laid out from the first run). */
  private equipment: EquipmentLayout | null = null;
  private epoch = 0;
  private target = 0;
  private clock: { speed: number; wall: number; sim: number } | null = null;
  private transport: 'shared' | 'transfer' = 'transfer';
  private publishEvery = 15;
  private infoEvery = 250;
  private lastPublish = -Infinity;
  private lastInfo = -Infinity;
  /** Step, epoch and settled flag of the last snapshot published, so a settled run isn't published twice. */
  private published = { step: -1, epoch: -1, settled: false };
  private infoSent = { step: -1, epoch: -1 };
  private pending = false;
  /** Time a seek asked for, while the worker is still on its way there (nothing is published until then). */
  private seekTo: number | null = null;
  /** The run keeps checkpoints: prepare them while idle. */
  private warming = false;
  private scheduled = false;
  private closed = false;
  private failed = false;
  private warningsSent = 0;
  // Shared ring
  private ring: SharedArrayBuffer | null = null;
  private ringCapacity = 0;
  // Transferred buffers
  private readonly buffers: ArrayBuffer[] = [];
  private buffersMade = 0;
  private readonly tick: () => void;
  private readonly channel: MessageChannel | null;
  private readonly immediate: ((fn: () => void) => unknown) | null;

  constructor(private readonly post: (m: LiveMessage, transfer?: Transferable[]) => void) {
    this.tick = () => {
      this.scheduled = false;
      this.loop();
    };
    // Node: setImmediate, which lets timers and incoming messages in between (a port posting to
    // itself can be drained in one go there). Browsers: a message to itself, which yields to
    // incoming messages without setTimeout's 4 ms clamp.
    this.immediate = (globalThis as { setImmediate?: (fn: () => void) => unknown }).setImmediate ?? null;
    this.channel = !this.immediate && typeof MessageChannel === 'function' ? new MessageChannel() : null;
    if (this.channel) {
      this.channel.port1.onmessage = this.tick;
      // In Node, this channel alone must not keep a process (or a thread) alive.
      (this.channel.port1 as { unref?: () => void }).unref?.();
      (this.channel.port2 as { unref?: () => void }).unref?.();
    }
  }

  /** The live run (for tests). */
  get sim(): Simulation | null {
    return this.tl?.sim ?? null;
  }

  handle(m: LiveCommand): void {
    if (!m || m.of3dLive !== 1 || this.closed) return;
    try {
      this.command(m);
    } catch (e) {
      this.fail(e);
    }
  }

  private command(m: LiveCommand): void {
    if (m.type === 'close') {
      this.close();
      return;
    }
    if (m.type === 'init') {
      if (m.seed !== undefined) checkSeed(m.seed, 'WorkerTimeline');
      const spec = assertScenario(m.seed === undefined ? m.scenario : { ...(m.scenario as object), seed: m.seed });
      const tl = new Timeline((sim) => buildScenario(sim, spec), { seed: spec.seed, dt: spec.dt, streams: spec.streams, ...(m.checkpoints ? { checkpoints: m.checkpoints } : {}) });
      // Heat maps sample from time 0 in every run, as FlowView's own monitor does.
      tl.onBuild((sim) => void monitor(sim));
      this.tl = tl;
      this.equipment = new EquipmentLayout(tl.sim);
      this.transport = m.transport;
      this.publishEvery = m.publishEvery;
      this.infoEvery = m.infoEvery;
      this.warming = !!m.checkpoints;
      this.settle();
      return;
    }
    if (m.type === 'give') {
      this.buffers.push(m.buffer);
      if (this.pending) this.schedule();
      return;
    }
    if (m.type === 'freed') {
      if (this.pending) this.schedule();
      return;
    }
    const tl = this.tl;
    if (!tl) throw new Error('WorkerTimeline: the worker got a command before its scenario');
    if (this.failed) return;
    if (m.type === 'seek' || m.type === 'reset') {
      this.epoch = m.epoch;
      const t = m.type === 'reset' ? 0 : Math.max(0, m.t);
      const back = m.type === 'reset' || t < tl.sim.time - tl.sim.dt / 2;
      if (m.type === 'reset') tl.reset();
      else if (back) {
        // Back to the latest checkpoint at or before t (or a fresh run); the steps from there are taken in slices below.
        let from = 0;
        for (const c of tl.checkpoints) if (c <= t + 1e-9 && c > from) from = c;
        tl.seek(from);
      }
      // A rebuilt run gives out load ids from 1 again: slots start afresh.
      if (back) this.packer.clear();
      // The steps to t are taken in slices, like any others, so the worker keeps answering messages,
      // and nothing is published until it gets there.
      this.target = t;
      this.seekTo = t;
      if (this.clock) this.clock = { ...this.clock, wall: now(), sim: t };
      this.settle();
      return;
    }
    if (m.epoch !== this.epoch) return; // meant for a run since replaced by a seek
    if (m.type === 'to') {
      if (m.t > this.target) this.target = m.t;
    } else if (m.type === 'play') {
      this.clock = { speed: m.speed, wall: now(), sim: Math.max(tl.sim.time, this.target) };
    } else if (m.type === 'speed') {
      if (this.clock) this.clock = { speed: m.speed, wall: now(), sim: this.clockTime() };
    } else if (m.type === 'pause') {
      if (this.clock) this.target = Math.max(this.target, this.clockTime());
      this.clock = null;
    }
    this.schedule();
  }

  private clockTime(): number {
    const c = this.clock!;
    return c.sim + ((now() - c.wall) / 1000) * c.speed;
  }

  private schedule(): void {
    if (this.scheduled || this.closed) return;
    this.scheduled = true;
    if (this.immediate) this.immediate(this.tick);
    else if (this.channel) this.channel.port2.postMessage(null);
    else setTimeout(this.tick, 0);
  }

  /** Publish the run where it is now, with its info: after init, a seek or a reset. */
  private settle(): void {
    this.lastPublish = -Infinity;
    this.lastInfo = -Infinity;
    this.loop();
  }

  private loop(): void {
    const tl = this.tl;
    if (!tl || this.closed || this.failed) return;
    try {
      const sim = tl.sim;
      const end = now() + SLICE_MS;
      if (this.clock) this.target = Math.max(this.target, this.clockTime());
      const half = sim.dt / 2;
      while (sim.time + half < this.target && now() < end) sim.advanceTo(this.target, 1);
      const settled = !(sim.time + half < this.target) && !this.clock;
      if (this.seekTo !== null) {
        if (sim.time + half < this.seekTo) {
          this.schedule();
          return;
        }
        this.seekTo = null;
        // As Timeline.seek would have: the run has been this far (for its checkpoints).
        tl.seek(sim.time);
      }
      const t = now();
      // A pause that stops on the step last published while running publishes it again, settled (ready() waits for that).
      const fresh = this.published.step !== sim.stepCount || this.published.epoch !== this.epoch || (settled && !this.published.settled);
      const newInfo = this.infoSent.step !== sim.stepCount || this.infoSent.epoch !== this.epoch;
      const infoDue = newInfo && t - this.lastInfo >= this.infoEvery;
      // An info goes with a snapshot of its own step, so the main thread can match the two (ready() while the clock runs).
      if (fresh && (settled || this.pending || infoDue || t - this.lastPublish >= this.publishEvery)) this.publish(settled);
      if (newInfo && ((settled && !this.pending) || infoDue)) this.sendInfo(settled);
      if (!settled || this.pending) {
        // Waiting for a buffer, or for a published snapshot to be released.
        if (this.pending && settled) return;
        this.schedule();
      } else if (this.warming && !tl.warm(SLICE_MS)) this.schedule(); // idle: prepare checkpoints a slice at a time
    } catch (e) {
      this.fail(e);
    }
  }

  /** True if a buffer or ring slot is free to write a snapshot into. */
  private canPublish(): boolean {
    if (this.transport === 'transfer') return this.buffers.length > 0 || this.buffersMade < HOLD + 1;
    if (!this.ring) return true;
    const control = new Int32Array(this.ring, 0, CONTROL_WORDS);
    for (let s = 0; s < RING; s++) if (Atomics.load(control, s) === SLOT_FREE) return true;
    return false;
  }

  private publish(settled: boolean): void {
    if (!this.canPublish()) {
      this.pending = true;
      return;
    }
    const sim = this.tl!.sim;
    const slots = this.packer.assign(sim);
    if (this.transport === 'shared') this.publishShared(sim, slots, settled);
    else this.publishTransfer(sim, slots, settled);
  }

  private meta(settled: boolean): SnapMeta {
    const sim = this.tl!.sim;
    return { time: sim.time, step: sim.stepCount, epoch: this.epoch, slots: this.packer.slots, count: this.packer.count, styles: this.packer.styles.length, names: this.packer.names.length, settled: settled ? 1 : 0 };
  }

  private publishTransfer(sim: Simulation, slots: number, settled: boolean): void {
    const equip = this.equipment!.words;
    const bytes = snapBytes(Math.max(1, slots), equip);
    let buf: ArrayBuffer | undefined;
    while (this.buffers.length) {
      const b = this.buffers.pop()!;
      if (b.byteLength >= bytes) {
        buf = b;
        break;
      }
      this.buffersMade--; // too small for the loads now: let it go
    }
    // HOLD on the main thread, one being written here.
    if (!buf && this.buffersMade < HOLD + 1) {
      // Room to grow, so a few more loads don't mean a new buffer.
      buf = new ArrayBuffer(snapBytes(Math.ceil(Math.max(1, slots) * 1.5), equip));
      this.buffersMade++;
    }
    if (!buf) {
      this.pending = true;
      return;
    }
    this.pending = false;
    const v = snapViews(buf, Math.floor((buf.byteLength - equip * 8) / (STRIDE * 4)), equip);
    this.packer.write(sim, v.f32, v.i32);
    this.equipment!.write(sim, v.eq);
    const meta = this.meta(settled);
    const tables = this.packer.takeTables();
    this.post({ of3dLive: 1, type: 'snap', meta, buffer: buf, equip, styles: tables.styles, names: tables.names }, [buf]);
    this.published = { step: sim.stepCount, epoch: this.epoch, settled };
    this.lastPublish = now();
  }

  private publishShared(sim: Simulation, slots: number, settled: boolean): void {
    if (!this.ring || this.ringCapacity < slots) {
      // A new, larger ring; the main thread moves to it when the message arrives.
      this.ringCapacity = Math.max(1024, Math.ceil(slots * 1.5));
      this.ring = new SharedArrayBuffer(ringBytes(this.ringCapacity, this.equipment!.words));
      this.post({ of3dLive: 1, type: 'ring', buffer: this.ring, capacity: this.ringCapacity, equip: this.equipment!.words });
    }
    const control = new Int32Array(this.ring, 0, CONTROL_WORDS);
    let slot = -1;
    for (let s = 0; s < RING; s++) {
      if (Atomics.compareExchange(control, s, SLOT_FREE, SLOT_WRITING) === SLOT_FREE) {
        slot = s;
        break;
      }
    }
    if (slot < 0) {
      this.pending = true;
      return;
    }
    this.pending = false;
    const v = ringViews(this.ring, this.ringCapacity, slot, this.equipment!.words);
    this.packer.write(sim, v.f32, v.i32);
    this.equipment!.write(sim, v.eq);
    const meta = this.meta(settled);
    const m = new Float64Array(this.ring, CONTROL_WORDS * 4 + slot * META_WORDS * 8, META_WORDS);
    META_KEYS.forEach((k, i) => (m[i] = meta[k]));
    // Tables first, so they arrive no later than the main thread's next look at the ring.
    const tables = this.packer.takeTables();
    // The store publishes the records and metadata written above (Atomics are sequentially consistent).
    Atomics.store(control, slot, SLOT_PUBLISHED);
    this.post({ of3dLive: 1, type: 'pub', styles: tables.styles, names: tables.names });
    this.published = { step: sim.stepCount, epoch: this.epoch, settled };
    this.lastPublish = now();
  }

  private sendInfo(settled: boolean): void {
    const tl = this.tl!;
    const sim = tl.sim;
    const m = monitor(sim);
    const warnings = sim.warnings.slice(this.warningsSent);
    this.warningsSent = sim.warnings.length;
    const info: LiveInfo = {
      epoch: this.epoch,
      time: sim.time,
      step: sim.stepCount,
      kpis: tl.context.kpis.map((k) => ({ name: k.name, value: k.value(sim) })),
      counters: sim.metrics.snapshot(),
      loadCount: sim.loadCount,
      loadsCreated: sim.loadsCreated,
      loadsRemoved: sim.loadsRemoved,
      down: [...failures(sim).downTargets],
      heat: { congestion: [...m.heat('congestion')], utilisation: [...m.heat('utilisation')] },
      warnings,
      settled,
    };
    this.post({ of3dLive: 1, type: 'info', info });
    this.infoSent = { step: sim.stepCount, epoch: this.epoch };
    this.lastInfo = now();
  }

  private fail(e: unknown): void {
    this.failed = true;
    this.post({ of3dLive: 1, type: 'error', message: workerError(e instanceof Error ? e.message : String(e)) });
  }

  close(): void {
    this.closed = true;
    if (this.channel) {
      this.channel.port1.onmessage = null;
      this.channel.port1.close();
      this.channel.port2.close();
    }
  }
}

/**
 * The scope a worker script talks through: the global scope in a browser
 * worker, or `parentPort` in a Node `worker_threads` thread.
 */
function defaultScope(): LiveScope {
  const g = globalThis as unknown as Partial<LiveScope> & {
    process?: { getBuiltinModule?: (m: string) => { parentPort?: { on(t: 'message', fn: (v: unknown) => void): void; postMessage(m: unknown, transfer?: Transferable[]): void; close?(): void } | null } | undefined };
  };
  if (typeof g.addEventListener === 'function' && typeof g.postMessage === 'function') return g as LiveScope;
  const port = g.process?.getBuiltinModule?.('node:worker_threads')?.parentPort;
  if (port) return { addEventListener: (_t, fn) => port.on('message', (data) => fn({ data })), postMessage: (m, transfer) => port.postMessage(m, transfer) };
  throw new Error('serveLive: not in a worker (no global message scope and no worker_threads parentPort); pass a scope');
}

/**
 * Make the current worker run a live simulation for a `WorkerTimeline` on the
 * main thread (call it in your worker script; works in browser workers and
 * Node `worker_threads`). `openflow3d/standalone/live-worker.js` is a ready-made
 * worker script that does only this.
 */
export function serveLive(scope: LiveScope = defaultScope()): void {
  const runner = new LiveRunner((m, transfer) => scope.postMessage(m, transfer));
  scope.addEventListener('message', (e) => {
    const m = e.data as LiveCommand;
    if (!m || (m as { of3dLive?: unknown }).of3dLive !== 1) return;
    runner.handle(m);
    // A browser worker ends itself (only in a worker: on a page, close() would mean the window).
    const g = globalThis as { WorkerGlobalScope?: unknown; close?: () => void };
    if (m.type === 'close' && g.WorkerGlobalScope !== undefined && scope === (globalThis as unknown)) g.close?.();
  });
}
