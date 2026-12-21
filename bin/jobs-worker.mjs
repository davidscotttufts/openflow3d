// A worker thread of `openflow3d batch` and `openflow3d studio`: runs one job
// at a time from bin/jobs-run.mjs, for the worker pool in bin/mcp-pool.mjs.
import { parentPort } from 'node:worker_threads';
import { jobs } from './jobs-run.mjs';

parentPort.on('message', ({ job, name, args }) => {
  try {
    if (!Object.hasOwn(jobs, name)) throw new Error(`unknown job "${name}"`);
    parentPort.postMessage({ job, ok: true, out: jobs[name](args) });
  } catch (e) {
    parentPort.postMessage({ job, ok: false, message: e instanceof Error ? e.message : String(e) });
  }
});
