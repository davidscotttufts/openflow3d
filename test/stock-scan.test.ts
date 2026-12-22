// Stock positions from inventory scan exports against the book (openflow3d/operations, stock-scan.ts).
import { describe, expect, it } from 'vitest';
import { StorageAisle } from '../src/core/index.js';
import {
  SCAN_STATUSES,
  type ScanAisle,
  type ScanMap,
  type StockBook,
  adoptScan,
  bookStock,
  checkStockScan,
  operationsTimeline,
  readBookStock,
  readStockScan,
  reconcileStock,
  runOperations,
  stockState,
  validateScanMap,
} from '../src/operations/index.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
const { readFileSync } = await ((m: string) => import(m) as Promise<Loose>)('node:fs');

// Slots: ((level * 2 + side) * bays + bay) * depth + deep, side 0 left, 1 right.
const A: ScanAisle = { id: 'a1', levels: 2, bays: 3, depth: 1 };
const B: ScanAisle = { id: 'b2', levels: 1, bays: 2, depth: 2 };
const aisles = [A, B];
const statusOf = (r: Loose, location: string) => r.locations.find((l: Loose) => l.location === location)?.status;

/** A book with one place of each kind in a1, from a warehouse system's export (usual column names). */
const BOOK = `Bin,Item,On hand
a1-1-1-1,X,1
a1-2-1-1,X,1
a1-2-1-1,Y,1
a1-3-1-1,Z,1
a1-1-1-2,P,1
a1-2-1-2,P,5
a1-3-1-2,R,1
a1-2-2-1,T,1
a1-1-2-2,U,1
`;
/** The scan: one place each of match, missing, unexpected, wrong item, quantity, empty but booked, occupied but empty, low confidence, empty match; a1-1-2-2 and the rest not read. */
const SCAN = `location,sku,qty,confidence
a1-1-1-1,X,1,0.99
a1-2-1-1,X,1,0.99
a1-3-1-1,Z,1,0.99
a1-3-1-1,W,1,0.99
a1-1-1-2,Q,1,0.99
a1-2-1-2,P,3,0.99
a1-3-1-2,EMPTY,,0.99
a1-1-2-1,S,1,0.99
a1-2-2-1,T,1,0.5
a1-3-2-1,,,0.99
`;
const MAP: ScanMap = { minConfidence: 0.8 };

describe('readStockScan', () => {
  it('reads a CSV through its map: columns, semicolons, day-first local times, a 0-100 score, images as text', () => {
    const csv = ['Bin code;Article;Count;Pallet;Seen (local);Score;Photo;Operator', 'A01/02/01/R;SKU-1;2;P-7;07.12.2026 06:10:02;93;https://img.example.invalid/1.jpg;someone', 'A01/01/01/L;EMPTY;;;07.12.2026 06:11;97,5;;'].join('\n');
    const map: ScanMap = {
      fields: { location: 'Bin code', sku: 'Article', quantity: 'Count', lpn: 'Pallet', time: 'Seen (local)', confidence: 'Score', image: 'Photo' },
      location: { pattern: '{aisle}/{bay:2}/{level:2}/{side}', aisles: { A01: 'a1' } },
      dates: { dayFirst: true, zone: 'Europe/Paris' },
    };
    const s = readStockScan(csv, aisles, map);
    expect(s.issues).toEqual([]);
    expect(s.ignored).toEqual(['Operator']);
    expect(s.readings[0]).toEqual({ line: 2, location: 'A01/02/01/R', aisle: 'a1', slot: 4, sku: 'SKU-1', quantity: 2, lpn: 'P-7', time: '2026-12-07T05:10:02.000Z', confidence: 0.93, image: 'https://img.example.invalid/1.jpg' });
    expect(s.readings[1]).toMatchObject({ slot: 0, quantity: 0, confidence: 0.975, time: '2026-12-07T05:11:00.000Z' });
    expect(s.readings[1]!.sku).toBeUndefined();
    expect(s).toMatchObject({ from: '2026-12-07T05:10:02.000Z', to: '2026-12-07T05:11:00.000Z', rows: 2 });
  });

  it('reads JSON: the list by its path, fields by dotted paths or their usual names', () => {
    const json = JSON.stringify({ pass: { id: 9, readings: [{ where: { bin: 'b2-2-1-4' }, Item: 'K', QTY: 1, EPC: 'E1', ts: '2026-07-01T10:00:00' }, { where: { bin: 'b2-1-1-1' }, Item: 'J', QTY: '2', ts: 1782900000 }, 'junk'] } });
    const s = readStockScan(json, aisles, { records: 'pass.readings', fields: { location: 'where.bin', time: 'ts' }, dates: { zone: '+02:00' } });
    // Position 4 of a two-deep aisle is right, back: ((0 * 2 + 1) * 2 + 1) * 2 + 1.
    expect(s.readings.map((r) => [r.aisle, r.slot, r.sku, r.quantity, r.lpn, r.time])).toEqual([
      ['b2', 7, 'K', 1, 'E1', '2026-07-01T08:00:00.000Z'],
      ['b2', 0, 'J', 2, undefined, '2026-07-01T10:00:00.000Z'],
    ]);
    expect(s.issues).toEqual([{ line: 3, message: 'record 3 is "junk", not an object', used: false }]);
    // The only list is found by itself; a field the map names that no record has is an error.
    expect(readStockScan(JSON.stringify({ rows: [{ location: 'a1-1-1-1' }] }), aisles).readings).toHaveLength(1);
    expect(() => readStockScan(JSON.stringify({ a: [], b: [] }), aisles)).toThrow(/say where the readings are \(records: "a" or "b"\)/);
    expect(() => readStockScan('[{"location":"a1-1-1-1"}]', aisles, { fields: { sku: 'Artikel' } })).toThrow(/no record has "Artikel" \(fields\.sku\)/);
    expect(() => readStockScan('[{"x":1}]', aisles)).toThrow(/no location field/);
    expect(() => readStockScan('{"a": [', aisles)).toThrow(/not valid JSON/);
  });

  it('leaves out rows it cannot place, saying why, and never guesses', () => {
    const csv = ['location,sku', 'a1-4-1-1,X', 'a1-1-3-1,X', 'a1-1-1-3,X', 'a9-1-1-1,X', 'a1/1/1/1,X', ',X', 'b2-1-1-5,X', 'a1-1-1-1,X'].join('\n');
    const s = readStockScan(csv, aisles);
    expect(s.readings.map((r) => r.line)).toEqual([9]);
    expect(s.issues.map((i) => [i.line, i.message, i.used])).toEqual([
      [2, 'location "a1-4-1-1": bay 4 is not in aisle "a1", whose bays are 1 to 3', false],
      [3, 'location "a1-1-3-1": level 3 is not in aisle "a1", whose levels are 1 to 2', false],
      [4, 'location "a1-1-1-3": position 3 is not one of 1 to 2 (left, right)', false],
      [5, 'location "a9-1-1-1": there is no aisle "a9" (aisles: a1, b2; name their codes in location.aisles)', false],
      [6, 'location "a1/1/1/1" doesn\'t fit the pattern {aisle}-{bay}-{level}-{position}', false],
      [7, 'has no location', false],
      [8, 'location "b2-1-1-5": position 5 is not one of 1 to 4 (left-front, left-back, right-front, right-back)', false],
    ]);
    const m = (location: ScanMap['location'], code: string) => readStockScan(`location\n${code}`, aisles, { location }).issues[0]?.message;
    expect(m({ aisles: { A1: 'nope' } }, 'A1-1-1-1')).toMatch(/the map says aisle "A1" is "nope", which is not a storage aisle of the site/);
    expect(m({ positions: ['left-back', 'right'] }, 'a1-1-1-1')).toMatch(/position 1 is left-back, but aisle "a1" is one place deep/);
    expect(m({ pattern: '{aisle}-{bay}-{level}-{side}' }, 'b2-1-1-L')).toMatch(/aisle "b2" is two places deep; the pattern needs \{deep\}/);
    expect(m({ pattern: '{aisle}-{bay}-{level}-{side}{deep}'.replace('}{', '}.{') }, 'b2-1-1-X.1')).toMatch(/side "X" is not one of L, LEFT, R, RIGHT/);
    expect(m({ pattern: '{aisle}-{bay}-{level}-{side}.{deep}' }, 'b2-1-1-R.3')).toMatch(/deep 3 is not in aisle "b2", whose places are 1 to 2 deep/);
    expect(readStockScan('location\nb2-2-1-R.2', aisles, { location: { pattern: '{aisle}-{bay}-{level}-{side}.{deep}' } }).readings[0]!.slot).toBe(7);
    // Numbered from 0, and positions in another order.
    expect(readStockScan('location\na1-0-1-0', aisles, { location: { first: { bay: 0, level: 0, position: 0 }, positions: ['right', 'left'] } }).readings[0]!.slot).toBe(3 * 3 + 0);
  });

  it('reads times as the map says, and says what is wrong with one', () => {
    const t = (time: string, dates?: ScanMap['dates']) => {
      const s = readStockScan(`location,time\na1-1-1-1,${time}`, aisles, dates && { dates });
      return s.readings[0]!.time ?? s.issues[0]!.message;
    };
    expect(t('03/04/2026 08:00')).toBe('2026-03-04T08:00:00.000Z');
    expect(t('03/04/2026 08:00', { dayFirst: true })).toBe('2026-04-03T08:00:00.000Z');
    expect(t('21/12/2026 08:00')).toMatch(/has month 21; if the day comes first, set dates.dayFirst in the map/);
    expect(t('12/21/2026 08:00', { dayFirst: true })).toMatch(/has month 21; if the month comes first, leave out dates.dayFirst/);
    // Summer and winter time in one zone; an offset written with the time wins over the map's zone.
    expect(t('2026-07-01 12:00', { zone: 'Europe/Paris' })).toBe('2026-07-01T10:00:00.000Z');
    expect(t('2026-12-01 12:00', { zone: 'Europe/Paris' })).toBe('2026-12-01T11:00:00.000Z');
    expect(t('2026-12-01T12:00:00-05:00', { zone: 'Europe/Paris' })).toBe('2026-12-01T17:00:00.000Z');
    expect(t('1765098000')).toBe('2025-12-07T09:00:00.000Z');
    expect(t('1765098000000')).toBe('2025-12-07T09:00:00.000Z');
    expect(t('14:05')).toMatch(/time "14:05" has no date; the reading is used without its time/);
    expect(t('yesterday')).toMatch(/time "yesterday" is not a time this can read/);
  });

  it('counts only the latest pass over a place, a pallet once, and says where a pallet is read twice', () => {
    const csv = ['location,sku,lpn,time', 'a1-1-1-1,X,P1,2026-01-01 08:00', 'a1-1-1-1,Y,P2,2026-01-01 09:00', 'a1-1-1-1,Y,P2,2026-01-01 09:00', 'a1-2-1-1,Z,P1,2026-01-01 09:01', 'a1-2-1-1,Z2,P3,2026-01-01 08:58'].join('\n');
    const s = readStockScan(csv, aisles);
    expect(s.readings.map((r) => r.line)).toEqual([3, 5, 6]);
    expect(s.issues).toEqual([
      { line: 2, message: 'an earlier pass over a1-1-1-1: the reading of 2026-01-01T09:00:00.000Z (line 3) counts', used: false },
      { line: 4, message: 'pallet P2 in a1-1-1-1 is already read on line 3; it counts once', used: false },
    ]);
    // The pallet P1 of the dropped earlier pass isn't "also read" anywhere; within `rescan` both readings count.
    expect(readStockScan(csv, aisles, { rescan: 3600 }).issues.map((i) => i.message)).toEqual(['pallet P2 in a1-1-1-1 is already read on line 3; it counts once', 'pallet P1 is also read in a1-1-1-1 (line 2)']);
  });

  it('checks the map, naming every problem', () => {
    expect(validateScanMap({})).toEqual([]);
    expect(validateScanMap(JSON.parse(readFileSync('examples/operations/stock-scan/scan-map.json', 'utf8')))).toEqual([]);
    const p = validateScanMap({
      scanMap: 2,
      colums: {},
      format: 'xml',
      fields: { location: '', quantity: 3, weight: 'w' },
      location: { pattern: '{aisle}-{bay}-{row}', first: { bay: -1 }, positions: ['up'], sides: { L: 'west' }, aisles: { A: 1 } },
      dates: { dayFirst: 'yes', zone: 'Mars/Olympus' },
      minConfidence: 80,
      empty: 'EMPTY',
      coverage: 'all',
      rescan: -1,
      book: { fields: { image: 'x' } },
    });
    expect(p).toEqual([
      'colums: not a scan map key (keys: scanMap, $schema, name, description, format, records, fields, location, dates, minConfidence, empty, noRead, coverage, rescan, book)',
      'scanMap: must be 1, not 2',
      'format: must be "csv" or "json", not "xml"',
      'fields.location: must be the name of a column or field, not ""',
      'fields.quantity: must be the name of a column or field, not 3',
      'fields.weight: not a field (fields: location, sku, quantity, lpn, time, confidence, image)',
      'location.pattern: {row} is not a part of a location (parts: {aisle}, {bay}, {level}, {position}, {side}, {deep})',
      'location.aisles.A: must be an aisle id, not 1',
      'location.first.bay: must be a whole number, 0 or more, not -1',
      'location.positions[0]: must be one of left, right, left-front, left-back, right-front, right-back, not "up"',
      'location.sides.L: must be "left" or "right", not "west"',
      'dates.dayFirst: must be true or false, not "yes"',
      'dates.zone: "Mars/Olympus" is not a time zone (write +01:00, Z or a name such as Europe/Paris)',
      'minConfidence: must be a number from 0 to 1, not 80',
      'empty: must be a list of text, not "EMPTY"',
      'coverage: must be "listed" or "aisles", not "all"',
      'rescan: must be a number of seconds, 0 or more, not -1',
      'book.fields.image: not a field (fields: location, sku, quantity, lpn)',
    ]);
    const pattern = (x: string) => validateScanMap({ location: { pattern: x } })[0];
    expect(pattern('{aisle}-{bay}-{position}')).toMatch(/it has no \{level\}/);
    expect(pattern('{aisle}-{bay}-{level}')).toMatch(/give \{position\}, or \{side\}/);
    expect(pattern('{aisle}-{bay}-{level}-{position}-{side}')).toMatch(/not both or neither/);
    expect(pattern('{aisle}{bay}-{level}-{position}')).toMatch(/put something between two parts/);
    expect(pattern('{aisle}-{bay:x}-{level}-{position}')).toMatch(/the width after ":" must be a whole number/);
    expect(() => readStockScan('location\n', aisles, { coverage: 'all' } as Loose)).toThrow(/readStockScan: the scan map has problems:\n {2}coverage: must be "listed" or "aisles"/);
  });
});

describe('reconcileStock', () => {
  const book = readBookStock(BOOK, aisles);
  const r = reconcileStock(book, readStockScan(SCAN, aisles, MAP));

  it('puts every place of the aisles read in one class', () => {
    expect(book.issues).toEqual([]);
    expect(r.aisles.map((a) => a.id)).toEqual(['a1']);
    expect(r.notScanned).toEqual(['b2']);
    expect(r.locations).toHaveLength(12);
    const want: Record<string, string> = {
      'a1-1-1-1': 'match',
      'a1-2-1-1': 'missing',
      'a1-3-1-1': 'unexpected',
      'a1-1-1-2': 'wrong-item',
      'a1-2-1-2': 'quantity-mismatch',
      'a1-3-1-2': 'empty-but-booked',
      'a1-1-2-1': 'occupied-but-empty',
      'a1-2-2-1': 'low-confidence',
      'a1-3-2-1': 'match',
      'a1-1-2-2': 'not-scanned',
    };
    for (const [code, status] of Object.entries(want)) expect([code, statusOf(r, code)]).toEqual([code, status]);
    expect(r.counts).toEqual({ 'wrong-item': 1, 'empty-but-booked': 1, missing: 1, 'occupied-but-empty': 1, unexpected: 1, 'quantity-mismatch': 1, 'low-confidence': 1, match: 2, 'not-scanned': 3 });
    expect(Object.keys(r.counts)).toEqual([...SCAN_STATUSES]);
    // Places no reading names get a code from the pattern.
    expect(r.locations.filter((l) => l.status === 'not-scanned').map((l) => l.location)).toEqual(['a1-1-2-2', 'a1-2-2-2', 'a1-3-2-2']);
    const q = r.locations.find((l) => l.location === 'a1-2-1-2')!;
    expect(q).toMatchObject({ aisle: 'a1', slot: 4, level: 0, bay: 1, side: 'right', deep: 0, book: 5, scan: 3, off: 2, text: 'book P × 5; scan P × 3', lines: [7] });
    expect(r.locations.find((l) => l.location === 'a1-2-2-1')!.text).toBe('book T × 1; scan T × 1 (confidence 0.5, under 0.8)');
  });

  it('works out accuracy as written in docs/stock-scan.md', () => {
    // Counted: 8 places (not the 3 not scanned, nor the one to count again), 2 of them right.
    // Items there: X, Y, Z, W, P, Q, R, S; X (2 and 2) and Z (1 and 1) agree in total.
    // Units: 11 booked there; off 1 (Y) + 1 (W) + 2 (P, Q) + 2 (P) + 1 (R) + 1 (S) = 8.
    expect(r.accuracy).toEqual({ locations: { correct: 2, counted: 8, share: 0.25 }, items: { correct: 2, counted: 8, share: 0.25 }, units: { book: 11, off: 8, share: 3 / 11 } });
    // A book that agrees everywhere it was counted is 100% on each.
    const same = reconcileStock(book, readStockScan(BOOK.replace('On hand', 'qty'), aisles));
    expect(same.accuracy).toEqual({ locations: { correct: 8, counted: 8, share: 1 }, items: { correct: 7, counted: 7, share: 1 }, units: { book: 13, off: 0, share: 1 } });
    // An item in the wrong place is wrong by location, right by item.
    const moved = reconcileStock(readBookStock('location,sku\na1-1-1-1,X', aisles), readStockScan('location,sku\na1-1-1-1,\na1-2-1-1,X', aisles));
    expect(moved.accuracy.locations).toEqual({ correct: 0, counted: 2, share: 0 });
    expect(moved.accuracy.items).toEqual({ correct: 1, counted: 1, share: 1 });
    expect(moved.accuracy.units).toEqual({ book: 1, off: 2, share: 0 });
    const none = reconcileStock(book, readStockScan('location,sku,confidence\na1-1-1-1,X,0.1', aisles, MAP));
    expect(none.accuracy.locations.share).toBeNull();
  });

  it('lists the exceptions most serious first, then by units off', () => {
    expect(r.exceptions.map((l) => [l.status, l.location])).toEqual([
      ['wrong-item', 'a1-1-1-2'],
      ['empty-but-booked', 'a1-3-1-2'],
      ['missing', 'a1-2-1-1'],
      ['occupied-but-empty', 'a1-1-2-1'],
      ['unexpected', 'a1-3-1-1'],
      ['quantity-mismatch', 'a1-2-1-2'],
      ['low-confidence', 'a1-2-2-1'],
    ]);
    const two = reconcileStock(readBookStock('location,sku,qty\na1-1-1-1,X,1\na1-2-1-1,X,4', aisles), readStockScan('location,sku,qty\na1-1-1-1,Y,1\na1-2-1-1,Y,4', aisles));
    expect(two.exceptions.map((l) => [l.location, l.off])).toEqual([['a1-2-1-1', 8], ['a1-1-1-1', 2]]);
  });

  it('takes a threshold, unread labels and whole-aisle coverage', () => {
    const scan = readStockScan(SCAN, aisles, MAP);
    expect(statusOf(reconcileStock(book, scan, { minConfidence: 0.4 }), 'a1-2-2-1')).toBe('match');
    expect(statusOf(reconcileStock(book, readStockScan('location,sku\na1-1-1-1,noread', aisles)), 'a1-1-1-1')).toBe('low-confidence');
    expect(statusOf(reconcileStock(book, readStockScan('location,sku\na1-1-1-1,??', aisles, { noRead: ['??'] })), 'a1-1-1-1')).toBe('low-confidence');
    // Every place of a1 was scanned: one with no reading was seen empty.
    const whole = reconcileStock(book, readStockScan(SCAN, aisles, { ...MAP, coverage: 'aisles' }));
    expect(statusOf(whole, 'a1-1-2-2')).toBe('empty-but-booked');
    expect(whole.counts['not-scanned']).toBe(0);
    expect(whole.counts.match).toBe(4);
    expect(() => reconcileStock(book, scan, { minConfidence: 2 })).toThrow(/minConfidence must be a number from 0 to 1/);
    expect(() => reconcileStock(book, { ...scan })).toThrow(/scan must be a StockScan, as readStockScan gives it/);
    expect(() => reconcileStock({ ...book, aisles: [B] }, scan)).toThrow(/the scan has aisle "a1", which the book doesn't/);
  });

  it('flags pallet numbers that differ, without changing the status', () => {
    const x = reconcileStock(readBookStock('location,sku,lpn\na1-1-1-1,X,P1', aisles), readStockScan('location,sku,lpn\na1-1-1-1,X,P9', aisles));
    expect(x.locations[0]).toMatchObject({ status: 'match', lpnDiffers: true, items: [{ sku: 'X', book: 1, scan: 1, bookLpns: ['P1'], scanLpns: ['P9'] }] });
  });
});

describe('the book of a simulated site', () => {
  const site: Loose = { version: 1, seed: 3, duration: 600, nodes: [{ type: 'aisle', id: 'a1', position: [0, 0, 0], levels: 2, bays: 3, output: 'out', fill: { count: 7, skus: 3 } }, { type: 'sink', id: 'out' }] };
  const built = operationsTimeline(site, { operations: 1 }).context;

  it('is every load in a place, by its item', () => {
    const b = bookStock(built);
    expect(b.aisles).toEqual([A]);
    expect(b.entries).toHaveLength(7);
    const aisle = built.nodes.get('a1') as StorageAisle;
    for (const e of b.entries) expect(aisle.slots[e.slot]!.data.sku).toBe(e.sku);
    expect(new Set(b.entries.map((e) => e.sku))).toEqual(new Set(['SKU-0001', 'SKU-0002', 'SKU-0003']));
  });

  it('checks a scan in one call, against the site or a book export', () => {
    const b = bookStock(built);
    const csv = `location,sku\n${b.entries.map((e) => `a1-${(e.slot % 3) + 1}-${Math.floor(e.slot / 6) + 1}-${(Math.floor(e.slot / 3) % 2) + 1},${e.sku}`).join('\n')}`;
    const r = checkStockScan(built, csv);
    expect(r.counts.match).toBe(7);
    expect(r.exceptions).toEqual([]);
    const other = checkStockScan(built, csv, { book: 'location,sku\na1-1-1-1,NOPE\nzz-1-1-1,X' });
    expect(other.issues).toEqual([{ line: 3, message: 'book: location "zz-1-1-1": there is no aisle "zz" (aisles: a1; name their codes in location.aisles)', used: false }]);
    expect(other.counts.match).toBeLessThan(7);
  });
});

describe('adoptScan and startStock', () => {
  const site: Loose = {
    version: 1,
    seed: 5,
    duration: 900,
    nodes: [
      { type: 'aisle', id: 'a1', position: [0, 0, 0], levels: 2, bays: 3, output: 'out', fill: { count: 6, skus: 3, load: { kind: 'tote', length: 0.6, width: 0.4, height: 0.3, data: { owner: 'x' } } } },
      { type: 'aisle', id: 'a2', position: [0, 0, 6], levels: 2, bays: 3, output: 'out', fill: { count: 4, skus: 2 } },
      { type: 'sink', id: 'out' },
    ],
  };
  const map: ScanMap = { minConfidence: 0.8 };
  const scan = 'location,sku,qty,confidence\na1-1-1-1,K,1,1\na1-2-1-1,L,3,1\na1-2-1-1,M,1,1\na1-3-1-1,N,1,0.2\n';

  it('starts from the scan where it can be trusted, from the book elsewhere, and says so', () => {
    const built = operationsTimeline(site, { operations: 1 }).context;
    const r = checkStockScan(built, scan, { map });
    const ad = adoptScan(r);
    const before = bookStock(built).entries.filter((e) => e.aisle === 'a1');
    const untouched = before.filter((e) => e.slot > 2 || e.slot === 2);
    expect(ad.fromScan).toBe(2);
    expect(ad.fromBook).toBe(untouched.length);
    expect(ad.dropped).toEqual([{ location: 'a1-2-1-1', skus: ['M'] }]);
    expect(ad.start.label).toBe('What-if: stock as scanned, not the book stock');
    expect(adoptScan(r, { label: 'Scan of Monday' }).start.label).toBe('Scan of Monday');
    expect(Object.keys(ad.start.aisles)).toEqual(['a1']);
    expect(ad.start.aisles.a1!.slice(0, 2)).toEqual([{ slot: 0, sku: 'K' }, { slot: 1, sku: 'L', quantity: 3 }]);

    const run = operationsTimeline(site, { operations: 1 }, { startStock: ad.start }).context;
    expect(run.startStock).toEqual({ label: ad.start.label, aisles: ['a1'], loads: 2 + untouched.length });
    const now = bookStock(run);
    const a1 = now.entries.filter((e) => e.aisle === 'a1');
    expect(a1.map((e) => [e.slot, e.sku, e.quantity])).toEqual([[0, 'K', 1], [1, 'L', 3], ...untouched.map((e) => [e.slot, e.sku, 1])]);
    // The loads are the aisle's own kind and size, with its data.
    const l = (run.nodes.get('a1') as StorageAisle).slots[1]!;
    expect([l.kind, l.length, l.data.owner, l.data.quantity]).toEqual(['tote', 0.6, 'x', 3]);
    // Other aisles keep their fill; a run without startStock is as before.
    expect(stockState(run).aisles[1]!.stored).toBe(4);
    expect(built.startStock).toBeUndefined();
    expect(bookStock(operationsTimeline(site, { operations: 1 }).context)).toEqual(bookStock(built));
  });

  it('runs from it: orders for an item the scan didn\'t find wait', () => {
    const s: Loose = {
      ...site,
      nodes: [{ ...site.nodes[0], output: 'line', fill: { count: 6, skus: 2 } }, { type: 'track', id: 'line', path: { start: [-1.2, 0.8, 0], heading: 180, segments: [{ straight: 6 }] }, exits: ['desk'] }, { type: 'station', id: 'desk', position: [-7.2, 0.8, 0], processTime: 5, output: 'out' }, { type: 'sink', id: 'out' }],
      demand: [{ type: 'orders', rate: 60, skus: { count: 2 }, release: { from: ['a1'], to: ['desk'] } }],
    };
    const book = runOperations(s, { operations: 1 }, { duration: 900 });
    const start = { label: 'Only SKU-0002 was found', aisles: { a1: [0, 1, 2, 3].map((slot) => ({ slot, sku: 'SKU-0002' })) } };
    const scanned = runOperations(s, { operations: 1 }, { duration: 900, startStock: start });
    expect(scanned.built.startStock?.label).toBe('Only SKU-0002 was found');
    expect(scanned.sim.warnings.some((w) => /SKU-0001/.test(w))).toBe(true);
    expect(scanned.sim.metrics.count('desk.processed')).toBeLessThan(book.sim.metrics.count('desk.processed'));
    // Same start, same seed: the same run.
    expect(runOperations(s, { operations: 1 }, { duration: 900, startStock: start }).sim.metrics.count('desk.processed')).toBe(scanned.sim.metrics.count('desk.processed'));
  });

  it('is checked', () => {
    const t = (startStock: Loose) => () => operationsTimeline(site, { operations: 1 }, { startStock }).context;
    expect(t(null)).toThrow(/startStock: must be \{ label, aisles \}/);
    expect(t({ label: '', aisles: {} })).toThrow(/startStock\.label: must say where the stock came from/);
    expect(t({ label: 'x', aisles: [] })).toThrow(/startStock\.aisles: must be an object of aisle id → loads/);
    expect(t({ label: 'x', aisles: { out: [] } })).toThrow(/startStock\.aisles\.out: "out" is a sink, not a storage aisle/);
    expect(t({ label: 'x', aisles: { zz: [] } })).toThrow(/startStock\.aisles\.zz: there is no node "zz" in the scenario/);
    expect(t({ label: 'x', aisles: { a1: {} } })).toThrow(/startStock\.aisles\.a1: must be a list of \{ slot, sku, quantity\?, lpn\? \}/);
    expect(t({ label: 'x', aisles: { a1: [{ slot: 1.5, sku: 'K' }] } })).toThrow(/startStock\.aisles\.a1\[0\]: .*slot must be a whole number below 12/);
    expect(t({ label: 'x', aisles: { a1: [{ slot: 1, sku: '' }] } })).toThrow(/startStock\.aisles\.a1\[0\]: must be \{ slot, sku, quantity\?, lpn\? \}/);
    expect(t({ label: 'x', aisles: { a1: [{ slot: 1, sku: 'K', quantity: -1 }] } })).toThrow(/startStock\.aisles\.a1\[0\]: must be/);
    expect(t({ label: 'x', aisles: { a1: [{ slot: 1, sku: 'K', where: 1 }] } })).toThrow(/startStock\.aisles\.a1\[0\]: startStock: unknown key "where"/);
    expect(t({ label: 'x', aisles: { a1: [{ slot: 99, sku: 'K' }] } })).toThrow(/startStock\.aisles\.a1\[0\]: .*slot must be a whole number below 12/);
    expect(t({ label: 'x', aisles: { a1: [{ slot: 1, sku: 'K' }, { slot: 1, sku: 'L' }] } })).toThrow(/startStock\.aisles\.a1\[1\]: .*slot 1 is not free/);
    expect(t({ label: 'x', aisles: {}, extra: 1 })).toThrow(/startStock: unknown key "extra"/);
    expect(() => runOperations(site, { operations: 1 }, { startStok: {} } as Loose)).toThrow(/did you mean "startStock"/);
    expect(() => adoptScan({} as Loose)).toThrow(/give a StockReconciliation/);
  });
});

describe('the example scan', () => {
  it('finds the deliberate differences in the invented robot export', () => {
    const site = JSON.parse(readFileSync('examples/scenarios/goods-to-person.json', 'utf8'));
    const map = JSON.parse(readFileSync('examples/operations/stock-scan/scan-map.json', 'utf8'));
    const r = checkStockScan(operationsTimeline(site, { operations: 1 }).context, readFileSync('examples/operations/stock-scan/goods-to-person-scan.csv', 'utf8'), { map });
    expect(r.counts).toEqual({ 'wrong-item': 2, 'empty-but-booked': 2, missing: 0, 'occupied-but-empty': 1, unexpected: 1, 'quantity-mismatch': 1, 'low-confidence': 3, match: 369, 'not-scanned': 5 });
    expect(r.issues.map((i) => i.line)).toEqual([32, 62, 76, 359]);
    expect(r.exceptions[0]!.location).toBe('A01-02-02-1');
    expect(r).toMatchObject({ from: '2026-12-07T05:10:02.000Z', to: '2026-12-07T05:25:47.000Z' });
  });
});
