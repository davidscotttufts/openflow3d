// The step interface every co-simulation participant offers, modelled on FMI
// 3.0 Co-Simulation: instantiate (the constructor), enter and exit
// initialisation mode, set and get typed variables, do a step with event
// handling, save and restore its state, terminate. Methods may return a
// promise (a participant in another process answers over JSON-RPC), so a
// master always awaits them.
import { type CosimModel, type CosimValue, type CosimVariable, assertCosimModel, checkValue, variabilityOf } from './model.js';

type Awaitable<T> = T | Promise<T>;

/** What a step did (FMI 3.0 `fmi3DoStep` results). */
export interface CosimStepResult {
  /** It stopped before `currentTime + stepSize` because an `earlyReturn` output changed. */
  earlyReturn: boolean;
  /** The time it reached: `currentTime + stepSize`, or earlier when it returned early. */
  lastSuccessfulTime: number;
  /** Something happened the master may want to act on (an early-return output changed). */
  eventHandlingNeeded: boolean;
  /** It cannot go on (for example its run is over). */
  terminateSimulation: boolean;
}

/** Where a participant is in its life (FMI 3.0 states). */
export type CosimPhase = 'instantiated' | 'initializationMode' | 'stepMode' | 'terminated';

/** Options of `doStep`. */
export interface CosimStepOptions {
  /** The master accepts a step that ends early (event-aware stepping). Default false: the participant must reach the full step. */
  earlyReturnAllowed?: boolean;
}

/**
 * A co-simulation participant. openflow3d's own (`SimParticipant`), the
 * reference ones (`TankParticipant`, `ToppleCheck`), one in another process
 * (`remoteParticipant`), or your own: extend `ParticipantBase` or implement
 * this directly.
 */
export interface CosimParticipant {
  /** Instance name, unique among a master's participants. Letters, digits, _ and -. */
  readonly name: string;
  /** Its variables and capabilities. */
  readonly model: CosimModel;
  /** Start initialisation at `startTime` (and, optionally, the planned stop time). */
  enterInitializationMode(startTime: number, stopTime?: number): Awaitable<void>;
  exitInitializationMode(): Awaitable<void>;
  /** Set inputs (and parameters while initialising, tunable parameters at any time), by name. */
  setValues(values: Readonly<Record<string, CosimValue>>): Awaitable<void>;
  /** Read variables by name. */
  getValues(names: readonly string[]): Awaitable<Record<string, CosimValue>>;
  /** Advance from `currentTime` (its own time) by `stepSize` seconds. */
  doStep(currentTime: number, stepSize: number, options?: CosimStepOptions): Awaitable<CosimStepResult>;
  /** Save its whole state; returns a handle. Only with `capabilities.canGetAndSetState`. */
  getState?(): Awaitable<number>;
  /** Go back (or forward) to a saved state. */
  setState?(state: number): Awaitable<void>;
  /** Forget a saved state. */
  freeState?(state: number): Awaitable<void>;
  /** End; no further calls. */
  terminate(): Awaitable<void>;
}

/** Thrown when a participant is called in the wrong phase or with bad values. */
export class CosimError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CosimError';
  }
}

const INSTANCE = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;

/** Check a participant instance name. */
export function assertInstanceName(name: unknown, what = 'participant'): string {
  if (typeof name !== 'string' || !INSTANCE.test(name)) throw new CosimError(`${what}: name must be 1 to 64 letters, digits, _ or - (starting with a letter or _), got ${JSON.stringify(name)}`);
  return name;
}

/** Same time within rounding: 1e-9 relative, at least 1e-9 s. */
export function sameTime(a: number, b: number): boolean {
  return Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));
}

interface SavedState {
  time: number;
  values: Map<string, CosimValue>;
  extra: unknown;
}

/**
 * A participant's common part: the phases (instantiated, initialisation, step
 * mode, terminated) with errors for calls out of order, typed values checked
 * against the model description, causality rules for `setValues`, the time
 * check of `doStep`, and saved states. A subclass implements `advance` (and,
 * to support rollback, `saveExtra` and `restoreExtra`), and writes its
 * outputs with `output(name, value)`.
 */
export abstract class ParticipantBase implements CosimParticipant {
  readonly name: string;
  readonly model: CosimModel;
  /** Its current time. */
  time = 0;
  /** Where it is in its life. */
  phase: CosimPhase = 'instantiated';
  protected readonly vars = new Map<string, CosimVariable>();
  protected readonly values = new Map<string, CosimValue>();
  private readonly states = new Map<number, SavedState>();
  private nextState = 1;
  /** Most saved states held at once. */
  maxStates = 1000;

  constructor(name: string, model: CosimModel) {
    this.name = assertInstanceName(name);
    this.model = assertCosimModel(model);
    for (const v of this.model.variables) {
      this.vars.set(v.name, v);
      if (v.start !== undefined) this.values.set(v.name, v.start);
      else this.values.set(v.name, v.type === 'Float64' || v.type === 'Int64' ? 0 : v.type === 'Boolean' ? false : '');
    }
  }

  /** The variable named `name`, or a clear error. */
  protected variable(name: string): CosimVariable {
    const v = this.vars.get(name);
    if (!v) throw new CosimError(`${this.name}: no variable "${name}" (it has ${[...this.vars.keys()].slice(0, 20).join(', ')}${this.vars.size > 20 ? ', ...' : ''})`);
    return v;
  }

  private need(phases: readonly CosimPhase[], what: string): void {
    if (!phases.includes(this.phase)) throw new CosimError(`${this.name}: ${what} is not allowed ${this.phase === 'terminated' ? 'after terminate' : `in ${this.phase === 'instantiated' ? 'the instantiated state' : this.phase === 'initializationMode' ? 'initialisation mode' : 'step mode'}`}`);
  }

  enterInitializationMode(startTime: number, stopTime?: number): void {
    this.need(['instantiated'], 'enterInitializationMode');
    if (!(typeof startTime === 'number' && Number.isFinite(startTime))) throw new CosimError(`${this.name}: startTime must be a finite number of seconds, got ${startTime}`);
    if (stopTime !== undefined && !(typeof stopTime === 'number' && stopTime >= startTime)) throw new CosimError(`${this.name}: stopTime must be a number at least startTime (${startTime}), got ${stopTime}`);
    this.time = startTime;
    this.phase = 'initializationMode';
    this.onEnterInitialization(startTime, stopTime);
    this.updateOutputs();
  }

  exitInitializationMode(): void {
    this.need(['initializationMode'], 'exitInitializationMode');
    this.phase = 'stepMode';
    this.onExitInitialization();
    this.updateOutputs();
  }

  setValues(values: Readonly<Record<string, CosimValue>>): void {
    this.need(['instantiated', 'initializationMode', 'stepMode'], 'setValues');
    if (typeof values !== 'object' || values === null || Array.isArray(values)) throw new CosimError(`${this.name}: setValues takes an object of name → value, got ${JSON.stringify(values)}`);
    // Check all before setting any: a bad value leaves everything as it was.
    const entries = Object.entries(values);
    for (const [name, value] of entries) {
      const v = this.variable(name);
      if (v.causality === 'output') throw new CosimError(`${this.name}: "${name}" is an output; only inputs and parameters can be set`);
      const vb = variabilityOf(v);
      if (vb === 'constant') throw new CosimError(`${this.name}: "${name}" is a constant`);
      if (v.causality === 'parameter' && vb === 'fixed' && this.phase === 'stepMode') throw new CosimError(`${this.name}: "${name}" is a fixed parameter; set it before exitInitializationMode`);
      const why = checkValue(v.type, value);
      if (why) throw new CosimError(`${this.name}: "${name}" ${why}`);
      const bad = this.checkInput(name, value);
      if (bad) throw new CosimError(`${this.name}: "${name}" ${bad}`);
    }
    for (const [name, value] of entries) {
      this.values.set(name, value);
      this.onSet(name, value);
    }
    if (entries.length && this.phase !== 'instantiated') this.updateOutputs();
  }

  getValues(names: readonly string[]): Record<string, CosimValue> {
    this.need(['instantiated', 'initializationMode', 'stepMode'], 'getValues');
    if (!Array.isArray(names)) throw new CosimError(`${this.name}: getValues takes a list of names, got ${JSON.stringify(names)}`);
    const out: Record<string, CosimValue> = {};
    for (const n of names) {
      if (typeof n !== 'string') throw new CosimError(`${this.name}: variable names are strings, got ${JSON.stringify(n)}`);
      this.variable(n);
      out[n] = this.values.get(n) as CosimValue;
    }
    return out;
  }

  doStep(currentTime: number, stepSize: number, options: CosimStepOptions = {}): CosimStepResult {
    this.need(['stepMode'], 'doStep');
    if (!(typeof currentTime === 'number' && Number.isFinite(currentTime))) throw new CosimError(`${this.name}: currentTime must be a finite number, got ${currentTime}`);
    if (!(typeof stepSize === 'number' && Number.isFinite(stepSize) && stepSize > 0)) throw new CosimError(`${this.name}: stepSize must be a number of seconds > 0, got ${stepSize}`);
    if (!sameTime(currentTime, this.time)) throw new CosimError(`${this.name}: doStep from ${currentTime} s, but it is at ${this.time} s (restore a state to go back)`);
    const r = this.advance(currentTime, stepSize, options.earlyReturnAllowed === true);
    this.updateOutputs();
    return r;
  }

  getState(): number {
    this.need(['initializationMode', 'stepMode'], 'getState');
    if (this.states.size >= this.maxStates) throw new CosimError(`${this.name}: ${this.maxStates} states are saved already; free some with freeState`);
    const id = this.nextState++;
    this.states.set(id, { time: this.time, values: new Map(this.values), extra: this.saveExtra() });
    return id;
  }

  setState(state: number): void {
    this.need(['initializationMode', 'stepMode'], 'setState');
    const s = this.states.get(state);
    if (!s) throw new CosimError(`${this.name}: no saved state ${JSON.stringify(state)} (freed, or never saved)`);
    this.restoreExtra(s.extra, s.time);
    this.time = s.time;
    this.values.clear();
    for (const [k, v] of s.values) this.values.set(k, v);
  }

  freeState(state: number): void {
    this.states.delete(state);
  }

  terminate(): void {
    this.need(['initializationMode', 'stepMode', 'terminated'], 'terminate');
    if (this.phase === 'terminated') return;
    this.phase = 'terminated';
    this.states.clear();
    this.onTerminate();
  }

  /** Set an output (from `advance` or `updateOutputs`). */
  protected output(name: string, value: CosimValue): void {
    this.values.set(name, value);
  }

  /** The current value of a variable. */
  protected value(name: string): CosimValue {
    return this.values.get(name) as CosimValue;
  }

  /** Why an input value is not acceptable beyond its type (a speed below 0, ...), or null. */
  protected checkInput(_name: string, _value: CosimValue): string | null {
    return null;
  }

  /** Called when an input or parameter is set (after all of a `setValues` call are checked). */
  protected onSet(_name: string, _value: CosimValue): void {}
  protected onEnterInitialization(_startTime: number, _stopTime: number | undefined): void {}
  protected onExitInitialization(): void {}
  protected onTerminate(): void {}
  /** Recompute outputs from the current state. */
  protected updateOutputs(): void {}
  /** Advance by `stepSize` (or less when `earlyReturnAllowed`); must set `this.time`. */
  protected abstract advance(currentTime: number, stepSize: number, earlyReturnAllowed: boolean): CosimStepResult;
  /** Anything besides time and values that a saved state needs. */
  protected saveExtra(): unknown {
    return undefined;
  }
  protected restoreExtra(_extra: unknown, _time: number): void {}
}

/** A full step's result. */
export function stepDone(time: number): CosimStepResult {
  return { earlyReturn: false, lastSuccessfulTime: time, eventHandlingNeeded: false, terminateSimulation: false };
}
