// Running the replications of a capacity curve on workers, so they go in
// parallel and a page stays free.
import { type CurveJob, type CurveSample, runCurveJob } from './curve.js';

/** What a worker is sent and answers. */
export interface CurveRequest {
  of3dCurve: 1;
  id: number;
  job: CurveJob;
}
export type CurveReply = { of3dCurve: 1; id: number; sample: CurveSample } | { of3dCurve: 1; id: number; error: string };

/** Answer one request: what the worker script does. Undefined for any other message. Never throws. */
export function handleCurveJob(m: unknown): CurveReply | undefined {
  const r = m as CurveRequest;
  if (!r || typeof r !== 'object' || r.of3dCurve !== 1 || typeof r.id !== 'number') return undefined;
  try {
    return { of3dCurve: 1, id: r.id, sample: runCurveJob(r.job) };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    // A node type this worker lacks: name the capacity worker that has it.
    return { of3dCurve: 1, id: r.id, error: msg.includes('is in openflow3d/equipment-extra') ? `${msg} (in a capacity worker: use openflow3d/network/worker-extra, or import openflow3d/equipment-extra in your own worker script)` : msg };
  }
}

/** The part of a Worker that is used: a browser Worker, or `nodeWorker(file)` from openflow3d/worker in Node. */
export interface CurveWorker {
  postMessage(m: unknown): void;
  addEventListener(type: 'message' | 'error', fn: (e: { data?: unknown; message?: string }) => void): void;
  terminate(): void;
}

/**
 * A pool of `size` workers for `capacityCurve`'s `run`. `make` starts a
 * worker whose script imports `openflow3d/network/worker`. A worker that
 * fails rejects the job it had and is replaced. Results are the same as in
 * this thread: each job is deterministic.
 *
 * ```ts
 * const pool = curveWorkers(() => new Worker(new URL('./curve-worker.js', import.meta.url), { type: 'module' }), 4);
 * const curve = await capacityCurve(site, { ...options, run: pool.run });
 * pool.close();
 * ```
 */
export function curveWorkers(make: () => CurveWorker, size = 4): { run(job: CurveJob): Promise<CurveSample>; close(): void } {
  if (typeof make !== 'function') throw new TypeError(`curveWorkers: make must be a function that starts a worker, not ${typeof make}`);
  if (!(Number.isInteger(size) && size >= 1 && size <= 256)) throw new Error(`curveWorkers: size must be a whole number of workers from 1 to 256, not ${String(size)}`);
  type Job = { id: number; job: CurveJob; resolve: (s: CurveSample) => void; reject: (e: Error) => void };
  const queue: Job[] = [];
  const busy = new Map<CurveWorker, Job>();
  const idle: CurveWorker[] = [];
  let count = 0;
  let workers = 0;
  let closed = false;
  const start = (): CurveWorker => {
    const w = make();
    workers++;
    w.addEventListener('message', (e) => {
      const r = e.data as CurveReply;
      const j = busy.get(w);
      if (!j || !r || r.of3dCurve !== 1 || r.id !== j.id) return;
      busy.delete(w);
      if ('error' in r) j.reject(new Error(r.error));
      else j.resolve(r.sample);
      idle.push(w);
      next();
    });
    w.addEventListener('error', (e) => {
      const j = busy.get(w);
      busy.delete(w);
      const i = idle.indexOf(w);
      if (i >= 0) idle.splice(i, 1);
      w.terminate();
      workers--;
      j?.reject(new Error(`curveWorkers: the worker failed: ${e.message ?? 'no reason given'}`));
      next();
    });
    return w;
  };
  const next = () => {
    while (!closed && queue.length) {
      const w = idle.pop() ?? (workers < size ? start() : undefined);
      if (!w) return;
      const j = queue.shift()!;
      busy.set(w, j);
      w.postMessage({ of3dCurve: 1, id: j.id, job: j.job } satisfies CurveRequest);
    }
  };
  return {
    run(job) {
      if (closed) return Promise.reject(new Error('curveWorkers: the pool is closed'));
      return new Promise((resolve, reject) => {
        queue.push({ id: ++count, job, resolve, reject });
        next();
      });
    },
    close() {
      closed = true;
      for (const w of [...idle, ...busy.keys()]) w.terminate();
      for (const j of [...busy.values(), ...queue]) j.reject(new Error('curveWorkers: the pool was closed'));
      busy.clear();
      idle.length = 0;
      queue.length = 0;
    },
  };
}
