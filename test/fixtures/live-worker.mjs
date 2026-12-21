// Worker-thread entry for the WorkerTimeline tests: register tsx (its URL in workerData), then run the TypeScript worker script.
import { workerData } from 'node:worker_threads';

const { register } = await import(workerData.tsx);
register();
await import(workerData.script ?? './live-worker.ts');
