// `openflow3d emulate`: the built CLI serves the example parcel hub over
// Modbus TCP in lockstep while the sample control program (in this test)
// runs it; --test runs the cases and --junit writes the report; and the
// errors for flags that do not fit. Runs the built CLI (dist/).
import { describe, expect, it } from 'vitest';
import { ModbusClient } from '../src/emulate/index.js';
import { distFresh } from './helpers/dist.js';
import { runNode } from './helpers/spawn.js';

const mod = (m: string) => import(m) as Promise<any>;
const { mkdtempSync, readFileSync, existsSync } = await mod('node:fs');
const { tmpdir } = await mod('node:os');
const { join } = await mod('node:path');
const net = await mod('node:net');
const { runControlProgram } = await mod(new URL('../examples/emulate/control-program.mjs', import.meta.url).href);

const built = distFresh();
const bin = new URL('../bin/openflow3d.mjs', import.meta.url).pathname;
const ex = (f: string) => new URL(`../examples/${f}`, import.meta.url).pathname;
const dir: string = mkdtempSync(join(tmpdir(), 'of3d-emulate-'));
const BASE = [ex('live/parcel-hub.json'), '--map', ex('emulate/parcel-hub-plant.json'), '--controller-map', ex('live/parcel-hub-map.json')];
const cli = (...args: string[]) => runNode([bin, 'emulate', ...args], { timeout: 55_000 });

/** A port nothing listens on now. */
const freePort = (): Promise<number> =>
  new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

/** Connect the sample control program to the CLI's server once it listens, and run it until the server goes. */
async function controller(port: number, handleJams = true): Promise<void> {
  const deadline = Date.now() + 20_000;
  for (;;) {
    const client = new ModbusClient({ port, timeout: 10, allowWrite: true });
    try {
      await client.connect();
    } catch {
      if (Date.now() > deadline) throw new Error('the emulator never listened');
      await new Promise((r) => setTimeout(r, 100));
      continue;
    }
    let gone = false;
    await runControlProgram({ client, handleJams, stop: () => gone }).catch(() => (gone = true));
    client.close();
    return;
  }
}

describe.skipIf(!built)('openflow3d emulate', { timeout: 60_000 }, () => {
  it('runs the test cases against the control program over Modbus TCP in lockstep and writes JUnit XML', async () => {
    const port = await freePort();
    const junit = join(dir, 'results.xml');
    const [r] = await Promise.all([cli(...BASE, '--modbus', String(port), '--lockstep', '--test', ex('emulate/parcel-hub-cases.json'), '--junit', junit), controller(port)]);
    expect(r.err).toMatch(new RegExp(`emulate: Modbus TCP on 127\\.0\\.0\\.1:${port} \\(lockstep: the controller advances the clock\\)`));
    expect(r.out).toMatch(/^Parcel hub control program: 4 cases$/m);
    expect(r.out).toMatch(/^pass {2}a jam on the main conveyor stops the conveyors upstream and raises the alarm \(90 s, [\d.]+ s wall\)$/m);
    expect(r.out).toMatch(/^4 passed, 0 failed \(JUnit XML in .*results\.xml\)$/m);
    expect(r.code).toBe(0);
    const xml = readFileSync(junit, 'utf8');
    expect(xml).toMatch(/<testsuite name="Parcel hub control program" tests="4" failures="0"/);
  });

  it('exits 1 when the buggy control program fails its cases', async () => {
    const port = await freePort();
    const [r] = await Promise.all([cli(...BASE, '--modbus', String(port), '--lockstep', '--test', ex('emulate/parcel-hub-cases.json')), controller(port, false)]);
    expect(r.out).toMatch(/^FAIL {2}a jam on the main conveyor/m);
    expect(r.out).toMatch(/FAIL {2}CV01\.RUN = 0 within 5 s of fault 0 \(jam at 55 s\): CV01\.RUN did not become 0 within 5 s/);
    expect(r.out).toMatch(/^2 passed, 2 failed$/m);
    expect(r.code).toBe(1);
  });

  it('without --test: serves until --duration of plant time and prints a summary', async () => {
    const port = await freePort();
    const [r] = await Promise.all([cli(...BASE, '--modbus', String(port), '--lockstep', '--duration', '30', '--json'), controller(port)]);
    expect(r.code).toBe(0);
    const s = JSON.parse(r.out);
    expect(s.seconds).toBe(30);
    expect(s.steps).toBe(1500);
    expect(s.modbus.exceptions).toBe(0);
    expect(s.counters['ship.consumed']).toBeGreaterThanOrEqual(0);
  });

  it('refuses flags that do not fit, before it listens', async () => {
    const cases: [string[], RegExp][] = [
      [[ex('live/parcel-hub.json'), '--modbus', '1502'], /give the map \(a bridge map with an "emulate" section\) with --map/],
      [[...BASE], /give --modbus <port> \(a Modbus TCP server\) or --mqtt <ws:\/\/broker>/],
      [[...BASE, '--modbus', 'abc'], /--modbus must be a port \(1502\) or host:port/],
      [[...BASE, '--modbus', '1502', '--junit', join(dir, 'x.xml')], /--junit writes the report of --test: give --test too/],
      [[...BASE, '--modbus', '1502', '--lockstep', '--speed', '2'], /--speed is for the real-time clock/],
      [[...BASE, '--mqtt', 'tcp://broker:1883'], /--mqtt must be a ws:\/\/ or wss:\/\/ broker URL/],
      [[...BASE, '--modbus', '1502', '--allow', ','], /--allow needs client addresses/],
      [[...BASE, '--modbus', '1502', '--test', ex('live/parcel-hub-map.json')], /parcel-hub-map\.json: \n {2}unknown key "tags" \(a test file takes version, name, cases\)\n[\s\S]*cases must be a non-empty list/],
      [[ex('live/parcel-hub.json'), '--map', ex('emulate/parcel-hub-plant.json'), '--modbus', '1502'], /parcel-hub-plant\.json: [\s\S]*points\[0\] \(HUB1\.CV01\.PE1\): no tag "HUB1\.CV01\.PE1" in the controller mapping/],
      [[...BASE, '--modbus', '1502', '--mode', 'mirror'], /--mode does not apply to emulate/],
    ];
    for (const [args, msg] of cases) {
      const r = await cli(...args);
      expect(r.code, args.join(' ')).toBe(1);
      expect(r.err, args.join(' ')).toMatch(msg);
    }
    expect(existsSync(join(dir, 'x.xml'))).toBe(false);
  });
});
