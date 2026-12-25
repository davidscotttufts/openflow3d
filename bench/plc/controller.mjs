#!/usr/bin/env node
// Soft-PLC bench, emulator direction: a small JavaScript copy of
// bench/plc/controller.st, the controller program, for CI and for trying
// bench/plc/emulate-bench.mjs with no soft PLC at hand. It is a Modbus master
// (openflow3d's ModbusClient) that reads the plant the emulator plays and
// writes the program's outputs, one scan at a time. See bench/plc/README.md,
// "Emulator direction".
//
//   npm run build
//   node bench/plc/emulate-bench.mjs &               # the emulator, 127.0.0.1:1502
//   node bench/plc/controller.mjs                    # this controller, real time
//   node bench/plc/emulate-bench.mjs --lockstep & node bench/plc/controller.mjs --lockstep
//
// `--ignore-faults` is the buggy version: it never looks at the drive's state,
// so it keeps the belt commanded on through a motor fault; the bench's
// fault-stop step fails.
//
// It only ever connects to 127.0.0.1 unless --host says otherwise, and it
// writes only the program's five outputs (and the step register in lockstep).
// Never point it at anything but the emulator.
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const here = dirname(fileURLToPath(import.meta.url));

/**
 * Addresses on the emulator, as bench/plc/emulator-map.json has them (Modbus
 * addresses from 0). controller.st reaches the same ones through the soft
 * PLC's Modbus master; the README has the table.
 */
export const IO = Object.freeze({
  eye: 0, // discrete input 0: the photo-eye at 9 m on cv1
  state: 0, // input register 0: the drive's state, 0 stopped, 1 running, 2 blocked, 3 faulted
  reason: 1, // input register 1: the drive's fault code (7 motor overload), 0 none
  run: 0, // coil 0: run the belt (1) or stop it (0)
  echo: 1, // coil 1: the photo-eye as the program saw it (a latency probe)
  alarm: 2, // coil 2: the alarm, on while faulted or jammed
  divert: 0, // holding 0: 1 on to "out", 2 to "reject"
  alarmCode: 1, // holding 1: 0 none, the drive's fault code, or 20 jam
  step: 2, // holding 2: lockstep only, steps for the emulator to move on (not written in real time: the emulator refuses it)
});

/** The program's timings and codes; controller.st has the same. */
export const PROGRAM = Object.freeze({
  restartDelay: 1, // s the drive must be free of a fault before the belt (re)starts
  jamTime: 3, // s the photo-eye blocked on a running belt that counts as a jam
  retryDelay: 5, // s after a jam stop before the belt tries again
  rejectEvery: 5, // every 5th carton goes to "reject"
  faulted: 3, // the drive's state code for faulted
  jamCode: 20, // the alarm code of a jam
  out: 1, // divert code: on to "out"
  reject: 2, // divert code: to "reject"
});

/**
 * The program's logic, one scan at a time, as controller.st has it. `scan({
 * eye, state, reason }, dt)` takes the inputs and the seconds since the last
 * scan (the timers' time base) and returns the outputs.
 */
export function createProgram({ ignoreFaults = false } = {}) {
  // Timers as IEC TON: elapsed time while IN, Q once it reaches PT, reset when IN drops.
  const ton = () => ({ et: 0, q: false });
  const run = (t, inp, pt, dt) => {
    t.et = inp ? Math.min(pt, t.et + dt) : 0;
    t.q = inp && t.et >= pt - 1e-9;
    return t.q;
  };
  const clearT = ton();
  const jamT = ton();
  const retryT = ton();
  let jammed = false;
  let runOut = false;
  let eyeWas = false;
  let count = 0;
  let divert = PROGRAM.out;
  return {
    scan({ eye, state, reason }, dt) {
      const faulted = !ignoreFaults && state === PROGRAM.faulted;
      // A jam: the eye blocked this long while the belt is meant to run and the drive is fine.
      if (run(jamT, runOut && !faulted && eye, PROGRAM.jamTime, dt)) jammed = true;
      // Retry after a jam stop: if it is still jammed, the eye stays blocked and it stops again.
      if (run(retryT, jammed, PROGRAM.retryDelay, dt)) jammed = false;
      // (Re)start once the drive has been free of a fault for a moment.
      run(clearT, !faulted, PROGRAM.restartDelay, dt);
      runOut = clearT.q && !jammed;
      // Every 5th carton to reject, decided as its front reaches the eye.
      if (eye && !eyeWas) {
        count = (count + 1) % 32767;
        divert = count % PROGRAM.rejectEvery === 0 ? PROGRAM.reject : PROGRAM.out;
      }
      eyeWas = eye;
      const alarmCode = faulted ? reason || 1 : jammed ? PROGRAM.jamCode : 0;
      return { run: runOut, echo: eye, alarm: faulted || jammed, divert, alarmCode };
    },
  };
}

/**
 * Run the program against the emulator until `stop()` is true. `client` is a
 * connected ModbusClient made with allowWrite. Each scan reads the inputs,
 * runs the logic, writes the outputs, and in lockstep moves the plant
 * `round(cycle / dt)` steps on in the same write; in real time it waits
 * `cycle` seconds between scans and leaves the step register alone.
 */
export async function runController({ client, cycle = 0.1, dt = 0.02, lockstep = false, ignoreFaults = false, stop = () => false }) {
  const program = createProgram({ ignoreFaults });
  const steps = lockstep ? Math.max(1, Math.round(cycle / dt)) : 0;
  const tick = lockstep ? steps * dt : cycle;
  let scans = 0;
  let last = Date.now();
  while (!stop()) {
    const [eye] = await client.readDiscreteInputs(IO.eye, 1);
    const [state, reason] = await client.readInputRegisters(IO.state, 2);
    const now = Date.now();
    const elapsed = lockstep || scans === 0 ? tick : (now - last) / 1000;
    last = now;
    const o = program.scan({ eye: eye === 1, state, reason }, elapsed);
    await client.writeCoils(IO.run, [o.run, o.echo, o.alarm]);
    // In real time the emulator refuses writes to the step register (exception 2), so only lockstep sends it.
    await client.writeRegisters(IO.divert, lockstep ? [o.divert, o.alarmCode, steps] : [o.divert, o.alarmCode]);
    scans++;
    if (!lockstep) await new Promise((r) => setTimeout(r, cycle * 1000));
  }
  return scans;
}

async function main() {
  const { values: v } = parseArgs({
    options: {
      host: { type: 'string', default: '127.0.0.1' },
      port: { type: 'string', default: '1502' },
      cycle: { type: 'string', default: '0.1' },
      lockstep: { type: 'boolean', default: false },
      'ignore-faults': { type: 'boolean', default: false },
    },
    strict: true,
  });
  const port = Number(v.port);
  const cycle = Number(v.cycle);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`--port must be 1 to 65535, got ${v.port}`);
  if (!(cycle >= 0.02 && cycle <= 5)) throw new Error(`--cycle must be seconds from 0.02 to 5, got ${v.cycle}`);
  let emulate;
  try {
    emulate = await import(pathToFileURL(join(here, '..', '..', 'dist', 'emulate', 'index.js')).href);
  } catch (e) {
    throw new Error(`could not load openflow3d's build (run "npm run build" first): ${e.message}`);
  }
  // allowWrite: this client drives the emulator, never real equipment.
  const client = new emulate.ModbusClient({ host: v.host, port, allowWrite: true });
  await client.connect();
  let stopping = false;
  process.once('SIGINT', () => (stopping = true));
  console.error(`controller: ${v.host}:${port}, ${v.lockstep ? 'lockstep' : 'real time'}, ${cycle} s cycle${v['ignore-faults'] ? ', ignoring faults (the buggy version)' : ''}`);
  try {
    const scans = await runController({ client, cycle, lockstep: v.lockstep, ignoreFaults: v['ignore-faults'], stop: () => stopping });
    console.error(`controller: ${scans} scans`);
  } catch (e) {
    // The emulator closing at the end of its checklist ends the controller too.
    console.error(`controller: stopped (${e.message})`);
  } finally {
    client.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(e.message);
    process.exit(2);
  });
}
