// The soft-PLC bench, emulator direction (bench/plc/emulate-bench.mjs): its
// checklist run end to end against the plant emulator with
// bench/plc/controller.mjs, a small JavaScript copy of bench/plc/controller.st,
// playing the soft PLC as an in-process Modbus master (openflow3d's
// ModbusClient), in lockstep so every run gives the same result. A controller
// that ignores the drive's fault must fail. Nothing here talks to a real PLC.
import { afterEach, describe, expect, it } from 'vitest';
import { Simulation, buildScenario } from '../src/core/index.js';
import { ModbusClient, ModbusEmulatorServer, PlantEmulator, validateEmulationMap } from '../src/emulate/index.js';

const mod = (m: string) => import(m) as Promise<any>;
const bench = await mod('../bench/plc/emulate-bench.mjs');
const controller = await mod('../bench/plc/controller.mjs');
const { readFileSync } = await mod('node:fs');
const read = (f: string): string => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

const lib = { Simulation, buildScenario, PlantEmulator, ModbusEmulatorServer };

type Step = { name: string; status: 'PASS' | 'FAIL' | 'SKIP'; detail: string };
type Summary = { passed: boolean; steps: Step[]; host: string; port: number; cartons: { out: number; reject: number }; plant: { seconds: number } };
const statusOf = (s: Summary) => Object.fromEntries(s.steps.map((x) => [x.name, x.status]));
const detail = (s: Summary, name: string) => s.steps.find((x) => x.name === name)!.detail;

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanup.splice(0).reverse()) await c();
});

/** Run the checklist with the JavaScript controller connecting once the emulator listens. */
async function runWithController(flags: string[], ctl: { ignoreFaults?: boolean; lockstep?: boolean; connect?: boolean; cycle?: number } = {}) {
  const opts = bench.parseEmulateArgs(['--port', '0', '--lockstep', '--wait', '5', '--timeout', '5', ...flags]);
  let stop = false;
  let done: Promise<unknown> = Promise.resolve();
  const lines: string[] = [];
  const s: Summary = await bench.runEmulateBench(lib, opts, {
    log: (l: string) => lines.push(l),
    onListening: (port: number) => {
      if (ctl.connect === false) return;
      const client = new ModbusClient({ port, allowWrite: true, timeout: 5 });
      done = client
        .connect()
        .then(() => controller.runController({ client, cycle: ctl.cycle ?? opts.cycle, lockstep: ctl.lockstep ?? true, ignoreFaults: ctl.ignoreFaults ?? false, stop: () => stop }))
        .catch(() => {}) // the emulator closing ends the controller
        .finally(() => client.close());
    },
  });
  stop = true;
  await done;
  return { s, lines };
}

describe('bench/plc emulator files', () => {
  it('the map is a valid emulation map on 127.0.0.1, and the plant accepts it with the tags and scenario', () => {
    const f = bench.emulatorFiles();
    expect(validateEmulationMap(f.map)).toEqual([]);
    expect(f.map.modbus.host).toBe('127.0.0.1');
    const sim = new Simulation({ seed: 1 });
    buildScenario(sim, f.scenario);
    const plant = new PlantEmulator(sim, { map: f.map, controllerMap: f.tags });
    expect(plant.commandNames).toEqual(Object.values(bench.COMMANDS));
    expect(plant.sensorNames).toContain(bench.EYE);
    expect(f.tags.tags[bench.EYE]).toEqual({ node: 'cv1', at: bench.JAM.position });
  });

  it('the map, controller.mjs and controller.st agree on every address and timing', () => {
    const f = bench.emulatorFiles();
    const IO = controller.IO;
    const P = controller.PROGRAM;
    const cmd = (name: string) => f.map.emulate.commands.find((c: any) => c.name === name).modbus;
    expect(cmd(bench.COMMANDS.run)).toEqual({ table: 'coil', address: IO.run });
    expect(cmd(bench.COMMANDS.echo)).toEqual({ table: 'coil', address: IO.echo });
    expect(cmd(bench.COMMANDS.alarm)).toEqual({ table: 'coil', address: IO.alarm });
    expect(cmd(bench.COMMANDS.divert)).toEqual({ table: 'holding', address: IO.divert });
    expect(cmd(bench.COMMANDS.alarmCode)).toEqual({ table: 'holding', address: IO.alarmCode });
    expect(f.map.emulate.clock.step.modbus).toEqual({ table: 'holding', address: IO.step });
    const pt = (tag: string) => f.map.points.find((p: any) => p.tag === tag);
    expect(pt(bench.EYE).modbus).toEqual({ table: 'discrete', address: IO.eye });
    expect(pt('BENCH.CV1.STATE').modbus).toEqual({ table: 'input', address: IO.state });
    expect(pt('BENCH.CV1.STATE').reason.modbus).toEqual({ table: 'input', address: IO.reason });
    // controller.st: the master's image starts at %IX100.0 / %IW100 / %QX100.0 / %QW100 for address 0.
    const st = read('bench/plc/controller.st');
    expect(st).toMatch(new RegExp(`PhotoEye\\s+AT %IX100\\.${IO.eye}\\b`));
    expect(st).toMatch(new RegExp(`DriveState\\s+AT %IW${100 + IO.state}\\b`));
    expect(st).toMatch(new RegExp(`DriveFault\\s+AT %IW${100 + IO.reason}\\b`));
    expect(st).toMatch(new RegExp(`RunCmd\\s+AT %QX100\\.${IO.run}\\b`));
    expect(st).toMatch(new RegExp(`EyeEcho\\s+AT %QX100\\.${IO.echo}\\b`));
    expect(st).toMatch(new RegExp(`Alarm\\s+AT %QX100\\.${IO.alarm}\\b`));
    expect(st).toMatch(new RegExp(`Divert\\s+AT %QW${100 + IO.divert}\\b`));
    expect(st).toMatch(new RegExp(`AlarmCode\\s+AT %QW${100 + IO.alarmCode}\\b`));
    expect(st).toMatch(new RegExp(`StepsOut\\s+AT %QW${100 + IO.step}\\b`));
    expect(st).toContain(`PT := T#${P.jamTime}s`);
    expect(st).toContain(`PT := T#${P.retryDelay}s`);
    expect(st).toContain(`PT := T#${P.restartDelay}s`);
    expect(st).toContain(`MOD ${P.rejectEvery} = 0`);
    expect(st).toContain(`AlarmCode := ${P.jamCode}`);
    expect(st).toContain(`DriveState = ${P.faulted}`);
  });
});

describe('flags', () => {
  it('listens on 127.0.0.1:1502 by default; another address needs --allow-remote', () => {
    expect(bench.parseEmulateArgs([])).toMatchObject({ host: '127.0.0.1', port: 1502, lockstep: false, speed: 1, cycle: 0.1, cycles: 5 });
    expect(() => bench.parseEmulateArgs(['--listen', '0.0.0.0'])).toThrow(/--allow-remote/);
    expect(bench.parseEmulateArgs(['--listen', '0.0.0.0', '--allow-remote', '--allow', '172.17.0.2']).allow).toEqual(['172.17.0.2']);
    expect(() => bench.parseEmulateArgs(['--lockstep', '--speed', '2'])).toThrow(/--speed/);
    expect(() => bench.parseEmulateArgs(['--plc'])).toThrow(/usage/);
  });
});

describe('the program logic (controller.mjs, as controller.st)', () => {
  it('starts after the delay, stops on a fault with its code, retries after a jam', () => {
    const p = controller.createProgram();
    const P = controller.PROGRAM;
    let o: any;
    const run = (secs: number, inputs: { eye?: boolean; state?: number; reason?: number }) => {
      for (let t = 0; t < secs - 1e-9; t += 0.1) o = p.scan({ eye: false, state: 1, reason: 0, ...inputs }, 0.1);
      return o;
    };
    expect(run(0.5, {}).run).toBe(false);
    expect(run(P.restartDelay, {}).run).toBe(true);
    expect(run(0.2, { state: 3, reason: 7 })).toMatchObject({ run: false, alarm: true, alarmCode: 7 });
    expect(run(0.5, {}).run).toBe(false);
    expect(run(P.restartDelay, {})).toMatchObject({ run: true, alarm: false, alarmCode: 0 });
    expect(run(P.jamTime + 0.2, { eye: true })).toMatchObject({ run: false, alarm: true, alarmCode: P.jamCode, echo: true });
    expect(run(P.retryDelay + 0.2, {})).toMatchObject({ run: true, alarm: false });
    // Every 5th carton to reject.
    const q = controller.createProgram();
    const diverts: number[] = [];
    for (let i = 0; i < 10; i++) {
      q.scan({ eye: false, state: 1, reason: 0 }, 0.1);
      diverts.push(q.scan({ eye: true, state: 1, reason: 0 }, 0.1).divert);
    }
    expect(diverts).toEqual([1, 1, 1, 1, 2, 1, 1, 1, 1, 2]);
  });
});

describe('the checklist, end to end, with the JavaScript controller', () => {
  it('a good controller passes every step', async () => {
    const { s, lines } = await runWithController([]);
    expect(statusOf(s)).toEqual({ connect: 'PASS', start: 'PASS', follow: 'PASS', divert: 'PASS', 'fault-stop': 'PASS', 'fault-recovery': 'PASS', 'jam-stop': 'PASS', 'jam-recovery': 'PASS' });
    expect(s.passed).toBe(true);
    expect(s.host).toBe('127.0.0.1');
    expect(detail(s, 'follow')).toMatch(/photo-eye changes in 30 s, each echoed on coil 1 within 0\.\d+ s at most \(limit 0\.5 s/);
    expect(detail(s, 'fault-stop')).toMatch(/alarm code 7/);
    expect(s.cartons.reject).toBeGreaterThan(0);
    expect(lines.filter((l) => /^(PASS|FAIL|SKIP) /.test(l))).toHaveLength(8);
    expect(JSON.parse(JSON.stringify(s)).steps).toHaveLength(8);
  });

  it('the same controller gives the same run every time (lockstep)', async () => {
    const a = await runWithController([]);
    const b = await runWithController([]);
    expect(b.s.steps.map((x) => x.detail)).toEqual(a.s.steps.map((x) => x.detail));
  });

  it('a controller that does not stop on a motor fault fails fault-stop', async () => {
    const { s } = await runWithController([], { ignoreFaults: true });
    expect(statusOf(s)['fault-stop']).toBe('FAIL');
    expect(detail(s, 'fault-stop')).toMatch(/belt stopped never/);
    expect(statusOf(s)).toMatchObject({ connect: 'PASS', start: 'PASS', follow: 'PASS', divert: 'PASS' });
    expect(s.passed).toBe(false);
  });

  it('too slow for the limit: the follow step fails', async () => {
    // The controller scans every 0.7 s of plant time, the limit is 2 cycles of 0.1 s.
    const { s } = await runWithController(['--cycles', '2'], { cycle: 0.7 });
    expect(statusOf(s).follow).toBe('FAIL');
    expect(detail(s, 'follow')).toMatch(/not echoed on coil 1 within 0\.2 s/);
  });

  it('no controller: connect fails and the rest is skipped', async () => {
    const { s } = await runWithController(['--wait', '0.5'], { connect: false });
    expect(statusOf(s)).toEqual({ connect: 'FAIL', start: 'SKIP', follow: 'SKIP', divert: 'SKIP', 'fault-stop': 'SKIP', 'fault-recovery': 'SKIP', 'jam-stop': 'SKIP', 'jam-recovery': 'SKIP' });
    expect(s.passed).toBe(false);
  });

  it('a controller that connects but never steps the lockstep clock: start fails as stalled', async () => {
    const { s } = await runWithController(['--timeout', '0.5'], { lockstep: false });
    // Real-time controller logic writes 0 steps: the lockstep plant never moves.
    expect(statusOf(s).start).toBe('FAIL');
    expect(detail(s, 'start')).toMatch(/did not move.*holding register 2/);
    expect(statusOf(s).follow).toBe('SKIP');
  });
});
