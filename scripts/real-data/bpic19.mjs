// Usage: node bpic19.mjs <openflow3d root> <bpic19.csv> <sample.jsonocel> <out.json>
import { readFileSync, writeFileSync } from 'node:fs';
import { lib, fitRow, timed } from './common.mjs';
const [root, csvPath, samplePath, outPath] = process.argv.slice(2);
const L = await lib(root);
const out = { problems: [], fits: [], calib: [] };

// 1. The library's OCEL 1.0 reader on the sample.
const sample = timed('readEventLog(OCEL 1.0 sample)', () => L.readEventLog(readFileSync(samplePath, 'utf8')));
out.sample = { events: sample.length, kinds: [...new Set(sample.map((e) => e.kind))], firstLoads: sample.slice(0, 3) };

// 2. The full CSV. Keep 2018 only (the log has a few events dated 1948-2017 and 2019-2020).
const text = readFileSync(csvPath, 'utf8');
const lines = text.split('\n');
const head = lines[0];
const kept = lines.filter((l, i) => i > 0 && l.split(',')[2]?.startsWith('2018'));
out.rows = { all: lines.length - 2, in2018: kept.length };
const all = timed('readEventLog(full CSV, 1.6M rows)', () => L.readEventLog(text));
out.fullRead = { events: all.length, spanDays: (all.at(-1).t - all[0].t) / 86400 };
const log = timed('readEventLog(2018 CSV)', () => L.readEventLog([head, ...kept].join('\n')));
const day = 86400;

// Item arrivals ("Create Purchase Order Item"), and PO arrivals (first item per PO).
const create = log.filter((e) => e.event === 'Create Purchase Order Item');
const ia = L.interarrivals(log, { event: 'Create Purchase Order Item' });
out.zeroShare = ia.filter((x) => x === 0).length / ia.length;
out.fits.push(fitRow('Item creation inter-arrival (all 2018)', timed('fit item IA', () => L.fitDistribution(ia)), 's'));
const seenPo = new Set();
const poArr = [];
for (const e of create) { const po = e.load.split('_')[0]; if (!seenPo.has(po)) { seenPo.add(po); poArr.push({ ...e, load: po, event: 'po' }); } }
const poIa = L.interarrivals(poArr, { event: 'po' });
out.poZeroShare = poIa.filter((x) => x === 0).length / poIa.length;
out.fits.push(fitRow('PO inter-arrival (all 2018)', L.fitDistribution(poIa), 's'));
const poIaPos = poIa.filter((x) => x > 0);
out.fits.push(fitRow('PO inter-arrival, ties dropped (>0)', L.fitDistribution(poIaPos), 's'));
// Weekday working hours only (Mon-Fri, 08-18 UTC), gaps within the same window.
const t0ms = Date.parse(kept.reduce((m, l) => { const t = l.split(',')[2]; return t < m ? t : m; }, '9999') + 'Z');
const inWork = (t) => { const d = new Date(t0ms + t * 1000); const wd = d.getUTCDay(); const h = d.getUTCHours(); return wd >= 1 && wd <= 5 && h >= 8 && h < 18; };
const poWork = poArr.filter((e) => inWork(e.t));
const poWorkIa = [];
for (let i = 1; i < poWork.length; i++) { const g = poWork[i].t - poWork[i - 1].t; if (g > 0 && g < 10 * 3600) poWorkIa.push(g); }
out.fits.push(fitRow('PO inter-arrival, weekday 08-18, ties dropped', L.fitDistribution(poWorkIa), 's'));
// Hour-of-day profile of PO creation.
const byHour = Array(24).fill(0); for (const e of poArr) byHour[new Date(t0ms + e.t * 1000).getUTCHours()]++;
out.poByHour = byHour;

// Step waiting times (days), per item.
const steps = [
  ['Create Purchase Order Item', 'Record Goods Receipt'],
  ['Record Goods Receipt', 'Record Invoice Receipt'],
  ['Record Invoice Receipt', 'Clear Invoice'],
  ['Create Purchase Order Item', 'Clear Invoice'],
];
for (const [a, b] of steps) {
  const d = timed(`durations ${a} -> ${b}`, () => L.durations(log, { event: a }, { event: b })).map((x) => x / day);
  const pos = d.filter((x) => x > 0);
  out.fits.push({ ...fitRow(`${a} -> ${b}`, L.fitDistribution(d), 'days'), zeros: d.length - pos.length, negatives: d.filter((x) => x < 0).length });
  if (pos.length < d.length) out.fits.push(fitRow(`${a} -> ${b}, zeros dropped`, L.fitDistribution(pos), 'days'));
}
const activities = new Map(); for (const e of log) activities.set(e.event, (activities.get(e.event) ?? 0) + 1);
out.topActivities = [...activities].sort((x, y) => y[1] - x[1]).slice(0, 10);

// 3. Calibration: an invoice-clearing step. Time unit: 1 simulated second = 1 hour.
// Invoices arrive at the fitted rate; clearing has 'k' parallel clerks and an unknown
// per-invoice time. Observed: mean Record Invoice Receipt -> Clear Invoice (hours).
const inv = L.interarrivals(log, { event: 'Record Invoice Receipt' }).filter((x) => x > 0).map((x) => x / 3600);
const invMean = inv.reduce((a, b) => a + b, 0) / inv.length;
const clr = L.durations(log, { event: 'Record Invoice Receipt' }, { event: 'Clear Invoice' }).map((x) => x / 3600);
const clrMean = clr.reduce((a, b) => a + b, 0) / clr.length;
const invPerH = 1 / invMean;
// Thinned to 1 in 20 invoices (an infinite-server delay is unaffected by thinning,
// and it keeps ~450 invoices open instead of ~8,800).
const thin = 20;
const model = (proc) => ({
  version: 1, dt: 0.25,
  nodes: [
    { type: 'source', id: 'in', output: 'q', interval: { exp: +(invMean * thin).toPrecision(4) } },
    { type: 'track', id: 'q', path: { start: [0, 0.8, 0], segments: [{ straight: 1 }] }, speed: 10, exits: ['clear'] },
    { type: 'station', id: 'clear', position: [1.01, 0.8, 0], capacity: 5000, processTime: { exp: proc }, output: 'out' },
    { type: 'sink', id: 'out' },
  ],
  kpis: [{ name: 'Time in system', mean: 'out.timeInSystem' }, { name: 'Cleared / h', rate: 'out.consumed' }],
});
out.invoice = { meanIaHours: invMean, perHour: invPerH, meanClearHours: clrMean, thin };
const truth = +clrMean.toPrecision(4);
const vars = [{ name: 'clearTime', path: 'nodes[id=clear].processTime.exp', min: +(truth * 0.25).toPrecision(4), max: +(truth * 1.75).toPrecision(4) }];
for (const dur of [24 * 120, 24 * 1000]) {
  // (a) Recovery: observed KPI simulated from the model at the truth (seeds 201-203), then calibrated from the range middle.
  const synth = L.evaluateBatch(model(truth), vars, [{ clearTime: truth }], { seeds: [201, 202, 203], duration: dur })[0].kpis['Time in system'].mean;
  const r = timed(`calibrate recovery ${dur} h`, () => L.calibrate(model(truth * 0.5), vars, [{ kpi: 'Time in system', observed: synth }], { duration: dur, budget: 90 }));
  out.calib.push({ what: `BPIC19 invoice clearing: recovery from the model's own output, run ${dur} h`, truth, observedFromModel: synth, start: (vars[0].min + vars[0].max) / 2, values: r.values, targets: r.targets, spread: r.spread.variables, evaluated: r.evaluated });
  // (b) Real target: observed mean Record Invoice Receipt -> Clear Invoice.
  const q = timed(`calibrate real ${dur} h`, () => L.calibrate(model(truth * 0.5), vars, [{ kpi: 'Time in system', observed: clrMean }], { duration: dur, budget: 90 }));
  out.calib.push({ what: `BPIC19 invoice clearing: real target (mean ${clrMean.toFixed(0)} h), run ${dur} h`, truth, values: q.values, targets: q.targets, spread: q.spread.variables, evaluated: q.evaluated });
}
writeFileSync(outPath, JSON.stringify(out, null, 1));
console.log(JSON.stringify(out, null, 1).slice(0, 6000));
