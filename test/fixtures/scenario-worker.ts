// The worker script of the docs, run from source (under tsx) in a worker_threads thread.
import { serveRuns } from '../../src/worker/index.js';

serveRuns();
