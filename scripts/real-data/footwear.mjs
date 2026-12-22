// The footwear warehouse picking study in docs/real-data.md.
// Usage: node scripts/real-data/footwear.mjs <openflow3d root> <folder with the CSVs> <out.json> [waves sampled, default 1500]
// Reads Customer_Order.csv, Picking_Wave.csv, Storage_Location.csv, Support_Points_Navigation.csv and the four
// *_Storage.csv files. Needs a build (npm run build). Writes every figure the docs quote to out.json.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { fitRow, timed } from './common.mjs';

const [root, dir, outPath, sampleArg] = process.argv.slice(2);
if (!root || !dir || !outPath) throw new Error('usage: footwear.mjs <openflow3d root> <data folder> <out.json> [waves sampled]');
// The data is not in the repository: say what to download rather than fail with a stack trace on the first file.
const NEEDED = ['Customer_Order.csv', 'Picking_Wave.csv', 'Storage_Location.csv', 'Support_Points_Navigation.csv', 'Class_Based_Storage.csv', 'Dedicated_Storage.csv', 'Hybrid_Storage.csv', 'Random_Storage.csv'];
const absent = NEEDED.filter((f) => !existsSync(`${dir}/${f}`));
if (absent.length) {
  console.error(`footwear.mjs: ${dir} lacks ${absent.join(', ')}. Download the dataset from Mendeley Data (DOI 10.17632/pf2w725pw3.1, "Download All") and unzip its CSV files into that folder; see docs/real-data.md.`);
  process.exit(1);
}
const D = await import(pathToFileURL(`${root}/dist/data/index.js`).href);
const O = await import(pathToFileURL(`${root}/dist/operations/index.js`).href);
const out = { notes: [] };
const SAMPLE = Number(sampleArg ?? 1500);

// ---------------------------------------------------------------- reading
/** Rows of a CSV with quoted cells; the BOM and surrounding spaces are dropped. */
function table(name, sep) {
  const text = readFileSync(`${dir}/${name}`, 'utf8').replace(/^﻿/, '');
  const rows = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const cells = [];
    let cell = '';
    let q = false;
    for (const c of line) {
      if (c === '"') q = !q;
      else if (c === sep && !q) cells.push(cell.trim()), (cell = '');
      else cell += c;
    }
    cells.push(cell.trim());
    rows.push(cells);
  }
  return rows.slice(1);
}
const co = table('Customer_Order.csv', ';'); // codCustomer;orderNumber;orderToCollect;Reference;Size;quantity;creationDate;waveNumber;operator
const pw = table('Picking_Wave.csv', ';'); // waveNumber;reference;Size;quantityToPick;locations;operator
out.rows = { orderLines: co.length, waveUnits: pw.length };
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
const sd = (xs) => { const m = mean(xs); return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1)); };
const q = (xs, p) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };
const r3 = (x) => +x.toPrecision(3);

// ---------------------------------------------------------------- arrivals, through the library's reader
// One event per order at its creation time, in the file's own day-first format (dd/mm/yyyy hh:mm).
const firstRow = new Map();
for (const r of co) if (!firstRow.has(r[1])) firstRow.set(r[1], r);
const logText = ['case;activity;timestamp;resource', ...[...firstRow.values()].map((r) => `${r[1]};created;${r[6]};${r[8]}`)].join('\n');
const log = timed('readEventLog (orders)', () => D.readEventLog(logText));
const t0 = [...firstRow.values()].map((r) => r[6]).map((s) => { const [d, m, y, hh, mm] = s.split(/[/ :]/).map(Number); return Date.UTC(y, m - 1, d, hh, mm); }).reduce((a, b) => Math.min(a, b));
const at = (t) => new Date(t0 + t * 1000);
out.orders = { count: log.length, first: at(0).toISOString(), last: at(log.at(-1).t).toISOString(), days: new Set(log.map((e) => at(e.t).toISOString().slice(0, 10))).size, distinctTimes: new Set(log.map((e) => e.t)).size };
const ia = D.interarrivals(log, { event: 'created' });
out.zeroShare = ia.filter((x) => x === 0).length / ia.length;
out.fits = [fitRow('Order inter-arrival (all)', D.fitDistribution(ia), 's'), fitRow('Order inter-arrival, gaps of 0 dropped', D.fitDistribution(ia.filter((x) => x > 0)), 's')];
// Release runs: creation times less than 15 minutes apart are one run.
const times = [...new Set(log.map((e) => e.t))].sort((a, b) => a - b);
const runs = [];
for (const t of times) {
  const last = runs.at(-1);
  if (last && t - last.end <= 900) last.end = t;
  else runs.push({ start: t, end: t, orders: 0 });
}
let k = 0;
for (const e of log) { while (e.t > runs[k].end) k++; runs[k].orders++; }
const sameDay = (a, b) => at(a).toISOString().slice(0, 10) === at(b).toISOString().slice(0, 10);
const withinDay = [];
for (let i = 1; i < runs.length; i++) if (sameDay(runs[i - 1].end, runs[i].start)) withinDay.push((runs[i].start - runs[i - 1].end) / 60);
out.runs = { count: runs.length, withinDayGaps: withinDay.length, perDay: {}, ordersPerRun: { mean: r3(mean(runs.map((r) => r.orders))), median: q(runs.map((r) => r.orders), 0.5), p90: q(runs.map((r) => r.orders), 0.9), max: Math.max(...runs.map((r) => r.orders)) } };
for (const r of runs) { const d = at(r.start).toISOString().slice(0, 10); out.runs.perDay[d] = (out.runs.perDay[d] ?? 0) + 1; }
const rpd = Object.values(out.runs.perDay);
out.runs.perDayStats = { mean: r3(mean(rpd)), median: q(rpd, 0.5), max: Math.max(...rpd) };
delete out.runs.perDay;
out.fits.push(fitRow('Gap between release runs on one day', D.fitDistribution(withinDay), 'min'));
out.fits.push(fitRow('Orders per release run', D.fitDistribution(runs.map((r) => r.orders)), 'orders'));
// Hour of day and weekday of the orders (and of the runs); daily counts against a Poisson day.
out.byHour = Array(24).fill(0);
out.runsByHour = Array(24).fill(0);
out.byWeekday = Array(7).fill(0);
for (const e of log) { out.byHour[at(e.t).getUTCHours()]++; out.byWeekday[at(e.t).getUTCDay()]++; }
for (const r of runs) out.runsByHour[at(r.start).getUTCHours()]++;
const perDay = new Map();
for (const e of log) { const d = at(e.t).toISOString().slice(0, 10); perDay.set(d, (perDay.get(d) ?? 0) + 1); }
const daily = [...perDay.values()];
out.daily = { mean: r3(mean(daily)), sd: r3(sd(daily)), dispersion: r3(sd(daily) ** 2 / mean(daily)) };

// ---------------------------------------------------------------- order and wave sizes
const orders = new Map();
for (const r of co) { const o = orders.get(r[1]) ?? { lines: 0, units: 0 }; o.lines++; o.units += Number(r[5]); orders.set(r[1], o); }
const lpo = [...orders.values()].map((o) => o.lines);
const upl = co.map((r) => Number(r[5]));
out.orderSize = { singleLineShare: r3(lpo.filter((x) => x === 1).length / lpo.length), maxLines: Math.max(...lpo), zeroUnitLines: upl.filter((x) => x === 0).length, ordersInSeveralWaves: 0 };
const wavesOf = new Map();
for (const r of co) { const s = wavesOf.get(r[1]) ?? new Set(); s.add(r[7]); wavesOf.set(r[1], s); }
out.orderSize.ordersInSeveralWaves = [...wavesOf.values()].filter((s) => s.size > 1).length;
out.fits.push(fitRow('Lines per order', D.fitDistribution(lpo), 'lines'));
out.fits.push(fitRow('Units per line (lines of 0 units dropped)', D.fitDistribution(upl.filter((x) => x > 0)), 'units'));
const waves = new Map(); // wave -> { op, units: [{ ref, size, loc }], orders, lines, t }
for (const r of pw) {
  const w = waves.get(r[0]) ?? { id: r[0], op: r[5], units: [] };
  w.units.push({ ref: r[1], size: Number(r[2]), loc: r[4] });
  waves.set(r[0], w);
}
const coWave = new Map();
for (const r of co) { const w = coWave.get(r[7]) ?? { orders: new Set(), lines: 0, t: r[6], op: r[8] }; w.orders.add(r[1]); w.lines++; coWave.set(r[7], w); }
const uw = [...waves.values()].map((w) => w.units.length);
const stopsOf = (w) => new Set(w.units.map((u) => `${u.loc}|${u.ref}|${u.size}`)).size;
out.waves = {
  inPickingWave: waves.size, inCustomerOrder: coWave.size,
  unitsMode24Share: r3(uw.filter((x) => x === 24).length / uw.length),
  unitsAtMost24Share: r3(uw.filter((x) => x <= 24).length / uw.length),
  ordersPerWave: { mean: r3(mean([...coWave.values()].map((w) => w.orders.size))), median: q([...coWave.values()].map((w) => w.orders.size), 0.5) },
  linesPerWave: { mean: r3(mean([...coWave.values()].map((w) => w.lines))) },
  picksPerWave: { mean: r3(mean([...waves.values()].map(stopsOf))) },
};
out.fits.push(fitRow('Units per wave', D.fitDistribution(uw), 'units'));
out.fits.push(fitRow('Picks per wave (distinct item and place)', D.fitDistribution([...waves.values()].map(stopsOf)), 'picks'));

// ---------------------------------------------------------------- what each operator did each day
const opDay = new Map();
const dayOf = (s) => s.slice(0, 10);
const minutes = (s) => { const [, , , hh, mm] = s.split(/[/ :]/).map(Number); return hh * 60 + mm; };
for (const [id, w] of coWave) {
  const units = waves.get(id)?.units.length ?? 0;
  const key = `${w.op}|${dayOf(w.t)}`;
  const d = opDay.get(key) ?? { waves: 0, units: 0, releases: [] };
  d.waves++; d.units += units; d.releases.push({ m: minutes(w.t), units });
  opDay.set(key, d);
}
// The rate an operator needed to finish that day's waves by the end of the day, if picking starts at release:
// the largest of (units released at or after r) / (end - r) over the release times r. END is an assumption.
const required = (d, end) => {
  if (d.releases.some((r) => r.m >= end - 30)) return null; // released at the very end: carried over, not counted
  let best = 0;
  for (const r of d.releases) {
    const later = d.releases.filter((x) => x.m >= r.m).reduce((a, x) => a + x.units, 0);
    best = Math.max(best, later / ((end - r.m) / 60));
  }
  return best;
};
const days = [...opDay.values()];
out.operatorDays = { count: days.length, unitsPerDay: { median: q(days.map((d) => d.units), 0.5), p90: q(days.map((d) => d.units), 0.9), max: Math.max(...days.map((d) => d.units)) }, wavesPerDay: { median: q(days.map((d) => d.waves), 0.5), p90: q(days.map((d) => d.waves), 0.9), max: Math.max(...days.map((d) => d.waves)) } };
out.required = {};
for (const endH of [17, 18, 20]) {
  const rs = days.map((d) => required(d, endH * 60)).filter((x) => x !== null);
  // Bootstrap interval of the 90th percentile over operator-days (seeded).
  let s = 12345;
  const rnd = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648);
  const boot = Array.from({ length: 400 }, () => q(Array.from({ length: rs.length }, () => rs[Math.floor(rnd() * rs.length)]), 0.9)).sort((a, b) => a - b);
  out.required[endH] = { n: rs.length, dropped: days.length - rs.length, p50: r3(q(rs, 0.5)), p75: r3(q(rs, 0.75)), p90: r3(q(rs, 0.9)), p95: r3(q(rs, 0.95)), max: r3(Math.max(...rs)), p90ci: [r3(boot[10]), r3(boot[389])] };
}

// ---------------------------------------------------------------- the layout as numbers
const sl = table('Storage_Location.csv', ',').map((r) => ({ loc: r[0], x: Number(r[2]), y: Number(r[3]), z: Number(r[4]) }));
const nav = [...readFileSync(`${dir}/Support_Points_Navigation.csv`, 'utf8').matchAll(/\(([-\d.]+),\s*([-\d.]+),\s*[-\d.]+\);([A-Z]+-\d+)/g)].map((m) => ({ label: m[3], x: Number(m[1]), y: Number(m[2]) }));
const rowsY = nav.filter((p) => p.label.startsWith('LC-')).map((p) => p.y).sort((a, b) => a - b);
const crossX = [...new Set(nav.map((p) => p.x))].sort((a, b) => a - b);
const xs = [...new Set(sl.map((p) => p.x))].sort((a, b) => a - b);
const DM = 0.1; // the coordinates read as decimetres (see the docs)
const nearestRow = (y) => rowsY.reduce((b, ry, i) => (Math.abs(ry - y) < Math.abs(rowsY[b] - y) ? i : b), 0);
const nearestBay = (x) => xs.reduce((b, v, i) => (Math.abs(v - x) < Math.abs(xs[b] - x) ? i : b), 0);
const place = new Map(); // location -> { aisle, bay, side, level, x, y }
for (const p of sl) { const a = nearestRow(p.y); place.set(p.loc, { aisle: a, bay: nearestBay(p.x), side: p.y < rowsY[a] ? 0 : 1, level: Math.min(3, p.z - 1), x: p.x, y: rowsY[a] }); }
for (const p of nav) { const a = nearestRow(p.y); place.set(p.label, { aisle: a, bay: nearestBay(p.x), side: 0, level: 0, x: p.x, y: rowsY[a] }); }
out.layout = { locations: sl.length, slotsPerLocation: 18, aisles: rowsY.length, baysPerRow: xs.length, levels: 4, crossAisles: crossX.length, rowPitchM: r3(((rowsY.at(-1) - rowsY[0]) / (rowsY.length - 1)) * DM), bayPitchM: r3((xs[1] - xs[0]) * DM), lengthM: r3((rowsY.at(-1) - rowsY[0]) * DM), widthM: r3((crossX.at(-1) - crossX[0]) * DM) };
const depot = { x: crossX[0], y: rowsY[0] }; // assumption: tours start at the first support point (LC-01)

// Reference walk on the real coordinates: along a row, else through the best of the cross-aisles.
const dist = (a, b) => (a.y === b.y ? Math.abs(a.x - b.x) : Math.min(...crossX.map((c) => Math.abs(a.x - c) + Math.abs(a.y - b.y) + Math.abs(b.x - c)))) * DM;
function tourLength(pts) {
  const left = [...pts];
  const t = [];
  let cur = depot;
  while (left.length) { let bi = 0; for (let i = 1; i < left.length; i++) if (dist(cur, left[i]) < dist(cur, left[bi])) bi = i; cur = left.splice(bi, 1)[0]; t.push(cur); }
  const len = (tt) => tt.reduce((s, p, i) => s + dist(i ? tt[i - 1] : depot, p), 0) + (tt.length ? dist(tt.at(-1), depot) : 0);
  let best = t, bl = len(t);
  for (let better = true, pass = 0; better && pass < 20; pass++) {
    better = false;
    for (let i = 0; i < best.length - 1; i++) for (let j = i + 1; j < best.length; j++) {
      const alt = [...best.slice(0, i), ...best.slice(i, j + 1).reverse(), ...best.slice(j + 1)];
      const l = len(alt);
      if (l < bl - 1e-9) { best = alt; bl = l; better = true; }
    }
  }
  return bl;
}

// ---------------------------------------------------------------- storage strategies
const strategies = { 'as recorded': null };
for (const [name, file, sep, skip] of [['class-based', 'Class_Based_Storage.csv', ';', 2], ['dedicated', 'Dedicated_Storage.csv', ';', 2], ['hybrid', 'Hybrid_Storage.csv', ';', 2], ['random', 'Random_Storage.csv', ',', 1]]) {
  const m = new Map();
  for (const r of table(file, sep)) {
    if (!place.has(r[0])) continue;
    for (const c of r.slice(skip)) { if (!c) continue; const [ref, size] = c.split(';'); const key = `${ref.trim()}|${Number(size)}`; (m.get(key) ?? m.set(key, []).get(key)).push(r[0]); }
  }
  // Where a strategy keeps an item in several places, the picker goes to the one nearest the depot.
  const chosen = new Map([...m].map(([key, locs]) => [key, locs.reduce((b, l) => (dist(depot, place.get(l)) < dist(depot, place.get(b)) ? l : b))]));
  strategies[name] = chosen;
}
const keyOf = (u) => `${u.ref}|${u.size}`;
const usable = (u) => place.has(u.loc) && Object.values(strategies).every((s) => s === null || s.has(keyOf(u)));
const allUnits = [...waves.values()].flatMap((w) => w.units);
out.coverage = { units: allUnits.length, knownPlace: allUnits.filter((u) => place.has(u.loc)).length, usable: allUnits.filter(usable).length };
for (const [n, s] of Object.entries(strategies)) if (s) out.coverage[n] = r3(allUnits.filter((u) => s.has(keyOf(u))).length / allUnits.length);
// A seeded sample of waves, each cut to its usable units.
let seed = 7;
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const pool = [...waves.values()].map((w) => ({ ...w, units: w.units.filter(usable) })).filter((w) => w.units.length);
for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
const sample = pool.slice(0, SAMPLE);
out.sample = { waves: sample.length, units: sample.reduce((a, w) => a + w.units.length, 0) };
const locOf = (name, u) => (name === 'as recorded' ? u.loc : strategies[name].get(keyOf(u)));

// ---------------------------------------------------------------- the invented model
// One block of aisles with a cross-aisle at each end (the real hall has a third in the middle), sized from the counts.
const AREA = { id: 'picks', position: [0, 0, 0], aisles: out.layout.aisles, bays: out.layout.baysPerRow, levels: 4, bayPitch: out.layout.bayPitchM, aislePitch: out.layout.rowPitchM, crew: 'pickers', route: 'short', desk: [-2, 0], batch: 1 };
const scenarioOf = (size, speed, duration) => ({ version: 1, dt: 0.5, duration, nodes: [{ type: 'crew', id: 'pickers', home: [-3, 0, 0], size, speed }], kpis: [] });
// SKU names that the area's own slotting puts at a chosen place: ask the library where each name goes.
const probe = O.runOperations(scenarioOf(1, 1.2, 1), { operations: 1, pickAreas: [AREA] }, { seed: 1 });
const area = probe.built.pickAreas[0];
const nameAt = new Map();
for (let n = 1; n <= area.places; n++) { const p = area.locate(`P-${n}`); nameAt.set(`${p.aisle}|${p.bay}|${p.side}|${p.level}`, `P-${n}`); }
const skuAt = (loc) => { const p = place.get(loc); return nameAt.get(`${p.aisle}|${p.bay}|${p.side}|${p.level}`); };
/** A wave as one listed order: one line per distinct item and place (units of one item at one place are picked as one line). */
const listed = (w, name, atT = 0) => ({ id: `w${w.id}`, at: atT, skus: [...new Map(w.units.map((u) => [`${locOf(name, u)}|${keyOf(u)}`, skuAt(locOf(name, u))])).values()] });

out.strategies = [];
const perWave = {};
for (const name of Object.keys(strategies)) {
  const ref = (perWave[name] = timed(`reference walk, ${name}`, () => sample.map((w) => tourLength([...new Map(w.units.map((u) => [locOf(name, u), place.get(locOf(name, u))])).values()]))));
  const ops = { operations: 1, pickAreas: [{ ...AREA, setupTime: 0, dropTime: 0, pickTime: 0 }], orders: [{ area: 'picks', list: sample.map((w) => listed(w, name)) }], kpis: [{ name: 'Walk (m)', mean: 'picks.tourDistance' }, { name: 'Tours', count: 'picks.tours' }] };
  const run = timed(`model, ${name}`, () => O.runOperations(scenarioOf(50, 1.2, 1), ops, { seed: 1, duration: 3 * 86400 }));
  const k = Object.fromEntries(run.built.kpis.map((x) => [x.name, x.value(run.sim)]));
  out.strategies.push({ name, referenceWalk: r3(mean(ref)), modelWalk: r3(k['Walk (m)']), tours: k.Tours });
}
// Paired bootstrap (over waves) of the reference walk's difference between neighbours in the ranking.
const pairDiff = (a, b) => {
  let s = 99;
  const rnd = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648);
  const n = sample.length;
  const d = perWave[a].map((x, i) => x - perWave[b][i]);
  const boot = Array.from({ length: 400 }, () => mean(Array.from({ length: n }, () => d[Math.floor(rnd() * n)]))).sort((x, y) => x - y);
  return { a, b, meanDiff: r3(mean(d)), ci: [r3(boot[10]), r3(boot[389])] };
};
out.pairs = [pairDiff('class-based', 'hybrid'), pairDiff('hybrid', 'random'), pairDiff('random', 'dedicated'), pairDiff('dedicated', 'as recorded')];
const rank = (key) => [...out.strategies].sort((a, b) => a[key] - b[key]).map((s) => s.name);
out.ranking = { reference: rank('referenceWalk'), model: rank('modelWalk') };

// ---------------------------------------------------------------- calibration: one picker, never short of waves
// Cited defaults (docs/defaults.md): setup 180 s a tour, pick 12 s a line, drop 20 s, walk 1.2 m/s.
const HOURS = 24; // long enough that the count of lines is not coarse
const calWaves = sample.slice(0, 600); // more than one picker can do in HOURS at any setting tried
const unitsPerLine = calWaves.reduce((a, w) => a + w.units.length, 0) / calWaves.reduce((a, w) => a + listed(w, 'as recorded').skus.length, 0);
out.unitsPerModelLine = r3(unitsPerLine);
const site = {
  scenario: scenarioOf(1, 1.2, HOURS * 3600),
  operations: { operations: 1, pickAreas: [{ ...AREA, setupTime: 180, dropTime: 20, pickTime: 12 }], orders: [{ area: 'picks', list: calWaves.map((w) => listed(w, 'as recorded')) }], kpis: [{ name: 'Lines', count: 'picks.lines' }, { name: 'Tour (s)', mean: 'picks.tourTime' }, { name: 'Walk (m)', mean: 'picks.tourDistance' }] },
};
const [atDefaults] = O.sweepSite(site, [], [{}], { seeds: [1, 2, 3, 4, 5] });
const perHour = (lines) => (lines / HOURS) * unitsPerLine;
out.defaults = { unitsPerHour: r3(perHour(atDefaults.kpis.Lines.mean)), linesPerHour: r3(atDefaults.kpis.Lines.mean / HOURS), tourSeconds: r3(atDefaults.kpis['Tour (s)'].mean), walkM: r3(atDefaults.kpis['Walk (m)'].mean) };
// Share of operator-days that needed more than the defaults give, for each assumed end of the day.
out.aboveDefaults = Object.fromEntries([17, 18, 20].map((endH) => {
  const rs = days.map((d) => required(d, endH * 60)).filter((x) => x !== null);
  return [endH, r3(rs.filter((x) => x > out.defaults.unitsPerHour).length / rs.length)];
}));
const VARS = {
  setupTime: { name: 'setupTime', path: 'operations.pickAreas[id=picks].setupTime', min: 0, max: 900 },
  pickTime: { name: 'pickTime', path: 'operations.pickAreas[id=picks].pickTime', min: 1, max: 60 },
  speed: { name: 'speed', path: 'nodes[id=pickers].speed', min: 0.2, max: 3 },
};
const linesFor = (unitsPerH) => (unitsPerH / unitsPerLine) * HOURS;
out.calibration = [];
const cal = (label, v, unitsPerH) => {
  const r = timed(`calibrate ${label}`, () => O.calibrateSite(site, [VARS[v]], [{ kpi: 'Lines', observed: linesFor(unitsPerH) }], { budget: 75 }));
  const s = r.spread.variables[v];
  out.calibration.push({ label, variable: v, targetUnitsPerHour: r3(unitsPerH), value: r3(r.values[v]), spread: [r3(s.min), r3(s.max)], error: r3(r.targets[0].error), holdoutError: r3(r.targets[0].holdoutError), runs: r.evaluated * 3 });
};
// Recovery: the target is the model's own output at the defaults (other seeds); the setup time should come back near 180 s.
const [truth] = O.sweepSite(site, [], [{}], { seeds: [21, 22, 23] });
cal('recovery (truth 180 s)', 'setupTime', perHour(truth.kpis.Lines.mean));
const R = out.required[17];
for (const v of ['setupTime', 'pickTime', 'speed']) cal(`90th percentile, end 17:00`, v, R.p90);
cal('90th percentile, interval low', 'setupTime', R.p90ci[0]);
cal('90th percentile, interval high', 'setupTime', R.p90ci[1]);
cal('95th percentile, end 17:00', 'setupTime', R.p95);
cal('90th percentile, end 20:00', 'setupTime', out.required[20].p90);

// ---------------------------------------------------------------- driven by the fitted figures (a day)
// Orders from a rate profile by hour (Poisson within each hour) and the fitted lines per order: what an order
// stream can say. The real orders come in a few bulk releases, which only a list of orders can say.
const days0 = out.orders.days;
const profile = out.byHour.map((n, h) => [h, +(n / days0).toFixed(2)]);
profile.push([24, profile[0][1]]);
const lpoFit = out.fits.find((f) => f.label === 'Lines per order').best;
const fitted = {
  scenario: scenarioOf(7, 1.2, 86400),
  operations: { operations: 1, pickAreas: [{ ...AREA, setupTime: 180, dropTime: 20, pickTime: 12, batch: 4 }], orders: [{ rate: profile, lines: lpoFit, skus: { count: area.places, zipf: 1 }, area: 'picks' }], kpis: [{ name: 'Orders', count: 'orders.completed' }, { name: 'Cycle (s)', mean: 'orders.cycleTime' }, { name: 'Lines', count: 'picks.lines' }] },
};
const [day] = timed('fitted-demand day', () => O.sweepSite(fitted, [], [{}], { seeds: [1, 2, 3] }));
out.fittedDay = { orders: r3(day.kpis.Orders.mean), lines: r3(day.kpis.Lines.mean), cycleMin: r3(day.kpis['Cycle (s)'].mean / 60), observedOrdersPerDay: out.daily.mean, observedLinesPerDay: r3(co.length / out.orders.days) };

writeFileSync(outPath, JSON.stringify(out, null, 1));
console.error(`wrote ${outPath}`);
