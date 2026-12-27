// openflow3d/live/node: the OPC UA client (binary protocol) against an
// in-process OPC UA server from the same optional package (SimulatedOpcUaPlc)
// with an invented PLC address space: conveyor states and faults, photo-eyes,
// a status word, a palletizer cell and counters, changed by the test. Checks
// the messages, shadow alarms and mirror mode, reconnecting after the server
// restarts, that the client only reads, that credentials are never shown, the
// browse helper, the bridge map additions, and the "install node-opcua" error.
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Simulation, buildScenario, failures } from '../src/core/index.js';
import { LiveConveyor, type ControllerMap, type ControllerMessage, checkControllerMessage } from '../src/live/index.js';
import { type BridgeMap, OpcUaClientBridge, SimulatedOpcUaPlc, bridgeMapJsonSchema, opcuaBrowse, opcuaClient, validateBridgeMap } from '../src/live/node/index.js';
import { rawOfVariant, resolveNamespace } from '../src/live/node/opcua-client.js';
import { loadNodeOpcUa } from '../src/live/node/opcua-lib.js';

const mod = (m: string) => import(m) as Promise<any>;
const { readFileSync, mkdtempSync, rmSync } = await mod('node:fs');
const { tmpdir } = await mod('node:os');
const { join } = await mod('node:path');
const { inspect } = await mod('node:util');
const read = (f: string): string => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const CLIENT_MAP: BridgeMap = JSON.parse(read('examples/live/parcel-hub-opcua-client.json'));
const SPACE = JSON.parse(read('examples/live/parcel-hub-opcua-plc.json'));
const CONTROLLER_MAP: ControllerMap = JSON.parse(read('examples/live/parcel-hub-map.json'));
const PALLETIZER_HUB = JSON.parse(read('examples/live/parcel-hub-palletizer.json'));

// One folder for the client's own certificate, made once (not the user's configuration folder).
const pkiDir: string = mkdtempSync(join(tmpdir(), 'of3d-opcua-client-'));
const PKI = { pki: pkiDir, trustUnknownServer: true };
afterAll(() => rmSync(pkiDir, { recursive: true, force: true }));

/** Wait until `cond()` is true, checking every 10 ms; fail after `ms`. */
async function until(cond: () => boolean, ms = 5000, what = 'condition'): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}
// How long to wait for something that must happen. Generous: a loaded CI machine can take seconds to
// connect and subscribe, and waiting longer only slows a failing run (the tests' own limit is 30 s).
const WAIT = 15_000;
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanup.splice(0).reverse()) await c();
});

/** The example map, pointed at a test server and made fast. */
const fastMap = (endpoint: string, extra: Partial<BridgeMap> = {}): BridgeMap => ({
  ...CLIENT_MAP,
  heartbeat: 0,
  opcuaClient: { endpoint, publishingInterval: 0.02, samplingInterval: 0, retry: { min: 0.05, max: 0.2 } },
  ...extra,
});

describe('the bridge map: opcuaNode points and the opcuaClient section', () => {
  const base = (points: unknown[], more: Record<string, unknown> = {}) => ({ version: 1, source: 'ua', opcuaClient: { endpoint: 'opc.tcp://10.0.0.20:4840' }, points, ...more });
  const pt = (p: Record<string, unknown> = {}) => ({ kind: 'state', tag: 'T', opcuaNode: { nodeId: 'ns=2;s=Line1.CV01.State' }, ...p });

  it('accepts the example map and node ids in every form; the schema file is the source', () => {
    expect(validateBridgeMap(CLIENT_MAP)).toEqual([]);
    for (const nodeId of ['ns=2;s=A.B', 'i=2258', 'ns=3;i=4294967295', 'nsu=urn:x:y;s=A', 'ns=1;g=09087e75-8e5e-499b-954f-f2a9603db28a', 'ns=1;b=AQID', 's=with;semicolons'])
      expect(validateBridgeMap(base([pt({ opcuaNode: { nodeId } })])), nodeId).toEqual([]);
    expect(JSON.parse(read('schema/bridge-map-v1.json'))).toEqual(JSON.parse(JSON.stringify(bridgeMapJsonSchema)));
    // The other bridges' maps are unchanged by the addition.
    expect(validateBridgeMap(JSON.parse(read('examples/live/parcel-hub-modbus.json')))).toEqual([]);
    expect(validateBridgeMap(JSON.parse(read('examples/live/parcel-hub-opcua.json')))).toEqual([]);
  });

  it('names every problem', () => {
    const cases: [unknown, RegExp][] = [
      [base([pt({ opcuaNode: { nodeId: 'Line1.CV01' } })]), /points\[0\] \(T\)\.opcuaNode\.nodeId must be an OPC UA node id/],
      [base([pt({ opcuaNode: { nodeId: 'ns=70000;i=1' } })]), /nodeId must be an OPC UA node id/],
      [base([pt({ opcuaNode: { nodeId: 'i=99999999999' } })]), /nodeId must be an OPC UA node id/],
      [base([pt({ opcuaNode: 'ns=2;s=A' })]), /opcuaNode must be an object \{ nodeId/],
      [base([pt({ opcuaNode: { nodeId: 'i=1', sampling: 1 } })]), /opcuaNode: unknown key "sampling"/],
      [base([pt({ opcuaNode: { nodeId: 'i=1', samplingInterval: -1 } })]), /samplingInterval must be seconds from 0 to 3600/],
      [base([pt({ modbus: { table: 'holding', address: 0 } })]), /give one of modbus or opcua \(where the value is read\), or opcuaNode/],
      [base([pt({ reason: { modbus: { table: 'holding', address: 1 } } })]), /a point read with opcuaNode takes its reason from opcuaNode too/],
      [base([{ kind: 'state', tag: 'T', modbus: { table: 'holding', address: 0 }, reason: { opcuaNode: { nodeId: 'i=1' } } }], { modbus: { host: 'h' } }), /takes its reason from opcuaNode too/],
      [base([pt()], { opcuaClient: { endpoint: 'opc.tcp://operator:hunter2@10.0.0.20:4840' } }), /must not hold a user name or password/],
      [base([pt()], { opcuaClient: { endpoint: 'http://10.0.0.20:4840' } }), /opcuaClient\.endpoint must be an opc\.tcp:\/\/ URL/],
      // Not echoed, whatever the scheme.
      [base([pt()], { opcuaClient: { endpoint: 'https://operator:hunter2@10.0.0.20/ua' } }), /^(?![\s\S]*hunter2)[\s\S]*must not hold a user name or password/],
      [base([pt()], { opcuaClient: { endpoint: 'opc.tcp://h:99999' } }), /port must be 1 to 65535/],
      [base([pt()], { opcuaClient: { endpoint: 'opc.tcp://h', password: 'x' } }), /opcuaClient: unknown key "password" .*credentials are not kept in the map/],
      [base([pt()], { opcuaClient: { endpoint: 'opc.tcp://h', securityPolicy: 'Basic256Sha256', securityMode: 'None' } }), /needs securityMode Sign or SignAndEncrypt/],
      [base([pt()], { opcuaClient: { endpoint: 'opc.tcp://h', securityMode: 'Sign' } }), /securityMode Sign needs a securityPolicy other than None/],
      [base([pt()], { opcuaClient: { endpoint: 'opc.tcp://h', securityPolicy: 'Basic128Rsa15' } }), /securityPolicy must be one of None, Basic256Sha256/],
      [base([pt()], { opcuaClient: { endpoint: 'opc.tcp://h', queueSize: 0, publishingInterval: 0, retry: { min: 2, max: 1 } } }), /publishingInterval must be seconds[\s\S]*queueSize must be a whole number[\s\S]*retry\.max must be at least/],
    ];
    for (const [map, re] of cases) expect(validateBridgeMap(map).join('\n'), JSON.stringify(map)).toMatch(re);
  });
});

describe('OpcUaClientBridge without a server', () => {
  const map = fastMap('opc.tcp://127.0.0.1:1');
  const onMessage = () => {};

  it('refuses options it cannot use, naming them', () => {
    const cases: [() => unknown, RegExp][] = [
      [() => new OpcUaClientBridge(map, {} as never), /give onMessage, live/],
      [() => new OpcUaClientBridge(map, { onMessage, host: 'x' } as never), /unknown option "host"/],
      [() => new OpcUaClientBridge({ ...map, opcuaClient: undefined } as BridgeMap, { onMessage }), /no endpoint/],
      [() => new OpcUaClientBridge(map, { onMessage, endpoint: 'opc.tcp://u:p@h:4840' }), /must not hold a user name or password/],
      [() => new OpcUaClientBridge(map, { onMessage, identity: { type: 'username', username: '', password: 'x' } }), /identity\.username must be text/],
      [() => new OpcUaClientBridge(map, { onMessage, identity: { type: 'token' } as never }), /identity\.type must be "anonymous", "username" or "certificate"/],
      [() => new OpcUaClientBridge(map, { onMessage, identity: { type: 'certificate', certificate: 'x', privateKey: 'y' } }), /identity\.certificate must be the user certificate as PEM/],
      [() => new OpcUaClientBridge(map, { onMessage, security: { policy: 'Basic256Sha256', mode: 'None' } }), /needs securityMode Sign or SignAndEncrypt/],
      [() => new OpcUaClientBridge(map, { onMessage, timeout: 0 }), /timeout must be seconds from 0\.1 to 300/],
      [() => new OpcUaClientBridge(JSON.parse(read('examples/live/parcel-hub-modbus.json')), { onMessage, endpoint: 'opc.tcp://h' }), /no points read with opcuaNode/],
    ];
    for (const [f, re] of cases) expect(f).toThrow(re);
    // Security from the map, overridden by the options; Basic256Sha256 alone means SignAndEncrypt.
    const b = new OpcUaClientBridge({ ...map, opcuaClient: { ...map.opcuaClient!, securityPolicy: 'Basic256Sha256', securityMode: 'Sign' } }, { onMessage });
    expect([b.securityPolicy, b.securityMode]).toEqual(['Basic256Sha256', 'Sign']);
    const c = new OpcUaClientBridge(map, { onMessage, security: { policy: 'Basic256Sha256' } });
    expect([c.securityPolicy, c.securityMode]).toEqual(['Basic256Sha256', 'SignAndEncrypt']);
    // One subscription item per node: CV02's two photo-eyes share their status word.
    expect(b.nodes.length).toBe(CLIENT_MAP.points.length + 3 - 1);
  });

  it('keeps credentials off the object: printing or serialising it never shows them', () => {
    const b = new OpcUaClientBridge(map, { onMessage, identity: { type: 'username', username: 'line-operator', password: 'S3cret-Passw0rd!' } });
    for (const text of [JSON.stringify(b), inspect(b, { depth: 10, showHidden: true }), JSON.stringify(b.stats), JSON.stringify(Object.entries(b))]) {
      expect(text).not.toContain('S3cret-Passw0rd!');
      expect(text).not.toContain('line-operator');
    }
  });

  it('turns OPC UA values into numbers, true or false, or text; looks up nsu= namespaces', () => {
    expect(rawOfVariant({ value: 3 })).toBe(3);
    expect(rawOfVariant({ value: true })).toBe(true);
    expect(rawOfVariant({ value: 'E07' })).toBe('E07');
    expect(rawOfVariant({ value: [1, 5] })).toBe(2 ** 32 + 5); // Int64 as [high, low]
    expect(rawOfVariant({ value: [0, 0xffffffff] })).toBe(0xffffffff);
    expect(rawOfVariant({ value: 12n })).toBe(12);
    expect(rawOfVariant({ value: { text: 'Running', locale: 'en' } })).toBe('Running');
    expect(rawOfVariant({ value: [0x7fffffff, 0] })).toEqual({ problem: expect.stringMatching(/too large to be exact/) });
    expect(rawOfVariant({ value: Number.NaN })).toEqual({ problem: expect.stringMatching(/not a finite number/) });
    expect(rawOfVariant({ value: [1, 2, 3], arrayType: 1 })).toEqual({ problem: expect.stringMatching(/is an array/) });
    expect(rawOfVariant({ value: null })).toEqual({ problem: expect.stringMatching(/no value/) });
    expect(resolveNamespace('nsu=urn:b;s=X', ['http://opcfoundation.org/UA/', 'urn:a', 'urn:b'])).toEqual({ nodeId: 'ns=2;s=X' });
    expect(resolveNamespace('ns=4;i=1', [])).toEqual({ nodeId: 'ns=4;i=1' });
    expect(resolveNamespace('nsu=urn:c;s=X', ['urn:a'])).toEqual({ problem: expect.stringMatching(/namespace urn:c is not on the server/) });
  });

  it('says to install node-opcua when it is missing', async () => {
    await expect(loadNodeOpcUa('test', 'node-opcua-not-installed-here')).rejects.toThrow(/needs the optional package node-opcua, which is not installed\. Install it beside openflow3d with: npm install node-opcua@"\^2\.187\.32"/);
  });
});

// Each test waits up to 5 s for a step, and the client may first create a certificate: 30 s per test.
describe('OpcUaClientBridge against a simulated PLC', { timeout: 30_000 }, () => {
  let plc: SimulatedOpcUaPlc;
  beforeAll(async () => {
    plc = new SimulatedOpcUaPlc({ variables: SPACE.variables, namespaceUri: SPACE.namespaceUri });
    await plc.listen();
  });
  afterAll(async () => {
    await plc.close();
  });
  const reset = () => {
    for (const [k, v] of Object.entries(SPACE.variables as Record<string, { value: number | boolean | string }>)) plc.set(k, v.value);
  };

  it('sends a message for each change: states with their reasons, photo-eyes, bits of a status word, counters', async () => {
    reset();
    const sent: ControllerMessage[] = [];
    const statuses: string[] = [];
    const bridge = opcuaClient(fastMap(plc.endpoint), { onMessage: (m) => sent.push(m), onStatus: (s, d) => statuses.push(`${s} ${d}`), ...PKI });
    cleanup.push(() => bridge.stop());
    await bridge.opened();
    await until(() => sent.length >= CLIENT_MAP.points.length, WAIT, 'the first values');
    expect(statuses[0]).toBe(`connecting ${plc.endpoint}`);
    expect(statuses[1]).toBe(`open ${plc.endpoint} (15 nodes)`);
    for (const m of sent) expect(checkControllerMessage(m)).toBeNull();
    expect(sent.map((m) => m.seq)).toEqual(sent.map((_, i) => i));
    const by = (tag: string) => sent.filter((m) => (m as { tag?: string; node?: string }).tag === tag || (m as { node?: string }).node === tag);
    expect(by('HUB1.CV04.STATE')).toEqual([expect.objectContaining({ source: 'plc-c', kind: 'state', state: 1 })]);
    expect(by('pal')).toEqual([expect.objectContaining({ kind: 'station', state: 'idle' })]);
    expect(by('HUB1.CV04.PE1').map((m) => (m as { occupied: boolean }).occupied)).toEqual([false]); // beam made: clear
    expect(by('HUB1.CNT.PACK')).toEqual([expect.objectContaining({ kind: 'counter', value: 0 })]);
    const n = sent.length;

    // The jam: state and its fault text change together, and make one message with the reason.
    plc.set('Hub1.CV04.State', 3);
    plc.set('Hub1.CV04.Fault', 'E07');
    plc.set('Hub1.Pal.Fault', 5);
    plc.set('Hub1.Pal.State', 4);
    plc.set('Hub1.CV02.Eyes', 0b10); // PE2 sees a load, PE1 not
    plc.set('Hub1.CV04.PE1Clear', false);
    plc.set('Hub1.Counters.Shipped', 4_000_000_000);
    plc.set('Hub1.Counters.Packed', 2 ** 40 + 7); // a UInt64 above 32 bits
    await until(() => sent.length >= n + 6, WAIT, 'the changes');
    await pause(100);
    const after = sent.slice(n);
    expect(after.filter((m) => (m as { tag?: string }).tag === 'HUB1.CV04.STATE')).toEqual([expect.objectContaining({ state: 3, reason: 'E07' })]);
    expect(after.filter((m) => (m as { node?: string }).node === 'pal')).toEqual([expect.objectContaining({ state: 'faulted', reason: 'Stretch wrapper fault' })]);
    expect(after.filter((m) => (m as { tag?: string }).tag?.startsWith('HUB1.CV02.PE'))).toEqual([expect.objectContaining({ tag: 'HUB1.CV02.PE2', occupied: true })]);
    expect(after).toContainEqual(expect.objectContaining({ tag: 'HUB1.CV04.PE1', occupied: true }));
    expect(after).toContainEqual(expect.objectContaining({ tag: 'HUB1.CNT.SHIP', value: 4_000_000_000 }));
    expect(after).toContainEqual(expect.objectContaining({ tag: 'HUB1.CNT.PACK', value: 2 ** 40 + 7 }));
    expect(after.length).toBe(6);
    // The message's time is the server's source time of the value.
    const now = Date.now() / 1000;
    for (const m of after) expect(Math.abs(m.t - now)).toBeLessThan(5);

    // A Bad value is not known: nothing is sent and it is counted; an Uncertain one is sent.
    const j = sent.length;
    plc.set('Hub1.CV03.PE1', true, 'bad');
    await until(() => bridge.stats.bad >= 1, WAIT, 'the bad value');
    plc.set('Hub1.CV03.State', 2, 'uncertain');
    await until(() => sent.length > j, WAIT, 'the uncertain value');
    await pause(100);
    expect(sent.slice(j)).toEqual([expect.objectContaining({ tag: 'HUB1.CV03.STATE', state: 2 })]);
    expect(bridge.stats).toMatchObject({ bad: 1, uncertain: 1, connects: 1, monitored: 15, refused: 0 });
    expect(bridge.problems.at(-1)?.reason).toMatch(/Hub1\.CV03\.PE1: status Bad\w+; the value is not known, so nothing is sent/);
  });

  it('keeps a fault that comes and goes within one publishing interval (the queue holds both changes)', async () => {
    reset();
    const sent: ControllerMessage[] = [];
    const map = fastMap(plc.endpoint, { points: [CLIENT_MAP.points[0]!, CLIENT_MAP.points[1]!] });
    map.opcuaClient = { ...map.opcuaClient!, publishingInterval: 0.4, samplingInterval: 0.01 };
    const bridge = opcuaClient(map, { onMessage: (m) => sent.push(m), ...PKI });
    cleanup.push(() => bridge.stop());
    await bridge.opened();
    await until(() => sent.length >= 2, WAIT, 'the first values');
    await pause(450);
    const k = sent.length;
    const notes = bridge.stats.dataChanges;
    plc.set('Hub1.CV01.State', 3);
    await pause(60);
    plc.set('Hub1.CV02.State', 2);
    plc.set('Hub1.CV01.State', 1);
    await until(() => sent.length >= k + 3, WAIT, 'the short fault');
    expect(sent.slice(k).map((m) => `${(m as { tag: string }).tag}=${(m as { state: number }).state}`)).toEqual(['HUB1.CV01.STATE=3', 'HUB1.CV01.STATE=1', 'HUB1.CV02.STATE=2']);
    expect(bridge.stats.dataChanges - notes).toBe(3);
  });

  it('reports a node the server does not have, and keeps reading the others', async () => {
    reset();
    const sent: ControllerMessage[] = [];
    const map = fastMap(plc.endpoint, {
      points: [
        { kind: 'state', node: 'main', opcuaNode: { nodeId: `nsu=${SPACE.namespaceUri};s=Hub1.CV02.State` }, states: { '1': 'running', '3': 'faulted' } },
        { kind: 'state', node: 'main2', opcuaNode: { nodeId: `nsu=${SPACE.namespaceUri};s=Hub1.NoSuch.State` } },
        { kind: 'state', node: 'spur', opcuaNode: { nodeId: 'nsu=urn:not-this-server;s=X' } },
      ],
    });
    const bridge = opcuaClient(map, { onMessage: (m) => sent.push(m), ...PKI });
    cleanup.push(() => bridge.stop());
    await bridge.opened();
    await until(() => sent.length >= 1, WAIT, 'the value');
    expect(sent).toEqual([expect.objectContaining({ node: 'main', state: 'running' })]);
    expect(bridge.stats).toMatchObject({ monitored: 1, refused: 2 });
    const reasons = bridge.problems.map((p) => `${p.point}: ${p.reason}`).join('\n');
    expect(reasons).toMatch(/main2: nsu=urn:example:parcel-hub:plc-c;s=Hub1\.NoSuch\.State: the server refused to watch it \(BadNodeIdUnknown\)/);
    expect(reasons).toMatch(/spur: nsu=urn:not-this-server;s=X: namespace urn:not-this-server is not on the server/);
  });

  it('shadow mode raises the alarms; mirror mode takes the equipment down in the model', async () => {
    reset();
    for (const mode of ['shadow', 'mirror'] as const) {
      const spec = mode === 'mirror' ? { ...PALLETIZER_HUB, nodes: PALLETIZER_HUB.nodes.filter((n: { type: string }) => n.type !== 'source') } : PALLETIZER_HUB;
      const sim = new Simulation({ seed: 1 });
      buildScenario(sim, spec);
      const alarms: string[] = [];
      const live = new LiveConveyor(sim, { id: 'live', mode, map: CONTROLLER_MAP, faultAfter: 5, zoneAfter: 1e6, staleAfter: 1e6, onAlarm: (a) => alarms.push(`${a.kind} ${a.target} ${a.side}`) });
      const bridge = opcuaClient(fastMap(plc.endpoint), { live, ...PKI });
      cleanup.push(() => bridge.stop());
      await bridge.opened();
      await until(() => live.stats.applied >= CLIENT_MAP.points.length, WAIT, 'the first values');
      sim.advanceTo(30);
      expect(alarms).toEqual([]);
      plc.set('Hub1.CV04.Fault', 'E07');
      plc.set('Hub1.CV04.State', 3);
      plc.set('Hub1.Pal.Fault', 5);
      plc.set('Hub1.Pal.State', 4);
      await until(() => live.equipment.filter((e) => e.state === 'faulted').length === 2, WAIT, 'both faults');
      sim.advanceTo(40);
      expect(live.equipment.find((e) => e.target === 'main2')).toMatchObject({ state: 'faulted', reason: 'Jam at photo-eye PE-41', tag: 'HUB1.CV04.STATE' });
      expect(live.equipment.find((e) => e.target === 'pal')).toMatchObject({ kind: 'station', state: 'faulted', reason: 'Stretch wrapper fault' });
      if (mode === 'shadow') expect(alarms).toEqual(['equipment main2 plant-only', 'equipment pal plant-only']);
      else {
        expect(alarms).toEqual([]);
        expect(failures(sim).downTargets).toEqual(expect.arrayContaining(['main2', 'pal']));
      }
      expect(live.stats).toMatchObject({ invalid: 0, unknown: 0, duplicate: 0, outOfOrder: 0 });
      await bridge.stop();
      reset();
    }
  });

  it('only reads: no write, call or node management request ever reaches the server, and the bridge has no way to make one', async () => {
    const before = { ...plc.requests };
    reset();
    const bridge = opcuaClient(fastMap(plc.endpoint), { onMessage: () => {}, ...PKI });
    await bridge.opened();
    plc.set('Hub1.CV01.State', 2);
    await pause(150);
    await bridge.stop();
    await opcuaBrowse(plc.endpoint, { ...PKI });
    const used = Object.keys(plc.requests).filter((k) => plc.requests[k] !== before[k]);
    const READS = ['GetEndpointsRequest', 'CreateSessionRequest', 'ActivateSessionRequest', 'CloseSessionRequest', 'ReadRequest', 'BrowseRequest', 'BrowseNextRequest', 'CreateSubscriptionRequest', 'CreateMonitoredItemsRequest', 'PublishRequest', 'DeleteSubscriptionsRequest', 'DeleteMonitoredItemsRequest', 'TranslateBrowsePathsToNodeIdsRequest'];
    expect(used.length).toBeGreaterThan(5);
    for (const r of used) expect(READS, r).toContain(r);
    for (const r of Object.keys(plc.requests)) expect(r).not.toMatch(/Write|Call|AddNodes|DeleteNodes|AddReferences|DeleteReferences|HistoryUpdate|SetMonitoringMode|SetTriggering|TransferSubscriptions/);
    // Nothing on the bridge writes: no method named for it, and the code calls none of the library's write services.
    const methods = Object.getOwnPropertyNames(OpcUaClientBridge.prototype);
    for (const m of methods) expect(m).not.toMatch(/write|call|method|setValue|set$/i);
    const src = read('src/live/node/opcua-client.ts');
    expect(src).not.toMatch(/\.write\(|writeSingleNode|\.call\(\s*\{|callMethod|addNodes|deleteNodes|historyUpdate/);
  });

  it('lists the nodes with their data types and values (browse)', async () => {
    reset();
    plc.set('Hub1.CV04.Fault', 'E07');
    const nodes = await opcuaBrowse(plc.endpoint, { ...PKI, depth: 4 });
    const v = (name: string) => nodes.find((n) => n.nodeId === plc.nodeId(name));
    expect(v('Hub1.CV04.Fault')).toMatchObject({ nodeClass: 'Variable', dataType: 'String', value: 'E07', browseName: 'Fault', depth: 3, nodeIdWithUri: `nsu=${SPACE.namespaceUri};s=Hub1.CV04.Fault` });
    expect(v('Hub1.Counters.Packed')).toMatchObject({ dataType: 'UInt64', value: 0 });
    expect(v('Hub1.CV04.PE1Clear')).toMatchObject({ dataType: 'Boolean', value: true });
    expect(nodes.find((n) => n.browseName === 'Hub1')).toMatchObject({ nodeClass: 'Object', depth: 1 });
    // The standard Server object is listed but not gone into, unless asked.
    expect(nodes.some((n) => n.nodeId === 'ns=0;i=2253')).toBe(true);
    expect(nodes.some((n) => n.parent === 'ns=0;i=2253')).toBe(false);
    // From a folder, one level, and a cap.
    const cv04 = await opcuaBrowse(plc.endpoint, { ...PKI, root: `nsu=${SPACE.namespaceUri};s=Hub1.CV04`, depth: 1 });
    expect(cv04.map((n) => n.browseName).sort()).toEqual(['Fault', 'PE1Clear', 'State']);
    expect(await opcuaBrowse(plc.endpoint, { ...PKI, depth: 4, max: 5 })).toHaveLength(5);
    await expect(opcuaBrowse('opc.tcp://127.0.0.1:1', { ...PKI, timeout: 2 })).rejects.toThrow(/opcuaBrowse: opc\.tcp:\/\/127\.0\.0\.1:1: /);
    await expect(opcuaBrowse(plc.endpoint, { depth: 0 })).rejects.toThrow(/depth must be a whole number from 1 to 20/);
  });
});

describe('reconnecting after the server restarts', () => {
  it('sees the connection drop, tries again with backoff, and sends every value again once back', async () => {
    const plc = new SimulatedOpcUaPlc({ variables: SPACE.variables, namespaceUri: SPACE.namespaceUri });
    await plc.listen();
    cleanup.push(() => plc.close());
    const sent: ControllerMessage[] = [];
    const statuses: string[] = [];
    const bridge = opcuaClient(fastMap(plc.endpoint), { onMessage: (m) => sent.push(m), onStatus: (s) => statuses.push(s), ...PKI });
    cleanup.push(() => bridge.stop());
    await bridge.opened();
    await until(() => sent.length >= CLIENT_MAP.points.length, WAIT, 'the first values');
    const first = sent.length;

    await plc.close();
    await until(() => !bridge.connected, WAIT, 'the drop');
    // Down for a while: the bridge keeps trying (failures), and changes are made meanwhile.
    await until(() => bridge.stats.failures >= 2, WAIT, 'two failed tries');
    plc.set('Hub1.CV04.State', 3);
    await plc.listen(); // the same port
    await bridge.opened();
    await until(() => sent.length >= first + CLIENT_MAP.points.length, WAIT, 'every value again');
    const again = sent.slice(first);
    // Every point is sent again (the receiver may have missed changes), with the new state among them.
    expect(new Set(again.map((m) => (m as { tag?: string; node?: string }).tag ?? (m as { node?: string }).node)).size).toBe(CLIENT_MAP.points.length);
    expect(again).toContainEqual(expect.objectContaining({ tag: 'HUB1.CV04.STATE', state: 3 }));
    expect(sent.map((m) => m.seq)).toEqual(sent.map((_, i) => i));
    expect(bridge.stats).toMatchObject({ connects: 2 });
    expect(bridge.stats.reconnects).toBeGreaterThanOrEqual(3);
    expect(statuses.slice(0, 4)).toEqual(['connecting', 'open', 'closed', 'connecting']);
    expect(statuses.at(-1)).toBe('open');
    await bridge.stop();
    expect(bridge.connected).toBe(false);
    // Stopped means stopped: no more tries.
    const tries = bridge.stats.reconnects;
    await pause(400);
    expect(bridge.stats.reconnects).toBe(tries);
  }, 30_000);
});

describe('security: Basic256Sha256', () => {
  it('signs and encrypts the channel, and refuses an unknown server certificate unless trusted', async () => {
    const plc = new SimulatedOpcUaPlc({ variables: SPACE.variables, namespaceUri: SPACE.namespaceUri, secure: true });
    await plc.listen();
    cleanup.push(() => plc.close());
    for (const mode of ['SignAndEncrypt', 'Sign'] as const) {
      const sent: ControllerMessage[] = [];
      const bridge = opcuaClient(fastMap(plc.endpoint), { onMessage: (m) => sent.push(m), security: { policy: 'Basic256Sha256', mode }, ...PKI });
      await bridge.opened();
      await until(() => sent.length >= CLIENT_MAP.points.length, WAIT, 'the first values');
      expect([bridge.securityPolicy, bridge.securityMode]).toEqual(['Basic256Sha256', mode]);
      await bridge.stop();
    }
    // The server requires security: a client without it is refused.
    const plain = opcuaClient(fastMap(plc.endpoint), { onMessage: () => {}, ...PKI });
    cleanup.push(() => plain.stop());
    await until(() => plain.stats.failures >= 1, 10_000, 'a refusal without security');
    await plain.stop();
    expect(plain.stats.connects).toBe(0);
    // A fresh trust list that does not know this server: refused, reported, retried; nothing read.
    const strict = mkdtempSync(join(tmpdir(), 'of3d-opcua-strict-'));
    cleanup.push(() => rmSync(strict, { recursive: true, force: true }));
    const statuses: string[] = [];
    const bridge = opcuaClient(fastMap(plc.endpoint), { onMessage: () => {}, onStatus: (st, d) => statuses.push(`${st} ${d}`), security: { policy: 'Basic256Sha256', mode: 'SignAndEncrypt' }, pki: strict });
    cleanup.push(() => bridge.stop()); // before the folder goes, even when an expectation fails
    await until(() => bridge.stats.failures >= 1, 10_000, 'a refusal');
    await bridge.stop();
    expect(bridge.stats.connects).toBe(0);
    expect(statuses.join('\n')).toMatch(/error opc\.tcp:\/\/127\.0\.0\.1:\d+: .*certificate/i);
  }, 30_000);
});

describe('credentials', () => {
  it('signs in with a user name and password, and never shows them: not in status lines, problems, errors or the log', async () => {
    const PASSWORD = 'Pl4nt-Floor-Secret#91';
    const USER = 'line-operator';
    const plc = new SimulatedOpcUaPlc({ variables: SPACE.variables, namespaceUri: SPACE.namespaceUri, users: { [USER]: PASSWORD } });
    await plc.listen();
    cleanup.push(() => plc.close());
    // Everything written to the console while the bridges run.
    const logged: string[] = [];
    const c = globalThis.console as unknown as Record<string, (...a: unknown[]) => void>;
    const saved = (['log', 'warn', 'error', 'info', 'debug'] as const).map((k) => [k, c[k]!] as const);
    for (const [k] of saved) c[k] = (...a: unknown[]) => logged.push(a.map(String).join(' '));
    const out = (globalThis as any).process.stdout;
    const err = (globalThis as any).process.stderr;
    const writes = [out.write, err.write];
    out.write = err.write = (chunk: unknown) => (logged.push(String(chunk)), true);
    const restore = () => {
      for (const [k, f] of saved) c[k] = f;
      [out.write, err.write] = writes;
    };
    const seen: string[] = [];
    try {
      // Right password: it opens and reads.
      const ok = opcuaClient(fastMap(plc.endpoint), { onMessage: (m) => seen.push(JSON.stringify(m)), onStatus: (s, d) => seen.push(`${s} ${d}`), identity: { type: 'username', username: USER, password: PASSWORD }, ...PKI });
      await ok.opened();
      await until(() => ok.stats.messages > 0, WAIT, 'a message');
      await ok.stop();
      seen.push(JSON.stringify(ok.problems), JSON.stringify(ok.stats));
      // Wrong password, and none: refused, reported, retried.
      for (const identity of [{ type: 'username', username: USER, password: `${PASSWORD}-wrong` } as const, { type: 'anonymous' } as const]) {
        const bad = opcuaClient(fastMap(plc.endpoint), { onMessage: () => {}, onStatus: (s, d) => seen.push(`${s} ${d}`), identity, ...PKI });
        await until(() => bad.stats.failures >= 2, 8000, 'refused twice');
        await bad.stop();
        expect(bad.connected).toBe(false);
        seen.push(...bad.problems.map((p) => p.reason));
      }
      try {
        await opcuaBrowse(plc.endpoint, { identity: { type: 'username', username: USER, password: `${PASSWORD}-wrong` }, ...PKI });
      } catch (e) {
        seen.push((e as Error).message);
      }
    } finally {
      restore();
    }
    expect(seen.some((s) => s.startsWith('open '))).toBe(true);
    expect(seen.filter((s) => s.startsWith('error ')).length).toBeGreaterThanOrEqual(4);
    expect(seen.join('\n')).toMatch(/opcuaBrowse: opc\.tcp:\/\/127\.0\.0\.1:\d+: /);
    for (const text of [...seen, ...logged]) {
      expect(text).not.toContain(PASSWORD);
      expect(text).not.toContain(USER);
    }
  }, 30_000);

  it('signs in with an X.509 user certificate, and never shows its key', async () => {
    const plc = new SimulatedOpcUaPlc({ variables: SPACE.variables, namespaceUri: SPACE.namespaceUri, users: { someone: 'x' } });
    await plc.listen();
    cleanup.push(() => plc.close());
    // A user certificate and key: here the client's own application certificate, made on its first connection.
    const first = opcuaClient(fastMap(plc.endpoint), { onMessage: () => {}, identity: { type: 'username', username: 'someone', password: 'x' }, ...PKI });
    await first.opened();
    await first.stop();
    const certificate: string = readFileSync(join(pkiDir, 'own/certs/client_certificate.pem'), 'utf8');
    const privateKey: string = readFileSync(join(pkiDir, 'own/private/private_key.pem'), 'utf8');
    const keyBody = privateKey.split('\n')[1]!;
    const seen: string[] = [];
    const bridge = opcuaClient(fastMap(plc.endpoint), { onMessage: (m) => seen.push(JSON.stringify(m)), onStatus: (st, d) => seen.push(`${st} ${d}`), identity: { type: 'certificate', certificate, privateKey }, ...PKI });
    await bridge.opened();
    await until(() => bridge.stats.messages > 0, WAIT, 'a message');
    await bridge.stop();
    seen.push(JSON.stringify(bridge), inspect(bridge, { depth: 10, showHidden: true }), JSON.stringify(bridge.problems));
    for (const text of seen) expect(text).not.toContain(keyBody);
    expect(bridge.stats.connects).toBe(1);
  }, 30_000);
});
