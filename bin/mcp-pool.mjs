// A small pool of worker threads for the MCP server's tool calls. A job can be
// cancelled: its worker is stopped and replaced. A worker that dies (an
// uncaught error, process.exit, out of memory) fails its job and is replaced.
import { availableParallelism } from 'node:os';
import { Worker } from 'node:worker_threads';

const WORKER = new URL('./mcp-worker.mjs', import.meta.url);

export class ToolPool {
  /**
   * `size` workers at most; `worker` is the worker script (tests pass their own).
   * `timeoutMs`: wall-clock limit of one job once a worker starts it; a job over
   * it is resolved `{ ok: false, timedOut: true }` and its worker terminated and
   * replaced. `maxMemoryMb`: heap limit of each worker, so a job that needs more
   * kills only its own worker (the job fails as crashed), not the process.
   * `unref`: idle workers don't keep the process alive (for a pool used in a
   * program that ends without calling close(), such as the assistant benchmark).
   */
  constructor(size = Math.max(1, Math.min(4, availableParallelism() - 1)), worker = WORKER, { timeoutMs = 0, maxMemoryMb = 0, unref = false } = {}) {
    if (!(Number.isFinite(timeoutMs) && timeoutMs >= 0 && timeoutMs <= 2_147_483_647)) throw new Error(`ToolPool: timeoutMs must be 0 (none) to 2147483647, got ${timeoutMs}`);
    this.size = size;
    this.worker = worker;
    this.timeoutMs = timeoutMs;
    this.maxMemoryMb = maxMemoryMb;
    this.unref = unref;
    this.idle = [];
    this.busy = new Map(); // job -> { worker, resolve }
    this.queue = [];
    this.nextJob = 1;
    this.count = 0;
    this.closed = false;
  }

  spawn() {
    const w = new Worker(this.worker, this.maxMemoryMb > 0 ? { resourceLimits: { maxOldGenerationSizeMb: this.maxMemoryMb } } : {});
    const state = { stopping: false, lastError: null };
    w.state = state;
    w.on('message', (m) => {
      const j = this.busy.get(m.job);
      if (!j || j.worker !== w) return;
      this.busy.delete(m.job);
      if (j.timer) clearTimeout(j.timer);
      this.release(w);
      j.resolve(m);
    });
    // 'error' is followed by 'exit': keep the reason, handle the death once on exit.
    w.on('error', (e) => (state.lastError = e));
    w.on('exit', (code) => {
      if (state.stopping) return; // we stopped it (cancel or close) and already counted it
      this.died(w, state.lastError ?? new Error(`the worker exited with code ${code}`));
    });
    this.count++;
    return w;
  }

  /** A worker died on its own: fail its job and let pump() start a replacement. */
  died(w, e) {
    const i = this.idle.indexOf(w);
    if (i >= 0) this.idle.splice(i, 1);
    for (const [job, j] of this.busy)
      if (j.worker === w) {
        this.busy.delete(job);
        if (j.timer) clearTimeout(j.timer);
        j.resolve({ job, ok: false, crashed: true, message: e instanceof Error ? e.message : String(e) });
      }
    this.count--;
    this.pump();
  }

  stop(w) {
    w.state.stopping = true;
    void w.terminate();
  }

  release(w) {
    if (this.unref) w.unref();
    this.idle.push(w);
    this.pump();
  }

  pump() {
    if (this.closed) return;
    while (this.queue.length && (this.idle.length || this.count < this.size)) {
      const q = this.queue.shift();
      const w = this.idle.pop() ?? this.spawn();
      if (this.unref) w.ref();
      const j = { worker: w, resolve: q.resolve, timer: null };
      // The clock starts when a worker takes the job (time in the queue doesn't count).
      if (this.timeoutMs > 0) j.timer = setTimeout(() => this.expire(q.job), this.timeoutMs);
      this.busy.set(q.job, j);
      w.postMessage({ job: q.job, name: q.name, args: q.args });
    }
  }

  /** Run a tool; resolves to { ok, out } or { ok: false, message } (with crashed or cancelled). `onJob` gets the job id at once. */
  run(name, args, onJob) {
    const job = this.nextJob++;
    onJob?.(job);
    return new Promise((resolve) => {
      if (this.closed) return resolve({ job, ok: false, crashed: true, message: 'The pool is closed' });
      this.queue.push({ job, name, args, resolve });
      this.pump();
    });
  }

  /** A job ran over `timeoutMs`: stop its worker and resolve it as timed out. */
  expire(job) {
    const j = this.busy.get(job);
    if (!j) return;
    this.busy.delete(job);
    this.count--;
    this.stop(j.worker);
    j.resolve({ job, ok: false, timedOut: true, message: `stopped after ${this.timeoutMs / 1000} s of wall-clock time` });
    this.pump();
  }

  /** Stop a job: drop it from the queue, or stop its worker. Resolves it as cancelled. */
  cancel(job) {
    const qi = this.queue.findIndex((q) => q.job === job);
    if (qi >= 0) {
      const [q] = this.queue.splice(qi, 1);
      q.resolve({ job, ok: false, cancelled: true, message: 'Cancelled' });
      return true;
    }
    const j = this.busy.get(job);
    if (!j) return false;
    this.busy.delete(job);
    if (j.timer) clearTimeout(j.timer);
    this.count--;
    this.stop(j.worker);
    j.resolve({ job, ok: false, cancelled: true, message: 'Cancelled' });
    this.pump();
    return true;
  }

  close() {
    this.closed = true;
    for (const w of this.idle) this.stop(w);
    for (const j of this.busy.values()) {
      if (j.timer) clearTimeout(j.timer);
      this.stop(j.worker);
    }
  }
}
