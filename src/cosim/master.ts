// A co-simulation master: fixed-step Jacobi or Gauss-Seidel coupling of
// participants, with event-aware stepping (a step is shortened to land on an
// output change that a participant reports by returning early).
import { type CosimValue, type CosimVariable, variabilityOf } from './model.js';
import { CosimError, type CosimParticipant, type CosimStepResult, sameTime } from './participant.js';

/** One connection: an output of one participant to an input of another, as "participant.variable". */
export interface CosimConnection {
  from: string;
  to: string;
}

export interface CoSimulationOptions {
  /** The participants, in the order Gauss-Seidel steps them (and the order of rollback checks). */
  participants: readonly CosimParticipant[];
  /** Outputs to inputs. Each input is fed by one output at most. */
  connections?: readonly CosimConnection[];
  /**
   * "jacobi": every participant steps from the outputs all had at the start of the step.
   * "gauss-seidel" (default): in order, each from the outputs of those before it at the end of the step.
   */
  algorithm?: 'jacobi' | 'gauss-seidel';
  /** Communication step, seconds. */
  stepSize: number;
  /** Default 0. */
  startTime?: number;
  /** Planned stop time, passed to participants. */
  stopTime?: number;
  /**
   * Shorten a step to land on an output change: participants may return early, and the step
   * ends there for all (those already stepped are rolled back and stepped again). Default false.
   */
  eventAware?: boolean;
  /** Most times one step may be shortened. Default 50. */
  maxRetries?: number;
  /** Outputs to record at each communication point, as "participant.variable", or "all". Default none. */
  record?: readonly string[] | 'all';
  /** Most rows recorded; the oldest are dropped past it. Default 100000. */
  maxRows?: number;
}

/** One recorded communication point. */
export interface CosimRow {
  t: number;
  values: Record<string, CosimValue>;
}

interface Port {
  p: CosimParticipant;
  v: CosimVariable;
}

const OPTION_KEYS = ['participants', 'connections', 'algorithm', 'stepSize', 'startTime', 'stopTime', 'eventAware', 'maxRetries', 'record', 'maxRows'];

/**
 * A co-simulation master. `initialize()`, then `step()` or `run(until)`, then
 * `terminate()`. Deterministic: the same participants and options give the
 * same results, since participants are always called one at a time in order.
 */
export class CoSimulation {
  /** Current communication time. */
  time: number;
  readonly stepSize: number;
  readonly algorithm: 'jacobi' | 'gauss-seidel';
  readonly eventAware: boolean;
  /** Recorded rows (`record`). */
  readonly rows: CosimRow[] = [];
  /** Steps taken, shortened steps among them, and steps repeated after a rollback. */
  readonly stats = { steps: 0, shortened: 0, rollbacks: 0 };
  private readonly parts: readonly CosimParticipant[];
  private readonly byName = new Map<string, CosimParticipant>();
  /** For each participant, its inputs and the output feeding each. */
  private readonly feeds = new Map<CosimParticipant, { input: string; from: Port }[]>();
  private readonly recorded: Port[] = [];
  private readonly opts: CoSimulationOptions;
  private phase: 'new' | 'running' | 'terminated' = 'new';
  private ended = false;

  constructor(opts: CoSimulationOptions) {
    if (!opts || typeof opts !== 'object') throw new TypeError('CoSimulation: options must be an object with participants and stepSize');
    for (const k of Object.keys(opts)) if (!OPTION_KEYS.includes(k)) throw new TypeError(`CoSimulation: unknown option "${k}"; allowed: ${OPTION_KEYS.join(', ')}`);
    this.opts = opts;
    if (!Array.isArray(opts.participants) || !opts.participants.length) throw new TypeError('CoSimulation: participants must be a non-empty list');
    this.parts = [...opts.participants];
    for (const [i, p] of this.parts.entries()) {
      if (!p || typeof p.doStep !== 'function' || typeof p.name !== 'string' || !p.model) throw new TypeError(`CoSimulation: participants[${i}] is not a participant (needs name, model and doStep)`);
      if (this.byName.has(p.name)) throw new TypeError(`CoSimulation: two participants are named "${p.name}"; names must differ`);
      this.byName.set(p.name, p);
      this.feeds.set(p, []);
    }
    if (!(typeof opts.stepSize === 'number' && Number.isFinite(opts.stepSize) && opts.stepSize > 0)) throw new RangeError(`CoSimulation: stepSize must be a number of seconds > 0, got ${opts.stepSize}`);
    this.stepSize = opts.stepSize;
    this.time = opts.startTime ?? 0;
    if (!Number.isFinite(this.time)) throw new RangeError(`CoSimulation: startTime must be a finite number, got ${opts.startTime}`);
    if (opts.stopTime !== undefined && !(typeof opts.stopTime === 'number' && opts.stopTime >= this.time)) throw new RangeError(`CoSimulation: stopTime must be a number at least startTime, got ${opts.stopTime}`);
    const alg = opts.algorithm ?? 'gauss-seidel';
    if (alg !== 'jacobi' && alg !== 'gauss-seidel') throw new TypeError(`CoSimulation: algorithm must be "jacobi" or "gauss-seidel", got ${JSON.stringify(opts.algorithm)}`);
    this.algorithm = alg;
    if (opts.eventAware !== undefined && typeof opts.eventAware !== 'boolean') throw new TypeError(`CoSimulation: eventAware must be true or false, got ${JSON.stringify(opts.eventAware)}`);
    this.eventAware = opts.eventAware ?? false;
    if (opts.maxRetries !== undefined && !(Number.isInteger(opts.maxRetries) && opts.maxRetries >= 1)) throw new RangeError(`CoSimulation: maxRetries must be a whole number ≥ 1, got ${opts.maxRetries}`);
    if (opts.maxRows !== undefined && !(Number.isInteger(opts.maxRows) && opts.maxRows >= 1)) throw new RangeError(`CoSimulation: maxRows must be a whole number ≥ 1, got ${opts.maxRows}`);
    const fed = new Set<string>();
    (opts.connections ?? []).forEach((c, i) => {
      const at = `CoSimulation: connections[${i}]`;
      if (!c || typeof c.from !== 'string' || typeof c.to !== 'string') throw new TypeError(`${at} must be { from: "participant.output", to: "participant.input" }`);
      const from = this.port(c.from, `${at}.from`);
      const to = this.port(c.to, `${at}.to`);
      if (from.v.causality !== 'output') throw new TypeError(`${at}.from: "${c.from}" is not an output (it is ${from.v.causality === 'input' ? 'an input' : 'a parameter'})`);
      if (to.v.causality !== 'input' && !(to.v.causality === 'parameter' && variabilityOf(to.v) === 'tunable')) throw new TypeError(`${at}.to: "${c.to}" is not an input or a tunable parameter`);
      if (from.p === to.p) throw new TypeError(`${at}: "${c.from}" and "${c.to}" belong to the same participant; connect participants to each other`);
      if (fed.has(c.to)) throw new TypeError(`${at}.to: "${c.to}" is already fed by another connection`);
      fed.add(c.to);
      const ok = from.v.type === to.v.type || (from.v.type === 'Int64' && to.v.type === 'Float64');
      if (!ok) throw new TypeError(`${at}: "${c.from}" is ${from.v.type} and "${c.to}" is ${to.v.type}; only the same type, or Int64 into Float64, can be connected`);
      if (from.v.unit && to.v.unit && from.v.unit !== to.v.unit) throw new TypeError(`${at}: "${c.from}" is in ${from.v.unit} and "${c.to}" in ${to.v.unit}; units are not converted`);
      this.feeds.get(to.p)!.push({ input: to.v.name, from });
    });
    if (opts.record === 'all') {
      for (const p of this.parts) for (const v of p.model.variables) if (v.causality === 'output') this.recorded.push({ p, v });
    } else if (opts.record !== undefined) {
      if (!Array.isArray(opts.record)) throw new TypeError('CoSimulation: record must be a list of "participant.variable" or "all"');
      opts.record.forEach((r, i) => this.recorded.push(this.port(r, `CoSimulation: record[${i}]`)));
    }
    if (this.eventAware) {
      // A participant that may return early forces a rollback of those stepped before it in the same step.
      let before: CosimParticipant[] = [];
      for (const p of this.parts) {
        if (p.model.capabilities?.mightReturnEarly) {
          const stuck = before.find((q) => !canRollBack(q));
          if (stuck)
            throw new TypeError(`CoSimulation: "${p.name}" may return early, and "${stuck.name}" steps before it but cannot save and restore its state; put "${p.name}" first, or give "${stuck.name}" getState and setState`);
        }
        before = [...before, p];
      }
    }
  }

  private port(ref: string, at: string): Port {
    const i = typeof ref === 'string' ? ref.indexOf('.') : -1;
    if (i <= 0) throw new TypeError(`${at}: "${ref}" must be "participant.variable"`);
    const p = this.byName.get(ref.slice(0, i));
    if (!p) throw new TypeError(`${at}: no participant "${ref.slice(0, i)}" (there are ${[...this.byName.keys()].join(', ')})`);
    const name = ref.slice(i + 1);
    const v = p.model.variables.find((x) => x.name === name);
    if (!v) throw new TypeError(`${at}: participant "${p.name}" has no variable "${name}"`);
    return { p, v };
  }

  /** The participant with this name. */
  participant(name: string): CosimParticipant {
    const p = this.byName.get(name);
    if (!p) throw new TypeError(`CoSimulation: no participant "${name}"`);
    return p;
  }

  /** Read outputs now, as "participant.variable". */
  async get(refs: readonly string[]): Promise<Record<string, CosimValue>> {
    const out: Record<string, CosimValue> = {};
    for (const r of refs) {
      const { p, v } = this.port(r, 'CoSimulation.get');
      Object.assign(out, prefix(p.name, await p.getValues([v.name])));
    }
    return out;
  }

  /** Initialise every participant: enter initialisation, pass connected values (twice, so a chain settles), exit. */
  async initialize(): Promise<void> {
    if (this.phase !== 'new') throw new CosimError('CoSimulation: initialize once, before stepping');
    for (const p of this.parts) await p.enterInitializationMode(this.time, this.opts.stopTime);
    for (let pass = 0; pass < 2; pass++) for (const p of this.parts) await this.feed(p);
    for (const p of this.parts) await p.exitInitializationMode();
    for (const p of this.parts) await this.feed(p);
    this.phase = 'running';
    await this.recordRow();
  }

  /** Set a participant's connected inputs from the current outputs. */
  private async feed(p: CosimParticipant): Promise<void> {
    const list = this.feeds.get(p)!;
    if (!list.length) return;
    const values = await this.gather(list);
    await p.setValues(values);
  }

  private async gather(list: readonly { input: string; from: Port }[]): Promise<Record<string, CosimValue>> {
    // One getValues call per source participant.
    const want = new Map<CosimParticipant, string[]>();
    for (const { from } of list) {
      const w = want.get(from.p) ?? [];
      if (!w.includes(from.v.name)) w.push(from.v.name);
      want.set(from.p, w);
    }
    const got = new Map<CosimParticipant, Record<string, CosimValue>>();
    for (const [q, names] of want) got.set(q, await q.getValues(names));
    const values: Record<string, CosimValue> = {};
    for (const { input, from } of list) values[input] = got.get(from.p)![from.v.name] as CosimValue;
    return values;
  }

  /**
   * One communication step of `stepSize` (or `size`), shortened when a participant returns early
   * and `eventAware` is on. Returns the time reached.
   */
  async step(size = this.stepSize): Promise<number> {
    if (this.phase !== 'running') throw new CosimError(this.phase === 'new' ? 'CoSimulation: call initialize() first' : 'CoSimulation: terminated');
    if (this.ended) throw new CosimError('CoSimulation: a participant asked to end the simulation');
    if (!(typeof size === 'number' && Number.isFinite(size) && size > 0)) throw new RangeError(`CoSimulation.step: size must be a number > 0, got ${size}`);
    const t = this.time;
    let end = t + size;
    const maxRetries = this.opts.maxRetries ?? 50;
    // Jacobi: everyone's inputs from the outputs at t, gathered before anyone steps.
    const jacobiInputs = new Map<CosimParticipant, Record<string, CosimValue>>();
    if (this.algorithm === 'jacobi') for (const p of this.parts) if (this.feeds.get(p)!.length) jacobiInputs.set(p, await this.gather(this.feeds.get(p)!));
    // Event-aware: the state at t of every participant that can save one, so any early return can be undone.
    const saved = new Map<CosimParticipant, number>();
    if (this.eventAware) for (const p of this.parts) if (canRollBack(p)) saved.set(p, await p.getState!());
    // Participants already at `end` that are not stepped again (they returned early there).
    const done = new Set<CosimParticipant>();
    try {
      for (let attempt = 0; ; attempt++) {
        const stepped: CosimParticipant[] = [];
        let shortenedTo: number | null = null;
        let stopped = false;
        for (const p of this.parts) {
          if (done.has(p)) continue;
          if (this.algorithm === 'jacobi') {
            const vals = jacobiInputs.get(p);
            if (vals) await p.setValues(vals);
          } else await this.feed(p);
          const r: CosimStepResult = await p.doStep(t, end - t, { earlyReturnAllowed: this.eventAware });
          checkResult(p, r, t, end);
          stepped.push(p);
          if (r.terminateSimulation) stopped = true;
          if (this.eventAware && r.earlyReturn && !sameTime(r.lastSuccessfulTime, end)) {
            if (sameTime(r.lastSuccessfulTime, t)) throw new CosimError(`CoSimulation: "${p.name}" returned early at ${r.lastSuccessfulTime} s without moving from ${t} s`);
            shortenedTo = r.lastSuccessfulTime;
            break;
          }
        }
        if (shortenedTo === null) {
          if (stopped) this.ended = true;
          break;
        }
        if (attempt >= maxRetries) throw new CosimError(`CoSimulation: the step from ${t} s was shortened ${maxRetries} times; raise maxRetries or check for a participant that keeps returning early`);
        this.stats.shortened++;
        const early = stepped[stepped.length - 1] as CosimParticipant;
        // Everyone already past the new end goes back to t and steps again, to the shorter end.
        const back = [...stepped.slice(0, -1), ...done];
        const stuck = back.find((q) => !saved.has(q));
        if (stuck) throw new CosimError(`CoSimulation: "${early.name}" returned early at ${shortenedTo} s, but "${stuck.name}" already stepped further and cannot restore its state; put "${early.name}" first, or give "${stuck.name}" getState and setState`);
        if (back.length) this.stats.rollbacks++;
        for (const q of back) await q.setState!(saved.get(q) as number);
        done.clear();
        // The early one stays at the new end, unless Gauss-Seidel fed it outputs of the longer step: then it steps again too.
        if (this.algorithm === 'gauss-seidel' && back.length && saved.has(early)) await early.setState!(saved.get(early) as number);
        else done.add(early);
        end = shortenedTo;
      }
    } finally {
      for (const [q, s] of saved) await q.freeState?.(s);
    }
    this.time = end;
    this.stats.steps++;
    await this.recordRow();
    return this.time;
  }

  /** Step until `until` (the last step is cut to land on it). Returns the time reached. */
  async run(until: number): Promise<number> {
    if (!(typeof until === 'number' && Number.isFinite(until))) throw new RangeError(`CoSimulation.run: until must be a finite number of seconds, got ${until}`);
    while (this.time < until && !sameTime(this.time, until) && !this.ended) {
      const left = until - this.time;
      await this.step(left < this.stepSize && !sameTime(left, this.stepSize) ? left : this.stepSize);
    }
    return this.time;
  }

  private async recordRow(): Promise<void> {
    if (!this.recorded.length) return;
    const values: Record<string, CosimValue> = {};
    const by = new Map<CosimParticipant, string[]>();
    for (const { p, v } of this.recorded) by.set(p, [...(by.get(p) ?? []), v.name]);
    for (const [p, names] of by) Object.assign(values, prefix(p.name, await p.getValues(names)));
    this.rows.push({ t: this.time, values });
    const max = this.opts.maxRows ?? 100_000;
    if (this.rows.length > max) this.rows.splice(0, this.rows.length - max);
  }

  /** Terminate every participant (each once, even if one throws; the first error is passed on). */
  async terminate(): Promise<void> {
    if (this.phase === 'terminated') return;
    this.phase = 'terminated';
    let first: unknown = null;
    for (const p of this.parts) {
      try {
        await p.terminate();
      } catch (e) {
        first ??= e;
      }
    }
    if (first) throw first;
  }
}

function canRollBack(p: CosimParticipant): boolean {
  return p.model.capabilities?.canGetAndSetState === true && typeof p.getState === 'function' && typeof p.setState === 'function';
}

function checkResult(p: CosimParticipant, r: CosimStepResult, t: number, end: number): void {
  if (!r || typeof r !== 'object' || typeof r.lastSuccessfulTime !== 'number') throw new CosimError(`CoSimulation: "${p.name}" doStep returned ${JSON.stringify(r)}, not a step result`);
  if (!r.earlyReturn && !sameTime(r.lastSuccessfulTime, end)) throw new CosimError(`CoSimulation: "${p.name}" stepped to ${r.lastSuccessfulTime} s, not ${end} s, without returning early`);
  if (r.lastSuccessfulTime > end && !sameTime(r.lastSuccessfulTime, end)) throw new CosimError(`CoSimulation: "${p.name}" stepped past the end of the step (${r.lastSuccessfulTime} s > ${end} s)`);
  if (r.lastSuccessfulTime < t && !sameTime(r.lastSuccessfulTime, t)) throw new CosimError(`CoSimulation: "${p.name}" went back in time (${r.lastSuccessfulTime} s < ${t} s)`);
}

function prefix(name: string, values: Record<string, CosimValue>): Record<string, CosimValue> {
  const out: Record<string, CosimValue> = {};
  for (const [k, v] of Object.entries(values)) out[`${name}.${k}`] = v;
  return out;
}
