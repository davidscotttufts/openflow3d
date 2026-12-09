// Runs the two-approach ring search (test/helpers/merge-ring.ts) and prints one JSON line.
// test/merge-ring.test.ts runs it in a child process so the long run doesn't block the Vitest worker.
// Usage: tsx test/helpers/merge-ring-run.ts [cases] [seconds]
//        tsx test/helpers/merge-ring-run.ts cases=98,191 [seconds]   (those of the 500 seeded cases)
import { ringCases, runRingCase, runRingCases } from './merge-ring.js';

const proc = (globalThis as unknown as { process: { argv: string[] } }).process;
const [what = '500', seconds = '240'] = proc.argv.slice(2);
if (what.startsWith('cases=')) {
  const cases = ringCases(500);
  console.log(JSON.stringify(what.slice(6).split(',').map((i) => runRingCase(cases[Number(i)]!, Number(seconds)).result)));
} else console.log(JSON.stringify(runRingCases(Number(what), Number(seconds))));
