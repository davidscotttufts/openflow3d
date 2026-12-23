import { Simulation } from '../core/simulation.js';
import { buildScenario } from '../scenario/build.js';
import { checkDuration, checkSeed, checkWarmup } from '../scenario/options.js';
import { assertScenario } from '../scenario/validate.js';
import { runMeasured } from '../scenario/warmup.js';
import type { RunReply, RunRequest } from './protocol.js';
import { workerError } from './scripts.js';

/** Run one request (what a worker does with each message). Never throws. */
export function handleRun(req: RunRequest): RunReply {
  const t0 = performance.now();
  try {
    // The same bounds as the scenario's own (SCENARIO_LIMITS), so a request can't ask for a run that never ends.
    checkDuration(req.duration, 'run');
    if (req.seed !== undefined) checkSeed(req.seed, 'run');
    const spec = req.seed === undefined ? req.scenario : { ...(req.scenario as object), seed: req.seed };
    const valid = assertScenario(spec);
    checkWarmup(req.warmup, req.duration ?? valid.duration ?? 3600, 'run');
    const sim = new Simulation({ seed: valid.seed, dt: valid.dt, streams: req.streams ?? valid.streams });
    const built = buildScenario(sim, valid);
    const values = runMeasured(sim, built, built.kpis, req.duration ?? valid.duration ?? 3600, req.warmup);
    const result = {
      kpis: built.kpis.map((k, i) => ({ name: k.name, value: values[i]! })),
      time: sim.time,
      seed: sim.seed,
      ms: performance.now() - t0,
      ...(req.counters ? { counters: sim.metrics.snapshot() } : {}),
    };
    return { of3dRun: 1, id: req.id, ok: true, result };
  } catch (e) {
    return { of3dRun: 1, id: req.id, ok: false, error: workerError(e instanceof Error ? e.message : String(e)) };
  }
}

type Scope = { addEventListener(type: 'message', fn: (e: { data: unknown }) => void): void; postMessage(m: unknown): void };

/**
 * The scope a worker script talks through: the global scope in a browser
 * worker, or `parentPort` in a Node `worker_threads` thread.
 */
function defaultScope(): Scope {
  const g = globalThis as unknown as Partial<Scope> & { process?: { getBuiltinModule?: (m: string) => { parentPort?: { on(t: 'message', fn: (v: unknown) => void): void; postMessage(m: unknown): void } | null } | undefined } };
  if (typeof g.addEventListener === 'function' && typeof g.postMessage === 'function') return g as Scope;
  const port = g.process?.getBuiltinModule?.('node:worker_threads')?.parentPort;
  if (port) return { addEventListener: (_t, fn) => port.on('message', (data) => fn({ data })), postMessage: (m) => port.postMessage(m) };
  throw new Error('serveRuns: not in a worker (no global message scope and no worker_threads parentPort); pass a scope');
}

/** Make the current worker answer run requests (call it in your worker script; works in browser workers and Node worker_threads). */
export function serveRuns(scope: Scope = defaultScope()): void {
  scope.addEventListener('message', (e) => {
    const req = e.data as RunRequest;
    if (!req || req.of3dRun !== 1) return;
    scope.postMessage(handleRun(req));
  });
}
