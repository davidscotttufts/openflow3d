// Worker-thread entry for the pool test: register tsx (its URL in workerData), then run the TypeScript worker script.
import { workerData } from 'node:worker_threads';

const { register } = await import(workerData.tsx);
register();
await import('./scenario-worker.ts');
