import type { RunReply, RunRequest, RunResult } from './protocol.js';

/** The part of a Worker the pool uses (a browser Worker, or an adapter). */
export interface WorkerLike {
  postMessage(m: unknown): void;
  addEventListener(type: 'message', fn: (e: { data: unknown }) => void): void;
  terminate(): void;
}

export interface RunOptions {
  duration?: number;
  seed?: number;
  counters?: boolean;
}

/**
 * Runs scenarios headless on a pool of workers, so long runs and what-if
 * sweeps don't block the page. Results are deterministic: the same scenario
 * and seed give the same KPIs in any worker, in any order.
 *
 * ```ts
 * const pool = new ScenarioPool(() => new Worker('openflow3d-worker.js'), 4);
 * const results = await pool.sweep(base, [1, 2, 3].map((n) => ({ ...base, seed: n })));
 * ```
 */
export class ScenarioPool {
  private readonly workers: WorkerLike[] = [];
  private readonly idle: WorkerLike[] = [];
  private readonly queue: { req: RunRequest; resolve: (r: RunResult) => void; reject: (e: Error) => void }[] = [];
  private readonly pending = new Map<number, { worker: WorkerLike; resolve: (r: RunResult) => void; reject: (e: Error) => void }>();
  private nextId = 1;
  private closed = false;

  constructor(create: () => WorkerLike, size = Math.max(1, Math.min(8, (globalThis.navigator?.hardwareConcurrency ?? 4) - 1))) {
    for (let i = 0; i < size; i++) {
      const w = create();
      w.addEventListener('message', (e) => this.reply(w, e.data as RunReply));
      this.workers.push(w);
      this.idle.push(w);
    }
  }

  get size(): number {
    return this.workers.length;
  }

  /** Run one scenario. */
  run(scenario: unknown, opts: RunOptions = {}): Promise<RunResult> {
    if (this.closed) return Promise.reject(new Error('ScenarioPool is closed'));
    return new Promise((resolve, reject) => {
      this.queue.push({ req: { of3dRun: 1, id: this.nextId++, scenario, ...opts }, resolve, reject });
      this.pump();
    });
  }

  /** Run several scenarios in parallel; results come back in the same order. */
  all(scenarios: unknown[], opts: RunOptions = {}): Promise<RunResult[]> {
    return Promise.all(scenarios.map((s) => this.run(s, opts)));
  }

  /** Run one scenario with several seeds (replications); results in seed order. */
  replicate(scenario: unknown, seeds: number[], opts: Omit<RunOptions, 'seed'> = {}): Promise<RunResult[]> {
    return Promise.all(seeds.map((seed) => this.run(scenario, { ...opts, seed })));
  }

  /** Stop every worker; runs not yet finished are rejected. */
  close(): void {
    this.closed = true;
    for (const w of this.workers) w.terminate();
    for (const p of this.pending.values()) p.reject(new Error('ScenarioPool closed'));
    for (const q of this.queue.splice(0)) q.reject(new Error('ScenarioPool closed'));
    this.pending.clear();
  }

  private pump(): void {
    while (this.idle.length && this.queue.length) {
      const w = this.idle.shift() as WorkerLike;
      const job = this.queue.shift()!;
      this.pending.set(job.req.id, { worker: w, resolve: job.resolve, reject: job.reject });
      w.postMessage(job.req);
    }
  }

  private reply(w: WorkerLike, m: RunReply): void {
    if (!m || m.of3dRun !== 1) return;
    const p = this.pending.get(m.id);
    if (!p) return;
    this.pending.delete(m.id);
    this.idle.push(w);
    if (m.ok) p.resolve(m.result);
    else p.reject(new Error(m.error));
    this.pump();
  }
}
