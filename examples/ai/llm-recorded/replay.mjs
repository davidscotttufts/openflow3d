// Replay the recorded run offline from cache.json and check it against run.json.
//
//   npm run build
//   node examples/ai/llm-recorded/replay.mjs
//
// No model, no key, no network: every answer comes from cache.json. Exits 1 if any KPI,
// the metrics, the number of decisions or fallbacks differ, or if the replay called a model.
import { existsSync, readFileSync } from 'node:fs';
import { CACHE_FILE, RUN_FILE, noModel, runExample, sameRun } from './setup.mjs';

if (!existsSync(CACHE_FILE) || !existsSync(RUN_FILE)) {
  console.log('Nothing to replay yet: record a run first (see record.mjs).');
  process.exit(0);
}
const record = JSON.parse(readFileSync(RUN_FILE, 'utf8'));
const cache = JSON.parse(readFileSync(CACHE_FILE, 'utf8'));
const model = noModel(record.model);
const replayed = await runExample({ model, cache, offline: true, maxCalls: record.settings.maxCalls });
const problems = sameRun(record, replayed);
if (model.calls) problems.push(`the model was called ${model.calls} times`);
console.log(`Replayed ${record.decisions} decisions of ${record.model}${record.fake ? ' (a local fake model)' : ''}, recorded ${record.date} on openflow3d ${record.engine.version}.`);
for (const [k, v] of Object.entries(replayed.kpis)) console.log(`  ${k}: ${Number.isInteger(v) ? v : v.toFixed(3)}`);
if (problems.length) {
  console.error(`FAIL: the replay differs from run.json:\n  ${problems.join('\n  ')}`);
  process.exit(1);
}
console.log('The replay repeats run.json exactly, with no model calls.');
