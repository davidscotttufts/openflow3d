// `openflow3d stock-scan`: an inventory scan export (scanning robot, drone,
// RFID portal or handheld count; CSV or JSON with a mapping file) against the
// book stock of a site, place by place (docs/stock-scan.md). Called from
// bin/openflow3d.mjs, which checks the flags.
import { readFileSync, writeFileSync } from 'node:fs';
import { Simulation } from '../dist/core/index.js';
import { clockSeconds } from '../dist/delivery/round.js';
import { buildOperations, runOperations } from '../dist/operations/build.js';
import { adoptScan, bookStock, readBookStock, readStockScan, reconcileStock, validateScanMap } from '../dist/operations/stock-scan.js';
import { validateOperations } from '../dist/operations/validate.js';

const pct = (x) => (x === null ? '–' : `${(100 * x).toFixed(1)}%`);
const NAMES = {
  'wrong-item': 'wrong item',
  'empty-but-booked': 'empty, but booked',
  missing: 'missing',
  'occupied-but-empty': 'occupied, booked empty',
  unexpected: 'unexpected',
  'quantity-mismatch': 'quantity differs',
  'low-confidence': 'count again',
  match: 'matches',
  'not-scanned': 'not scanned',
};

/**
 * --now: seconds of simulated time (5400), or a clock time "HH:MM" or "HH:MM:SS" (1:30, 06:30:15),
 * read by the delivery rounds' clock parser (up to 168:00). Default 0.
 * @param {string | undefined} v
 * @param {(k: string) => number | undefined} num
 * @param {(msg: string) => never} fail
 */
export function nowFlag(v, num, fail) {
  if (v === undefined) return 0;
  const s = String(v).trim();
  const wrong = `--now must be seconds (5400) or a clock time HH:MM or HH:MM:SS (1:30, 06:30:15), not "${String(v).slice(0, 50)}"`;
  if (s.includes(':')) {
    try {
      return clockSeconds(s);
    } catch {
      return fail(wrong);
    }
  }
  // Seconds: as every number flag reads them (the same check as bin/openflow3d.mjs's DECIMAL), else the clear message.
  if (!/^[+]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/.test(String(v))) return fail(wrong);
  return num('now') ?? 0;
}

/**
 * @param {object} o
 * @param {Record<string, any>} o.flags   the parsed flags
 * @param {string[]} o.files              the file arguments
 * @param {(file: string) => any} o.read  read a JSON file or fail
 * @param {(msg: string) => never} o.fail print and exit 1
 * @param {(k: string) => number | undefined} o.num a checked number flag
 * @param {(code: number) => void} o.exit exit once the output is written
 */
export function stockScan({ flags, files, read, fail, num, exit }) {
  const text = (f) => {
    try {
      return readFileSync(f, 'utf8');
    } catch (e) {
      return fail(`${f}: ${e.message}`);
    }
  };
  const spec = read(files[0]);
  const ops = flags.operations === undefined ? { operations: 1 } : read(flags.operations);
  const wrong = validateOperations(ops, spec);
  if (wrong.length) fail(wrong.map((i) => `${i.path}: ${i.message}`).join('\n'));
  const map = flags.map === undefined ? {} : read(flags.map);
  const problems = validateScanMap(map);
  if (problems.length) fail(`${flags.map}: ${problems.length === 1 ? problems[0] : `\n  ${problems.join('\n  ')}`}`);
  let min;
  if (flags['min-confidence'] !== undefined) {
    min = Number(flags['min-confidence']);
    if (!/^(0(\.\d+)?|1(\.0*)?|\.\d+)$/.test(flags['min-confidence'])) fail(`--min-confidence must be a number from 0 to 1, not "${flags['min-confidence']}"`);
  }
  const seed = num('seed');
  const now = nowFlag(flags.now, num, fail);
  if (flags.duration !== undefined && !flags.adopt) fail('--duration sets the length of the runs of --adopt; give --adopt too');
  if (flags.out !== undefined && !flags.adopt) fail('-o writes the start stock of --adopt; give --adopt too');
  // The book: the site's stock at --now, or a warehouse system's export.
  const sim = new Simulation({ seed: seed ?? spec.seed, dt: spec.dt, streams: spec.streams });
  const site = buildOperations(sim, spec, ops);
  if (now > 0) sim.run(now);
  const model = bookStock(site);
  if (!model.aisles.length) fail(`${files[0]}: the scenario has no storage aisle for a scan to read`);
  const book = flags.book === undefined ? model : readBookStock(text(flags.book), model.aisles, map);
  const scan = readStockScan(text(flags.scan), model.aisles, map);
  const r = reconcileStock(book, scan, min === undefined ? {} : { minConfidence: min });
  let adopted;
  let runs;
  if (flags.adopt) {
    adopted = adoptScan(r);
    const duration = num('duration');
    const opts = { ...(seed !== undefined && { seed }), ...(duration !== undefined && { duration }) };
    const kpis = (x) => Object.fromEntries(x.built.kpis.map((k) => [k.name, k.value(x.sim)]));
    const asBooked = runOperations(spec, ops, opts);
    const asScanned = runOperations(spec, ops, { ...opts, startStock: adopted.start });
    runs = { label: adopted.start.label, seed: asBooked.sim.seed, duration: asBooked.sim.time, book: kpis(asBooked), scan: kpis(asScanned), warnings: asScanned.sim.warnings.filter((w) => !asBooked.sim.warnings.includes(w)) };
    if (flags.out !== undefined) writeFileSync(flags.out, `${JSON.stringify(adopted.start, null, 2)}\n`);
  }
  const bookIssues = book.issues.map((i) => ({ ...i, file: 'book' }));
  const issues = [...r.issues.map((i) => ({ ...i, file: 'scan' })), ...bookIssues];
  const refuse = flags.strict && issues.length > 0;
  if (flags.json) {
    const { locations, ...rest } = r;
    console.log(
      JSON.stringify(
        {
          book: flags.book === undefined ? { source: 'model', at: now, seed: sim.seed } : { source: flags.book, entries: book.entries.length },
          ...rest,
          issues,
          places: locations.length,
          ...(adopted && { adopted: { label: adopted.start.label, fromScan: adopted.fromScan, fromBook: adopted.fromBook, dropped: adopted.dropped, written: flags.out ?? null }, runs }),
        },
        null,
        2,
      ),
    );
    if (refuse) exit(1);
    return;
  }
  const a = r.accuracy;
  const when = r.from ? `, ${r.from.slice(0, 16).replace('T', ' ')} to ${r.to.slice(11, 16)} UTC` : '';
  console.log(`Scan: ${r.readings} readings of ${scan.rows} rows in ${r.aisles.map((x) => x.id).join(', ') || 'no aisle'}${when}`);
  console.log(`Book: ${flags.book === undefined ? `the site's stock at ${now} s of simulated time` : flags.book}${r.notScanned.length ? `; not in the scan: ${r.notScanned.join(', ')}` : ''}`);
  console.log(`Location accuracy ${pct(a.locations.share)} (${a.locations.correct} of ${a.locations.counted} places counted agree)`);
  console.log(`Item accuracy     ${pct(a.items.share)} (${a.items.correct} of ${a.items.counted} items agree in total)`);
  console.log(`Unit accuracy     ${pct(a.units.share)} (${+a.units.off.toFixed(3)} units off, of ${+a.units.book.toFixed(3)} booked)`);
  console.log(`Places: ${Object.entries(r.counts).filter(([, n]) => n).map(([s, n]) => `${n} ${NAMES[s]}`).join(', ')}${r.minConfidence ? `; readings under ${r.minConfidence} confidence are counted again` : ''}`);
  if (r.exceptions.length) {
    console.log('To look at, most serious first:');
    const rows = r.exceptions.map((l, i) => [String(i + 1), l.location, NAMES[l.status], l.text]);
    const w = [0, 1, 2].map((c) => Math.max(...rows.map((x) => x[c].length)));
    for (const x of rows) console.log(`  ${x.map((c, i) => (i < 3 ? c.padEnd(w[i]) : c)).join('  ')}`);
  } else console.log('Every place counted agrees with the book.');
  if (scan.ignored.length) console.log(`Not read from ${flags.scan}: ${scan.ignored.join(', ')}`);
  for (const i of issues) console.error(`⚠ ${i.file === 'book' ? flags.book : flags.scan}:${i.line}: ${i.message}${i.used ? '' : ' (left out)'}`);
  if (runs) {
    console.log(`\n${runs.label}: the same site from the scanned stock (${adopted.fromScan} places as scanned, ${adopted.fromBook} as booked), seed ${runs.seed}, ${runs.duration} s`);
    const names = Object.keys(runs.book);
    const w = Math.max(4, ...names.map((n) => n.length));
    console.log(`  ${'KPI'.padEnd(w)}  ${'From the book'.padStart(14)}  ${'From the scan'.padStart(14)}`);
    const f = (v) => (Number.isInteger(v) ? String(v) : v.toFixed(3));
    for (const n of names) console.log(`  ${n.padEnd(w)}  ${f(runs.book[n]).padStart(14)}  ${f(runs.scan[n]).padStart(14)}`);
    for (const x of runs.warnings) console.log(`  from the scan: ${x}`);
    if (flags.out !== undefined) console.log(`Start stock → ${flags.out} (the option startStock of runOperations)`);
  }
  if (refuse) {
    console.error(`--strict: ${issues.length} rows to look at`);
    exit(1);
  }
}
