#!/usr/bin/env node
// How many decisions would an outside decider (a language model, a person, a
// remote policy) be asked in a run? Runs the scenario with the chosen equipment
// driven, answering every decision with the built-in rule (so no model is called
// and nothing is spent), and counts the questions. Use it before any run that
// calls a paid model, to set maxCalls / maxCallsPerSimHour and to tell the user
// what the run would cost.
//
//   node decision-budget.mjs scenario.json --drive forklifts[,crew,...] [--horizon s] [--seed n]
//        [--cap calls-per-sim-hour] [--usd-per-call x] [--json]
import { readFileSync } from 'node:fs';
import { openflow3d } from './of3d.mjs';

const args = process.argv.slice(2);
const flag = (n) => {
  const i = args.indexOf(n);
  return i >= 0 ? args[i + 1] : undefined;
};
const VALUED = ['--drive', '--horizon', '--seed', '--cap', '--usd-per-call'];
const file = args.find((a, i) => !a.startsWith('--') && !VALUED.includes(args[i - 1]));
const drive = flag('--drive')?.split(',').filter(Boolean);
if (!file || !drive?.length) {
  console.error('Usage: node decision-budget.mjs <scenario.json> --drive <id>[,<id>...] [--horizon s] [--seed n] [--cap calls-per-sim-hour] [--usd-per-call x] [--json]');
  process.exit(1);
}

let ai;
try {
  ai = await openflow3d('ai');
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
const spec = JSON.parse(readFileSync(file, 'utf8'));
const horizon = Number(flag('--horizon') ?? spec.duration ?? 3600);
const seed = flag('--seed') !== undefined ? Number(flag('--seed')) : spec.seed;
const cap = flag('--cap') !== undefined ? Number(flag('--cap')) : undefined;
const usd = flag('--usd-per-call') !== undefined ? Number(flag('--usd-per-call')) : undefined;

let env;
let s;
try {
  env = new ai.ScenarioEnv(spec, { drive, horizon });
  s = env.reset(seed);
} catch (e) {
  console.error(`${file}: ${e.message}`);
  process.exit(1);
}
const byOwner = {};
let total = 0;
while (!s.truncated) {
  const answers = {};
  for (const d of s.decisions) {
    const key = `${d.owner} ${d.point}`;
    byOwner[key] = (byOwner[key] ?? 0) + 1;
    total++;
    answers[d.id] = undefined; // the built-in rule decides: same run as with no driver (one step later)
  }
  s = env.step(answers);
}
const hours = horizon / 3600;
const perHour = total / hours;
const calls = cap !== undefined ? Math.min(total, Math.floor(cap * hours)) : total;
const out = {
  file,
  drive,
  seed,
  horizon,
  decisions: total,
  perSimHour: Math.round(perHour * 10) / 10,
  byOwner,
  cap: cap ?? null,
  callsWithCap: calls,
  fallbacksWithCap: total - calls,
  usd: usd !== undefined ? Math.round(calls * usd * 100) / 100 : null,
};
if (args.includes('--json')) console.log(JSON.stringify(out, null, 2));
else {
  console.log(`${file}: ${total} decisions in ${horizon} s (${out.perSimHour} per simulated hour), seed ${seed}`);
  for (const [k, n] of Object.entries(byOwner)) console.log(`  ${k}: ${n}`);
  if (cap !== undefined) console.log(`With maxCallsPerSimHour ${cap}: ${calls} model calls, ${total - calls} decided by the built-in rule.`);
  if (usd !== undefined) console.log(`At $${usd} per call: about $${out.usd} for one run (before cache hits). Multiply by seeds and variants.`);
  console.log('Answers of "wait" (null) are asked again every step unless the DecisionDriver has reaskAfter (10-60 s).');
}
