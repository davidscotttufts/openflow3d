// Worker script: `new Worker('openflow3d-worker.js')`, then drive it with ScenarioPool.
import { serveRuns } from '../worker/run.js';
// Aisles with front lanes run here (live-worker.js and worker-extra.js have no room for them).
import '../core/equipment/storage-front.js';

serveRuns();
