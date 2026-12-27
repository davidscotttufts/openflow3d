// Worker script: `new Worker('openflow3d-worker.js')`, then drive it with ScenarioPool.
import { serveRuns } from '../worker/run.js';
// Aisles' front lanes, banded and climbing shuttles and deep racks.
import './aisle-stages.js';

serveRuns();
