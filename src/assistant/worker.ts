// Simulation tools in a worker, with a hard wall-clock limit: a call over the
// limit ends the worker (and a new one is started for the next call), so a
// run that never ends can't hold the page. Same protocol in browser workers and
// Node worker_threads (through `nodeWorker` of openflow3d/worker).
import { assertKnownKeys } from '../core/keys.js';
import type { WorkerEventLike, WorkerLike } from '../worker/pool.js';
import { runSimulationTool, ToolLimitError, type ToolLimits } from './tools.js';

/** A tool call sent to a worker. */
interface ToolRequest {
  of3dTool: 1;
  id: number;
  name: string;
  args: unknown;
  limits: ToolLimits;
}
/** What a worker answers. */
type ToolReply = { of3dTool: 1; id: number; ok: true; out: unknown } | { of3dTool: 1; id: number; ok: false; error: string; limit?: boolean };

/** Runs a simulation tool somewhere (this thread, a worker): resolves with its result, rejects with an Error whose message goes to the model. */
export type ToolRunner = (name: string, args: unknown, ctx: { limits: ToolLimits; signal: AbortSignal }) => Promise<unknown>;

/** Run the tools in this thread (the default). The wall-clock limit is checked between simulation steps; the page waits while a tool runs. */
export const inThreadToolRunner: ToolRunner = async (name, args, { limits, signal }) => {
  if (signal.aborted) throw new Error('Stopped by the user.');
  return runSimulationTool(name, args, limits);
};

type Scope = { addEventListener(type: 'message', fn: (e: { data: unknown }) => void): void; postMessage(m: unknown): void };

function defaultScope(): Scope {
  const g = globalThis as unknown as Partial<Scope> & { process?: { getBuiltinModule?: (m: string) => { parentPort?: { on(t: 'message', fn: (v: unknown) => void): void; postMessage(m: unknown): void } | null } | undefined } };
  if (typeof g.addEventListener === 'function' && typeof g.postMessage === 'function') return g as Scope;
  const port = g.process?.getBuiltinModule?.('node:worker_threads')?.parentPort;
  if (port) return { addEventListener: (_t, fn) => port.on('message', (data) => fn({ data })), postMessage: (m) => port.postMessage(m) };
  throw new Error('serveAssistantTools: not in a worker (no global message scope and no worker_threads parentPort); pass a scope');
}

/** Make the current worker answer the assistant's tool calls (call it in your worker script). */
export function serveAssistantTools(scope: Scope = defaultScope()): void {
  scope.addEventListener('message', (e) => {
    const req = e.data as ToolRequest;
    if (!req || req.of3dTool !== 1) return;
    let reply: ToolReply;
    try {
      reply = { of3dTool: 1, id: req.id, ok: true, out: runSimulationTool(req.name, req.args, req.limits) };
    } catch (err) {
      reply = { of3dTool: 1, id: req.id, ok: false, error: err instanceof Error ? err.message : String(err), ...(err instanceof ToolLimitError ? { limit: true } : {}) };
    }
    scope.postMessage(reply);
  });
}

/** Options of `workerToolRunner`. */
export interface WorkerToolRunnerOptions {
  /**
   * Milliseconds allowed beyond the call's `maxRunMs` before the worker is
   * ended: the worker stops a slow run itself at `maxRunMs` with a clearer
   * message, and this catches what it can't (a scenario that takes long to
   * build, a worker that hangs). Default 1000.
   */
  graceMs?: number;
}

/**
 * Run the assistant's simulation tools in a worker made by `create` (a
 * browser `Worker` whose script calls `serveAssistantTools()`, or
 * `nodeWorker(file)` in Node). A call past its wall-clock limit, or stopped
 * by the user, ends the worker at once; the next call starts a new one. One
 * call at a time (the assistant makes them in turn).
 */
export function workerToolRunner(create: () => WorkerLike, opts: WorkerToolRunnerOptions = {}): ToolRunner & { close(): void } {
  if (typeof create !== 'function') throw new TypeError('workerToolRunner: create must be a function that returns a worker');
  if (!opts || typeof opts !== 'object' || Array.isArray(opts)) throw new TypeError('workerToolRunner: options must be an object, { graceMs? }');
  assertKnownKeys(opts, ['graceMs'], 'workerToolRunner');
  const graceMs = opts.graceMs ?? 1000;
  if (!(typeof graceMs === 'number' && graceMs >= 0 && Number.isFinite(graceMs))) throw new RangeError(`workerToolRunner: graceMs must be a number of milliseconds, 0 or more, not ${String(graceMs)}`);
  let worker: WorkerLike | null = null;
  let nextId = 1;
  let current: { id: number; resolve(v: unknown): void; reject(e: Error): void } | null = null;
  const end = () => {
    worker?.terminate();
    worker = null;
  };
  const spawn = (): WorkerLike => {
    const w = create();
    w.addEventListener('message', (e: WorkerEventLike) => {
      const r = e.data as ToolReply;
      if (!r || r.of3dTool !== 1 || !current || r.id !== current.id) return;
      const c = current;
      current = null;
      if (r.ok) c.resolve(r.out);
      else c.reject(r.limit ? new ToolLimitError(r.error) : new Error(r.error));
    });
    const failed = (e: WorkerEventLike) => {
      if (worker !== w) return;
      end();
      const c = current;
      current = null;
      c?.reject(new Error(`The tool's worker failed: ${e.message ?? (e.error instanceof Error ? e.error.message : 'unknown error')}`));
    };
    w.addEventListener('error', failed);
    w.addEventListener('messageerror', failed);
    return w;
  };
  const run: ToolRunner = (name, args, { limits, signal }) =>
    new Promise<unknown>((resolve, reject) => {
      if (signal.aborted) return reject(new Error('Stopped by the user.'));
      if (current) return reject(new Error('workerToolRunner: one call at a time'));
      worker ??= spawn();
      const id = nextId++;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const done = () => {
        if (timer) clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
      };
      const onAbort = () => {
        if (current?.id !== id) return;
        current = null;
        done();
        end();
        reject(new Error('Stopped by the user.'));
      };
      current = {
        id,
        resolve: (v) => {
          done();
          resolve(v);
        },
        reject: (e) => {
          done();
          reject(e);
        },
      };
      timer = setTimeout(() => {
        if (current?.id !== id) return;
        current = null;
        done();
        end();
        reject(new ToolLimitError(`The call was stopped after ${limits.maxRunMs} ms of wall-clock time: it is too slow to run here. Make the scenario lighter or the run shorter and try again.`));
      }, limits.maxRunMs + graceMs);
      signal.addEventListener('abort', onAbort);
      const req: ToolRequest = { of3dTool: 1, id, name, args, limits };
      worker.postMessage(req);
    });
  return Object.assign(run, { close: end });
}
