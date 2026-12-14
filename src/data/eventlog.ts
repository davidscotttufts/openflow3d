import { assertKnownKeys } from '../core/keys.js';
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

/** The delimiter of a CSV header line: the most frequent of comma, semicolon and tab outside quotes. */
function delimiterOf(text: string): string {
  const counts: Record<string, number> = { ',': 0, ';': 0, '\t': 0 };
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === '"') q = !q;
    else if (!q && (c === '\n' || c === '\r')) break;
    else if (!q && c in counts) counts[c]!++;
  }
  const [best, n] = Object.entries(counts).sort((x, y) => y[1] - x[1])[0]!;
  return n > 0 ? best : ',';
}

/** True if the text is a JSON list (a CSV whose first header starts with "[" is not). */
function isJsonList(text: string): boolean {
  try {
    return Array.isArray(JSON.parse(text));
  } catch {
    return false;
  }
}

/** CSV rows with the 1-based line each starts on. Throws on an unclosed quote. */
function csvRows(text: string, sep: string): { cells: string[]; line: number }[] {
  const rows: { cells: string[]; line: number }[] = [];
  let row: string[] = [];
  let cell = '';
  let q = false;
  let line = 1;
  let rowLine = 1;
  let quoteLine = 1;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (q) {
      if (c === '"' && text[i + 1] === '"') (cell += '"'), i++;
      else if (c === '"') q = false;
      else {
        if (c === '\n') line++;
        cell += c;
      }
    } else if (c === '"') (q = true), (quoteLine = line);
    else if (c === sep) row.push(cell), (cell = '');
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      if (row.some((x) => x !== '')) rows.push({ cells: row, line: rowLine });
      row = [];
      cell = '';
      rowLine = ++line;
    } else cell += c;
  }
  if (q) throw new Error(`readEventLog: line ${quoteLine}: a quoted field is never closed`);
  row.push(cell);
  if (row.some((x) => x !== '')) rows.push({ cells: row, line: rowLine });
  return rows;
}

/** Seconds as a plain number (also 1e3, .5, -2). */
const SECONDS = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;
/** Numbers at or above this are taken as Unix epoch seconds (after 2001-09-09) and rebased like dates. */
const EPOCH = 1e9;

function minOf(xs: readonly number[]): number {
  let m = Infinity;
  for (const x of xs) if (x < m) m = x;
  return m;
}

const ALIASES: Record<keyof LogEvent, string[]> = {
  t: ['t', 'time', 'timestamp', 'time:timestamp', 'ocel:timestamp'],
  load: ['load', 'case', 'case:concept:name', 'case_id', 'caseid', 'id', 'object'],
  kind: ['kind', 'type', 'object_type'],
  at: ['at', 'resource', 'org:resource', 'location', 'station', 'equipment'],
  event: ['event', 'activity', 'concept:name', 'ocel:activity'],
};

/**
 * Read an event log: CSV (columns t/time/timestamp, load/case, at/resource,
 * event/activity, optional kind; comma, semicolon or tab separated) or OCEL 2.0
 * JSON (each event's first related non-equipment object is the load). Sorted by
 * time. CSV timestamps are all seconds or all dates (a mix is an error): dates,
 * and seconds of 1e9 or more (Unix epoch seconds), are returned in seconds from
 * the earliest event; smaller seconds (simulated time) are kept as given. OCEL
 * times are always from the earliest event. A short row or an unclosed quote
 * throws with its line number.
 */
export function readEventLog(text: string): LogEvent[] {
  // A byte-order mark (Excel's "CSV UTF-8" writes one) is not part of the first header.
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const trimmed = text.trimStart();
  if (trimmed.startsWith('[') && isJsonList(trimmed)) throw new Error('readEventLog: this JSON is a list, not an OCEL 2.0 log (an object with "objectTypes", "eventTypes", "objects" and "events"). Give OCEL 2.0 JSON or CSV.');
  let out: LogEvent[];
  if (trimmed.startsWith('{')) {
    let o: Partial<OcelLog>;
    try {
      o = JSON.parse(trimmed) as Partial<OcelLog>;
    } catch (e) {
      throw new Error(`readEventLog: the text starts with "{" but is not valid JSON (${e instanceof Error ? e.message : String(e)})`);
    }
    // Only OCEL 2.0 JSON is read (it has some of objectTypes, eventTypes, objects
    // and events, each a list): any other JSON is an error, not an empty log.
    const OCEL = ['objectTypes', 'eventTypes', 'objects', 'events'] as const;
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
      const ms = Date.parse(e.time);
      if (Number.isNaN(ms)) throw new Error(`readEventLog: events[${i}] (${e.id}): time "${e.time}" is not a date`);
      return { ms, load: id.replace(/^load-/, ''), kind: types.get(id) ?? 'load', at: at ? (names.get(at.objectId) ?? at.objectId) : '', event: e.type };
    });
    const t0 = minOf(raw.map((r) => r.ms));
    out = raw.map((r) => ({ t: (r.ms - t0) / 1000, load: r.load, kind: r.kind, at: r.at, event: r.event }));
  } else {
    const [head, ...rows] = csvRows(text, delimiterOf(text));
    if (!head) return [];
    const lower = head.cells.map((h) => h.trim().toLowerCase());
    const col = (k: keyof LogEvent) => lower.findIndex((h) => ALIASES[k].includes(h));
    const ci = { t: col('t'), load: col('load'), kind: col('kind'), at: col('at'), event: col('event') };
    for (const k of ['t', 'load', 'event'] as const) if (ci[k] < 0) throw new Error(`readEventLog: no ${k} column (one of ${ALIASES[k].join(', ')})`);
    const need = Math.max(ci.t, ci.load, ci.kind, ci.at, ci.event) + 1;
    let numeric = 0;
    const times = rows.map((r) => {
      if (r.cells.length < need) throw new Error(`readEventLog: line ${r.line}: ${r.cells.length} fields, expected at least ${need} (header: ${head.cells.length})`);
      const v = r.cells[ci.t]!.trim();
      if (SECONDS.test(v)) {
        numeric++;
        const ms = Number(v) * 1000;
        if (!Number.isFinite(ms)) throw new Error(`readEventLog: line ${r.line}: timestamp "${v}" is too large to be a time`);
        return ms;
      }
      const ms = Date.parse(v);
      if (Number.isNaN(ms)) throw new Error(`readEventLog: line ${r.line}: timestamp "${v}" is neither seconds nor a date`);
      return ms;
    });
    if (numeric && numeric < rows.length) {
      const i = rows.findIndex((r) => !SECONDS.test(r.cells[ci.t]!.trim()));
      const j = rows.findIndex((r) => SECONDS.test(r.cells[ci.t]!.trim()));
      throw new Error(`readEventLog: timestamps mix seconds (line ${rows[j]!.line}) and dates (line ${rows[i]!.line}); use one format`);
    }
    // Dates and epoch seconds are rebased to the earliest event; small seconds
    // (simulated time) are kept as they are.
    const t0 = minOf(times);
    const base = numeric && t0 < EPOCH * 1000 ? 0 : t0;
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
