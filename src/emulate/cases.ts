// Test cases for a controller under test (docs/emulate.md): each case runs
// the plant for a while, injects faults at set times, and checks that the
// controller answered within a deadline (a motor stopped, an alarm coil set,
// a diverter switched) and that the plant delivered what it should. A runner
// gives each case a fresh plant and writes a pass/fail report, as JSON or as
// JUnit XML for CI. No Node modules here.
import type { EmulateFault, PlantEmulator } from './plant.js';
import { EMULATE_FAULT_TYPES } from './plant.js';

/** A fault at a time in a case: `at` seconds of plant time, for `duration` seconds (default to the end). */
export type EmulatorCaseFault = EmulateFault & { at: number; duration?: number };

/**
 * What the controller must do, or the plant must have done:
 * - `{ command, equals, within, after? }`: the command has the value `equals` at some time from when
 *   fault number `after` (default 0, the first) begins until `within` seconds later (if it already
 *   has it when the fault begins, that counts, with a response time of 0);
 * - `{ command, never }`: the command never has the value `never` during the case;
 * - `{ counter, atLeast?, atMost? }`: the counter (`ship.consumed`) at the end of the case.
 */
export type EmulatorExpectation =
  | { command: string; equals: number; within: number; after?: number }
  | { command: string; never: number }
  | { counter: string; atLeast?: number; atMost?: number };

export interface EmulatorTestCase {
  name: string;
  /** Seconds of plant time the case runs. */
  duration: number;
  /** The random seed for this case's run. Default the scenario's. */
  seed?: number;
  faults?: EmulatorCaseFault[];
  expect: EmulatorExpectation[];
}

/** A test file: `{ "version": 1, "name": "...", "cases": [ ... ] }`. */
export interface EmulatorTestFile {
  version: 1;
  name?: string;
  cases: EmulatorTestCase[];
}

export interface EmulatorExpectationResult {
  /** The expectation in words. */
  text: string;
  passed: boolean;
  /** What happened, in words. */
  detail: string;
  /** For `equals`: seconds from the fault to the response, when there was one. */
  responseTime?: number;
}

export interface EmulatorCaseResult {
  name: string;
  passed: boolean;
  /** Seconds of plant time run. */
  time: number;
  /** Seconds of wall time taken. */
  wall: number;
  expectations: EmulatorExpectationResult[];
  /** Why the case could not run to its end (a timeout, a fault that names nothing), when it could not. */
  error?: string;
}

export interface EmulatorTestReport {
  name: string;
  passed: number;
  failed: number;
  cases: EmulatorCaseResult[];
}

/** Limits on a test file. */
export const EMULATOR_TEST_LIMITS = {
  cases: 1000,
  faults: 1000,
  expectations: 1000,
  /** Seconds of plant time in one case: a day. */
  duration: 86400,
} as const;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isText = (v: unknown, max = 200): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;

/**
 * Check a test file. With a plant, also that the commands, counters and
 * faults it names are in it (faults are checked when injected otherwise).
 * Returns the problems as sentences naming the case and field; empty when
 * it is fine.
 */
export function validateEmulatorTests(input: unknown, plant?: PlantEmulator): string[] {
  const out: string[] = [];
  if (!isObj(input)) return ['a test file must be an object { version: 1, cases: [ ... ] }'];
  for (const k of Object.keys(input)) if (!['$schema', 'version', 'name', 'cases'].includes(k)) out.push(`unknown key "${k.slice(0, 50)}" (a test file takes version, name, cases)`);
  if (input.version !== 1) out.push(`version must be 1, got ${JSON.stringify(input.version)}`);
  if (input.name !== undefined && !isText(input.name, 500)) out.push('name must be text of 1 to 500 characters');
  if (!Array.isArray(input.cases) || !input.cases.length) {
    out.push('cases must be a non-empty list [ { name, duration, faults, expect } ]');
    return out;
  }
  if (input.cases.length > EMULATOR_TEST_LIMITS.cases) {
    out.push(`${input.cases.length} cases is more than the ${EMULATOR_TEST_LIMITS.cases} allowed`);
    return out;
  }
  const names = new Set<string>();
  const commands = plant ? new Set(plant.commandNames) : null;
  input.cases.forEach((c, i) => {
    if (!isObj(c)) {
      out.push(`cases[${i}] must be an object { name, duration, faults, expect }`);
      return;
    }
    const w = `cases[${i}]${isText(c.name, 500) ? ` (${c.name})` : ''}`;
    for (const k of Object.keys(c)) if (!['name', 'duration', 'seed', 'faults', 'expect'].includes(k)) out.push(`${w}: unknown key "${k.slice(0, 50)}" (a case takes name, duration, seed, faults, expect)`);
    if (!isText(c.name, 500)) out.push(`${w}.name must be text of 1 to 500 characters`);
    else if (names.has(c.name)) out.push(`${w}: another case is called "${c.name}"`);
    else names.add(c.name);
    if (!(isNum(c.duration) && c.duration > 0 && c.duration <= EMULATOR_TEST_LIMITS.duration)) out.push(`${w}.duration must be seconds above 0, at most ${EMULATOR_TEST_LIMITS.duration}`);
    if (c.seed !== undefined && !(Number.isInteger(c.seed) && (c.seed as number) >= 0 && (c.seed as number) <= 2 ** 32 - 1)) out.push(`${w}.seed must be a whole number from 0 to 4294967295`);
    const faults = c.faults ?? [];
    if (!Array.isArray(faults) || faults.length > EMULATOR_TEST_LIMITS.faults) out.push(`${w}.faults must be a list of at most ${EMULATOR_TEST_LIMITS.faults} faults`);
    else
      faults.forEach((f, j) => {
        const fw = `${w}.faults[${j}]`;
        if (!isObj(f)) {
          out.push(`${fw} must be an object { at, type, ... }`);
          return;
        }
        if (!(isNum(f.at) && f.at >= 0)) out.push(`${fw}.at must be the time it begins, seconds from the start, 0 or more`);
        else if (isNum(c.duration) && f.at >= c.duration) out.push(`${fw}.at (${f.at} s) is not before the end of the case (${c.duration} s)`);
        if (f.duration !== undefined && !(isNum(f.duration) && f.duration > 0)) out.push(`${fw}.duration must be seconds above 0`);
        if (!EMULATE_FAULT_TYPES.includes(f.type as EmulateFault['type'])) out.push(`${fw}.type must be one of ${EMULATE_FAULT_TYPES.join(', ')}, got ${JSON.stringify(f.type)}`);
        else if (plant) {
          const { at: _a, duration: _d, ...fault } = f;
          const bad = plant.checkFault(fault as unknown as EmulateFault);
          if (bad) out.push(`${fw}: ${bad}`);
        }
      });
    if (!Array.isArray(c.expect) || !c.expect.length || c.expect.length > EMULATOR_TEST_LIMITS.expectations) {
      out.push(`${w}.expect must be a list of 1 to ${EMULATOR_TEST_LIMITS.expectations} expectations`);
      return;
    }
    c.expect.forEach((e, j) => {
      const ew = `${w}.expect[${j}]`;
      if (!isObj(e)) {
        out.push(`${ew} must be an object { command, equals, within } or { counter, atLeast }`);
        return;
      }
      if (e.command !== undefined) {
        const keys = e.never !== undefined ? ['command', 'never'] : ['command', 'equals', 'within', 'after'];
        for (const k of Object.keys(e)) if (!keys.includes(k)) out.push(`${ew}: unknown key "${k.slice(0, 50)}" (it takes ${keys.join(', ')})`);
        if (!isText(e.command)) out.push(`${ew}.command must be a command's name`);
        else if (commands && !commands.has(e.command)) out.push(`${ew}: no command "${e.command}" in the map (commands: ${[...commands].join(', ') || 'none'})`);
        if (e.never !== undefined) {
          if (!isNum(e.never)) out.push(`${ew}.never must be a number (a value the command must never have)`);
          return;
        }
        if (!isNum(e.equals)) out.push(`${ew}.equals must be a number (1 or 0 for run, start, stopper and coils)`);
        if (!(isNum(e.within) && e.within >= 0)) out.push(`${ew}.within must be the deadline in seconds, 0 or more`);
        const n = Array.isArray(faults) ? faults.length : 0;
        if (e.after !== undefined && !(Number.isInteger(e.after) && (e.after as number) >= 0 && (e.after as number) < n)) out.push(`${ew}.after must be the number of a fault in this case, from 0${n ? ` to ${n - 1}` : ' (the case has none)'}`);
        else if (e.after === undefined && !n) out.push(`${ew}: a deadline is counted from a fault, and this case has none (or use never, or a counter)`);
      } else if (e.counter !== undefined) {
        for (const k of Object.keys(e)) if (!['counter', 'atLeast', 'atMost'].includes(k)) out.push(`${ew}: unknown key "${k.slice(0, 50)}" (it takes counter, atLeast, atMost)`);
        if (!isText(e.counter)) out.push(`${ew}.counter must be a counter name ("ship.consumed")`);
        if (e.atLeast === undefined && e.atMost === undefined) out.push(`${ew}: give atLeast, atMost or both`);
        for (const k of ['atLeast', 'atMost']) if (e[k] !== undefined && !isNum(e[k])) out.push(`${ew}.${k} must be a number`);
        if (isNum(e.atLeast) && isNum(e.atMost) && e.atLeast > e.atMost) out.push(`${ew}: atLeast (${e.atLeast}) is over atMost (${e.atMost}), so it can never pass`);
      } else out.push(`${ew}: give command (with equals and within, or never) or counter (with atLeast or atMost)`);
    });
  });
  return out;
}

/** Schedule a case's faults on a plant: each is injected at its time and cleared after its duration. */
export function scheduleFaults(plant: PlantEmulator, faults: readonly EmulatorCaseFault[]): void {
  for (const f of faults) {
    const { at, duration, ...fault } = f;
    plant.sim.at(at, () => {
      const id = plant.inject(fault as EmulateFault);
      if (duration !== undefined) plant.sim.schedule(duration, () => plant.clear(id));
    });
  }
}

const round = (x: number) => Math.round(x * 1000) / 1000;

/** Judge a case from a plant that has run it (its command log and counters). */
export function evaluateCase(c: EmulatorTestCase, plant: PlantEmulator, wall = 0, error?: string): EmulatorCaseResult {
  const log = plant.commandLog;
  const results: EmulatorExpectationResult[] = c.expect.map((e) => {
    if ('counter' in e) {
      const v = plant.sim.metrics.count(e.counter);
      const want = [e.atLeast !== undefined ? `at least ${e.atLeast}` : '', e.atMost !== undefined ? `at most ${e.atMost}` : ''].filter(Boolean).join(' and ');
      const passed = (e.atLeast === undefined || v >= e.atLeast) && (e.atMost === undefined || v <= e.atMost);
      return { text: `${e.counter} is ${want}`, passed, detail: `${e.counter} was ${v}` };
    }
    if ('never' in e) {
      const hit = log.find((x) => x.name === e.command && x.value === e.never);
      return { text: `${e.command} never ${e.never}`, passed: !hit, detail: hit ? `${e.command} was ${e.never} at ${round(hit.t)} s` : `${e.command} was never ${e.never}` };
    }
    const fault = (c.faults ?? [])[e.after ?? 0];
    const from = fault?.at ?? 0;
    const text = `${e.command} = ${e.equals} within ${e.within} s of fault ${e.after ?? 0}${fault ? ` (${fault.type} at ${fault.at} s)` : ''}`;
    // The value when the fault began, then each change until the deadline.
    let value: number | undefined;
    for (const x of log) {
      if (x.t > from + 1e-9) break;
      if (x.name === e.command) value = x.value;
    }
    if (value === e.equals) return { text, passed: true, detail: `${e.command} was already ${e.equals} when the fault began`, responseTime: 0 };
    const hit = log.find((x) => x.name === e.command && x.t > from + 1e-9 && x.t <= from + e.within + 1e-9 && x.value === e.equals);
    if (hit) return { text, passed: true, detail: `${e.command} became ${e.equals} at ${round(hit.t)} s, ${round(hit.t - from)} s after the fault`, responseTime: round(hit.t - from) };
    const late = log.find((x) => x.name === e.command && x.t > from + e.within + 1e-9 && x.value === e.equals);
    const ranOut = plant.sim.time < from + e.within - 1e-9;
    return {
      text,
      passed: false,
      detail: late
        ? `${e.command} became ${e.equals} only at ${round(late.t)} s, ${round(late.t - from)} s after the fault (deadline ${e.within} s)`
        : ranOut
          ? `the case ended at ${round(plant.sim.time)} s, before the deadline, and ${e.command} was not ${e.equals} by then`
          : `${e.command} did not become ${e.equals} within ${e.within} s (it was ${value ?? 'never set'}${value !== undefined ? ' when the fault began' : ''})`,
    };
  });
  return { name: c.name, passed: !error && results.every((r) => r.passed), time: round(plant.sim.time), wall: round(wall), expectations: results, ...(error ? { error } : {}) };
}

export interface EmulatorTestRunOptions {
  /** The test file (validateEmulatorTests). */
  tests: EmulatorTestFile;
  /**
   * Make the plant for case `index` (from 0): a fresh simulation of the scenario with the case's seed, and a
   * PlantEmulator on it with `until: tests.cases[index].duration`, `caseNumber: index + 1` and the `onEnd` given.
   */
  makePlant: (index: number, testCase: EmulatorTestCase, onEnd: () => void) => PlantEmulator;
  /** Called with each new plant, to serve it (swap the Modbus server's and MQTT link's `plant`). */
  serve?: (plant: PlantEmulator) => void;
  /** Realtime: run each case with the wall clock at this speed. Default: lockstep (the controller advances the clock). */
  realtime?: { speed: number };
  /** Seconds of wall time a case may take before it fails (a controller that stopped stepping). Default 120. */
  timeout?: number;
  /** Called after each case. */
  onCase?: (result: EmulatorCaseResult) => void;
}

/**
 * Run a test file against a controller: for each case a fresh plant is
 * made and served, its faults scheduled, and it is run to the case's end by
 * the controller's steps (lockstep) or the wall clock (realtime); then it is
 * judged. Resolves with the report once every case has run.
 */
export function runEmulatorTests(opts: EmulatorTestRunOptions): Promise<EmulatorTestReport> {
  const problems = validateEmulatorTests(opts?.tests);
  if (problems.length) return Promise.reject(new Error(`runEmulatorTests: the test file: ${problems.length === 1 ? problems[0] : `\n  ${problems.join('\n  ')}`}`));
  if (typeof opts.makePlant !== 'function') return Promise.reject(new TypeError('runEmulatorTests: makePlant must be a function'));
  const timeout = opts.timeout ?? 120;
  if (!(typeof timeout === 'number' && timeout > 0 && timeout <= 86400)) return Promise.reject(new Error('runEmulatorTests: timeout must be seconds above 0, at most 86400'));
  if (opts.realtime && !(typeof opts.realtime.speed === 'number' && opts.realtime.speed > 0 && opts.realtime.speed <= 1000)) return Promise.reject(new Error('runEmulatorTests: realtime.speed must be above 0, at most 1000'));
  const cases = opts.tests.cases;
  const report: EmulatorTestReport = { name: opts.tests.name ?? 'emulator tests', passed: 0, failed: 0, cases: [] };
  return new Promise((resolve, reject) => {
    let index = -1;
    let plant: PlantEmulator | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let started = 0;
    const finish = (error?: string) => {
      if (!plant) return;
      if (timer) clearTimeout(timer);
      timer = null;
      const p = plant;
      plant = null;
      p.stop();
      const c = cases[index]!;
      const r = evaluateCase(c, p, (Date.now() - started) / 1000, error);
      report.cases.push(r);
      if (r.passed) report.passed++;
      else report.failed++;
      try {
        opts.onCase?.(r);
      } catch {
        /* a reporter's error does not stop the run */
      }
      p.detach();
      next();
    };
    const next = () => {
      index++;
      if (index >= cases.length) {
        resolve(report);
        return;
      }
      const c = cases[index]!;
      let made: PlantEmulator;
      try {
        made = opts.makePlant(index, c, () => queueMicrotask(() => finish()));
        scheduleFaults(made, c.faults ?? []);
      } catch (e) {
        reject(e instanceof Error ? e : new Error(String(e)));
        return;
      }
      plant = made;
      started = Date.now();
      timer = setTimeout(() => finish(`timed out after ${timeout} s of wall time at ${round(made.sim.time)} of ${c.duration} s${opts.realtime ? '' : ' (did the controller stop writing the step register?)'}`), timeout * 1000);
      opts.serve?.(made);
      if (opts.realtime) made.start(opts.realtime.speed);
    };
    next();
  });
}

const xml = (s: string) =>
  s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[ch]!).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');

/** A report as JUnit XML, the format CI systems read: one testsuite, one testcase per case, a failure for each that failed. */
export function emulatorJunitXml(report: EmulatorTestReport): string {
  const total = report.cases.reduce((s, c) => s + c.wall, 0);
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<testsuites name="${xml(report.name)}" tests="${report.cases.length}" failures="${report.failed}" time="${total.toFixed(3)}">`,
    `  <testsuite name="${xml(report.name)}" tests="${report.cases.length}" failures="${report.failed}" errors="0" skipped="0" time="${total.toFixed(3)}">`,
  ];
  for (const c of report.cases) {
    lines.push(`    <testcase classname="${xml(report.name)}" name="${xml(c.name)}" time="${c.wall.toFixed(3)}">`);
    if (!c.passed) {
      const failed = c.expectations.filter((e) => !e.passed);
      const message = c.error ?? failed.map((e) => e.text).join('; ');
      lines.push(`      <failure message="${xml(message)}" type="ControllerResponse">${xml([c.error, ...failed.map((e) => `${e.text}: ${e.detail}`)].filter(Boolean).join('\n'))}</failure>`);
    }
    lines.push(`      <system-out>${xml(c.expectations.map((e) => `${e.passed ? 'pass' : 'FAIL'}  ${e.text}: ${e.detail}`).join('\n'))}</system-out>`);
    lines.push('    </testcase>');
  }
  lines.push('  </testsuite>', '</testsuites>');
  return `${lines.join('\n')}\n`;
}
