// `openflow3d stock-scan` and the stock_scan MCP tool. Both run the built library (`npm run build`).
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { distFresh } from './helpers/dist.js';
import { runNode } from './helpers/spawn.js';
import { breathe } from './helpers/yielding.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
const mod = (m: string): Promise<Loose> => import(/* @vite-ignore */ m);
const { mkdtempSync, readFileSync, rmSync, writeFileSync } = await mod('node:fs');
const { tmpdir } = await mod('node:os');
const { join } = await mod('node:path');
const built = distFresh();
const { handlers: h, checkArguments } = built ? await mod(new URL('../bin/mcp-tools.mjs', import.meta.url).pathname) : { handlers: {} as Loose, checkArguments: null as Loose };
afterEach(breathe);

const path = (f: string) => new URL(`../${f}`, import.meta.url).pathname;
const site = path('examples/scenarios/goods-to-person.json');
const scan = path('examples/operations/stock-scan/goods-to-person-scan.csv');
const map = path('examples/operations/stock-scan/scan-map.json');
const dir = mkdtempSync(join(tmpdir(), 'of3d-stock-scan-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const cli = async (...args: string[]) => {
  const r = await runNode([path('bin/openflow3d.mjs'), ...args], { timeout: 110_000 });
  return { code: r.code ?? -1, out: r.out, err: r.err };
};

describe.skipIf(!built)('openflow3d stock-scan', () => {
  it('prints the accuracy, the places to look at and the rows not used; --json gives it all', async () => {
    const r = await cli('stock-scan', site, '--scan', scan, '--map', map);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/^Scan: 380 readings of 383 rows in aisle, 2026-12-07 05:10 to 05:25 UTC\nBook: the site's stock at 0 s of simulated time\n/);
    expect(r.out).toMatch(/\nLocation accuracy 98\.1% \(369 of 376 places counted agree\)\n/);
    expect(r.out).toMatch(/\nTo look at, most serious first:\n {2}1 +A01-02-02-1 +wrong item +book SKU-0273 × 1; scan SKU-0054 × 1\n/);
    expect(r.err).toMatch(/goods-to-person-scan\.csv:32: location "A01-25-01-1": bay 25 is not in aisle "aisle", whose bays are 1 to 24 \(left out\)/);
    const j = JSON.parse((await cli('stock-scan', site, '--scan', scan, '--map', map, '--json')).out);
    expect(j).toMatchObject({ book: { source: 'model', at: 0, seed: 7 }, readings: 380, places: 384, counts: { 'wrong-item': 2, match: 369, 'not-scanned': 5 }, accuracy: { locations: { correct: 369, counted: 376 } } });
    expect(j.exceptions).toHaveLength(10);
    expect(j.issues).toHaveLength(4);
    expect(j.locations).toBeUndefined();
    // --strict: rows not used are an error.
    expect((await cli('stock-scan', site, '--scan', scan, '--map', map, '--strict')).code).toBe(1);
  }, 220_000);

  it('runs the site from the scanned stock with --adopt, labelled, and writes it with -o', async () => {
    const out = join(dir, 'start.json');
    const r = await cli('stock-scan', site, '--scan', scan, '--map', map, '--adopt', '--duration', '1800', '-o', out);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/\nWhat-if: stock as scanned \(2026-12-07 05:25 UTC\), not the book stock: the same site from the scanned stock \(318 places as scanned, 7 as booked\), seed 7, 1800 s\n +KPI +From the book +From the scan\n +Lines picked \/ h /);
    // A tote the robot found gone is out of stock only in the run from the scan.
    expect(r.out).toMatch(/\n {2}from the scan: "release": no tote in or on its way to its aisles has SKU "SKU-0158"/);
    const start = JSON.parse(readFileSync(out, 'utf8'));
    expect(start.label).toMatch(/^What-if: stock as scanned/);
    expect(start.aisles.aisle).toHaveLength(325);
  }, 220_000);

  it('compares with a book export, and says what is missing or wrong', async () => {
    const book = join(dir, 'book.csv');
    writeFileSync(book, 'Location;Article;Qty\nA01-01-01-1;SKU-0138;1\nA01-99-01-1;X;1\n');
    const j = JSON.parse((await cli('stock-scan', site, '--scan', scan, '--map', map, '--book', book, '--json')).out);
    expect(j.book).toEqual({ source: book, entries: 1 });
    expect(j.issues.at(-1)).toEqual({ line: 3, message: 'location "A01-99-01-1": bay 99 is not in aisle "aisle", whose bays are 1 to 24', used: false, file: 'book' });
    expect((await cli('stock-scan', site, '--map', map)).err).toMatch(/give the scan export with --scan/);
    expect((await cli('stock-scan', site, '--scan', scan, '--map', map, '--duration', '60')).err).toMatch(/--duration sets the length of the runs of --adopt; give --adopt too/);
    expect((await cli('stock-scan', site, '--scan', scan, '--min-confidence', '2')).err).toMatch(/--min-confidence must be a number from 0 to 1, not "2"/);
    const bad = join(dir, 'bad-map.json');
    writeFileSync(bad, JSON.stringify({ location: { pattern: '{aisle}-{bay}' } }));
    expect((await cli('stock-scan', site, '--scan', scan, '--map', bad)).err).toMatch(/location\.pattern: it has no \{level\}/);
    expect((await cli('stock-scan', site, '--scan', scan, '--truck', 'x')).err).toMatch(/--truck does not apply to stock-scan/);
  }, 220_000);

  it('--now takes seconds or a clock time HH:MM[:SS], and says so for anything else', async () => {
    const at = async (now: string) => {
      const r = await cli('stock-scan', site, '--scan', scan, '--map', map, '--now', now, '--json');
      expect(r.code).toBe(0);
      return JSON.parse(r.out);
    };
    const clock = await at('0:01:30');
    expect(clock.book).toEqual({ source: 'model', at: 90, seed: 7 });
    expect(clock).toEqual(await at('90'));
    expect((await at('0:02')).book.at).toBe(120);
    for (const bad of ['six', '1:75', '1:30:99', '1:2', '-5', '90m'])
      expect((await cli('stock-scan', site, '--scan', scan, '--map', map, '--now', bad)).err, bad).toContain(`--now must be seconds (5400) or a clock time HH:MM or HH:MM:SS (1:30, 06:30:15), not "${bad}"`);
  }, 220_000);
});

describe.skipIf(!built)('stock_scan', () => {
  it('gives the counts, accuracy and the places to look at', async () => {
    const r = await h.stock_scan({ path: 'examples/scenarios/goods-to-person.json', scan: readFileSync(scan, 'utf8'), map: JSON.parse(readFileSync(map, 'utf8')), top: 3 });
    expect(r).toMatchObject({ book: { source: 'site', now: 0, seed: 7 }, readings: 380, aisles: ['aisle'], counts: { 'wrong-item': 2, 'low-confidence': 3 }, exceptionCount: 10, issueCount: 4, accuracy: { locations: { correct: 369, counted: 376, share: 0.981 } } });
    expect(r.exceptions.map((l: Loose) => l.location)).toEqual(['A01-02-02-1', 'A01-03-02-1', 'A01-11-03-1']);
    expect(r.exceptions[0].images).toEqual(['https://scans.example.invalid/pass-1207/A01-02-02-1.jpg']);
    expect(r.provenance).toMatchObject({ tool: 'stock_scan', scenarioHash: expect.stringMatching(/^[0-9a-f]{8}$/), seed: 7, duration: 0 });
    // A threshold over the map's: the reading scored 55 is trusted now.
    const lower = await h.stock_scan({ path: 'examples/scenarios/goods-to-person.json', scan: readFileSync(scan, 'utf8'), map: JSON.parse(readFileSync(map, 'utf8')), minConfidence: 0.5, top: 0 });
    expect([lower.counts['low-confidence'], lower.minConfidence, lower.exceptions]).toEqual([2, 0.5, []]);
  }, 60_000);

  it('checks its arguments', () => {
    const scenario = { version: 1, nodes: [{ type: 'sink', id: 'out' }] };
    expect(() => checkArguments('stock_scan', { scenario })).toThrow(/scan: required/);
    expect(() => checkArguments('stock_scan', { scenario, scan: 'x', minConfidence: 3 })).toThrow(/minConfidence: must be from 0 to 1/);
    expect(() => checkArguments('stock_scan', { scenario, scan: 'x', now: -1 })).toThrow(/now: must be 0 or more/);
  });
});
