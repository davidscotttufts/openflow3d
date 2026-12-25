import { failures } from '../core/failures.js';
import { assertKnownKeys } from '../core/keys.js';
import type { FlowNode, Load } from '../core/load.js';
import type { Simulation } from '../core/simulation.js';
import { type Router, Track } from '../core/track.js';
import { type DriftAlarm, type Forecast, ShadowTwin, type ShadowOptions } from '../data/shadow.js';
import { type ControllerMap, type TagMapping, exitsOf, validateControllerMap } from './mapping.js';
import {
  type AnalogMessage,
  CONTROLLER_LIMITS,
  type ControllerMessage,
  EQUIPMENT_STATES,
  type EquipmentState,
  STATION_STATES,
  type StationState,
  checkControllerMessage,
} from './messages.js';

/** What happened to one message. */
export type ApplyResult = 'applied' | 'duplicate' | 'outOfOrder' | 'invalid' | 'unknown' | 'dropped' | 'conflict' | 'tooLarge';

/** A drift alarm from shadow mode. */
export interface LiveAlarm {
  /** Simulation time it was raised. */
  t: number;
  /**
   * "occupancy": a zone occupied in one and empty in the other for longer than `zoneAfter`;
   * "equipment": equipment faulted in one only for longer than `faultAfter`;
   * "throughput": a counter persistently below or above its forecast (`ShadowTwin`).
   */
  kind: 'occupancy' | 'equipment' | 'throughput';
  /** The node or failure target, or for throughput the counter. */
  target: string;
  /** The gateway tag, when the mismatch came from one. */
  tag?: string;
  /** For occupancy: metres along the track. */
  at?: number;
  /** "plant-only" or "model-only" for occupancy and faults; "low" or "high" for throughput. */
  side: 'plant-only' | 'model-only' | 'low' | 'high';
  /** When the mismatch began (simulation time; for throughput the window's start). */
  since: number;
  /** When it ended, once it has. Throughput alarms are for one window and have none. */
  cleared?: number;
  /** In a sentence. */
  text: string;
}

/** A piece of equipment as the plant last reported it. */
export interface PlantEquipment {
  /** Scenario id or failure target. */
  target: string;
  /** "equipment" for state messages, "station" for station messages. */
  kind: 'equipment' | 'station';
  state: EquipmentState | StationState;
  reason: string | null;
  /** Simulation time of the report that set this state. */
  since: number;
  source: string;
  tag?: string;
}

/** A photo-eye or zone as the plant last reported it. */
export interface PlantZone {
  /** The track. */
  node: string;
  /** Metres along it (the zone's middle). */
  at: number;
  /** Zone length, metres (0 for a photo-eye). */
  zone: number;
  occupied: boolean;
  /** The plant's id of the load seen, if it said. */
  load: string | null;
  since: number;
  source: string;
  tag?: string;
}

/** An analog value as the plant last reported it. */
export interface PlantAnalog {
  /** The analog value's name. */
  name: string;
  value: number;
  /** Its unit, from the message or the tag's mapping, if either gave one. */
  unit?: string;
  /** Simulation time of the report. */
  since: number;
  source: string;
  tag?: string;
}

/** A counter that fell (strict counters): the plant reset it or it wrapped. The newest 100 are kept. */
export interface LiveCounterReset {
  /** Simulation time. */
  t: number;
  counter: string;
  /** The value before, and the value that came in. */
  from: number;
  to: number;
  /** In a sentence. */
  reason: string;
  source: string;
  tag?: string;
}

/** A source (a gateway or PLC) as heard from. */
export interface LiveSource {
  id: string;
  /** Last sequence number accepted. */
  seq: number;
  /** Timestamp of the last message accepted (the gateway's clock). */
  t: number;
  /** Simulation time it was last heard from. */
  seen: number;
  /** True when nothing has been heard for longer than `staleAfter`. */
  stale: boolean;
}

/** A message that was not applied, and why. The newest 100 are kept. */
export interface LiveProblem {
  t: number;
  result: Exclude<ApplyResult, 'applied'>;
  reason: string;
  source?: string;
  seq?: number;
  tag?: string;
}

export interface LiveConveyorOptions {
  id: string;
  /**
   * "mirror" (default): the model follows the plant, for the 3D view: equipment goes down and up as
   * reported, loads are put where sensors see them, routes follow reported decisions.
   * "shadow": the model runs on its own; reports are compared with it and differences raise alarms.
   */
  mode?: 'mirror' | 'shadow';
  /** Gateway tags → scenario ids and positions. Checked against the simulation when created. */
  map?: ControllerMap;
  /** Size and kind of loads created where the plant sees one and the model has none (mirror). Default the library's default load. */
  load?: { kind?: string; length?: number; width?: number; height?: number };
  /**
   * Mirror: a model load within this many metres of a sensor that sees a load is moved there rather
   * than a new one made; and the most any neighbouring load is moved to make room. Default 1.5.
   */
  snap?: number;
  /**
   * Metres of slack at a sensor's edges. A model load reaching within this of a sensor counts as
   * seen by it; a clear sensor moves only loads more than this inside its edge. Default 0.1.
   */
  tolerance?: number;
  /** Shadow: seconds a zone may differ before an alarm. Default 30. */
  zoneAfter?: number;
  /** Shadow: seconds equipment may be faulted in one only before an alarm. Default 10. */
  faultAfter?: number;
  /** Shadow: seconds between comparisons of zones and faults. Default 1. */
  checkEvery?: number;
  /** Shadow: a forecast of counters (`forecast` in openflow3d/data); the plant's counters are compared with it each window. */
  forecast?: Forecast;
  /** Shadow: CUSUM settings for the throughput comparison (`ShadowTwin`). */
  drift?: ShadowOptions;
  /** Shadow: the plant's counter values at the forecast's start. Default: the first value heard for each counter. */
  driftStart?: Record<string, number>;
  /** Seconds without a message before a source is stale; a stale source raises no new zone or fault alarms (one already raised stays open until the plant or the model changes). Default 30. */
  staleAfter?: number;
  /** Most sources heard from at once; a message from one more is dropped. Default 64. */
  maxSources?: number;
  /** Most plant load ids followed at once; the oldest is forgotten past it. Default 10000. */
  maxLoads?: number;
  /**
   * "lenient" (default): a counter may take any finite number, as bridge maps that send signed or
   * scaled values as counters need. "strict": a negative or fractional counter value is invalid
   * (dropped and counted in `.invalid`), and a value below the last is a reset or wrap: applied,
   * counted in `.counterResets` and kept in `resets` with a reason. Send signed or scaled values as
   * `analog` messages instead.
   */
  counters?: 'lenient' | 'strict';
  /** Called for each alarm as it is raised. An error it throws is counted, not passed on. */
  onAlarm?: (alarm: LiveAlarm) => void;
}

const OPTION_KEYS = ['id', 'mode', 'map', 'load', 'snap', 'tolerance', 'zoneAfter', 'faultAfter', 'checkEvery', 'forecast', 'drift', 'driftStart', 'staleAfter', 'maxSources', 'maxLoads', 'counters', 'onAlarm'];
const COUNTERS = ['messages', 'applied', 'duplicate', 'outOfOrder', 'invalid', 'unknown', 'dropped', 'conflict', 'tooLarge', 'removed', 'alarms'] as const;
/** How many problems and alarms are kept. */
const KEEP_PROBLEMS = 100;
const KEEP_ALARMS = 1000;

/** A message as checked: one of 1.0's kinds, or an analog value. */
type Msg = ControllerMessage | AnalogMessage;
type Resolved = { node?: string; counter?: string; analog?: string; tag?: string; mapping?: TagMapping };

/**
 * Conveyors and machines driven or checked by live controller data: the
 * states a site's PLC gateway or MQTT bridge publishes (equipment running,
 * stopped, faulted or blocked; photo-eyes and zones; scans; diverter
 * decisions; stations; counters). In "mirror" mode the model follows the
 * plant; in "shadow" mode it runs on its own and differences raise alarms.
 *
 * Feed it with `feed(payload)` (an object, a list or JSON text) or
 * `handler()` for `connectMqtt`/`connectWebSocket`. Messages are ordered by
 * `seq` per source, as `LiveFleet` orders vehicle reports. Bad input is
 * counted and kept in `problems`, never thrown.
 *
 * Counters: `<id>.messages`, `.applied`, `.duplicate` (same seq as the last),
 * `.outOfOrder` (seq below the last; a fall of more than 1000, or to 0 at a
 * time no older than the last message, is a restart),
 * `.invalid`, `.unknown` (a tag, node, exit or destination not in the model),
 * `.dropped` (a source over `maxSources`), `.conflict` (mirror: a load could
 * not be put where the plant says), `.tooLarge`, `.removed` (mirror: model
 * loads taken out because the plant saw none) and `.alarms`; with strict
 * counters, `.counterResets` (a counter that fell).
 */
export class LiveConveyor {
  readonly id: string;
  readonly mode: 'mirror' | 'shadow';
  /** Alarms raised (shadow mode), oldest first; the newest 1000 are kept. */
  readonly alarms: LiveAlarm[] = [];
  /** Messages not applied, and why; the newest 100 are kept. */
  readonly problems: LiveProblem[] = [];
  /** Counters that fell (strict counters only), oldest first; the newest 100 are kept. */
  readonly resets: LiveCounterReset[] = [];
  /** "lenient" or "strict" (the `counters` option). */
  readonly counterCheck: 'lenient' | 'strict';
  private readonly tags = new Map<string, TagMapping>();
  private readonly dests = new Map<string, string>();
  private readonly sourceMap = new Map<string, LiveSource>();
  private readonly equipmentMap = new Map<string, PlantEquipment>();
  private readonly zoneMap = new Map<string, PlantZone>();
  private readonly counterMap = new Map<string, number>();
  private readonly analogMap = new Map<string, PlantAnalog>();
  /** Plant load id → model load (mirror). */
  private readonly loadMap = new Map<string, Load>();
  /** Diverter track id → (plant load id → exit). */
  private readonly forced = new Map<string, Map<string, FlowNode>>();
  private readonly wrapped = new Set<Track>();
  /** Tracks this stopped (mirror). */
  private readonly stoppedByUs = new Set<Track>();
  /** Shadow: open mismatches by key, and whether each has raised its alarm. */
  private readonly mismatch = new Map<string, { since: number; alarm: LiveAlarm | null }>();
  private readonly opts: Required<Pick<LiveConveyorOptions, 'snap' | 'tolerance' | 'zoneAfter' | 'faultAfter' | 'checkEvery' | 'staleAfter' | 'maxSources' | 'maxLoads'>>;
  private readonly loadInit: { kind?: string; length?: number; width?: number; height?: number };
  private readonly onAlarm?: (a: LiveAlarm) => void;
  private readonly twin: ShadowTwin | null = null;
  private readonly driftStart: Record<string, number>;
  private readonly driftBase = new Map<string, number>();
  private nextWindow = Infinity;
  private windowStart = 0;
  private nextCheck = 0;
  private lastCompare = -Infinity;

  constructor(
    readonly sim: Simulation,
    opts: LiveConveyorOptions,
  ) {
    if (!opts || typeof opts !== 'object') throw new Error('LiveConveyor: options must be an object { id, mode, map, ... }');
    if (typeof opts.id !== 'string' || !opts.id) throw new Error(`LiveConveyor: id must be a non-empty string, got ${JSON.stringify(opts.id)}`);
    const where = `LiveConveyor "${opts.id}"`;
    assertKnownKeys(opts, OPTION_KEYS, where);
    if (opts.mode !== undefined && opts.mode !== 'mirror' && opts.mode !== 'shadow') throw new Error(`${where}: mode must be "mirror" or "shadow", got ${JSON.stringify(opts.mode)}`);
    const num = (name: keyof LiveConveyorOptions, dflt: number, { int = false, zero = false } = {}): number => {
      const v = opts[name] ?? dflt;
      if (typeof v !== 'number' || !Number.isFinite(v) || (zero ? v < 0 : v <= 0) || (int && !Number.isInteger(v)))
        throw new Error(`${where}: ${name} must be ${int ? 'a whole number' : 'a number'} ${zero ? '0 or more' : 'greater than 0'}, got ${String(opts[name])}`);
      return v;
    };
    this.opts = {
      snap: num('snap', 1.5, { zero: true }),
      tolerance: num('tolerance', 0.1, { zero: true }),
      zoneAfter: num('zoneAfter', 30, { zero: true }),
      faultAfter: num('faultAfter', 10, { zero: true }),
      checkEvery: num('checkEvery', 1),
      staleAfter: num('staleAfter', 30),
      maxSources: num('maxSources', 64, { int: true }),
      maxLoads: num('maxLoads', 10000, { int: true }),
    };
    if (opts.load !== undefined) {
      if (!opts.load || typeof opts.load !== 'object' || Array.isArray(opts.load)) throw new Error(`${where}: load must be an object { kind, length, width, height }`);
      assertKnownKeys(opts.load, ['kind', 'length', 'width', 'height'], `${where}: load`, 'key');
      if (opts.load.kind !== undefined && (typeof opts.load.kind !== 'string' || !opts.load.kind)) throw new Error(`${where}: load.kind must be a non-empty string`);
      for (const k of ['length', 'width', 'height'] as const) {
        const v = opts.load[k];
        if (v !== undefined && !(typeof v === 'number' && Number.isFinite(v) && v > 0)) throw new Error(`${where}: load.${k} must be a number of metres greater than 0, got ${String(v)}`);
      }
    }
    this.loadInit = { ...(opts.load ?? {}) };
    if (opts.counters !== undefined && opts.counters !== 'lenient' && opts.counters !== 'strict')
      throw new Error(`${where}: counters must be "lenient" or "strict", got ${JSON.stringify(opts.counters)}`);
    this.counterCheck = opts.counters ?? 'lenient';
    if (opts.onAlarm !== undefined && typeof opts.onAlarm !== 'function') throw new Error(`${where}: onAlarm must be a function (alarm) => void`);
    this.onAlarm = opts.onAlarm;
    if (opts.map !== undefined) {
      const issues = validateControllerMap(opts.map, sim);
      if (issues.length) throw new Error(`${where}: map: ${issues.slice(0, 10).join('; ')}${issues.length > 10 ? `; and ${issues.length - 10} more` : ''}`);
      for (const [tag, m] of Object.entries(opts.map.tags)) this.tags.set(tag, m);
      for (const [code, id] of Object.entries(opts.map.destinations ?? {})) this.dests.set(code, id);
    }
    this.id = opts.id;
    this.mode = opts.mode ?? 'mirror';
    if ((opts.forecast !== undefined || opts.drift !== undefined || opts.driftStart !== undefined) && this.mode !== 'shadow')
      throw new Error(`${where}: forecast, drift and driftStart are for shadow mode (mode: "shadow")`);
    if (opts.driftStart !== undefined && opts.forecast === undefined) throw new Error(`${where}: driftStart needs a forecast`);
    if (opts.drift !== undefined && opts.forecast === undefined) throw new Error(`${where}: drift needs a forecast`);
    this.driftStart = opts.driftStart ?? {};
    if (opts.forecast !== undefined) {
      // ShadowTwin checks the forecast, the CUSUM options and the start values, naming what is wrong.
      try {
        this.twin = new ShadowTwin(opts.forecast, opts.drift ?? {}, opts.driftStart ?? {});
      } catch (e) {
        throw new Error(`${where}: ${e instanceof Error ? e.message : String(e)}`);
      }
      this.windowStart = sim.time;
      this.nextWindow = sim.time + opts.forecast.every;
    }
    this.nextCheck = sim.time;
    // A stepper with an id (not a node): it takes no loads and routing never sees it.
    sim.add(this);
  }

  // ------------------------------------------------------------ what it knows

  /** Equipment and stations as the plant last reported them, in the order first heard. */
  get equipment(): readonly PlantEquipment[] {
    return [...this.equipmentMap.values()];
  }

  /** Photo-eyes and zones as the plant last reported them, in the order first heard. */
  get zones(): readonly PlantZone[] {
    return [...this.zoneMap.values()];
  }

  /** The plant's counters, as last reported (running totals). */
  get counters(): Readonly<Record<string, number>> {
    return Object.fromEntries(this.counterMap);
  }

  /** The plant's analog values, as last reported, by name. */
  get analogs(): Readonly<Record<string, PlantAnalog>> {
    return Object.fromEntries([...this.analogMap].map(([k, a]) => [k, { ...a }]));
  }

  /** Sources heard from, in the order first heard. */
  get sources(): readonly LiveSource[] {
    return [...this.sourceMap.values()];
  }

  /** Alarms not yet cleared. */
  get activeAlarms(): readonly LiveAlarm[] {
    return this.alarms.filter((a) => a.cleared === undefined && a.kind !== 'throughput');
  }

  /** How many messages ended each way, from the simulation's counters. */
  get stats(): Record<(typeof COUNTERS)[number], number> {
    return Object.fromEntries(COUNTERS.map((c) => [c, this.sim.metrics.count(`${this.id}.${c}`)])) as Record<(typeof COUNTERS)[number], number>;
  }

  /** The model load the plant knows by this id (mirror), if it is still in the model. */
  loadOf(plantId: string | number): Load | undefined {
    const l = this.loadMap.get(String(plantId));
    return l && this.alive(l) ? l : undefined;
  }

  // ------------------------------------------------------------ input

  /**
   * Take a payload from any transport: a message object, a list of them (at
   * most 1000), or the same as JSON text (at most 65536 characters). Returns
   * what happened to each message.
   */
  feed(payload: unknown): ApplyResult[] {
    let p = payload;
    if (typeof p === 'string') {
      if (p.length > CONTROLLER_LIMITS.textLength) return [this.reject('tooLarge', `${p.length} characters of text is over the ${CONTROLLER_LIMITS.textLength} accepted`)];
      try {
        p = JSON.parse(p);
      } catch {
        return [this.reject('invalid', 'text that is not JSON')];
      }
    } else if (p instanceof Uint8Array || p instanceof ArrayBuffer) {
      const bytes = p instanceof ArrayBuffer ? new Uint8Array(p) : p;
      if (bytes.length > CONTROLLER_LIMITS.textLength) return [this.reject('tooLarge', `${bytes.length} bytes is over the ${CONTROLLER_LIMITS.textLength} accepted`)];
      return this.feed(new TextDecoder().decode(bytes));
    }
    if (Array.isArray(p)) {
      if (p.length > CONTROLLER_LIMITS.batch) return [this.reject('tooLarge', `a batch of ${p.length} messages is over the ${CONTROLLER_LIMITS.batch} accepted`)];
      return p.map((m) => this.apply(m));
    }
    return [this.apply(p)];
  }

  /** A message handler for `connectMqtt` or `connectWebSocket` (`onMessage: live.handler()`); the topic is not used. */
  handler(): (topic: string, payload: unknown) => void {
    return (_topic, payload) => {
      this.feed(payload);
    };
  }

  /** Apply one message (an object). Returns what happened to it; never throws on bad input. */
  apply(msg: unknown): ApplyResult {
    const bad = checkControllerMessage(msg);
    if (bad) {
      const m = (msg && typeof msg === 'object' ? msg : {}) as Partial<Msg>;
      return this.reject('invalid', bad, m);
    }
    // A plain copy of its own fields: nothing is read from a prototype.
    const m = Object.fromEntries(Object.entries(msg as object)) as unknown as Msg;
    if (this.counterCheck === 'strict' && m.kind === 'counter') {
      const v = m.value as number;
      if (v < 0) return this.reject('invalid', `counter value ${v} is negative (strict counters; send a signed value as an analog message)`, m);
      if (!Number.isInteger(v)) return this.reject('invalid', `counter value ${v} is not a whole number (strict counters; send a scaled value as an analog message)`, m);
    }
    // Order per source, as LiveFleet does: a repeat is a duplicate; lower is out of order, unless it fell
    // by over 1000, or it comes with a newer time than the last (a restart: a bridge starts again at 0;
    // its 0 itself may be lost or name an unmapped tag, so any lower seq with a newer t counts), or it
    // is 0 with the same time. A late or replayed message (an older t) is out of order, so it cannot
    // rewind state or re-open seq 1..N.
    let src = this.sourceMap.get(m.source);
    if (src) {
      if (m.seq === src.seq) return this.reject('duplicate', `seq ${m.seq} again`, m);
      const restart = m.t > src.t || (m.seq === 0 && m.t === src.t) || src.seq - m.seq > 1000;
      if (m.seq < src.seq && !restart) return this.reject('outOfOrder', `seq ${m.seq} after ${src.seq}`, m);
    } else if (this.sourceMap.size >= this.opts.maxSources) return this.reject('dropped', `a new source over the ${this.opts.maxSources} allowed`, m);
    const r = this.resolve(m);
    if (typeof r === 'string') return this.reject('unknown', r, m);
    // The message is accepted (its sequence number is used) once it names something known.
    if (!src) {
      src = { id: m.source, seq: m.seq, t: m.t, seen: this.sim.time, stale: false };
      this.sourceMap.set(m.source, src);
    }
    src.seq = m.seq;
    src.t = m.t;
    src.seen = this.sim.time;
    src.stale = false;
    this.count('messages');
    const res = this.dispatch(m, r);
    if (res !== 'applied') return this.reject(res === 'conflict' ? 'conflict' : 'unknown', this.lastReason, m, false);
    this.count('applied');
    return 'applied';
  }

  private lastReason = '';

  private count(c: (typeof COUNTERS)[number]): void {
    this.sim.metrics.inc(`${this.id}.${c}`);
  }

  private reject(result: Exclude<ApplyResult, 'applied'>, reason: string, m: Partial<Msg> = {}, countMessage = true): Exclude<ApplyResult, 'applied'> {
    if (countMessage) this.count('messages');
    this.count(result);
    const p: LiveProblem = { t: this.sim.time, result, reason };
    if (typeof m.source === 'string') p.source = m.source.slice(0, CONTROLLER_LIMITS.idLength);
    if (typeof m.seq === 'number') p.seq = m.seq;
    if (typeof m.tag === 'string') p.tag = m.tag.slice(0, CONTROLLER_LIMITS.idLength);
    this.problems.push(p);
    if (this.problems.length > KEEP_PROBLEMS) this.problems.splice(0, this.problems.length - KEEP_PROBLEMS);
    return result;
  }

  /** What a message is about: a node or a counter. A string is why it is unknown. */
  private resolve(m: Msg): Resolved | string {
    if (m.tag !== undefined) {
      const t = this.tags.get(m.tag);
      if (!t) return `tag "${m.tag}" is not in the mapping`;
      const want = m.kind === 'counter' ? t.counter : m.kind === 'analog' ? t.analog : t.node;
      if (want === undefined) return `tag "${m.tag}" maps to ${t.counter !== undefined ? 'a counter' : t.analog !== undefined ? 'an analog value' : 'a node'}, not what a "${m.kind}" message needs`;
      return { node: t.node, counter: t.counter, analog: t.analog, tag: m.tag, mapping: t };
    }
    if (m.counter !== undefined) return { counter: m.counter };
    if (m.analog !== undefined) return { analog: m.analog };
    const id = m.node as string;
    if (failures(this.sim).check(id) !== null) return `no "${id}" in the model`;
    return { node: id };
  }

  private dispatch(m: Msg, r: Resolved): 'applied' | 'unknown' | 'conflict' {
    switch (m.kind) {
      case 'state':
      case 'station':
        return this.onState(m, r);
      case 'occupancy':
        return this.onOccupancy(m, r);
      case 'scan':
        return this.onScan(m, r);
      case 'decision':
        return this.onDecision(m, r);
      case 'counter': {
        const name = r.counter as string;
        const prev = this.counterMap.get(name);
        const base = this.driftBase.get(name);
        // A fall is the plant's counter being reset (to 0): count on from where it was.
        if (prev !== undefined && base !== undefined && (m.value as number) < prev) this.driftBase.set(name, base - prev);
        if (this.counterCheck === 'strict' && prev !== undefined && (m.value as number) < prev) this.counterReset(name, prev, m, r);
        this.counterMap.set(name, m.value as number);
        if (!this.driftBase.has(name)) this.driftBase.set(name, this.driftStart[name] ?? (m.value as number));
        return 'applied';
      }
      case 'analog': {
        const name = r.analog as string;
        const unit = m.unit ?? r.mapping?.unit;
        const a: PlantAnalog = { name, value: m.value as number, since: this.sim.time, source: m.source };
        if (unit !== undefined) a.unit = unit;
        if (r.tag) a.tag = r.tag;
        this.analogMap.set(name, a);
        return 'applied';
      }
    }
  }

  /** Strict counters: a counter fell. It is applied; this counts it and keeps why. */
  private counterReset(name: string, prev: number, m: Msg, r: Resolved): void {
    this.sim.metrics.inc(`${this.id}.counterResets`);
    const to = m.value as number;
    const rec: LiveCounterReset = {
      t: this.sim.time,
      counter: name,
      from: prev,
      to,
      reason: `${name} fell from ${prev} to ${to}: ${to === 0 ? 'the plant reset it' : 'the plant reset it or it wrapped'}`,
      source: m.source,
    };
    if (r.tag) rec.tag = r.tag;
    this.resets.push(rec);
    if (this.resets.length > KEEP_PROBLEMS) this.resets.splice(0, this.resets.length - KEEP_PROBLEMS);
  }

  private fail(reason: string): 'unknown';
  private fail(reason: string, how: 'conflict'): 'conflict';
  private fail(reason: string, how: 'unknown' | 'conflict' = 'unknown'): 'unknown' | 'conflict' {
    this.lastReason = reason;
    return how;
  }

  // ------------------------------------------------------------ message kinds

  private onState(m: ControllerMessage, r: Resolved): 'applied' | 'unknown' {
    const allowed: readonly string[] = m.kind === 'station' ? STATION_STATES : EQUIPMENT_STATES;
    const code = String(m.state);
    const state = r.mapping?.states && Object.hasOwn(r.mapping.states, code) ? r.mapping.states[code]! : code;
    if (!allowed.includes(state)) return this.fail(`state "${code}" is not one of ${allowed.join(', ')}${r.mapping ? ' and not in the tag\'s states' : ''}`);
    let reason: string | null = null;
    if (m.reason !== undefined) {
      const rc = String(m.reason);
      reason = r.mapping?.reasons && Object.hasOwn(r.mapping.reasons, rc) ? r.mapping.reasons[rc]! : rc;
    }
    const target = r.node as string;
    const prev = this.equipmentMap.get(target);
    const changed = !prev || prev.state !== state;
    const rec: PlantEquipment = { target, kind: m.kind === 'station' ? 'station' : 'equipment', state: state as EquipmentState, reason, since: changed ? this.sim.time : prev.since, source: m.source };
    if (r.tag) rec.tag = r.tag;
    this.equipmentMap.set(target, rec);
    if (this.mode === 'mirror') {
      this.mirrorState(target, state);
      if (m.kind === 'station' && state === 'working' && m.load !== undefined) this.intoStation(target, String(m.load));
    }
    return 'applied';
  }

  /** Mirror: faulted (and a station off) is down; a stopped conveyor stands still; anything else is up and running. */
  private mirrorState(target: string, state: string): void {
    const f = failures(this.sim);
    let node: FlowNode | undefined;
    try {
      node = this.sim.node(target);
    } catch {
      node = undefined;
    }
    const down = state === 'faulted' || state === 'off' || (state === 'stopped' && !(node instanceof Track));
    if (down !== f.isDown(target)) f.set(target, down);
    if (node instanceof Track) {
      if (state === 'stopped') {
        node.running = false;
        this.stoppedByUs.add(node);
      } else if (this.stoppedByUs.has(node)) {
        node.running = true;
        this.stoppedByUs.delete(node);
      }
    }
  }

  /**
   * Mirror: the plant says a station is working on this load. If the model still has it on a
   * conveyor, it goes into the station now, so the queue in front of the station is what the plant's
   * is. If the model's station is still busy (its process times are the model's own, so it can run
   * behind the plant's), the load is taken off the conveyor instead and counted in `removed`: the
   * plant has it in the station, not on the belt.
   */
  private intoStation(target: string, plantId: string): void {
    let node: FlowNode;
    try {
      node = this.sim.node(target);
    } catch {
      return;
    }
    const load = this.loadOf(plantId);
    if (!load || load.holder === node || !(load.holder instanceof Track)) return;
    load.holder.remove(load);
    if (node.canAccept(load)) {
      node.accept(load);
      return;
    }
    this.sim.removeLoad(load);
    this.loadMap.delete(plantId);
    this.count('removed');
  }

  /** The track a sensor message is about, and where along it. A string is why there is none. */
  private sensor(m: ControllerMessage, r: Resolved): { track: Track; at: number; zone: number } | string {
    let node: FlowNode;
    try {
      node = this.sim.node(r.node as string);
    } catch {
      return `"${r.node}" is not a node with a position`;
    }
    if (!(node instanceof Track)) return `"${r.node}" is not a track`;
    const at = r.mapping?.at ?? m.at;
    if (at === undefined) return `no position: the message has no "at" and ${r.tag ? `tag "${r.tag}" maps none` : 'it names no tag'}`;
    if (at > node.length + 1e-9) return `${at} m is past the end of track "${node.id}" (${Math.round(node.length * 1000) / 1000} m)`;
    return { track: node, at, zone: r.mapping?.zone ?? 0 };
  }

  private onOccupancy(m: ControllerMessage, r: Resolved): 'applied' | 'unknown' | 'conflict' {
    const s = this.sensor(m, r);
    if (typeof s === 'string') return this.fail(s);
    const key = `${s.track.id}@${s.at}`;
    const prev = this.zoneMap.get(key);
    const occupied = m.occupied as boolean;
    const z: PlantZone = {
      node: s.track.id,
      at: s.at,
      zone: s.zone,
      occupied,
      load: m.load !== undefined ? String(m.load) : null,
      since: !prev || prev.occupied !== occupied ? this.sim.time : prev.since,
      source: m.source,
    };
    if (r.tag) z.tag = r.tag;
    this.zoneMap.set(key, z);
    if (this.mode !== 'mirror') return 'applied';
    if (occupied) return this.ensureLoad(s.track, s.at, s.zone, z.load, null);
    this.clearZone(s.track, s.at, s.zone);
    return 'applied';
  }

  private onScan(m: ControllerMessage, r: Resolved): 'applied' | 'unknown' | 'conflict' {
    const s = this.sensor(m, r);
    if (typeof s === 'string') return this.fail(s);
    let dest: string | null = null;
    if (m.dest !== undefined) {
      dest = this.dests.get(m.dest) ?? m.dest;
      if (!this.sim.hasId(dest)) return this.fail(`destination "${m.dest}" is not in the model${this.dests.size ? ' or the mapping\'s destinations' : ''}`);
    }
    if (this.mode !== 'mirror') return 'applied';
    return this.ensureLoad(s.track, s.at, s.zone, String(m.load), dest);
  }

  private onDecision(m: ControllerMessage, r: Resolved): 'applied' | 'unknown' | 'conflict' {
    let node: FlowNode;
    try {
      node = this.sim.node(r.node as string);
    } catch {
      return this.fail(`"${r.node}" is not a diverter or sorter`);
    }
    const code = String(m.exit);
    const exitId = r.mapping?.exits && Object.hasOwn(r.mapping.exits, code) ? r.mapping.exits[code]! : code;
    const exit = exitsOf(node).find((e) => e.id === exitId);
    if (!exit) return this.fail(`exit "${code}" is not an exit of "${node.id}"`);
    if (this.mode !== 'mirror') return 'applied';
    const plantId = String(m.load);
    const load = this.loadOf(plantId);
    if (!load) return 'applied'; // Not in the model (yet): nothing to steer.
    if (!(node instanceof Track)) {
      // A sorter (or other node with outlets) sends a load to the outlet nearest its destination: make that the chosen one.
      load.dest = exit.id;
      return 'applied';
    }
    // On the diverter, or still on a belt that leads to it (the model behind the plant): it takes this exit when it gets there.
    if (load.holder === node || (load.holder instanceof Track && this.upstream(node).has(load.holder))) {
      this.force(node, plantId, exit);
      return 'applied';
    }
    // Already gone on another way: move it onto the exit the plant took, as far along.
    const on = load.holder;
    if (on instanceof Track && on !== exit && node.exits.includes(on) && exit instanceof Track) {
      try {
        exit.place(load, Math.min(load.s, exit.length));
      } catch (e) {
        return this.fail(e instanceof Error ? e.message : String(e), 'conflict');
      }
    }
    return 'applied';
  }

  /** The belts that lead to `track`, however many merges back. */
  private upstream(track: Track): Set<Track> {
    const seen = new Set<Track>();
    const todo = [...track.feeders];
    for (let t = todo.pop(); t; t = todo.pop())
      if (t !== track && !seen.has(t)) {
        seen.add(t);
        todo.push(...t.feeders);
      }
    return seen;
  }

  /** Send the load with this plant id to `exit` when it reaches the end of `track`. */
  private force(track: Track, plantId: string, exit: FlowNode): void {
    let m = this.forced.get(track.id);
    if (!m) {
      m = new Map();
      this.forced.set(track.id, m);
    }
    m.set(plantId, exit);
    // Decisions for loads that never reach the diverter: forget the oldest past maxLoads.
    if (m.size > this.opts.maxLoads) m.delete(m.keys().next().value as string);
    if (this.wrapped.has(track)) return;
    this.wrapped.add(track);
    const own = track.router;
    const sim = this.sim;
    const forced = m;
    const wrapper: Router = (load, tr, s) => {
      const id = load.data.id;
      const pick = id !== undefined ? forced.get(String(id)) : undefined;
      if (pick) {
        forced.delete(String(id));
        return pick;
      }
      if (own) return own(load, tr, s);
      // The usual rule: route without this router for the moment.
      tr.router = undefined;
      try {
        return sim.route(tr, load);
      } finally {
        tr.router = wrapper;
      }
    };
    track.router = wrapper;
  }

  private alive(l: Load): boolean {
    return this.sim.getLoad(l.id) === l && l.holder !== null;
  }

  private remember(plantId: string, l: Load): void {
    this.loadMap.delete(plantId);
    this.loadMap.set(plantId, l);
    l.data.id = plantId;
    if (this.loadMap.size > this.opts.maxLoads) {
      // Forget the oldest: loads that left the model first, else the longest known.
      for (const [k, v] of this.loadMap) {
        if (this.loadMap.size <= this.opts.maxLoads) break;
        if (!this.alive(v)) this.loadMap.delete(k);
      }
      const first = this.loadMap.keys().next();
      if (this.loadMap.size > this.opts.maxLoads && !first.done) this.loadMap.delete(first.value);
    }
  }

  /**
   * Mirror: make sure a load is at the sensor at `at` (a zone `zone` long) on `track`: the one the
   * plant names, else a model load already there or within `snap`, else a new one. A load that already
   * covers the sensor stays where it is; one moved there goes to the sensor, or as near it as there is room.
   */
  private ensureLoad(track: Track, at: number, zone: number, plantId: string | null, dest: string | null): 'applied' | 'conflict' {
    const tol = this.opts.tolerance;
    const covers = (l: Load) => l.holder === track && Math.abs(l.s - at) <= zone / 2 + l.length / 2 + tol;
    // A load the plant knows by another id is not this one.
    const otherPlantLoad = (l: Load) => l.data.id !== undefined && String(l.data.id) !== plantId && this.loadMap.get(String(l.data.id)) === l;
    let load = plantId !== null ? this.loadOf(plantId) : undefined;
    if (load && !(load.holder instanceof Track)) return this.fail(`load "${plantId}" is held by "${load.holder?.id}", not on a conveyor`, 'conflict');
    if (!load) load = track.loads.find((l) => covers(l) && !otherPlantLoad(l));
    if (!load) {
      // The nearest model load within `snap`.
      let bestD = Infinity;
      for (const l of track.loads) {
        const d = Math.abs(l.s - at) - l.length / 2 - zone / 2;
        if (d <= this.opts.snap && d < bestD && !otherPlantLoad(l)) {
          load = l;
          bestD = d;
        }
      }
    }
    let made = false;
    if (!load) {
      load = this.sim.createLoad({ ...this.loadInit }, this.id);
      made = true;
    }
    if (!covers(load)) {
      // At the sensor if there is room, else the nearest place where the sensor still sees it.
      const reach = zone / 2 + load.length / 2 + tol - 1e-6;
      const to = this.freeSpot(track, load, at - reach, at + reach, at);
      // No gap there: the model's queue is out of step with the plant's. Move its neighbours up or back to
      // make room, the least distance in all, so the load is where the sensor really sees it (no tolerance).
      if (to !== null) track.place(load, to);
      else if (!this.shiftPlace(track, load, [at, at - (zone / 2 + load.length / 2 - 1e-6), at + (zone / 2 + load.length / 2 - 1e-6)])) {
        if (made) this.sim.removeLoad(load);
        return this.fail(`no room for load ${plantId !== null ? `"${plantId}"` : load.id} where "${track.id}" sees it (${at} m), even moving the loads around it up to ${this.opts.snap} m`, 'conflict');
      }
    }
    if (plantId !== null) this.remember(plantId, load);
    if (dest !== null) load.dest = dest;
    return 'applied';
  }

  /**
   * The free place on `track` for `load` between `lo` and `hi` (its middle, metres) nearest to
   * `prefer`, or null if every place there overlaps another load.
   */
  private freeSpot(track: Track, load: Load, lo: number, hi: number, prefer: number): number | null {
    lo = Math.max(lo, 0);
    hi = Math.min(hi, track.length);
    if (lo > hi) return null;
    const others = track.loads.filter((o) => o !== load);
    const fits = (x: number) => others.every((o) => Math.abs(o.s - x) >= (o.length + load.length) / 2 - 1e-9);
    const candidates = [Math.min(Math.max(prefer, lo), hi), lo, hi];
    for (const o of others) {
      const gap = (o.length + load.length) / 2 + 1e-6;
      candidates.push(o.s - gap, o.s + gap);
    }
    let best: number | null = null;
    for (const x of candidates) if (x >= lo - 1e-12 && x <= hi + 1e-12 && fits(x) && (best === null || Math.abs(x - prefer) < Math.abs(best - prefer))) best = x;
    return best;
  }

  /**
   * Put `load` at the first of `targets` where it fits once the loads ahead of it are moved up and
   * those behind moved back just enough (keeping their order), none by more than `snap` and none off
   * the track. Returns false, changing nothing, if no target works.
   */
  private shiftPlace(track: Track, load: Load, targets: number[]): boolean {
    const others = track.loads.filter((o) => o !== load);
    const gap = (a: Load, b: Load) => (a.length + b.length) / 2 + 1e-6;
    let best: { at: number; moves: [Load, number][]; cost: number } | null = null;
    for (const at of targets) {
      if (at < 0 || at > track.length) continue;
      const moves: [Load, number][] = [];
      let ok = true;
      let cost = 0;
      // Ahead, nearest first: each at least a gap in front of the one behind it.
      let prev = load;
      let prevS = at;
      for (const o of others.filter((x) => x.s >= at).sort((x, y) => x.s - y.s)) {
        const need = prevS + gap(prev, o);
        const to = Math.max(o.s, need);
        if (to > track.length + 1e-9 || to - o.s > this.opts.snap) {
          ok = false;
          break;
        }
        if (to !== o.s) moves.push([o, to]);
        cost += to - o.s;
        prev = o;
        prevS = to;
      }
      // Behind, nearest first.
      prev = load;
      prevS = at;
      for (const o of others.filter((x) => x.s < at).sort((x, y) => y.s - x.s)) {
        if (!ok) break;
        const need = prevS - gap(prev, o);
        const to = Math.min(o.s, need);
        if (to < -1e-9 || o.s - to > this.opts.snap) {
          ok = false;
          break;
        }
        if (to !== o.s) moves.push([o, to]);
        cost += o.s - to;
        prev = o;
        prevS = to;
      }
      if (ok && (best === null || cost < best.cost - 1e-9)) best = { at, moves, cost };
    }
    if (!best) return false;
    // Take the load off first, then move the others outward (farthest first, so none passes through another), then put it down.
    if (load.holder === track) track.remove(load);
    const center = best.at;
    best.moves.sort((x, y) => Math.abs(y[1] - center) - Math.abs(x[1] - center));
    for (const [o, to] of best.moves) track.place(o, Math.min(Math.max(to, 0), track.length));
    track.place(load, best.at);
    return true;
  }

  /**
   * Mirror: the plant's sensor sees nothing. A model load it would certainly see (more than `tolerance`
   * inside its edge) is moved just clear of it, ahead or behind, whichever side its middle is on first,
   * up to `snap` away. If there is no room, a load the plant has never named is taken out (the model
   * holds a load the plant does not have); one the plant has named is left where it is, since the
   * load exists and only its place differs, and the next report of it puts it right.
   */
  private clearZone(track: Track, at: number, zone: number): void {
    const tol = this.opts.tolerance;
    const snap = this.opts.snap;
    const inZone = track.loads.filter((l) => Math.abs(l.s - at) < zone / 2 + l.length / 2 - tol);
    for (const l of inZone) {
      const ahead = at + zone / 2 + l.length / 2 + 1e-6;
      const behind = at - zone / 2 - l.length / 2 - 1e-6;
      const tryAhead = () => (ahead <= track.length ? this.freeSpot(track, l, ahead, ahead + snap, ahead) : null);
      const tryBehind = () => this.freeSpot(track, l, behind - snap, behind, behind);
      const to = l.s >= at ? (tryAhead() ?? tryBehind()) : (tryBehind() ?? tryAhead());
      if (to !== null) {
        track.place(l, to);
        continue;
      }
      // No gap: move the loads around it too, as for a sensor that sees a load.
      if (this.shiftPlace(track, l, l.s >= at ? [ahead, behind] : [behind, ahead])) continue;
      if (l.s >= at && ahead > track.length) continue; // At the end, about to leave: let it.
      const named = l.data.id !== undefined && this.loadMap.get(String(l.data.id)) === l;
      if (named) continue;
      track.remove(l);
      this.sim.removeLoad(l);
      this.count('removed');
    }
  }

  // ------------------------------------------------------------ stepping (shadow comparisons, staleness)

  step(): void {
    const now = this.sim.time;
    for (const s of this.sourceMap.values()) s.stale = now - s.seen > this.opts.staleAfter;
    if (this.mode !== 'shadow') return;
    if (now + 1e-9 >= this.nextCheck) {
      this.nextCheck = now + this.opts.checkEvery;
      this.compare(now);
    }
    while (this.twin && now + 1e-9 >= this.nextWindow) this.observeWindow();
  }

  private stale(source: string): boolean {
    return this.sourceMap.get(source)?.stale ?? true;
  }

  /** Shadow: compare zones and faults with the model, raising and clearing alarms. */
  private compare(now: number): void {
    // A mismatch began at the later of the plant's last change and the last comparison (when they still agreed).
    const after = this.lastCompare;
    this.lastCompare = now;
    const f = failures(this.sim);
    const tol = this.opts.tolerance;
    const seen = new Set<string>();
    // A stale source raises nothing new, but an alarm it already has stays open until the plant or the model changes.
    const quiet = (source: string, key: string) => this.stale(source) && !this.mismatch.get(key)?.alarm;
    for (const z of this.zoneMap.values()) {
      const key = `zone:${z.node}@${z.at}`;
      if (quiet(z.source, key)) continue;
      let track: Track;
      try {
        track = this.sim.node(z.node) as Track;
      } catch {
        continue;
      }
      const model = track.loads.some((l) => Math.abs(l.s - z.at) <= z.zone / 2 + l.length / 2 + tol);
      if (model === z.occupied) continue;
      seen.add(key);
      if (this.stale(z.source)) continue;
      const side = z.occupied ? 'plant-only' : 'model-only';
      const where = `${z.tag ? `${z.tag} (` : ''}${z.node} at ${z.at} m${z.tag ? ')' : ''}`;
      this.mismatchFor(key, now, Math.max(z.since, after), this.opts.zoneAfter, (since) => ({
        t: now,
        kind: 'occupancy',
        target: z.node,
        at: z.at,
        ...(z.tag ? { tag: z.tag } : {}),
        side,
        since,
        text: side === 'plant-only' ? `${where}: a load in the plant, none in the model, for ${Math.round(now - since)} s` : `${where}: a load in the model, none in the plant, for ${Math.round(now - since)} s`,
      }));
    }
    for (const e of this.equipmentMap.values()) {
      const key = `fault:${e.target}`;
      if (quiet(e.source, key)) continue;
      const plant = e.state === 'faulted' || e.state === 'off';
      const model = f.isDown(e.target);
      if (plant === model) continue;
      // Stopped equipment is neither faulted nor running: don't compare it.
      if (!plant && e.state === 'stopped') continue;
      seen.add(key);
      if (this.stale(e.source)) continue;
      const side = plant ? 'plant-only' : 'model-only';
      this.mismatchFor(key, now, Math.max(e.since, after), this.opts.faultAfter, (since) => ({
        t: now,
        kind: 'equipment',
        target: e.target,
        ...(e.tag ? { tag: e.tag } : {}),
        side,
        since,
        text: plant ? `${e.target} ${e.state} in the plant${e.reason ? ` (${e.reason})` : ''}, up in the model, for ${Math.round(now - since)} s` : `${e.target} down in the model, ${e.state} in the plant, for ${Math.round(now - since)} s`,
      }));
    }
    // Mismatches that ended: clear their alarms.
    for (const [key, mm] of this.mismatch)
      if (!seen.has(key)) {
        if (mm.alarm) mm.alarm.cleared = now;
        this.mismatch.delete(key);
      }
  }

  private mismatchFor(key: string, now: number, began: number, after: number, make: (since: number) => LiveAlarm): void {
    let mm = this.mismatch.get(key);
    if (mm && mm.alarm && mm.alarm.side !== make(mm.since).side) {
      // The other way round now: a new mismatch.
      mm.alarm.cleared = now;
      mm = undefined;
    }
    if (!mm) {
      mm = { since: began, alarm: null };
      this.mismatch.set(key, mm);
    }
    if (!mm.alarm && now - mm.since + 1e-9 >= after) {
      mm.alarm = make(mm.since);
      this.raise(mm.alarm);
    }
  }

  private raise(a: LiveAlarm): void {
    this.alarms.push(a);
    if (this.alarms.length > KEEP_ALARMS) this.alarms.splice(0, this.alarms.length - KEEP_ALARMS);
    this.count('alarms');
    if (this.onAlarm)
      try {
        this.onAlarm(a);
      } catch (e) {
        this.sim.warn(`LiveConveyor "${this.id}": onAlarm threw: ${e instanceof Error ? e.message : String(e)}`);
      }
  }

  /** Shadow: at the end of a forecast window, compare the plant's counters with the forecast. */
  private observeWindow(): void {
    const twin = this.twin as ShadowTwin;
    const fc = twin.forecast;
    const start = this.windowStart;
    this.windowStart = this.nextWindow;
    this.nextWindow += fc.every;
    const obs: Record<string, number> = {};
    for (const c of fc.counters) {
      const v = this.counterMap.get(c);
      // As an increase from the plant's value at the forecast's start (driftStart, else the first heard).
      if (v !== undefined) obs[c] = v - (this.driftBase.get(c) ?? 0) + (this.driftStart[c] ?? 0);
    }
    let raised: DriftAlarm[];
    try {
      raised = twin.observe(obs);
    } catch {
      // Past the forecast's horizon: no more windows to compare.
      this.nextWindow = Infinity;
      return;
    }
    for (const d of raised)
      this.raise({
        t: this.sim.time,
        kind: 'throughput',
        target: d.counter,
        side: d.direction,
        since: start,
        text: `${d.counter}: ${Math.round(d.observed * 10) / 10} in the window, forecast ${Math.round(d.expected * 10) / 10}: persistently ${d.direction === 'low' ? 'below' : 'above'} the forecast`,
      });
  }

  // ------------------------------------------------------------ view

  /**
   * Labels for the 3D view (`view.setMarkers(() => live.markers())`): equipment
   * the plant reports faulted, stopped or off, and active alarms.
   */
  markers(): { at: { x: number; y: number; z: number }; text: string; color: number }[] {
    const out: { at: { x: number; y: number; z: number }; text: string; color: number }[] = [];
    const pos = (id: string, at?: number) => {
      let node: FlowNode;
      try {
        node = this.sim.node(id.split('/')[0] as string);
      } catch {
        return null;
      }
      if (node instanceof Track) {
        const p = node.path.pointAt(at ?? node.length / 2);
        return { x: p.x, y: p.y + 0.9, z: p.z };
      }
      const o = (node as { frame?: { origin?: { x: number; y: number; z: number } } }).frame?.origin;
      return o ? { x: o.x, y: o.y + 1.4, z: o.z } : null;
    };
    for (const e of this.equipmentMap.values()) {
      if (e.state !== 'faulted' && e.state !== 'off' && e.state !== 'stopped') continue;
      const at = pos(e.target);
      if (at) out.push({ at, text: `${e.target}: ${e.state}${e.reason ? `, ${e.reason}` : ''}`, color: e.state === 'stopped' ? 0xe0a030 : 0xd93025 });
    }
    for (const a of this.activeAlarms) {
      if (a.kind !== 'occupancy') continue;
      const at = pos(a.target, a.at);
      if (at) out.push({ at, text: a.side === 'plant-only' ? 'load in plant only' : 'load in model only', color: 0x8a4fd1 });
    }
    return out;
  }
}
