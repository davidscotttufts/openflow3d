import { assertKnownKeys } from '../core/keys.js';
import { csvRows, delimiterOf } from './csv.js';
import type { HistoryRow, Simulation } from '../core/simulation.js';

/** One event of a load, as recorded with `recordHistory` or read from a log. */
export interface LogEvent {
  /** Seconds from the start of the run (or of the log). */
  t: number;
  /** The load (case) id. */
  load: string;
  /** Load kind, e.g. "tote". */
  kind: string;
  /** Where it happened: equipment id. */
  at: string;
  /** What happened, e.g. "enter", "processed", "consumed". */
  event: string;
}

export interface LogOptions {
  /** The wall-clock time of simulated time 0, for timestamps. Default 2026-01-01T00:00:00Z. */
  start?: string | Date;
}

const startMs = (o: LogOptions, where: string) => {
  if (!o || typeof o !== 'object' || Array.isArray(o)) throw new Error(`${where}: options must be an object { start }`);
  assertKnownKeys(o, ['start'], where);
  if (o.start === undefined) return Date.UTC(2026, 0, 1);
  const ms = new Date(o.start).getTime();
  if (!Number.isFinite(ms)) throw new Error(`${where}: start ${JSON.stringify(String(o.start))} is not a date (give an ISO date such as "2026-01-01T06:00:00Z" or a Date)`);
  return ms;
};
/** An ISO timestamp, or an error naming the event when the time is outside the dates JavaScript can hold (±8.64e15 ms). */
const iso = (base: number, t: number, where = 'time') => {
  const d = new Date(base + Math.round(t * 1000));
  if (!Number.isFinite(d.getTime())) throw new Error(`${where}: t = ${t} s is outside the range of dates (about ±2.7e11 years from 1970); give seconds from the start of the run`);
  return d.toISOString();
};

/** The recorded history of a run (create the Simulation with `recordHistory: true`). */
export function eventLog(sim: Simulation): LogEvent[] {
  if (!sim.recordHistory) throw new Error('eventLog: create the Simulation with recordHistory: true');
  return (sim.historyLog as readonly HistoryRow[]).map((r) => ({ t: r.t, load: String(r.load), kind: r.kind, at: r.at, event: r.event }));
}

/** An OCEL 2.0 log (JSON), the object-centric event log standard. */
export interface OcelLog {
  objectTypes: { name: string; attributes: { name: string; type: string }[] }[];
  eventTypes: { name: string; attributes: { name: string; type: string }[] }[];
  objects: { id: string; type: string; attributes?: { name: string; time: string; value: unknown }[]; relationships?: { objectId: string; qualifier: string }[] }[];
  events: { id: string; type: string; time: string; attributes: { name: string; value: unknown }[]; relationships: { objectId: string; qualifier: string }[] }[];
}

/**
 * An event log as OCEL 2.0 JSON: each load is an object of its kind, each piece
 * of equipment an object of type "equipment", and each event relates to its
 * load ("load") and where it happened ("at"). For process-mining tools such as
 * PM4Py or Celonis (exchange the file; nothing is bundled).
 */
export function toOcel(events: readonly LogEvent[], opts: LogOptions = {}): OcelLog {
  const base = startMs(opts, 'toOcel');
  const objects = new Map<string, OcelLog['objects'][number]>();
  const kinds = new Set<string>();
  const types = new Set<string>();
  for (const e of events) {
    // A load kind named "equipment" shares the equipment object type (OCEL type names are unique);
    // readEventLog still tells them apart by the relationship qualifiers "load" and "at".
    if (e.kind !== 'equipment') kinds.add(e.kind);
    types.add(e.event);
    if (!objects.has(`load-${e.load}`)) objects.set(`load-${e.load}`, { id: `load-${e.load}`, type: e.kind });
    if (!objects.has(`eq-${e.at}`)) objects.set(`eq-${e.at}`, { id: `eq-${e.at}`, type: 'equipment', attributes: [{ name: 'name', time: iso(base, 0), value: e.at }] });
  }
  return {
    objectTypes: [...[...kinds].sort().map((name) => ({ name, attributes: [] })), { name: 'equipment', attributes: [{ name: 'name', type: 'string' }] }],
    eventTypes: [...types].sort().map((name) => ({ name, attributes: [] })),
    objects: [...objects.values()],
    events: events.map((e, i) => ({
      id: `e${i + 1}`,
      type: e.event,
      time: iso(base, e.t, `toOcel: events[${i}]`),
      attributes: [],
      relationships: [
        { objectId: `load-${e.load}`, qualifier: 'load' },
        { objectId: `eq-${e.at}`, qualifier: 'at' },
      ],
    })),
  };
}

/**
 * Text for an XML attribute: markup characters escaped (tab, newline and carriage
 * return too, which a parser would otherwise turn into spaces), and characters XML 1.0
 * forbids (control characters other than tab, newline and carriage return, lone
 * surrogates, U+FFFE and U+FFFF) replaced by U+FFFD, since no escape can carry
 * them and a parser would reject the file.
 */
const xml = (s: string) =>
  s
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '\ufffd')
    .replace(/[&<>"'\t\n\r]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;', '\t': '&#9;', '\n': '&#10;', '\r': '&#13;' })[c]!);

/**
 * An event log as XES (IEEE 1849): one trace per load, events with
 * concept:name (the event), org:resource (where) and time:timestamp.
 */
export function toXes(events: readonly LogEvent[], opts: LogOptions = {}): string {
  const base = startMs(opts, 'toXes');
  const traces = new Map<string, LogEvent[]>();
  for (const e of events) {
    let t = traces.get(e.load);
    if (!t) traces.set(e.load, (t = []));
    t.push(e);
  }
  const out = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<log xes.version="1849-2016" xmlns="http://www.xes-standard.org/">',
    '  <extension name="Concept" prefix="concept" uri="http://www.xes-standard.org/concept.xesext"/>',
    '  <extension name="Time" prefix="time" uri="http://www.xes-standard.org/time.xesext"/>',
    '  <extension name="Organizational" prefix="org" uri="http://www.xes-standard.org/org.xesext"/>',
  ];
  for (const [id, evs] of traces) {
    out.push('  <trace>', `    <string key="concept:name" value="load-${xml(id)}"/>`, `    <string key="kind" value="${xml(evs[0]!.kind)}"/>`);
    for (const e of evs)
      out.push(
        '    <event>',
        `      <string key="concept:name" value="${xml(e.event)}"/>`,
        `      <string key="org:resource" value="${xml(e.at)}"/>`,
        `      <date key="time:timestamp" value="${iso(base, e.t, `toXes: load ${id}`)}"/>`,
        '    </event>',
      );
    out.push('  </trace>');
  }
  out.push('</log>', '');
  return out.join('\n');
}

/** True if the text is a JSON list (a CSV whose first header starts with "[" is not). */
function isJsonList(text: string): boolean {
  try {
    return Array.isArray(JSON.parse(text));
  } catch {
    return false;
  }
}

/** Seconds as a plain number (also 1e3, .5, -2). */
const SECONDS = /^[+-]?(\d+(?:\.\d*)?|\.\d+)(e[+-]?\d+)?$/i;
/** Numbers at or above this are taken as Unix epoch seconds (after 2001-09-09) and rebased like dates. */
const EPOCH = 1e9;
/** Numbers at or above this are taken as Unix epoch milliseconds (after 2001-09-09). */
const EPOCH_MS = 1e12;

/** A time zone at the end of a date: Z, an offset (+01:00, -0500), or a name the date parser knows (UTC, GMT, EST…). */
const ZONE = /(?:\dZ|[+-]\d{2}:?\d{2}|\b(?:UTC|GMT|UT|[ECMP][SD]T)(?:[+-]\d{1,4})?)$/i;
/** An ISO date and time without a zone ("2026-03-08 01:30:00", "2026-03-08T01:30"). */
const ISO_LOCAL = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)$/;

/**
 * Milliseconds since the epoch of a date. A date without a time zone is read
 * as UTC, not in the zone of the machine running the code, so durations across
 * a change to or from summer time are the same everywhere.
 */
function dateMs(v: string): number {
  const s = v.trim();
  if (ZONE.test(s)) return Date.parse(s);
  const iso = ISO_LOCAL.exec(s);
  if (iso) return Date.parse(`${iso[1]}T${iso[2]}Z`);
  // A date alone in ISO form is already UTC; other forms get the zone added.
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return Date.parse(s);
  const utc = Date.parse(`${s} UTC`);
  if (!Number.isNaN(utc)) return utc;
  // A form that takes no zone: its wall-clock reading, as UTC.
  const local = Date.parse(s);
  if (Number.isNaN(local)) return local;
  const d = new Date(local);
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds(), d.getMilliseconds());
}

/** A date written with slashes and the year last: 5/1/2026, 05/01/2026 07:42. */
const SLASH_DATE = /^(\d{1,2})\/(\d{1,2})\/(\d{4}\b.*)$/;

/**
 * Whether a column of slash dates is day-first or month-first. One date with a
 * first number over 12 (31/12/2026) makes the column day-first; one with a
 * second number over 12 (12/31/2026) makes it month-first; both in one column
 * is an error naming the two lines. When every date fits either order the
 * column is read month-first, as the date parser reads it.
 */
function slashOrder(rows: readonly { cells: string[]; line: number }[], col: number): 'day' | 'month' {
  let day: number | undefined;
  let month: number | undefined;
  for (const r of rows) {
    const m = SLASH_DATE.exec(r.cells[col]?.trim() ?? '');
    if (!m) continue;
    if (day === undefined && Number(m[1]) > 12) day = r.line;
    if (month === undefined && Number(m[2]) > 12) month = r.line;
    if (day !== undefined && month !== undefined)
      throw new Error(`readEventLog: the dates mix day-first (line ${day}) and month-first (line ${month}) order; write them all one way, ideally as ISO dates (2026-12-31 07:42)`);
  }
  return day !== undefined ? 'day' : 'month';
}

function minOf(xs: readonly number[]): number {
  let m = Infinity;
  for (const x of xs) if (x < m) m = x;
  return m;
}

/**
 * An OCEL 1.0 JSON log ("ocel:events" and "ocel:objects", maps keyed by id) in
 * the OCEL 2.0 shape: each event's "ocel:omap" becomes its relationships, with
 * no qualifier (so the load is the first related object that is not
 * equipment). A malformed event throws naming its id.
 */
function ocel1(o: Record<string, unknown>): Partial<OcelLog> {
  const map = (k: string) => {
    const v = o[k];
    if (v === undefined) return [];
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(`readEventLog: OCEL 1.0 "${k}" must be an object keyed by id, got ${Array.isArray(v) ? 'a list' : v === null ? 'null' : typeof v}`);
    return Object.entries(v as Record<string, unknown>);
  };
  const objects = map('ocel:objects').map(([id, x]) => ({ id, type: String((x as Record<string, unknown> | null)?.['ocel:type'] ?? '') }));
  const events = map('ocel:events').map(([id, x]) => {
    if (!x || typeof x !== 'object' || Array.isArray(x)) throw new Error(`readEventLog: OCEL 1.0 event "${id}" is not an object`);
    const e = x as Record<string, unknown>;
    const omap = e['ocel:omap'] ?? [];
    if (!Array.isArray(omap) || omap.some((r) => typeof r !== 'string')) throw new Error(`readEventLog: OCEL 1.0 event "${id}": "ocel:omap" must be a list of object ids (strings)`);
    return { id, type: e['ocel:activity'] as string, time: e['ocel:timestamp'] as string, attributes: [], relationships: (omap as string[]).map((objectId) => ({ objectId, qualifier: '' })) };
  });
  return { objects, events };
}

/**
 * CSV header names for each field, most specific first: a header with names
 * from both groups of a field (`case` and `id`) takes the first group's; two
 * names from one group (`time` and `timestamp`) are an error unless
 * `columns` says which to read.
 */
const ALIASES: Record<keyof LogEvent, string[][]> = {
  t: [['t', 'time', 'timestamp', 'time:timestamp', 'ocel:timestamp']],
  load: [['load', 'case', 'case:concept:name', 'case_id', 'caseid'], ['id', 'object']],
  kind: [['kind', 'object_type'], ['type']],
  at: [['at', 'resource', 'org:resource', 'location', 'station', 'equipment']],
  event: [['event', 'activity', 'concept:name', 'ocel:activity']],
};
const FIELDS = ['t', 'load', 'kind', 'at', 'event'] as const;
const FIELD_NAMES: Record<keyof LogEvent, string> = { t: 'time (t)', load: 'load or case (load)', kind: 'load kind (kind)', at: 'place (at)', event: 'activity (event)' };

/** Options for `readEventLog`. */
export interface ReadEventLogOptions {
  /**
   * The CSV column to read for a field, by its header (case ignored), e.g.
   * `{ load: 'case', t: 'timestamp' }`: for a header with two columns that
   * could be one field (`time` and `timestamp`), or a name not recognised.
   * Fields left out are found by their usual names. A column can be named
   * for one field only. Only for CSV.
   */
  columns?: Partial<Record<keyof LogEvent, string>>;
}

function checkReadOptions(o: unknown): ReadEventLogOptions {
  if (!o || typeof o !== 'object' || Array.isArray(o)) throw new Error(`readEventLog: options must be an object { columns }, got ${o === null ? 'null' : Array.isArray(o) ? 'a list' : typeof o}`);
  assertKnownKeys(o, ['columns'], 'readEventLog');
  const c = (o as ReadEventLogOptions).columns;
  if (c === undefined) return {};
  if (!c || typeof c !== 'object' || Array.isArray(c)) throw new Error(`readEventLog: columns must be an object such as { load: "case", t: "timestamp" }, got ${c === null ? 'null' : Array.isArray(c) ? 'a list' : typeof c}`);
  assertKnownKeys(c, FIELDS, 'readEventLog: columns', 'field');
  for (const [k, v] of Object.entries(c)) if (v !== undefined && (typeof v !== 'string' || !v.trim())) throw new Error(`readEventLog: columns.${k} must be a column name (a non-empty string), got ${JSON.stringify(v) ?? String(v)}`);
  // One column is read as one field.
  const seen = new Map<string, string>();
  for (const [k, v] of Object.entries(c)) {
    if (v === undefined) continue;
    const key = (v as string).trim().toLowerCase();
    const first = seen.get(key);
    if (first !== undefined) throw new Error(`readEventLog: columns.${first} and columns.${k} both name the column "${(v as string).trim()}"; a column can be read as one field only`);
    seen.set(key, k);
  }
  return o as ReadEventLogOptions;
}

/** The index of each field's column in a CSV header (-1 when it has none). */
function columnsOf(cells: readonly string[], named: ReadEventLogOptions['columns'] = {}): Record<keyof LogEvent, number> {
  const lower = cells.map((h) => h.trim().toLowerCase());
  const out = {} as Record<keyof LogEvent, number>;
  for (const k of FIELDS) {
    const want = named[k];
    if (want !== undefined) {
      const i = lower.indexOf(want.trim().toLowerCase());
      if (i < 0) throw new Error(`readEventLog: columns.${k} is "${want}", but the header has no such column (it has ${cells.map((h) => `"${h.trim()}"`).join(', ')})`);
      out[k] = i;
      continue;
    }
    out[k] = -1;
    for (const group of ALIASES[k]) {
      const found = lower.flatMap((h, i) => (group.includes(h) ? [i] : []));
      if (found.length > 1) {
        const names = found.map((i) => cells[i]!.trim());
        const twice = names.find((h, j) => names.findIndex((x) => x.toLowerCase() === h.toLowerCase()) !== j);
        if (twice !== undefined) throw new Error(`readEventLog: the header has two columns named "${twice}"; rename one`);
        throw new Error(
          `readEventLog: columns ${names.map((h) => `"${h}"`).join(' and ')} could each be the ${FIELD_NAMES[k]}; say which to read with readEventLog(text, { columns: { ${k}: ${names.map((h) => `"${h}"`).join(' or ')} } })`,
        );
      }
      if (found.length) {
        out[k] = found[0]!;
        break;
      }
    }
  }
  // A column named for one field is not also read as another (columns: { load: "id" } with a "case" column too).
  for (const k of FIELDS)
    if (named[k] === undefined && out[k] >= 0 && FIELDS.some((j) => j !== k && named[j] !== undefined && out[j] === out[k])) out[k] = -1;
  return out;
}

/**
 * Read an event log: CSV (columns t/time/timestamp, load/case, at/resource,
 * event/activity, optional kind; comma, semicolon or tab separated), OCEL 2.0
 * JSON or OCEL 1.0 JSON (each event's first related non-equipment object is
 * the load, unless OCEL 2.0 qualifiers say otherwise). Sorted by
 * time. When a CSV header has two columns that could be one field (`time`
 * and `timestamp`) it throws naming them; `columns` says which to read. A
 * specific name wins over a generic one: `case` over `id` for the load, `kind`
 * over `type`. CSV timestamps are all seconds or all dates (a mix is an
 * error): dates, seconds of 1e9 or more (Unix epoch seconds) and numbers of
 * 1e12 or more (Unix epoch milliseconds) are returned in seconds from the
 * earliest event; smaller seconds (simulated time) are kept as given; a column
 * mixing these kinds of number is an error. OCEL times are dates (a plain
 * number is an error), always from the earliest event. A short row or an
 * unclosed quote throws with its line number. Slash dates (05/01/2026) are
 * month-first unless a date in the column has a first number over 12
 * (31/12/2026), which makes the whole column day-first; a column that has both
 * kinds is an error.
 */
export function readEventLog(text: string): LogEvent[];
export function readEventLog(text: string, opts: ReadEventLogOptions): LogEvent[];
export function readEventLog(text: string, opts: ReadEventLogOptions = {}): LogEvent[] {
  const named = checkReadOptions(opts).columns;
  const trimmed = text.trimStart();
  if (trimmed.startsWith('[') && isJsonList(trimmed)) throw new Error('readEventLog: this JSON is a list, not an OCEL 2.0 log (an object with "objectTypes", "eventTypes", "objects" and "events"). Give OCEL 2.0 JSON or CSV.');
  let out: LogEvent[];
  if (trimmed.startsWith('{')) {
    if (named && Object.keys(named).length) throw new Error('readEventLog: columns is for CSV; this is OCEL JSON, whose fields have fixed names');
    let o: Partial<OcelLog>;
    try {
      o = JSON.parse(trimmed) as Partial<OcelLog>;
    } catch (e) {
      throw new Error(`readEventLog: the text starts with "{" but is not valid JSON (${e instanceof Error ? e.message : String(e)})`);
    }
    // OCEL 1.0 JSON ("jsonocel", as many published logs are) keeps events and
    // objects as maps keyed by id, with "ocel:"-prefixed fields and no
    // qualifiers: read it as the OCEL 2.0 shape below.
    if (o && typeof o === 'object' && !Array.isArray(o) && 'ocel:events' in o) o = ocel1(o as Record<string, unknown>);
    // Only OCEL 2.0 JSON is read (it has some of objectTypes, eventTypes, objects
    // and events, each a list): any other JSON is an error, not an empty log.
    const OCEL =['objectTypes', 'eventTypes', 'objects', 'events'] as const;
    const isOcel = !!o && typeof o === 'object' && !Array.isArray(o) && OCEL.some((k) => k in o) && OCEL.every((k) => o[k] === undefined || Array.isArray(o[k]));
    if (!isOcel)
      throw new Error(
        `readEventLog: this JSON is not an OCEL 2.0 log: expected lists "objectTypes", "eventTypes", "objects" and "events" (found ${o && typeof o === 'object' && !Array.isArray(o) ? Object.keys(o).slice(0, 8).map((k) => `"${k}": ${Array.isArray((o as Record<string, unknown>)[k]) ? 'list' : typeof (o as Record<string, unknown>)[k]}`).join(', ') || 'no keys' : Array.isArray(o) ? 'a list' : typeof o}). Give OCEL 2.0 JSON or CSV.`,
      );
    const objects = (o.objects ?? []).filter((x): x is OcelLog['objects'][number] => !!x && typeof x === 'object');
    const events = o.events ?? [];
    const types = new Map(objects.map((x) => [x.id, x.type]));
    const names = new Map(objects.filter((x) => x.type === 'equipment').map((x) => [x.id, String(x.attributes?.find((a) => a.name === 'name')?.value ?? x.id)]));
    const raw = events.map((e, i) => {
      if (!e || typeof e !== 'object') throw new Error(`readEventLog: events[${i}] is not an event object`);
      if (typeof e.type !== 'string' || !e.type) throw new Error(`readEventLog: events[${i}]${typeof e.id === 'string' ? ` (${e.id})` : ''} has no "type" (the activity), got ${JSON.stringify(e.type) ?? 'nothing'}`);
      if (e.relationships !== undefined && !Array.isArray(e.relationships)) throw new Error(`readEventLog: events[${i}] (${e.id}): "relationships" must be a list`);
      const rel = e.relationships ?? [];
      rel.forEach((r, j) => {
        if (!r || typeof r !== 'object' || typeof r.objectId !== 'string' || typeof r.qualifier !== 'string')
          throw new Error(`readEventLog: events[${i}] (${e.id}): relationships[${j}] must be an object { objectId, qualifier } with two strings, got ${r === null ? 'null' : JSON.stringify(r)}`);
      });
      // The qualifiers toOcel writes ("load", "at") decide first; other logs fall back to the object types.
      const at = rel.find((r) => r.qualifier === 'at') ?? rel.find((r) => types.get(r.objectId) === 'equipment');
      const load = rel.find((r) => r.qualifier === 'load') ?? rel.find((r) => r !== at && types.get(r.objectId) !== 'equipment') ?? rel[0];
      const id = load?.objectId ?? '';
      if (e.time === undefined || e.time === null || e.time === '') throw new Error(`readEventLog: events[${i}] (${e.id}) has no "time"`);
      // OCEL times are dates: a plain number (12, "1767225600") is refused whatever its size,
      // not read as a date by some numbers and refused for others.
      if (typeof e.time === 'number' || (typeof e.time === 'string' && SECONDS.test(e.time.trim())))
        throw new Error(`readEventLog: events[${i}] (${e.id}): time ${JSON.stringify(e.time)} is a number; OCEL times are dates, such as "2026-01-01T06:00:00Z"`);
      const ms = dateMs(String(e.time));
      if (Number.isNaN(ms)) throw new Error(`readEventLog: events[${i}] (${e.id}): time "${e.time}" is not a date`);
      return { ms, load: id.replace(/^load-/, ''), kind: types.get(id) ?? 'load', at: at ? (names.get(at.objectId) ?? at.objectId) : '', event: e.type };
    });
    const t0 = minOf(raw.map((r) => r.ms));
    out = raw.map((r) => ({ t: (r.ms - t0) / 1000, load: r.load, kind: r.kind, at: r.at, event: r.event }));
  } else {
    const [head, ...rows] = csvRows(text, delimiterOf(text), 'readEventLog');
    if (!head) return [];
    const ci = columnsOf(head.cells, named);
    for (const k of ['t', 'load', 'event'] as const) if (ci[k] < 0) throw new Error(`readEventLog: no ${k} column (one of ${ALIASES[k].flat().join(', ')}, or name it with columns: { ${k}: "…" })`);
    const need = Math.max(ci.t, ci.load, ci.kind, ci.at, ci.event) + 1;
    let numeric = 0;
    const scale: (number | undefined)[] = [];
    const order = slashOrder(rows, ci.t);
    const times = rows.map((r) => {
      if (r.cells.length < need) throw new Error(`readEventLog: line ${r.line}: ${r.cells.length} fields, expected at least ${need} (header: ${head.cells.length})`);
      let v = r.cells[ci.t]!.trim();
      // Day-first dates (31/12/2026) are put in the month-first order the date parser reads.
      if (order === 'day') v = v.replace(SLASH_DATE, (_, d: string, m: string, rest: string) => `${m}/${d}/${rest}`);
      if (SECONDS.test(v)) {
        numeric++;
        const n = Number(v);
        // Seconds of simulated time, Unix epoch seconds, or Unix epoch milliseconds.
        const kind = n >= EPOCH_MS ? 2 : n >= EPOCH ? 1 : 0;
        if (scale[kind] === undefined) scale[kind] = r.line;
        const ms = kind === 2 ? n : n * 1000;
        if (!Number.isFinite(ms)) throw new Error(`readEventLog: line ${r.line}: timestamp "${v}" is too large to be a time`);
        return ms;
      }
      const ms = dateMs(v);
      if (Number.isNaN(ms)) throw new Error(`readEventLog: line ${r.line}: timestamp "${v}" is neither seconds nor a date`);
      return ms;
    });
    if (numeric && numeric < rows.length) {
      const i = rows.findIndex((r) => !SECONDS.test(r.cells[ci.t]!.trim()));
      const j = rows.findIndex((r) => SECONDS.test(r.cells[ci.t]!.trim()));
      throw new Error(`readEventLog: timestamps mix seconds (line ${rows[j]!.line}) and dates (line ${rows[i]!.line}); use one format`);
    }
    const kinds = scale.flatMap((line, k) => (line === undefined ? [] : [[k, line] as const]));
    if (kinds.length > 1) {
      const name = ['seconds of simulated time (under 1e9)', 'Unix epoch seconds (1e9 or more)', 'Unix epoch milliseconds (1e12 or more)'];
      throw new Error(`readEventLog: timestamps mix ${kinds.map(([k, line]) => `${name[k]} (line ${line})`).join(' and ')}; use one kind of number`);
    }
    // Dates and epoch seconds or milliseconds are rebased to the earliest event;
    // small seconds (simulated time) are kept as they are.
    const t0 = minOf(times);
    const base = numeric && scale[0] !== undefined ? 0 : t0;
    out = rows.map((r, i) => ({ t: (times[i]! - base) / 1000, load: r.cells[ci.load]!, kind: ci.kind >= 0 ? r.cells[ci.kind]! : 'load', at: ci.at >= 0 ? r.cells[ci.at]! : '', event: r.cells[ci.event]! }));
  }
  return out.map((e, i) => [e, i] as const).sort((a, b) => a[0].t - b[0].t || a[1] - b[1]).map(([e]) => e);
}

/** Matches an event by where and what (either may be left out; any other key is an error). */
export interface EventMatch {
  at?: string;
  event?: string;
}
const matches = (e: LogEvent, m: EventMatch) => (m.at === undefined || e.at === m.at) && (m.event === undefined || e.event === m.event);
/** A match must be { at?, event? } with strings: a misspelt key ("att") would otherwise match every event. */
function checkMatch(m: unknown, where: string): void {
  if (!m || typeof m !== 'object' || Array.isArray(m)) throw new Error(`${where}: expected a match { at, event }, got ${m === null ? 'null' : Array.isArray(m) ? 'a list' : typeof m}`);
  assertKnownKeys(m, ['at', 'event'], where, 'key');
  for (const k of ['at', 'event'] as const) {
    const v = (m as EventMatch)[k];
    if (v !== undefined && typeof v !== 'string') throw new Error(`${where}: ${k} must be a string, got ${typeof v}`);
  }
}

/** Seconds between successive matching events (e.g. arrivals: `{ at: 'in', event: 'created' }`). */
export function interarrivals(events: readonly LogEvent[], m: EventMatch): number[] {
  checkMatch(m, 'interarrivals');
  const ts = events.filter((e) => matches(e, m)).map((e) => e.t);
  return ts.slice(1).map((t, i) => t - ts[i]!);
}

/**
 * For each load, seconds from a `from` event to the next `to` event after it
 * (e.g. process times: from `{ at: 'pick1', event: 'enter' }` to `{ at: 'pick1', event: 'processed' }`).
 */
export function durations(events: readonly LogEvent[], from: EventMatch, to: EventMatch): number[] {
  checkMatch(from, 'durations: from');
  checkMatch(to, 'durations: to');
  const open = new Map<string, number>();
  const out: number[] = [];
  for (const e of events) {
    if (open.has(e.load) && matches(e, to)) {
      out.push(e.t - open.get(e.load)!);
      open.delete(e.load);
    } else if (matches(e, from)) open.set(e.load, e.t);
  }
  return out;
}
