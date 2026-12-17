import { csvRows, delimiterOf } from '../data/csv.js';
import { assertKnownKeys } from '../core/keys.js';
import type { ScenarioIssue } from '../scenario/error.js';
import type { ScenarioSpec } from '../scenario/spec.js';
import type { AppointmentSpec, ListedOrder, OperationsSpec } from './spec.js';
import { validateOperations } from './validate.js';

/** What can be read from a column, by the file it is in. */
const COLUMNS = {
  trucks: {
    truck: ['truck', 'truckid', 'trailer', 'trailerid', 'appointment', 'appointmentid', 'booking', 'bookingid', 'shipment', 'shipmentid', 'load', 'loadid', 'id', 'reference', 'ref'],
    door: ['door', 'doorid', 'dock', 'dockid', 'dockdoor', 'bay', 'gate'],
    at: ['at', 'booked', 'bookedat', 'arrival', 'arrivaltime', 'arrive', 'arrives', 'eta', 'appointmenttime', 'scheduled', 'scheduledarrival', 'start'],
    leaveBy: ['leaveby', 'departure', 'departuretime', 'depart', 'departs', 'etd', 'cutoff', 'scheduleddeparture', 'leave', 'end'],
    direction: ['direction', 'type', 'inout', 'inboundoutbound'],
    loads: ['loads', 'pallets', 'palletcount', 'units', 'quantity', 'qty'],
    takes: ['takes', 'palletsout', 'loadsout', 'backhaul'],
  },
  orders: {
    order: ['order', 'orderid', 'ordernumber', 'orderno', 'salesorder', 'ordernr', 'id'],
    sku: ['sku', 'skuid', 'item', 'itemid', 'itemnumber', 'product', 'productid', 'article', 'material', 'partnumber'],
    at: ['at', 'placed', 'placedat', 'created', 'createdat', 'ordered', 'orderdate', 'ordertime', 'released', 'timestamp', 'time'],
    truck: ['truck', 'truckid', 'trailer', 'trailerid', 'appointment', 'appointmentid', 'booking', 'bookingid', 'shipment', 'shipmentid', 'load', 'loadid'],
  },
} as const;

type TruckField = keyof (typeof COLUMNS)['trucks'];
type OrderField = keyof (typeof COLUMNS)['orders'];

/** A row that was not used, or not wholly. */
export interface ImportIssue {
  file: 'trucks' | 'orders';
  /** Line in the file, from 1 (the header). */
  line: number;
  message: string;
  /** False: the row was left out. True: it was used, without what the message says. */
  used: boolean;
}

export interface ImportOptions {
  /** CSV of booked trucks, one a row. They replace every truck the operations have booked. */
  trucks?: string;
  /** CSV of order lines, one a row. They replace the orders of the pick area. */
  orders?: string;
  /** The moment of simulated time 0: a date, or a date and time. Default: midnight before the earliest date in the files. */
  start?: string;
  /** Names of columns, where the usual ones don't fit: `{ trucks: { door: 'Ramp' } }`. */
  columns?: { trucks?: Partial<Record<TruckField, string>>; orders?: Partial<Record<OrderField, string>> };
  /** What the files call the docks: `{ 'R-01': 'door-1' }`. Ids also match whatever their case. */
  doors?: Record<string, string>;
  /** Pick area for the orders. Default: the only one. */
  area?: string;
}

export interface ImportResult {
  operations: OperationsSpec;
  /** Every row not used, or not wholly, in the order of the files. */
  issues: ImportIssue[];
  /** Rows in each file, and how many were used. */
  trucks: { rows: number; used: number };
  orders: { rows: number; used: number; orders: number };
  /** The date and time of simulated time 0, if the files have dates. */
  start?: string;
  /** Headers that nothing was read from. */
  ignored: { trucks: string[]; orders: string[] };
  /** What is still wrong with the operations as a whole, such as a door of a shipping plan without trucks. Empty: they can be run. */
  problems: ScenarioIssue[];
}

const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

interface Table<F extends string> {
  rows: { line: number; get: (f: F) => string }[];
  has: (f: F) => boolean;
  ignored: string[];
}

function table<F extends string>(file: 'trucks' | 'orders', text: string, names: Record<F, readonly string[]>, own: Partial<Record<F, string>>, required: F[]): Table<F> {
  const who = `importOperations: ${file}`;
  if (typeof text !== 'string') throw new TypeError(`${who} must be CSV text`);
  const t = text.replace(/^﻿/, '');
  const [head, ...rows] = csvRows(t, delimiterOf(t), who);
  if (!head) throw new Error(`${who}: the file is empty`);
  const heads = head.cells.map((h) => h.trim());
  assertKnownKeys(own, Object.keys(names), `${who} columns`);
  const at = {} as Record<F, number>;
  const taken = new Set<number>();
  const fields = Object.keys(names) as F[];
  for (const f of fields) {
    if (own[f] === undefined) continue;
    at[f] = heads.indexOf(own[f]!);
    if (at[f] < 0) throw new Error(`${who}: there is no column "${own[f]}" (it has ${heads.join(', ')})`);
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
  for (const f of required) if (at[f] < 0) throw new Error(`${who}: no ${f} column (one of ${names[f].join(', ')}; or name it in columns). It has ${heads.join(', ')}`);
  return {
    rows: rows.map((r) => ({ line: r.line, get: (f) => (at[f] < 0 ? '' : (r.cells[at[f]] ?? '').trim()) })),
    has: (f) => at[f] >= 0,
    ignored: heads.filter((h, i) => h !== '' && !taken.has(i)),
  };
}

const DAY = 86_400_000;
/** A moment: on the calendar (ms), on the clock of the first day (s), or plain seconds. */
type Moment = { date: number } | { clock: number } | { seconds: number };

/** Read a time, or say what is wrong with it. A date without an offset is read as it stands, whatever the zone of this computer. */
function moment(s: string): Moment | string {
  if (/^(\d+\.?\d*|\.\d+)$/.test(s)) return Number(s) >= 1e9 ? { date: Number(s) * 1000 } : { seconds: Number(s) };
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
  return { date: ms - zone * 60_000 };
}

const WAYS: Record<string, AppointmentSpec['direction']> = { in: 'inbound', inbound: 'inbound', receiving: 'inbound', receipt: 'inbound', delivery: 'inbound', out: 'outbound', outbound: 'outbound', shipping: 'outbound', dispatch: 'outbound', pickup: 'outbound', both: 'both', inout: 'both', turn: 'both', liveunloadload: 'both' };

/**
 * Put a warehouse's own exports into an operations file: booked trucks from
 * the yard or transport system, and order lines from the warehouse system,
 * both as CSV. Columns are found by their usual names. A row that can't be
 * used is left out and reported with its line; nothing is guessed.
 *
 * `operations` says how the site is run (staging, pick areas, shipping) and is
 * not changed: the result holds a copy.
 */
export function importOperations(scenario: unknown, operations: unknown, opts: ImportOptions): ImportResult {
  assertKnownKeys(opts, ['trucks', 'orders', 'start', 'columns', 'doors', 'area'], 'importOperations');
  if (opts.trucks === undefined && opts.orders === undefined) throw new Error('importOperations: give trucks, orders or both (CSV text)');
  assertKnownKeys(opts.columns ?? {}, ['trucks', 'orders'], 'importOperations columns');
  // The problems that are there already aren't the files'.
  const before = validateOperations(operations, scenario);
  if (before.some((i) => i.path === '$' || i.path.startsWith('scenario'))) throw new Error(`importOperations: ${before.map((i) => `${i.path}: ${i.message}`).join('\n')}`);
  const spec = scenario as ScenarioSpec;
  const ops = JSON.parse(JSON.stringify(operations)) as OperationsSpec;
  const issues: ImportIssue[] = [];

  const trucks = opts.trucks === undefined ? undefined : table<TruckField>('trucks', opts.trucks, COLUMNS.trucks, opts.columns?.trucks ?? {}, ['truck', 'at']);
  const orders = opts.orders === undefined ? undefined : table<OrderField>('orders', opts.orders, COLUMNS.orders, opts.columns?.orders ?? {}, ['order', 'sku']);

  // Both files have to agree on when time 0 is.
  let t0: number | undefined;
  if (opts.start !== undefined) {
    const s = moment(opts.start);
    if (typeof s === 'string' || !('date' in s)) throw new Error(`importOperations: start must be a date, such as 2026-03-02 or 2026-03-02 06:00 (got ${JSON.stringify(opts.start)})`);
    t0 = s.date;
  } else {
    for (const s of [...(trucks?.rows ?? []).flatMap((r) => [r.get('at'), r.get('leaveBy')]), ...(orders?.rows ?? []).map((r) => r.get('at'))]) {
      const m = moment(s);
      if (typeof m !== 'string' && 'date' in m && (t0 === undefined || m.date < t0)) t0 = m.date;
    }
    if (t0 !== undefined) t0 = Math.floor(t0 / DAY) * DAY;
  }
  /** Seconds of simulated time, or what is wrong. */
  const seconds = (s: string, what: string): number | string => {
    if (!s) return `has no ${what}`;
    const m = moment(s);
    if (typeof m === 'string') return `${what} ${m}`;
    if ('seconds' in m) return m.seconds;
    // A time of day is on the day the simulation starts.
    const t = 'clock' in m ? m.clock - (t0 === undefined ? 0 : (t0 % DAY) / 1000) : (m.date - t0!) / 1000;
    return t < 0 ? `${what} ${s} is before the start${t0 === undefined ? '' : ` (${new Date(t0).toISOString().slice(0, 16).replace('T', ' ')})`}` : t;
  };

  // ------------------------------------------------------------------ trucks
  const docks = new Map(spec.nodes.filter((n) => n.type === 'dock').map((n) => [n.id.toLowerCase(), n.id]));
  const yards = ops.yards ?? [];
  /** Where each booked truck came from, by the path it has in the operations. */
  type Booked = { a: AppointmentSpec; line: number };
  const atDoor = new Map<string, Booked[]>();
  const atYard = new Map<string, Booked[]>();
  if (trucks) {
    const named = new Map<string, number>();
    for (const r of trucks.rows) {
      const bad = (message: string) => void issues.push({ file: 'trucks', line: r.line, message, used: false });
      const id = r.get('truck');
      if (!id) {
        bad('has no truck');
        continue;
      }
      if (named.has(id)) {
        bad(`truck "${id}" is already on line ${named.get(id)}`);
        continue;
      }
      const at = seconds(r.get('at'), 'arrival');
      const leaveBy = r.get('leaveBy') ? seconds(r.get('leaveBy'), 'departure') : undefined;
      const way = r.get('direction');
      const direction = way ? WAYS[plain(way)] : undefined;
      const counts: Partial<Record<'loads' | 'takes', number>> = {};
      let wrong = typeof at === 'string' ? at : typeof leaveBy === 'string' ? leaveBy : way && !direction ? `direction "${way}" is none of inbound, outbound or both` : undefined;
      for (const k of ['loads', 'takes'] as const) {
        const v = r.get(k);
        if (!v) continue;
        if (/^\d+(\.0*)?$/.test(v) && Number(v) >= 1) counts[k] = Number(v);
        else wrong ??= `${k} "${v}" is not a whole number of 1 or more`;
      }
      const ramp = r.get('door');
      const door = ramp ? (opts.doors && Object.hasOwn(opts.doors, ramp) ? opts.doors[ramp] : docks.get(ramp.toLowerCase())) : undefined;
      const yard = door === undefined ? (yards.length === 1 ? yards[0] : undefined) : yards.find((y) => y.doors.includes(door));
      if (ramp && (door === undefined || !docks.has(door.toLowerCase()))) wrong ??= `there is no dock "${door ?? ramp}" in the scenario`;
      else if (!ramp && !yard) wrong ??= yards.length ? 'has no door, and there are several yards it could go to' : 'has no door, and there is no yard to send it to one';
      if (wrong !== undefined) {
        bad(wrong);
        continue;
      }
      named.set(id, r.line);
      const a: AppointmentSpec = { id, at: at as number, ...(leaveBy !== undefined && { leaveBy: leaveBy as number }), ...counts, ...(direction && { direction }), ...(yard && door !== undefined && { doors: [door] }) };
      const [map, key] = yard ? [atYard, yard.id] : [atDoor, door!];
      map.set(key, [...(map.get(key) ?? []), { a, line: r.line }]);
    }
    for (const d of Object.values(ops.docks ?? {})) if (d.appointments) d.appointments = [];
  }
  const putTrucks = () => {
    if (!trucks) return;
    for (const y of yards) if (y.appointments || atYard.has(y.id)) y.appointments = (atYard.get(y.id) ?? []).map((b) => b.a);
    for (const [d, list] of atDoor) ((ops.docks ??= {})[d] ??= {}).appointments = list.map((b) => b.a);
  };
  putTrucks();
  // The validator knows best what a door can take: leave out the rows it refuses.
  for (let again = trucks !== undefined; again; ) {
    again = false;
    const refused = new Map<Booked, string>();
    for (const i of validateOperations(ops, scenario)) {
      for (const [prefix, map] of [['docks.', atDoor], ['yards', atYard]] as const)
        for (const [key, list] of map) {
          const base = prefix === 'docks.' ? `docks.${key}.appointments[` : `yards[${yards.findIndex((y) => y.id === key)}].appointments[`;
          if (!i.path.startsWith(base)) continue;
          const b = list[Number.parseInt(i.path.slice(base.length), 10)];
          if (b && !refused.has(b)) refused.set(b, `truck "${b.a.id}": ${i.path.slice(i.path.indexOf(']', base.length) + 2)} ${i.message}`);
        }
    }
    for (const map of [atDoor, atYard]) for (const [k, list] of map) map.set(k, list.filter((b) => !refused.has(b)));
    for (const [b, message] of refused) issues.push({ file: 'trucks', line: b.line, message, used: false });
    if (refused.size) {
      again = true;
      putTrucks();
    }
  }
  const booked = [...atDoor.values(), ...atYard.values()].reduce((n, l) => n + l.length, 0);

  // ------------------------------------------------------------------ orders
  let count = 0;
  let linesUsed = 0;
  if (orders) {
    const areas = ops.pickAreas ?? [];
    const area = opts.area === undefined && areas.length === 1 ? areas[0]!.id : opts.area;
    if (area === undefined) throw new Error(`importOperations: ${areas.length ? `say which pick area the orders are for (area: ${areas.map((a) => a.id).join(', ')})` : 'the operations have no pick area for the orders to be picked in'}`);
    if (!areas.some((a) => a.id === area)) throw new Error(`importOperations: there is no pick area "${area}"`);
    const was = (ops.orders ?? []).find((o) => o.area === area);
    const plan = ops.shipping?.find((s) => s.id === was?.shipping) ?? (ops.shipping?.length === 1 && areas.find((a) => a.id === area)!.output !== undefined ? ops.shipping[0] : undefined);
    const toLoad = new Set(
      (plan?.doors ?? []).flatMap((d) => {
        const mode = ops.docks?.[d]?.mode ?? spec.nodes.find((n) => n.id === d && n.type === 'dock' && n.mode !== 'inbound');
        return (ops.docks?.[d]?.appointments ?? []).map((a, i) => ({ a, id: a.id ?? `${d}/${i + 1}` })).filter(({ a }) => a.leaveBy !== undefined && (a.direction ? a.direction !== 'inbound' : mode !== undefined)).map(({ id }) => id);
      }),
    );
    const byId = new Map<string, ListedOrder>();
    /** Orders whose first line had no usable time: their other lines go too. */
    const without = new Map<string, number>();
    const numbered = orders.has('at');
    for (const r of orders.rows) {
      const say = (message: string, used: boolean) => void issues.push({ file: 'orders', line: r.line, message, used });
      const id = r.get('order');
      const sku = r.get('sku');
      if (!id || !sku) {
        say(`has no ${id ? 'sku' : 'order'}`, false);
        continue;
      }
      if (without.has(id)) {
        say(`order "${id}" was left out (line ${without.get(id)})`, false);
        continue;
      }
      const truck = r.get('truck');
      let o = byId.get(id);
      if (!o) {
        const at = numbered ? seconds(r.get('at'), 'order time') : 0;
        if (typeof at === 'string') {
          say(at, false);
          without.set(id, r.line);
          continue;
        }
        o = { id, at, skus: [] };
        byId.set(id, o);
        if (truck && toLoad.has(truck)) o.truck = truck;
        else if (truck) say(plan ? `no truck "${truck}" is booked to load at the doors of "${plan.id}" with a time to leave by; order "${id}" goes on the first that can take it` : `order "${id}" names truck "${truck}", but there is no shipping plan to put it on one`, true);
      } else if (truck && o.truck !== undefined && truck !== o.truck) say(`order "${id}" is on truck "${o.truck}"; this line says "${truck}"`, true);
      o.skus.push(sku);
      linesUsed++;
    }
    const list = [...byId.values()].sort((a, b) => a.at - b.at);
    count = list.length;
    const entry = { ...(was?.id !== undefined && { id: was.id }), list, area, ...(plan && { shipping: plan.id }) };
    const others = (ops.orders ?? []).filter((o) => o.area !== area);
    ops.orders = list.length ? [...others, entry] : others;
  }

  const file = { trucks: 0, orders: 1 };
  issues.sort((a, b) => file[a.file] - file[b.file] || a.line - b.line);
  return {
    operations: ops,
    issues,
    trucks: { rows: trucks?.rows.length ?? 0, used: booked },
    orders: { rows: orders?.rows.length ?? 0, used: linesUsed, orders: count },
    ...(t0 !== undefined && { start: new Date(t0).toISOString().slice(0, 19).replace('T', ' ') }),
    ignored: { trucks: trucks?.ignored ?? [], orders: orders?.ignored ?? [] },
    problems: validateOperations(ops, scenario),
  };
}
