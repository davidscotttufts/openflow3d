// Worker script for scenarios with stacker cranes, cube-grid storage or tugger
// trains (openflow3d/equipment-extra): it answers both ScenarioPool runs (as
// worker.js) and a WorkerTimeline (as live-worker.js), with those node types
// registered, so worker.js and live-worker.js stay as small as they were.
// `workerScriptFor(scenario)` (openflow3d/worker) says when a scenario needs it.
import { registerNodeKind } from '../scenario/kinds.js';
import { cubeGridKind, stackerKind, tuggerKind } from '../equipment-extra/kinds.js';
import { serveRuns } from '../worker/run.js';
import { serveLive } from '../worker/live-serve.js';
// Aisles' front lanes, banded and climbing shuttles and deep racks.
import './aisle-stages.js';

for (const k of [stackerKind, cubeGridKind, tuggerKind]) registerNodeKind(k);
serveRuns();
serveLive();
