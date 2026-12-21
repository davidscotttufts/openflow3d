// Worker script for a live view: `new WorkerTimeline(scenario, { worker: new Worker('live-worker.js') })`, then give it to FlowView.
import { serveLive } from '../worker/live-serve.js';

serveLive();
