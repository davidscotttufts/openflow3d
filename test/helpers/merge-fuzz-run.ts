// Runs the seeded merge fuzz (test/helpers/merge-fuzz.ts) and prints the results as one JSON line.
// test/merge-fuzz.test.ts runs it in a child process so the long run doesn't block the Vitest worker.
// Usage: tsx test/helpers/merge-fuzz-run.ts [cases] [seconds]
import { mergeCases, runMergeCase } from './merge-fuzz.js';

const proc = (globalThis as unknown as { process: { argv: string[] } }).process;
const n = Number(proc.argv[2] ?? 60);
const seconds = Number(proc.argv[3] ?? 400);
console.log(JSON.stringify(mergeCases(n).map((c) => runMergeCase(c, seconds))));
