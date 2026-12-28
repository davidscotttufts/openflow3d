// openflow3d/operations/worker (experimental): import it in a worker script of
// your own, and `staffingInWorker` can run comparisons there.
import '../core/aisle-stages.js';
import { handleStaffing } from './staffing.js';

const scope = globalThis as unknown as { addEventListener?(type: 'message', fn: (e: { data: unknown }) => void): void; postMessage(m: unknown): void };
scope.addEventListener?.('message', (e) => {
  const reply = handleStaffing(e.data);
  if (reply) scope.postMessage(reply);
});
