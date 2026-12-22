// A long-horizon what-if: demand grows for weeks, hiring follows after a delay,
// and the packing hall's simulation shows what the gap does to the floor.
// The stock-and-flow model (demand-and-hiring.sd.json) sets the order rate and
// the number of pickers each hour; the simulation (packing-hall.json) feeds back
// what was shipped and the queue on the conveyors. Needs the built library.
//
//   npm run build && node examples/sd/run.mjs                 # 8 weeks, three hiring delays
//   node examples/sd/run.mjs --weeks 4 --delays 14            # one delay, 4 weeks
//   node examples/sd/run.mjs --weeks 2 --csv sd.csv           # and every model variable as CSV
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { Simulation, buildScenario } from '../../dist/core/index.js';
import { attachSd } from '../../dist/sd/index.js';

const here = dirname(fileURLToPath(import.meta.url));
const { values: a } = parseArgs({
  options: {
    weeks: { type: 'string', default: '8' },
    // Days from an opening to a picker on the floor; "none" posts no openings at all.
    delays: { type: 'string', default: 'none,14,5' },
    seed: { type: 'string', default: '1' },
    csv: { type: 'string' },
  },
});
const weeks = Number(a.weeks);
const scenario = JSON.parse(readFileSync(join(here, 'packing-hall.json'), 'utf8'));
const model = JSON.parse(readFileSync(join(here, 'demand-and-hiring.sd.json'), 'utf8'));
const conveyors = ['main', 'feed1', 'feed2', 'feed3', 'feed4'];

function whatIf(delay) {
  const m = structuredClone(model);
  if (delay === 'none') m.constants.decisionTime.value = 1e9; // openings are never posted
  else m.constants.hiringDelay.value = Number(delay);
  const sim = new Simulation({ seed: Number(a.seed), dt: scenario.dt });
  const built = buildScenario(sim, scenario);
  const link = attachSd(sim, m, {
    scenario: built,
    drives: [
      { variable: 'orderRate', source: 'orders', per: 'hour' },
      { variable: 'staff', crew: 'pickers', round: 'nearest' },
    ],
    measures: [
      { input: 'shippedPerHour', counter: 'shipped.consumed', per: 'hour' },
      { input: 'queue', loadsOn: conveyors },
    ],
  });
  // The queue on the conveyors, sampled every 10 minutes.
  const queue = [];
  const sample = () => {
    let n = 0;
    for (const l of sim.loads) if (l.holder && conveyors.includes(l.holder.id)) n++;
    queue.push(n);
    sim.schedule(600, sample);
  };
  sim.at(0, sample);
  const rows = [];
  let before = { shipped: 0, away: 0, q: 0 };
  for (let w = 1; w <= weeks; w++) {
    sim.run(7 * 86400);
    const shipped = sim.metrics.count('shipped.consumed');
    const away = sim.metrics.count('orders.blocked');
    const q = queue.slice(before.q);
    rows.push({
      week: w,
      'demand/h': +link.value('demand').toFixed(0),
      pickers: Math.round(link.value('staff')),
      'staff (model)': +link.value('staff').toFixed(2),
      'shipped/h': +((shipped - before.shipped) / 168).toFixed(1),
      'turned away': away - before.away,
      'mean queue': +(q.reduce((s, x) => s + x, 0) / q.length).toFixed(1),
    });
    before = { shipped, away, q: queue.length };
  }
  return { rows, link };
}

for (const d of a.delays.split(',')) {
  const t = Date.now();
  const { rows, link } = whatIf(d);
  console.log(`\nHiring delay: ${d === 'none' ? 'no hiring' : `${d} days`} (${((Date.now() - t) / 1000).toFixed(1)} s)`);
  console.table(rows);
  if (a.csv) {
    writeFileSync(a.csv, link.csv());
    console.log(`wrote ${a.csv}`);
  }
}
