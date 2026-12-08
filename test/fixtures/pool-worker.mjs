// A tiny worker_threads script for the ScenarioPool tests: answers the run
// protocol without simulating, and misbehaves on request (by scenario name).
import { parentPort } from 'node:worker_threads';

parentPort.on('message', (m) => {
  const name = m?.scenario?.name;
  if (name === 'crash') process.exit(3);
  if (name === 'throw') throw new Error('boom in the worker');
  if (name === 'hang') return;
  parentPort.postMessage({ of3dRun: 1, id: m.id, ok: true, result: { kpis: [{ name: 'seed', value: m.seed ?? 0 }], time: m.duration ?? 0, ms: 0 } });
});
