// A long-range trend driving the floor (openflow3d/sd): the stock-and-flow
// model of examples/sd sets the packing hall's arrival rate and its crew's
// headcount every simulated hour, and reads back what was shipped and the
// queue. The run goes a day at a time, so the charts grow as it runs.
// `npm run demo` builds it into site/system-dynamics.html.
import { Simulation, buildScenario } from '../../src/core/index.js';
import { type SdModelSpec, attachSd } from '../../src/sd/index.js';
import model from '../sd/demand-and-hiring.sd.json';
import scenario from '../sd/packing-hall.json';
import { fillTable, legendList, lineChart, yieldToPage } from './mini-chart.js';

const CONVEYORS = ['main', 'feed1', 'feed2', 'feed3', 'feed4'];
const DAY = 86400;
const delaySel = document.getElementById('delay') as HTMLSelectElement;
const weeksSel = document.getElementById('weeks') as HTMLSelectElement;
const go = document.getElementById('go') as HTMLButtonElement;
const status = document.getElementById('status')!;
let runId = 0;

/** Daily means of an hourly series (model steps are an hour). */
const daily = (times: number[], v: number[]): [number, number][] => {
  const out: [number, number][] = [];
  for (let d = 0; d * 24 < times.length; d++) {
    const s = v.slice(d * 24, d * 24 + 24);
    if (s.length) out.push([d + 0.5, s.reduce((a, b) => a + b, 0) / s.length]);
  }
  return out;
};

async function run(): Promise<void> {
  const id = ++runId;
  const weeks = Number(weeksSel.value);
  const m = structuredClone(model) as unknown as SdModelSpec & { constants: Record<string, { value: number }> };
  if (delaySel.value === 'none') m.constants.decisionTime!.value = 1e9; // openings are never posted
  else m.constants.hiringDelay!.value = Number(delaySel.value);
  const sim = new Simulation({ seed: 1, dt: scenario.dt });
  const built = buildScenario(sim, scenario);
  const link = attachSd(sim, m, {
    scenario: built,
    drives: [
      { variable: 'orderRate', source: 'orders', per: 'hour' },
      { variable: 'staff', crew: 'pickers', round: 'nearest' },
    ],
    measures: [
      { input: 'shippedPerHour', counter: 'shipped.consumed', per: 'hour' },
      { input: 'queue', loadsOn: CONVEYORS },
    ],
  });
  const t0 = performance.now();
  const weekly: (string | number)[][] = [['Week', 'Demand trend / h', 'Orders in / h', 'Shipped / h', 'Pickers wanted', 'Pickers on the floor', 'Queue on the conveyors']];
  for (let day = 1; day <= weeks * 7; day++) {
    // Half a day at a time, so the page stays free.
    sim.run(DAY / 2);
    sim.run(DAY / 2);
    if (id !== runId) return; // a newer run started
    const r = link.result();
    const s = r.series;
    const legendA = lineChart(document.getElementById('orders') as unknown as SVGSVGElement, [
      { name: 'orders in per hour (model)', points: daily(r.times, s.orderRate!) },
      { name: 'shipped per hour (simulation)', points: daily(r.times, s.shippedPerHour!) },
      { name: 'demand trend', points: daily(r.times, s.demand!), dashed: true, colour: '#57606a' },
    ], { xLabel: 'day', yLabel: 'loads per hour', xTick: (x) => x.toFixed(0) });
    legendList(document.getElementById('orders-legend')!, legendA);
    const legendB = lineChart(document.getElementById('staff') as unknown as SVGSVGElement, [
      { name: 'pickers wanted', points: daily(r.times, s.desiredStaff!), dashed: true, colour: '#9a6700' },
      { name: 'pickers on the payroll', points: daily(r.times, s.staff!), colour: '#1a7f37' },
    ], { xLabel: 'day', yLabel: 'people', xTick: (x) => x.toFixed(0) });
    legendList(document.getElementById('staff-legend')!, legendB);
    if (day % 7 === 0) {
      const w = day / 7;
      const from = (w - 1) * 7 * 24;
      const mean = (v: number[]) => v.slice(from, from + 7 * 24).reduce((a, b) => a + b, 0) / Math.max(1, v.slice(from, from + 7 * 24).length);
      weekly.push([w, mean(s.demand!).toFixed(0), mean(s.orderRate!).toFixed(0), mean(s.shippedPerHour!).toFixed(0), mean(s.desiredStaff!).toFixed(1), Math.round(s.staff!.at(-1)!), mean(s.queue!).toFixed(0)]);
      fillTable(document.getElementById('weekly') as HTMLTableElement, weekly);
    }
    status.textContent = `Day ${day} of ${weeks * 7}…`;
    await yieldToPage();
  }
  status.textContent = `${weeks} simulated weeks in ${((performance.now() - t0) / 1000).toFixed(1)} s, in this page.`;
}
go.onclick = () => void run();
delaySel.onchange = weeksSel.onchange = () => void run();
void run();
