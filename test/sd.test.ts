// openflow3d/sd: the solver against analytic solutions (exponential growth and
// decay, logistic growth, a first-order delay, two stocks in a chain), the
// error order of Euler and RK4, the expression parser (precedence, errors with
// their column, names it refuses), model checks, lookups and time functions,
// determinism, CSV and the JSON Schema file.
import { describe, expect, it } from 'vitest';
import { SdExpressionError, SdModelError, SdRuntimeError, SdSolver, badSdName, compileSd, parseSdExpression, runSd, sdCsv, sdJsonSchema, validateSdModel, type SdModelSpec } from '../src/sd/index.js';

const mod = (m: string) => import(m) as Promise<any>;
const { readFileSync } = await mod('node:fs');
const read = (f: string) => JSON.parse(readFileSync(new URL(`../${f}`, import.meta.url), 'utf8'));

const model = (m: Partial<SdModelSpec> & Pick<SdModelSpec, 'stocks'>, dt = 0.1, stop = 10): SdModelSpec => ({ version: 1, time: { stop, dt }, ...m });
const last = (r: { series: Record<string, number[]> }, n: string) => r.series[n]!.at(-1)!;
const rel = (a: number, b: number) => Math.abs(a - b) / Math.abs(b);

describe('solver against analytic solutions', () => {
  const growth = model({ constants: { k: 0.3 }, stocks: { s: { initial: 2, inflows: ['g'] } }, flows: { g: 'k * s' } });
  const decay = model({ constants: { k: 0.4 }, stocks: { s: { initial: 50, outflows: ['d'] } }, flows: { d: 'k * s' } });

  it('exponential growth and decay: RK4 within 1e-6', () => {
    const g = runSd(growth);
    expect(g.times.at(-1)).toBeCloseTo(10, 12);
    expect(rel(last(g, 's'), 2 * Math.exp(3))).toBeLessThan(1e-6);
    g.times.forEach((t, i) => expect(rel(g.series.s![i]!, 2 * Math.exp(0.3 * t))).toBeLessThan(1e-6));
    const d = runSd(decay);
    expect(rel(last(d, 's'), 50 * Math.exp(-4))).toBeLessThan(1e-6);
  });

  it('Euler is first order and RK4 fourth: halving dt halves or sixteenths the error', () => {
    const err = (method: 'euler' | 'rk4', dt: number) => Math.abs(last(runSd(growth, { method, dt }), 's') - 2 * Math.exp(3));
    const e1 = err('euler', 0.1);
    const e2 = err('euler', 0.05);
    expect(e1 / e2).toBeGreaterThan(1.9);
    expect(e1 / e2).toBeLessThan(2.1);
    const r1 = err('rk4', 0.5);
    const r2 = err('rk4', 0.25);
    expect(r1 / r2).toBeGreaterThan(15);
    expect(r1 / r2).toBeLessThan(17);
    // Euler with the model's method in the file.
    expect(runSd({ ...growth, method: 'euler' }).method).toBe('euler');
    expect(last(runSd({ ...growth, method: 'euler' }), 's')).toBeCloseTo(2 * 1.03 ** 100, 9);
  });

  it('logistic growth', () => {
    const r = 0.5;
    const K = 1000;
    const P0 = 10;
    const m = model({ constants: { r, K }, stocks: { P: { initial: P0, inflows: ['births'] } }, flows: { births: 'r * P * (1 - P / K)' } }, 0.05, 20);
    const out = runSd(m);
    out.times.forEach((t, i) => expect(rel(out.series.P![i]!, K / (1 + ((K - P0) / P0) * Math.exp(-r * t)))).toBeLessThan(1e-6));
    expect(last(out, 'P')).toBeGreaterThan(990);
  });

  it('a first-order delay: delay1 and smooth of a constant from 0', () => {
    const D = 3;
    const m = model({ constants: { h: 40, D }, stocks: { x: { initial: 0 } }, auxiliaries: { late: 'delay1(h, D, 0)', smoothed: 'smooth(h, D, 0)' } }, 0.1, 12);
    const out = runSd(m);
    out.times.forEach((t, i) => {
      const want = 40 * (1 - Math.exp(-t / D));
      expect(Math.abs(out.series.late![i]! - want)).toBeLessThan(1e-6 * 40);
      expect(Math.abs(out.series.smoothed![i]! - want)).toBeLessThan(1e-6 * 40);
    });
    // Without an initial value it starts at its input: in balance.
    const bal = runSd(model({ constants: { h: 40 }, stocks: { x: { initial: 0 } }, auxiliaries: { late: 'delay1(h, 3)' } }));
    expect(bal.series.late!.every((v) => Math.abs(v - 40) < 1e-12)).toBe(true);
  });

  it('a delay in a feedback loop: what is ordered arrives later and stops the ordering', () => {
    // stock' = delay1(order, 2); order = (100 - stock - pipeline)/4 gives an analytic answer only roughly; check the balance instead.
    const m = model({ stocks: { stock: { initial: 0, inflows: ['arrive'] } }, flows: { arrive: 'delay1(order, 2, 0)' }, auxiliaries: { order: 'max(0, (100 - stock) / 4)' } }, 0.05, 60);
    const out = runSd(m);
    expect(last(out, 'stock')).toBeGreaterThan(99);
    expect(last(out, 'stock')).toBeLessThan(110);
  });

  it('two stocks in a chain: A → B → out', () => {
    const k = 0.7;
    const mm = 0.2;
    const m = model({ constants: { k, m: mm }, stocks: { A: { initial: 100, outflows: ['ab'] }, B: { initial: 0, inflows: ['ab'], outflows: ['out'] } }, flows: { ab: 'k * A', out: 'm * B' } }, 0.05, 15);
    const r = runSd(m);
    r.times.forEach((t, i) => {
      expect(Math.abs(r.series.A![i]! - 100 * Math.exp(-k * t))).toBeLessThan(1e-6 * 100);
      expect(Math.abs(r.series.B![i]! - ((k * 100) / (mm - k)) * (Math.exp(-k * t) - Math.exp(-mm * t)))).toBeLessThan(1e-6 * 100);
    });
  });
});

describe('expressions', () => {
  const value = (expr: string, extra: Partial<SdModelSpec> = {}) => {
    const s = new SdSolver(model({ constants: { a: 2, b: 3, c: 4 }, stocks: { s: { initial: 0 } }, auxiliaries: { v: expr }, ...extra }));
    return s.value('v');
  };

  it('precedence and associativity', () => {
    expect(value('1 + 2 * 3 ^ 2')).toBe(19);
    expect(value('-2 ^ 2')).toBe(-4);
    expect(value('2 ^ 3 ^ 2')).toBe(512);
    expect(value('2 ^ -1')).toBe(0.5);
    expect(value('(1 + 2) * 3')).toBe(9);
    expect(value('10 - 4 - 3')).toBe(3);
    expect(value('8 / 4 / 2')).toBe(1);
    expect(value('a + b * c')).toBe(14);
    expect(value('- - a')).toBe(2);
    expect(value('1 + 2 < 4')).toBe(1);
    expect(value('1 < 2 and 3 > 4 or 1')).toBe(1);
    expect(value('1 < 2 and (3 > 4 or 0)')).toBe(0);
    expect(value('not 0 and 0')).toBe(0);
    expect(value('not (0 and 0)')).toBe(1);
    expect(value('a = 2')).toBe(1);
    expect(value('a == 2')).toBe(1);
    expect(value('a <> 2')).toBe(0);
    expect(value('a != 3')).toBe(1);
    expect(value('if a > b then 5 else 6')).toBe(6);
    expect(value('if a < b then if c > 3 then 7 else 8 else 9')).toBe(7);
    expect(value('2 * (if a < b then 1 else 0)')).toBe(2);
    expect(value('1.5e2 + .5')).toBe(150.5);
  });

  it('functions', () => {
    expect(value('min(4, a, 9)')).toBe(2);
    expect(value('max(4, a, 9)')).toBe(9);
    expect(value('abs(-3)')).toBe(3);
    expect(value('exp(0) + ln(1)')).toBe(1);
    expect(value('sqrt(16) + floor(2.7) + ceil(2.1)')).toBe(9);
    expect(value('time + dt')).toBeCloseTo(0.1, 12);
  });

  it('pulse, step and ramp over time; lookups by straight lines', () => {
    const r = runSd(model({ stocks: { s: { initial: 0 } }, auxiliaries: { p: 'pulse(2, 1)', pt: 'pulse(1, 0.5, 3)', st: 'step(5, 4)', rp: 'ramp(2, 1, 3)', lk: 'curve(time)' }, lookups: { curve: [[0, 0], [2, 10], [4, 0]] } }, 0.5, 8));
    const at = (n: string, t: number) => r.series[n]![r.times.findIndex((x) => Math.abs(x - t) < 1e-9)]!;
    expect([1.5, 2, 2.5, 3].map((t) => at('p', t))).toEqual([0, 1, 1, 0]);
    expect([0.5, 1, 1.5, 4, 4.5, 7].map((t) => at('pt', t))).toEqual([0, 1, 0, 1, 0, 1]);
    expect([3.5, 4, 8].map((t) => at('st', t))).toEqual([0, 5, 5]);
    expect([1, 2, 3, 6].map((t) => at('rp', t))).toEqual([0, 2, 4, 4]);
    expect([0, 1, 2, 3, 4, 8].map((t) => at('lk', t))).toEqual([0, 5, 10, 5, 0, 0]);
    // Past the ends: the end values.
    expect(value('curve(-5) + curve(50)', { lookups: { curve: { points: [[0, 7], [1, 1]] } } })).toBe(8);
  });

  it('errors name the column', () => {
    const cases: [string, number, RegExp][] = [
      ['(1 + 2', 7, /expected "\)" to close the "\(" at column 1/],
      ['1 + * 2', 5, /unexpected "\*"/],
      ['1 + 2)', 6, /unexpected "\)" after a complete expression/],
      ['a < b < c', 7, /comparisons don't chain/],
      ['if a then 1', 12, /expected "else"/],
      ['if a 1 else 2', 6, /expected "then"/],
      ['1 $ 2', 3, /unexpected character "\$"/],
      ['2abc', 1, /"2a" is not a number/],
      ['', 1, /empty/],
      ['1 +', 4, /ends too soon/],
      ['min(1, )', 8, /unexpected "\)"/],
      ['1 + if a then 1 else 2', 5, /needs brackets/],
      ['a.b', 2, /unexpected character "\."/],
      ['x[0]', 2, /unexpected character "\["/],
      ["'s'", 1, /unexpected character "'"/],
    ];
    for (const [src, col, msg] of cases) {
      let err: unknown;
      try {
        parseSdExpression(src);
      } catch (e) {
        err = e;
      }
      expect(err, src).toBeInstanceOf(SdExpressionError);
      expect((err as SdExpressionError).column, src).toBe(col);
      expect((err as Error).message, src).toMatch(msg);
      expect((err as Error).message, src).toContain(`at column ${col}`);
    }
    expect(() => parseSdExpression('('.repeat(300) + '1' + ')'.repeat(300))).toThrow(/nested more than 200 deep/);
    expect(() => parseSdExpression('-'.repeat(300) + '1')).toThrow(/nested more than 200 deep/);
    expect(() => parseSdExpression('1+'.repeat(6000) + '1')).toThrow(/longer than 10000/);
  });

  it('refuses names that are not plain, or that reach JavaScript objects', () => {
    for (const n of ['__proto__', 'constructor', 'prototype', 'toString', 'if', 'time', 'dt', 'and', 'min', 'delay1', '1abc', 'a-b', 'a b', '', 'é']) expect(badSdName(n), n).not.toBeNull();
    for (const n of ['a', '_x', 'staff_2', 'Demand']) expect(badSdName(n), n).toBeNull();
    const issues = validateSdModel({ version: 1, time: { dt: 1 }, stocks: JSON.parse('{"__proto__": {"initial": 1}, "constructor": {"initial": 1}, "ok": {"initial": 1}}'), constants: { if: 1, min: 2 } });
    expect(issues.map((i) => i.path)).toEqual(['constants.if', 'constants.min', 'stocks.__proto__', 'stocks.constructor']);
    // In an expression they are unknown names, never JavaScript.
    for (const src of ['constructor', '__proto__', 'globalThis', 'process', 'this']) {
      const got = validateSdModel(model({ stocks: { s: { initial: 0 } }, auxiliaries: { v: src } }));
      expect(got[0]?.message, src).toMatch(new RegExp(`unknown name "${src}" at column 1`));
    }
    for (const src of ['eval(1)', 'Function(1)', 'require(1)', 'constructor(1)']) expect(validateSdModel(model({ stocks: { s: { initial: 0 } }, auxiliaries: { v: src } }))[0]?.message, src).toMatch(/unknown function/);
    expect(validateSdModel(model({ stocks: { s: { initial: 0 } }, auxiliaries: { v: 'constructor.constructor("return 1")()' } }))[0]?.message).toMatch(/unexpected character "\."/);
  });
});

describe('model checks', () => {
  it('lists every problem with where it is', () => {
    const issues = validateSdModel({
      version: 2,
      time: { start: 5, stop: 1, dt: -1, unit: 'year', stpo: 3 },
      method: 'rk5',
      constants: { k: 'x', j: { value: 1, unti: 'h' } },
      inputs: { q: null },
      stocks: { s: { initial: 'k +', inflows: ['g', 'k'], outflows: ['g'], inflow: [] }, t: { inflows: 'g' } },
      flows: { g: 'staf * 2', h: 'min()', i: 'curve' },
      auxiliaries: { a: 'b + 1', b: 'a * 2', c: 'nope(1)', d: 'abs(1, 2)', e: 'curve(1, 2)' },
      lookups: { curve: [[0, 0], [0, 1]], bad: [] },
      extra: 1,
    });
    const paths = issues.map((i) => i.path);
    for (const p of ['extra', 'version', 'method', 'time.stpo', 'time.dt', 'time.stop', 'time.unit', 'constants.k', 'constants.j.unti', 'inputs.q', 'stocks.s.initial', 'stocks.s.inflows[1]', 'stocks.s', 'stocks.s.inflow', 'stocks.t.initial', 'stocks.t.inflows', 'flows.g', 'flows.h', 'flows.i', 'auxiliaries.a', 'auxiliaries.c', 'auxiliaries.d', 'auxiliaries.e', 'lookups.curve[1]', 'lookups.bad']) expect(paths, p).toContain(p);
    const msg = (p: string) => issues.filter((i) => i.path === p).map((i) => i.message).join(' | ');
    expect(msg('stocks.s.inflows[1]')).toMatch(/"k" is not a flow \(it is a constant\)/);
    expect(msg('stocks.s')).toMatch(/"g" is both an inflow and an outflow/);
    expect(msg('stocks.s.inflow')).toMatch(/did you mean "inflows"/);
    expect(msg('auxiliaries.a')).toMatch(/a → b → a/);
    expect(msg('auxiliaries.c')).toMatch(/unknown function "nope"/);
    expect(msg('auxiliaries.d')).toMatch(/abs takes 1 argument, got 2/);
    expect(msg('flows.i')).toMatch(/"curve" is a lookup/);
    expect(msg('flows.h')).toMatch(/min takes 1 or more arguments, got 0/);
    expect(msg('lookups.curve[1]')).toMatch(/x must rise/);
    expect(validateSdModel(null)).toEqual([{ path: '(model)', message: 'a model must be an object, got null' }]);
    expect(validateSdModel({ version: 1, time: { dt: 1 } }).map((i) => i.message)).toContain('a model needs at least one stock');
    expect(() => compileSd({ version: 1, time: { dt: 1 }, stocks: { s: { initial: 'q' } } })).toThrow(SdModelError);
    expect(() => compileSd({ version: 1, time: { dt: 1 }, stocks: { s: { initial: 'q' } } })).toThrow(/stocks\.s\.initial: unknown name "q" .*at column 1/);
    // A suggestion for a near miss.
    expect(validateSdModel(model({ constants: { staff: 1 }, stocks: { s: { initial: 'staf' } } }))[0]!.message).toMatch(/did you mean "staff"/);
  });

  it('a delay breaks a loop; starting values are worked out in the order they need', () => {
    expect(validateSdModel(model({ stocks: { s: { initial: 0 } }, auxiliaries: { a: 'smooth(b, 2, 0)', b: 'a + 1' } }))).toEqual([]);
    // Initial values may use other stocks' and auxiliaries' starting values.
    const s = new SdSolver(model({ constants: { k: 3 }, stocks: { a: { initial: 'b * 2' }, b: { initial: 'want' } }, auxiliaries: { want: 'k + 1' } }));
    expect(s.values()).toMatchObject({ a: 8, b: 4, want: 4 });
    // Starting values that loop are refused when the model is checked, before it runs.
    expect(() => new SdSolver(model({ stocks: { a: { initial: 'b' }, b: { initial: 'a' } } }))).toThrow(/stocks\.a\.initial: depends on itself when the model starts: a → b → a/);
    expect(() => new SdSolver(model({ stocks: { s: { initial: 0 } }, auxiliaries: { a: 'delay1(a + 1, 2)' } }))).toThrow(SdRuntimeError);
  });

  it('runtime problems name the variable and column', () => {
    expect(() => runSd(model({ constants: { D: 0 }, stocks: { s: { initial: 0 } }, auxiliaries: { v: 'delay1(1, D, 0)' } }))).toThrow(/auxiliaries\.v \(column 1: delay1\(1, D, 0\)\): the delay time must be more than 0 \(got 0\)/);
    expect(() => runSd(model({ stocks: { s: { initial: 1, outflows: ['f'] } }, flows: { f: '2' }, auxiliaries: { v: 'ln(s)' } }))).toThrow(/auxiliaries\.v \(column 1: ln\(s\)\): ln of 0|ln of -/);
    // The flow that feeds it overflows first, and is named.
    expect(() => runSd(model({ stocks: { s: { initial: 1, inflows: ['f'] } }, flows: { f: 's ^ 10' } }))).toThrow(/flows\.f is Infinity at time 0\.\d+: a division by 0 or a value out of range/);
    // NaN or an infinity in an auxiliary, even one nothing else uses, is refused where it starts, not written into the results.
    expect(() => runSd(model({ stocks: { s: { initial: 1 } }, auxiliaries: { a: '0/0' } }))).toThrow(/auxiliaries\.a is NaN at time 0: a division by 0/);
    expect(() => runSd(model({ stocks: { s: { initial: 1 } }, auxiliaries: { a: '1/0' } }))).toThrow(/auxiliaries\.a is Infinity at time 0/);
    expect(() => runSd(model({ stocks: { s: { initial: 1 } }, auxiliaries: { a: 'step(exp(1000), 2)' } }))).toThrow(/auxiliaries\.a is Infinity at time 2/);
    expect(() => runSd(model({ stocks: { s: { initial: 0 } }, auxiliaries: { v: 'pulse(1, 0)' } }))).toThrow(/pulse width must be more than 0/);
  });

  it('solver and run options are checked', () => {
    const m = model({ stocks: { s: { initial: 0 } }, inputs: { u: 1 } });
    expect(() => new SdSolver(m, { dt: 0 })).toThrow(/dt must be a number more than 0/);
    expect(() => new SdSolver(m, { method: 'midpoint' as 'rk4' })).toThrow(/method must be "euler" or "rk4"/);
    expect(() => new SdSolver(m, { recordEvery: 1.5 })).toThrow(/recordEvery/);
    expect(() => new SdSolver(m, { stop: 3 } as object)).toThrow(/unknown option "stop"/);
    expect(() => new SdSolver(m, { inputs: { s: 1 } })).toThrow(/"s" is not an input of the model \(inputs: u\)/);
    expect(() => new SdSolver(m, { inputs: { u: Number.NaN } })).toThrow(/finite number/);
    expect(() => runSd({ ...m, time: { dt: 1 } })).toThrow(/no time\.stop; give until/);
    expect(runSd({ ...m, time: { dt: 1 } }, { until: 3 }).times).toEqual([0, 1, 2, 3]);
    expect(runSd(m, { recordEvery: 25 }).times).toEqual([0, 2.5, 5, 7.5, 10]);
    // A stop between two steps is refused, with the nearest stops that work; row times have no float noise.
    expect(validateSdModel({ ...m, time: { stop: 1, dt: 0.3 } })).toEqual([{ path: 'time.stop', message: 'must be time.start plus a whole number of steps of dt (0.3): 1 is 3.333 steps from 0; use 0.9 or 1.2, or a dt that divides it' }]);
    expect(validateSdModel({ ...m, time: { stop: 56, dt: 1 / 24 } })).toEqual([]);
    expect(runSd({ ...m, time: { stop: 0.9, dt: 0.3 } }).times).toEqual([0, 0.3, 0.6, 0.9]);
    expect(() => new SdSolver(m).value('nope')).toThrow(/no variable "nope"/);
  });
});

describe('inputs, results and determinism', () => {
  const m: SdModelSpec = {
    version: 1,
    name: 'Backlog',
    time: { start: 0, stop: 5, dt: 0.25, unit: 'day' },
    inputs: { orders: 100 },
    constants: { capacity: 80 },
    stocks: { backlog: { initial: 0, inflows: ['inflow'], outflows: ['shipped'] } },
    flows: { inflow: 'orders', shipped: 'min(capacity, backlog / 0.5)' },
  };

  it('inputs hold their value until set', () => {
    const s = new SdSolver(m);
    s.advanceTo(2);
    s.setInput('orders', 0);
    s.advanceTo(5);
    const r = s.result();
    expect(r.series.orders!.slice(0, 8).every((v) => v === 100)).toBe(true);
    expect(r.series.orders!.slice(8).every((v) => v === 0)).toBe(true);
    expect(r.series.backlog!.at(-1)!).toBeLessThan(r.series.backlog![8]!);
  });

  it('the same model gives the same numbers, bit for bit', () => {
    expect(runSd(m)).toEqual(runSd(m));
    expect(runSd(m, { method: 'euler' })).toEqual(runSd(m, { method: 'euler' }));
    // A compiled model gives the same as the file.
    expect(runSd(compileSd(m))).toEqual(runSd(m));
  });

  it('CSV: a time column and one per variable', () => {
    const r = runSd(m, { until: 0.5 });
    expect(sdCsv(r)).toBe(['time (day),capacity,orders,backlog,inflow,shipped', ...r.times.map((t, i) => [t, 80, 100, r.series.backlog![i], 100, r.series.shipped![i]].join(','))].join('\n') + '\n');
    expect(sdCsv(r, ['backlog']).split('\n')[0]).toBe('time (day),backlog');
    expect(() => sdCsv(r, ['nope'])).toThrow(/no variable "nope"/);
    expect(r.name).toBe('Backlog');
  });
});

describe('schema and example files', () => {
  it('schema/sd-v1.json is up to date (npm run scenarios)', () => {
    expect(read('schema/sd-v1.json')).toEqual(JSON.parse(JSON.stringify(sdJsonSchema)));
  });

  it('the checks know every field the schema names', () => {
    const props = sdJsonSchema.properties;
    const top = Object.fromEntries(Object.keys(props).map((k) => [k, undefined]));
    const all = { ...top, version: 1, time: { start: 0, stop: 1, dt: 1, unit: 'day' }, stocks: { s: { initial: 0, inflows: [], outflows: [], description: '', unit: '' } }, constants: { c: { value: 1, description: '', unit: '' } }, auxiliaries: { a: { equation: 'c', description: '', unit: '' } }, lookups: { l: { points: [[0, 0]], description: '' } } };
    expect(validateSdModel(all)).toEqual([]);
    expect(Object.keys(props.time.properties).sort()).toEqual(['dt', 'start', 'stop', 'unit']);
  });

  it('the example model checks and runs', () => {
    const ex = read('examples/sd/demand-and-hiring.sd.json');
    expect(validateSdModel(ex)).toEqual([]);
    const r = runSd(ex);
    expect(r.times.at(-1)).toBe(ex.time.stop);
    expect(r.series.staff!.at(-1)!).toBeGreaterThan(r.series.staff![0]!);
  });
});
