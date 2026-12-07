import { runScenario } from '../scenario/build.js';
import type { RunReply, RunRequest } from './protocol.js';

/** Run one request (what a worker does with each message). Never throws. */
export function handleRun(req: RunRequest): RunReply {
  const t0 = performance.now();
  try {
    const spec = req.seed === undefined ? req.scenario : { ...(req.scenario as object), seed: req.seed };
    const { sim, built } = runScenario(spec, { duration: req.duration });
    const result = {
      kpis: built.kpis.map((k) => ({ name: k.name, value: k.value(sim) })),
      time: sim.time,
      ms: performance.now() - t0,
      ...(req.counters ? { counters: sim.metrics.snapshot() } : {}),
    };
    return { of3dRun: 1, id: req.id, ok: true, result };
  } catch (e) {
    return { of3dRun: 1, id: req.id, ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/** Make the current worker answer run requests (call it in your worker script). */
export function serveRuns(scope: { addEventListener(type: 'message', fn: (e: { data: unknown }) => void): void; postMessage(m: unknown): void } = globalThis as never): void {
  scope.addEventListener('message', (e) => {
    const req = e.data as RunRequest;
    if (!req || req.of3dRun !== 1) return;
    scope.postMessage(handleRun(req));
  });
}
