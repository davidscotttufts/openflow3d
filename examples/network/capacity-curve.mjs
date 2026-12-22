// The capacity curve of the person-to-goods example site, written as the
// facility capacity file that curve.html draws, then a week's staffing plan
// from forecast.csv. The labour and fixed costs are assumptions (invented
// figures), not figures of any real site.
// Run with:  npm run build && node examples/network/capacity-curve.mjs [--workers 4]
import { readFileSync, writeFileSync } from 'node:fs';
import { capacityCurve, capacityCurveJson, curveWorkers, planCapacity, readDemandForecast } from '../../dist/network/index.js';
import { nodeWorker } from '../../dist/worker/index.js';

const here = (f) => new URL(f, import.meta.url);
const json = (f) => JSON.parse(readFileSync(here(f), 'utf8'));
const site = { scenario: json('../operations/person-to-goods.json'), operations: json('../operations/person-to-goods-operations.json') };

// Workers when asked: the same curve, sooner.
const n = Number(process.argv[process.argv.indexOf('--workers') + 1]) || 0;
const pool = n > 0 ? curveWorkers(nodeWorker(here('../../dist/network/worker.js')), n) : undefined;

const curve = await capacityCurve(site, {
  volumes: [60, 90, 120, 150, 180], // offered orders per hour
  staffing: { target: 'pickers', levels: [4, 6, 8, 10, 12] },
  targetTime: 900, // an order should be picked within 15 minutes …
  serviceLevel: 0.95, // … 95% of the time
  duration: 4 * 3600,
  warmup: 1800,
  seeds: [1, 2, 3],
  costs: { labourPerHour: 28, fixedPerHour: 150, currency: 'EUR' }, // assumptions
  ...(pool && { run: pool.run }),
});
pool?.close();
writeFileSync(here('person-to-goods-curve.json'), capacityCurveJson(curve));
for (const o of curve.options) console.log(`${o.option}: knee ${o.knee ?? 'none'} orders/h, feasible up to ${o.maxFeasible ?? 'none'}, then bound by ${o.binding}`);

const forecast = readDemandForecast(readFileSync(here('forecast.csv'), 'utf8'));
const plan = await planCapacity(site, forecast, { curve });
for (const p of plan.periods) console.log(`${p.period}: ${p.perHour.toFixed(1)} orders/h → ${p.option ?? p.note}`);
