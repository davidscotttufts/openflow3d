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

const startMs = (o: LogOptions) => (o.start === undefined ? Date.UTC(2026, 0, 1) : new Date(o.start).getTime());
const iso = (base: number, t: number) => new Date(base + Math.round(t * 1000)).toISOString();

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
  const base = startMs(opts);
  const objects = new Map<string, OcelLog['objects'][number]>();
  const kinds = new Set<string>();
  const types = new Set<string>();
  for (const e of events) {
    kinds.add(e.kind);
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
      time: iso(base, e.t),
      attributes: [],
      relationships: [
        { objectId: `load-${e.load}`, qualifier: 'load' },
        { objectId: `eq-${e.at}`, qualifier: 'at' },
      ],
    })),
  };
}

const xml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!);

/**
 * An event log as XES (IEEE 1849): one trace per load, events with
 * concept:name (the event), org:resource (where) and time:timestamp.
 */
export function toXes(events: readonly LogEvent[], opts: LogOptions = {}): string {
  const base = startMs(opts);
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
        `      <date key="time:timestamp" value="${iso(base, e.t)}"/>`,
        '    </event>',
      );
    out.push('  </trace>');
  }
  out.push('</log>', '');
  return out.join('\n');
}

function csvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (q) {
      if (c === '"' && text[i + 1] === '"') (cell += '"'), i++;
      else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') row.push(cell), (cell = '');
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      if (row.some((x) => x !== '')) rows.push(row);
      row = [];
      cell = '';
    } else cell += c;
  }
  row.push(cell);
  if (row.some((x) => x !== '')) rows.push(row);
  return rows;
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
 * event/activity, optional kind; timestamps as seconds or ISO dates) or OCEL 2.0
 * JSON (each event's first related non-equipment object is the load). Times are
 * returned in seconds from the earliest event. Sorted by time.
 */
export function readEventLog(text: string): LogEvent[] {
  const trimmed = text.trimStart();
  let out: LogEvent[];
  if (trimmed.startsWith('{')) {
    const o = JSON.parse(trimmed) as OcelLog;
    const types = new Map(o.objects.map((x) => [x.id, x.type]));
    const names = new Map(o.objects.filter((x) => x.type === 'equipment').map((x) => [x.id, String(x.attributes?.find((a) => a.name === 'name')?.value ?? x.id)]));
    const raw = o.events.map((e) => {
      const load = e.relationships.find((r) => types.get(r.objectId) !== 'equipment') ?? e.relationships[0];
      const at = e.relationships.find((r) => types.get(r.objectId) === 'equipment');
      const id = load?.objectId ?? '';
      return { ms: Date.parse(e.time), load: id.replace(/^load-/, ''), kind: types.get(id) ?? 'load', at: at ? (names.get(at.objectId) ?? at.objectId) : '', event: e.type };
    });
    const t0 = Math.min(...raw.map((r) => r.ms));
    out = raw.map((r) => ({ t: (r.ms - t0) / 1000, load: r.load, kind: r.kind, at: r.at, event: r.event }));
  } else {
    const [head, ...rows] = csvRows(text);
    if (!head) return [];
    const lower = head.map((h) => h.trim().toLowerCase());
    const col = (k: keyof LogEvent) => lower.findIndex((h) => ALIASES[k].includes(h));
    const ci = { t: col('t'), load: col('load'), kind: col('kind'), at: col('at'), event: col('event') };
    for (const k of ['t', 'load', 'event'] as const) if (ci[k] < 0) throw new Error(`readEventLog: no ${k} column (one of ${ALIASES[k].join(', ')})`);
    const times = rows.map((r) => {
      const v = r[ci.t]!.trim();
      return /^-?\d+(\.\d+)?$/.test(v) ? Number(v) * 1000 : Date.parse(v);
    });
    if (times.some((x) => Number.isNaN(x))) throw new Error('readEventLog: a timestamp is neither seconds nor a date');
    const isSeconds = rows.every((r) => /^-?\d+(\.\d+)?$/.test(r[ci.t]!.trim()));
    const t0 = isSeconds ? 0 : Math.min(...times);
    out = rows.map((r, i) => ({ t: (times[i]! - t0) / 1000, load: r[ci.load]!, kind: ci.kind >= 0 ? r[ci.kind]! : 'load', at: ci.at >= 0 ? r[ci.at]! : '', event: r[ci.event]! }));
  }
  return out.map((e, i) => [e, i] as const).sort((a, b) => a[0].t - b[0].t || a[1] - b[1]).map(([e]) => e);
}

/** Matches an event by where and what (either may be left out). */
export interface EventMatch {
  at?: string;
  event?: string;
}
const matches = (e: LogEvent, m: EventMatch) => (m.at === undefined || e.at === m.at) && (m.event === undefined || e.event === m.event);

/** Seconds between successive matching events (e.g. arrivals: `{ at: 'in', event: 'created' }`). */
export function interarrivals(events: readonly LogEvent[], m: EventMatch): number[] {
  const ts = events.filter((e) => matches(e, m)).map((e) => e.t);
  return ts.slice(1).map((t, i) => t - ts[i]!);
}

/**
 * For each load, seconds from a `from` event to the next `to` event after it
 * (e.g. process times: from `{ at: 'pick1', event: 'enter' }` to `{ at: 'pick1', event: 'processed' }`).
 */
export function durations(events: readonly LogEvent[], from: EventMatch, to: EventMatch): number[] {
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
