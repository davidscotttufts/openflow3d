import { assertKnownKeys } from '../core/keys.js';
import type { Activity, Simulation } from '../core/simulation.js';
import { loadOrder, sameOrder } from './order-key.js';

/** One task in the activity log. Times are seconds of simulated time; one that hasn't happened yet is missing. */
export interface ActivityRow {
  /** Number of the task, from 1, in the order they were begun. */
  id: number;
  kind: Activity['kind'];
  /** What a machine or a dock door did with the load: "store", "ride", "unload". Missing for people, vehicles and stations. */
  work?: Activity['work'];
  /** Who did it: "crew/person/0", "amr/vehicle/2", "aisle1/shuttle/3", or the id of a station, machine or door. */
  actor: string;
  /** Who asked for it, or where the load was collected or worked on. */
  place?: string;
  /** The drop-off a vehicle took the load to. */
  to?: string;
  /** The load's id and kind. */
  load?: number;
  loadKind?: string;
  /** The orders it was for, as `orderKey` names them: "orders/12". */
  orders: readonly string[];
  sku?: string;
  /** When it was asked for; for a vehicle's move, when the load came to the pickup. */
  asked?: number;
  start: number;
  end?: number;
  /** Seconds on the way, with waiting for traffic or for room at the drop-off. Up to now for a task in hand. */
  travel: number;
  /** Seconds working, collecting or setting down. Up to now for a task in hand. */
  handling: number;
  /** True if it was given up: a vehicle failed or handed it over, or found nothing to collect. */
  dropped?: boolean;
}

/** Which tasks to list. Each field given must match. */
export interface ActivityFilter {
  /** One actor, or everyone of a crew or fleet by its id. */
  actor?: string;
  kind?: Activity['kind'];
  work?: Activity['work'];
  /** Where it was asked for, or a vehicle's drop-off. */
  place?: string;
  load?: number;
  /** An order's key, "orders/12", or its number in any stream. */
  order?: string | number;
  sku?: string;
  /** Tasks under way at some time from `from` up to `to`. */
  from?: number;
  to?: number;
}

export interface RecordActivitiesOptions {
  /** Most tasks kept. Past it the oldest are dropped, and counted in `dropped`. Default 250,000. */
  maxRows?: number;
}

interface Entry {
  id: number;
  a: Activity;
  /** Looked up while the load is there to ask. */
  loadKind?: string;
  loadOrder?: string;
}

const FILTER_KEYS = ['actor', 'kind', 'work', 'place', 'load', 'order', 'sku', 'from', 'to'];

/** The tasks of people, vehicles, stations and machines in a run, from `recordActivities`. */
export class ActivityLog {
  private readonly entries: Entry[] = [];
  /** Entries whose load isn't known yet. */
  private readonly open = new Set<Entry>();
  private head = 0;
  private count = 0;
  private readonly max: number;
  private readonly off: () => void;
  private stoppedAt: number | null = null;

  constructor(
    readonly sim: Simulation,
    opts: RecordActivitiesOptions = {},
  ) {
    if (!opts || typeof opts !== 'object' || Array.isArray(opts)) throw new TypeError('recordActivities: options must be an object, { maxRows? }');
    assertKnownKeys(opts, ['maxRows'], 'recordActivities');
    this.max = opts.maxRows ?? 250_000;
    if (!(Number.isInteger(this.max) && this.max >= 1)) throw new RangeError(`recordActivities: maxRows must be a whole number of 1 or more, got ${opts.maxRows}`);
    this.off = sim.on('activity', (a) => {
      const e: Entry = { id: ++this.count, a };
      this.entries.push(e);
      if (!this.identify(e)) this.open.add(e);
      if (this.entries.length - this.head <= this.max) return;
      this.open.delete(this.entries[this.head++]!);
      // In batches, not one shift() per task.
      if (this.head >= 4096 && this.head * 2 >= this.entries.length) {
        this.entries.splice(0, this.head);
        this.head = 0;
      }
    });
    sim.add(this);
  }

  /** Oldest tasks dropped so far to keep within `maxRows`. */
  get dropped(): number {
    return this.count - (this.entries.length - this.head);
  }

  /** Note what load a task is about. False while that isn't known. */
  private identify(e: Entry): boolean {
    if (e.a.load === undefined) return e.a.ended !== undefined || e.a.kind !== 'move';
    const load = this.sim.getLoad(e.a.load);
    if (load) {
      e.loadKind = load.kind;
      const order = loadOrder(load);
      if (order !== undefined) e.loadOrder = order;
    }
    return true;
  }

  /** Called by the simulation every step. */
  step(): void {
    for (const e of this.open) if (this.identify(e)) this.open.delete(e);
  }

  /** Stop recording. Tasks in hand stay without an end. */
  stop(): void {
    if (this.stoppedAt !== null) return;
    this.stoppedAt = this.sim.time;
    this.off();
    this.open.clear();
  }

  /** The tasks so far, in the order they were begun. */
  rows(filter: ActivityFilter = {}): ActivityRow[] {
    assertKnownKeys(filter, FILTER_KEYS, 'rows');
    const { actor, kind, work, place, load, order, sku, from = -Infinity, to = Infinity } = filter;
    const now = this.sim.time;
    const out: ActivityRow[] = [];
    for (let i = this.head; i < this.entries.length; i++) {
      const e = this.entries[i]!;
      const a = e.a;
      if (kind !== undefined && a.kind !== kind) continue;
      if (work !== undefined && a.work !== work) continue;
      if (actor !== undefined && a.actor !== actor && !a.actor.startsWith(`${actor}/`)) continue;
      if (place !== undefined && a.place !== place && a.to !== place) continue;
      if (load !== undefined && a.load !== load) continue;
      // A task that begins and ends at one moment is under way at that moment.
      if (a.began >= to || ((a.ended ?? Infinity) <= from && !(a.began === a.ended && a.began === from))) continue;
      const row = toRow(e, now);
      if (order !== undefined && !row.orders.some((k) => sameOrder(k, order))) continue;
      if (sku !== undefined && row.sku !== sku) continue;
      out.push(row);
    }
    return out;
  }

  /** The tasks under way at time `t`, each with what was being done then. */
  at(t: number): (ActivityRow & { doing: 'travel' | 'handling' })[] {
    if (!Number.isFinite(t)) throw new RangeError(`at: t must be a finite time, got ${t}`);
    const out: (ActivityRow & { doing: 'travel' | 'handling' })[] = [];
    for (let i = this.head; i < this.entries.length; i++) {
      const e = this.entries[i]!;
      const { began, ended = Infinity } = e.a;
      if (t >= began && t < ended && t <= this.sim.time) out.push({ ...toRow(e, this.sim.time), doing: legs(e.a, Infinity).some(([p, q]) => t >= p && t < q) ? 'travel' : 'handling' });
    }
    return out;
  }
}

/** When it was on the way: [from, to] spans up to `now`. */
function legs(a: Activity, now: number): [number, number][] {
  if (a.kind === 'process') return [];
  const end = a.ended ?? now;
  const out: [number, number][] = [[a.began, a.reached ?? end]];
  if (a.lifted !== undefined) out.push([a.lifted, a.delivered ?? end]);
  return out;
}

function toRow({ id, a, loadKind, loadOrder }: Entry, now: number): ActivityRow {
  const travel = legs(a, now).reduce((s, [p, q]) => s + q - p, 0);
  const about = a.about ?? {};
  const orders = Array.isArray(about.orders) ? about.orders.map(String) : about.order !== undefined ? [String(about.order)] : loadOrder !== undefined ? [loadOrder] : [];
  return {
    id,
    kind: a.kind,
    ...(a.work !== undefined && { work: a.work }),
    actor: a.actor,
    ...(a.place !== undefined && { place: a.place }),
    ...(a.to !== undefined && { to: a.to }),
    ...(a.load !== undefined && { load: a.load }),
    ...(loadKind !== undefined && { loadKind }),
    orders,
    ...(typeof about.sku === 'string' && { sku: about.sku }),
    ...(a.asked !== undefined && { asked: a.asked }),
    start: a.began,
    ...(a.ended !== undefined && { end: a.ended }),
    travel,
    handling: Math.max(0, (a.ended ?? now) - a.began - travel),
    ...(a.dropped && { dropped: true }),
  };
}

/**
 * Keep a record of every task: who did it, where, for which load and order,
 * when, and how much of it was travel. Call it once the scenario is built and
 * before it runs. It only watches, so the run's results are the same.
 *
 * ```ts
 * const log = recordActivities(sim);
 * sim.run(3600);
 * log.rows({ order: 'orders/12' }); // all that was done for order 12
 * log.at(1800);            // what everyone was doing at half past
 * ```
 */
export function recordActivities(sim: Simulation, opts?: RecordActivitiesOptions): ActivityLog {
  return new ActivityLog(sim, opts);
}

const num = (x: number | undefined) => (x === undefined ? '' : String(Math.round(x * 1e6) / 1e6));
const cell = (s = '') => (/[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);

/** Tasks as CSV, one row each. Several orders are separated by spaces; a task in hand has no end. */
export function activitiesCSV(rows: readonly ActivityRow[]): string {
  const head = 'id,kind,actor,place,to,load,loadKind,orders,sku,asked,start,end,travel,handling,dropped,work';
  return [head, ...rows.map((r) => [r.id, r.kind, cell(r.actor), cell(r.place), cell(r.to), num(r.load), cell(r.loadKind), r.orders.join(' '), cell(r.sku), num(r.asked), num(r.start), num(r.end), num(r.travel), num(r.handling), r.dropped ? 'yes' : '', r.work ?? ''].join(','))].join('\n') + '\n';
}
