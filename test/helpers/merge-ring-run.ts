// Runs the two-approach ring search (test/helpers/merge-ring.ts) and prints one JSON line.
// test/merge-ring.test.ts runs it in a child process so the long run doesn't block the Vitest worker.
// Usage: tsx test/helpers/merge-ring-run.ts [cases] [seconds]
import { runRingCases } from './merge-ring.js';

const proc = (globalThis as unknown as { process: { argv: string[] } }).process;
console.log(JSON.stringify(runRingCases(Number(proc.argv[2] ?? 500), Number(proc.argv[3] ?? 240))));
