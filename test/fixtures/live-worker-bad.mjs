// A worker_threads script for the WorkerTimeline failure tests: misbehaves on init, by scenario name.
import { parentPort } from 'node:worker_threads';

parentPort.on('message', (m) => {
  if (m?.type !== 'init') return;
  const name = m.scenario?.name;
  if (name === 'crash') process.exit(3);
  if (name === 'throw') throw new Error('boom in the live worker');
  if (name === 'reply') parentPort.postMessage({ of3dLive: 1, type: 'error', message: 'the worker could not build it' });
});
