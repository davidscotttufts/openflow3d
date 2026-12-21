// The live worker script of the docs, run from source (under tsx) in a worker_threads thread.
import { serveLive } from '../../src/worker/index.js';

serveLive();
