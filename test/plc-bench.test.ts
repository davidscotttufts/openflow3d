// The soft-PLC bench (bench/plc/run-bench.mjs): its checklist run against the
// in-process simulated PLC the bridge tests use, so CI proves the script works
// before anyone points it at a real soft PLC. Writes are refused without
// --allow-writes (nothing but reads reaches the PLC); with it, the write step
// runs against the plant emulator's Modbus server holding a small JavaScript
// copy of bench/plc/conveyor.st. Nothing here talks to a real PLC.
import { afterEach, describe, expect, it } from 'vitest';
import { Simulation, buildScenario, failures } from '../src/core/index.js';
import { LiveConveyor } from '../src/live/index.js';
import { ModbusPoller, SimulatedModbusPlc, validateBridgeMap } from '../src/live/node/index.js';
import { ModbusClient, ModbusEmulatorServer } from '../src/emulate/index.js';

const mod = (m: string) => import(m) as Promise<any>;
const bench = await mod('../bench/plc/run-bench.mjs');
const { readFileSync } = await mod('node:fs');
const read = (f: string): string => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

const lib = { Simulation, buildScenario, failures, LiveConveyor, ModbusPoller, ModbusClient };

type Step = { name: string; status: 'PASS' | 'FAIL' | 'SKIP'; detail: string };
type Summary = { passed: boolean; writes: boolean; steps: Step[]; host: string; port: number };
const statusOf = (s: Summary) => Object.fromEntries(s.steps.map((x) => [x.name, x.status]));

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanup.splice(0).reverse()) await c();
});

function opts(port: number, more: Record<string, unknown> = {}) {
  return { ...bench.parseBenchArgs(['--port', String(port), '--timeout', '1', '--watch', '0.3']), ...more };
}

/**
 * conveyor.st in JavaScript, scanned every 10 ms, behind the plant emulator's
 * Modbus server (which, unlike SimulatedModbusPlc, takes writes). Same
 * addresses: coils 0 run, 1 stop, 2 photo-eye, 3 simulated fault, 4 reset;
 * holding 0 state, 1 fault code, 2 count. Faster cartons than the program's
 * (0.1 s gap, 0.05 s beam) to keep the test short.
 */
function benchConveyorPlant() {
  const coil = [0, 0, 0, 0, 0];
  const holding = [0, 0, 0];
  const writes: { address: number; values: readonly number[] }[] = [];
  let running = false;
  let faulted = false;
  let since = Date.now();
  const scan = () => {
    const [run, stop, , simFault, reset] = coil;
    if (simFault && !faulted) {
      faulted = true;
      holding[1] = 7;
    }
    if (reset && !simFault && faulted) {
      faulted = false;
      holding[1] = 0;
    }
    if (stop || faulted) running = false;
    else if (run) running = true;
    const now = Date.now();
    if (!running) since = now;
    else if (!coil[2] && now - since >= 100) {
      coil[2] = 1;
      since = now;
    } else if (coil[2] && now - since >= 50) {
      coil[2] = 0;
      holding[2] = (holding[2]! + 1) & 0xffff;
      since = now;
    }
    holding[0] = faulted ? 3 : running ? 1 : 0;
  };
  const timer = setInterval(scan, 10);
  const plant = {
    units: [1],
    read(table: string, address: number, quantity: number) {
      const src = table === 'coil' ? coil : table === 'holding' ? holding : null;
      if (!src || address + quantity > src.length) return { exception: 2 };
      return src.slice(address, address + quantity);
    },
    write(table: string, address: number, values: readonly number[]) {
      writes.push({ address, values: [...values] });
      if (table !== 'coil' || address + values.length > coil.length || values.some((_, i) => address + i === 2)) return { exception: 2 };
      values.forEach((v, i) => (coil[address + i] = v ? 1 : 0));
      return null;
    },
  };
  return { plant, coil, holding, writes, stop: () => clearInterval(timer) };
}

describe('bench/plc files', () => {
  it('the bridge map is valid, local, and names the controller map\'s tags; conveyor.st declares the same addresses', () => {
    const files = bench.benchFiles();
    expect(validateBridgeMap(files.bridgeMap)).toEqual([]);
    expect(files.bridgeMap.modbus.host).toBe('127.0.0.1');
    expect(files.bridgeMap.modbus.port).toBe(502);
    for (const p of files.bridgeMap.points) expect(files.controllerMap.tags[p.tag], p.tag).toBeTruthy();
    const st = read('bench/plc/conveyor.st');
    // Every address the bridge map reads, and every command coil the bench writes, is located in the program.
    expect(st).toMatch(/StateCode\s+AT %QW0\b/);
    expect(st).toMatch(/FaultCode\s+AT %QW1\b/);
    expect(st).toMatch(/Count\s+AT %QW2\b/);
    expect(st).toMatch(/PhotoEye\s+AT %QX0\.2\b/);
    const located = [...st.matchAll(/AT %QX0\.(\d)/g)].map((m: RegExpMatchArray) => Number(m[1]));
    for (const c of Object.values(bench.COMMAND_COILS) as number[]) expect(located).toContain(c);
    const holding = files.bridgeMap.points.filter((p: any) => p.modbus.table === 'holding').map((p: any) => p.modbus.address);
    expect(holding.sort()).toEqual([0, 2]);
    expect(files.bridgeMap.points[0].reason.modbus).toEqual({ table: 'holding', address: 1 });
    expect(files.bridgeMap.points.find((p: any) => p.kind === 'occupancy').modbus).toEqual({ table: 'coil', address: 2 });
    // The controller map's fault text is the one the write step checks.
    expect(files.controllerMap.tags['BENCH.CV1.STATE'].reasons['7']).toBe(bench.FAULT_TEXT);
  });
});

describe('flags and the write guard', () => {
  it('defaults to 127.0.0.1:502 and reads only; never picks another host', () => {
    const o = bench.parseBenchArgs([]);
    expect(o).toMatchObject({ host: '127.0.0.1', port: 502, unit: 1, allowWrites: false, allowRemoteWrites: false });
    expect(bench.parseBenchArgs(['--host', '10.0.0.9']).host).toBe('10.0.0.9');
    expect(() => bench.parseBenchArgs(['--write'])).toThrow(/usage/);
    expect(() => bench.parseBenchArgs(['--port', '70000'])).toThrow(/--port/);
  });

  it('refuses writes without --allow-writes, and to another machine without --allow-remote-writes', () => {
    expect(bench.writeRefusal(bench.parseBenchArgs([]))).toMatch(/--allow-writes/);
    expect(bench.writeRefusal(bench.parseBenchArgs(['--allow-writes']))).toBeNull();
    expect(bench.writeRefusal(bench.parseBenchArgs(['--host', '10.0.0.9', '--allow-writes']))).toMatch(/not this machine/);
    expect(bench.writeRefusal(bench.parseBenchArgs(['--host', '10.0.0.9', '--allow-writes', '--allow-remote-writes']))).toBeNull();
    for (const h of ['127.0.0.1', '127.1.2.3', 'localhost', '::1', '[::1]']) expect(bench.isLoopback(h), h).toBe(true);
    for (const h of ['10.0.0.9', '192.168.1.5', 'plc.local', '128.0.0.1']) expect(bench.isLoopback(h), h).toBe(false);
  });

  it('a writer made without the flag rejects and sends nothing', async () => {
    const plc = new SimulatedModbusPlc();
    await plc.listen();
    cleanup.push(() => plc.close());
    const w = bench.makeWriter(lib, opts(plc.port));
    expect(w.allowed).toBe(false);
    await expect(w.connect()).rejects.toThrow(/--allow-writes/);
    await expect(w.writeCoil(0, true)).rejects.toThrow(/nothing was sent/);
    await expect(w.pulse(0)).rejects.toThrow(/--allow-writes/);
    expect(plc.connections).toBe(0);
    expect(plc.received).toEqual([]);
  });

  it('even with the flag, only the bench\'s command coils can be written', async () => {
    const w = bench.makeWriter(lib, opts(1502, { allowWrites: true }));
    expect(w.allowed).toBe(true);
    await expect(w.writeCoil(2, true)).rejects.toThrow(/not one of the bench's command coils/);
    await expect(w.writeCoil(40, true)).rejects.toThrow(/nothing was sent/);
  });
});

describe('the checklist against the simulated PLC', () => {
  it('reads, mirrors, skips the write, and sees the PLC stop and come back; only reads reach the PLC', async () => {
    const plc = new SimulatedModbusPlc();
    await plc.listen();
    cleanup.push(() => plc.close());
    plc.set('holding', 0, 1); // running
    plc.set('holding', 2, 42); // 42 cartons
    plc.set('coil', 2, true); // a carton at the eye
    const asked: string[] = [];
    const prompt = async (text: string) => {
      asked.push(text);
      if (/Stop/.test(text)) await plc.close();
      else {
        plc.set('holding', 2, 43);
        await plc.listen();
      }
    };
    const lines: string[] = [];
    const s: Summary = await bench.runBench(lib, opts(plc.port), { prompt, log: (l: string) => lines.push(l) });
    expect(statusOf(s)).toEqual({ connect: 'PASS', read: 'PASS', mirror: 'PASS', write: 'SKIP', 'lost-connection': 'PASS', reconnect: 'PASS' });
    expect(s.passed).toBe(true);
    expect(s.writes).toBe(false);
    expect(s.steps.find((x) => x.name === 'read')!.detail).toMatch(/state running \(1\), reason none, photo-eye blocked, count 42/);
    expect(s.steps.find((x) => x.name === 'write')!.detail).toMatch(/--allow-writes.*nothing was sent/);
    expect(s.steps.find((x) => x.name === 'reconnect')!.detail).toMatch(/count 43/);
    expect(asked).toHaveLength(2);
    expect(lines.filter((l) => /^(PASS|FAIL|SKIP) /.test(l))).toHaveLength(6);
    expect(JSON.parse(JSON.stringify(s)).steps).toHaveLength(6);
    expect(plc.received.length).toBeGreaterThan(0);
    expect(plc.received.every((r) => r.fc >= 1 && r.fc <= 4)).toBe(true);
  });

  it('mirror follows a stopped and a faulted belt', async () => {
    for (const [code, reasonCode] of [
      [0, 0],
      [3, 7],
    ] as const) {
      const plc = new SimulatedModbusPlc();
      await plc.listen();
      cleanup.push(() => plc.close());
      plc.set('holding', 0, code);
      plc.set('holding', 1, reasonCode);
      const s: Summary = await bench.runBench(lib, opts(plc.port, { skipLost: true }), { log: () => {} });
      expect(statusOf(s), `code ${code}`).toMatchObject({ connect: 'PASS', read: 'PASS', mirror: 'PASS', write: 'SKIP', 'lost-connection': 'SKIP' });
      if (code === 3) expect(s.steps[1]!.detail).toMatch(/faulted \(3\), reason 7/);
    }
  });

  it('a state code the map does not know fails the read', async () => {
    const plc = new SimulatedModbusPlc();
    await plc.listen();
    cleanup.push(() => plc.close());
    plc.set('holding', 0, 9);
    const s: Summary = await bench.runBench(lib, opts(plc.port, { skipLost: true }), { log: () => {} });
    expect(statusOf(s).read).toBe('FAIL');
    expect(s.passed).toBe(false);
  });

  it('nothing listening: connect fails and the rest is skipped', async () => {
    const plc = new SimulatedModbusPlc();
    await plc.listen();
    const port = plc.port;
    await plc.close();
    const s: Summary = await bench.runBench(lib, opts(port, { timeout: 0.5 }), { log: () => {} });
    expect(statusOf(s)).toEqual({ connect: 'FAIL', read: 'SKIP', mirror: 'SKIP', write: 'SKIP', 'lost-connection': 'SKIP', reconnect: 'SKIP' });
    expect(s.passed).toBe(false);
  });
});

describe('the write step, with --allow-writes, against a copy of conveyor.st', () => {
  it('runs the belt, sees cartons counted, faults it with its reason, resets and stops it', async () => {
    const p = benchConveyorPlant();
    cleanup.push(() => p.stop());
    const server = new ModbusEmulatorServer(p.plant as any);
    await server.listen();
    cleanup.push(() => server.close());
    const s: Summary = await bench.runBench(lib, opts(server.port, { allowWrites: true, skipLost: true }), { log: () => {} });
    expect(statusOf(s)).toMatchObject({ connect: 'PASS', read: 'PASS', mirror: 'PASS', write: 'PASS' });
    expect(s.writes).toBe(true);
    expect(s.steps.find((x) => x.name === 'write')!.detail).toMatch(/run ok, count ok, fault ok, fault-reset ok, stop ok/);
    // Only the command coils were written, and the belt is left stopped with no fault.
    expect(new Set(p.writes.map((w) => w.address))).toEqual(new Set([0, 1, 3, 4]));
    expect(p.holding[0]).toBe(0);
    expect(p.holding[1]).toBe(0);
    expect(p.holding[2]).toBeGreaterThan(0);
  });

  it('the same plant without the flag: no write is sent', async () => {
    const p = benchConveyorPlant();
    cleanup.push(() => p.stop());
    const server = new ModbusEmulatorServer(p.plant as any);
    await server.listen();
    cleanup.push(() => server.close());
    const s: Summary = await bench.runBench(lib, opts(server.port, { skipLost: true }), { log: () => {} });
    expect(statusOf(s).write).toBe('SKIP');
    expect(p.writes).toEqual([]);
  });
});
