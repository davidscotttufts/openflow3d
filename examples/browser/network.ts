// A building's capacity curve (openflow3d/network): the person-to-goods
// example's facility capacity file (examples/network), drawn as charts and
// bands, or a small curve made here; then a week's staffing from a forecast.
// `npm run demo` builds it into site/network.html.
import { type CapacityCurveFile, capacityCurve, capacityCurveCsv, capacityCurveFile, capacityCurveJson, planCapacity, readCapacityCurve, readDemandForecast } from '../../src/network/index.js';
import forecastText from '../network/forecast.csv';
import curveFile from '../network/person-to-goods-curve.json';
import operations from '../operations/person-to-goods-operations.json';
import scenario from '../operations/person-to-goods.json';
import { COLOURS, fillTable, legendList, lineChart, yieldToPage } from './mini-chart.js';

const site = { scenario, operations };
const status = document.getElementById('status')!;
const which = document.getElementById('which') as HTMLSelectElement;
const fromFile = readCapacityCurve(curveFile);
let current: CapacityCurveFile = fromFile;
let live: CapacityCurveFile | undefined;

function draw(file: CapacityCurveFile): void {
  current = file;
  const m = file.metadata;
  document.getElementById('meta')!.textContent = `${m.name}: ${m.seeds.length} seed${m.seeds.length > 1 ? 's' : ''}, ${m.duration - m.warmup} s measured a point; service: ${m.serviceLevel * 100}% of ${m.unit}s within ${m.targetTime} s.`;
  const options = [...new Set(file.rows.map((r) => r.option))];
  const vmax = Math.max(...file.rows.map((r) => r.volume));
  const legend = lineChart(
    document.getElementById('throughput') as unknown as SVGSVGElement,
    [
      { name: 'keeping up', points: [[0, 0], [vmax, vmax]], dashed: true, colour: '#9aa3ad' },
      ...options.map((o, i) => {
        const rows = file.rows.filter((r) => r.option === o).sort((a, b) => a.volume - b.volume);
        return { name: o, colour: COLOURS[i % COLOURS.length], points: rows.map((r) => [r.volume, r.throughput] as [number, number]), dots: (k: number) => (rows[k]!.feasible ? 'full' : 'hollow') as 'full' | 'hollow', title: (k: number) => `${o} at ${rows[k]!.volume}/h: ${rows[k]!.throughput.toFixed(1)} done/h, service ${(rows[k]!.serviceLevel * 100).toFixed(1)}%` };
      }),
    ],
    { xLabel: `${m.unit}s offered per hour`, yLabel: `${m.unit}s done per hour`, xTick: (x) => x.toFixed(0) },
  );
  legendList(document.getElementById('legend')!, legend);
  const env = file.rows.filter((r) => r.envelope && r.costPerUnit !== null).sort((a, b) => a.volume - b.volume);
  lineChart(document.getElementById('cost') as unknown as SVGSVGElement, [{ name: 'envelope', points: env.map((r) => [r.volume, r.costPerUnit!] as [number, number]), dots: true, title: (k) => `${env[k]!.volume}/h with ${env[k]!.option}: ${env[k]!.costPerUnit!.toFixed(2)} per ${m.unit}` }], {
    xLabel: `${m.unit}s offered per hour`,
    yLabel: `cost per ${m.unit} (${m.costs?.currency ?? ''})`,
    xTick: (x) => x.toFixed(0),
  });
  fillTable(document.getElementById('bands') as HTMLTableElement, [
    ['Volume per hour', 'Staffing', 'People', 'Done per hour', 'Cost per unit', 'Labour h per h'],
    ...file.bands.map((b) => [`${b.volumeFrom} – ${b.volumeTo}`, b.option, b.headcount ?? '–', b.throughputTo.toFixed(1), b.costPerUnitTo === null ? '–' : `${b.costPerUnitFrom!.toFixed(2)} → ${b.costPerUnitTo.toFixed(2)}`, b.labourHoursPerHour.toFixed(1)]),
  ]);
}

async function plan(): Promise<void> {
  const p = await planCapacity(site, readDemandForecast(forecastText), { curve: fromFile });
  fillTable(document.getElementById('plan') as HTMLTableElement, [
    ['Period', 'Orders', 'Hours', 'Per hour', 'Pickers', 'Paid hours', 'Cost (EUR)'],
    ...p.periods.map((r) => [r.period, r.volume, r.hours, r.perHour.toFixed(1), r.option ?? r.note ?? '–', r.labourHours?.toFixed(0) ?? '–', r.cost?.toFixed(0) ?? '–']),
  ]);
}

async function makeLive(): Promise<CapacityCurveFile> {
  status.textContent = 'Running 9 points of an hour each, in this page…';
  await yieldToPage();
  const t0 = performance.now();
  const result = await capacityCurve(site, {
    volumes: [60, 120, 180],
    staffing: { target: 'pickers', levels: [4, 8, 12] },
    targetTime: 900,
    serviceLevel: 0.95,
    duration: 3600,
    warmup: 600,
    seeds: [1],
    costs: { labourPerHour: 28, fixedPerHour: 150, currency: 'EUR' }, // assumptions
  });
  status.textContent = `Made in ${((performance.now() - t0) / 1000).toFixed(1)} s. One short seed a point: rougher than the file's.`;
  return capacityCurveFile(result);
}

which.onchange = async () => {
  if (which.value === 'file') {
    status.textContent = '';
    draw(fromFile);
  } else draw((live ??= await makeLive()));
};
const download = (name: string, type: string, text: string) => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
};
document.getElementById('json')!.onclick = () => download('capacity-curve.json', 'application/json', capacityCurveJson(current));
document.getElementById('csv')!.onclick = () => download('capacity-curve.csv', 'text/csv', capacityCurveCsv(current));
draw(fromFile);
void plan();
