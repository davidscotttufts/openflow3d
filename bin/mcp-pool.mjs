// A small pool of worker threads for the MCP server's tool calls. A job can be
// cancelled: its worker is stopped and replaced.
import { availableParallelism } from 'node:os';
import { Worker } from 'node:worker_threads';

export class ToolPool {
  constructor(size = Math.max(1, Math.min(4, availableParallelism() - 1))) {
    this.size = size;
    this.idle = [];
    this.busy = new Map(); // job -> { worker, resolve }
    this.queue = [];
    this.nextJob = 1;
    this.count = 0;
  }

  spawn() {
    const w = new Worker(new URL('./mcp-worker.mjs', import.meta.url));
    w.on('message', (m) => {
      const j = this.busy.get(m.job);
      if (!j) return;
      this.busy.delete(m.job);
      this.release(w);
      j.resolve(m);
    });
    w.on('error', (e) => this.crashed(w, e));
    this.count++;
    return w;
  }

  crashed(w, e) {
    for (const [job, j] of this.busy)
      if (j.worker === w) {
        this.busy.delete(job);
        j.resolve({ job, ok: false, crashed: true, message: e instanceof Error ? e.message : String(e) });
      }
    this.count--;
    this.pump();
  }

  release(w) {
    this.idle.push(w);
    this.pump();
  }

  pump() {
    while (this.queue.length && (this.idle.length || this.count < this.size)) {
      const q = this.queue.shift();
      const w = this.idle.pop() ?? this.spawn();
      this.busy.set(q.job, { worker: w, resolve: q.resolve });
      w.postMessage({ job: q.job, name: q.name, args: q.args });
    }
  }

  /** Run a tool; resolves to { ok, out } or { ok: false, message }. `onJob` gets the job id at once. */
  run(name, args, onJob) {
    const job = this.nextJob++;
    onJob?.(job);
    return new Promise((resolve) => {
      this.queue.push({ job, name, args, resolve });
      this.pump();
    });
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
    this.count--;
    void j.worker.terminate();
    j.resolve({ job, ok: false, cancelled: true, message: 'Cancelled' });
    this.pump();
    return true;
  }

  close() {
    for (const w of this.idle) void w.terminate();
    for (const j of this.busy.values()) void j.worker.terminate();
  }
}
