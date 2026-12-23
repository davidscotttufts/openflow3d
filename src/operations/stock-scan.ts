// Stock as an inventory scan saw it, against the book: reading the exports of
// scanning robots, drones, RFID portals and handheld cycle counts (CSV or JSON,
// with a mapping file), putting each reading in a rack place, and comparing
// place by place. No three.js, no DOM, nothing fetched: an image reference is
// kept as text.
import { StorageAisle } from '../core/equipment/storage.js';
import { assertKnownKeys } from '../core/keys.js';
import type { BuiltOperations } from './build.js';
import { csvTable, moment, plain } from './csv-table.js';

/** What a reading can say. Only `location` is needed. */
export type ScanField = 'location' | 'sku' | 'quantity' | 'lpn' | 'time' | 'confidence' | 'image';

export const SCAN_FIELDS: readonly ScanField[] = ['location', 'sku', 'quantity', 'lpn', 'time', 'confidence', 'image'];

/** The usual names of each field, compared without case, spaces or punctuation. */
const USUAL: Record<ScanField, readonly string[]> = {
  location: ['location', 'loc', 'locationcode', 'locationid', 'bin', 'binlocation', 'storagelocation', 'storagebin', 'slot', 'address', 'place'],
  sku: ['sku', 'skuid', 'item', 'itemid', 'itemnumber', 'itemcode', 'article', 'articlenumber', 'product', 'productid', 'material', 'partnumber'],
  quantity: ['quantity', 'qty', 'count', 'counted', 'countedqty', 'countedquantity', 'units', 'onhand', 'onhandqty', 'stock'],
  lpn: ['lpn', 'licenseplate', 'licenceplate', 'pallet', 'palletid', 'sscc', 'container', 'containerid', 'handlingunit', 'hu', 'tote', 'toteid', 'tag', 'epc'],
  time: ['time', 'scantime', 'scannedat', 'scanned', 'timestamp', 'counttime', 'countedat', 'readat', 'datetime', 'date'],
  confidence: ['confidence', 'score', 'certainty', 'probability'],
  image: ['image', 'imageurl', 'imageref', 'imagereference', 'photo', 'photourl', 'picture', 'snapshot'],
};

/** A place in a rack: its side looking from the front of the aisle, and front or back in a rack two deep. */
export type RackPlace = 'left' | 'right' | 'left-front' | 'left-back' | 'right-front' | 'right-back';
const PLACES: readonly RackPlace[] = ['left', 'right', 'left-front', 'left-back', 'right-front', 'right-back'];

/** How a location code names a rack place. */
export interface ScanLocations {
  /**
   * The code, with `{aisle}`, `{bay}`, `{level}` and `{position}` (or `{side}`,
   * and `{deep}` in a rack two deep) where those go, and the rest as written.
   * `{bay:3}` writes the bay with 3 digits when a code is made for a place no
   * reading names. Default `{aisle}-{bay}-{level}-{position}`.
   */
  pattern?: string;
  /** What the codes call the scenario's storage aisles: `{ "A01": "aisle-1" }`. Default: the ids, whatever their case. */
  aisles?: Record<string, string>;
  /** The number of the first bay (the one nearest the front of the aisle, where its lifts are), level (the lowest), position and deep. Default 1 each. */
  first?: { bay?: number; level?: number; position?: number; deep?: number };
  /** What each position number means, from `first.position` on. Default `["left", "right"]`, and in a rack two deep `["left-front", "left-back", "right-front", "right-back"]`. */
  positions?: RackPlace[];
  /** What `{side}` codes mean. Default L and LEFT for left, R and RIGHT for right. */
  sides?: Record<string, 'left' | 'right'>;
}

/**
 * The mapping file of a scan export: where each thing is, how its locations
 * are written, and how to read its times and its confidence.
 */
export interface ScanMap {
  /** 1. Optional. */
  scanMap?: 1;
  $schema?: string;
  name?: string;
  description?: string;
  /** `csv` or `json`. Default: JSON if the text starts with `[` or `{`. */
  format?: 'csv' | 'json';
  /** In a JSON export, where the list of readings is: a dotted path such as `data.readings`. Default: the file if it is a list, else its only list. */
  records?: string;
  /** The column (CSV) or field (JSON; a dotted path) of each thing. Those left out are found by their usual names. */
  fields?: Partial<Record<ScanField, string>>;
  location?: ScanLocations;
  /**
   * `dayFirst`: 03/04/2026 is 3 April (default false: 4 March). `zone`: the time
   * zone of times written without an offset, as `+01:00`, `Z` or a name such as
   * `Europe/Paris`. Default UTC.
   */
  dates?: { dayFirst?: boolean; zone?: string };
  /** Readings with less confidence than this aren't trusted, and their place is to be counted again. 0 to 1. Default 0: all are trusted. */
  minConfidence?: number;
  /** Item values that mean the place was seen empty (any case). Default `EMPTY`, `NONE`, `-`. A blank item or a quantity of 0 means so too. */
  empty?: string[];
  /** Item values that mean the label couldn't be read (any case); the place is to be counted again. Default `NOREAD`, `NO READ`, `?`. */
  noRead?: string[];
  /** `listed` (default): only places with a reading were scanned. `aisles`: every place of each aisle with a reading was, and one with none was seen empty. */
  coverage?: 'listed' | 'aisles';
  /** Seconds. Readings of a place older than its latest by more than this are from an earlier pass, and don't count. Default 300. */
  rescan?: number;
  /** For a book export (the stock the warehouse system holds) whose columns differ from the scan's. */
  book?: { format?: 'csv' | 'json'; records?: string; fields?: Partial<Record<'location' | 'sku' | 'quantity' | 'lpn', string>> };
}

/** The size of a storage aisle, as `stockState` has it. */
export interface ScanAisle {
  id: string;
  levels: number;
  bays: number;
  /** 1, or 2 in a rack two deep. */
  depth: number;
}

/** A row of an export that was not used, or not wholly. */
export interface ScanIssue {
  /** The line of a CSV (the header is line 1), or the number of the record in a JSON list (from 1). */
  line: number;
  message: string;
  /** False: the row was left out. True: it was used, without what the message says. */
  used: boolean;
}

/** One reading: one item (or nothing) seen in one place. */
export interface ScanReading {
  line: number;
  /** The location code as written. */
  location: string;
  aisle: string;
  /** The aisle's slot (as `StorageAisle.slots`). */
  slot: number;
  /** Undefined: the place was seen empty. */
  sku?: string;
  quantity: number;
  lpn?: string;
  /** When, as an ISO date and time in UTC. */
  time?: string;
  confidence?: number;
  /** As written; never fetched. */
  image?: string;
  /** The label couldn't be read. */
  noRead?: boolean;
}

export interface StockScan {
  readings: ScanReading[];
  /** Every row not used, or not wholly, in the order of the file. */
  issues: ScanIssue[];
  rows: number;
  /** Headers (CSV) that nothing was read from. */
  ignored: string[];
  /** The first and last time of a reading, if they have times (ISO, UTC). */
  from?: string;
  to?: string;
  minConfidence: number;
  coverage: 'listed' | 'aisles';
}

/** The location codes of each scan, as its map has them: to write a code for a place no reading names. */
const CODES = new WeakMap<StockScan, PlaceCodes>();

/** Stock the book holds in one place. */
export interface BookEntry {
  aisle: string;
  slot: number;
  sku: string;
  quantity: number;
  lpn?: string;
}

/** What the book says is in the racks: the simulated site's stock (`bookStock`), or a warehouse system's export (`readBookStock`). */
export interface StockBook {
  aisles: ScanAisle[];
  entries: BookEntry[];
  /** Rows of a book export not used. */
  issues: ScanIssue[];
}

/** How a place compares. */
export type ScanStatus = 'match' | 'missing' | 'unexpected' | 'wrong-item' | 'quantity-mismatch' | 'empty-but-booked' | 'occupied-but-empty' | 'low-confidence' | 'not-scanned';

/** Every status, most serious first; `match` and `not-scanned` last. */
export const SCAN_STATUSES: readonly ScanStatus[] = ['wrong-item', 'empty-but-booked', 'missing', 'occupied-but-empty', 'unexpected', 'quantity-mismatch', 'low-confidence', 'match', 'not-scanned'];

/** Statuses that are exceptions, to be looked at. */
export const SCAN_EXCEPTIONS: readonly ScanStatus[] = SCAN_STATUSES.slice(0, 7);

/** One item in one place: as booked and as scanned. */
export interface ScanItem {
  sku: string;
  book: number;
  scan: number;
  /** Pallet or tote numbers, where either side has them. */
  bookLpns?: string[];
  scanLpns?: string[];
}

/** One place: what the book has, what the scan saw, and how they compare. */
export interface LocationCheck {
  /** As the scan wrote it, or made from the pattern. */
  location: string;
  aisle: string;
  slot: number;
  /** From 0, as in `StorageAisle.slotAddress`. */
  level: number;
  bay: number;
  side: 'left' | 'right';
  deep: number;
  status: ScanStatus;
  items: ScanItem[];
  /** Units in all. */
  book: number;
  scan: number;
  /** The sum of the differences, item by item. */
  off: number;
  /** Both sides have pallet numbers, and they aren't the same. */
  lpnDiffers: boolean;
  /** Least confidence of its readings. */
  confidence?: number;
  /** Latest reading (ISO, UTC). */
  time?: string;
  images: string[];
  /** Lines (or records) of its readings. */
  lines: number[];
  /** In words: "book SKU-0001 × 1; scan SKU-0007 × 1". */
  text: string;
}

/** How accurate the book is, by the counted places: those scanned with readings to trust. */
export interface ScanAccuracy {
  /** Places whose item and quantity agree (empty on both counts) out of the places counted. */
  locations: { correct: number; counted: number; share: number | null };
  /** Items whose total in the counted places agrees, wherever they are, out of the items on either side. */
  items: { correct: number; counted: number; share: number | null };
  /** 1 − (units off, place by place and item by item) / (units the book has there), at least 0. */
  units: { book: number; off: number; share: number | null };
}

export interface StockReconciliation {
  /** Every place of every aisle the scan read, aisle by aisle, in slot order. */
  locations: LocationCheck[];
  counts: Record<ScanStatus, number>;
  /** The places to look at, most serious first (`SCAN_EXCEPTIONS`), then most units off. */
  exceptions: LocationCheck[];
  accuracy: ScanAccuracy;
  /** Aisles the scan read, and the aisles of the book it didn't. */
  aisles: ScanAisle[];
  notScanned: string[];
  readings: number;
  issues: ScanIssue[];
  from?: string;
  to?: string;
  minConfidence: number;
  coverage: 'listed' | 'aisles';
}

// ------------------------------------------------------------------ the map

const MAP_KEYS = ['scanMap', '$schema', 'name', 'description', 'format', 'records', 'fields', 'location', 'dates', 'minConfidence', 'empty', 'noRead', 'coverage', 'rescan', 'book'];
const TOKENS = ['aisle', 'bay', 'level', 'position', 'side', 'deep'] as const;
type Token = (typeof TOKENS)[number];

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const say = (v: unknown) => (typeof v === 'string' ? JSON.stringify(v) : Array.isArray(v) ? 'a list' : v === null ? 'null' : typeof v === 'object' ? 'an object' : String(v));

/** What is wrong with a scan map: one line per problem, empty when there is none. */
export function validateScanMap(map: unknown): string[] {
  const p: string[] = [];
  if (!isObj(map)) return [`the scan map must be an object, not ${say(map)}`];
  for (const k of Object.keys(map)) if (!MAP_KEYS.includes(k)) p.push(`${k}: not a scan map key (keys: ${MAP_KEYS.join(', ')})`);
  if (map.scanMap !== undefined && map.scanMap !== 1) p.push(`scanMap: must be 1, not ${say(map.scanMap)}`);
  for (const k of ['$schema', 'name', 'description', 'records'] as const) if (map[k] !== undefined && typeof map[k] !== 'string') p.push(`${k}: must be text, not ${say(map[k])}`);
  if (map.format !== undefined && map.format !== 'csv' && map.format !== 'json') p.push(`format: must be "csv" or "json", not ${say(map.format)}`);
  const fields = (v: unknown, at: string, known: readonly string[]) => {
    if (v === undefined) return;
    if (!isObj(v)) return void p.push(`${at}: must be an object of field → column, not ${say(v)}`);
    for (const [k, c] of Object.entries(v)) {
      if (!known.includes(k)) p.push(`${at}.${k}: not a field (fields: ${known.join(', ')})`);
      else if (typeof c !== 'string' || !c.trim()) p.push(`${at}.${k}: must be the name of a column or field, not ${say(c)}`);
    }
  };
  fields(map.fields, 'fields', SCAN_FIELDS);
  if (map.location !== undefined) {
    const l = map.location;
    if (!isObj(l)) p.push(`location: must be an object, not ${say(l)}`);
    else {
      for (const k of Object.keys(l)) if (!['pattern', 'aisles', 'first', 'positions', 'sides'].includes(k)) p.push(`location.${k}: not a key (keys: pattern, aisles, first, positions, sides)`);
      if (l.pattern !== undefined) {
        if (typeof l.pattern !== 'string') p.push(`location.pattern: must be text, not ${say(l.pattern)}`);
        else {
          const e = patternProblem(l.pattern);
          if (e) p.push(`location.pattern: ${e}`);
        }
      }
      if (l.aisles !== undefined) {
        if (!isObj(l.aisles)) p.push(`location.aisles: must be an object of code → aisle id, not ${say(l.aisles)}`);
        else for (const [k, v] of Object.entries(l.aisles)) if (typeof v !== 'string' || !v) p.push(`location.aisles.${k}: must be an aisle id, not ${say(v)}`);
      }
      if (l.first !== undefined) {
        if (!isObj(l.first)) p.push(`location.first: must be an object, not ${say(l.first)}`);
        else
          for (const [k, v] of Object.entries(l.first)) {
            if (!['bay', 'level', 'position', 'deep'].includes(k)) p.push(`location.first.${k}: not a key (keys: bay, level, position, deep)`);
            else if (!(Number.isInteger(v) && (v as number) >= 0)) p.push(`location.first.${k}: must be a whole number, 0 or more, not ${say(v)}`);
          }
      }
      if (l.positions !== undefined) {
        const list: unknown = l.positions;
        if (!Array.isArray(list) || !list.length) p.push('location.positions: must be a list of places, such as ["left", "right"]');
        else
          list.forEach((x, i) => {
            if (!PLACES.includes(x as RackPlace)) p.push(`location.positions[${i}]: must be one of ${PLACES.join(', ')}, not ${say(x)}`);
            else if (list.indexOf(x) !== i) p.push(`location.positions[${i}]: ${String(x)} is given twice`);
          });
      }
      if (l.sides !== undefined) {
        if (!isObj(l.sides)) p.push(`location.sides: must be an object of code → "left" or "right", not ${say(l.sides)}`);
        else for (const [k, v] of Object.entries(l.sides)) if (v !== 'left' && v !== 'right') p.push(`location.sides.${k}: must be "left" or "right", not ${say(v)}`);
      }
    }
  }
  if (map.dates !== undefined) {
    if (!isObj(map.dates)) p.push(`dates: must be an object, not ${say(map.dates)}`);
    else {
      for (const k of Object.keys(map.dates)) if (k !== 'dayFirst' && k !== 'zone') p.push(`dates.${k}: not a key (keys: dayFirst, zone)`);
      if (map.dates.dayFirst !== undefined && typeof map.dates.dayFirst !== 'boolean') p.push(`dates.dayFirst: must be true or false, not ${say(map.dates.dayFirst)}`);
      if (map.dates.zone !== undefined && (typeof map.dates.zone !== 'string' || zoneOf(map.dates.zone) === undefined)) p.push(`dates.zone: ${say(map.dates.zone)} is not a time zone (write +01:00, Z or a name such as Europe/Paris)`);
    }
  }
  if (map.minConfidence !== undefined && !(typeof map.minConfidence === 'number' && map.minConfidence >= 0 && map.minConfidence <= 1)) p.push(`minConfidence: must be a number from 0 to 1, not ${say(map.minConfidence)}`);
  for (const k of ['empty', 'noRead'] as const)
    if (map[k] !== undefined && !(Array.isArray(map[k]) && (map[k] as unknown[]).every((x) => typeof x === 'string'))) p.push(`${k}: must be a list of text, not ${say(map[k])}`);
  if (map.coverage !== undefined && map.coverage !== 'listed' && map.coverage !== 'aisles') p.push(`coverage: must be "listed" or "aisles", not ${say(map.coverage)}`);
  if (map.rescan !== undefined && !(typeof map.rescan === 'number' && Number.isFinite(map.rescan) && map.rescan >= 0)) p.push(`rescan: must be a number of seconds, 0 or more, not ${say(map.rescan)}`);
  if (map.book !== undefined) {
    if (!isObj(map.book)) p.push(`book: must be an object, not ${say(map.book)}`);
    else {
      for (const k of Object.keys(map.book)) if (!['format', 'records', 'fields'].includes(k)) p.push(`book.${k}: not a key (keys: format, records, fields)`);
      if (map.book.format !== undefined && map.book.format !== 'csv' && map.book.format !== 'json') p.push(`book.format: must be "csv" or "json", not ${say(map.book.format)}`);
      if (map.book.records !== undefined && typeof map.book.records !== 'string') p.push(`book.records: must be text, not ${say(map.book.records)}`);
      fields(map.book.fields, 'book.fields', ['location', 'sku', 'quantity', 'lpn']);
    }
  }
  return p;
}

function assertMap(map: unknown, who: string): ScanMap {
  const p = validateScanMap(map ?? {});
  if (p.length) throw new Error(`${who}: the scan map has problems:\n${p.map((x) => `  ${x}`).join('\n')}`);
  return (map ?? {}) as ScanMap;
}

/**
 * The {…} parts of a location pattern, each from a "{" to the next "}", as /\{([^}]*)\}/g finds them,
 * in time linear in the pattern's length (that search took time growing with the square of a
 * pattern's length when it had many "{" and no "}").
 */
function partsOf(pattern: string): { start: number; end: number; inner: string }[] {
  const out: { start: number; end: number; inner: string }[] = [];
  for (let i = pattern.indexOf('{'); i >= 0; ) {
    const j = pattern.indexOf('}', i + 1);
    if (j < 0) break; // no "}" after this "{", so none after any later one
    out.push({ start: i, end: j + 1, inner: pattern.slice(i + 1, j) });
    i = pattern.indexOf('{', j + 1);
  }
  return out;
}

function patternProblem(pattern: string): string | undefined {
  const seen = new Set<string>();
  for (const m of partsOf(pattern)) {
    const [name, width] = m.inner.split(':');
    if (!TOKENS.includes(name as Token)) return `{${m.inner}} is not a part of a location (parts: ${TOKENS.map((t) => `{${t}}`).join(', ')})`;
    if (width !== undefined && !/^[1-9]\d?$/.test(width)) return `{${m.inner}}: the width after ":" must be a whole number of digits, 1 to 99`;
    if (seen.has(name!)) return `{${name}} is there twice`;
    seen.add(name!);
  }
  for (const t of ['aisle', 'bay', 'level'] as const) if (!seen.has(t)) return `it has no {${t}}`;
  if (seen.has('position') === seen.has('side')) return 'give {position}, or {side} (and {deep} in a rack two deep), not both or neither';
  if (seen.has('deep') && !seen.has('side')) return '{deep} goes with {side}';
  if (/\}\{/.test(pattern)) return 'put something between two parts, such as a "-"';
  return undefined;
}

/** A time zone's offset in minutes from UTC at a moment, or undefined if there is no such zone. */
function zoneOf(zone: string): ((utc: number) => number) | undefined {
  if (/^(z|utc|gmt)$/i.test(zone)) return () => 0;
  const fixed = /^([+-])(\d{2}):?(\d{2})$/.exec(zone);
  if (fixed) {
    const m = (fixed[1] === '-' ? -1 : 1) * (Number(fixed[2]) * 60 + Number(fixed[3]));
    return Math.abs(m) <= 14 * 60 && Number(fixed[3]) < 60 ? () => m : undefined;
  }
  let f: Intl.DateTimeFormat;
  try {
    f = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
  } catch {
    return undefined;
  }
  return (utc) => {
    const parts = Object.fromEntries(f.formatToParts(new Date(utc)).map((x) => [x.type, Number(x.value)]));
    const wall = Date.UTC(parts.year!, parts.month! - 1, parts.day!, parts.hour!, parts.minute!, parts.second!);
    return Math.round((wall - Math.floor(utc / 1000) * 1000) / 60_000);
  };
}

/** The map's location codes, read: both ways, code to place and place to code. */
interface PlaceCodes {
  read(code: string, aisles: Map<string, ScanAisle>): { aisle: ScanAisle; slot: number } | string;
  write(aisle: ScanAisle, slot: number): string;
}

const DEFAULT_PATTERN = '{aisle}-{bay}-{level}-{position}';

function placeCodes(l: ScanLocations = {}, aisles: readonly ScanAisle[]): PlaceCodes {
  const pattern = l.pattern ?? DEFAULT_PATTERN;
  const order: Token[] = [];
  const widths: Partial<Record<Token, number>> = {};
  let source = '';
  let last = 0;
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const parts = partsOf(pattern);
  for (const m of parts) {
    const [name, width] = m.inner.split(':') as [Token, string | undefined];
    source += esc(pattern.slice(last, m.start));
    last = m.end;
    source += name === 'aisle' ? '(.+?)' : name === 'side' ? '([A-Za-z]+)' : '(\\d+)';
    order.push(name);
    if (width) widths[name] = Number(width);
  }
  source += esc(pattern.slice(last));
  const re = new RegExp(`^${source}$`, 'i');
  const first = { bay: l.first?.bay ?? 1, level: l.first?.level ?? 1, position: l.first?.position ?? 1, deep: l.first?.deep ?? 1 };
  const positionsOf = (a: ScanAisle): RackPlace[] => l.positions ?? (a.depth === 2 ? ['left-front', 'left-back', 'right-front', 'right-back'] : ['left', 'right']);
  const sideList: Record<string, 'left' | 'right'> = l.sides ?? { L: 'left', LEFT: 'left', R: 'right', RIGHT: 'right' };
  const sides = new Map(Object.entries(sideList).map(([k, v]) => [k.toLowerCase(), v] as const));
  const sideCode = { left: [...sides].find(([, v]) => v === 'left')?.[0]?.toUpperCase() ?? 'L', right: [...sides].find(([, v]) => v === 'right')?.[0]?.toUpperCase() ?? 'R' };
  const codes = new Map(Object.entries(l.aisles ?? {}));
  const lower = new Map([...codes].map(([k, v]) => [k.toLowerCase(), v]));
  const codeOf = new Map<string, string>();
  for (const [k, v] of codes) if (!codeOf.has(v)) codeOf.set(v, k);
  const pad = (t: Token, n: number) => String(n).padStart(widths[t] ?? 0, '0');
  const slotOf = (a: ScanAisle, level: number, bay: number, side: 'left' | 'right', deep: number) => ((level * 2 + (side === 'left' ? 0 : 1)) * a.bays + bay) * a.depth + deep;
  const ids = new Map(aisles.map((a) => [a.id.toLowerCase(), a]));
  return {
    read(code, all) {
      const m = re.exec(code);
      if (!m) return `location "${code}" doesn't fit the pattern ${pattern}`;
      const got = Object.fromEntries(order.map((t, i) => [t, m[i + 1]!])) as Record<Token, string>;
      const id = codes.get(got.aisle) ?? lower.get(got.aisle.toLowerCase());
      const aisle = id !== undefined ? all.get(id) : ids.get(got.aisle.toLowerCase());
      if (!aisle) {
        if (id !== undefined) return `location "${code}": the map says aisle "${got.aisle}" is "${id}", which is not a storage aisle of the site (aisles: ${[...all.keys()].join(', ') || 'none'})`;
        return `location "${code}": there is no aisle "${got.aisle}" (aisles: ${[...all.keys()].join(', ') || 'none'}; name their codes in location.aisles)`;
      }
      const num = (t: 'bay' | 'level', n: number) => {
        const v = Number(got[t]) - first[t];
        return v >= 0 && v < n ? v : `location "${code}": ${t} ${got[t]} is not in aisle "${aisle.id}", whose ${t}s are ${first[t]} to ${first[t] + n - 1}`;
      };
      const bay = num('bay', aisle.bays);
      if (typeof bay === 'string') return bay;
      const level = num('level', aisle.levels);
      if (typeof level === 'string') return level;
      let side: 'left' | 'right';
      let deep = 0;
      if (got.position !== undefined) {
        const list = positionsOf(aisle);
        const place = list[Number(got.position) - first.position];
        if (place === undefined) return `location "${code}": position ${got.position} is not one of ${first.position} to ${first.position + list.length - 1} (${list.join(', ')})`;
        side = place.startsWith('left') ? 'left' : 'right';
        deep = place.endsWith('back') ? 1 : 0;
        if (deep >= aisle.depth) return `location "${code}": position ${got.position} is ${place}, but aisle "${aisle.id}" is one place deep`;
      } else {
        const s = sides.get(got.side.toLowerCase());
        if (!s) return `location "${code}": side "${got.side}" is not one of ${[...sides.keys()].map((k) => k.toUpperCase()).join(', ')} (name it in location.sides)`;
        side = s;
        if (got.deep !== undefined) {
          deep = Number(got.deep) - first.deep;
          if (deep < 0 || deep >= aisle.depth) return `location "${code}": deep ${got.deep} is not in aisle "${aisle.id}", whose places are ${first.deep} to ${first.deep + aisle.depth - 1} deep`;
        } else if (aisle.depth === 2) return `location "${code}": aisle "${aisle.id}" is two places deep; the pattern needs {deep}`;
      }
      return { aisle, slot: slotOf(aisle, level, bay, side, deep) };
    },
    write(a, slot) {
      const deep = slot % a.depth;
      let r = (slot - deep) / a.depth;
      const bay = r % a.bays;
      r = (r - bay) / a.bays;
      const side = r % 2 === 0 ? 'left' : 'right';
      const level = (r - (r % 2)) / 2;
      const list = positionsOf(a);
      const place = (a.depth === 2 ? `${side}-${deep ? 'back' : 'front'}` : side) as RackPlace;
      let position = list.indexOf(place);
      // A one-deep aisle whose positions are written as fronts, or a two-deep one's fronts written as sides.
      if (position < 0 && !deep) position = list.indexOf((a.depth === 2 ? side : `${side}-front`) as RackPlace);
      const part: Record<Token, string> = {
        aisle: codeOf.get(a.id) ?? a.id,
        bay: pad('bay', bay + first.bay),
        level: pad('level', level + first.level),
        position: position < 0 ? '?' : pad('position', position + first.position),
        side: sideCode[side],
        deep: pad('deep', deep + first.deep),
      };
      let out = '';
      let at = 0;
      for (const m of parts) {
        out += pattern.slice(at, m.start) + part[m.inner.split(':')[0] as Token];
        at = m.end;
      }
      return out + pattern.slice(at);
    },
  };
}

// ------------------------------------------------------------------ reading

type Row = { line: number; get: (f: string) => string };

/** Rows of a CSV or JSON export, each field found by the map or by its usual name. */
function rowsOf(who: string, text: string, format: 'csv' | 'json' | undefined, records: string | undefined, own: Record<string, string | undefined>, fields: readonly string[], issues: ScanIssue[]): { rows: Row[]; ignored: string[] } {
  if (typeof text !== 'string') throw new TypeError(`${who} must be text (CSV or JSON)`);
  const t = text.replace(/^﻿/, '');
  const json = format ? format === 'json' : /^\s*[[{]/.test(t);
  const names = Object.fromEntries(fields.map((f) => [f, USUAL[f as ScanField]])) as Record<string, readonly string[]>;
  if (!json) {
    const table = csvTable<string>(who, t, names, Object.fromEntries(Object.entries(own).filter(([, v]) => v !== undefined)) as Record<string, string>, ['location']);
    return { rows: table.rows, ignored: table.ignored };
  }
  let data: unknown;
  try {
    data = JSON.parse(t);
  } catch (e) {
    throw new Error(`${who}: not valid JSON (${e instanceof Error ? e.message : String(e)})`);
  }
  const at = (o: unknown, path: string): unknown => path.split('.').reduce<unknown>((x, k) => (isObj(x) ? x[k] : undefined), o);
  let list: unknown;
  if (records !== undefined) {
    list = at(data, records);
    if (!Array.isArray(list)) throw new Error(`${who}: there is no list at "${records}"`);
  } else if (Array.isArray(data)) list = data;
  else {
    const lists = isObj(data) ? Object.entries(data).filter(([, v]) => Array.isArray(v)) : [];
    if (lists.length !== 1) throw new Error(`${who}: say where the readings are (records: ${lists.length ? lists.map(([k]) => `"${k}"`).join(' or ') : 'a dotted path to the list'})`);
    list = lists[0]![1];
  }
  const rows: Row[] = [];
  const keysSeen = new Set<string>();
  (list as unknown[]).forEach((r, i) => {
    if (!isObj(r)) return void issues.push({ line: i + 1, message: `record ${i + 1} is ${say(r)}, not an object`, used: false });
    for (const k of Object.keys(r)) keysSeen.add(k);
    rows.push({
      line: i + 1,
      get: (f) => {
        const path = own[f];
        const v = path !== undefined ? at(r, path) : (() => {
          for (const n of names[f]!) {
            const k = Object.keys(r).find((x) => plain(x) === n);
            if (k !== undefined) return r[k];
          }
          return undefined;
        })();
        return typeof v === 'string' ? v.trim() : typeof v === 'number' || typeof v === 'boolean' ? String(v) : '';
      },
    });
  });
  // A field the map names that no record has is a mistake in the map, as a column that isn't there is.
  const objects = (list as unknown[]).filter(isObj);
  for (const [f, path] of Object.entries(own)) if (path !== undefined && objects.length && !objects.some((r) => at(r, path) !== undefined)) throw new Error(`${who}: no record has "${path}" (fields.${f})`);
  if (own.location === undefined && rows.length && !rows.some((r) => r.get('location'))) throw new Error(`${who}: no location field (one of ${USUAL.location.join(', ')}; or name it in fields)`);
  const usedKeys = new Set(Object.values(own).filter((x): x is string => x !== undefined).map((x) => x.split('.')[0]!));
  for (const f of fields) if (own[f] === undefined) for (const k of keysSeen) if (names[f]!.includes(plain(k))) usedKeys.add(k);
  return { rows, ignored: [...keysSeen].filter((k) => !usedKeys.has(k)) };
}

/** A decimal number as exports write it: "12", "0.93", "0,93", "93%". */
function numberOf(s: string): number | undefined {
  const t = s.replace(/\s/g, '');
  const pct = t.endsWith('%');
  const n = (pct ? t.slice(0, -1) : t).replace(/^(\d+),(\d+)$/, '$1.$2');
  if (!/^[+]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/.test(n)) return undefined;
  return pct ? Number(n) / 100 : Number(n);
}

/** A scan time as ms since 1970 (UTC), or what is wrong with it. */
function timeOf(s: string, dayFirst: boolean, zone: (utc: number) => number): number | string {
  if (/^\d+(\.\d+)?$/.test(s)) {
    const n = Number(s);
    if (n >= 1e12) return n;
    if (n >= 1e9) return n * 1000;
    return `time "${s}" is not a date and time`;
  }
  let text = s;
  const dm = /^(\d{1,2})[./-](\d{1,2})[./-](\d{4})(?:[ T,]+(\d{1,2}):(\d{2})(?::(\d{2}(?:\.\d+)?))?\s*(Z|[+-]\d{2}:?\d{2})?)?$/i.exec(s);
  if (dm) {
    const [a, b] = [Number(dm[1]), Number(dm[2])];
    if (!dayFirst && a > 12 && b <= 12) return `time "${s}" has month ${a}; if the day comes first, set dates.dayFirst in the map`;
    if (dayFirst && b > 12 && a <= 12) return `time "${s}" has month ${b}; if the month comes first, leave out dates.dayFirst`;
    const [d, m] = dayFirst ? [a, b] : [b, a];
    const two = (n: number) => String(n).padStart(2, '0');
    text = `${dm[3]}-${two(m)}-${two(d)}${dm[4] ? ` ${two(Number(dm[4]))}:${dm[5]}${dm[6] ? `:${dm[6]}` : ''}${dm[7] ?? ''}` : ''}`;
  }
  const t = moment(text);
  if (typeof t === 'string') return `time ${t.replace(/^"[^"]*"/, `"${s}"`).replace('use 2026-03-02 14:30, 14:30 or seconds', 'use 2026-03-02 14:30, 02/03/2026 14:30 or seconds since 1970')}`;
  if (!('date' in t)) return `time "${s}" has no date`;
  if (t.zone !== undefined) return t.date;
  // Written without an offset: on the map's clock. The offset at that moment, found from a first guess.
  const guess = t.date - zone(t.date) * 60_000;
  return t.date - zone(guess) * 60_000;
}

function readings(who: string, text: string, aisleList: readonly ScanAisle[], map: ScanMap, fields: readonly string[], own: Record<string, string | undefined>, format: 'csv' | 'json' | undefined, records: string | undefined) {
  const issues: ScanIssue[] = [];
  const all = new Map(aisleList.map((a) => [a.id, a]));
  const codes = placeCodes(map.location, aisleList);
  const { rows, ignored } = rowsOf(who, text, format, records, own, fields, issues);
  const empty = new Set((map.empty ?? ['EMPTY', 'NONE', '-']).map((x) => x.toLowerCase()));
  const noRead = new Set((map.noRead ?? ['NOREAD', 'NO READ', '?']).map((x) => x.toLowerCase()));
  const zone = zoneOf(map.dates?.zone ?? 'Z')!;
  const out: (ScanReading & { at?: number })[] = [];
  for (const r of rows) {
    const bad = (message: string) => void issues.push({ line: r.line, message, used: false });
    const note = (message: string) => void issues.push({ line: r.line, message, used: true });
    const location = r.get('location');
    if (!location) {
      bad('has no location');
      continue;
    }
    const place = codes.read(location, all);
    if (typeof place === 'string') {
      bad(place);
      continue;
    }
    const item = r.get('sku');
    const q = r.get('quantity');
    let quantity = 1;
    if (q) {
      const n = numberOf(q);
      if (n === undefined || !Number.isFinite(n) || n < 0) {
        bad(`quantity "${q}" is not a number, 0 or more`);
        continue;
      }
      quantity = n;
    }
    const reading: ScanReading & { at?: number } = { line: r.line, location, aisle: place.aisle.id, slot: place.slot, quantity };
    if (noRead.has(item.toLowerCase()) && item) reading.noRead = true;
    else if (item && !empty.has(item.toLowerCase()) && quantity > 0) reading.sku = item;
    if (!reading.sku) reading.quantity = 0;
    const lpn = r.get('lpn');
    if (lpn) reading.lpn = lpn;
    const ts = r.get('time');
    if (ts) {
      const at = timeOf(ts, map.dates?.dayFirst ?? false, zone);
      if (typeof at === 'string') note(`${at}; the reading is used without its time`);
      else {
        reading.at = at;
        reading.time = new Date(at).toISOString();
      }
    }
    const c = r.get('confidence');
    if (c) {
      const n = numberOf(c);
      // 0 to 1; 93 or 93% are read as percentages.
      const v = n === undefined ? undefined : n > 1 && n <= 100 && !c.includes('%') ? n / 100 : n;
      if (v === undefined || v < 0 || v > 1) note(`confidence "${c}" is not from 0 to 1 (or 0% to 100%); the reading is used without it`);
      else reading.confidence = v;
    }
    const image = r.get('image');
    if (image) reading.image = image;
    out.push(reading);
  }
  return { out, issues, ignored, rows: rows.length, codes };
}

/**
 * Read an inventory scan export: the readings of a scanning robot, a drone, an
 * RFID portal or a handheld count, as CSV or JSON. Each reading's location is
 * put in a rack place of `aisles` (from `bookStock(site).aisles`) by the map's
 * pattern. A row that can't be used is left out and reported with its line:
 * nothing is guessed. Of a place read more than once, only the latest pass
 * counts (`rescan`); a pallet number read twice in one place counts once.
 */
export function readStockScan(text: string, aisles: readonly ScanAisle[], map?: ScanMap): StockScan {
  const m = assertMap(map, 'readStockScan');
  checkAisles(aisles, 'readStockScan');
  const r = readings('readStockScan: scan', text, aisles, m, SCAN_FIELDS, m.fields ?? {}, m.format, m.records);
  const { issues } = r;
  // Earlier passes over a place.
  const latest = new Map<string, { at: number; line: number }>();
  const key = (x: { aisle: string; slot: number }) => `${x.aisle}\u0000${x.slot}`;
  for (const x of r.out) if (x.at !== undefined && (latest.get(key(x))?.at ?? -Infinity) < x.at) latest.set(key(x), { at: x.at, line: x.line });
  const window = (m.rescan ?? 300) * 1000;
  const kept: (ScanReading & { at?: number })[] = [];
  const lpnAt = new Map<string, ScanReading>();
  const inPlace = new Map<string, number>();
  for (const x of r.out) {
    const last = latest.get(key(x));
    if (last && x.at !== undefined && x.at < last.at - window) {
      issues.push({ line: x.line, message: `an earlier pass over ${x.location}: the reading of ${new Date(last.at).toISOString()} (line ${last.line}) counts`, used: false });
      continue;
    }
    if (x.lpn !== undefined) {
      const here = `${key(x)}\u0000${x.lpn}`;
      if (inPlace.has(here)) {
        issues.push({ line: x.line, message: `pallet ${x.lpn} in ${x.location} is already read on line ${inPlace.get(here)}; it counts once`, used: false });
        continue;
      }
      inPlace.set(here, x.line);
      const other = lpnAt.get(x.lpn);
      if (other && key(other) !== key(x)) issues.push({ line: x.line, message: `pallet ${x.lpn} is also read in ${other.location} (line ${other.line})`, used: true });
      else lpnAt.set(x.lpn, x);
    }
    kept.push(x);
  }
  issues.sort((a, b) => a.line - b.line);
  const times = kept.filter((x) => x.at !== undefined).map((x) => x.at!);
  const scan: StockScan = {
    readings: kept.map(({ at: _, ...x }) => x),
    issues,
    rows: r.rows,
    ignored: r.ignored,
    ...(times.length ? { from: new Date(Math.min(...times)).toISOString(), to: new Date(Math.max(...times)).toISOString() } : {}),
    minConfidence: m.minConfidence ?? 0,
    coverage: m.coverage ?? 'listed',
  };
  CODES.set(scan, r.codes);
  return scan;
}

function checkAisles(aisles: readonly ScanAisle[], who: string): void {
  if (!Array.isArray(aisles)) throw new TypeError(`${who}: aisles must be a list of { id, levels, bays, depth } (bookStock(site).aisles)`);
  for (const a of aisles)
    if (!a || typeof a.id !== 'string' || !(Number.isInteger(a.levels) && a.levels > 0 && Number.isInteger(a.bays) && a.bays > 0 && (a.depth === 1 || a.depth === 2)))
      throw new TypeError(`${who}: each aisle must be { id, levels, bays, depth: 1 | 2 }, not ${JSON.stringify(a)}`);
}

/**
 * The stock the simulated site holds now, place by place: its book. A load
 * counts as `data.quantity` units if it has a number there, else 1; its item is
 * `data.sku`, its pallet number `data.lpn`. Loads on a lift or a shuttle
 * aren't in a place and aren't counted.
 */
export function bookStock(site: Pick<BuiltOperations, 'nodes'>): StockBook {
  const aisles: ScanAisle[] = [];
  const entries: BookEntry[] = [];
  for (const a of new Set(site.nodes.values())) {
    if (!(a instanceof StorageAisle)) continue;
    aisles.push({ id: a.id, levels: a.levels, bays: a.bays, depth: a.depth });
    a.slots.forEach((load, slot) => {
      if (!load) return;
      const q = load.data.quantity;
      const e: BookEntry = { aisle: a.id, slot, sku: typeof load.data.sku === 'string' ? load.data.sku : `load ${load.id}`, quantity: typeof q === 'number' && Number.isFinite(q) && q >= 0 ? q : 1 };
      if (typeof load.data.lpn === 'string') e.lpn = load.data.lpn;
      entries.push(e);
    });
  }
  return { aisles, entries, issues: [] };
}

/**
 * The book from a warehouse system's export, CSV or JSON, with the location
 * pattern of the same map (its `book` says where the columns differ). Use it in
 * place of `bookStock` to compare a scan with the system's own figures.
 */
export function readBookStock(text: string, aisles: readonly ScanAisle[], map?: ScanMap): StockBook {
  const m = assertMap(map, 'readBookStock');
  checkAisles(aisles, 'readBookStock');
  const r = readings('readBookStock: book', text, aisles, m, ['location', 'sku', 'quantity', 'lpn'], m.book?.fields ?? {}, m.book?.format, m.book?.records);
  const entries: BookEntry[] = [];
  for (const x of r.out) {
    if (x.noRead) r.issues.push({ line: x.line, message: 'an unread item in a book export; left out', used: false });
    else if (x.sku) entries.push({ aisle: x.aisle, slot: x.slot, sku: x.sku, quantity: x.quantity, ...(x.lpn !== undefined && { lpn: x.lpn }) });
  }
  r.issues.sort((a, b) => a.line - b.line);
  return { aisles: [...aisles], entries, issues: r.issues };
}

// ------------------------------------------------------------------ comparing

const SEVERITY = Object.fromEntries(SCAN_STATUSES.map((s, i) => [s, SCAN_STATUSES.length - i])) as Record<ScanStatus, number>;

/**
 * Compare a scan with the book, place by place, in every aisle the scan read:
 *
 * - `match`: the same items and quantities (or empty on both);
 * - `empty-but-booked`: the book has stock there, the scan saw the place empty;
 * - `occupied-but-empty`: the book has the place empty, the scan saw stock;
 * - `wrong-item`: an item booked there wasn't seen, and an item not booked there was;
 * - `missing`: an item booked there wasn't seen, and nothing else was;
 * - `unexpected`: an item not booked there was seen, beside all those booked;
 * - `quantity-mismatch`: the same items, in other quantities;
 * - `low-confidence`: a reading under `minConfidence`, or a label not read: count it again;
 * - `not-scanned`: no reading (with `coverage: "listed"`).
 *
 * Pallet numbers don't change the status; where both sides have them and they
 * differ, `lpnDiffers` says so. `accuracy` counts only places scanned with
 * readings to trust.
 */
export function reconcileStock(book: StockBook, scan: StockScan, opts: { /** Over the map's. */ minConfidence?: number } = {}): StockReconciliation {
  assertKnownKeys(opts, ['minConfidence'], 'reconcileStock');
  if (!book || !Array.isArray(book.entries) || !Array.isArray(book.aisles)) throw new TypeError('reconcileStock: book must be a StockBook (bookStock or readBookStock)');
  const codes = scan && CODES.get(scan);
  if (!codes || !Array.isArray(scan.readings)) throw new TypeError('reconcileStock: scan must be a StockScan, as readStockScan gives it');
  const min = opts.minConfidence ?? scan.minConfidence;
  if (!(typeof min === 'number' && min >= 0 && min <= 1)) throw new RangeError(`reconcileStock: minConfidence must be a number from 0 to 1, not ${String(min)}`);
  const byAisle = new Map(book.aisles.map((a) => [a.id, a]));
  for (const x of scan.readings) if (!byAisle.has(x.aisle)) throw new Error(`reconcileStock: the scan has aisle "${x.aisle}", which the book doesn't (the scan must be read with the book's aisles)`);
  const scanned = book.aisles.filter((a) => scan.readings.some((x) => x.aisle === a.id));
  const key = (aisle: string, slot: number) => `${aisle}\u0000${slot}`;
  const reads = new Map<string, ScanReading[]>();
  for (const x of scan.readings) reads.set(key(x.aisle, x.slot), [...(reads.get(key(x.aisle, x.slot)) ?? []), x]);
  const booked = new Map<string, BookEntry[]>();
  for (const e of book.entries) booked.set(key(e.aisle, e.slot), [...(booked.get(key(e.aisle, e.slot)) ?? []), e]);
  const locations: LocationCheck[] = [];
  const text = (items: ScanItem[], side: 'book' | 'scan') => {
    const list = items.filter((i) => i[side] > 0).map((i) => `${i.sku} × ${+i[side].toFixed(3)}`);
    return list.length ? list.join(', ') : 'empty';
  };
  for (const a of scanned) {
    const slots = a.levels * a.bays * 2 * a.depth;
    for (let slot = 0; slot < slots; slot++) {
      const rs = reads.get(key(a.id, slot)) ?? [];
      const bs = booked.get(key(a.id, slot)) ?? [];
      const items = new Map<string, ScanItem>();
      const item = (sku: string) => {
        let i = items.get(sku);
        if (!i) items.set(sku, (i = { sku, book: 0, scan: 0 }));
        return i;
      };
      for (const e of bs) {
        const i = item(e.sku);
        i.book += e.quantity;
        if (e.lpn !== undefined) (i.bookLpns ??= []).push(e.lpn);
      }
      for (const r of rs) {
        if (!r.sku) continue;
        const i = item(r.sku);
        i.scan += r.quantity;
        if (r.lpn !== undefined) (i.scanLpns ??= []).push(r.lpn);
      }
      const list = [...items.values()].sort((x, y) => (x.sku < y.sku ? -1 : x.sku > y.sku ? 1 : 0));
      const bookUnits = list.reduce((n, i) => n + i.book, 0);
      const scanUnits = list.reduce((n, i) => n + i.scan, 0);
      const confidences = rs.filter((r) => r.confidence !== undefined).map((r) => r.confidence!);
      const confidence = confidences.length ? Math.min(...confidences) : undefined;
      let status: ScanStatus;
      if (!rs.length && scan.coverage === 'listed') status = 'not-scanned';
      else if (rs.some((r) => r.noRead) || (confidence !== undefined && confidence < min)) status = 'low-confidence';
      else if (!bookUnits && !scanUnits) status = 'match';
      else if (!scanUnits) status = 'empty-but-booked';
      else if (!bookUnits) status = 'occupied-but-empty';
      else {
        const lost = list.some((i) => i.book > 0 && i.scan === 0);
        const extra = list.some((i) => i.scan > 0 && i.book === 0);
        status = lost && extra ? 'wrong-item' : lost ? 'missing' : extra ? 'unexpected' : list.some((i) => Math.abs(i.book - i.scan) > 1e-9) ? 'quantity-mismatch' : 'match';
      }
      const bookLpns = list.flatMap((i) => i.bookLpns ?? []).sort();
      const scanLpns = list.flatMap((i) => i.scanLpns ?? []).sort();
      const times = rs.filter((r) => r.time !== undefined).map((r) => r.time!).sort();
      const at = (() => {
        const deep = slot % a.depth;
        let r = (slot - deep) / a.depth;
        const bay = r % a.bays;
        r = (r - bay) / a.bays;
        return { level: (r - (r % 2)) / 2, bay, side: r % 2 === 0 ? ('left' as const) : ('right' as const), deep };
      })();
      locations.push({
        location: rs[0]?.location ?? codes.write(a, slot),
        aisle: a.id,
        slot,
        ...at,
        status,
        items: list,
        book: bookUnits,
        scan: scanUnits,
        off: list.reduce((n, i) => n + Math.abs(i.book - i.scan), 0),
        lpnDiffers: bookLpns.length > 0 && scanLpns.length > 0 && bookLpns.join('\u0000') !== scanLpns.join('\u0000'),
        ...(confidence !== undefined && { confidence }),
        ...(times.length ? { time: times[times.length - 1] } : {}),
        images: rs.filter((r) => r.image !== undefined).map((r) => r.image!),
        lines: rs.map((r) => r.line),
        text: status === 'not-scanned' ? `book ${text(list, 'book')}; not scanned` : `book ${text(list, 'book')}; scan ${rs.some((r) => r.noRead) ? 'not read' : text(list, 'scan')}${confidence !== undefined && confidence < min ? ` (confidence ${+confidence.toFixed(3)}, under ${min})` : ''}`,
      });
    }
  }
  const counts = Object.fromEntries(SCAN_STATUSES.map((s) => [s, 0])) as Record<ScanStatus, number>;
  for (const l of locations) counts[l.status]++;
  const order = new Map(scanned.map((a, i) => [a.id, i]));
  const exceptions = locations.filter((l) => SCAN_EXCEPTIONS.includes(l.status)).sort((x, y) => SEVERITY[y.status] - SEVERITY[x.status] || y.off - x.off || order.get(x.aisle)! - order.get(y.aisle)! || x.slot - y.slot);
  return {
    locations,
    counts,
    exceptions,
    accuracy: accuracyOf(locations),
    aisles: scanned,
    notScanned: book.aisles.filter((a) => !scanned.includes(a)).map((a) => a.id),
    readings: scan.readings.length,
    issues: scan.issues,
    ...(scan.from !== undefined && { from: scan.from, to: scan.to }),
    minConfidence: min,
    coverage: scan.coverage,
  };
}

function accuracyOf(locations: LocationCheck[]): ScanAccuracy {
  const counted = locations.filter((l) => l.status !== 'not-scanned' && l.status !== 'low-confidence');
  const share = (a: number, b: number) => (b ? a / b : null);
  const correct = counted.filter((l) => l.status === 'match').length;
  const totals = new Map<string, { book: number; scan: number }>();
  let book = 0;
  let off = 0;
  for (const l of counted)
    for (const i of l.items) {
      const t = totals.get(i.sku) ?? { book: 0, scan: 0 };
      t.book += i.book;
      t.scan += i.scan;
      totals.set(i.sku, t);
      book += i.book;
      off += Math.abs(i.book - i.scan);
    }
  const itemsRight = [...totals.values()].filter((t) => Math.abs(t.book - t.scan) < 1e-9).length;
  return {
    locations: { correct, counted: counted.length, share: share(correct, counted.length) },
    items: { correct: itemsRight, counted: totals.size, share: share(itemsRight, totals.size) },
    units: { book, off, share: book ? Math.max(0, 1 - off / book) : null },
  };
}

/** A scan and a book read and compared in one call: the book is the site's stock now, or `book` (an export) if given. */
export function checkStockScan(site: Pick<BuiltOperations, 'nodes'>, scan: string, opts: { map?: ScanMap; book?: string; minConfidence?: number } = {}): StockReconciliation {
  assertKnownKeys(opts, ['map', 'book', 'minConfidence'], 'checkStockScan');
  const model = bookStock(site);
  const book = opts.book === undefined ? model : readBookStock(opts.book, model.aisles, opts.map);
  const r = reconcileStock(book, readStockScan(scan, model.aisles, opts.map), { minConfidence: opts.minConfidence });
  return book.issues.length ? { ...r, issues: [...r.issues, ...book.issues.map((i) => ({ ...i, message: `book: ${i.message}` }))] } : r;
}

// ------------------------------------------------------------------ feeding it back

/** One load to put in a place at the start of a run. */
export interface StartLoad {
  slot: number;
  sku: string;
  /** Kept as the load's `data.quantity` when it isn't 1. */
  quantity?: number;
  lpn?: string;
}

/**
 * Stock to start a run from, in place of the aisles' `fill` (the option
 * `startStock` of `buildOperations`, `runOperations` and `operationsTimeline`).
 * Only the aisles named change.
 */
export interface StockStart {
  /** Where the stock came from, said with the run: "what-if: stock as scanned 2026-12-07…". */
  label: string;
  aisles: Record<string, StartLoad[]>;
}

export interface AdoptedScan {
  start: StockStart;
  /** Places filled as the scan saw them, and as the book has them (not scanned, or not trusted). */
  fromScan: number;
  fromBook: number;
  /** A rack place holds one load: where the scan (or book) has more than one item, the one with most units is kept. */
  dropped: { location: string; skus: string[] }[];
}

/**
 * The scanned stock as the start of a what-if run: each place the scan read
 * with readings to trust as it saw it, the others as the book has them. The
 * result is labelled as a what-if: it is not the book.
 */
export function adoptScan(rec: StockReconciliation, opts: { /** Over the default label. */ label?: string } = {}): AdoptedScan {
  assertKnownKeys(opts, ['label'], 'adoptScan');
  if (!rec || !Array.isArray(rec.locations)) throw new TypeError('adoptScan: give a StockReconciliation (reconcileStock)');
  if (opts.label !== undefined && (typeof opts.label !== 'string' || !opts.label.trim())) throw new TypeError('adoptScan: label must be text');
  const aisles: Record<string, StartLoad[]> = {};
  for (const a of rec.aisles) aisles[a.id] = [];
  let fromScan = 0;
  let fromBook = 0;
  const dropped: AdoptedScan['dropped'] = [];
  for (const l of rec.locations) {
    const trusted = l.status !== 'not-scanned' && l.status !== 'low-confidence';
    const side = trusted ? 'scan' : 'book';
    // Most units first; of as many, the item the book has there.
    const there = l.items.filter((i) => i[side] > 0).sort((x, y) => y[side] - x[side] || +(y.book > 0) - +(x.book > 0) || (x.sku < y.sku ? -1 : 1));
    if (!there.length) continue;
    const top = there[0]!;
    if (there.length > 1) dropped.push({ location: l.location, skus: there.slice(1).map((i) => i.sku) });
    const lpn = (trusted ? top.scanLpns : top.bookLpns)?.[0];
    aisles[l.aisle]!.push({ slot: l.slot, sku: top.sku, ...(top[side] !== 1 && { quantity: top[side] }), ...(lpn !== undefined && { lpn }) });
    if (trusted) fromScan++;
    else fromBook++;
  }
  const when = rec.to ? ` (${rec.to.slice(0, 16).replace('T', ' ')} UTC)` : '';
  return { start: { label: opts.label ?? `What-if: stock as scanned${when}, not the book stock`, aisles }, fromScan, fromBook, dropped };
}
