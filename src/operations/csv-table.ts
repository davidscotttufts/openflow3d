// Reading the CSV files that other systems export: finding columns by their usual
// names, and times in the ways they are written. For import.ts and arrivals.ts.
import { assertKnownKeys } from '../core/keys.js';
import { csvRows, delimiterOf } from '../data/csv.js';

/** An error with a stable `code` (and the values it names, `params`) beside its message, for pages in other languages. */
export const coded = <E extends Error>(e: E, code: string, params?: Record<string, string | number>): E => Object.assign(e, { code, ...(params && { params }) });

export const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

export interface Table<F extends string> {
  rows: { line: number; get: (f: F) => string }[];
  has: (f: F) => boolean;
  ignored: string[];
}

/** Rows of a CSV whose columns are found by their usual `names`, or by the header given in `own`. */
export function csvTable<F extends string>(who: string, text: string, names: Record<F, readonly string[]>, own: Partial<Record<F, string>>, required: F[]): Table<F> {
  if (typeof text !== 'string') throw coded(new TypeError(`${who} must be CSV text`), 'not-text');
  const t = text.replace(/^﻿/, '');
  const [head, ...rows] = csvRows(t, delimiterOf(t), who);
  if (!head) throw coded(new Error(`${who}: the file is empty`), 'empty-file');
  const heads = head.cells.map((h) => h.trim());
  assertKnownKeys(own, Object.keys(names), `${who} columns`);
  const at = {} as Record<F, number>;
  const taken = new Set<number>();
  const fields = Object.keys(names) as F[];
  for (const f of fields) {
    if (own[f] === undefined) continue;
    at[f] = heads.indexOf(own[f]!);
    if (at[f] < 0) throw coded(new Error(`${who}: there is no column "${own[f]}" (it has ${heads.join(', ')})`), 'no-column', { column: own[f]! });
    taken.add(at[f]);
  }
  for (const f of fields) {
    if (own[f] !== undefined) continue;
    // The first of its names that is there, not the first column that fits: "truck" before "id".
    at[f] = -1;
    for (const n of names[f]) {
      const i = heads.findIndex((h, j) => !taken.has(j) && plain(h) === n);
      if (i < 0) continue;
      at[f] = i;
      taken.add(i);
      break;
    }
  }
  for (const f of required) if (at[f] < 0) throw coded(new Error(`${who}: no ${f} column (one of ${names[f].join(', ')}; or name it in columns). It has ${heads.join(', ')}`), 'missing-column', { field: f });
  return {
    rows: rows.map((r) => ({ line: r.line, get: (f) => (at[f] < 0 ? '' : (r.cells[at[f]] ?? '').trim()) })),
    has: (f) => at[f] >= 0,
    ignored: heads.filter((h, i) => h !== '' && !taken.has(i)),
  };
}

export const DAY = 86_400_000;
/** A moment: on the calendar (ms), on the clock of the first day (s), or plain seconds. */
export type Moment = { date: number; zone?: number } | { clock: number } | { seconds: number };

/** Read a time, or say what is wrong with it. A date without an offset is read as it stands, whatever the zone of this computer. */
export function moment(s: string): Moment | string {
  if (/^(\d+(?:\.\d*)?|\.\d+)$/.test(s)) return Number(s) >= 1e9 ? { date: Number(s) * 1000 } : { seconds: Number(s) };
  const clock = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(s);
  if (clock) {
    const [h, m, sec] = [Number(clock[1]), Number(clock[2]), Number(clock[3] ?? 0)];
    return h < 24 && m < 60 && sec < 60 ? { clock: h * 3600 + m * 60 + sec } : `"${s}" is not a time of day`;
  }
  const d = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?\s*(Z|[+-]\d{2}:?\d{2})?)?$/i.exec(s);
  if (!d) return `"${s}" is not a time this can read: use 2026-03-02 14:30, 14:30 or seconds`;
  const [y, mo, day, h, m, sec] = [1, 2, 3, 4, 5, 6].map((i) => Number(d[i] ?? 0)) as [number, number, number, number, number, number];
  const ms = Date.UTC(y, mo - 1, day, h, m, sec);
  const back = new Date(ms);
  if (back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== day || h > 23 || m > 59 || sec > 59) return `"${s}" is not a date`;
  const zone = d[7] && !/^z$/i.test(d[7]) ? (d[7][0] === '-' ? -1 : 1) * (Number(d[7].slice(1, 3)) * 60 + Number(d[7].slice(-2))) : 0;
  // `zone`: the offset written with it, in minutes (none: read as it stands).
  return d[7] ? { date: ms - zone * 60_000, zone } : { date: ms };
}

/**
 * Seconds of simulated time, or what is wrong with the time. `t0` is the date
 * of time 0 (ms), which a time with a date needs.
 */
export function secondsFrom(t0: number | undefined, s: string, what: string, zone = 0): number | string {
  if (!s) return `has no ${what}`;
  const m = moment(s);
  if (typeof m === 'string') return `${what} ${m}`;
  if ('seconds' in m) return m.seconds;
  // A time of day is on the day the simulation starts, on the start's clock (its offset, `zone` minutes); so is
  // a date written without an offset.
  const local = t0 === undefined ? 0 : t0 + zone * 60_000;
  const t = 'clock' in m ? m.clock - (local % DAY) / 1000 : (m.date - (m.zone === undefined ? zone * 60_000 : 0) - t0!) / 1000;
  return t < 0 ? `${what} ${s} is before the start${t0 === undefined ? '' : ` (${startText(t0, zone).slice(0, 16)}${zoneText(zone)})`}` : t;
}

/** The code of what `secondsFrom` said is wrong with a time: missing, unreadable, bad-date, bad-clock or before-start. */
export const timeCode = (said: string): string =>
  said.startsWith('has no ') ? 'missing' : said.endsWith('or seconds') ? 'unreadable' : said.endsWith('" is not a date') ? 'bad-date' : said.endsWith('" is not a time of day') ? 'bad-clock' : 'before-start';

/** Time 0 on the start's own clock, as 2026-03-02 06:00:00. */
export function startText(t0: number, zone = 0): string {
  return new Date(t0 + zone * 60_000).toISOString().slice(0, 19).replace('T', ' ');
}

/** An offset in minutes as +01:00 (nothing for 0). */
export function zoneText(zone: number): string {
  if (!zone) return '';
  const a = Math.abs(zone);
  return `${zone < 0 ? '-' : '+'}${String(Math.floor(a / 60)).padStart(2, '0')}:${String(a % 60).padStart(2, '0')}`;
}
