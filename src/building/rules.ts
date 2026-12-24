/**
 * Building rules run on a clock: readings come in with their times, and each
 * rule's condition is checked at every reading and at the moment a "for"
 * condition has held long enough, so an alert starts exactly when its rule
 * holds, whatever the reading rate. Deterministic: the same readings give the
 * same alerts.
 */
import { assertKnownKeys } from '../core/keys.js';
import type { Simulation } from '../core/simulation.js';
import { type AlertLevel, type BuildingFile, type Condition, type ReadingValue, validateBuilding } from './model.js';

/** An alert: when its rule began and (once over) stopped holding, and what it cost. */
export interface BuildingAlert {
  rule: string;
  level: AlertLevel;
  text: string;
  from: number;
  /** When it ended; absent while it stands. */
  to?: number;
  /** Seconds it stood (up to now while it stands). */
  seconds: number;
  /** With the rule's `wasteKW`: energy wasted, and with `carbon` and `price` its CO₂ and cost. */
  kWh?: number;
  kgCO2?: number;
  cost?: number;
}

export interface BuildingRulesOptions {
  /** Grid carbon intensity, grams of CO₂ per kWh, as in openflow3d/energy. Take it from your supplier. */
  carbon?: number;
  /** Price per kWh, in your currency. */
  price?: number;
  /** Ended alerts kept. Default 1000. */
  keep?: number;
}

/** `{ "buildingReadings": 1, "source": "bms", "seq": 3, "readings": [ { "sensor": "d3", "t": 120, "value": "open" } ] }` (schema/building-readings-v1.json). */
export interface BuildingReadingsMessage {
  buildingReadings: 1;
  source: string;
  seq?: number;
  readings: { sensor: string; t: number; value: ReadingValue }[];
}

export const MAX_READINGS_PER_MESSAGE = 5000;

export type ReadingsApplyResult = 'applied' | 'duplicate' | 'outOfOrder' | 'invalid';

export class BuildingRules {
  private readonly values = new Map<string, ReadingValue>();
  private readonly since = new Map<Condition, number | null>();
  private readonly active = new Map<string, BuildingAlert>();
  private readonly ended: BuildingAlert[] = [];
  private readonly seqs = new Map<string, number>();
  private readonly listeners: ((a: BuildingAlert, change: 'start' | 'end') => void)[] = [];
  private clock = -Infinity;
  private readonly keep: number;
  readonly results: Record<ReadingsApplyResult, number> = { applied: 0, duplicate: 0, outOfOrder: 0, invalid: 0 };
  /** Readings dropped: older than the clock, for an unknown sensor, or a state the sensor doesn't have. */
  dropped = 0;
  readonly reasons: string[] = [];

  constructor(
    readonly file: BuildingFile,
    private readonly opts: BuildingRulesOptions = {},
  ) {
    assertKnownKeys(opts, ['carbon', 'price', 'keep'], 'BuildingRules');
    const issues = validateBuilding(file);
    if (issues.length) throw new Error(`BuildingRules: ${issues.map((i) => `${i.path}: ${i.message}`).join('; ')}`);
    for (const k of ['carbon', 'price'] as const) if (opts[k] !== undefined && !(typeof opts[k] === 'number' && opts[k]! >= 0 && Number.isFinite(opts[k]))) throw new RangeError(`BuildingRules: ${k} must be a number, 0 or more`);
    if (opts.keep !== undefined && !(Number.isInteger(opts.keep) && opts.keep > 0)) throw new RangeError('BuildingRules: keep must be a whole number above 0');
    this.keep = opts.keep ?? 1000;
  }

  /** The time the rules have been checked up to. */
  get time(): number {
    return this.clock;
  }

  /** A sensor's latest value, or undefined before its first reading. */
  value(sensor: string): ReadingValue | undefined {
    return this.values.get(sensor);
  }

  /** One reading. Returns false (and counts it in `dropped`) if it is refused. */
  reading(sensor: string, t: number, value: ReadingValue): boolean {
    if (!this.take(sensor, t, value)) return false;
    this.refresh();
    return true;
  }

  /** Check, advance to and store one reading, without checking the rules. */
  private take(sensor: string, t: number, value: ReadingValue): boolean {
    const s = this.file.sensors[sensor];
    const why = !s ? `unknown sensor "${sensor}"` : !Number.isFinite(t) ? 'time must be a number' : t < this.clock ? `${sensor}: reading at ${t} s is before ${this.clock} s` : s.states && !s.states.includes(value as string) ? `${sensor}: "${String(value)}" is not one of its states` : typeof value === 'number' && !Number.isFinite(value) ? `${sensor}: value must be finite` : null;
    if (why) {
      this.dropped++;
      this.note(why);
      return false;
    }
    // Up to its time first (rules checked with the values before it); a reading at the time already reached adds to that moment.
    if (t > this.clock) this.advance(t);
    this.values.set(sensor, value);
    return true;
  }

  /**
   * Forget a source's last message number, so its next message is taken
   * whatever its number (after a gateway restarts its count). Its values stay.
   */
  resetSource(source: string): void {
    this.seqs.delete(source);
  }

  /** Read a message of readings (parsed JSON). */
  apply(payload: unknown): { result: ReadingsApplyResult; applied: number; reason?: string } {
    const m = payload as Partial<BuildingReadingsMessage> | null;
    const bad = (reason: string) => this.refuse('invalid', reason);
    if (!m || typeof m !== 'object' || Array.isArray(m)) return bad('not a building readings message ({ buildingReadings: 1, source, readings })');
    if (m.buildingReadings !== 1) return bad('buildingReadings must be 1 (the format version)');
    if (typeof m.source !== 'string' || !m.source) return bad('source must be a non-empty string');
    if (m.seq !== undefined && !(Number.isInteger(m.seq) && m.seq >= 0)) return bad('seq must be a whole number, 0 or more');
    if (!Array.isArray(m.readings)) return bad('readings must be a list');
    if (m.readings.length > MAX_READINGS_PER_MESSAGE) return bad(`more than ${MAX_READINGS_PER_MESSAGE} readings in one message`);
    for (let i = 0; i < m.readings.length; i++) {
      const r = m.readings[i] as Record<string, unknown> | undefined;
      if (!r || typeof r.sensor !== 'string' || typeof r.t !== 'number' || !['number', 'string', 'boolean'].includes(typeof r.value)) return bad(`readings[${i}] must be { sensor, t, value } (value a number, state or true/false)`);
    }
    if (m.seq !== undefined) {
      const was = this.seqs.get(m.source);
      if (was !== undefined && m.seq === was) return this.refuse('duplicate', `${m.source}: message ${m.seq} again`);
      if (was !== undefined && m.seq < was) return this.refuse('outOfOrder', `${m.source}: message ${m.seq} after ${was}`);
      this.seqs.set(m.source, m.seq);
    }
    // Readings at the same time are taken together, then the rules checked, so their order in the message doesn't matter.
    let n = 0;
    const sorted = [...m.readings].sort((a, b) => a.t - b.t);
    for (let i = 0; i < sorted.length; ) {
      let j = i;
      for (; j < sorted.length && sorted[j]!.t === sorted[i]!.t; j++) if (this.take(sorted[j]!.sensor, sorted[j]!.t, sorted[j]!.value)) n++;
      this.refresh();
      i = j;
    }
    this.results.applied++;
    return { result: 'applied', applied: n };
  }

  private refuse(result: ReadingsApplyResult, reason: string) {
    this.results[result]++;
    this.note(reason);
    return { result, applied: 0, reason };
  }

  private note(reason: string): void {
    this.reasons.push(reason);
    if (this.reasons.length > 20) this.reasons.shift();
  }

  /** Move the clock to t, starting any alert whose "for" condition comes due on the way, at the exact time it does. */
  advance(t: number): void {
    if (!Number.isFinite(t)) throw new RangeError('BuildingRules.advance: t must be a number');
    if (t < this.clock) return;
    for (;;) {
      let next = Infinity;
      for (const [c, s] of this.since) {
        const d = (c as { for: number }).for;
        if (s !== null && s + d > this.clock && s + d < next) next = s + d;
      }
      if (next > t) break;
      this.clock = next;
      this.refresh();
    }
    this.clock = t;
    this.refresh();
  }

  /** Follow a simulation's clock: the rules advance every step. Call before running. */
  watch(sim: Simulation): void {
    if (this.clock === -Infinity) this.clock = sim.time;
    sim.add({ step: () => this.advance(sim.time) });
  }

  private test(c: Condition): boolean {
    if ('sensor' in c) {
      const v = this.values.get(c.sensor);
      if (v === undefined) return false;
      if ('is' in c) return v === c.is;
      if ('above' in c) return typeof v === 'number' && v > c.above;
      return typeof v === 'number' && v < c.below;
    }
    if ('all' in c) return c.all.map((x) => this.test(x)).every(Boolean);
    if ('any' in c) return c.any.map((x) => this.test(x)).some(Boolean);
    if ('not' in c) return !this.test(c.not);
    // A "for": its timer starts when its condition starts holding and stops when it breaks.
    const inner = this.test(c.when);
    const s = this.since.get(c) ?? null;
    if (!inner) {
      this.since.set(c, null);
      return false;
    }
    if (s === null) {
      this.since.set(c, this.clock);
      return c.for <= 0;
    }
    return this.clock - s >= c.for;
  }

  private refresh(): void {
    for (const r of this.file.rules) {
      const on = this.test(r.when);
      const a = this.active.get(r.id);
      if (on && !a) {
        const alert: BuildingAlert = { rule: r.id, level: r.alert.level, text: r.alert.text, from: this.clock, seconds: 0 };
        this.active.set(r.id, alert);
        for (const fn of this.listeners) fn({ ...alert }, 'start');
      } else if (!on && a) {
        this.active.delete(r.id);
        const done = this.costed({ ...a, to: this.clock }, r.wasteKW);
        this.ended.push(done);
        if (this.ended.length > this.keep) this.ended.shift();
        for (const fn of this.listeners) fn({ ...done }, 'end');
      }
    }
  }

  private costed(a: BuildingAlert, kW: number | undefined): BuildingAlert {
    const seconds = (a.to ?? this.clock) - a.from;
    const out: BuildingAlert = { ...a, seconds };
    if (kW !== undefined) {
      out.kWh = (kW * seconds) / 3600;
      if (this.opts.carbon !== undefined) out.kgCO2 = (out.kWh * this.opts.carbon) / 1000;
      if (this.opts.price !== undefined) out.cost = out.kWh * this.opts.price;
    }
    return out;
  }

  /** Alerts standing now, with their time and cost so far. */
  activeAlerts(): BuildingAlert[] {
    return this.file.rules.filter((r) => this.active.has(r.id)).map((r) => this.costed(this.active.get(r.id)!, r.wasteKW));
  }

  /** Alerts that have ended, oldest first (the last `keep`). */
  pastAlerts(): BuildingAlert[] {
    return this.ended.map((a) => ({ ...a }));
  }

  /** Called when an alert starts or ends. Returns a function that stops it. */
  onAlert(fn: (a: BuildingAlert, change: 'start' | 'end') => void): () => void {
    if (typeof fn !== 'function') throw new TypeError('BuildingRules.onAlert needs a function');
    this.listeners.push(fn);
    return () => {
      const i = this.listeners.indexOf(fn);
      if (i >= 0) this.listeners.splice(i, 1);
    };
  }
}
