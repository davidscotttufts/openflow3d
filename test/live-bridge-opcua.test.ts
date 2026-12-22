// openflow3d/live/node: the OPC UA PubSub JSON bridge (Part 14) over MQTT.
// Values in the reversible and non-reversible forms, status codes,
// timestamps and metadata; matching by publisher, writer group, dataset
// writer and field name or node id; ordering, malformed input and limits; the
// recorded example stream played into shadow mode; and a connection through
// the library's own MQTT client.
import { describe, expect, it } from 'vitest';
import { Simulation, buildScenario } from '../src/core/index.js';
import { LiveConveyor, type ControllerMap, type ControllerMessage, checkControllerMessage, parseControllerRecording } from '../src/live/index.js';
import { BRIDGE_LIMITS, type BridgeMap, OpcUaPubSubBridge, parseOpcUaPubSub, statusSeverity, unwrapPubSubValue } from '../src/live/node/index.js';

const mod = (m: string) => import(m) as Promise<any>;
const { readFileSync } = await mod('node:fs');
const read = (f: string): string => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const OPCUA_MAP: BridgeMap = JSON.parse(read('examples/live/parcel-hub-opcua.json'));
const CONTROLLER_MAP: ControllerMap = JSON.parse(read('examples/live/parcel-hub-map.json'));
const PALLETIZER_HUB = JSON.parse(read('examples/live/parcel-hub-palletizer.json'));
const RECORDING = parseControllerRecording(read('examples/live/parcel-hub-opcua.jsonl'));

const nm = (msgs: unknown[], extra: Record<string, unknown> = {}) => ({ MessageId: 'x', MessageType: 'ua-data', PublisherId: 'pub-1', WriterGroupName: 'G1', Messages: msgs, ...extra });
const dsm = (payload: unknown, extra: Record<string, unknown> = {}) => ({ DataSetWriterId: 5, SequenceNumber: 1, Payload: payload, ...extra });

function bridge(points: BridgeMap['points'], extra: Partial<BridgeMap> = {}) {
  const msgs: ControllerMessage[] = [];
  const b = new OpcUaPubSubBridge({ version: 1, source: 'plc-u', points, ...extra }, { onMessage: (m) => msgs.push(m), now: () => 1000 });
  return { b, msgs, bodies: () => msgs.map(({ source, seq, t, ...m }) => m) };
}

describe('OPC UA PubSub JSON values', () => {
  it('unwraps plain values, Variants (1.04 and 1.05) and DataValues with status and timestamp', () => {
    expect(unwrapPubSubValue(3)).toEqual({ value: 3, status: 0 });
    expect(unwrapPubSubValue(true)).toEqual({ value: true, status: 0 });
    expect(unwrapPubSubValue('E07')).toEqual({ value: 'E07', status: 0 });
    expect(unwrapPubSubValue({ Type: 6, Body: 3 })).toEqual({ value: 3, status: 0 });
    expect(unwrapPubSubValue({ Type: 8, Body: '9007199254' })).toEqual({ value: '9007199254', status: 0 });
    expect(unwrapPubSubValue({ UaType: 1, Value: false })).toEqual({ value: false, status: 0 });
    expect(unwrapPubSubValue({ Value: { Type: 6, Body: 4 }, StatusCode: 0x80000000, SourceTimestamp: '2026-01-01T00:00:10.500Z' })).toEqual({ value: 4, status: 0x80000000, t: 1767225610.5 });
    expect(unwrapPubSubValue({ Value: 7, Status: { Code: 0x40000000, Symbol: 'Uncertain' } })).toEqual({ value: 7, status: 0x40000000 });
    expect(unwrapPubSubValue({ Value: 7, Status: { Symbol: 'BadOutOfService' } })).toEqual({ value: 7, status: 0x80000000 });
    expect(unwrapPubSubValue({ Value: 7, ServerTimestamp: '2026-01-01T00:00:00Z' })).toEqual({ value: 7, status: 0, t: 1767225600 });
    expect(unwrapPubSubValue({ Value: 7, SourceTimestamp: 'yesterday' })).toEqual({ value: 7, status: 0 });
    expect(unwrapPubSubValue([1, 2])).toMatch(/an array/);
    expect(unwrapPubSubValue({ Type: 6, Body: [1, 2] })).toMatch(/an array/);
    expect(unwrapPubSubValue({ Type: 6, Body: [1, 2, 3, 4], Dimensions: [2, 2] })).toMatch(/an array|a matrix/);
    expect(unwrapPubSubValue({ UaType: 6, Value: [1] })).toMatch(/an array/);
    expect(unwrapPubSubValue({ Value: 1, StatusCode: 'bad' })).toMatch(/status code/);
    expect(unwrapPubSubValue({ X: 1, Y: 2 })).toMatch(/not a Variant or a DataValue/);
    expect(statusSeverity(0)).toBe('good');
    expect(statusSeverity(0x40000000)).toBe('uncertain');
    expect(statusSeverity(0x80340000)).toBe('bad');
    expect(statusSeverity(0xc0000000)).toBe('bad');
  });

  it('reads a NetworkMessage, a lone DataSetMessage, a list, metadata, text and bytes', () => {
    const one = parseOpcUaPubSub(nm([dsm({ A: 1 }, { Timestamp: '2026-01-01T00:00:01Z', MetaDataVersion: { MajorVersion: 2, MinorVersion: 0 } })]));
    expect(one.problems).toEqual([]);
    expect(one.dataSets).toEqual([{ type: 'keyframe', status: 0, publisher: 'pub-1', writerGroup: 'G1', dataSetWriterId: 5, sequence: 1, t: 1767225601, metaDataVersion: 2, fields: { A: { value: 1, status: 0 } } }]);
    expect(parseOpcUaPubSub(dsm({ A: 1 }, { PublisherId: 42, MessageType: 'ua-deltaframe' })).dataSets[0]).toMatchObject({ type: 'deltaframe', publisher: '42' });
    expect(parseOpcUaPubSub([dsm({ A: 1 }), dsm({ B: 2 }, { DataSetWriterId: 6 })]).dataSets.map((d) => d.dataSetWriterId)).toEqual([5, 6]);
    expect(parseOpcUaPubSub(JSON.stringify(nm([dsm({ A: 1 })]))).dataSets).toHaveLength(1);
    expect(parseOpcUaPubSub(new TextEncoder().encode(JSON.stringify(nm([dsm({ A: 1 })])))).dataSets).toHaveLength(1);
    const md = parseOpcUaPubSub(RECORDING[0]!.payload);
    expect(md.dataSets[0]).toMatchObject({ type: 'metadata', publisher: 'hub1-plc-b', dataSetWriterId: 20, metaData: { version: 1, fields: [{ name: 'PalState', nodeId: 'ns=3;s=Hub1.Pal.State', builtInType: 6 }, { name: 'PalFault', nodeId: 'ns=3;s=Hub1.Pal.Fault' }] } });
    expect(parseOpcUaPubSub(nm([dsm(undefined, { MessageType: 'ua-keepalive' })])).dataSets[0]).toMatchObject({ type: 'keepalive', fields: {} });
  });

  it('lists what it cannot read, and never throws', () => {
    const bad: [unknown, RegExp][] = [
      ['PLC-B alive', /not JSON/],
      [42, /not an OPC UA PubSub message/],
      [{ Hello: 1 }, /no Messages, Payload or MetaData/],
      [nm([dsm({ A: 1 })], { MessageType: 'ua-discovery' }), /MessageType "ua-discovery"/],
      [nm('x' as never), /Messages must be a list/],
      [nm([dsm({ A: 1 }, { MessageType: 'ua-chunk' })]), /is not ua-keyframe, ua-deltaframe/],
      [nm([dsm([1, 2])]), /Payload must be an object/],
      [nm([dsm(undefined)]), /a keyframe with no Payload/],
      [nm([dsm({ A: 1 }, { DataSetWriterId: -1 })]), /DataSetWriterId must be a whole number/],
      [nm([dsm({ A: 1 }, { Status: 'Good' })]), /Status is not a status code/],
      [nm([dsm({ A: [1, 2] })]), /Messages\[0\]\.A: an array/],
      [nm([dsm({ ['x'.repeat(201)]: 1 })]), /a field name of 201 characters/],
      [nm([7]), /a DataSetMessage must be an object/],
      [{ MessageType: 'ua-metadata', PublisherId: 'p' }, /no MetaData object/],
      ['x'.repeat(BRIDGE_LIMITS.pubsubText + 1), /over the 1048576 accepted/],
      [nm(Array.from({ length: BRIDGE_LIMITS.dataSetMessages + 1 }, () => dsm({ A: 1 }))), /1001 DataSetMessages is over the 1000 accepted/],
      [nm([dsm(Object.fromEntries(Array.from({ length: BRIDGE_LIMITS.fields + 1 }, (_, i) => [`f${i}`, i])))]), /10001 fields is over the 10000 accepted/],
    ];
    for (const [p, re] of bad) {
      let r: ReturnType<typeof parseOpcUaPubSub> | undefined;
      expect(() => (r = parseOpcUaPubSub(p))).not.toThrow();
      expect(r!.problems.join('\n'), JSON.stringify(p)?.slice(0, 120)).toMatch(re);
    }
  });
});

describe('the OPC UA PubSub bridge', () => {
  const state = { kind: 'state' as const, tag: 'CV1', opcua: { publisher: 'pub-1', dataSetWriter: 5, field: 'CV1_State' }, states: { '1': 'running', '3': 'faulted' } };

  it('matches by publisher, writer group, writer id or name, and field; others are unmatched', () => {
    const { b, bodies } = bridge([
      state,
      { kind: 'counter', counter: 'c1', opcua: { publisher: 'pub-1', writerGroup: 'G1', dataSetWriter: 'Cell', field: 'Count' } },
      { kind: 'occupancy', tag: 'PE', opcua: { field: 'PE' } },
    ]);
    expect(b.feed(nm([dsm({ CV1_State: 1, PE: true }), dsm({ Count: 7 }, { DataSetWriterId: 9, DataSetWriterName: 'Cell' })]))).toBe(3);
    expect(bodies()).toEqual([
      { kind: 'state', tag: 'CV1', state: 'running' },
      { kind: 'counter', counter: 'c1', value: 7 },
      { kind: 'occupancy', tag: 'PE', occupied: true },
    ]);
    // Another publisher, writer or group: not ours (the field "PE" matches any publisher, though).
    expect(b.feed(nm([dsm({ CV1_State: 3 })], { PublisherId: 'pub-2' }))).toBe(0);
    expect(b.feed(nm([dsm({ CV1_State: 3 }, { DataSetWriterId: 6 })]))).toBe(0);
    expect(b.feed(nm([dsm({ Count: 8 }, { DataSetWriterId: 9, DataSetWriterName: 'Cell', SequenceNumber: 2 })], { WriterGroupName: 'G2' }))).toBe(0);
    expect(b.stats.unmatched).toBe(3);
  });

  it('a delta frame updates only its fields; values are sent only on change', () => {
    const { b, bodies } = bridge([state, { kind: 'occupancy', tag: 'PE', opcua: { publisher: 'pub-1', dataSetWriter: 5, field: 'PE' } }]);
    b.feed(nm([dsm({ CV1_State: 1, PE: false })]));
    expect(b.feed(nm([dsm({ PE: true }, { SequenceNumber: 2, MessageType: 'ua-deltaframe' })]))).toBe(1);
    expect(b.feed(nm([dsm({ CV1_State: 1, PE: true }, { SequenceNumber: 3 })]))).toBe(0);
    expect(bodies().map((m) => m.state ?? m.occupied)).toEqual(['running', false, true]);
    expect(b.stats.unchanged).toBe(2);
  });

  it('a delta frame with only the reason keeps the state it had', () => {
    const { b, bodies } = bridge([{ ...state, reason: { opcua: { publisher: 'pub-1', dataSetWriter: 5, field: 'CV1_Fault' }, reasons: { '7': 'Jam' } } }]);
    b.feed(nm([dsm({ CV1_State: 3, CV1_Fault: 0 })]));
    b.feed(nm([dsm({ CV1_Fault: 7 }, { SequenceNumber: 2, MessageType: 'ua-deltaframe' })]));
    b.feed(nm([dsm({ CV1_State: 1 }, { SequenceNumber: 3, MessageType: 'ua-deltaframe' })]));
    expect(bodies()).toEqual([
      { kind: 'state', tag: 'CV1', state: 'faulted' },
      { kind: 'state', tag: 'CV1', state: 'faulted', reason: 'Jam' },
      { kind: 'state', tag: 'CV1', state: 'running', reason: 'Jam' },
    ]);
  });

  it('orders by SequenceNumber per writer: duplicates and late ones are dropped; a restart is not', () => {
    const { b, bodies } = bridge([state]);
    b.feed(nm([dsm({ CV1_State: 1 }, { SequenceNumber: 10 })]));
    b.feed(nm([dsm({ CV1_State: 3 }, { SequenceNumber: 10 })]));
    b.feed(nm([dsm({ CV1_State: 3 }, { SequenceNumber: 9 })]));
    expect(b.stats).toMatchObject({ duplicate: 1, outOfOrder: 1 });
    expect(bodies().map((m) => m.state)).toEqual(['running']);
    b.feed(nm([dsm({ CV1_State: 3 }, { SequenceNumber: 5000 })]));
    b.feed(nm([dsm({ CV1_State: 1 }, { SequenceNumber: 0 })])); // the publisher restarted
    expect(bodies().map((m) => m.state)).toEqual(['running', 'faulted', 'running']);
  });

  it('a Bad value is not sent; an Uncertain one is; a Bad DataSetMessage is not used', () => {
    const { b, bodies } = bridge([state]);
    b.feed(nm([dsm({ CV1_State: { Value: 3, StatusCode: 0x80000000 } })]));
    expect(bodies()).toEqual([]);
    expect(b.stats.bad).toBe(1);
    expect(b.problems.at(-1)).toMatchObject({ point: 'CV1', reason: expect.stringMatching(/status Bad \(0x80000000\): the value is not known/) });
    b.feed(nm([dsm({ CV1_State: { Value: 3, StatusCode: { Code: 0x40000000, Symbol: 'Uncertain' } } }, { SequenceNumber: 2 })]));
    expect(bodies().map((m) => m.state)).toEqual(['faulted']);
    expect(b.stats.uncertain).toBe(1);
    b.feed(nm([dsm({ CV1_State: 1 }, { SequenceNumber: 3, Status: 0x80000000 })]));
    expect(bodies().map((m) => m.state)).toEqual(['faulted']);
    expect(b.stats.bad).toBe(2);
  });

  it('finds a field by node id, directly or through metadata, and warns when the metadata version differs', () => {
    const { b, bodies } = bridge([
      { kind: 'counter', counter: 'direct', opcua: { nodeId: 'ns=2;s=Line.Count' } },
      { kind: 'counter', counter: 'viaMeta', opcua: { publisher: 'pub-1', dataSetWriter: 5, nodeId: 'ns=2;i=1001' } },
    ]);
    b.feed(nm([dsm({ 'ns=2;s=Line.Count': 4, Speed: 1.5 })]));
    expect(bodies()).toEqual([{ kind: 'counter', counter: 'direct', value: 4 }]);
    b.feed({ MessageType: 'ua-metadata', PublisherId: 'pub-1', DataSetWriterId: 5, MetaData: { Name: 'Line', ConfigurationVersion: { MajorVersion: 3 }, Fields: [{ Name: 'Speed', BuiltInType: 11, Properties: [{ Key: 'NodeId', Value: 'ns=2;i=1001' }] }] } });
    b.feed(nm([dsm({ Speed: 1.5 }, { SequenceNumber: 2, MetaDataVersion: { MajorVersion: 2 } })]));
    expect(bodies().at(-1)).toEqual({ kind: 'counter', counter: 'viaMeta', value: 1.5 });
    expect(b.stats.metaDataMismatch).toBe(1);
    expect(b.problems.at(-1)?.reason).toMatch(/sent MetaDataVersion 2, the metadata heard is 3/);
  });

  it('uses the source timestamp, then the message timestamp, then the clock', () => {
    const { b, msgs } = bridge([state, { kind: 'counter', counter: 'n', opcua: { field: 'N' } }]);
    b.feed(nm([dsm({ CV1_State: { Value: 1, SourceTimestamp: '2026-01-01T00:00:05Z' }, N: 1 }, { Timestamp: '2026-01-01T00:00:06Z' })]));
    b.feed(nm([dsm({ N: 2 }, { SequenceNumber: 2 })]));
    expect(msgs.map((m) => m.t)).toEqual([1767225605, 1767225606, 1000]);
  });

  it('counts malformed payloads and keeps going; checks its options', () => {
    const { b, msgs } = bridge([state]);
    expect(b.feed('PLC-B alive')).toBe(0);
    expect(b.feed(new Uint8Array([0xff, 0x00]))).toBe(0);
    expect(b.stats.malformed).toBe(2);
    b.feed(nm([dsm({ CV1_State: 1 })]));
    expect(msgs).toHaveLength(1);
    const map: BridgeMap = { version: 1, source: 's', points: [state] };
    expect(() => new OpcUaPubSubBridge(map, {} as never)).toThrow(/give onMessage, live/);
    expect(() => new OpcUaPubSubBridge(map, { onMessage: () => {}, tick: 1 } as never)).toThrow(/unknown option "tick"/);
    expect(() => new OpcUaPubSubBridge({ ...map, points: [{ ...state, opcua: { publisher: 'p' } as never }] }, { onMessage: () => {} })).toThrow(/give one of field or nodeId/);
    expect(() => b.connect()).toThrow(/no broker URL/);
  });

  it('subscribes through connectMqtt and takes PUBLISH packets', () => {
    let sock: any;
    class FakeSocket {
      binaryType = '';
      readyState = 1;
      sent: Uint8Array[] = [];
      onopen: any = null;
      onmessage: any = null;
      onclose: any = null;
      onerror: any = null;
      constructor() {
        sock = this;
      }
      send(d: Uint8Array) {
        this.sent.push(d);
      }
      close() {}
    }
    const { b, bodies } = bridge([state], { opcua: { url: 'ws://broker:9001', topics: ['ua/json/#'] } });
    const conn = b.connect({ WebSocket: FakeSocket as never, reconnect: 0, keepAlive: 0, clientId: 'bridge-1' });
    sock.onopen();
    sock.onmessage({ data: new Uint8Array([0x20, 2, 0, 0]).buffer });
    // SUBSCRIBE with the map's topic.
    expect(new TextDecoder().decode(sock.sent[1])).toContain('ua/json/#');
    const topic = [...new TextEncoder().encode('ua/json/pub-1')];
    const body = [topic.length >> 8, topic.length & 255, ...topic, ...new TextEncoder().encode(JSON.stringify(nm([dsm({ CV1_State: 3 })])))];
    const len: number[] = [];
    for (let n = body.length; ; ) {
      len.push((n % 128) | (n >= 128 ? 128 : 0));
      n = Math.floor(n / 128);
      if (!n) break;
    }
    sock.onmessage({ data: new Uint8Array([0x30, ...len, ...body]).buffer });
    expect(bodies()).toEqual([{ kind: 'state', tag: 'CV1', state: 'faulted' }]);
    expect(conn.open).toBe(true);
    conn.close();
  });
});

describe('the recorded example stream, played into shadow mode', () => {
  it('raises the jam on main2 and the palletizer fault, and counts what was wrong with the stream', () => {
    const sim = new Simulation({ seed: 1 });
    buildScenario(sim, PALLETIZER_HUB);
    const alarms: string[] = [];
    const live = new LiveConveyor(sim, { id: 'live', mode: 'shadow', map: CONTROLLER_MAP, faultAfter: 5, zoneAfter: 1e6, staleAfter: 1e6, onAlarm: (a) => alarms.push(`${Math.round(a.t)} ${a.kind} ${a.target} ${a.side}`) });
    const sent: ControllerMessage[] = [];
    const b = new OpcUaPubSubBridge(OPCUA_MAP, { live, onMessage: (m) => sent.push(m), now: () => 1767225600 + sim.time });
    for (const r of RECORDING) {
      sim.advanceTo(r.at);
      b.feed(r.payload);
    }
    sim.advanceTo(300);
    expect(alarms).toEqual(['105 equipment main2 plant-only', '225 equipment pal plant-only']);
    expect(live.alarms.every((a) => a.cleared !== undefined)).toBe(true);
    expect(live.stats).toMatchObject({ invalid: 0, unknown: 0, duplicate: 0, outOfOrder: 0 });
    expect(live.stats.applied).toBe(sent.length);
    for (const m of sent) expect(checkControllerMessage(m)).toBeNull();
    expect(b.stats).toMatchObject({ duplicate: 1, malformed: 1, bad: 1, uncertain: 1, metaDataMismatch: 0, unmatched: 0 });
    // The jam's fault code "E07" goes through the bridge as it is, and the controller mapping makes it text.
    expect(sent.find((m) => m.tag === 'HUB1.CV04.STATE' && m.reason)).toMatchObject({ state: 3, reason: 'E07', t: 1767225700 });
    // Changes only: the map's 10 s heartbeat re-sends each value too.
    expect(b.stats.heartbeats).toBeGreaterThan(0);
    const changes = (ms: ControllerMessage[]) => ms.filter((m, i) => i === 0 || JSON.stringify({ ...m, seq: 0, t: 0 }) !== JSON.stringify({ ...ms[i - 1], seq: 0, t: 0 }));
    const pal = changes(sent.filter((m) => m.node === 'pal')).map((m) => [m.state, m.reason]);
    expect(pal).toEqual([
      ['starved', undefined],
      ['faulted', 'Stretch wrapper fault'],
      ['working', undefined],
    ]);
    expect(changes(sent.filter((m) => m.tag === 'HUB1.CNT.SHIP')).map((m) => m.value)).toEqual([0, 3, 11]);
  });
});

describe('round 12 review: deep values, 1.05 DataValues and publisher restarts', () => {
  const state = { kind: 'state' as const, tag: 'CV1', opcua: { publisher: 'pub-1', dataSetWriter: 5, field: 'CV1_State' }, states: { '1': 'running', '3': 'faulted' } };

  it('a deeply nested value is reported, not thrown, by the parser and the bridge', () => {
    const deep = (d: number) => `{"MessageType":"ua-data","PublisherId":"pub-1","Messages":[{"DataSetWriterId":5,"Payload":{"CV1_State":${'{"Value":'.repeat(d)}1${'}'.repeat(d)}}}]}`;
    for (const d of [4, 5000, 100000]) {
      const r = parseOpcUaPubSub(deep(d));
      expect(r.dataSets[0]?.fields).toEqual({});
      expect(r.problems).toEqual(['Messages[0].CV1_State: a value nested too deeply (a DataValue holds a Variant, nothing deeper)']);
    }
    // A DataValue holding a Variant, the deepest real form, still reads.
    expect(unwrapPubSubValue({ Value: { Type: 6, Body: 3 }, StatusCode: 0 })).toEqual({ value: 3, status: 0 });
    const { b, msgs } = bridge([state]);
    expect(() => b.feed(deep(100000))).not.toThrow();
    expect(b.stats.malformed).toBe(1);
    expect(b.problems.at(-1)?.reason).toMatch(/nested too deeply/);
    expect(msgs).toHaveLength(0);
    b.feed(nm([dsm({ CV1_State: 1 }, { SequenceNumber: 2 })]));
    expect(msgs).toHaveLength(1);
  });

  it('parseOpcUaPubSub reports, never throws, whatever goes wrong inside', () => {
    const hostile = new Proxy({}, { ownKeys: () => { throw new Error('boom'); }, getOwnPropertyDescriptor: () => { throw new Error('boom'); }, has: () => { throw new Error('boom'); } });
    const r = parseOpcUaPubSub(hostile);
    expect(r.dataSets).toEqual([]);
    expect(r.problems).toEqual(['a payload that could not be read (boom)']);
  });

  it('reads the status and timestamp of a 1.05 DataValue, whose Variant is inline', () => {
    expect(unwrapPubSubValue({ UaType: 6, Value: 3, StatusCode: { Code: 0x80000000, Symbol: 'Bad' }, SourceTimestamp: '2026-01-01T00:00:00Z' })).toEqual({ value: 3, status: 0x80000000, t: 1767225600 });
    expect(unwrapPubSubValue({ UaType: 6, Value: 3, Status: 0x40000000, ServerTimestamp: '2026-01-01T00:00:01Z' })).toEqual({ value: 3, status: 0x40000000, t: 1767225601 });
    expect(unwrapPubSubValue({ UaType: 6, Value: 3, StatusCode: 'bad' })).toMatch(/status code/);
    const { b, bodies, msgs } = bridge([state]);
    b.feed(nm([dsm({ CV1_State: { UaType: 6, Value: 1, SourceTimestamp: '2026-01-01T00:00:05Z' } })]));
    b.feed(nm([dsm({ CV1_State: { UaType: 6, Value: 3, StatusCode: { Code: 0x80000000, Symbol: 'Bad' } } }, { SequenceNumber: 2 })]));
    expect(bodies().map((m) => m.state)).toEqual(['running']);
    expect(msgs[0]?.t).toBe(1767225605);
    expect(b.stats.bad).toBe(1);
  });

  it('a publisher that restarts within 1000 numbers is followed; a late message is still dropped', () => {
    // No timestamps: back at 0 or 1 is a restart.
    const a = bridge([state]);
    a.b.feed(nm([dsm({ CV1_State: 1 }, { SequenceNumber: 500 })]));
    a.b.feed(nm([dsm({ CV1_State: 3 }, { SequenceNumber: 501 })]));
    a.b.feed(nm([dsm({ CV1_State: 3 }, { SequenceNumber: 400 })])); // late
    a.b.feed(nm([dsm({ CV1_State: 1 }, { SequenceNumber: 0 })])); // restarted
    a.b.feed(nm([dsm({ CV1_State: 3 }, { SequenceNumber: 1 })]));
    expect(a.bodies().map((m) => m.state)).toEqual(['running', 'faulted', 'running', 'faulted']);
    expect(a.b.stats).toMatchObject({ outOfOrder: 1, duplicate: 0 });
    // With timestamps: newer is a restart, older is late, whatever the number.
    const ts = (s: number) => `2026-01-01T00:00:${String(s).padStart(2, '0')}Z`;
    const c = bridge([state]);
    c.b.feed(nm([dsm({ CV1_State: 1 }, { SequenceNumber: 500, Timestamp: ts(10) })]));
    c.b.feed(nm([dsm({ CV1_State: 3 }, { SequenceNumber: 0, Timestamp: ts(5) })])); // late, though 0
    c.b.feed(nm([dsm({ CV1_State: 3 }, { SequenceNumber: 7, Timestamp: ts(20) })])); // restarted, already at 7
    c.b.feed(nm([dsm({ CV1_State: 1 }, { SequenceNumber: 8, Timestamp: ts(21) })]));
    expect(c.bodies().map((m) => m.state)).toEqual(['running', 'faulted', 'running']);
    expect(c.b.stats.outOfOrder).toBe(1);
  });
});
