import { streamSeed } from '../core/rng.js';
import { csvTable, moment, secondsFrom } from './csv-table.js';
import type { OperationsSpec } from './spec.js';
import type { TruckNews } from './truck.js';

/** What has really become of one booked truck by now. Times are seconds of simulated time. */
export interface TruckArrival {
  /** Its name in the operations file (`<dock or yard>/<n>` for a booking without an `id`). */
  truck: string;
  /** The dock or yard it is booked at, where two have a truck of that name. */
  at?: string;
  /** When it came. */
  came?: number;
  /** It is known not to come any more. Give this or `came`. */
  missing?: boolean;
}

/** The trucks that are booked, as `{ id, at }`. */
function bookings(ops: OperationsSpec): { id: string; at: string }[] {
  const of = (at: string, list: { id?: string }[] | undefined) => (list ?? []).map((a, i) => ({ id: a.id ?? `${at}/${i + 1}`, at }));
  return [...Object.entries(ops.docks ?? {}).flatMap(([d, o]) => of(d, o.appointments)), ...(ops.yards ?? []).flatMap((y) => of(y.id, y.appointments))];
}

/**
 * What to tell each booked truck when the site is built: when it came, that it
 * won't come, or (not in the list) that it hasn't come by `now`. Throws for a
 * truck that isn't booked, is listed twice, or came after `now`.
 */
export function truckNews(ops: OperationsSpec, arrivals: readonly TruckArrival[] | undefined, now: number, who: string): ((at: string, id: string) => TruckNews | undefined) | undefined {
  if (arrivals === undefined) return undefined;
  if (!Array.isArray(arrivals)) throw new TypeError(`${who}: arrivals must be a list of { truck, came } (got ${JSON.stringify(arrivals)})`);
  const key = (at: string, id: string) => JSON.stringify([at, id]);
  const all = bookings(ops);
  const news = new Map<string, TruckNews>();
  (arrivals as readonly TruckArrival[]).forEach((a, i) => {
    const f = `${who}: arrivals[${i}]`;
    if (a === null || typeof a !== 'object' || typeof a.truck !== 'string') throw new TypeError(`${f} must be { truck, came } (got ${JSON.stringify(a)})`);
    for (const k of Object.keys(a)) if (!['truck', 'at', 'came', 'missing'].includes(k)) throw new Error(`${f}: unknown key "${k}" (known: truck, at, came, missing)`);
    const found = all.filter((b) => b.id === a.truck && (a.at === undefined || b.at === a.at));
    if (!found.length) throw new Error(`${f}: no truck "${a.truck}" is booked${a.at === undefined ? '' : ` at "${a.at}"`}`);
    if (found.length > 1) throw new Error(`${f}: "${a.truck}" is booked at ${found.map((b) => b.at).join(' and ')}; say which in "at"`);
    const k = key(found[0]!.at, a.truck);
    if (news.has(k)) throw new Error(`${f}: truck "${a.truck}" is already in the list`);
    if (a.missing !== undefined && typeof a.missing !== 'boolean') throw new TypeError(`${f}: missing must be true or false`);
    if (!a.missing === (a.came === undefined)) throw new Error(`${f}: give came, or missing: true`);
    if (a.came !== undefined && !(typeof a.came === 'number' && a.came >= 0 && a.came <= now)) throw new Error(`${f}: came must be a time from 0 to now (${now} s), not ${String(a.came)}`);
    news.set(k, a.came === undefined ? { missing: now } : { came: a.came });
  });
  return (at, id) => news.get(key(at, id)) ?? { notBy: now, seed: streamSeed(0, key(at, id)) };
}

const COLUMNS = {
  truck: ['truck', 'truckid', 'trailer', 'trailerid', 'appointment', 'appointmentid', 'booking', 'bookingid', 'shipment', 'shipmentid', 'load', 'loadid', 'id', 'reference', 'ref'],
  came: ['came', 'arrived', 'arrivedat', 'actualarrival', 'actualarrivaltime', 'arrivedtime', 'checkin', 'checkedin', 'checkintime', 'gatein', 'gateintime', 'ata', 'arrival', 'arrivaltime'],
  status: ['status', 'state', 'arrivalstatus'],
} as const;

export interface ImportArrivalsOptions {
  /** The moment of simulated time 0, as `importOperations` gave it. Needed when the file has dates. */
  start?: string;
  /** Names of columns, where the usual ones don't fit: `{ came: 'Gate time' }`. */
  columns?: Partial<Record<keyof typeof COLUMNS, string>>;
}

export interface ImportArrivalsResult {
  /** For `arrivals` of `forecastTrucks`, `planAgainstActual` and `handover`. */
  arrivals: TruckArrival[];
  /** Rows that were not used, with their line in the file. A truck without a time hasn't come, which is no issue. */
  issues: { line: number; message: string }[];
  /** Headers that nothing was read from. */
  ignored: string[];
}

const GONE = new Set(['cancelled', 'canceled', 'noshow', 'missing', 'missed', 'notcoming']);

/**
 * Read what a gate or yard system knows of today's trucks, from CSV: one truck
 * a row, with the time it came, empty for one that hasn't. A status of
 * "cancelled" or "no show" says that it won't. Trucks that aren't booked are
 * left out and reported, and so are times that can't be read.
 */
export function importArrivals(operations: OperationsSpec, csv: string, opts: ImportArrivalsOptions = {}): ImportArrivalsResult {
  const who = 'importArrivals';
  for (const k of Object.keys(opts)) if (k !== 'start' && k !== 'columns') throw new Error(`${who}: unknown option "${k}" (known: start, columns)`);
  const t = csvTable<keyof typeof COLUMNS>(who, csv, COLUMNS, opts.columns ?? {}, ['truck', 'came']);
  let t0: number | undefined;
  let zone = 0;
  if (opts.start !== undefined) {
    const s = moment(opts.start);
    if (typeof s === 'string' || !('date' in s)) throw new Error(`${who}: start must be a date, such as 2026-03-02 or 2026-03-02 06:00 (got ${JSON.stringify(opts.start)})`);
    t0 = s.date;
    zone = s.zone ?? 0;
  }
  const all = bookings(operations);
  const arrivals: TruckArrival[] = [];
  const issues: ImportArrivalsResult['issues'] = [];
  const lines = new Map<string, number>();
  for (const r of t.rows) {
    const bad = (message: string) => void issues.push({ line: r.line, message });
    const truck = r.get('truck');
    const came = r.get('came');
    const missing = GONE.has(r.get('status').toLowerCase().replace(/[^a-z]/g, ''));
    if (!truck) bad('has no truck');
    else if (!came && !missing) continue;
    else if (!all.some((b) => b.id === truck)) bad(`truck "${truck}" is not booked`);
    else if (lines.has(truck)) bad(`truck "${truck}" is already on line ${lines.get(truck)}`);
    else {
      if (came) {
        const m = moment(came);
        if (typeof m !== 'string' && 'date' in m && t0 === undefined) throw new Error(`${who}: the file has dates (line ${r.line}: ${came}), so start is needed: the date and time of simulated time 0`);
      }
      const at = came ? secondsFrom(t0, came, 'arrival', zone) : undefined;
      if (typeof at === 'string') {
        bad(at);
        continue;
      }
      lines.set(truck, r.line);
      arrivals.push(at === undefined ? { truck, missing: true } : { truck, came: at });
    }
  }
  return { arrivals, issues, ignored: t.ignored };
}
