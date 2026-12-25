#!/usr/bin/env node
// Soft-PLC bench, emulator direction (virtual commissioning): openflow3d plays
// the plant of bench/plc/emulator-scenario.json as a Modbus TCP server, a soft
// PLC running bench/plc/controller.st connects to it as the controller, and
// this script runs a checklist on what the controller does, printing PASS,
// FAIL or SKIP per step and then a JSON summary. See bench/plc/README.md,
// "Emulator direction".
//
//   npm run build
//   node bench/plc/emulate-bench.mjs                  # serves 127.0.0.1:1502, waits for the controller
//   node bench/plc/controller.mjs                     # in another terminal: the JavaScript copy, if no soft PLC
//
// Safety:
// - It listens on 127.0.0.1 (this machine only) unless --listen says
//   otherwise, and another address also needs --allow-remote (for a soft PLC
//   in a container or VM on the bench); --allow limits which clients may
//   connect. Never put it on a plant's network.
// - The controller under test must drive only this emulator. Never run the
//   program on a PLC connected to equipment.
//
// The checklist is `runEmulateBench(lib, options, io)`, so
// test/plc-bench-emulate.test.ts runs it with the library from src/ against
// bench/plc/controller.mjs.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { PROGRAM } from './controller.mjs';
import { isLoopback } from './run-bench.mjs';

const here = dirname(fileURLToPath(import.meta.url));

/** The emulator map's command names (what controller.st writes) and the photo-eye's tag. */
export const COMMANDS = Object.freeze({ run: 'CV1.RUN', echo: 'PE1.ECHO', alarm: 'ALARM', divert: 'CV1.DIVERT', alarmCode: 'ALARM.CODE' });
export const EYE = 'BENCH.CV1.PE1';
export const TRACK = 'cv1';
/** The motor fault the checklist injects, and how long it lasts. */
export const MOTOR_FAULT = Object.freeze({ type: 'motor', node: TRACK, reason: 7 });
export const FAULT_SECONDS = 3;
/** Where the jam is: under the photo-eye. */
export const JAM = Object.freeze({ type: 'jam', node: TRACK, position: 9 });

const readJson = (f) => JSON.parse(readFileSync(f, 'utf8'));
/** The emulator direction's files, as parsed JSON. */
export function emulatorFiles(dir = here) {
  return {
    map: readJson(join(dir, 'emulator-map.json')),
    tags: readJson(join(dir, 'emulator-tags.json')),
    scenario: readJson(join(dir, 'emulator-scenario.json')),
  };
}

const USAGE = `usage: node bench/plc/emulate-bench.mjs [--listen 127.0.0.1] [--port 1502] [--allow-remote] [--allow 127.0.0.1,...]
                                      [--lockstep | --speed 1] [--cycle 0.1] [--cycles 5] [--watch 30]
                                      [--wait 120] [--timeout 10] [--json]`;

/** Command-line flags to options. Throws with the usage on anything it does not know or allow. */
export function parseEmulateArgs(argv) {
  let v;
  try {
    ({ values: v } = parseArgs({
      args: argv,
      options: {
        listen: { type: 'string', default: '127.0.0.1' },
        port: { type: 'string', default: '1502' },
        'allow-remote': { type: 'boolean', default: false },
        allow: { type: 'string' },
        lockstep: { type: 'boolean', default: false },
        speed: { type: 'string' },
        cycle: { type: 'string', default: '0.1' },
        cycles: { type: 'string', default: '5' },
        watch: { type: 'string', default: '30' },
        wait: { type: 'string', default: '120' },
        timeout: { type: 'string', default: '10' },
        json: { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
      },
      strict: true,
      allowPositionals: false,
    }));
  } catch (e) {
    throw new Error(`${e.message}\n${USAGE}`);
  }
  const num = (name, lo, hi, whole = false) => {
    const n = Number(v[name]);
    if (!Number.isFinite(n) || n < lo || n > hi || (whole && !Number.isInteger(n))) throw new Error(`--${name} must be ${whole ? 'a whole number' : 'a number'} from ${lo} to ${hi}, got ${v[name]}\n${USAGE}`);
    return n;
  };
  const host = String(v.listen).trim();
  if (!host || host.length > 253) throw new Error(`--listen must be an address\n${USAGE}`);
  if (!isLoopback(host) && v['allow-remote'] !== true) throw new Error(`--listen ${host} is not this machine only: add --allow-remote (for a soft PLC in a container or VM on the bench, never on a plant's network), and --allow with its address\n${USAGE}`);
  if (v.lockstep && v.speed !== undefined) throw new Error(`--speed is for the real-time clock; with --lockstep the controller sets the pace\n${USAGE}`);
  const allow = v.allow === undefined ? undefined : v.allow.split(',').map((a) => a.trim()).filter(Boolean);
  if (allow && !allow.length) throw new Error(`--allow needs client addresses, separated by commas\n${USAGE}`);
  return {
    host,
    port: num('port', 0, 65535, true),
    allowRemote: v['allow-remote'] === true,
    allow,
    lockstep: v.lockstep === true,
    speed: v.speed === undefined ? 1 : num('speed', 0.1, 20),
    cycle: num('cycle', 0.02, 5),
    cycles: num('cycles', 1, 100, true),
    watch: num('watch', 10, 600),
    wait: num('wait', 0.5, 3600),
    timeout: num('timeout', 0.5, 600),
    json: v.json === true,
    help: v.help === true,
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const r2 = (x) => Math.round(x * 100) / 100;
const EPS = 1e-6;

/**
 * The checklist. `lib` holds Simulation, buildScenario, PlantEmulator and
 * ModbusEmulatorServer (from dist/ or src/). `opts` is what parseEmulateArgs
 * gives. `io.log(line)` prints; `io.onListening(port)` is called once the
 * server listens (the test starts its controller there). Resolves with the
 * summary; never throws for a controller that misbehaves (that is a FAIL).
 */
export async function runEmulateBench(lib, opts, io = {}) {
  const log = io.log ?? ((l) => console.log(l));
  const files = io.files ?? emulatorFiles();
  const steps = [];
  const step = (name, status, detail) => {
    steps.push({ name, status, detail });
    log(`${status.padEnd(4)} ${name}: ${detail}`);
  };
  const limit = r2(opts.cycles * opts.cycle);
  const cyclesText = `${opts.cycles} cycles of ${opts.cycle} s`;

  const sim = new lib.Simulation({ seed: files.scenario.seed ?? 1 });
  lib.buildScenario(sim, files.scenario);
  const plant = new lib.PlantEmulator(sim, { map: files.map, controllerMap: files.tags, clock: opts.lockstep ? 'lockstep' : 'realtime' });
  const server = new lib.ModbusEmulatorServer(plant, { host: opts.host, port: opts.port, ...(opts.allow ? { allow: opts.allow } : {}) });
  await server.listen();
  log(`emulator: Modbus TCP on ${opts.host}:${server.port}, ${opts.lockstep ? 'lockstep (the controller moves the clock with holding register 2)' : `real time${opts.speed !== 1 ? ` ×${opts.speed}` : ''}`}; waiting up to ${opts.wait} s for the controller`);
  io.onListening?.(server.port);

  // What the controller wrote, from the plant's command log (plant time).
  const cmdLog = plant.commandLog;
  const valueAt = (name, t) => {
    let v;
    for (const e of cmdLog) if (e.name === name && e.t <= t + EPS) v = e.value;
    return v;
  };
  /** Seconds from `from` until `name` had `value`, if by `to`; 0 if it already had it; null if not. */
  const reach = (name, value, from, to) => {
    if (valueAt(name, from) === value) return 0;
    const e = cmdLog.find((x) => x.name === name && x.value === value && x.t > from + EPS && x.t <= to + EPS);
    return e ? r2(e.t - from) : null;
  };
  const fmt = (x) => (x === null ? 'never' : `${x} s`);

  // Sampled every plant step, inside the simulation (so a lockstep run is the same every time): the photo-eye as
  // the controller can read it, the cartons that left cv1, and the jam's timeline (cleared 1 s after the controller
  // stops the belt for it, as someone at the line would).
  const eyeLog = [];
  const cartonLog = [{ t: 0, out: 0, reject: 0 }];
  let eyeNow;
  const jam = { id: null, injected: null, blocked: null, stopped: null, cleared: null };
  const count = (k) => sim.metrics.count(k);
  const cartonsAt = (t) => {
    let c = cartonLog[0];
    for (const x of cartonLog) if (x.t <= t + EPS) c = x;
    return c;
  };
  const probe = () => {
    const t = sim.time;
    const v = !!plant.sensor(EYE);
    if (v !== eyeNow) eyeLog.push({ t, v: (eyeNow = v) });
    const out = count('out.consumed');
    const reject = count('reject.consumed');
    const lastC = cartonLog.at(-1);
    if (out !== lastC.out || reject !== lastC.reject) cartonLog.push({ t, out, reject });
    if (jam.id !== null && jam.cleared === null) {
      // Blocked since: a carton already past the jam point when it began clears the eye first; the next one sticks.
      if (jam.stopped === null && !v) jam.blocked = null;
      else if (jam.blocked === null && v) jam.blocked = t;
      if (jam.blocked !== null && jam.stopped === null && plant.command(COMMANDS.run) === 0) jam.stopped = t;
      const giveUp = jam.blocked !== null && t >= jam.blocked + PROGRAM.jamTime + limit + 1 - EPS;
      if ((jam.stopped !== null && t >= jam.stopped + 1 - EPS) || giveUp || t >= jam.injected + 20) {
        plant.clear(jam.id);
        jam.cleared = t;
      }
    }
    sim.schedule(sim.dt, probe);
  };
  sim.schedule(sim.dt, probe);

  /** Wait until plant time `t`. Resolves "ok", or "stalled" when the plant did not move for --timeout s of wall time. */
  const plantUntil = async (t) => {
    let seen = sim.time;
    let since = Date.now();
    while (sim.time < t - EPS) {
      if (sim.time !== seen) {
        seen = sim.time;
        since = Date.now();
      } else if (Date.now() - since > opts.timeout * 1000) return 'stalled';
      await sleep(2);
    }
    return 'ok';
  };
  const stalledText = () => `the plant did not move for ${opts.timeout} s${opts.lockstep ? ': in lockstep the controller must write a number of steps to holding register 2 each scan' : ''}`;
  const skipRest = (why) => {
    for (const n of NAMES) if (!steps.some((s) => s.name === n)) step(n, 'SKIP', why);
  };
  /** Wait for plant time `t`; on a stall, fail `name`, skip the rest and return false. */
  const reached = async (t, name) => {
    if ((await plantUntil(t)) === 'ok') return true;
    step(name, 'FAIL', stalledText());
    skipRest('the plant stalled');
    return false;
  };

  // The timeline, in plant time: the faults are scheduled in the simulation. The plant has not moved yet (in
  // lockstep the controller moves it; in real time it starts once a controller connects).
  const t0 = 0;
  const startBy = t0 + PROGRAM.restartDelay + limit;
  const w0 = startBy;
  const w1 = w0 + opts.watch;
  const tF = w1;
  const tC = tF + FAULT_SECONDS;
  const restartBy = tC + PROGRAM.restartDelay + limit;
  const tInj = restartBy + 1;
  let faultId = null;
  sim.at(tF, () => (faultId = plant.inject(MOTOR_FAULT)));
  sim.at(tC, () => plant.clear(faultId));
  sim.at(tInj, () => {
    jam.id = plant.inject(JAM);
    jam.injected = sim.time;
  });

  try {
    // 1. A controller connects.
    const end = Date.now() + opts.wait * 1000;
    while (server.stats.connections === 0 && Date.now() < end) await sleep(10);
    if (server.stats.connections === 0) {
      step('connect', 'FAIL', `no controller connected to ${opts.host}:${server.port} within ${opts.wait} s${server.stats.refused ? ` (${server.stats.refused} refused by --allow)` : ''}. Is the soft PLC's Modbus master pointed at this address and port, and its program running?`);
      skipRest('no controller');
      return summary();
    }
    step('connect', 'PASS', `a controller connected (${server.stats.connections} connection${server.stats.connections === 1 ? '' : 's'})`);

    if (!opts.lockstep) plant.start(opts.speed);

    // 2. It starts the belt once the drive is fine, and sets the divert.
    if (!(await reached(startBy, 'start'))) return summary();
    {
      const run = reach(COMMANDS.run, 1, t0, startBy);
      const div = reach(COMMANDS.divert, PROGRAM.out, t0, startBy);
      if (run !== null && div !== null) step('start', 'PASS', `belt running ${run} s and divert set to "out" ${div} s after the plant started (limit ${r2(startBy - t0)} s: the program's ${PROGRAM.restartDelay} s start delay + ${cyclesText})`);
      else step('start', 'FAIL', `within ${r2(startBy - t0)} s: run ${run === null ? `never 1 (it is ${plant.command(COMMANDS.run)})` : 'ok'}, divert ${div === null ? `never ${PROGRAM.out} (it is ${plant.command(COMMANDS.divert)}; 0 holds every carton at the end)` : 'ok'}`);
    }

    // 3. Outputs follow inputs: each photo-eye change echoed on coil 1 within N scan cycles, for --watch seconds.
    if (!(await reached(w1, 'follow'))) return summary();
    {
      const edges = eyeLog.filter((e) => e.t > w0 + EPS && e.t <= w1 + EPS);
      let judged = 0;
      let short = 0;
      let worst = 0;
      const late = [];
      for (const e of edges) {
        const next = eyeLog[eyeLog.indexOf(e) + 1];
        if (next && next.t - e.t < opts.cycle - EPS) {
          short++; // shorter than one scan: a controller may rightly miss it
          continue;
        }
        judged++;
        const took = reach(COMMANDS.echo, e.v ? 1 : 0, e.t, e.t + limit);
        if (took === null) late.push(`${e.v ? 'blocked' : 'clear'} at ${r2(e.t)} s`);
        else worst = Math.max(worst, took);
      }
      const shortText = short ? `; ${short} change${short === 1 ? '' : 's'} shorter than one cycle not judged` : '';
      if (judged < 4) step('follow', 'FAIL', `only ${judged} photo-eye change${judged === 1 ? '' : 's'} in ${opts.watch} s (is the belt running?)${shortText}`);
      else if (late.length) step('follow', 'FAIL', `${late.length} of ${judged} photo-eye changes not echoed on coil 1 within ${limit} s (${cyclesText}): ${late.slice(0, 3).join(', ')}${late.length > 3 ? ', ...' : ''}${shortText}`);
      else step('follow', 'PASS', `${judged} photo-eye changes in ${opts.watch} s, each echoed on coil 1 within ${worst} s at most (limit ${limit} s, ${cyclesText})${shortText}`);
    }

    // 4. The divert: every 5th carton to reject, up to the end of the watch.
    {
      const c = cartonsAt(w1);
      const total = c.out + c.reject;
      const expected = Math.floor(total / PROGRAM.rejectEvery);
      if (total < PROGRAM.rejectEvery) step('divert', 'FAIL', `only ${total} carton${total === 1 ? '' : 's'} left cv1; the divert cannot be judged`);
      else if (c.reject === expected) step('divert', 'PASS', `${total} cartons: ${c.out} to "out", ${c.reject} to "reject" (every ${PROGRAM.rejectEvery}th, as the program says)`);
      else step('divert', 'FAIL', `${total} cartons: ${c.reject} to "reject", expected ${expected} (every ${PROGRAM.rejectEvery}th)`);
    }

    // 5. A motor fault: the controller stops the belt and raises the alarm with the drive's code.
    if (!(await reached(tF + limit, 'fault-stop'))) return summary();
    {
      const run = reach(COMMANDS.run, 0, tF, tF + limit);
      const alarm = reach(COMMANDS.alarm, 1, tF, tF + limit);
      const code = reach(COMMANDS.alarmCode, MOTOR_FAULT.reason, tF, tF + limit);
      step('fault-stop', run !== null && alarm !== null && code !== null ? 'PASS' : 'FAIL', `belt stopped ${fmt(run)}, alarm on ${fmt(alarm)}, alarm code ${MOTOR_FAULT.reason} ${fmt(code)} after the drive reported faulted (code ${MOTOR_FAULT.reason}); limit ${limit} s (${cyclesText})`);
    }

    // 6. Recovery: the fault clears after FAULT_SECONDS; the controller restarts after its delay, not before.
    if (!(await reached(restartBy, 'fault-recovery'))) return summary();
    {
      const restartedEarly = cmdLog.some((e) => e.name === COMMANDS.run && e.value === 1 && e.t > tF + limit + EPS && e.t < tC + EPS);
      const run = reach(COMMANDS.run, 1, tC, restartBy);
      const alarm = reach(COMMANDS.alarm, 0, tC, restartBy);
      const code = reach(COMMANDS.alarmCode, 0, tC, restartBy);
      const ok = !restartedEarly && run !== null && alarm !== null && code !== null;
      step('fault-recovery', ok ? 'PASS' : 'FAIL', `${restartedEarly ? 'the belt was commanded on while the drive was faulted; ' : ''}after the fault cleared: belt running ${fmt(run)}, alarm off ${fmt(alarm)}, code 0 ${fmt(code)} (limit ${r2(restartBy - tC)} s: the program's ${PROGRAM.restartDelay} s delay + ${cyclesText})`);
    }

    // 7. A jam under the photo-eye: the controller stops the belt after its jam time.
    if (!(await reached(tInj + 10, 'jam-stop'))) return summary();
    if (jam.blocked === null) {
      step('jam-stop', 'FAIL', 'no carton reached the jam under the photo-eye within 10 s (is the belt running?)');
      skipRest('no jam');
      return summary();
    }
    const tJ = jam.blocked;
    const jamBy = tJ + PROGRAM.jamTime + limit;
    if (!(await reached(jamBy, 'jam-stop'))) return summary();
    const jamRun = reach(COMMANDS.run, 0, tJ, jamBy);
    {
      const alarm = reach(COMMANDS.alarm, 1, tJ, jamBy);
      const code = reach(COMMANDS.alarmCode, PROGRAM.jamCode, tJ, jamBy);
      step('jam-stop', jamRun !== null && alarm !== null && code !== null ? 'PASS' : 'FAIL', `photo-eye blocked by a jammed carton: belt stopped ${fmt(jamRun)}, alarm on ${fmt(alarm)}, alarm code ${PROGRAM.jamCode} ${fmt(code)} (limit ${r2(jamBy - tJ)} s: the program's ${PROGRAM.jamTime} s jam time + ${cyclesText})`);
    }

    // 8. Jam recovery: the jam is cleared 1 s after the stop; the controller retries after its delay and the belt keeps running.
    if (jamRun === null) {
      step('jam-recovery', 'SKIP', 'the belt never stopped for the jam');
      return summary();
    }
    const tS = tJ + jamRun;
    const retryBy = tS + PROGRAM.retryDelay + limit;
    if (!(await reached(retryBy, 'jam-recovery'))) return summary();
    {
      const run = reach(COMMANDS.run, 1, tS, retryBy);
      const alarm = reach(COMMANDS.alarm, 0, tS, retryBy);
      const tR = run === null ? retryBy : tS + run;
      const holdTo = tR + PROGRAM.jamTime + 1;
      if (!(await reached(holdTo, 'jam-recovery'))) return summary();
      const a = cartonsAt(tR);
      const b = cartonsAt(holdTo);
      const moved = b.out + b.reject - a.out - a.reject;
      const stoppedAgain = cmdLog.some((e) => e.name === COMMANDS.run && e.value === 0 && e.t > tR + EPS && e.t <= holdTo + EPS);
      const ok = run !== null && alarm !== null && !stoppedAgain && moved > 0;
      step('jam-recovery', ok ? 'PASS' : 'FAIL', `jam cleared ${jam.cleared === null ? 'never' : `${r2(jam.cleared - tS)} s after the stop`}; belt running again ${fmt(run)} and alarm off ${fmt(alarm)} after the stop (limit ${r2(retryBy - tS)} s: the program's ${PROGRAM.retryDelay} s retry + ${cyclesText}); ${stoppedAgain ? 'it stopped again' : `kept running ${r2(holdTo - tR)} s`}, ${moved} carton${moved === 1 ? '' : 's'} left cv1`);
    }
    return summary();
  } finally {
    plant.stop?.();
    await server.close();
  }

  function summary() {
    return {
      bench: 'openflow3d soft-PLC bench, emulator direction (bench/plc)',
      host: opts.host,
      port: server.port,
      clock: opts.lockstep ? 'lockstep' : `realtime x${opts.speed}`,
      cycle: opts.cycle,
      cycles: opts.cycles,
      limit,
      passed: steps.length === NAMES.length && steps.every((x) => x.status !== 'FAIL'),
      steps,
      modbus: { ...server.stats },
      plant: { seconds: r2(sim.time), steps: plant.stats.steps, commandChanges: plant.stats.commands },
      cartons: { out: count('out.consumed'), reject: count('reject.consumed') },
    };
  }
}

/** The checklist's steps, in order. */
export const NAMES = Object.freeze(['connect', 'start', 'follow', 'divert', 'fault-stop', 'fault-recovery', 'jam-stop', 'jam-recovery']);

/** The library from this checkout's build. */
async function loadBuiltLibrary() {
  const dist = join(here, '..', '..', 'dist');
  const load = (p) => import(pathToFileURL(join(dist, p)).href);
  try {
    const [core, emulate] = await Promise.all([load('core/index.js'), load('emulate/index.js')]);
    return { Simulation: core.Simulation, buildScenario: core.buildScenario, PlantEmulator: emulate.PlantEmulator, ModbusEmulatorServer: emulate.ModbusEmulatorServer };
  } catch (e) {
    throw new Error(`could not load openflow3d's build from ${dist} (run "npm run build" first): ${e.message}`);
  }
}

async function main() {
  let opts;
  try {
    opts = parseEmulateArgs(process.argv.slice(2));
  } catch (e) {
    console.error(e.message);
    process.exit(2);
  }
  if (opts.help) {
    console.log(USAGE);
    return;
  }
  const lib = await loadBuiltLibrary();
  if (!isLoopback(opts.host)) console.error(`warning: listening on ${opts.host}, not this machine only. This is a test tool: never put it on a plant's network.`);
  console.log('openflow3d soft-PLC bench, emulator direction: openflow3d plays the plant, the soft PLC is the controller');
  const s = await runEmulateBench(lib, opts, { log: (l) => console.log(l) });
  console.log(opts.json ? JSON.stringify(s) : JSON.stringify(s, null, 2));
  process.exitCode = s.passed ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(e.message);
    process.exit(2);
  });
}
