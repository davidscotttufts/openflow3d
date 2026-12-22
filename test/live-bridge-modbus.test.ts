// openflow3d/live/node: the bridge map, decoding, the message emitter and the
// read-only Modbus TCP poller, against an in-process simulated PLC that can
// misbehave (exceptions, slow replies, split frames, garbage, a dropped
// connection). Ends with the example parcel hub: the PLC jams a conveyor and
// faults the palletizer cell, and shadow mode raises the alarms.
import { afterEach, describe, expect, it } from 'vitest';
import { Simulation, buildScenario } from '../src/core/index.js';
import { LiveConveyor, type ControllerMap, type ControllerMessage, checkControllerMessage } from '../src/live/index.js';
import {
  BRIDGE_LIMITS,
  BridgeEmitter,
  type BridgeMap,
  MODBUS_READ_FUNCTIONS,
  ModbusFrameError,
  ModbusPoller,
  SimulatedModbusPlc,
  bridgeMapJsonSchema,
  decodeRegisters,
  encodeRegisters,
  modbusReadRequest,
  parseModbusFrame,
  planModbusReads,
  pointValue,
  readModbusResponse,
  validateBridgeMap,
} from '../src/live/node/index.js';

const mod = (m: string) => import(m) as Promise<any>;
const { readFileSync } = await mod('node:fs');
const read = (f: string): string => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const MODBUS_MAP: BridgeMap = JSON.parse(read('examples/live/parcel-hub-modbus.json'));
const OPCUA_MAP: BridgeMap = JSON.parse(read('examples/live/parcel-hub-opcua.json'));
const CONTROLLER_MAP: ControllerMap = JSON.parse(read('examples/live/parcel-hub-map.json'));
const PALLETIZER_HUB = JSON.parse(read('examples/live/parcel-hub-palletizer.json'));

/** Wait until `cond()` is true, checking every 5 ms; fail after `ms`. */
async function until(cond: () => boolean, ms = 4000, what = 'condition'): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanup.splice(0).reverse()) await c();
});

async function plcAndPoller(map: Partial<BridgeMap> & { points: BridgeMap['points'] }, modbus: Partial<NonNullable<BridgeMap['modbus']>> = {}) {
  const plc = new SimulatedModbusPlc();
  await plc.listen();
  cleanup.push(() => plc.close());
  const msgs: ControllerMessage[] = [];
  const status: string[] = [];
  const full: BridgeMap = { version: 1, source: 'plc-t', ...map, modbus: { host: '127.0.0.1', port: plc.port, every: 3600, timeout: 0.15, retry: { min: 0.02, max: 0.1 }, ...modbus } } as BridgeMap;
  const poller = new ModbusPoller(full, { onMessage: (m) => msgs.push(m), onStatus: (s, d) => status.push(`${s} ${d ?? ''}`) });
  cleanup.push(() => poller.stop());
  return { plc, poller, msgs, status };
}

describe('decoding registers', () => {
  it('reads every type in every word order', () => {
    expect(decodeRegisters([0xbeef], 'uint16')).toBe(0xbeef);
    expect(decodeRegisters([0xfffe], 'int16')).toBe(-2);
    expect(decodeRegisters([0x7fff], 'int16')).toBe(32767);
    expect(decodeRegisters([0x8000], 'int16')).toBe(-32768);
    expect(decodeRegisters([0x1234, 0x5678], 'uint32', 'ABCD')).toBe(0x12345678);
    expect(decodeRegisters([0x5678, 0x1234], 'uint32', 'CDAB')).toBe(0x12345678);
    expect(decodeRegisters([0x3412, 0x7856], 'uint32', 'BADC')).toBe(0x12345678);
    expect(decodeRegisters([0x7856, 0x3412], 'uint32', 'DCBA')).toBe(0x12345678);
    expect(decodeRegisters([0xffff, 0xfffe], 'int32')).toBe(-2);
    expect(decodeRegisters([0xfffe, 0xffff], 'int32', 'CDAB')).toBe(-2);
    expect(decodeRegisters([0xffff, 0xffff], 'uint32')).toBe(0xffffffff);
    expect(decodeRegisters([0x4060, 0x0000], 'float32')).toBe(3.5);
    expect(decodeRegisters([0x0000, 0x4060], 'float32', 'CDAB')).toBe(3.5);
    expect(decodeRegisters([0x6040, 0x0000], 'float32', 'BADC')).toBe(3.5);
    expect(decodeRegisters([0x0000, 0x6040], 'float32', 'DCBA')).toBe(3.5);
    expect(decodeRegisters([0xc2f6, 0xe979], 'float32')).toBeCloseTo(-123.456, 3);
  });

  it('encodeRegisters is its inverse for every type and order', () => {
    const cases: [Parameters<typeof encodeRegisters>[1], number[]][] = [
      ['uint16', [0, 1, 65535]],
      ['int16', [-32768, -1, 0, 32767]],
      ['uint32', [0, 70000, 0xffffffff]],
      ['int32', [-0x80000000, -70000, 0x7fffffff]],
      ['float32', [0, -1.5, 3.25, 1e10]],
    ];
    for (const [type, values] of cases)
      for (const order of ['ABCD', 'CDAB', 'BADC', 'DCBA'] as const)
        for (const v of values) expect(decodeRegisters(encodeRegisters(v, type, order), type, order), `${type} ${order} ${v}`).toBe(Math.fround(v) === v || type !== 'float32' ? v : Math.fround(v));
    expect(() => encodeRegisters(70000, 'uint16')).toThrow(/does not fit uint16/);
    expect(() => decodeRegisters([1], 'uint32')).toThrow(/uint32 takes 2 registers, got 1/);
    expect(() => decodeRegisters([70000], 'uint16')).toThrow(/0 to 65535/);
    expect(() => decodeRegisters([1, 2], 'uint32', 'ACBD' as never)).toThrow(/order must be one of/);
  });

  it('picks a bit, scales and offsets, and reads text states', () => {
    expect(pointValue({ kind: 'occupancy', bit: 3 }, 0b1000)).toBe(1);
    expect(pointValue({ kind: 'occupancy', bit: 2 }, 0b1000)).toBe(0);
    expect(pointValue({ kind: 'occupancy', bit: 15 }, -32768)).toBe(1);
    expect(pointValue({ kind: 'counter', scale: 0.1, offset: -5 }, 120)).toBeCloseTo(7);
    expect(pointValue({ kind: 'occupancy' }, true)).toBe(1);
    expect(pointValue({ kind: 'counter' }, '9007199254')).toBe(9007199254);
    expect(pointValue({ kind: 'state' }, 'faulted')).toBe('faulted');
    expect(pointValue({ kind: 'counter' }, 'lots')).toEqual({ problem: expect.stringMatching(/not a number/) });
    expect(pointValue({ kind: 'occupancy', bit: 1 }, 2.5)).toEqual({ problem: expect.stringMatching(/not a whole number/) });
    expect(pointValue({ kind: 'counter' }, Number.NaN)).toEqual({ problem: expect.stringMatching(/not a finite number/) });
  });
});

describe('bridge map', () => {
  it('the example maps are valid, and the schema file is the generated one', () => {
    expect(validateBridgeMap(MODBUS_MAP)).toEqual([]);
    expect(validateBridgeMap(OPCUA_MAP)).toEqual([]);
    expect(JSON.parse(read('schema/bridge-map-v1.json'))).toEqual(JSON.parse(JSON.stringify(bridgeMapJsonSchema)));
  });

  it('names each problem by point and field', () => {
    const base = { version: 1, source: 'plc', modbus: { host: 'h' } };
    const pt = (p: Record<string, unknown>) => ({ ...base, points: [{ kind: 'state', tag: 'T', modbus: { table: 'holding', address: 0 }, ...p }] });
    const bad: [unknown, RegExp][] = [
      [null, /must be an object/],
      [{ ...base, version: 2, points: [] }, /version must be 1/],
      [{ version: 1, points: [] }, /source must be text/],
      [{ ...base, points: [], extra: 1 }, /unknown key "extra"/],
      [{ ...base, points: [] }, /points is empty/],
      [pt({ kind: 'speed' }), /kind must be one of state, station, occupancy, counter/],
      [pt({ node: 'x' }), /give exactly one of tag, node or counter/],
      [pt({ modbus: undefined }), /give one of modbus or opcua/],
      [pt({ modbus: { table: 'holding', address: 70000 } }), /address must be a whole number from 0 to 65535/],
      [pt({ modbus: { table: 'register', address: 0 } }), /table must be one of coil, discrete, holding, input/],
      [pt({ modbus: { table: 'coil', address: 0, type: 'uint16' } }), /a coil is one bit/],
      [pt({ modbus: { table: 'holding', address: 0, type: 'bit' } }), /read it as uint16 and pick a bit/],
      [pt({ modbus: { table: 'holding', address: 0, order: 'CDAB' } }), /order is only for two-register types/],
      [pt({ modbus: { table: 'holding', address: 0, type: 'int64' } }), /type must be one of/],
      [pt({ modbus: { table: 'holding', address: 0, unit: 300 } }), /unit must be a whole number from 0 to 255/],
      [pt({ bit: 16 }), /bit must be a whole number from 0 to 15/],
      [pt({ scale: 0 }), /scale must not be 0/],
      [pt({ invert: true }), /invert is only for kind "occupancy"/],
      [pt({ states: { '3': 'broken' } }), /states\["3"\] must be one of running, stopped, faulted, blocked/],
      [pt({ reason: { modbus: { table: 'coil', address: 1 } } }), /a reason is a whole-number code in a register/],
      [pt({ reason: {} }), /reason: give one of modbus or opcua/],
      [pt({ opcua: { field: 'f', node: 'x' }, modbus: undefined }), /unknown key "node"/],
      [pt({ opcua: { publisher: 'p' }, modbus: undefined }), /give one of field or nodeId/],
      [{ ...base, modbus: { host: 'h', maxRegisters: 200 }, points: pt({}).points }, /maxRegisters must be a whole number from 1 to 125/],
      [{ ...base, modbus: { host: 'h', maxBits: 2001 }, points: pt({}).points }, /maxBits must be a whole number from 1 to 2000/],
      [{ ...base, modbus: { host: 'h', every: 0 }, points: pt({}).points }, /every must be seconds from 0.01/],
      [{ ...base, modbus: { host: 'h', maxRegisters: 1 }, points: pt({ modbus: { table: 'holding', address: 0, type: 'float32' } }).points }, /needs modbus.maxRegisters of 2 or more/],
      [{ version: 1, source: 's', points: pt({}).points }, /need a "modbus" section/],
      [{ ...base, points: [...pt({}).points, ...pt({}).points] }, /points\[0\] already makes state messages for this tag/],
      [{ ...base, opcua: { url: 'http://x', topics: ['t'] }, points: pt({}).points }, /opcua.url must be a ws:\/\/ or wss:\/\/ URL/],
      [{ ...base, points: Array.from({ length: BRIDGE_LIMITS.points + 1 }, () => pt({}).points[0]) }, /more than the 10000 a bridge map may hold/],
    ];
    for (const [m, re] of bad) expect(validateBridgeMap(m).join('\n'), JSON.stringify(m)?.slice(0, 200)).toMatch(re);
  });
});

describe('the message emitter', () => {
  const map = (points: BridgeMap['points'], heartbeat?: number): BridgeMap => ({ version: 1, source: 'plc-e', ...(heartbeat ? { heartbeat } : {}), points });
  const st = { kind: 'state', tag: 'CV1', modbus: { table: 'holding', address: 0 } } as const;

  it('sends only changes, with a source, a rising seq and a timestamp, and maps state codes', () => {
    let now = 1000;
    const out: ControllerMessage[] = [];
    const e = new BridgeEmitter(map([{ ...st, states: { '1': 'running', '3': 'faulted' } }]), { onMessage: (m) => out.push(m), now: () => now });
    expect(e.offer(0, 1)).toBe('sent');
    expect(e.offer(0, 1)).toBe('same');
    now = 1001.5;
    expect(e.offer(0, 3)).toBe('sent');
    expect(e.offer(0, 7)).toBe('problem');
    expect(out).toEqual([
      { source: 'plc-e', seq: 0, t: 1000, kind: 'state', tag: 'CV1', state: 'running' },
      { source: 'plc-e', seq: 1, t: 1001.5, kind: 'state', tag: 'CV1', state: 'faulted' },
    ]);
    for (const m of out) expect(checkControllerMessage(m)).toBeNull();
    expect(e.stats).toEqual({ messages: 2, heartbeats: 0, unchanged: 1, problems: 1 });
    expect(e.problems[0]).toMatchObject({ point: 'CV1', reason: expect.stringMatching(/state code 7 is not in the point's states \(1, 3\)/) });
  });

  it('without states, sends the code for the controller mapping; reasons, none and invert', () => {
    const out: ControllerMessage[] = [];
    const e = new BridgeEmitter(
      map([
        { ...st, reason: { modbus: { table: 'holding', address: 1 }, reasons: { '7': 'E07' } } },
        { kind: 'occupancy', tag: 'PE', modbus: { table: 'discrete', address: 0 }, invert: true },
        { kind: 'counter', counter: 'ship.consumed', modbus: { table: 'holding', address: 2 }, scale: 2 },
      ]),
      { onMessage: (m) => out.push(m), now: () => 5 },
    );
    e.offer(0, 3, 7);
    e.offer(0, 3, 9);
    e.offer(0, 1, 0);
    e.offer(1, true);
    e.offer(1, false);
    e.offer(2, 21);
    expect(out.map(({ source, seq, t, ...m }) => m)).toEqual([
      { kind: 'state', tag: 'CV1', state: 3, reason: 'E07' },
      { kind: 'state', tag: 'CV1', state: 3, reason: 9 },
      { kind: 'state', tag: 'CV1', state: 1 },
      { kind: 'occupancy', tag: 'PE', occupied: false },
      { kind: 'occupancy', tag: 'PE', occupied: true },
      { kind: 'counter', counter: 'ship.consumed', value: 42 },
    ]);
  });

  it('re-sends everything on the heartbeat, and after forget', () => {
    let now = 0;
    const out: ControllerMessage[] = [];
    const e = new BridgeEmitter(map([st, { ...st, tag: 'CV2' }], 10), { onMessage: (m) => out.push(m), now: () => now, seqStart: 50 });
    e.offer(0, 1);
    e.offer(1, 1);
    now = 9;
    expect(e.tick()).toBe(0);
    now = 10;
    expect(e.tick()).toBe(2);
    expect(e.offer(0, 1)).toBe('same');
    e.forget();
    expect(e.offer(0, 1)).toBe('sent');
    expect(out.map((m) => [m.seq, m.tag, m.t])).toEqual([
      [50, 'CV1', 0],
      [51, 'CV2', 0],
      [52, 'CV1', 10],
      [53, 'CV2', 10],
      [54, 'CV1', 10],
    ]);
    expect(e.stats.heartbeats).toBe(2);
  });

  it('counts an onMessage that throws, and never sends what LiveConveyor would refuse', () => {
    const e = new BridgeEmitter(map([{ ...st, reason: { modbus: { table: 'holding', address: 1 } } }]), {
      onMessage: () => {
        throw new Error('boom');
      },
    });
    expect(e.offer(0, 1)).toBe('sent');
    expect(e.problems.at(-1)?.reason).toMatch(/onMessage threw: boom/);
    expect(e.offer(0, 3, 'x'.repeat(600))).toBe('problem');
    expect(e.problems.at(-1)?.reason).toMatch(/reason text longer than 500/);
  });
});

describe('Modbus frames', () => {
  it('builds read requests and refuses any function that writes', () => {
    expect([...modbusReadRequest(0x0102, 1, 3, 0x0010, 2)]).toEqual([1, 2, 0, 0, 0, 6, 1, 3, 0, 0x10, 0, 2]);
    for (const fc of [5, 6, 15, 16, 22, 23, 0, 8]) expect(() => modbusReadRequest(1, 1, fc, 0, 1)).toThrow(/is not a read .* never writes/);
    expect(() => modbusReadRequest(1, 1, 3, 0, 126)).toThrow(/quantity must be 1 to 125/);
    expect(() => modbusReadRequest(1, 1, 1, 0, 2001)).toThrow(/quantity must be 1 to 2000/);
    expect(() => modbusReadRequest(1, 1, 3, 65535, 2)).toThrow(/outside 0 to 65535/);
    expect(MODBUS_READ_FUNCTIONS).toEqual([1, 2, 3, 4]);
  });

  it('reads frames that arrive in pieces, and refuses ones that break the protocol', () => {
    const reply = new Uint8Array([0, 7, 0, 0, 0, 7, 1, 3, 4, 0x12, 0x34, 0x56, 0x78]);
    for (let n = 0; n < reply.length; n++) expect(parseModbusFrame(reply.slice(0, n))).toBeNull();
    const got = parseModbusFrame(new Uint8Array([...reply, 9, 9]));
    expect(got?.size).toBe(13);
    expect(got?.frame.tid).toBe(7);
    const req = { unit: 1, table: 'holding', fc: 3, address: 0, quantity: 2 } as const;
    expect(readModbusResponse(got!.frame, req)).toEqual({ registers: [0x1234, 0x5678] });
    expect(() => parseModbusFrame(new Uint8Array([0, 1, 0, 1, 0, 3, 1, 3, 0]))).toThrow(ModbusFrameError);
    expect(() => parseModbusFrame(new Uint8Array([0, 1, 0, 0, 1, 0, 1, 3]))).toThrow(/declaring 256 bytes/);
    expect(() => parseModbusFrame(new Uint8Array([0, 1, 0, 0, 0, 1, 1, 3]))).toThrow(/declaring 1 bytes/);
    expect(() => readModbusResponse({ tid: 1, unit: 2, pdu: new Uint8Array([3, 4, 0, 0, 0, 0]) }, req)).toThrow(/from unit 2/);
    expect(() => readModbusResponse({ tid: 1, unit: 1, pdu: new Uint8Array([4, 4, 0, 0, 0, 0]) }, req)).toThrow(/function 4 to a request with function 3/);
    expect(() => readModbusResponse({ tid: 1, unit: 1, pdu: new Uint8Array([3, 2, 0, 0]) }, req)).toThrow(/4 expected/);
    expect(readModbusResponse({ tid: 1, unit: 1, pdu: new Uint8Array([0x83, 2]) }, req)).toEqual({ exception: 2 });
    const bits = readModbusResponse({ tid: 1, unit: 1, pdu: new Uint8Array([2, 2, 0b10000101, 0b1]) }, { unit: 1, table: 'discrete', fc: 2, address: 0, quantity: 9 });
    expect(bits).toEqual({ bits: [true, false, true, false, false, false, false, true, true] });
  });

  it('plans reads: joins neighbours within the limits, by unit and table', () => {
    const plan = planModbusReads([
      { table: 'holding', address: 0 },
      { table: 'holding', address: 1 },
      { table: 'holding', address: 3, type: 'uint32' },
      { table: 'holding', address: 10 },
      { table: 'coil', address: 5 },
      { table: 'coil', address: 6 },
      { table: 'holding', address: 0, unit: 2 },
    ]);
    expect(plan.map((r) => [r.unit, r.table, r.fc, r.address, r.quantity])).toEqual([
      [1, 'coil', 1, 5, 2],
      [1, 'holding', 3, 0, 2],
      [1, 'holding', 3, 3, 2],
      [1, 'holding', 3, 10, 1],
      [2, 'holding', 3, 0, 1],
    ]);
    expect(planModbusReads([{ table: 'holding', address: 0 }, { table: 'holding', address: 3 }], { gap: 2 }).map((r) => r.quantity)).toEqual([4]);
    const many = Array.from({ length: 300 }, (_, i) => ({ table: 'input' as const, address: i }));
    expect(planModbusReads(many).map((r) => r.quantity)).toEqual([125, 125, 50]);
    expect(planModbusReads(many, { maxRegisters: 100 }).map((r) => r.quantity)).toEqual([100, 100, 100]);
    const bits = Array.from({ length: 2500 }, (_, i) => ({ table: 'coil' as const, address: i }));
    expect(planModbusReads(bits).map((r) => r.quantity)).toEqual([2000, 500]);
  });
});

describe('the Modbus poller against a simulated PLC', () => {
  const points: BridgeMap['points'] = [
    { kind: 'state', tag: 'CV1', modbus: { table: 'holding', address: 0 }, states: { '1': 'running', '3': 'faulted' } },
    { kind: 'occupancy', tag: 'PE1', modbus: { table: 'coil', address: 2 } },
    { kind: 'occupancy', tag: 'PE2', modbus: { table: 'discrete', address: 7 } },
    { kind: 'counter', counter: 'ship.consumed', modbus: { table: 'input', address: 100, type: 'uint32', order: 'CDAB' } },
    { kind: 'counter', counter: 'speed', modbus: { table: 'input', address: 102, type: 'float32' } },
    { kind: 'counter', counter: 'temp', modbus: { table: 'holding', address: 5, type: 'int16' }, scale: 0.1 },
  ];

  it('reads all four tables, sends only changes, and sends only read functions', async () => {
    const { plc, poller, msgs } = await plcAndPoller({ points });
    plc.set('holding', 0, 1);
    plc.set('coil', 2, true);
    plc.setValue('input', 100, 123456, 'uint32', 'CDAB');
    plc.setValue('input', 102, 1.25, 'float32');
    plc.setValue('holding', 5, -42, 'int16');
    poller.start();
    await poller.opened();
    expect(await poller.poll()).toBe(6);
    expect(msgs.map(({ source, seq, t, ...m }) => m)).toEqual([
      { kind: 'state', tag: 'CV1', state: 'running' },
      { kind: 'occupancy', tag: 'PE1', occupied: true },
      { kind: 'occupancy', tag: 'PE2', occupied: false },
      { kind: 'counter', counter: 'ship.consumed', value: 123456 },
      { kind: 'counter', counter: 'speed', value: 1.25 },
      { kind: 'counter', counter: 'temp', value: -4.2 },
    ]);
    expect(msgs.map((m) => m.seq)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(await poller.poll()).toBe(0);
    plc.set('holding', 0, 3);
    plc.set('discrete', 7, true);
    expect(await poller.poll()).toBe(2);
    expect(msgs.slice(6).map((m) => [m.tag, m.state ?? m.occupied])).toEqual([
      ['CV1', 'faulted'],
      ['PE2', true],
    ]);
    expect(poller.stats).toMatchObject({ polls: 3, requests: 15, replies: 15, exceptions: 0, timeouts: 0, malformed: 0, unchanged: 10 });
    expect(new Set(plc.received.map((r) => r.fc))).toEqual(new Set([1, 2, 3, 4]));
    for (const r of plc.received) expect(MODBUS_READ_FUNCTIONS).toContain(r.fc);
  });

  it('an exception reply is reported by address, and the other tables are still read', async () => {
    const { plc, poller, msgs } = await plcAndPoller({ points });
    plc.set('holding', 0, 1);
    plc.faults = { exception: { code: 2, table: 'input' } };
    poller.start();
    await poller.opened();
    await poller.poll();
    expect(poller.stats.exceptions).toBe(1);
    expect(poller.problems.map((p) => p.reason)).toEqual(['unit 1 input 100-103: exception 2 (illegal data address)']);
    expect(msgs.map((m) => m.tag ?? m.counter)).toEqual(['CV1', 'PE1', 'PE2', 'temp']);
    plc.faults = {};
    await poller.poll();
    expect(msgs.map((m) => m.tag ?? m.counter).slice(4)).toEqual(['ship.consumed', 'speed']);
  });

  it('a reply in single bytes is read whole', async () => {
    const { plc, poller, msgs } = await plcAndPoller({ points });
    plc.faults = { split: 1 };
    plc.setValue('input', 100, 0xfedcba98, 'uint32', 'CDAB');
    poller.start();
    await poller.opened();
    await poller.poll();
    expect(msgs.find((m) => m.counter === 'ship.consumed')?.value).toBe(0xfedcba98);
    expect(poller.stats.malformed).toBe(0);
  });

  it('times out a slow reply, drops it when it comes late, and reconnects after timeouts in a row', async () => {
    const { plc, poller, msgs } = await plcAndPoller({ points: points.slice(0, 1) }, { timeout: 0.05, timeoutsBeforeReconnect: 2 });
    poller.start();
    await poller.opened();
    plc.faults = { delay: 120 };
    await poller.poll();
    expect(poller.stats.timeouts).toBe(1);
    expect(poller.problems.at(-1)?.reason).toMatch(/unit 1 holding 0: no reply within 0.05 s/);
    await sleep(100);
    expect(poller.stats.stale).toBe(1);
    expect(msgs).toHaveLength(0);
    await poller.poll();
    expect(poller.stats.timeouts).toBe(2);
    await until(() => poller.stats.reconnects >= 1 && poller.connected, 4000, 'reconnect');
    expect(poller.problems.map((p) => p.reason).join('\n')).toMatch(/2 requests in a row had no reply .* reconnecting/);
    plc.faults = {};
    plc.set('holding', 0, 1);
    await poller.poll();
    expect(msgs.map((m) => m.state)).toEqual(['running']);
  });

  it('a reply with the wrong transaction id is dropped, not taken as the answer', async () => {
    const { plc, poller, msgs } = await plcAndPoller({ points: points.slice(0, 1) }, { timeout: 0.08 });
    plc.set('holding', 0, 1);
    poller.start();
    await poller.opened();
    plc.faults = { wrongTid: true };
    await poller.poll();
    expect(poller.stats).toMatchObject({ stale: 1, timeouts: 1, replies: 0 });
    expect(msgs).toHaveLength(0);
    await poller.poll();
    expect(msgs).toHaveLength(1);
  });

  it('garbage closes the connection and it is opened again; values are sent again after a reconnect', async () => {
    const { plc, poller, msgs, status } = await plcAndPoller({ points: points.slice(0, 1) });
    plc.set('holding', 0, 1);
    poller.start();
    await poller.opened();
    await poller.poll();
    expect(msgs).toHaveLength(1);
    plc.faults = { garbage: [0, 1, 0, 9, 0, 3, 1, 3, 0] };
    await poller.poll();
    expect(poller.stats.malformed).toBe(1);
    expect(poller.problems.map((p) => p.reason).join('\n')).toMatch(/malformed frame .* protocol id 9 .* reconnecting/);
    await until(() => poller.stats.connects >= 2 && poller.connected, 4000, 'reconnect');
    await poller.poll();
    // The same value, sent again: the receiver may have missed changes while the link was down.
    expect(msgs.map((m) => [m.seq, m.state])).toEqual([
      [0, 'running'],
      [1, 'running'],
    ]);
    expect(status.some((s) => s.startsWith('closed'))).toBe(true);
  });

  it('a dropped connection is retried with backoff until the PLC is back', async () => {
    const { plc, poller } = await plcAndPoller({ points: points.slice(0, 1) }, { retry: { min: 0.02, max: 0.08 } });
    poller.start();
    await poller.opened();
    const port = plc.port;
    await plc.close();
    await until(() => !poller.connected, 2000, 'close');
    await sleep(400);
    // Doubling from 20 ms to at most 80 ms: about 6 attempts in 400 ms, not 20.
    const tries = poller.stats.reconnects;
    expect(tries).toBeGreaterThanOrEqual(2);
    expect(tries).toBeLessThanOrEqual(9);
    const again = new SimulatedModbusPlc({ port });
    await again.listen();
    cleanup.push(() => again.close());
    await until(() => poller.connected, 3000, 'reconnect to the new PLC');
    again.set('holding', 0, 3);
    expect(await poller.poll()).toBe(1);
  });

  it('a poll while one is running is skipped, and requests stay within maxRegisters', async () => {
    const { plc, poller } = await plcAndPoller({ points }, { maxRegisters: 2, timeout: 1 });
    poller.start();
    await poller.opened();
    plc.faults = { delay: 30 };
    const a = poller.poll();
    expect(await poller.poll()).toBe(0);
    await a;
    expect(poller.stats.overruns).toBe(1);
    for (const r of plc.received) if (r.fc >= 3) expect(r.quantity).toBeLessThanOrEqual(2);
    expect(poller.requests.map((r) => [r.table, r.address, r.quantity])).toEqual([
      ['coil', 2, 1],
      ['discrete', 7, 1],
      ['holding', 0, 1],
      ['holding', 5, 1],
      ['input', 100, 2],
      ['input', 102, 2],
    ]);
  });

  it('checks its options and map, naming the problem', () => {
    const map: BridgeMap = { version: 1, source: 's', modbus: { host: 'h' }, points: points.slice(0, 1) };
    expect(() => new ModbusPoller(map, {} as never)).toThrow(/give onMessage, live/);
    expect(() => new ModbusPoller(map, { onMessage: () => {}, pots: 1 } as never)).toThrow(/unknown option "pots"/);
    expect(() => new ModbusPoller(map, { onMessage: () => {}, port: 0 })).toThrow(/port must be 1 to 65535/);
    expect(() => new ModbusPoller({ ...map, modbus: undefined } as never, { onMessage: () => {} })).toThrow(/need a "modbus" section/);
    expect(() => new ModbusPoller({ ...map, points: [{ ...points[0]!, bit: 99 }] }, { onMessage: () => {} })).toThrow(/bit must be a whole number from 0 to 15/);
    expect(() => new SimulatedModbusPlc({ units: [300] })).toThrow(/units must be/);
  });
});

describe('end to end: the simulated PLC jams a conveyor and faults the palletizer; shadow mode raises the alarms', () => {
  it('main2 jammed and the palletizer cell faulted in the plant only', async () => {
    const plc = new SimulatedModbusPlc();
    await plc.listen();
    cleanup.push(() => plc.close());
    const sim = new Simulation({ seed: 1 });
    buildScenario(sim, PALLETIZER_HUB);
    const alarms: string[] = [];
    const live = new LiveConveyor(sim, { id: 'live', mode: 'shadow', map: CONTROLLER_MAP, faultAfter: 5, zoneAfter: 1e6, staleAfter: 1e6, onAlarm: (a) => alarms.push(`${a.kind} ${a.target} ${a.side}`) });
    const sent: ControllerMessage[] = [];
    const map: BridgeMap = { ...MODBUS_MAP, modbus: { ...MODBUS_MAP.modbus!, every: 3600 } };
    const poller = new ModbusPoller(map, { live, onMessage: (m) => sent.push(m), port: plc.port });
    cleanup.push(() => poller.stop());
    for (const r of [0, 1, 2, 3]) plc.set('holding', r, 1);
    plc.set('holding', 10, 12);
    plc.set('input', 30, 3);
    plc.set('discrete', 4, true); // CV04's eye: beam made, so clear
    poller.start();
    await poller.opened();
    await poller.poll();
    sim.advanceTo(60);
    expect(live.stats.invalid + live.stats.unknown).toBe(0);
    expect(alarms).toEqual([]);

    // The PLC reports the jam on main2 (state 3, fault 7 → "E07" → the mapping's text).
    plc.set('holding', 3, 3);
    plc.set('holding', 4, 7);
    await poller.poll();
    sim.advanceTo(70);
    expect(alarms).toEqual(['equipment main2 plant-only']);
    expect(live.equipment.find((e) => e.target === 'main2')).toMatchObject({ state: 'faulted', reason: 'Jam at photo-eye PE-41', tag: 'HUB1.CV04.STATE' });

    // The palletizer cell faults (input register 30 = 4, reason 5).
    plc.set('input', 30, 4);
    plc.set('input', 31, 5);
    await poller.poll();
    sim.advanceTo(80);
    expect(alarms).toEqual(['equipment main2 plant-only', 'equipment pal plant-only']);
    expect(live.equipment.find((e) => e.target === 'pal')).toMatchObject({ kind: 'station', state: 'faulted', reason: 'Stretch wrapper fault' });

    // Both back: the alarms clear.
    plc.set('holding', 3, 1);
    plc.set('holding', 4, 0);
    plc.set('input', 30, 2);
    plc.set('input', 31, 0);
    await poller.poll();
    sim.advanceTo(85);
    expect(live.activeAlarms).toEqual([]);
    expect(live.stats).toMatchObject({ invalid: 0, unknown: 0, duplicate: 0, outOfOrder: 0 });
    expect(live.stats.applied).toBe(sent.length);
    expect(new Set(plc.received.map((r) => r.fc))).toEqual(new Set([2, 3, 4]));
  });
});

describe('round 12 review: a fault reason that could not be read, and a 1-byte reply', () => {
  it('a state whose reason register fails is not sent without its reason', async () => {
    const points: BridgeMap['points'] = [
      { kind: 'state', node: 'belt', modbus: { table: 'holding', address: 0 }, states: { '1': 'running', '3': 'faulted' }, reason: { modbus: { table: 'holding', address: 20 }, reasons: { '7': 'Jam' } } },
    ];
    const { plc, poller, msgs } = await plcAndPoller({ points });
    plc.set('holding', 0, 3);
    plc.set('holding', 20, 7);
    poller.start();
    await poller.opened();
    expect(poller.requests).toHaveLength(2);
    await poller.poll();
    plc.faults = { exception: { code: 6, table: 'holding', from: 20, to: 20 } };
    expect(await poller.poll()).toBe(0);
    plc.set('holding', 0, 1); // it changed, but its reason is not known this poll
    expect(await poller.poll()).toBe(0);
    plc.faults = {};
    plc.set('holding', 20, 0);
    await poller.poll();
    expect(msgs.map((m) => `${m.state} ${m.reason}`)).toEqual(['faulted Jam', 'running undefined']);
    expect(poller.stats.exceptions).toBe(2);
  });

  it('a 1-byte reply names the bytes it sent, not -1', () => {
    const req = { unit: 1, table: 'holding', fc: 3, address: 0, quantity: 2 } as const;
    expect(() => readModbusResponse({ tid: 1, unit: 1, pdu: new Uint8Array([3]) }, req)).toThrow('a reply of 0 data bytes (0 sent) to a read of 2 registers (4 expected)');
  });
});
