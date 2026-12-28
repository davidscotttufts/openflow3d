// openflow3d/network/worker (experimental): the script of a worker that runs
// capacity-curve replications for `curveWorkers`. In a browser worker it
// listens on the global scope; in a Node worker_threads thread, on parentPort.
import '../core/aisle-stages.js';
import { handleCurveJob } from './workers.js';

type Port = { on(t: 'message', fn: (v: unknown) => void): void; postMessage(m: unknown): void };
const g = globalThis as unknown as { addEventListener?(type: 'message', fn: (e: { data: unknown }) => void): void; postMessage?(m: unknown): void; process?: { getBuiltinModule?: (m: string) => { parentPort?: Port | null } | undefined } };
if (typeof g.addEventListener === 'function' && typeof g.postMessage === 'function') {
  g.addEventListener('message', (e) => {
    const reply = handleCurveJob(e.data);
    if (reply) g.postMessage!(reply);
  });
} else {
  const port = g.process?.getBuiltinModule?.('node:worker_threads')?.parentPort;
  port?.on('message', (data) => {
    const reply = handleCurveJob(data);
    if (reply) port.postMessage(reply);
  });
}
