// Runs all 30 assistant benchmark tasks through the mock provider and prints the result and
// its Markdown report as one JSON line. test/agents-bench.test.ts runs it in a child process:
// the mock answers at once, so the whole run is one long synchronous stretch (about 40 s on a
// busy machine) that would otherwise block the Vitest worker past its 60 s RPC timeout.
// Usage: tsx test/helpers/agents-bench-run.ts
import { TASKS } from '../../bench/agents/tasks.js';
import { markdown, runBench } from '../../bench/agents/runner.js';
import { mockProvider } from '../../bench/agents/providers/mock.js';

const r = await runBench(TASKS, mockProvider(), { tries: 1, maxUsd: 100, concurrency: 4 });
console.log(JSON.stringify({ result: r, markdown: markdown(r) }));
