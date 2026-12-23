// A stock-and-flow model as a file (schema/sd-v1.json): its checks, and its
// compilation into closures the solver evaluates. Every expression goes
// through the parser in expr.ts; nothing is evaluated as code.
import { editDistance } from '../core/keys.js';
import { SD_FUNCTIONS, SdExpressionError, badSdName, parseSdExpression, sdNames, type SdNode } from './expr.js';

/** Units of model time: how many seconds of the simulation clock one of them is. */
export const SD_TIME_UNITS: Readonly<Record<SdTimeUnit, number>> = { second: 1, minute: 60, hour: 3600, day: 86400, week: 604800 };

export type SdTimeUnit = 'second' | 'minute' | 'hour' | 'day' | 'week';

/** A stock: an amount that only its flows change. */
export interface SdStockSpec {
  /** Its value at the start: a number or an expression (it may use constants, inputs, `time` and other variables' starting values). */
  initial: number | string;
  /** Flows that fill it. */
  inflows?: string[];
  /** Flows that drain it. */
  outflows?: string[];
  description?: string;
  unit?: string;
}

/** A flow or an auxiliary: an expression, or one with a description and unit. */
export type SdEquationSpec = string | { equation: string; description?: string; unit?: string };

/** A constant: a number, or one with a description and unit. */
export type SdConstantSpec = number | { value: number; description?: string; unit?: string };

/** A lookup table: points [x, y] with x rising, read by straight lines between them. Past the ends it keeps the end value. */
export type SdLookupSpec = [number, number][] | { points: [number, number][]; description?: string };

/** A stock-and-flow model file (`schema/sd-v1.json`). */
export interface SdModelSpec {
  $schema?: string;
  version: 1;
  name?: string;
  description?: string;
  /** Model time: where it starts, where a run on its own stops, the step, and the unit. */
  time: { start?: number; stop?: number; dt: number; unit?: SdTimeUnit };
  /** `"euler"` or `"rk4"` (fourth-order Runge–Kutta). Default `"rk4"`. */
  method?: SdMethod;
  constants?: Record<string, SdConstantSpec>;
  /** Values set from outside: by `runSd`'s `inputs`, or from a simulation's measures (`attachSd`). The number is the value until then. */
  inputs?: Record<string, number>;
  stocks?: Record<string, SdStockSpec>;
  flows?: Record<string, SdEquationSpec>;
  auxiliaries?: Record<string, SdEquationSpec>;
  lookups?: Record<string, SdLookupSpec>;
}

export type SdMethod = 'euler' | 'rk4';

/** One problem in a model file: where (`stocks.staff.initial`) and what. */
export interface SdIssue {
  path: string;
  message: string;
}

/** A model file that doesn't check: every problem in `issues`. */
export class SdModelError extends Error {
  constructor(readonly issues: SdIssue[]) {
    super(`Invalid stock-and-flow model:\n${issues.map((i) => `  ${i.path}: ${i.message}`).join('\n')}`);
    this.name = 'SdModelError';
  }
}

/** A problem found while the model runs (a delay time of 0, a log of a negative number), with the variable and column. */
export class SdRuntimeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SdRuntimeError';
  }
}

export type SdKind = 'constant' | 'input' | 'stock' | 'flow' | 'auxiliary';

/** What the solver reads and writes while it evaluates. */
export interface SdContext {
  t: number;
  dt: number;
  /** Values of named variables (constants, inputs, stocks, flows, auxiliaries). */
  vals: Float64Array;
  /** Stocks, then the hidden stocks of delay1 and smooth. */
  state: Float64Array;
  /** When true, a stock not yet started is started on demand (its initial value). */
  init: boolean;
  /** The value of named variable `i`. */
  get(i: number): number;
  /** The value in state slot `k` (started on demand while `init`). */
  stockValue(k: number): number;
}

type Fn = (c: SdContext) => number;

/** A delay1 or smooth: a stock of its own. */
export interface SdHidden {
  where: string;
  kind: 'delay1' | 'smooth';
  /** Rate of change. */
  deriv: Fn;
  /** Starting value of the hidden stock. */
  initial: Fn;
}

/** A model, checked and compiled (`compileSd`): give it to `runSd`, `SdSolver` or `attachSd` to skip checking it again. */
export interface CompiledSd {
  readonly spec: SdModelSpec;
  /** Every named variable, in the order of the file: constants, inputs, stocks, flows, auxiliaries. */
  readonly names: readonly string[];
  /** What each of `names` is. */
  readonly kinds: readonly SdKind[];
  readonly start: number;
  readonly stop: number | undefined;
  readonly dt: number;
  readonly unit: SdTimeUnit;
  readonly method: SdMethod;
}

/** The compiled model with its closures: inside openflow3d/sd only. */
export interface SdInternal extends CompiledSd {
  names: string[];
  kinds: SdKind[];
  index: Map<string, number>;
  /** Equation of each flow and auxiliary (by variable index); null for the rest. */
  eq: (Fn | null)[];
  /** For each stock (by variable index): its slot in the state, and its flows. */
  stocks: { v: number; slot: number; inflows: number[]; outflows: number[]; initial: Fn; where: string }[];
  hidden: SdHidden[];
  /** Constant values and input defaults, by variable index. */
  fixed: Float64Array;
}

/** The closures of a compiled model; compiles a model file first. */
export function internalSd(model: unknown): SdInternal {
  const m = model as Partial<SdInternal> | null;
  return m && typeof m === 'object' && m.index instanceof Map && Array.isArray(m.eq) ? (m as SdInternal) : (compileSd(model) as SdInternal);
}

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const TOP = ['$schema', 'version', 'name', 'description', 'time', 'method', 'constants', 'inputs', 'stocks', 'flows', 'auxiliaries', 'lookups'];
const SECTIONS = ['constants', 'inputs', 'stocks', 'flows', 'auxiliaries', 'lookups'] as const;
const KIND_OF: Record<(typeof SECTIONS)[number], SdKind | 'lookup'> = { constants: 'constant', inputs: 'input', stocks: 'stock', flows: 'flow', auxiliaries: 'auxiliary', lookups: 'lookup' };

function unknownKeys(issues: SdIssue[], path: string, o: Record<string, unknown>, known: readonly string[]): void {
  for (const k of Object.keys(o)) {
    if (known.includes(k)) continue;
    const near = known.find((n) => editDistance(n, k) <= 2);
    issues.push({ path: path ? `${path}.${k}` : k, message: `unknown field${near ? ` (did you mean "${near}"?)` : ''}` });
  }
}

/** Every problem in a model file, or an empty list. */
export function validateSdModel(model: unknown): SdIssue[] {
  const issues: SdIssue[] = [];
  try {
    compile(model, issues);
  } catch (e) {
    if (!(e instanceof SdModelError)) throw e;
  }
  return issues;
}

/** Check a model file and compile it; throws an `SdModelError` listing every problem. */
export function compileSd(model: unknown): CompiledSd {
  const issues: SdIssue[] = [];
  const c = compile(model, issues);
  if (issues.length || !c) throw new SdModelError(issues);
  return Object.freeze(c);
}

function compile(model: unknown, issues: SdIssue[]): SdInternal | null {
  const add = (path: string, message: string) => issues.push({ path, message });
  if (!isObj(model)) {
    add('(model)', `a model must be an object, got ${model === null ? 'null' : Array.isArray(model) ? 'a list' : typeof model}`);
    return null;
  }
  unknownKeys(issues, '', model, TOP);
  if (model.version !== 1) add('version', `must be 1 (got ${JSON.stringify(model.version)})`);
  for (const f of ['name', 'description', '$schema']) if (model[f] !== undefined && typeof model[f] !== 'string') add(f, 'must be a string');
  const method = model.method ?? 'rk4';
  if (method !== 'euler' && method !== 'rk4') add('method', `must be "euler" or "rk4" (got ${JSON.stringify(model.method)})`);

  // Time.
  let start = 0;
  let stop: number | undefined;
  let dt = NaN;
  let unit: SdTimeUnit = 'hour';
  if (!isObj(model.time)) add('time', 'is required: { start, stop, dt, unit }');
  else {
    const t = model.time;
    unknownKeys(issues, 'time', t, ['start', 'stop', 'dt', 'unit']);
    if (t.start !== undefined && !fin(t.start)) add('time.start', `must be a finite number (got ${JSON.stringify(t.start)})`);
    else start = (t.start as number | undefined) ?? 0;
    if (!(fin(t.dt) && t.dt > 0)) add('time.dt', `must be a number more than 0 (got ${JSON.stringify(t.dt)})`);
    else dt = t.dt;
    if (t.stop !== undefined) {
      if (!fin(t.stop)) add('time.stop', `must be a finite number (got ${JSON.stringify(t.stop)})`);
      else if (t.stop <= start) add('time.stop', `must be after time.start (${start})`);
      else {
        stop = t.stop;
        const steps = fin(t.dt) && t.dt > 0 ? (stop - start) / t.dt : NaN;
        if (steps > 1e7) add('time.dt', `makes more than 10 000 000 steps from start to stop; use a larger step`);
        // A run takes whole steps: a stop between two would be rounded to the nearer one without a word.
        else if (Math.abs(steps - Math.round(steps)) > 1e-6) {
          const lo = Math.floor(steps);
          const near = (n: number) => Number((start + n * (t.dt as number)).toPrecision(12));
          add('time.stop', `must be time.start plus a whole number of steps of dt (${t.dt}): ${stop} is ${Number(steps.toFixed(3))} steps from ${start}; use ${lo >= 1 ? `${near(lo)} or ` : ''}${near(lo + 1)}, or a dt that divides it`);
        }
      }
    }
    if (t.unit !== undefined && !Object.hasOwn(SD_TIME_UNITS, t.unit as string)) add('time.unit', `must be one of ${Object.keys(SD_TIME_UNITS).join(', ')} (got ${JSON.stringify(t.unit)})`);
    else unit = (t.unit as SdTimeUnit | undefined) ?? 'hour';
  }

  // Names: one variable per name, across every section.
  const names: string[] = [];
  const kinds: SdKind[] = [];
  const index = new Map<string, number>();
  const lookups = new Map<string, { xs: Float64Array; ys: Float64Array }>();
  const seen = new Map<string, string>();
  for (const s of SECTIONS) {
    const sec = model[s];
    if (sec === undefined) continue;
    if (!isObj(sec)) {
      add(s, `must be an object of named entries (got ${Array.isArray(sec) ? 'a list' : typeof sec})`);
      continue;
    }
    for (const name of Object.keys(sec)) {
      const bad = badSdName(name);
      if (bad) {
        add(`${s}.${name}`, bad);
        continue;
      }
      const other = seen.get(name);
      if (other) {
        add(`${s}.${name}`, `"${name}" is also in ${other}: every name may be used once`);
        continue;
      }
      seen.set(name, s);
      const kind = KIND_OF[s];
      if (kind === 'lookup') {
        const tbl = lookupTable(sec[name], `lookups.${name}`, add);
        if (tbl) lookups.set(name, tbl);
        else lookups.set(name, { xs: new Float64Array([0]), ys: new Float64Array([0]) });
        continue;
      }
      index.set(name, names.length);
      names.push(name);
      kinds.push(kind);
    }
  }
  if (!names.some((_, i) => kinds[i] === 'stock')) add('stocks', 'a model needs at least one stock');

  // Constants and inputs.
  const fixed = new Float64Array(names.length);
  names.forEach((name, i) => {
    if (kinds[i] === 'constant') {
      const v = (model.constants as Record<string, unknown>)[name];
      const val = isObj(v) ? v.value : v;
      if (isObj(v)) unknownKeys(issues, `constants.${name}`, v, ['value', 'description', 'unit']);
      if (!fin(val)) add(`constants.${name}`, `must be a finite number, or { value } (got ${JSON.stringify(v)})`);
      else fixed[i] = val;
    } else if (kinds[i] === 'input') {
      const v = (model.inputs as Record<string, unknown>)[name];
      if (!fin(v)) add(`inputs.${name}`, `must be a finite number: its value until it is set (got ${JSON.stringify(v)})`);
      else fixed[i] = v;
    }
  });

  // Expressions.
  const hidden: SdHidden[] = [];
  const parse = (src: unknown, where: string): SdNode | null => {
    if (typeof src === 'number' && Number.isFinite(src)) return { type: 'number', value: src, pos: 1 };
    if (typeof src !== 'string') {
      add(where, `must be an expression (a string) or a number (got ${JSON.stringify(src)})`);
      return null;
    }
    try {
      const n = parseSdExpression(src);
      return checkNames(n, src, where) ? n : null;
    } catch (e) {
      if (e instanceof SdExpressionError) {
        add(where, `${e.message}: ${src}`);
        return null;
      }
      throw e;
    }
  };
  const checkNames = (n: SdNode, src: string, where: string): boolean => {
    const { names: used, calls } = sdNames(n);
    let ok = true;
    for (const u of used) {
      if (u.name === 'time' || u.name === 'dt' || index.has(u.name)) continue;
      ok = false;
      if (lookups.has(u.name)) add(where, `"${u.name}" is a lookup: call it with a value, ${u.name}(x), at column ${u.pos}: ${src}`);
      else if (Object.hasOwn(SD_FUNCTIONS, u.name)) add(where, `"${u.name}" is a function: give it its arguments, at column ${u.pos}: ${src}`);
      else {
        const all = [...index.keys(), ...lookups.keys(), 'time'];
        const near = all.find((x) => editDistance(x, u.name) <= 2);
        add(where, `unknown name "${u.name}"${near ? ` (did you mean "${near}"?)` : ''} at column ${u.pos}: ${src}`);
      }
    }
    for (const c of calls) {
      if (lookups.has(c.name)) {
        if (c.args !== 1) {
          ok = false;
          add(where, `the lookup ${c.name} takes one value, got ${c.args}, at column ${c.pos}: ${src}`);
        }
        continue;
      }
      const ar = SD_FUNCTIONS[c.name];
      if (!ar || !Object.hasOwn(SD_FUNCTIONS, c.name)) {
        ok = false;
        const near = [...Object.keys(SD_FUNCTIONS), ...lookups.keys()].find((x) => editDistance(x, c.name) <= 2);
        add(where, `unknown function "${c.name}"${near ? ` (did you mean "${near}"?)` : ''} at column ${c.pos}: ${src}`);
      } else if (c.args < ar[0] || c.args > ar[1]) {
        ok = false;
        add(where, `${c.name} takes ${ar[0] === ar[1] ? ar[0] : ar[1] === Infinity ? `${ar[0]} or more` : `${ar[0]} or ${ar[1]}`} argument${ar[1] === 1 ? '' : 's'}, got ${c.args}, at column ${c.pos}: ${src}`);
      }
    }
    return ok;
  };
  const build = (n: SdNode | null, where: string, src: string): Fn => (n ? toFn(n, where, src, index, kinds, lookups, hidden) : () => NaN);
  const srcOf = (v: unknown) => (typeof v === 'number' ? String(v) : String(v));

  const eq: (Fn | null)[] = names.map(() => null);
  // Dependencies between flows and auxiliaries, for loops with no stock in them.
  const deps = new Map<number, { name: string; pos: number }[]>();
  names.forEach((name, i) => {
    if (kinds[i] !== 'flow' && kinds[i] !== 'auxiliary') return;
    const sec = kinds[i] === 'flow' ? 'flows' : 'auxiliaries';
    const raw = (model[sec] as Record<string, unknown>)[name];
    let src: unknown = raw;
    if (isObj(raw)) {
      unknownKeys(issues, `${sec}.${name}`, raw, ['equation', 'description', 'unit']);
      src = raw.equation;
    }
    const where = `${sec}.${name}${isObj(raw) ? '.equation' : ''}`;
    const n = parse(src, where);
    eq[i] = build(n, where, srcOf(src));
    if (n) deps.set(i, instantDeps(n));
  });

  // Stocks. At the start a stock's value is its initial value: those can loop too (through flows, auxiliaries or other stocks).
  const initDeps = new Map(deps);
  const stocks: SdInternal['stocks'] = [];
  names.forEach((name, i) => {
    if (kinds[i] !== 'stock') return;
    const where = `stocks.${name}`;
    const s = (model.stocks as Record<string, unknown>)[name];
    if (!isObj(s)) {
      add(where, `must be { initial, inflows, outflows } (got ${JSON.stringify(s)})`);
      return;
    }
    unknownKeys(issues, where, s, ['initial', 'inflows', 'outflows', 'description', 'unit']);
    if (s.initial === undefined) add(`${where}.initial`, 'is required: a number or an expression');
    const n = s.initial === undefined ? null : parse(s.initial, `${where}.initial`);
    if (n) initDeps.set(i, instantDeps(n));
    const flowsOf = (f: 'inflows' | 'outflows'): number[] => {
      const l = s[f];
      if (l === undefined) return [];
      if (!Array.isArray(l)) {
        add(`${where}.${f}`, 'must be a list of flow names');
        return [];
      }
      return l.flatMap((fl, j) => {
        const k = typeof fl === 'string' ? index.get(fl) : undefined;
        if (k === undefined || kinds[k] !== 'flow') {
          const near = typeof fl === 'string' ? names.find((x, q) => kinds[q] === 'flow' && editDistance(x, fl) <= 2) : undefined;
          add(`${where}.${f}[${j}]`, `${JSON.stringify(fl)} is not a flow${k !== undefined ? ` (it is ${article(kinds[k]!)})` : near ? ` (did you mean "${near}"?)` : ''}`);
          return [];
        }
        return [k];
      });
    };
    const inflows = flowsOf('inflows');
    const outflows = flowsOf('outflows');
    for (const f of inflows) if (outflows.includes(f)) add(where, `"${names[f]}" is both an inflow and an outflow`);
    stocks.push({ v: i, slot: stocks.length, inflows, outflows, initial: build(n, `${where}.initial`, srcOf(s.initial)), where });
  });

  // A loop of flows and auxiliaries with no stock or delay in it can't be worked out.
  const loop = findLoop(deps, names);
  if (loop) add(`${kinds[index.get(loop[0]!)!] === 'flow' ? 'flows' : 'auxiliaries'}.${loop[0]}`, `is worked out from itself with no stock or delay in between: ${loop.join(' → ')}`);
  else {
    const start = findLoop(initDeps, names);
    if (start) {
      // Name the loop from a stock in it: that is the value with nothing to start from.
      const k = start.findIndex((x) => kinds[index.get(x)!] === 'stock');
      const ring = k <= 0 ? start : [...start.slice(k, -1), ...start.slice(0, k), start[k]!];
      add(`stocks.${ring[0]}.initial`, `depends on itself when the model starts: ${ring.join(' → ')} (give a stock in the loop a number, or a value worked out from constants and inputs)`);
    }
  }

  if (issues.length) return null;
  return { spec: model as unknown as SdModelSpec, names, kinds, index, eq, stocks, hidden, fixed, start, stop, dt, unit, method: method as SdMethod };
}

function article(k: SdKind): string {
  return k === 'auxiliary' || k === 'input' ? `an ${k}` : `a ${k}`;
}

function lookupTable(v: unknown, where: string, add: (p: string, m: string) => void): { xs: Float64Array; ys: Float64Array } | null {
  let pts = v;
  if (isObj(v)) {
    for (const k of Object.keys(v)) if (k !== 'points' && k !== 'description') add(`${where}.${k}`, 'unknown field');
    pts = v.points;
  }
  if (!Array.isArray(pts) || pts.length < 1) {
    add(where, 'must be a list of [x, y] points, at least one');
    return null;
  }
  const xs = new Float64Array(pts.length);
  const ys = new Float64Array(pts.length);
  for (const [j, p] of pts.entries()) {
    if (!(Array.isArray(p) && p.length === 2 && fin(p[0]) && fin(p[1]))) {
      add(`${where}[${j}]`, `must be [x, y], two finite numbers (got ${JSON.stringify(p)})`);
      return null;
    }
    if (j > 0 && !(p[0] > xs[j - 1]!)) {
      add(`${where}[${j}]`, `x must rise from point to point (${p[0]} after ${xs[j - 1]})`);
      return null;
    }
    xs[j] = p[0];
    ys[j] = p[1];
  }
  return { xs, ys };
}

/** Read a lookup: straight lines between points, the end value past either end. */
export function readLookup(xs: Float64Array, ys: Float64Array, x: number): number {
  const n = xs.length;
  if (Number.isNaN(x)) return NaN;
  if (x <= xs[0]!) return ys[0]!;
  if (x >= xs[n - 1]!) return ys[n - 1]!;
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (xs[mid]! <= x) lo = mid;
    else hi = mid;
  }
  const x0 = xs[lo]!;
  const x1 = xs[hi]!;
  return ys[lo]! + ((ys[hi]! - ys[lo]!) * (x - x0)) / (x1 - x0);
}

/** Names an expression needs worked out first, now: not inside delay1 or smooth's input (their output is a stock). */
function instantDeps(n: SdNode, out: { name: string; pos: number }[] = []): { name: string; pos: number }[] {
  switch (n.type) {
    case 'name':
      out.push({ name: n.name, pos: n.pos });
      break;
    case 'unary':
      instantDeps(n.arg, out);
      break;
    case 'binary':
      instantDeps(n.left, out);
      instantDeps(n.right, out);
      break;
    case 'if':
      instantDeps(n.cond, out);
      instantDeps(n.then, out);
      instantDeps(n.else, out);
      break;
    case 'call':
      // delay1(input, time, initial): the output reads the hidden stock and the delay time; smooth's output is its stock alone.
      if (n.name === 'delay1') instantDeps(n.args[1]!, out);
      else if (n.name !== 'smooth') for (const a of n.args) instantDeps(a, out);
      break;
  }
  return out;
}

function findLoop(deps: Map<number, { name: string }[]>, names: string[]): string[] | null {
  const state = new Map<number, 1 | 2>();
  const stack: number[] = [];
  const byName = new Map(names.map((n, i) => [n, i]));
  const visit = (i: number): string[] | null => {
    if (state.get(i) === 2) return null;
    if (state.get(i) === 1) return [...stack.slice(stack.indexOf(i)), i].map((j) => names[j]!);
    state.set(i, 1);
    stack.push(i);
    for (const d of deps.get(i) ?? []) {
      const j = byName.get(d.name);
      if (j === undefined || !deps.has(j)) continue;
      const l = visit(j);
      if (l) return l;
    }
    stack.pop();
    state.set(i, 2);
    return null;
  };
  for (const i of deps.keys()) {
    const l = visit(i);
    if (l) return l;
  }
  return null;
}

/** Compile a parsed expression to a closure. */
function toFn(n: SdNode, where: string, src: string, index: Map<string, number>, kinds: SdKind[], lookups: Map<string, { xs: Float64Array; ys: Float64Array }>, hidden: SdHidden[]): Fn {
  const at = (pos: number) => `${where} (column ${pos}: ${src})`;
  // Hidden stocks of delay1 and smooth come after the model's own stocks.
  const nStocks = kinds.filter((k) => k === 'stock').length;
  const go = (n: SdNode): Fn => {
    switch (n.type) {
      case 'number': {
        const v = n.value;
        return () => v;
      }
      case 'name': {
        if (n.name === 'time') return (c) => c.t;
        if (n.name === 'dt') return (c) => c.dt;
        const i = index.get(n.name)!;
        return (c) => c.get(i);
      }
      case 'unary': {
        const a = go(n.arg);
        if (n.op === '-') return (c) => -a(c);
        if (n.op === '+') return a;
        return (c) => (a(c) === 0 ? 1 : 0);
      }
      case 'binary': {
        const a = go(n.left);
        const b = go(n.right);
        switch (n.op) {
          case '+':
            return (c) => a(c) + b(c);
          case '-':
            return (c) => a(c) - b(c);
          case '*':
            return (c) => a(c) * b(c);
          case '/':
            return (c) => a(c) / b(c);
          case '^':
            return (c) => a(c) ** b(c);
          case '<':
            return (c) => (a(c) < b(c) ? 1 : 0);
          case '<=':
            return (c) => (a(c) <= b(c) ? 1 : 0);
          case '>':
            return (c) => (a(c) > b(c) ? 1 : 0);
          case '>=':
            return (c) => (a(c) >= b(c) ? 1 : 0);
          case '==':
            return (c) => (a(c) === b(c) ? 1 : 0);
          case '!=':
            return (c) => (a(c) !== b(c) ? 1 : 0);
          // Both sides are always worked out, so a delay inside either keeps its state.
          case 'and':
            return (c) => {
              const x = a(c) !== 0;
              const y = b(c) !== 0;
              return x && y ? 1 : 0;
            };
          case 'or':
            return (c) => {
              const x = a(c) !== 0;
              const y = b(c) !== 0;
              return x || y ? 1 : 0;
            };
        }
        throw new Error(`unknown operator ${(n as { op: string }).op}`);
      }
      case 'if': {
        const p = go(n.cond);
        const a = go(n.then);
        const b = go(n.else);
        return (c) => (p(c) !== 0 ? a(c) : b(c));
      }
      case 'call': {
        const args = n.args.map(go);
        const lk = lookups.get(n.name);
        if (lk) {
          const x = args[0]!;
          return (c) => readLookup(lk.xs, lk.ys, x(c));
        }
        const [a, b, d] = args as [Fn, Fn | undefined, Fn | undefined];
        switch (n.name) {
          case 'min':
            return args.length === 1 ? a : (c) => args.reduce((m, f) => Math.min(m, f(c)), Infinity);
          case 'max':
            return args.length === 1 ? a : (c) => args.reduce((m, f) => Math.max(m, f(c)), -Infinity);
          case 'abs':
            return (c) => Math.abs(a(c));
          case 'exp':
            return (c) => Math.exp(a(c));
          case 'ln':
            return (c) => {
              const x = a(c);
              if (!(x > 0)) throw new SdRuntimeError(`${at(n.pos)}: ln of ${x} (it needs a number more than 0) at time ${c.t}`);
              return Math.log(x);
            };
          case 'sqrt':
            return (c) => {
              const x = a(c);
              if (x < 0) throw new SdRuntimeError(`${at(n.pos)}: sqrt of ${x} (it needs 0 or more) at time ${c.t}`);
              return Math.sqrt(x);
            };
          case 'floor':
            return (c) => Math.floor(a(c));
          case 'ceil':
            return (c) => Math.ceil(a(c));
          case 'pulse':
            // pulse(start, width[, every]): 1 from start for width, then again every `every`.
            return (c) => {
              const s = a(c);
              const w = b!(c);
              if (!(w > 0)) throw new SdRuntimeError(`${at(n.pos)}: pulse width must be more than 0 (got ${w})`);
              if (c.t < s) return 0;
              if (!d) return c.t < s + w ? 1 : 0;
              const e = d(c);
              if (!(e > 0)) throw new SdRuntimeError(`${at(n.pos)}: pulse interval must be more than 0 (got ${e})`);
              const into = c.t - s - Math.floor((c.t - s) / e + 1e-9) * e;
              return into < w - 1e-9 ? 1 : 0;
            };
          case 'step':
            // step(height, at)
            return (c) => (c.t >= b!(c) ? a(c) : 0);
          case 'ramp':
            // ramp(slope, start[, end])
            return (c) => {
              const s = b!(c);
              const t = d ? Math.min(c.t, d(c)) : c.t;
              return t > s ? a(c) * (t - s) : 0;
            };
          case 'delay1':
          case 'smooth': {
            const slot = nStocks + hidden.length;
            const kind = n.name;
            const x = a;
            const T = b!;
            const init = d;
            const time = (c: SdContext) => {
              const v = T(c);
              if (!(v > 0)) throw new SdRuntimeError(`${at(n.pos)}: the ${kind === 'delay1' ? 'delay' : 'smoothing'} time must be more than 0 (got ${v}) at time ${c.t}`);
              return v;
            };
            hidden.push({
              where: at(n.pos),
              kind,
              // delay1 holds what is in transit (input × time); smooth holds the smoothed value itself.
              deriv: kind === 'delay1' ? (c) => x(c) - c.stockValue(slot) / time(c) : (c) => (x(c) - c.stockValue(slot)) / time(c),
              initial: kind === 'delay1' ? (c) => (init ? init(c) : x(c)) * time(c) : (c) => (init ? init(c) : x(c)),
            });
            return kind === 'delay1' ? (c) => c.stockValue(slot) / time(c) : (c) => c.stockValue(slot);
          }
        }
        throw new Error(`unknown function ${n.name}`);
      }
    }
  };
  return go(n);
}
