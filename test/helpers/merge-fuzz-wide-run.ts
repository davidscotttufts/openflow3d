// Runs the wide merge fuzz (test/helpers/merge-fuzz-wide.ts) and prints the results as one JSON line.
// test/merge-fuzz-wide.test.ts runs it in a child process so the long run doesn't block the Vitest worker.
// Usage: tsx test/helpers/merge-fuzz-wide-run.ts <cases> <seconds> <seed> [first]
//    or: tsx test/helpers/merge-fuzz-wide-run.ts pick <seconds> <seed:index,seed:index,...>
import { runWideMergeCase, wideMergeCases } from './merge-fuzz-wide.js';

const proc = (globalThis as unknown as { process: { argv: string[] } }).process;
const [a, b, c, d] = proc.argv.slice(2);
const seconds = Number(b ?? 300);
if (a === 'pick') {
  const picks = (c ?? '').split(',').map((p) => p.split(':').map(Number) as [number, number]);
  console.log(JSON.stringify(picks.map(([seed, i]) => ({ seed, ...runWideMergeCase(wideMergeCases(i + 1, seed)[i]!, seconds) }))));
} else {
  const n = Number(a ?? 40);
  console.log(JSON.stringify(wideMergeCases(n, Number(c ?? 11)).slice(Number(d ?? 0)).map((x) => runWideMergeCase(x, seconds))));
}
