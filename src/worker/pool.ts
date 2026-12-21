import type { RunReply, RunRequest, RunResult } from './protocol.js';
import { assertKnownKeys } from '../core/keys.js';
import { checkDuration, checkSeed, checkWarmup } from '../scenario/options.js';

const RUN_OPTIONS = ['duration', 'seed', 'counters', 'warmup', 'streams', 'timeout'];

/** CPUs here: the browser's hardwareConcurrency, else Node's availableParallelism(), else 4. */
function cpus(): number {
  const g = globalThis as { navigator?: { hardwareConcurrency?: number }; process?: { getBuiltinModule?: (m: string) => { availableParallelism?: () => number } | undefined } };
  const n = g.navigator?.hardwareConcurrency ?? g.process?.getBuiltinModule?.('node:os')?.availableParallelism?.();
  return typeof n === 'number' && n >= 1 ? n : 4;
}

/** The longest `setTimeout` delay (2^31 − 1 ms); a longer one fires at once. */
const MAX_TIMEOUT = 2_147_483_647;

/** An event a worker sends the pool: a message (`data`), or a failure (`message`, `error`). */
export interface WorkerEventLike {
  data?: unknown;
  message?: string;
  error?: unknown;
}

/**
 * The part of a Worker the pool uses: a browser Worker, `nodeWorker(...)` for
 * Node, or your own adapter. Adapters need only support "message"; "error" and
 * "messageerror" let the pool notice a crashed worker and replace it.
 */
export interface WorkerLike {
  postMessage(m: unknown): void;
  addEventListener(type: 'message' | 'error' | 'messageerror', fn: (e: WorkerEventLike) => void): void;
  terminate(): void;
}

export interface RunOptions {
  duration?: number;
  seed?: number;
  counters?: boolean;
  /** Seconds at the start that the scenario's KPIs ignore (see `ReplicateOptions.warmup`). Default 0. */
  warmup?: number;
  /** Random streams for this run ("separate": demand and failures on their own streams). Default: the scenario's `streams`. */
  streams?: 'shared' | 'separate';
  /**
   * Wall-clock milliseconds to wait for this run. When it runs out the run is
   * rejected and its worker is stopped and replaced. At most 2^31 − 1
   * (about 24.8 days, the longest timer JavaScript can set); `Infinity` means
   * no limit, as does leaving it out. Default: no limit.
   */
  timeout?: number;
}

interface Job {
  req: RunRequest;
  timeout?: number;
  resolve: (r: RunResult) => void;
  reject: (e: Error) => void;
}

/**
 * Runs scenarios headless on a pool of workers, so long runs and what-if
 * sweeps don't block the page. Results are deterministic: the same scenario
 * and seed give the same KPIs in any worker, in any order.
 *
 * A worker that crashes (an "error" or "messageerror" event) or runs past a
 * run's `timeout` is stopped and replaced, and only the run it had is rejected.
 * In Node, use `nodeWorker(file)` (or pass a `worker_threads` Worker as is).
 *
 * ```ts
 * const pool = new ScenarioPool(() => new Worker('openflow3d-worker.js'), 4);
 * const results = await pool.replicate(base, [1, 2, 3]);
 * ```
 */
export class ScenarioPool {
  private readonly workers: WorkerLike[] = [];
  private readonly idle: WorkerLike[] = [];
  private readonly queue: Job[] = [];
  private readonly pending = new Map<number, Job & { worker: WorkerLike; timer?: ReturnType<typeof setTimeout> }>();
  private nextId = 1;
  private closed = false;
  /** Worker failures since the last successful run; past a limit, stop replacing. */
  private failures = 0;

  constructor(
    private readonly create: () => WorkerLike,
    size = Math.max(1, Math.min(8, (globalThis.navigator?.hardwareConcurrency ?? 4) - 1)),
  ) {
    if (!(typeof size === 'number' && Number.isInteger(size) && size >= 1)) throw new Error(`ScenarioPool: size must be a whole number of workers ≥ 1, not ${String(size)}`);
    // Each worker holds a copy of the library and its own heap: past twice the CPUs they only add memory (100 000 were once spawned).
    const n = cpus();
    if (size > 2 * n) throw new Error(`ScenarioPool: size ${size} is more than the limit of ${2 * n} workers (2 × the ${n} CPUs here)`);
    for (let i = 0; i < size; i++) this.spawn();
  }

  get size(): number {
    return this.workers.length;
  }

  /** Run one scenario. */
  run(scenario: unknown, opts: RunOptions = {}): Promise<RunResult> {
    if (this.closed) return Promise.reject(new Error('ScenarioPool is closed'));
    try {
      // A misspelt option (`durration`) would otherwise run with the default silently.
      assertKnownKeys(opts, RUN_OPTIONS, 'ScenarioPool.run');
    } catch (e) {
      return Promise.reject(e);
    }
    const { timeout, ...rest } = opts;
    if (timeout !== undefined && !(typeof timeout === 'number' && timeout > 0 && (timeout <= MAX_TIMEOUT || timeout === Infinity)))
      return Promise.reject(new Error(`ScenarioPool: timeout must be a number of milliseconds > 0 and at most ${MAX_TIMEOUT} (2^31 − 1), or Infinity for no limit, not ${String(timeout)}`));
    // Checked here too (the worker checks again), so a bad run is refused before it takes a worker.
    try {
      checkDuration(rest.duration, 'ScenarioPool.run');
      if (rest.seed !== undefined) checkSeed(rest.seed, 'ScenarioPool.run');
      checkWarmup(rest.warmup, rest.duration, 'ScenarioPool.run');
    } catch (e) {
      return Promise.reject(e);
    }
    if (rest.streams !== undefined && rest.streams !== 'shared' && rest.streams !== 'separate') return Promise.reject(new Error(`ScenarioPool: streams must be "shared" or "separate", not ${String(rest.streams)}`));
    return new Promise((resolve, reject) => {
      // Every worker is gone (a replacement could not be started): try again now, or the run would wait for ever.
      if (!this.workers.length) {
        try {
          this.spawn();
        } catch (e) {
          reject(new Error(`ScenarioPool: no worker is running, and a new one could not be started: ${describe({ error: e })}`));
          return;
        }
      }
      this.queue.push({ req: { of3dRun: 1, id: this.nextId++, scenario, ...rest }, timeout, resolve, reject });
      this.pump();
    });
  }

  /** Run several scenarios in parallel; results come back in the same order. */
  all(scenarios: unknown[], opts: RunOptions = {}): Promise<RunResult[]> {
    if (!Array.isArray(scenarios)) return Promise.reject(new TypeError(`ScenarioPool.all: scenarios must be a list of scenarios, not ${scenarios === null ? 'null' : typeof scenarios}`));
    return Promise.all(scenarios.map((s) => this.run(s, opts)));
  }

  /** Run one scenario with several seeds (replications); results in seed order. */
  replicate(scenario: unknown, seeds: number[], opts: Omit<RunOptions, 'seed'> = {}): Promise<RunResult[]> {
    // Distinct whole-number seeds: the same seed twice repeats the same run (a falsely narrow interval).
    if (!Array.isArray(seeds) || !seeds.length) return Promise.reject(new Error('ScenarioPool.replicate: seeds must be a non-empty list'));
    const bad = seeds.find((s) => !(Number.isInteger(s) && s >= 0 && s <= 4294967295));
    if (bad !== undefined) return Promise.reject(new Error(`ScenarioPool.replicate: seed ${String(bad)} must be a whole number from 0 to 4294967295`));
    const dup = seeds.find((s, i) => seeds.indexOf(s) !== i);
    if (dup !== undefined) return Promise.reject(new Error(`ScenarioPool.replicate: seed ${dup} is given twice; replications need distinct seeds`));
    try {
      assertKnownKeys(opts, RUN_OPTIONS.filter((k) => k !== 'seed'), 'ScenarioPool.replicate');
    } catch (e) {
      return Promise.reject(e);
    }
    return Promise.all(seeds.map((seed) => this.run(scenario, { ...opts, seed })));
  }

  /** Stop every worker; runs not yet finished are rejected. */
  close(): void {
    this.closed = true;
    for (const w of this.workers) w.terminate();
    for (const p of this.pending.values()) {
      if (p.timer) clearTimeout(p.timer);
      p.reject(new Error('ScenarioPool closed'));
    }
    for (const q of this.queue.splice(0)) q.reject(new Error('ScenarioPool closed'));
    this.pending.clear();
  }

  private spawn(): void {
    const made = this.create() as WorkerLike | NodeWorkerLike;
    // A Node worker_threads Worker passed as is (it has on(), not addEventListener()).
    const w: WorkerLike = typeof (made as Partial<WorkerLike>).addEventListener !== 'function' && typeof (made as Partial<NodeWorkerLike>).on === 'function' ? wrapNodeWorker(made as NodeWorkerLike) : (made as WorkerLike);
    // Adapters written for "message" only may ignore the type (or keep just the
    // last listener): failure listeners go first, and a reply that reaches one
    // is handled as a reply, not a failure.
    const failed = (why: string) => (e: WorkerEventLike) => {
      if (isReply(e?.data)) this.reply(w, e.data);
      else this.fail(w, `${why}: ${describe(e)}`);
    };
    w.addEventListener('error', failed('worker error'));
    w.addEventListener('messageerror', failed('worker message could not be read'));
    w.addEventListener('message', (e) => this.reply(w, e.data as RunReply));
    this.workers.push(w);
    this.idle.push(w);
  }

  private pump(): void {
    while (this.idle.length && this.queue.length) {
      const w = this.idle.shift() as WorkerLike;
      const job = this.queue.shift()!;
      const entry: Job & { worker: WorkerLike; timer?: ReturnType<typeof setTimeout> } = { ...job, worker: w };
      if (job.timeout !== undefined && job.timeout !== Infinity) entry.timer = setTimeout(() => this.fail(w, `run timed out after ${job.timeout} ms`), job.timeout);
      this.pending.set(job.req.id, entry);
      try {
        w.postMessage(job.req);
      } catch (e) {
        // The scenario couldn't be sent (not cloneable): only this run fails.
        if (entry.timer) clearTimeout(entry.timer);
        this.pending.delete(job.req.id);
        this.idle.push(w);
        job.reject(new Error(`ScenarioPool: could not send the scenario to a worker: ${describe({ error: e })}`));
      }
    }
  }

  private reply(w: WorkerLike, m: RunReply): void {
    if (!m || m.of3dRun !== 1) return;
    const p = this.pending.get(m.id);
    if (!p || p.worker !== w) return;
    if (p.timer) clearTimeout(p.timer);
    this.pending.delete(m.id);
    this.idle.push(w);
    this.failures = 0;
    if (m.ok) p.resolve(m.result);
    else p.reject(new Error(m.error));
    this.pump();
  }

  /** A worker crashed, couldn't deliver a message, or ran out of time: reject its run, replace it. */
  private fail(w: WorkerLike, why: string): void {
    if (this.closed || !this.workers.includes(w)) return;
    for (const [id, p] of this.pending) {
      if (p.worker !== w) continue;
      if (p.timer) clearTimeout(p.timer);
      this.pending.delete(id);
      p.reject(new Error(`ScenarioPool: ${why}`));
    }
    this.workers.splice(this.workers.indexOf(w), 1);
    const i = this.idle.indexOf(w);
    if (i >= 0) this.idle.splice(i, 1);
    try {
      w.terminate();
    } catch {
      // already gone
    }
    // Workers that fail at start-up (a wrong script path) would be replaced forever: give up after a few.
    if (++this.failures > Math.max(3, 2 * (this.workers.length + 1))) {
      const err = new Error(`ScenarioPool: workers keep failing (${why}); the pool is closed`);
      for (const q of this.queue.splice(0)) q.reject(err);
      this.close();
      return;
    }
    try {
      this.spawn();
    } catch (e) {
      const err = new Error(`ScenarioPool: could not start a replacement worker: ${describe({ error: e })}`);
      if (!this.workers.length) for (const q of this.queue.splice(0)) q.reject(err);
    }
    this.pump();
  }
}

const isReply = (d: unknown): d is RunReply => !!d && typeof d === 'object' && (d as { of3dRun?: unknown }).of3dRun === 1 && 'ok' in d;

function describe(e: WorkerEventLike | undefined): string {
  if (!e) return 'unknown';
  if (e.error instanceof Error) return e.error.message;
  if (typeof e.message === 'string' && e.message) return e.message;
  if (e.error !== undefined) return String(e.error);
  return 'unknown';
}

/** The Node `worker_threads` Worker, as far as `nodeWorker` uses it. */
interface NodeWorkerLike {
  postMessage(m: unknown): void;
  on(event: string, fn: (v: unknown) => void): unknown;
  terminate(): unknown;
}
type NodeWorkerClass = new (file: string | URL, options?: Record<string, unknown>) => NodeWorkerLike;

/**
 * For Node: a factory of pool workers on `worker_threads`, running `file` (a
 * worker script that calls `serveRuns()`, such as
 * `openflow3d/standalone/worker.js`). An uncaught error or an unexpected exit
 * in the thread becomes an "error" event, so the pool replaces the worker.
 *
 * ```ts
 * import { createRequire } from 'node:module';
 * const file = createRequire(import.meta.url).resolve('openflow3d/standalone/worker.js');
 * const pool = new ScenarioPool(nodeWorker(file), 4);
 * ```
 *
 * `Worker` defaults to `node:worker_threads`' (found with
 * `process.getBuiltinModule`, Node 20.16+/22.3+); pass it on older versions.
 */
export function nodeWorker(file: string | URL, opts: { Worker?: NodeWorkerClass; workerOptions?: Record<string, unknown> } = {}): () => WorkerLike {
  const W =
    opts.Worker ??
    (globalThis as { process?: { getBuiltinModule?: (m: string) => { Worker?: NodeWorkerClass } | undefined } }).process?.getBuiltinModule?.('node:worker_threads')?.Worker;
  if (!W) throw new Error('nodeWorker: node:worker_threads is not available here; pass { Worker } from "node:worker_threads"');
  return () => wrapNodeWorker(new W(file, opts.workerOptions));
}

/** A Node worker_threads Worker as a WorkerLike: errors and unexpected exits become "error" events. */
function wrapNodeWorker(w: NodeWorkerLike): WorkerLike {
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
    postMessage: (m) => w.postMessage(m),
    addEventListener: (type, fn) => {
      fns[type]?.push(fn);
    },
    terminate: () => {
      stopping = true;
      void w.terminate();
    },
  };
}
