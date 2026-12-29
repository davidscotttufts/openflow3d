/**
 * A location system's table export (CSV) as a recording: one row per
 * position, with a header naming the columns. Commas, semicolons or tabs; with
 * semicolons or tabs a decimal comma is read too. No DOM, no file access.
 */
import { assertKnownKeys } from '../core/keys.js';
import type { TrackPoint, TracksRecording } from './recording.js';

export interface ReadTracksCsvOptions {
  /** The unit of x, y and z: metres (default), centimetres, millimetres, feet, or metres per unit as a number. */
  unit?: 'm' | 'cm' | 'mm' | 'ft' | number;
  /** Where the table's (0, 0) is in the plant, [x, z] metres. Default [0, 0]. */
  origin?: readonly [number, number];
  /**
   * Turn the table's y over (z = origin z − y): for a location system whose
   * y points the other way across the floor from the plant's z. Default false.
   */
  mirror?: boolean;
  /** The recording's name and source. */
  name?: string;
  source?: string;
  /** Most rows read. Default 1,000,000. */
  maxRows?: number;
}

/** What `readTracksCsv` gives: the recording, and how many rows it left out and why (the first few). */
export interface TracksCsvResult {
  recording: TracksRecording;
  /** Rows read into the recording. */
  rows: number;
  /** Rows left out (blank lines are not counted). */
  skipped: number;
  /** Up to 20 of the rows left out: the line number (1 is the header) and why. */
  problems: { line: number; message: string }[];
}

const UNITS: Record<string, number> = { m: 1, cm: 0.01, mm: 0.001, ft: 0.3048 };
const COLUMNS: Record<'time' | 'tag' | 'x' | 'y' | 'z', readonly string[]> = {
  time: ['time', 't', 'timestamp', 'ts', 'seconds'],
  tag: ['tag', 'id', 'tag_id', 'tagid', 'name', 'object'],
  x: ['x'],
  y: ['y'],
  z: ['z', 'height', 'h'],
};

/** Split one line at `sep`, with double-quoted fields ("" for a quote). */
function split(line: string, sep: string): string[] {
  const out: string[] = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (q) {
      if (c === '"' && line[i + 1] === '"') (cur += '"'), i++;
      else if (c === '"') q = false;
      else cur += c;
    } else if (c === '"') q = true;
    else if (c === sep) out.push(cur.trim()), (cur = '');
    else cur += c;
  }
  out.push(cur.trim());
  return out;
}

/**
 * Read a table of positions into a recording (`{ tracks: 1, points }`).
 * The header names the columns, in any order and case: time (`time`, `t`,
 * `timestamp`: seconds, or ISO 8601 date-times, which count from the earliest
 * row; a date-time with no offset such as `Z` or `+02:00` is read as UTC, so
 * the result does not depend on the machine's time zone), tag (`tag`, `id`, `name`), `x`, `y` (across the floor) and optionally
 * `z` (height). Each tag's positions are put in time order. A row with a
 * missing or unreadable value is left out and counted.
 *
 * ```ts
 * const { recording, skipped } = readTracksCsv(text, { unit: 'mm', origin: [12, 4] });
 * ```
 */
export function readTracksCsv(text: string, opts: ReadTracksCsvOptions = {}): TracksCsvResult {
  if (typeof text !== 'string') throw new TypeError('readTracksCsv: text must be a string');
  if (opts === null || typeof opts !== 'object' || Array.isArray(opts)) throw new TypeError('readTracksCsv: options must be an object { unit?, origin?, mirror?, name?, source?, maxRows? }');
  assertKnownKeys(opts, ['unit', 'origin', 'mirror', 'name', 'source', 'maxRows'], 'readTracksCsv');
  const k = typeof opts.unit === 'number' ? opts.unit : UNITS[opts.unit ?? 'm'];
  if (!(typeof k === 'number' && k > 0 && Number.isFinite(k))) throw new RangeError(`readTracksCsv: unit must be "m", "cm", "mm", "ft" or metres per unit above 0, got ${JSON.stringify(opts.unit)}`);
  const origin: unknown = opts.origin ?? [0, 0];
  if (!(Array.isArray(origin) && origin.length === 2 && origin.every((v) => typeof v === 'number' && Number.isFinite(v))))
    throw new RangeError(`readTracksCsv: origin must be [x, z], two finite numbers in metres, got ${JSON.stringify(opts.origin)}`);
  const [ox, oz] = origin as [number, number];
  const maxRows = opts.maxRows ?? 1_000_000;
  if (!(typeof maxRows === 'number' && Number.isInteger(maxRows) && maxRows >= 0)) throw new RangeError(`readTracksCsv: maxRows must be a whole number, 0 or more, got ${JSON.stringify(opts.maxRows)}`);
  const lines = text.replace(/^﻿/, '').split(/\r?\n/);
  const head = lines.findIndex((l) => l.trim() !== '');
  if (head < 0) throw new Error('readTracksCsv: the table is empty; it needs a header such as time,tag,x,y');
  const h = lines[head]!;
  const sep = [',', ';', '\t'].reduce((a, b) => (h.split(b).length > h.split(a).length ? b : a));
  const names = split(h, sep).map((x) => x.toLowerCase());
  const col = Object.fromEntries(Object.entries(COLUMNS).map(([key, alias]) => [key, names.findIndex((n) => alias.includes(n))])) as Record<keyof typeof COLUMNS, number>;
  const missing = (['time', 'tag', 'x', 'y'] as const).filter((c) => col[c] < 0);
  if (missing.length) throw new Error(`readTracksCsv: the header has no ${missing.join(', ')} column (it has: ${names.join(', ')}); name them time, tag, x and y (z optional)`);
  const num = (v: string | undefined) => {
    if (v === undefined || v === '') return NaN;
    return Number(sep !== ',' ? v.replace(',', '.') : v);
  };
  const rows: { tag: string; t: number; x: number; z: number; y?: number }[] = [];
  const problems: { line: number; message: string }[] = [];
  let skipped = 0;
  const skip = (line: number, message: string) => {
    skipped++;
    if (problems.length < 20) problems.push({ line, message });
  };
  let anyDate = false;
  let anyNumber = false;
  for (let i = head + 1; i < lines.length; i++) {
    const l = lines[i]!;
    if (l.trim() === '') continue;
    if (rows.length >= maxRows) {
      skip(i + 1, `over maxRows (${maxRows})`);
      continue;
    }
    const f = split(l, sep);
    const tag = f[col.tag];
    if (!tag) {
      skip(i + 1, 'no tag');
      continue;
    }
    const tv = f[col.time] ?? '';
    let t = num(tv);
    let date = false;
    if (!Number.isFinite(t) && /^\d{4}-\d\d-\d\d[T ]\d/.test(tv)) {
      // A date-time with no offset (Z, +02:00, -0500) is UTC, so the result does not depend on the machine's time zone.
      const iso = tv.replace(' ', 'T');
      t = Date.parse(/(?:Z|[+-]\d\d(?::?\d\d)?)$/i.test(iso) ? iso : `${iso}Z`) / 1000;
      date = true;
    }
    const x = num(f[col.x]);
    const y = num(f[col.y]);
    const z = col.z >= 0 ? num(f[col.z]) : undefined;
    if (!Number.isFinite(t)) {
      skip(i + 1, `time "${tv}" is not seconds or an ISO 8601 date-time`);
      continue;
    }
    if (!Number.isFinite(x) || !Number.isFinite(y) || (z !== undefined && f[col.z] !== '' && !Number.isFinite(z))) {
      skip(i + 1, 'x, y or z is not a number');
      continue;
    }
    if (date) anyDate = true;
    else anyNumber = true;
    rows.push({ tag, t, x: ox + x * k + 0, z: (opts.mirror ? oz - y * k : oz + y * k) + 0, ...(z !== undefined && Number.isFinite(z) && { y: z * k + 0 }) });
  }
  if (anyDate && anyNumber) throw new Error('readTracksCsv: the time column mixes seconds and date-times; use one or the other');
  let t0 = anyDate ? Infinity : 0;
  if (anyDate) for (const r of rows) t0 = Math.min(t0, r.t);
  // A Map, so a tag such as "__proto__", "constructor" or "toString" is a tag like any other.
  const byTag = new Map<string, TrackPoint[]>();
  for (const r of rows) {
    const p: TrackPoint = [Math.round((r.t - t0) * 1e6) / 1e6, r.x, r.z];
    if (r.y !== undefined) p.push(r.y);
    let list = byTag.get(r.tag);
    if (!list) byTag.set(r.tag, (list = []));
    list.push(p);
  }
  // A stable sort: positions with the same time keep the table's order.
  for (const list of byTag.values()) list.sort((a, b) => a[0] - b[0]);
  // Object.fromEntries defines each tag as an own property (a "__proto__" tag too).
  const points: Record<string, TrackPoint[]> = Object.fromEntries(byTag);
  const recording: TracksRecording = { tracks: 1, ...(opts.name && { name: opts.name }), ...(opts.source && { source: opts.source }), points };
  return { recording, rows: rows.length, skipped, problems };
}
