// A worker thread of the MCP server: runs one tool call at a time, so long
// runs (sweeps, optimisation) never block the protocol or other calls.
import { parentPort } from 'node:worker_threads';
import { handlers } from './mcp-tools.mjs';

parentPort.on('message', async ({ job, name, args }) => {
  try {
    const out = await handlers[name](args);
    parentPort.postMessage({ job, ok: true, out });
  } catch (e) {
    parentPort.postMessage({ job, ok: false, message: e instanceof Error ? e.message : String(e) });
  }
});
