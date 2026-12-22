// openflow3d/emulate: the Modbus TCP server over a real socket on 127.0.0.1:
// each function code it serves (1, 2, 3, 4, 5, 6, 15, 16) and its exception
// replies, broken frames, the allow-list and the connection limit; and the
// live bridge's read-only poller reading the emulator with the same map,
// which proves the map means the same both ways.
import { afterEach, describe, expect, it } from 'vitest';
import { Simulation, type Track, buildScenario } from '../src/core/index.js';
import { type ControllerMessage, type ControllerMap } from '../src/live/index.js';
import { type BridgeMap, ModbusPoller } from '../src/live/node/index.js';
import { MODBUS_SERVER_FUNCTIONS, ModbusClient, ModbusEmulatorServer, ModbusException, PlantEmulator, answerModbus } from '../src/emulate/index.js';

const mod = (m: string) => import(m) as Promise<any>;
const { readFileSync } = await mod('node:fs');
const net = await mod('node:net');
const json = (f: string) => JSON.parse(readFileSync(new URL(`../${f}`, import.meta.url), 'utf8'));
const HUB = json('examples/live/parcel-hub.json');
const TAGS: ControllerMap = json('examples/live/parcel-hub-map.json');
const PLANT: BridgeMap = json('examples/emulate/parcel-hub-plant.json');

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanup.splice(0).reverse()) await c();
});

function plant() {
  const sim = new Simulation({ seed: 1 });
  buildScenario(sim, HUB);
  return new PlantEmulator(sim, { map: PLANT, controllerMap: TAGS });
}

async function serve(p = plant(), opts = {}) {
  const server = new ModbusEmulatorServer(p, opts);
  await server.listen();
  cleanup.push(() => server.close());
  const client = new ModbusClient({ port: server.port, timeout: 2, allowWrite: true });
  await client.connect();
  cleanup.push(() => client.close());
  return { p, server, client };
}

const pdu = (...b: number[]) => b;
const hex = (u: Uint8Array) => [...u];

describe('Modbus TCP server: function codes', () => {
  it('serves exactly 1, 2, 3, 4, 5, 6, 15 and 16', () => {
    expect(MODBUS_SERVER_FUNCTIONS).toEqual([1, 2, 3, 4, 5, 6, 15, 16]);
  });

  it('FC1 and FC2 read bits, packed least significant first; FC3 and FC4 read registers, big-endian', async () => {
    const { p, client } = await serve();
    p.write('coil', 0, [1, 0, 1, 1]);
    p.write('coil', 10, [1]);
    expect(hex(await client.request(pdu(1, 0, 0, 0, 11)))).toEqual([1, 2, 0b00001101, 0b00000100]);
    expect(await client.readCoils(0, 4)).toEqual([1, 0, 1, 1]);
    p.inject({ type: 'stuck', sensor: 'HUB1.CV02.PE1', on: true });
    p.inject({ type: 'stuck', sensor: 'HUB1.CV04.PE1', on: true });
    p.advance(1);
    expect(hex(await client.request(pdu(2, 0, 0, 0, 5)))).toEqual([2, 1, 0b00010010]);
    expect(hex(await client.request(pdu(3, 0, 1, 0, 1)))).toEqual([3, 2, 0x03, 0xe8]); // CV01.SPEED 1000 mm/s
    expect(hex(await client.request(pdu(4, 0, 100, 0, 2)))).toEqual([4, 4, 0, 0, 0, 20]); // 20 ms
    expect(await client.readInputRegisters(0, 4)).toEqual([1, 0, 1, 1]); // main stopped (its coil is 0)
  });

  it('FC5, FC6, FC15 and FC16 write and echo, as the protocol says', async () => {
    const { p, client } = await serve();
    expect(hex(await client.request(pdu(5, 0, 1, 0xff, 0)))).toEqual([5, 0, 1, 0xff, 0]);
    expect(p.command('CV02.RUN')).toBe(1);
    expect(hex(await client.request(pdu(5, 0, 1, 0, 0)))).toEqual([5, 0, 1, 0, 0]);
    expect(p.command('CV02.RUN')).toBe(0);
    expect(hex(await client.request(pdu(6, 0, 0, 0, 2)))).toEqual([6, 0, 0, 0, 2]);
    expect(p.command('CV02.DIVERT')).toBe(2);
    expect(hex(await client.request(pdu(15, 0, 0, 0, 4, 1, 0b1010)))).toEqual([15, 0, 0, 0, 4]);
    expect(p.commandNames.slice(0, 4).map((n) => p.command(n))).toEqual([0, 1, 0, 1]);
    expect(hex(await client.request(pdu(16, 0, 0, 0, 2, 4, 0, 1, 0x01, 0xf4)))).toEqual([16, 0, 0, 0, 2]);
    expect(p.command('CV02.DIVERT')).toBe(1);
    expect(p.command('CV01.SPEED')).toBeCloseTo(0.5, 9);
    // The step register over FC6: the reply comes once the plant has moved.
    await client.writeRegister(100, 25);
    expect(p.sim.time).toBeCloseTo(0.5, 9);
    await client.writeCoils(0, [true, true, true, true]);
    await client.writeRegisters(100, [50]);
    expect(p.sim.time).toBeCloseTo(1.5, 9);
    expect(p.sim.node<Track>('induct').running).toBe(true);
  });
});

describe('Modbus TCP server: exceptions and limits', () => {
  it('answers each bad request with the right exception code', async () => {
    const { client, server } = await serve();
    const ex = async (bytes: number[], code: number, unit?: number) => expect(hex(await client.request(bytes, unit))).toEqual([(bytes[0]! | 0x80) & 0xff, code]);
    await ex(pdu(7), 1); // read exception status: not served
    await ex(pdu(43, 14, 1, 0), 1); // device identification: not served
    await ex(pdu(3, 0, 0, 0, 1), 11, 9); // a unit not served
    await ex(pdu(1, 0, 0, 0x07, 0xd1), 3); // 2001 coils
    await ex(pdu(3, 0, 0, 0, 126), 3); // 126 registers
    await ex(pdu(3, 0, 0, 0, 0), 3); // none
    await ex(pdu(4, 0xff, 0xff, 0, 2), 2); // past 65535
    await ex(pdu(3, 0, 0), 3); // too short
    await ex(pdu(5, 0, 0, 0x12, 0x34), 3); // a coil is 0xFF00 or 0x0000
    await ex(pdu(5, 0, 5, 0xff, 0), 2); // coil 5 is no command
    await ex(pdu(6, 0, 50, 0, 1), 2); // holding 50 is no command
    await ex(pdu(15, 0, 0, 0, 4, 2, 0, 0), 3); // byte count 2 for 4 coils
    await ex(pdu(16, 0, 0, 0, 124, 248), 3); // over 123 registers
    await ex(pdu(16, 0, 0, 0, 1, 2, 0), 3); // byte count says 2, 1 given
    await ex(pdu(15, 0, 0, 0, 12, 2, 0xff, 0x0f), 2); // coils 4-9 and 11 are not commands: the whole write is refused
    await ex(pdu(6, 0, 100, 0x27, 0x10), 3); // 10000 steps, over maxSteps
    expect(server.stats.exceptions).toBe(16);
    expect(server.stats.requests).toBe(16);
    // A refused write changes nothing.
    expect(await client.readCoils(0, 4)).toEqual([0, 0, 0, 0]);
  });

  it('closes a connection that sends a broken frame, and keeps serving others', async () => {
    const { client, server } = await serve();
    const raw = net.connect({ host: '127.0.0.1', port: server.port });
    await new Promise((r) => raw.on('connect', r));
    const closed = new Promise((r) => raw.on('close', r));
    raw.write(new Uint8Array([0, 1, 0, 9, 0, 6, 1, 3, 0, 0, 0, 1])); // protocol id 9
    await closed;
    expect(server.stats.malformed).toBe(1);
    expect(await client.readCoils(0, 1)).toEqual([0]);
  });

  it('allow-list and connection limit', async () => {
    const p = plant();
    const { server } = await serve(p, { allow: ['10.9.9.9'] });
    const tryConnect = async (port: number) => {
      const c = new ModbusClient({ port, timeout: 0.5 });
      await c.connect();
      const r = await c.readCoils(0, 1).then(
        () => 'answered',
        () => 'closed',
      );
      c.close();
      return r;
    };
    // The serving client itself was refused too: it is 127.0.0.1.
    expect(await tryConnect(server.port)).toBe('closed');
    expect(server.stats.refused).toBeGreaterThanOrEqual(2);
    const one = new ModbusEmulatorServer(p, { maxConnections: 1, allow: ['127.0.0.1'] });
    await one.listen();
    cleanup.push(() => one.close());
    const first = new ModbusClient({ port: one.port });
    await first.connect();
    cleanup.push(() => first.close());
    expect(await first.readCoils(0, 1)).toEqual([0]);
    expect(await tryConnect(one.port)).toBe('closed');
    expect(one.stats.refused).toBe(1);
    expect(() => new ModbusEmulatorServer(p, { allow: [] })).toThrow(/allow must be a non-empty list/);
    expect(() => new ModbusEmulatorServer(p, { port: 70000 })).toThrow(/port must be a whole number from 0 to 65535/);
  });

  it('ModbusClient turns exception replies into ModbusException', async () => {
    const { client } = await serve();
    await expect(client.writeCoil(7, true)).rejects.toBeInstanceOf(ModbusException);
    await expect(client.writeCoil(7, true)).rejects.toThrow('Modbus exception 2 (illegal data address) to function 5');
  });

  it('a ModbusClient is read-only unless made with allowWrite: true; a refused write sends nothing', async () => {
    const net = (await import('node:net' as string)) as typeof import('node:net');
    // Any Modbus TCP server, standing in for real equipment: it records every byte it gets.
    const got: number[][] = [];
    const srv = net.createServer((sock) => sock.on('data', (b: Uint8Array) => got.push([...b])));
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
    cleanup.push(() => srv.close());
    const c = new ModbusClient({ port: (srv.address() as { port: number }).port, timeout: 0.5 });
    expect(c.allowWrite).toBe(false);
    await c.connect();
    cleanup.push(() => c.close());
    const refused = /function (5|6|15|16|8) is not a read, and this client is read-only \(make it with allowWrite: true/;
    await expect(c.writeCoil(0, true)).rejects.toThrow(refused);
    await expect(c.writeRegister(3, 1234)).rejects.toThrow(refused);
    await expect(c.writeCoils(0, [1, 0])).rejects.toThrow(refused);
    await expect(c.writeRegisters(0, [1])).rejects.toThrow(refused);
    await expect(c.request([5, 0, 0, 0xff, 0])).rejects.toThrow(refused);
    await expect(c.request([8, 0, 0, 0, 0])).rejects.toThrow(refused);
    // allowWrite is fixed when the client is made: setting it later throws and changes nothing.
    expect(() => {
      (c as { allowWrite: boolean }).allowWrite = true;
    }).toThrow(TypeError);
    expect(c.allowWrite).toBe(false);
    await expect(c.writeCoil(0, true)).rejects.toThrow(refused);
    await new Promise((r) => setTimeout(r, 50));
    expect(got).toEqual([]);
    expect(() => new ModbusClient({ port: 1, allowWrite: 'yes' as never })).toThrow(/allowWrite must be true or false/);
    // With allowWrite the emulator takes the write.
    const { client } = await serve();
    expect(client.allowWrite).toBe(true);
    await client.writeCoil(0, true);
    expect(await client.readCoils(0, 1)).toEqual([1]);
  });

  it('answerModbus works without a socket', () => {
    expect(hex(answerModbus(plant(), 1, new Uint8Array([3, 0, 1, 0, 1])))).toEqual([3, 2, 3, 0xe8]);
  });
});

describe('one map, both directions', () => {
  it('the live bridge reading the emulator with the same map sees what the model does', async () => {
    const { p, server } = await serve();
    const got: ControllerMessage[] = [];
    const poller = new ModbusPoller({ ...PLANT, modbus: { host: '127.0.0.1', port: server.port, every: 0.05 } }, { onMessage: (m) => got.push(m) });
    poller.start();
    cleanup.push(() => poller.stop());
    p.write('coil', 0, [1, 1, 1, 1]);
    p.write('holding', 0, [2]);
    p.inject({ type: 'motor', node: 'spur', reason: 9 });
    p.advance(1500);
    const last = new Map<string, ControllerMessage>();
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      for (const m of got) last.set(`${m.kind}|${m.tag ?? m.node ?? m.counter}`, m);
      if (last.get('counter|HUB1.CNT.SHIP')?.value === p.sim.metrics.count('ship.consumed') && last.has('state|HUB1.CV03.STATE')) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    for (const m of got) last.set(`${m.kind}|${m.tag ?? m.node ?? m.counter}`, m);
    // The point has no states of its own: the code goes as it is, and the tag's states name it.
    const named = (tag: string) => TAGS.tags[tag]!.states![String(last.get(`state|${tag}`)!.state)];
    expect(last.get('state|HUB1.CV03.STATE')).toMatchObject({ state: 3, reason: 9 });
    expect(named('HUB1.CV03.STATE')).toBe('faulted');
    expect(named('HUB1.CV01.STATE')).toBe('running');
    expect(last.get('counter|HUB1.CNT.SHIP')?.value).toBe(p.sim.metrics.count('ship.consumed'));
    const induct = p.sim.node<Track>('induct');
    const seen = induct.loads.some((l) => Math.abs(l.s - 7) <= l.length / 2 + 1e-9);
    expect(last.get('occupancy|HUB1.CV01.PE1')?.occupied ?? false).toBe(seen);
  });
});
