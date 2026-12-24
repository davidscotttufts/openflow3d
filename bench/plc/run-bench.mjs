#!/usr/bin/env node
// Soft-PLC bench: points openflow3d's Modbus TCP bridge at a soft PLC running
// bench/plc/conveyor.st and runs a short checklist, printing PASS, FAIL or
// SKIP per step and then a JSON summary. See bench/plc/README.md.
//
//   npm run build
//   node bench/plc/run-bench.mjs                              # 127.0.0.1:502, reads only
//   node bench/plc/run-bench.mjs --port 1502 --allow-writes   # also run, fault and reset the belt
//
// Safety:
// - It reads only, unless --allow-writes is given. Without it nothing but
//   read requests (function codes 1 to 4) is ever sent.
// - The host is 127.0.0.1 unless --host says otherwise; it never picks
//   another. Writes to a host that is not this machine also need
//   --allow-remote-writes (a soft PLC in a VM on the bench). Never point it
//   at a PLC that runs real equipment.
// - The bridge itself (ModbusPoller) is read-only whatever the flags say;
//   the writes go through openflow3d's small test client (ModbusClient, made
//   with allowWrite only when the flags allow it).
//
// No dependency beyond openflow3d's own build (dist/). The checklist is
// `runBench(lib, options, io)`, so test/plc-bench.test.ts runs it against the
// in-process simulated PLC with the library from src/.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const here = dirname(fileURLToPath(import.meta.url));

/** Coils conveyor.st reads as commands (written only with --allow-writes). */
export const COMMAND_COILS = Object.freeze({ run: 0, stop: 1, simFault: 3, faultReset: 4 });
/** The tags of the bench's bridge map, and the scenario track they are about. */
export const TAGS = Object.freeze({ state: 'BENCH.CV1.STATE', eye: 'BENCH.CV1.PE1', count: 'BENCH.CNT.OUT' });
export const TRACK = 'cv1';
export const FAULT_TEXT = 'Motor overload (simulated)';

const readJson = (f) => JSON.parse(readFileSync(f, 'utf8'));
/** The bench's map files, as parsed JSON. */
export function benchFiles(dir = here) {
  return {
    bridgeMap: readJson(join(dir, 'conveyor-modbus.json')),
    controllerMap: readJson(join(dir, 'conveyor-map.json')),
    scenario: readJson(join(dir, 'conveyor-scenario.json')),
  };
}

/** True for this machine: 127.0.0.0/8, ::1 and "localhost". */
export function isLoopback(host) {
  const h = String(host).trim().toLowerCase().replace(/^\[|\]$/g, '');
  return h === 'localhost' || h === '::1' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h) || /^::ffff:127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h);
}

const USAGE = `usage: node bench/plc/run-bench.mjs [--host 127.0.0.1] [--port 502] [--unit 1] [--timeout 5] [--watch 3]
                                  [--allow-writes [--allow-remote-writes]] [--skip-lost] [--json]`;

/** Command-line flags to options. Throws with the usage on anything it does not know. */
export function parseBenchArgs(argv) {
  let v;
  try {
    ({ values: v } = parseArgs({
      args: argv,
      options: {
        host: { type: 'string', default: '127.0.0.1' },
        port: { type: 'string', default: '502' },
        unit: { type: 'string', default: '1' },
        timeout: { type: 'string', default: '5' },
        watch: { type: 'string', default: '3' },
        'allow-writes': { type: 'boolean', default: false },
        'allow-remote-writes': { type: 'boolean', default: false },
        'skip-lost': { type: 'boolean', default: false },
        json: { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
      },
      strict: true,
      allowPositionals: false,
    }));
  } catch (e) {
    throw new Error(`${e.message}\n${USAGE}`);
  }
  const int = (name, lo, hi) => {
    const n = Number(v[name]);
    if (!Number.isInteger(n) || n < lo || n > hi) throw new Error(`--${name} must be a whole number from ${lo} to ${hi}, got ${v[name]}\n${USAGE}`);
    return n;
  };
  const secs = (name, lo, hi) => {
    const n = Number(v[name]);
    if (!Number.isFinite(n) || n < lo || n > hi) throw new Error(`--${name} must be seconds from ${lo} to ${hi}, got ${v[name]}\n${USAGE}`);
    return n;
  };
  const host = String(v.host).trim();
  if (!host || host.length > 253) throw new Error(`--host must be a host name or address\n${USAGE}`);
  return {
    host,
    port: int('port', 1, 65535),
    unit: int('unit', 0, 255),
    timeout: secs('timeout', 0.5, 60),
    watch: secs('watch', 0, 60),
    allowWrites: v['allow-writes'] === true,
    allowRemoteWrites: v['allow-remote-writes'] === true,
    skipLost: v['skip-lost'] === true,
    json: v.json === true,
    help: v.help === true,
  };
}

/** Why writes are refused with these options, or null when they are allowed. */
export function writeRefusal(opts) {
  if (opts.allowWrites !== true) return 'writes refused: pass --allow-writes to run this step (nothing was sent)';
  if (!isLoopback(opts.host) && opts.allowRemoteWrites !== true) return `writes refused: ${opts.host} is not this machine; add --allow-remote-writes only for a soft PLC on the bench, never one that runs equipment (nothing was sent)`;
  return null;
}

/**
 * A coil writer for the bench's command coils. Refuses (rejects, sending
 * nothing) unless `writeRefusal(opts)` is null; only then is a client made
 * with allowWrite.
 */
export function makeWriter(lib, opts) {
  const why = writeRefusal(opts);
  if (why) {
    const refuse = () => Promise.reject(new Error(why));
    return { allowed: false, connect: refuse, writeCoil: refuse, pulse: refuse, close() {} };
  }
  const client = new lib.ModbusClient({ host: opts.host, port: opts.port, unit: opts.unit, timeout: Math.min(opts.timeout, 10), allowWrite: true });
  const allowedCoils = new Set(Object.values(COMMAND_COILS));
  const writeCoil = (address, on) => {
    if (!allowedCoils.has(address)) return Promise.reject(new Error(`coil ${address} is not one of the bench's command coils (${[...allowedCoils].join(', ')}); nothing was sent`));
    return client.writeCoil(address, on);
  };
  return {
    allowed: true,
    connect: () => client.connect(),
    writeCoil,
    async pulse(address, ms = 300) {
      await writeCoil(address, true);
      await sleep(ms);
      await writeCoil(address, false);
    },
    close: () => client.close(),
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(cond, ms) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) return false;
    await sleep(10);
  }
  return true;
}

/**
 * The checklist. `lib` holds ModbusPoller, ModbusClient, LiveConveyor,
 * Simulation, buildScenario and failures (from dist/ or src/). `opts` is what
 * parseBenchArgs gives. `io.log(line)` prints; `io.prompt(text)` asks the
 * person at the bench to do something and resolves when they have (none: the
 * lost-connection steps are skipped). Resolves with the summary; never throws
 * for a PLC that misbehaves (that is a FAIL).
 */
export async function runBench(lib, opts, io = {}) {
  const log = io.log ?? ((l) => console.log(l));
  const files = io.files ?? benchFiles();
  const steps = [];
  const step = (name, status, detail) => {
    steps.push({ name, status, detail });
    log(`${status.padEnd(4)} ${name}: ${detail}`);
  };
  const timeoutMs = opts.timeout * 1000;
  if (!isLoopback(opts.host)) log(`note: ${opts.host} is not this machine. Reads only${opts.allowRemoteWrites && opts.allowWrites ? ', and writes to the bench coils as asked' : ''}.`);

  // The model: the bench scenario, followed by a LiveConveyor in mirror mode.
  const sim = new lib.Simulation({ seed: files.scenario.seed ?? 1 });
  lib.buildScenario(sim, files.scenario);
  const live = new lib.LiveConveyor(sim, { id: 'bench', mode: 'mirror', map: files.controllerMap });
  const track = sim.node(TRACK);
  const fails = lib.failures(sim);
  const states = files.controllerMap.tags[TAGS.state].states;

  // What the bridge sent, newest per tag, and its status changes.
  const last = new Map();
  let received = 0;
  const statuses = [];
  const bridgeMap = structuredClone(files.bridgeMap);
  for (const p of bridgeMap.points) {
    if (p.modbus) p.modbus.unit = opts.unit;
    if (p.reason?.modbus) p.reason.modbus.unit = opts.unit;
  }
  const poller = new lib.ModbusPoller(bridgeMap, {
    live,
    host: opts.host,
    port: opts.port,
    onMessage: (m) => {
      received++;
      if (m.tag) last.set(m.tag, { ...m, n: received });
    },
    onStatus: (s, detail) => statuses.push({ s, detail, at: Date.now() }),
  });

  const plantState = () => {
    const m = last.get(TAGS.state);
    return m ? (states[String(m.state)] ?? `unknown code ${m.state}`) : undefined;
  };
  const modelAgrees = () => {
    const s = plantState();
    const eq = live.equipment.find((e) => e.target === TRACK);
    if (!s || !eq || eq.state !== s) return false;
    if (s === 'faulted') return fails.isDown(TRACK);
    if (s === 'stopped') return track.running === false && !fails.isDown(TRACK);
    if (s === 'running') return track.running === true && !fails.isDown(TRACK);
    return false;
  };
  const describe = () => {
    const st = last.get(TAGS.state);
    const eye = last.get(TAGS.eye);
    const cnt = last.get(TAGS.count);
    return `state ${plantState() ?? '?'} (${st?.state ?? '?'}), reason ${st?.reason === undefined ? 'none' : JSON.stringify(st.reason)}, photo-eye ${eye ? (eye.occupied ? 'blocked' : 'clear') : '?'}, count ${cnt?.value ?? '?'}`;
  };
  const problems = () => poller.problems.slice(-3).map((p) => (p.point ? `${p.point}: ` : '') + p.reason);

  let writer = null;
  try {
    // 1. Connect.
    poller.start();
    const opened = await Promise.race([poller.opened().then(() => true), sleep(timeoutMs).then(() => false)]);
    if (!opened) {
      step('connect', 'FAIL', `no Modbus TCP connection to ${opts.host}:${opts.port} within ${opts.timeout} s (${statuses.filter((x) => x.s === 'error' || x.s === 'closed').at(-1)?.detail ?? 'no answer'}). Is the runtime started, its Modbus server enabled on this port?`);
      for (const n of ['read', 'mirror', 'write', 'lost-connection', 'reconnect']) step(n, 'SKIP', 'no connection');
      return summary();
    }
    step('connect', 'PASS', `connected to ${opts.host}:${opts.port}, unit ${opts.unit}`);

    // 2. Read every point once (after a connection every value is sent).
    const all = Object.values(TAGS);
    const gotAll = await until(() => all.every((t) => last.has(t)), timeoutMs);
    const known = plantState() !== undefined && !String(plantState()).startsWith('unknown');
    if (gotAll && known) step('read', 'PASS', `${describe()}; ${poller.stats.requests} requests, ${poller.stats.exceptions} exceptions`);
    else {
      const missing = all.filter((t) => !last.has(t));
      step('read', 'FAIL', `${missing.length ? `no value for ${missing.join(', ')}` : `state code ${last.get(TAGS.state)?.state} is not in the map (0, 1, 3)`}${problems().length ? `; ${problems().join('; ')}` : ''}. Is conveyor.st running, and do its addresses match bench/plc/README.md?`);
    }

    // 3. Mirror: the model follows what the plant reports, and keeps following for --watch seconds.
    if (!gotAll) step('mirror', 'SKIP', 'nothing read');
    else {
      const before = received;
      const agreesNow = modelAgrees();
      await sleep(opts.watch * 1000);
      const agreesAfter = await until(modelAgrees, timeoutMs);
      const changes = received - before;
      if (agreesNow && agreesAfter) step('mirror', 'PASS', `the model's ${TRACK} is ${plantState()} as the plant reports; ${changes} change${changes === 1 ? '' : 's'} in ${opts.watch} s${plantState() === 'running' && changes === 0 ? ' (none: is the program scanning?)' : ''}`);
      else step('mirror', 'FAIL', `plant says ${plantState()}, model has ${live.equipment.find((e) => e.target === TRACK)?.state ?? 'nothing'} (track running ${track.running}, down ${fails.isDown(TRACK)})`);
    }

    // 4. Write, only when allowed: run, see cartons counted, fault, reset, stop.
    writer = makeWriter(lib, opts);
    if (!writer.allowed) step('write', 'SKIP', writeRefusal(opts));
    else if (!gotAll) step('write', 'SKIP', 'nothing read');
    else {
      const checks = [];
      const check = async (name, cond) => {
        const ok = await until(cond, timeoutMs);
        checks.push(`${name} ${ok ? 'ok' : 'FAILED'}`);
        return ok;
      };
      try {
        await writer.connect();
        await writer.writeCoil(COMMAND_COILS.stop, false);
        await writer.writeCoil(COMMAND_COILS.simFault, false);
        if (plantState() === 'faulted') {
          // a fault left from an earlier run
          await writer.pulse(COMMAND_COILS.faultReset);
          await until(() => plantState() !== 'faulted', timeoutMs);
        }
        await writer.pulse(COMMAND_COILS.run);
        await check('run', () => plantState() === 'running' && modelAgrees());
        const c0 = last.get(TAGS.count)?.value ?? 0;
        await check('count', () => (last.get(TAGS.count)?.value ?? c0) !== c0);
        await writer.writeCoil(COMMAND_COILS.simFault, true);
        await check('fault', () => plantState() === 'faulted' && live.equipment.find((e) => e.target === TRACK)?.reason === FAULT_TEXT && modelAgrees());
        await writer.writeCoil(COMMAND_COILS.simFault, false);
        await writer.pulse(COMMAND_COILS.faultReset);
        await check('fault-reset', () => plantState() === 'stopped' && modelAgrees());
        await writer.pulse(COMMAND_COILS.stop);
        await check('stop', () => plantState() === 'stopped' && modelAgrees());
        const ok = checks.every((c) => c.endsWith(' ok'));
        step('write', ok ? 'PASS' : 'FAIL', `${checks.join(', ')}; ${describe()}`);
      } catch (e) {
        step('write', 'FAIL', `${e.message}${checks.length ? ` (after ${checks.join(', ')})` : ''}`);
      } finally {
        writer.close();
      }
    }

    // 5. Lost connection, then reconnect: needs the person at the bench.
    if (opts.skipLost || typeof io.prompt !== 'function') {
      step('lost-connection', 'SKIP', opts.skipLost ? '--skip-lost' : 'needs someone at the bench (run it in a terminal)');
      step('reconnect', 'SKIP', 'lost-connection was skipped');
    } else {
      await io.prompt('Stop the soft PLC now (stop the runtime, or its container), then press Enter.');
      const t0 = Date.now();
      const timeouts0 = poller.stats.timeouts;
      const lost = await until(() => statuses.some((s) => s.at >= t0 && (s.s === 'closed' || s.s === 'error')) || poller.stats.timeouts > timeouts0, timeoutMs * 2);
      if (lost) step('lost-connection', 'PASS', `the bridge saw it: ${statuses.filter((s) => s.at >= t0).map((s) => s.s).join(', ') || `${poller.stats.timeouts - timeouts0} timeouts`}`);
      else step('lost-connection', 'FAIL', `the bridge did not notice within ${opts.timeout * 2} s (is it really stopped? its Modbus server may still answer)`);
      await io.prompt('Start the soft PLC again (and its program), then press Enter.');
      const t1 = Date.now();
      const n1 = received;
      const back = await until(() => statuses.some((s) => s.at >= t1 && s.s === 'open'), timeoutMs * 6);
      const resent = back && (await until(() => all.every((t) => (last.get(t)?.n ?? 0) > n1), timeoutMs));
      if (back && resent) step('reconnect', 'PASS', `connected again and every value sent again; ${describe()}`);
      else step('reconnect', 'FAIL', back ? 'connected again, but not every value was sent again' : `no connection again within ${opts.timeout * 6} s`);
    }
    return summary();
  } finally {
    await poller.stop();
  }

  function summary() {
    const s = {
      bench: 'openflow3d soft-PLC bench (bench/plc)',
      host: opts.host,
      port: opts.port,
      unit: opts.unit,
      writes: writeRefusal(opts) === null,
      passed: steps.every((x) => x.status !== 'FAIL'),
      steps,
      stats: { ...poller.stats },
      problems: problems(),
    };
    return s;
  }
}

/** The library from this checkout's build. */
async function loadBuiltLibrary() {
  const dist = join(here, '..', '..', 'dist');
  const load = (p) => import(pathToFileURL(join(dist, p)).href);
  try {
    const [core, live, node, emulate] = await Promise.all([load('core/index.js'), load('live/index.js'), load('live/node/index.js'), load('emulate/index.js')]);
    return { Simulation: core.Simulation, buildScenario: core.buildScenario, failures: core.failures, LiveConveyor: live.LiveConveyor, ModbusPoller: node.ModbusPoller, ModbusClient: emulate.ModbusClient };
  } catch (e) {
    throw new Error(`could not load openflow3d's build from ${dist} (run "npm run build" first): ${e.message}`);
  }
}

async function main() {
  let opts;
  try {
    opts = parseBenchArgs(process.argv.slice(2));
  } catch (e) {
    console.error(e.message);
    process.exit(2);
  }
  if (opts.help) {
    console.log(USAGE);
    return;
  }
  const lib = await loadBuiltLibrary();
  const rl = process.stdin.isTTY ? createInterface({ input: process.stdin, output: process.stdout }) : null;
  const prompt = rl ? (text) => new Promise((r) => rl.question(`\n>>> ${text} `, () => r())) : undefined;
  console.log(`openflow3d soft-PLC bench: ${opts.host}:${opts.port}, ${writeRefusal(opts) === null ? 'writes allowed to the bench coils' : 'reads only'}`);
  const s = await runBench(lib, opts, { prompt, log: (l) => console.log(l) });
  rl?.close();
  console.log(opts.json ? JSON.stringify(s) : JSON.stringify(s, null, 2));
  process.exitCode = s.passed ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(e.message);
    process.exit(2);
  });
}
