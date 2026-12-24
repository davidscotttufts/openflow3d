// A site kept up with what has really happened: a feed of warehouse events
// (trucks, orders, tasks, stock, shifts) from a warehouse, yard or labour
// system. The door board and truck lists show it in place of a run, and
// forecasts and tries of changes start from it (docs/live-site.md).
import { StorageAisle } from '../core/equipment/storage.js';
import { assertKnownKeys } from '../core/keys.js';
import { Simulation } from '../core/simulation.js';
import { type ObservedState, startFromState } from '../data/state.js';
import { csvRows, delimiterOf } from '../data/csv.js';
import type { BuiltScenario } from '../scenario/build.js';
import { SCENARIO_LIMITS } from '../scenario/limits.js';
import type { ScenarioSpec } from '../scenario/spec.js';
import { type BuiltOperations, buildOperations } from './build.js';
import { type TruckArrival } from './arrivals.js';
import type { Chance } from './chance.js';
import { moment, secondsFrom } from './csv-table.js';
import { type PlanAgainstActual, type PlanAgainstActualOptions, planAgainstActualWith } from './plan-actual.js';
import { type DoorState, type TruckState, doorStates, truckStates } from './site-state.js';
import type { AppointmentSpec, OperationsSpec } from './spec.js';
import { type TruckForecast, type TrucksForecast, forecastTrucks } from './truck-forecast.js';
import type { TruckVisit } from './truck.js';
import { type Plan, type TryChangesOptions, type TryChangesResult, tryChanges } from './try-changes.js';
import { assertOperations } from './validate.js';
import { WMS_LIMITS, type WmsEvent, type WmsEventKind, checkWmsEvent } from './wms-events.js';
import { type WmsMap, fromSite, startOf, validateWmsMap } from './wms-map.js';

/** What happened to one event. */
export type WmsResult = 'applied' | 'duplicate' | 'late' | 'invalid' | 'unknown' | 'conflict' | 'tooLarge' | 'dropped';

/** An event that was not applied, and why. The newest 100 are kept. */
export interface WmsProblem {
  /** The site's time when it came. */
  t: number;
  result: Exclude<WmsResult, 'applied'>;
  reason: string;
  source?: string;
  seq?: number;
  kind?: string;
}

/** A source (a system) as heard from. */
export interface WmsSource {
  id: string;
  /** Last sequence number accepted. */
  seq: number;
  /** Time of its last event accepted, seconds of simulated time. */
  t: number;
  /** Sequence numbers skipped so far: events that never came. */
  missed: number;
}

/** Where an order is, by the feed. Each comes after the one before. */
export type LiveOrderStage = 'released' | 'picked' | 'packed' | 'loaded' | 'shipped';
export const LIVE_ORDER_STAGES: readonly LiveOrderStage[] = ['released', 'picked', 'packed', 'loaded', 'shipped'];

/** One order as the feed tells it. Times are seconds of simulated time. */
export interface LiveOrder {
  id: string;
  /** The furthest it has come. */
  stage: LiveOrderStage;
  /** The truck it was loaded on or shipped by. */
  truck?: string;
  released?: number;
  picked?: number;
  packed?: number;
  loaded?: number;
  shipped?: number;
}

/** A task under way. */
export interface LiveTask {
  id: string;
  person?: string;
  vehicle?: string;
  what?: string;
  order?: string;
  truck?: string;
  to?: string;
  started: number;
}

/** The site now, as plain data. */
export interface SiteSnapshot {
  now: number;
  doors: DoorState[];
  trucks: TruckState[];
  /** Orders the feed has told of, by the furthest stage each has come to. */
  orders: Record<LiveOrderStage, number>;
  /** Tasks under way, oldest first. */
  tasks: LiveTask[];
  /** Tasks finished so far. */
  finished: number;
  /** People and crews on shift now. */
  onShift: { people: string[]; crews: string[] };
  /** Loads of each item at each place. */
  stock: Record<string, Record<string, number>>;
}

export interface LiveSiteOptions {
  /** The site's own field names and codes (schema/wms-map-v1.json). */
  map?: WmsMap;
  /** The moment of simulated time 0, in place of the mapping's `start`: a date and time, or Unix seconds. */
  start?: string | number;
  /** Stock at the start of the feed: loads of each item at each place, `{ "aisle-1": { "SKU-1": 12 } }`. Places that are storage aisles of the scenario are its racks. */
  stock?: Record<string, Record<string, number>>;
  /** Keep every payload received, for `recording()`. Default false. */
  record?: boolean;
}

/** One received payload, as `recording()` writes it: the site's time it came, an optional topic, and the payload. */
export interface WmsRecord {
  at: number;
  topic?: string;
  payload: unknown;
}

const COUNTERS = ['messages', 'applied', 'duplicate', 'late', 'invalid', 'unknown', 'conflict', 'tooLarge', 'dropped'] as const;
const KEEP_PROBLEMS = 100;
const copy = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

/** A booked truck and what the feed has said of it. */
interface Rec {
  id: string;
  /** The dock or yard it is booked at. */
  at: string;
  yard: boolean;
  a: AppointmentSpec;
  /** The doors it may go to. */
  doors: readonly LiveDoor[];
  visit?: TruckVisit;
  door?: LiveDoor;
  /** It has had a `truck.progress` event: order events no longer count its loads. */
  progressed: boolean;
}

/**
 * A dock door as the screens read it: what `doorStates` and `truckStates`
 * read of a `DockDoor`, kept from the feed.
 */
class LiveDoor {
  readonly visits: TruckVisit[] = [];
  visit: TruckVisit | undefined;
  rec: Rec | undefined;
  readonly down = false;
  readonly blocked = false;
  constructor(
    readonly id: string,
    readonly kind: 'inbound' | 'outbound' | 'both',
    readonly capacity: number,
    private readonly handling: number,
    private readonly closures: readonly { from: number; to: number; reason?: string }[],
    readonly sim: { readonly time: number },
  ) {}

  /** What it does with the truck at it now. */
  get mode(): 'inbound' | 'outbound' {
    const r = this.rec;
    if (!r || !this.visit) return this.kind === 'outbound' ? 'outbound' : 'inbound';
    const dir = directionOf(r, this);
    if (dir === 'both') return this.visit.unloaded >= (r.a.loads ?? this.capacity) ? 'outbound' : 'inbound';
    return dir;
  }

  get work(): { done: number; total: number; seconds: number } | undefined {
    const v = this.visit;
    const r = this.rec;
    if (!v || !r || v.docked === undefined || v.left !== undefined) return undefined;
    const out = this.mode === 'outbound';
    const done = out ? v.loaded : v.unloaded;
    const planned = out ? (directionOf(r, this) === 'both' ? (r.a.takes ?? this.capacity) : (r.a.loads ?? this.capacity)) : (r.a.loads ?? this.capacity);
    const total = Math.max(done, planned);
    return { done, total, seconds: (total - done) * this.handling };
  }

  get closed(): string | null {
    const t = this.sim.time;
    for (const c of this.closures) if (t + 1e-9 >= c.from && t + 1e-9 < c.to) return c.reason ?? 'closed';
    return null;
  }
}

/** What a booked truck is to have done, at this door. */
function directionOf(r: Rec, d: { kind: 'inbound' | 'outbound' | 'both' }): 'inbound' | 'outbound' | 'both' {
  return r.a.direction ?? (r.a.takes !== undefined ? 'both' : d.kind);
}

/**
 * A site kept current from a feed of warehouse events: trucks that arrive, go
 * to a door, are unloaded or loaded and leave; orders released, picked,
 * packed, loaded and shipped; tasks started and finished by people and
 * vehicles; stock moved; shifts begun and ended.
 *
 * Events (schema/wms-events-v1.json) are ordered by sequence number per
 * source: a repeat is a duplicate, a lower one is late (unless it fell by over
 * 1000, a restart). Malformed, duplicate, late, unknown and impossible ones
 * are counted and kept with the reason, never thrown, within size caps
 * (`WMS_LIMITS`). It takes events from any callback (`feed`), `connectMqtt`
 * (`handler()`), CSV files (`feedCsv`), and in Node a webhook and a drop
 * folder (`openflow3d/live/node`).
 *
 * `site` is what the door board and truck lists read, so they show the site
 * as it is. `forecastTrucks`, `tryChanges` and `planAgainstActual` start from
 * it, and `observedState` gives `startFromState` the stock.
 */
export class LiveSite {
  readonly scenario: ScenarioSpec;
  readonly operations: OperationsSpec;
  readonly map: WmsMap | undefined;
  /** Every problem kept, oldest first (the newest 100). */
  readonly problems: WmsProblem[] = [];
  private clock = 0;
  private readonly start: { t0: number; zone: number } | undefined;
  private readonly template: BuiltOperations;
  private readonly doorMap = new Map<string, LiveDoor>();
  private readonly yardViews: { id: string; visits: TruckVisit[]; doors: LiveDoor[] }[] = [];
  private readonly recs: Rec[] = [];
  private readonly byId = new Map<string, Rec[]>();
  private readonly sourceMap = new Map<string, WmsSource>();
  private readonly counts = Object.fromEntries(COUNTERS.map((c) => [c, 0])) as Record<(typeof COUNTERS)[number], number>;
  private readonly orderMap = new Map<string, LiveOrder>();
  private readonly taskMap = new Map<string, LiveTask>();
  private done = 0;
  private readonly people = new Set<string>();
  private readonly crews = new Set<string>();
  private readonly crewIds: Set<string>;
  private readonly stockMap = new Map<string, Map<string, number>>();
  private readonly aisles = new Map<string, number>();
  private stockVersion = 0;
  private stockBuilt: { version: number; built: BuiltScenario } | undefined;
  private readonly records: WmsRecord[] | undefined;
  /** Loads the feed reported moved on and off trucks, when, for `planAgainstActual`. */
  private readonly moves: { t: number; rec: Rec; n: number }[] = [];
  private view: BuiltOperations | undefined;

  constructor(scenario: unknown, operations: unknown, opts: LiveSiteOptions = {}) {
    const who = 'LiveSite';
    if (!opts || typeof opts !== 'object' || Array.isArray(opts)) throw new TypeError(`${who}: options must be an object { map, start, stock, record }`);
    assertKnownKeys(opts, ['map', 'start', 'stock', 'record'], who);
    this.operations = assertOperations(operations, scenario);
    this.scenario = scenario as ScenarioSpec;
    if (opts.map !== undefined) {
      const bad = validateWmsMap(opts.map);
      if (bad.length) throw new Error(`${who}: map: ${bad.join('; ')}`);
    }
    this.map = opts.map;
    const start = opts.start ?? opts.map?.start;
    if (start !== undefined) {
      const s = startOf(start);
      if (typeof s === 'string') throw new Error(`${who}: ${s}`);
      this.start = s;
    }
    if (opts.record !== undefined && typeof opts.record !== 'boolean') throw new TypeError(`${who}: record must be true or false`);
    this.records = opts.record ? [] : undefined;

    // The site as built, not run: its doors, yards, aisles and bookings.
    const spec = this.scenario;
    this.template = buildOperations(new Simulation({ seed: spec.seed, dt: spec.dt, streams: spec.streams }), spec, this.operations);
    const now = () => this.clock;
    const clock = {
      get time(): number {
        return now();
      },
    };
    for (const d of this.template.doors) {
      const node = spec.nodes.find((n) => n.id === d.id) as { handlingTime?: number } | undefined;
      this.doorMap.set(d.id, new LiveDoor(d.id, d.kind, d.capacity, node?.handlingTime ?? 30, this.operations.docks?.[d.id]?.closures ?? [], clock));
    }
    for (const y of this.template.yards) this.yardViews.push({ id: y.id, visits: [], doors: y.doors.map((d) => this.doorMap.get(d.id)!) });
    const add = (at: string, yard: boolean, list: AppointmentSpec[] | undefined, doors: LiveDoor[]) =>
      (list ?? []).forEach((a, i) => {
        const r: Rec = { id: a.id ?? `${at}/${i + 1}`, at, yard, a, doors: doors.filter((d) => !a.doors || a.doors.includes(d.id)), progressed: false };
        this.recs.push(r);
        this.byId.set(r.id, [...(this.byId.get(r.id) ?? []), r]);
      });
    for (const d of this.doorMap.values()) add(d.id, false, this.operations.docks?.[d.id]?.appointments, [d]);
    for (const y of this.yardViews) add(y.id, true, this.operations.yards?.find((x) => x.id === y.id)?.appointments, y.doors);
    this.crewIds = new Set(spec.nodes.filter((n) => n.type === 'crew').map((n) => n.id));
    for (const n of this.template.nodes.values()) if (n instanceof StorageAisle) this.aisles.set(n.id, n.slotCount);

    // Names the mapping gives must be the site's.
    const bad: string[] = [];
    const codes = opts.map?.codes ?? {};
    for (const [code, name] of Object.entries(codes.door ?? {})) if (!this.doorMap.has(name)) bad.push(`codes.door["${code}"]: no door "${name}" (doors: ${[...this.doorMap.keys()].join(', ') || 'none'})`);
    for (const [code, name] of Object.entries(codes.truck ?? {})) if (!this.byId.has(name)) bad.push(`codes.truck["${code}"]: no truck "${name}" is booked`);
    for (const [code, name] of Object.entries(codes.at ?? {})) if (!this.doorMap.has(name) && !this.yardViews.some((y) => y.id === name)) bad.push(`codes.at["${code}"]: no dock or yard "${name}"`);
    for (const [code, name] of Object.entries(codes.crew ?? {})) if (!this.crewIds.has(name)) bad.push(`codes.crew["${code}"]: no crew "${name}" in the scenario`);
    if (bad.length) throw new Error(`${who}: map: ${bad.join('; ')}`);

    if (opts.stock !== undefined) {
      if (!opts.stock || typeof opts.stock !== 'object' || Array.isArray(opts.stock)) throw new TypeError(`${who}: stock must be an object { place: { item: loads } }`);
      for (const [place, items] of Object.entries(opts.stock)) {
        if (!items || typeof items !== 'object' || Array.isArray(items)) throw new TypeError(`${who}: stock["${place}"] must be an object { item: loads }`);
        const m = new Map<string, number>();
        for (const [item, n] of Object.entries(items)) {
          if (!(Number.isInteger(n) && n >= 0 && n <= WMS_LIMITS.quantity)) throw new RangeError(`${who}: stock["${place}"]["${item}"] must be a whole number from 0 to ${WMS_LIMITS.quantity}, not ${String(n)}`);
          if (n) m.set(item, n);
        }
        const room = this.aisles.get(place);
        const all = [...m.values()].reduce((s, n) => s + n, 0);
        if (room !== undefined && all > room) throw new RangeError(`${who}: stock["${place}"] has ${all} loads, more than the ${room} places of aisle "${place}"`);
        this.stockMap.set(place, m);
      }
    }
  }

  /** The site's time: seconds of simulated time of the latest event, or of `tick`. */
  get now(): number {
    return this.clock;
  }

  /** Move the site's time on to `t` with no event (a clock), so that trucks that should have come show as overdue. It never goes back. */
  tick(t: number): void {
    if (!(typeof t === 'number' && Number.isFinite(t) && t >= 0)) throw new RangeError(`LiveSite.tick: t must be seconds of simulated time, 0 or more, not ${String(t)}`);
    if (t > this.clock) this.clock = t;
  }

  /** How many events ended each way. `messages` counts them all. */
  get stats(): Record<(typeof COUNTERS)[number], number> {
    return { ...this.counts };
  }

  /** Sources heard from, in the order first heard. */
  get sources(): readonly WmsSource[] {
    return [...this.sourceMap.values()].map((s) => ({ ...s }));
  }

  /**
   * The site as the screens read it: `<DoorBoard site={() => live.site}>`,
   * `<TruckLists>`, `doorStates`, `truckStates`, and with stock `<StockView>`
   * and `stockState`. It holds doors, yards and racks; there are no fleets,
   * pick areas or shipping plans in it, as no model runs.
   */
  get site(): BuiltOperations {
    let nodes = this.template.nodes;
    const storage = this.observedState().storage ?? {};
    if (Object.keys(storage).length) {
      if (this.stockBuilt?.version !== this.stockVersion) this.stockBuilt = { version: this.stockVersion, built: startFromState(this.scenario, { storage }).built };
      nodes = this.stockBuilt.built.nodes;
    }
    if (this.view && this.view.nodes === nodes) return this.view;
    this.view = {
      ...this.template,
      nodes,
      doors: [...this.doorMap.values()],
      yards: this.yardViews,
      fleets: [],
      pickAreas: [],
      shipping: [],
    } as unknown as BuiltOperations;
    return this.view;
  }

  // ------------------------------------------------------------ input

  /**
   * Take a payload from any transport: an event object, a list of them (at
   * most 1000), or the same as JSON text or bytes (at most 65536 characters).
   * Returns what happened to each event; never throws on bad input.
   */
  feed(payload: unknown, topic?: string): WmsResult[] {
    this.records?.push(topic === undefined ? { at: this.clock, payload: copyPayload(payload) } : { at: this.clock, topic, payload: copyPayload(payload) });
    let p = payload;
    if (p instanceof Uint8Array || p instanceof ArrayBuffer) {
      const bytes = p instanceof ArrayBuffer ? new Uint8Array(p) : p;
      if (bytes.length > WMS_LIMITS.textLength) return [this.reject('tooLarge', `${bytes.length} bytes is over the ${WMS_LIMITS.textLength} accepted`)];
      p = new TextDecoder().decode(bytes);
    }
    if (typeof p === 'string') {
      if (p.length > WMS_LIMITS.textLength) return [this.reject('tooLarge', `${p.length} characters of text is over the ${WMS_LIMITS.textLength} accepted`)];
      try {
        p = JSON.parse(p);
      } catch {
        return [this.reject('invalid', 'text that is not JSON')];
      }
    }
    if (Array.isArray(p)) {
      if (p.length > WMS_LIMITS.batch) return [this.reject('tooLarge', `a batch of ${p.length} events is over the ${WMS_LIMITS.batch} accepted`)];
      return p.map((m) => this.apply(m));
    }
    return [this.apply(p)];
  }

  /** A message handler for `connectMqtt` or `connectWebSocket` (`onMessage: live.handler()`); the topic is kept in a recording, not read. */
  handler(): (topic: string, payload: unknown) => void {
    return (topic, payload) => {
      this.feed(payload, topic || undefined);
    };
  }

  /**
   * Take a CSV file of events: a header row of field names (the site's own,
   * with a mapping), then one event a row. Numbers written as text are read
   * as numbers; empty cells are missing. A file that can't be read is one
   * problem; a bad row is one problem naming its line.
   */
  feedCsv(text: string, name = 'CSV'): WmsResult[] {
    if (typeof name !== 'string') throw new TypeError('LiveSite.feedCsv: name must be text');
    if (this.records) this.records.push({ at: this.clock, topic: `csv:${name}`, payload: typeof text === 'string' ? text : null });
    if (typeof text !== 'string') return [this.reject('invalid', `${name}: a CSV file must be text`)];
    if (text.length > WMS_LIMITS.csvLength) return [this.reject('tooLarge', `${name}: ${text.length} characters is over the ${WMS_LIMITS.csvLength} accepted in one file`)];
    const t = text.replace(/^﻿/, '');
    let rows: { cells: string[]; line: number }[];
    try {
      rows = csvRows(t, delimiterOf(t), name);
    } catch (e) {
      return [this.reject('invalid', `${name}: ${(e as Error).message}`)];
    }
    const [head, ...body] = rows;
    if (!head) return [];
    if (body.length > WMS_LIMITS.csvRows) return [this.reject('tooLarge', `${name}: ${body.length} rows is over the ${WMS_LIMITS.csvRows} accepted in one file`)];
    const heads = head.cells.map((h) => h.trim());
    const map = this.map ?? { version: 1 as const };
    return body.map((r) => {
      // No prototype: a column may be called anything.
      const raw: Record<string, unknown> = Object.create(null);
      heads.forEach((h, i) => {
        if (h && !Object.hasOwn(raw, h)) raw[h] = r.cells[i] ?? '';
      });
      return this.applyOne(fromSite(raw, map), `${name} line ${r.line}: `);
    });
  }

  /** Apply one event (an object, in the site's own form if there is a mapping). Returns what happened to it; never throws on bad input. */
  apply(event: unknown): WmsResult {
    if (this.map && event && typeof event === 'object' && !Array.isArray(event)) return this.applyOne(fromSite(Object.fromEntries(Object.entries(event)), this.map), '');
    return this.applyOne(event, '');
  }

  private applyOne(event: unknown, where: string): WmsResult {
    const bad = checkWmsEvent(event);
    if (bad) return this.reject('invalid', where + bad, (event && typeof event === 'object' ? event : {}) as Partial<WmsEvent>);
    // A plain copy of its own fields: nothing is read from a prototype.
    const m = Object.fromEntries(Object.entries(event as object)) as unknown as WmsEvent;
    const t = this.time(m.t);
    if (typeof t === 'string') return this.reject('invalid', where + t, m);
    let src = this.sourceMap.get(m.source);
    if (src) {
      if (m.seq === src.seq) return this.reject('duplicate', `${where}seq ${m.seq} again`, m);
      if (m.seq < src.seq && src.seq - m.seq <= 1000) return this.reject('late', `${where}seq ${m.seq} came after ${src.seq}`, m);
    } else if (this.sourceMap.size >= WMS_LIMITS.sources) return this.reject('dropped', `${where}a new source over the ${WMS_LIMITS.sources} allowed`, m);
    const r = this.change(m, t);
    if (r !== null && r.result === 'unknown') return this.reject('unknown', where + r.reason, m);
    if (r !== null && r.result === 'dropped') return this.reject('dropped', where + r.reason, m);
    // Well addressed: its sequence number is used, also when it can't be done.
    if (!src) {
      src = { id: m.source, seq: m.seq, t, missed: 0 };
      this.sourceMap.set(m.source, src);
    } else if (m.seq > src.seq + 1) src.missed += m.seq - src.seq - 1;
    src.seq = m.seq;
    src.t = t;
    if (r !== null) return this.reject('conflict', where + r.reason, m);
    this.counts.messages++;
    this.counts.applied++;
    if (t > this.clock) this.clock = t;
    return 'applied';
  }

  /** Seconds of simulated time of an event's `t`, or what is wrong with it. */
  private time(t: number | string): number | string {
    const s = this.start;
    let x: number;
    if (typeof t === 'number') x = s ? t - s.t0 / 1000 : t;
    else {
      const m = moment(t.trim());
      if (typeof m !== 'string' && 'date' in m && !s) return `t "${t}" is a date, so a start is needed (the date and time of simulated time 0, in the mapping or the options)`;
      const v = secondsFrom(s?.t0, t.trim(), 't', s?.zone ?? 0);
      if (typeof v === 'string') return v;
      x = v;
    }
    if (x < 0) return `t ${JSON.stringify(t)} is before the start of the day`;
    if (x > SCENARIO_LIMITS.maxDuration) return `t ${JSON.stringify(t)} is more than 30 days after the start of the day`;
    return x;
  }

  private reject(result: Exclude<WmsResult, 'applied'>, reason: string, m: Partial<WmsEvent> = {}): Exclude<WmsResult, 'applied'> {
    this.counts.messages++;
    this.counts[result]++;
    const p: WmsProblem = { t: this.clock, result, reason };
    if (typeof m.source === 'string') p.source = m.source.slice(0, WMS_LIMITS.idLength);
    if (typeof m.seq === 'number') p.seq = m.seq;
    if (typeof m.kind === 'string') p.kind = m.kind.slice(0, 50);
    this.problems.push(p);
    if (this.problems.length > KEEP_PROBLEMS) this.problems.splice(0, this.problems.length - KEEP_PROBLEMS);
    return result;
  }

  /** The booked truck an event names, or why there is none. */
  private truck(m: WmsEvent): Rec | string {
    const all = (this.byId.get(m.truck!) ?? []).filter((r) => m.at === undefined || r.at === m.at);
    if (!all.length) return `no truck "${m.truck}" is booked${m.at === undefined ? '' : ` at "${m.at}"`}`;
    if (all.length > 1) return `"${m.truck}" is booked at ${all.map((r) => r.at).join(' and ')}; say which in "at"`;
    return all[0]!;
  }

  private visitOf(r: Rec): TruckVisit {
    if (r.visit) return r.visit;
    const a = r.a;
    const v: TruckVisit = { id: r.id, booked: a.at, ...(a.leaveBy !== undefined && { leaveBy: a.leaveBy }), ...(a.loads !== undefined && { planned: a.loads }), ...(a.takes !== undefined && { takes: a.takes }), unloaded: 0, loaded: 0 };
    r.visit = v;
    (r.yard ? this.yardViews.find((y) => y.id === r.at)!.visits : r.doors[0]!.visits).push(v);
    return v;
  }

  /** Make the change an event tells of. Null when done, else why not. */
  private change(m: WmsEvent, t: number): { result: 'unknown' | 'conflict' | 'dropped'; reason: string } | null {
    const unknown = (reason: string) => ({ result: 'unknown' as const, reason });
    const conflict = (reason: string) => ({ result: 'conflict' as const, reason });
    const kind: WmsEventKind = m.kind;
    if (kind.startsWith('truck.')) {
      const r = this.truck(m);
      if (typeof r === 'string') return unknown(r);
      const v = r.visit;
      const gone = v?.left !== undefined ? 'has left' : v?.noShow ? 'is cancelled' : null;
      if (kind === 'truck.arrived') {
        if (v && !v.noShow) return conflict(`truck "${r.id}" has already come (${v.left !== undefined ? 'and left' : r.door ? `at ${r.door.id}` : 'waits'})`);
        const x = this.visitOf(r);
        delete x.noShow;
        x.arrived = t;
        return null;
      }
      if (kind === 'truck.cancelled') {
        if (v && !v.noShow) return conflict(`truck "${r.id}" has already come`);
        if (v?.noShow) return conflict(`truck "${r.id}" is already cancelled`);
        this.visitOf(r).noShow = true;
        return null;
      }
      if (kind === 'truck.at-door') {
        const d = this.doorMap.get(m.door!);
        if (!d) return unknown(`no door "${m.door}" (doors: ${[...this.doorMap.keys()].join(', ')})`);
        if (gone) return conflict(`truck "${r.id}" ${gone}`);
        if (!r.doors.includes(d)) return conflict(`truck "${r.id}" is booked at ${r.at}${r.yard ? `, for doors ${r.doors.map((x) => x.id).join(', ')}` : ''}, not at door "${d.id}"`);
        if (r.door) return conflict(`truck "${r.id}" is already at door "${r.door.id}"`);
        if (d.rec) return conflict(`door "${d.id}" has truck "${d.rec.id}" at it`);
        const x = this.visitOf(r);
        x.arrived ??= t;
        x.called = x.docked = t;
        if (r.yard) {
          x.door = d.id;
          d.visits.push(x);
        }
        r.door = d;
        d.rec = r;
        d.visit = x;
        return null;
      }
      if (kind === 'truck.progress') {
        if (gone) return conflict(`truck "${r.id}" ${gone}`);
        if (!r.door) return conflict(`truck "${r.id}" is not at a door`);
        const x = r.visit!;
        // Running totals: they never fall, and never go over what the truck is booked for.
        const dir = directionOf(r, r.door);
        const caps = { unloaded: dir === 'outbound' ? undefined : (r.a.loads ?? r.door.capacity), loaded: dir === 'inbound' ? undefined : dir === 'both' ? (r.a.takes ?? r.door.capacity) : (r.a.loads ?? r.door.capacity) };
        for (const k of ['unloaded', 'loaded'] as const) {
          const n = m[k];
          if (n === undefined) continue;
          if (caps[k] === undefined && n > 0) return conflict(`truck "${r.id}" ${k} ${n} at door "${r.door.id}", which only ${k === 'loaded' ? 'unloads trucks (an inbound door)' : 'loads trucks (an outbound door)'}`);
          if (n < x[k]) return conflict(`truck "${r.id}" ${k} ${n}, below the ${x[k]} told before (progress is a running total)`);
          const cap = caps[k];
          if (cap !== undefined && n > cap) return conflict(`truck "${r.id}" ${k} ${n}, over the ${cap} loads it is booked for`);
        }
        const moved = (m.unloaded ?? x.unloaded) - x.unloaded + ((m.loaded ?? x.loaded) - x.loaded);
        if (moved > 0) this.moves.push({ t, rec: r, n: moved });
        if (m.unloaded !== undefined) x.unloaded = m.unloaded;
        if (m.loaded !== undefined) x.loaded = m.loaded;
        r.progressed = true;
        return null;
      }
      // truck.departed
      if (gone) return conflict(`truck "${r.id}" ${gone}`);
      if (v?.arrived === undefined) return conflict(`truck "${r.id}" has not come yet, so it can't leave (send truck.arrived or truck.at-door first)`);
      if (t < v.arrived) return conflict(`truck "${r.id}" leaves at ${t} s, before it came at ${v.arrived} s`);
      const x = this.visitOf(r);
      x.left = t;
      if (r.door) {
        r.door.rec = undefined;
        r.door.visit = undefined;
        r.door = undefined;
      }
      return null;
    }
    if (kind.startsWith('order.')) {
      let truck: Rec | undefined;
      if (m.truck !== undefined) {
        const r = this.truck(m);
        if (typeof r === 'string') return unknown(r);
        truck = r;
      }
      // A truck at a door that only unloads takes no loads (as for truck.progress). Refused before anything changes.
      if (kind === 'order.loaded' && truck?.door && directionOf(truck, truck.door) === 'inbound') return conflict(`order "${m.order}" loaded on truck "${truck.id}" at door "${truck.door.id}", which only unloads trucks (an inbound door)`);
      let o = this.orderMap.get(m.order!);
      if (!o) {
        if (this.orderMap.size >= WMS_LIMITS.orders) return { result: 'dropped', reason: `a new order over the ${WMS_LIMITS.orders} followed` };
        this.orderMap.set(m.order!, (o = { id: m.order!, stage: 'released' }));
      }
      const stage = kind.slice(6) as LiveOrderStage;
      if (o[stage] !== undefined) return conflict(`order "${o.id}" is already ${stage}`);
      o[stage] = t;
      if (LIVE_ORDER_STAGES.indexOf(stage) >= LIVE_ORDER_STAGES.indexOf(o.stage)) o.stage = stage;
      if (truck) {
        o.truck = truck.id;
        // Loads on a truck that tells no progress of its own: one per order loaded.
        if (stage === 'loaded' && !truck.progressed && truck.door) {
          truck.visit!.loaded++;
          this.moves.push({ t, rec: truck, n: 1 });
        }
      }
      return null;
    }
    if (kind.startsWith('task.')) {
      if (m.truck !== undefined) {
        const r = this.truck(m);
        if (typeof r === 'string') return unknown(r);
      }
      const had = this.taskMap.get(m.task!);
      if (kind === 'task.started') {
        if (had) return conflict(`task "${m.task}" is already under way`);
        if (this.taskMap.size >= WMS_LIMITS.tasks) return { result: 'dropped', reason: `a task over the ${WMS_LIMITS.tasks} followed at once` };
        const { task, person, vehicle, what, order, truck, to } = m;
        this.taskMap.set(task!, { id: task!, ...(person !== undefined && { person }), ...(vehicle !== undefined && { vehicle }), ...(what !== undefined && { what }), ...(order !== undefined && { order }), ...(truck !== undefined && { truck }), ...(to !== undefined && { to }), started: t });
        return null;
      }
      this.taskMap.delete(m.task!);
      this.done++;
      return null;
    }
    if (kind.startsWith('shift.')) {
      const on = kind === 'shift.started';
      if (m.crew !== undefined) {
        if (!this.crewIds.has(m.crew)) return unknown(`no crew "${m.crew}" in the scenario`);
        if (on) this.crews.add(m.crew);
        else this.crews.delete(m.crew);
        return null;
      }
      if (on && !this.people.has(m.person!) && this.people.size >= WMS_LIMITS.workers) return { result: 'dropped', reason: `a person over the ${WMS_LIMITS.workers} followed` };
      if (on) this.people.add(m.person!);
      else this.people.delete(m.person!);
      return null;
    }
    // stock.moved
    const qty = m.qty ?? 1;
    const item = m.item!;
    if (m.from !== undefined) {
      const have = this.stockMap.get(m.from)?.get(item) ?? 0;
      if (have < qty) return conflict(`only ${have} of "${item}" at "${m.from}", not ${qty}`);
    }
    if (m.to !== undefined) {
      const room = this.aisles.get(m.to);
      const there = this.stockMap.get(m.to);
      if (!there && this.stockMap.size >= WMS_LIMITS.places) return { result: 'dropped', reason: `a place over the ${WMS_LIMITS.places} followed` };
      if (there && !there.has(item) && there.size >= WMS_LIMITS.places) return { result: 'dropped', reason: `an item over the ${WMS_LIMITS.places} followed at "${m.to}"` };
      const all = [...(there?.values() ?? [])].reduce((s, n) => s + n, 0);
      if (room !== undefined && all + qty > room) return conflict(`aisle "${m.to}" has ${room - all} free places, not ${qty}`);
      if ((there?.get(item) ?? 0) + qty > WMS_LIMITS.quantity) return conflict(`more than ${WMS_LIMITS.quantity} of "${item}" at "${m.to}"`);
    }
    if (m.from !== undefined) {
      const f = this.stockMap.get(m.from)!;
      const left = f.get(item)! - qty;
      if (left) f.set(item, left);
      else f.delete(item);
    }
    if (m.to !== undefined) {
      let to = this.stockMap.get(m.to);
      if (!to) this.stockMap.set(m.to, (to = new Map()));
      to.set(item, (to.get(item) ?? 0) + qty);
    }
    this.stockVersion++;
    return null;
  }

  // ------------------------------------------------------------ output

  /** The site now, as plain data: doors, trucks, orders, tasks, shifts and stock. */
  snapshot(): SiteSnapshot {
    const orders = Object.fromEntries(LIVE_ORDER_STAGES.map((s) => [s, 0])) as Record<LiveOrderStage, number>;
    for (const o of this.orderMap.values()) orders[o.stage]++;
    const stock: Record<string, Record<string, number>> = {};
    for (const [place, items] of [...this.stockMap].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) stock[place] = Object.fromEntries([...items].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
    return {
      now: this.clock,
      doors: doorStates(this.site),
      trucks: truckStates(this.site),
      orders,
      tasks: [...this.taskMap.values()].sort((a, b) => a.started - b.started).map((x) => ({ ...x })),
      finished: this.done,
      onShift: { people: [...this.people].sort(), crews: [...this.crews].sort() },
      stock,
    };
  }

  /** One order as the feed tells it. */
  order(id: string): LiveOrder | undefined {
    const o = this.orderMap.get(id);
    return o && { ...o };
  }

  /** Every order the feed has told of, in the order first heard. */
  get orders(): LiveOrder[] {
    return [...this.orderMap.values()].map((o) => ({ ...o }));
  }

  /** The trucks that have come or are known not to, for `arrivals` of `forecastTrucks`, `planAgainstActual` and `handover`. */
  arrivals(): TruckArrival[] {
    const out: TruckArrival[] = [];
    for (const r of this.recs) {
      const v = r.visit;
      if (!v) continue;
      const at = (this.byId.get(r.id)?.length ?? 0) > 1 ? { at: r.at } : {};
      if (v.noShow) out.push({ truck: r.id, ...at, missing: true });
      else out.push({ truck: r.id, ...at, came: v.arrived ?? v.docked ?? v.left ?? this.clock });
    }
    return out;
  }

  /** The stock in the scenario's storage aisles, for `startFromState`: one load per unit, with its item as `data.sku`. */
  observedState(): ObservedState {
    const storage: NonNullable<ObservedState['storage']> = {};
    for (const [place, items] of this.stockMap) {
      if (!this.aisles.has(place)) continue;
      storage[place] = [...items]
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .flatMap(([sku, n]) => Array.from({ length: n }, () => ({ data: { sku } })));
    }
    return Object.keys(storage).length ? { storage } : {};
  }

  /** The scenario built with the stock the feed tells of, ready to run on: `startFromState(scenario, live.observedState())`. */
  startFromState(opts: { seed?: number } = {}): ReturnType<typeof startFromState> {
    return startFromState(this.scenario, this.observedState(), opts);
  }

  /**
   * The operations as they stand now, for runs that start from the site as it
   * is: trucks that have left or are cancelled are taken off the list; a truck
   * at a door comes back to it at `now` with only the loads it has left; trucks
   * waiting come at `now`, in the order they came; orders loaded or shipped are
   * taken off the order lists. `arrivals` says that those trucks have come.
   * With `due: true` a truck still to come whose booking has passed is booked
   * on to `now` (for runs that have no `arrivals`, such as `tryChanges`).
   */
  forecastInput(opts: { due?: boolean } = {}): {
    operations: OperationsSpec;
    arrivals: TruckArrival[];
    now: number;
    finished: { id: string; at: string }[];
    /** Trucks at a door that have done all their booked loads but not left: left out, so their doors are free from `now`. */
    doneAtDoor?: { id: string; at: string }[];
  } {
    assertKnownKeys(opts, ['due'], 'LiveSite.forecastInput');
    const now = this.clock;
    const ops = copy(this.operations);
    const arrivals: TruckArrival[] = [];
    const finished: { id: string; at: string }[] = [];
    const doneAtDoor: { id: string; at: string }[] = [];
    const ship = new Set((ops.shipping ?? []).flatMap((s) => s.doors));
    const rewrite = (at: string, list: AppointmentSpec[] | undefined): AppointmentSpec[] | undefined => {
      if (!list) return list;
      const ranked: { rank: number; key: number; a: AppointmentSpec }[] = [];
      list.forEach((a0, i) => {
        const a = { ...a0, id: a0.id ?? `${at}/${i + 1}` };
        const r = this.recs.find((x) => x.at === at && x.id === a.id)!;
        const v = r.visit;
        if (v && (v.noShow || v.left !== undefined)) {
          finished.push({ id: a.id, at });
          return;
        }
        if (!v || v.arrived === undefined) {
          if (opts.due && a.at < now) a.delay = (a.delay ?? 0) + (now - a.at);
          ranked.push({ rank: 2, key: 0, a });
          return;
        }
        // It has come: it comes at `now` for sure.
        delete a.late;
        delete a.noShow;
        a.at = Math.min(a.at, now);
        if (now > a.at) a.delay = now - a.at;
        else delete a.delay;
        arrivals.push({ truck: a.id, ...((this.byId.get(a.id)?.length ?? 0) > 1 && { at }), came: now });
        const d = r.door;
        if (!d) {
          ranked.push({ rank: 1, key: v.arrived, a });
          return;
        }
        if (r.yard) a.doors = [d.id];
        if (!ship.has(d.id)) {
          // Only the loads it has left.
          const dir = directionOf(r, d);
          const into = a.loads ?? d.capacity;
          if (dir === 'inbound') a.loads = Math.max(0, into - v.unloaded);
          else if (dir === 'outbound') a.loads = Math.max(0, into - v.loaded);
          else if (v.unloaded < into) a.loads = into - v.unloaded;
          else {
            a.direction = 'outbound';
            a.loads = Math.max(0, (a.takes ?? d.capacity) - v.loaded);
            delete a.takes;
          }
          if (a.loads === 0) {
            // All its loads done, not yet gone: it leaves the door now, so the forecast leaves it out.
            arrivals.pop();
            doneAtDoor.push({ id: a.id, at });
            return;
          }
        }
        ranked.push({ rank: 0, key: v.docked ?? now, a });
      });
      // At a door first, then those waiting, in the order they came; then the rest as booked.
      return ranked.sort((x, y) => x.rank - y.rank || x.key - y.key).map((x) => x.a);
    };
    for (const [id, d] of Object.entries(ops.docks ?? {})) if (d.appointments) d.appointments = rewrite(id, d.appointments);
    for (const y of ops.yards ?? []) y.appointments = rewrite(y.id, y.appointments);
    // Orders that are on a truck or gone are not picked again; those of a truck that has left go on the next.
    const away = new Set([...this.orderMap.values()].filter((o) => o.stage === 'loaded' || o.stage === 'shipped').map((o) => o.id));
    const gone = new Set(finished.map((f) => f.id));
    if (ops.orders) {
      for (const o of ops.orders) {
        if (!o.list) continue;
        o.list = o.list.filter((l) => l.id === undefined || !away.has(l.id));
        for (const l of o.list) if (l.truck !== undefined && gone.has(l.truck)) delete l.truck;
      }
      ops.orders = ops.orders.filter((o) => !o.list || o.list.length);
      if (!ops.orders.length) delete ops.orders;
    }
    return { operations: assertOperations(ops, this.scenario), arrivals, now, finished, ...(doneAtDoor.length && { doneAtDoor }) };
  }

  /**
   * "Will it leave on time?" from the site as it is: `forecastTrucks` from
   * `now`, with the trucks at doors, waiting and gone as the feed tells. A
   * truck at a door is not queued again: it goes on with the loads it has
   * left. Trucks that have left or are cancelled are in the list as they are.
   */
  forecastTrucks(opts: { seed?: number; seeds?: readonly number[]; until?: number } = {}): TrucksForecast {
    assertKnownKeys(opts, ['seed', 'seeds', 'until'], 'LiveSite.forecastTrucks');
    const { operations, arrivals, now, finished, doneAtDoor = [] } = this.forecastInput();
    const left = this.recs.filter((r) => finished.some((f) => f.id === r.id && f.at === r.at));
    const done = this.recs.filter((r) => doneAtDoor.some((f) => f.id === r.id && f.at === r.at));
    const rest = this.recs.length - left.length - done.length;
    const f: TrucksForecast = rest
      ? forecastTrucks(this.scenario, operations, { ...opts, now, arrivals })
      : { now, until: opts.until ?? [...left, ...done].reduce((t, r) => Math.max(t, r.a.leaveBy ?? r.a.at), now) + 3600, runs: (opts.seeds ?? Array.from({ length: 40 })).length, trucks: [] };
    const known = (share: number): Chance => ({ share, low: share, high: share });
    for (const t of f.trucks) {
      const r = this.recs.find((x) => x.id === t.id && x.at === t.at)!;
      // What it is now, and its booking, by the feed: the forecast's are those of the runs' start.
      t.booked = r.a.at;
      t.now = r.door ? 'at the door' : r.visit?.arrived !== undefined ? 'waiting' : 'due';
      if (r.door) t.door = r.door.id;
      else if (!r.yard) t.door = r.at;
      else delete t.door;
    }
    for (const r of left) {
      const v = r.visit!;
      const leaveBy = r.a.leaveBy;
      const out: TruckForecast = v.noShow
        ? { id: r.id, at: r.at, booked: r.a.at, ...(leaveBy !== undefined && { leaveBy }), now: 'missing', ...(leaveBy !== undefined && leaveBy <= f.until && { late: known(0) }), missing: known(1), leaves: {} }
        : {
            id: r.id,
            at: r.at,
            booked: r.a.at,
            ...(leaveBy !== undefined && { leaveBy }),
            now: 'left',
            ...((v.door ?? (r.yard ? undefined : r.at)) !== undefined && { door: v.door ?? r.at }),
            ...(leaveBy !== undefined && leaveBy <= f.until && { late: known(v.left! > leaveBy + 1e-9 ? 1 : 0) }),
            missing: known(0),
            leaves: { early: v.left!, middle: v.left!, latest: v.left! },
          };
      f.trucks.push(out);
    }
    // At a door with all its loads done: it leaves now.
    for (const r of done) {
      const leaveBy = r.a.leaveBy;
      f.trucks.push({
        id: r.id,
        at: r.at,
        booked: r.a.at,
        ...(leaveBy !== undefined && { leaveBy }),
        now: 'at the door',
        door: r.door!.id,
        ...(leaveBy !== undefined && leaveBy <= f.until && { late: known(now > leaveBy + 1e-9 ? 1 : 0) }),
        missing: known(0),
        leaves: { early: now, middle: now, latest: now },
      });
    }
    // Soonest leaveBy first, those without one last, as forecastTrucks lists them.
    f.trucks.sort((x, y) => (x.leaveBy ?? Infinity) - (y.leaveBy ?? Infinity) || x.booked - y.booked);
    return f;
  }

  /**
   * "What if?" from the site as it is: `tryChanges` on the operations of
   * `forecastInput({ due: true })`, so trucks gone are gone, trucks at doors
   * and waiting are there at `now`, and changes act on what is left of the day.
   */
  tryChanges(plans: readonly Plan[], opts: TryChangesOptions = {}): TryChangesResult {
    return tryChanges(this.scenario, this.forecastInput({ due: true }).operations, plans, opts);
  }

  /**
   * Work booked against work done, with `now` from the feed. Up to `now`, the work done is what the feed
   * reported: the loads unloaded and loaded on trucks that have a `leaveBy`, at the times they were told (an
   * order loaded on a truck that tells no progress counts as one load). From `now` on, the forecast starts
   * from the site as it is, as `forecastTrucks` does: trucks at doors go on with the loads they have left,
   * those waiting come at `now`, those gone are gone. What is booked is simulated from the trucks that
   * have really come (`arrivals`), as `planAgainstActual` does.
   */
  planAgainstActual(opts: Omit<PlanAgainstActualOptions, 'now' | 'arrivals'> = {}): PlanAgainstActual {
    assertKnownKeys(opts, ['seed', 'seeds', 'until', 'every'], 'LiveSite.planAgainstActual');
    const fi = this.forecastInput({ due: true });
    const moves = this.moves.filter((m) => m.rec.a.leaveBy !== undefined);
    const done = (t: number) => moves.reduce((n, m) => n + (m.t <= t + 1e-9 ? m.n : 0), 0);
    return planAgainstActualWith(this.scenario, this.operations, { ...opts, now: this.clock, arrivals: this.arrivals() }, { done, operations: fi.operations, arrivals: fi.arrivals });
  }

  // ------------------------------------------------------------ recording

  /** What was received so far, with the option `record`: one `{ at, topic, payload }` per payload, in the order received. */
  get recorded(): readonly WmsRecord[] {
    if (!this.records) throw new Error('LiveSite: give the option record: true to keep what is received');
    return this.records;
  }

  /** The same as JSON lines, for a file that `parseWmsRecording` reads back. */
  recording(): string {
    return this.recorded.map((r) => JSON.stringify(r)).join('\n') + (this.recorded.length ? '\n' : '');
  }
}

/** A payload as it can be kept: bytes as text. */
function copyPayload(p: unknown): unknown {
  if (p instanceof ArrayBuffer) return new TextDecoder().decode(new Uint8Array(p));
  if (p instanceof Uint8Array) return new TextDecoder().decode(p);
  if (typeof p === 'string') return p;
  try {
    return p === undefined ? null : copy(p);
  } catch {
    return null;
  }
}
