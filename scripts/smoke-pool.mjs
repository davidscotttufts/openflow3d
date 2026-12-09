// Runs a scenario on the built worker pool (dist/standalone/worker.js on
// worker_threads), as CI's lowest-Node job does: prints each seed's KPIs.
import { readFileSync } from 'node:fs';
import { ScenarioPool, nodeWorker } from '../dist/worker/index.js';

const pool = new ScenarioPool(nodeWorker(new URL('../dist/standalone/worker.js', import.meta.url)), 2);
const scenario = JSON.parse(readFileSync(new URL('../examples/scenarios/goods-to-person.json', import.meta.url), 'utf8'));
const runs = await pool.replicate(scenario, [1, 2], { duration: 300 });
for (const r of runs) console.log(r.kpis.map((k) => `${k.name}=${k.value.toFixed(2)}`).join('  '));
pool.close();
