// The solver: fixed-step Euler or fourth-order Runge–Kutta over a compiled
// stock-and-flow model. Pure arithmetic in a fixed order, so the same model
// and inputs always give the same numbers.
import { type CompiledSd, type SdContext, type SdInternal, type SdMethod, type SdModelSpec, SdRuntimeError, type SdTimeUnit, internalSd } from './model.js';

/** Every variable over time. */
export interface SdResult {
  name?: string;
  /** Unit of `times`. */
  unit: SdTimeUnit;
  method: SdMethod;
  dt: number;
  /** Model time of each row. */
  times: number[];
  /** Variable names in the order of the model file: constants, inputs, stocks, flows, auxiliaries. */
  names: string[];
  /** Each variable's value at each time. */
  series: Record<string, number[]>;
}

export interface SdSolverOptions {
  /** Default: the model's `method`, or `"rk4"`. */
  method?: SdMethod;
  /** Model time step, in the model's unit. Default: the model's `time.dt`. */
  dt?: number;
  /** Starting values of inputs, over the model's own. */
  inputs?: Record<string, number>;
  /** Keep a row every this many steps (1: every step). Default 1. 0 keeps none. */
  recordEvery?: number;
}

const SOLVER_OPTIONS = ['method', 'dt', 'inputs', 'recordEvery'];

/**
 * A stock-and-flow model being solved, one fixed step at a time. Use `runSd`
 * for a model on its own, or `attachSd` to run one beside a simulation.
 */
export class SdSolver {
  /** The model, compiled. */
  readonly model: CompiledSd;
  private readonly m: SdInternal;
  readonly method: SdMethod;
  readonly dt: number;
  private readonly n: number;
  private y: Float64Array;
  private readonly vals: Float64Array;
  private readonly stamp: Int32Array;
  private gen = 1;
  private readonly started: Uint8Array;
  private readonly slotOf: Int32Array;
  private readonly ctx: SdContext;
  private readonly k1: Float64Array;
  private readonly k2: Float64Array;
  private readonly k3: Float64Array;
  private readonly k4: Float64Array;
  private readonly tmp: Float64Array;
  private stepCount = 0;
  private readonly every: number;
  private readonly rowTimes: number[] = [];
  private readonly rows: Float64Array[] = [];
  private lastRow = -1;

  constructor(model: SdModelSpec | CompiledSd, opts: SdSolverOptions = {}) {
    if (opts === null || typeof opts !== 'object' || Array.isArray(opts)) throw new TypeError('SdSolver: options must be an object');
    for (const k of Object.keys(opts)) if (!SOLVER_OPTIONS.includes(k)) throw new Error(`SdSolver: unknown option "${k}" (known: ${SOLVER_OPTIONS.join(', ')})`);
    const m = internalSd(model);
    this.model = m;
    this.m = m;
    const method = opts.method ?? m.method;
    if (method !== 'euler' && method !== 'rk4') throw new Error(`SdSolver: method must be "euler" or "rk4" (got ${JSON.stringify(method)})`);
    this.method = method;
    const dt = opts.dt ?? m.dt;
    if (!(typeof dt === 'number' && Number.isFinite(dt) && dt > 0)) throw new RangeError(`SdSolver: dt must be a number more than 0 (got ${dt})`);
    this.dt = dt;
    const every = opts.recordEvery ?? 1;
    if (!(Number.isInteger(every) && every >= 0)) throw new RangeError(`SdSolver: recordEvery must be a whole number, 0 or more (got ${every})`);
    this.every = every;
    this.n = m.stocks.length + m.hidden.length;
    this.y = new Float64Array(this.n);
    this.vals = Float64Array.from(m.fixed);
    this.stamp = new Int32Array(m.names.length);
    this.started = new Uint8Array(this.n);
    this.slotOf = new Int32Array(m.names.length).fill(-1);
    for (const s of m.stocks) this.slotOf[s.v] = s.slot;
    this.k1 = new Float64Array(this.n);
    this.k2 = new Float64Array(this.n);
    this.k3 = new Float64Array(this.n);
    this.k4 = new Float64Array(this.n);
    this.tmp = new Float64Array(this.n);
    for (const [name, v] of Object.entries(opts.inputs ?? {})) this.setInput(name, v);

    const self = this;
    const kinds = m.kinds;
    const eq = m.eq;
    const stamp = this.stamp;
    const ctx: SdContext = {
      t: m.start,
      dt,
      vals: this.vals,
      state: this.y,
      init: false,
      get(i: number): number {
        const k = kinds[i];
        if (k === 'constant' || k === 'input') return self.vals[i]!;
        if (k === 'stock') return ctx.stockValue(self.slotOf[i]!);
        const g = self.gen;
        if (stamp[i] === g) return self.vals[i]!;
        if (stamp[i] === -g) throw new SdRuntimeError(`${m.names[i]}: its value depends on itself while the model starts (give the stock or delay in the loop a number as its initial value)`);
        stamp[i] = -g;
        const v = eq[i]!(ctx);
        // As for stocks: a NaN or an infinity is reported where it starts, not written into the results.
        if (!Number.isFinite(v)) throw new SdRuntimeError(`${k === 'flow' ? 'flows' : 'auxiliaries'}.${m.names[i]} is ${v} at time ${ctx.t}: a division by 0 or a value out of range (such as exp of a large number)`);
        self.vals[i] = v;
        stamp[i] = g;
        return v;
      },
      stockValue(k: number): number {
        if (ctx.init && self.started[k] !== 2) {
          if (self.started[k] === 1) throw new SdRuntimeError(`${self.slotName(k)}: its initial value depends on itself`);
          self.started[k] = 1;
          const v = k < m.stocks.length ? m.stocks[k]!.initial(ctx) : m.hidden[k - m.stocks.length]!.initial(ctx);
          if (!Number.isFinite(v)) throw new SdRuntimeError(`${self.slotName(k)}: its initial value is ${v}, not a finite number`);
          ctx.state[k] = v;
          self.started[k] = 2;
        }
        return ctx.state[k]!;
      },
    };
    this.ctx = ctx;
    // Start every stock, in the order of the file; each starts the ones it needs first.
    ctx.init = true;
    this.gen++;
    for (let k = 0; k < this.n; k++) ctx.stockValue(k);
    // Work out every variable once too, so a loop or a bad value shows now.
    for (let i = 0; i < m.names.length; i++) ctx.get(i);
    ctx.init = false;
  }

  /** Model time now. */
  get time(): number {
    return this.m.start + this.stepCount * this.dt;
  }

  /** Steps taken. */
  get steps(): number {
    return this.stepCount;
  }

  /** A variable's value now (constants, inputs, stocks, flows and auxiliaries). */
  value(name: string): number {
    const i = this.m.index.get(name);
    if (i === undefined) throw new Error(`SdSolver: no variable "${name}" (variables: ${this.m.names.join(', ')})`);
    this.begin(this.time, this.y);
    return this.ctx.get(i);
  }

  /** Every variable's value now, by name. */
  values(): Record<string, number> {
    this.begin(this.time, this.y);
    const out: Record<string, number> = {};
    this.m.names.forEach((n, i) => (out[n] = this.ctx.get(i)));
    return out;
  }

  /** Set an input (a variable under `inputs`) from now on. */
  setInput(name: string, value: number): void {
    const i = this.m.index.get(name);
    if (i === undefined || this.m.kinds[i] !== 'input') {
      const inputs = this.m.names.filter((_, j) => this.m.kinds[j] === 'input');
      throw new Error(`SdSolver: "${name}" is not an input of the model (inputs: ${inputs.length ? inputs.join(', ') : 'none'})`);
    }
    if (typeof value !== 'number' || !Number.isFinite(value)) throw new RangeError(`SdSolver: input "${name}" must be a finite number (got ${value})`);
    this.vals[i] = value;
  }

  /** Take one step. */
  step(): void {
    const t = this.time;
    const dt = this.dt;
    const y = this.y;
    const n = this.n;
    this.begin(t, y);
    this.keepRow();
    this.derivs(this.k1);
    if (this.method === 'euler') {
      for (let k = 0; k < n; k++) y[k] = y[k]! + dt * this.k1[k]!;
    } else {
      const { k1, k2, k3, k4, tmp } = this;
      for (let k = 0; k < n; k++) tmp[k] = y[k]! + (dt / 2) * k1[k]!;
      this.begin(t + dt / 2, tmp);
      this.derivs(k2);
      for (let k = 0; k < n; k++) tmp[k] = y[k]! + (dt / 2) * k2[k]!;
      this.begin(t + dt / 2, tmp);
      this.derivs(k3);
      for (let k = 0; k < n; k++) tmp[k] = y[k]! + dt * k3[k]!;
      this.begin(t + dt, tmp);
      this.derivs(k4);
      for (let k = 0; k < n; k++) y[k] = y[k]! + (dt / 6) * (k1[k]! + 2 * k2[k]! + 2 * k3[k]! + k4[k]!);
    }
    this.stepCount++;
    for (let k = 0; k < n; k++) if (!Number.isFinite(y[k]!)) throw new SdRuntimeError(`${this.slotName(k)} is ${y[k]} at time ${this.time}: it grew without bound or was divided by 0 (a smaller dt may help)`);
  }

  /** Take steps until step number `count` (a whole number). */
  stepTo(count: number): void {
    while (this.stepCount < count) this.step();
  }

  /** Step until model time `t` (to the nearest whole step). */
  advanceTo(t: number): void {
    if (typeof t !== 'number' || Number.isNaN(t) || t === Infinity) throw new RangeError(`SdSolver: advanceTo needs a finite time (got ${t})`);
    this.stepTo(Math.round((t - this.m.start) / this.dt));
  }

  /** Every variable over the steps taken, the current time included. */
  result(): SdResult {
    const m = this.m;
    const rows = [...this.rows];
    const times = [...this.rowTimes];
    // The point now, unless it is kept already. Not kept: inputs may still be set before the next step.
    if (this.every > 0 && this.lastRow !== this.stepCount) {
      this.begin(this.time, this.y);
      rows.push(Float64Array.from(m.names, (_, i) => this.ctx.get(i)));
      times.push(rowTime(this.time));
    }
    const series: Record<string, number[]> = {};
    m.names.forEach((n, i) => (series[n] = rows.map((r) => r[i]!)));
    return { ...(typeof m.spec.name === 'string' && { name: m.spec.name }), unit: m.unit, method: this.method, dt: this.dt, times, names: [...m.names], series };
  }

  private slotName(k: number): string {
    const m = this.m;
    return k < m.stocks.length ? m.stocks[k]!.where : `${m.hidden[k - m.stocks.length]!.kind} in ${m.hidden[k - m.stocks.length]!.where}`;
  }

  private begin(t: number, y: Float64Array): void {
    this.gen++;
    this.ctx.t = t;
    this.ctx.state = y;
  }

  /** Keep the current point as a row, once per step. */
  private keepRow(): void {
    if (this.every === 0 || this.lastRow === this.stepCount || this.stepCount % this.every !== 0) return;
    const m = this.m;
    const row = new Float64Array(m.names.length);
    for (let i = 0; i < row.length; i++) row[i] = this.ctx.get(i);
    this.rows.push(row);
    this.rowTimes.push(rowTime(this.time));
    this.lastRow = this.stepCount;
  }

  private derivs(out: Float64Array): void {
    const m = this.m;
    const c = this.ctx;
    for (const s of m.stocks) {
      let d = 0;
      for (const f of s.inflows) d += c.get(f);
      for (const f of s.outflows) d -= c.get(f);
      out[s.slot] = d;
    }
    const base = m.stocks.length;
    for (let h = 0; h < m.hidden.length; h++) out[base + h] = m.hidden[h]!.deriv(c);
  }
}

export interface RunSdOptions extends SdSolverOptions {
  /** Model time to stop at. Default: the model's `time.stop` (one of the two is needed). */
  until?: number;
}

/** Run a stock-and-flow model on its own, from its start to `until` (or its `time.stop`). */
export function runSd(model: SdModelSpec | CompiledSd, opts: RunSdOptions = {}): SdResult {
  if (opts === null || typeof opts !== 'object' || Array.isArray(opts)) throw new TypeError('runSd: options must be an object');
  const { until, ...rest } = opts;
  const s = new SdSolver(model, rest);
  const stop = until ?? s.model.stop;
  if (stop === undefined) throw new Error('runSd: the model has no time.stop; give until');
  if (!(typeof stop === 'number' && Number.isFinite(stop) && stop >= s.model.start)) throw new RangeError(`runSd: until must be a finite time from the model's start (${s.model.start}) on (got ${stop})`);
  if ((stop - s.model.start) / s.dt > 1e7) throw new RangeError(`runSd: more than 10 000 000 steps to ${stop}; use a larger dt`);
  s.advanceTo(stop);
  return s.result();
}

/** A row's time without the float noise of start + steps × dt: 0.9, not 0.8999999999999999. */
const rowTime = (t: number): number => Number(t.toPrecision(12));

/** A result as CSV: a column of time, then one per variable (all, or those named). */
export function sdCsv(result: SdResult, names: readonly string[] = result.names): string {
  for (const n of names) if (!result.series[n]) throw new Error(`sdCsv: no variable "${n}" in the result`);
  const head = [`time (${result.unit})`, ...names].map(csvCell).join(',');
  const lines = result.times.map((t, r) => [t, ...names.map((n) => result.series[n]![r]!)].map((v) => String(v)).join(','));
  return `${[head, ...lines].join('\n')}\n`;
}

function csvCell(s: string): string {
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
