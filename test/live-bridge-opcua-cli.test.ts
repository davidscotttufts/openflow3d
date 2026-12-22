// `openflow3d live-bridge --opcua` and `openflow3d opcua-browse`: the built
// CLI against an OPC UA server served from this test (SimulatedOpcUaPlc, with
// a user name and password), the shadow alarms, credentials from a file or
// the environment and never printed, the errors, and the "install node-opcua"
// message when the optional package is missing. Runs the built CLI (dist/).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkControllerMessage, parseControllerRecording } from '../src/live/index.js';
import { SimulatedOpcUaPlc } from '../src/live/node/index.js';
import { distFresh } from './helpers/dist.js';
import { runNode } from './helpers/spawn.js';

const mod = (m: string) => import(m) as Promise<any>;
const { mkdtempSync, writeFileSync, readFileSync, chmodSync, rmSync } = await mod('node:fs');
const { tmpdir } = await mod('node:os');
const { join } = await mod('node:path');
const proc = (globalThis as any).process;

const built = distFresh();
const bin = new URL('../bin/openflow3d.mjs', import.meta.url).pathname;
const noOpcUa = new URL('./fixtures/no-node-opcua.mjs', import.meta.url).pathname;
const ex = (f: string) => new URL(`../examples/live/${f}`, import.meta.url).pathname;
let dir = '';
const at = (f: string) => join(dir, f);
const SPACE = JSON.parse(readFileSync(ex('parcel-hub-opcua-plc.json'), 'utf8'));
const USER = 'line-operator';
const PASSWORD = 'Pl4nt-Floor-Secret#91';
// The client's certificate in a folder of the test's own, not the user's configuration folder.
const PKI: string[] = [];
const env = (extra: Record<string, string> = {}) => {
  const e: Record<string, string | undefined> = { ...proc.env, ...extra };
  if (!('OPENFLOW3D_OPCUA_PASSWORD' in extra)) delete e.OPENFLOW3D_OPCUA_PASSWORD;
  return e;
};
const cli = async (args: string[], o: { env?: Record<string, string>; pre?: string[] } = {}) => {
  const r = await runNode([...(o.pre ?? []), bin, ...args], { timeout: 55_000, env: env(o.env) });
  return { code: r.code ?? -1, out: r.out, err: r.err };
};

let plc: SimulatedOpcUaPlc;
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'of3d-opcua-cli-'));
  PKI.push('--pki', at('pki'), '--trust-server');
  plc = new SimulatedOpcUaPlc({ variables: SPACE.variables, namespaceUri: SPACE.namespaceUri, users: { [USER]: PASSWORD } });
  await plc.listen();
  writeFileSync(at('password'), `${PASSWORD}\n`);
  chmodSync(at('password'), 0o600);
});
afterAll(async () => {
  await plc?.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe.skipIf(!built)('openflow3d live-bridge --opcua and opcua-browse', () => {
  it('reads the server with a password from a file, raises the alarms in shadow mode, writes the messages, never prints the credentials', async () => {
    plc.set('Hub1.CV04.State', 3); // main2 jammed from the start
    plc.set('Hub1.CV04.Fault', 'E07');
    plc.set('Hub1.Pal.State', 4); // the palletizer cell faulted
    plc.set('Hub1.Pal.Fault', 5);
    const before = { ...plc.requests };
    const out = at('messages.jsonl');
    const r = await cli([
      'live-bridge', '--map', ex('parcel-hub-opcua-client.json'), '--opcua', plc.endpoint, '--user', USER, '--password-file', at('password'), ...PKI,
      '--controller-map', ex('parcel-hub-map.json'), '--scenario', ex('parcel-hub-palletizer.json'), '--speed', '20', '--duration', '40', '-o', out,
    ]);
    expect(r.err).toMatch(/opcua: open opc\.tcp:\/\/127\.0\.0\.1:\d+ \(15 nodes\)/);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/alarm {2}equipment {2}main2 faulted in the plant \(Jam at photo-eye PE-41\), up in the model/);
    expect(r.out).toMatch(/alarm {2}equipment {2}pal faulted in the plant \(Stretch wrapper fault\), up in the model/);
    expect(r.out).toMatch(/^live-bridge: 40 s, \d+ messages from plc-c \(written to .*messages\.jsonl\)$/m);
    expect(r.out).toMatch(/OPC UA client opc\.tcp:\/\/127\.0\.0\.1:\d+ \(None, None\): 1 sessions, 0 reconnects, 0 failed connections, 15 nodes watched, 0 refused, \d+ data changes, 0 bad, 0 uncertain/);
    expect(r.out).toMatch(/model \(shadow, .*\): \d+ applied, 0 unknown, 0 invalid, 0 duplicate, 0 out of order/);
    const records = parseControllerRecording(readFileSync(out, 'utf8'));
    expect(records.length).toBeGreaterThanOrEqual(13);
    for (const rec of records) expect(checkControllerMessage(rec.payload)).toBeNull();
    for (const text of [r.out, r.err, readFileSync(out, 'utf8')]) {
      expect(text).not.toContain(PASSWORD);
      expect(text).not.toContain(USER);
    }
    // Read-only: no write or call reached the server.
    const used = Object.keys(plc.requests).filter((k) => plc.requests[k] !== before[k]);
    expect(used).toContain('CreateMonitoredItemsRequest');
    for (const k of used) expect(k).not.toMatch(/Write|Call|Nodes|References|HistoryUpdate/);
    for (const [k, v] of Object.entries(SPACE.variables as Record<string, { value: number | boolean | string }>)) plc.set(k, v.value);
  }, 60_000);

  it('opcua-browse lists the nodes, with the password from the environment', async () => {
    const r = await cli(['opcua-browse', plc.endpoint, '--user', USER, ...PKI, '--depth', '4'], { env: { OPENFLOW3D_OPCUA_PASSWORD: PASSWORD } });
    expect(r.code, r.err).toBe(0);
    expect(r.out).toMatch(/^opc\.tcp:\/\/127\.0\.0\.1:\d+: \d+ nodes$/m);
    expect(r.out).toMatch(/^ {6}Fault {2}\[Variable String\] {2}ns=\d+;s=Hub1\.CV04\.Fault {2}= ""$/m);
    expect(r.out).toMatch(/^ {6}Packed {2}\[Variable UInt64\] {2}ns=\d+;s=Hub1\.Counters\.Packed {2}= 0$/m);
    expect(r.out).toMatch(/"opcuaNode": \{ "nodeId": "\.\.\." \}/);
    const j = await cli(['opcua-browse', plc.endpoint, '--user', USER, ...PKI, '--root', `nsu=${SPACE.namespaceUri};s=Hub1.Pal`, '--json'], { env: { OPENFLOW3D_OPCUA_PASSWORD: PASSWORD } });
    expect(j.code, j.err).toBe(0);
    const res = JSON.parse(j.out);
    expect(res.nodes.map((n: { browseName: string }) => n.browseName).sort()).toEqual(['Fault', 'State']);
    expect(res.nodes[0].nodeIdWithUri).toMatch(/^nsu=urn:example:parcel-hub:plc-c;s=Hub1\.Pal\./);
    for (const text of [r.out, r.err, j.out, j.err]) expect(text).not.toContain(PASSWORD);
    // A wrong password: refused, named, not shown.
    const bad = await cli(['opcua-browse', plc.endpoint, '--user', USER, ...PKI], { env: { OPENFLOW3D_OPCUA_PASSWORD: 'not-the-password' } });
    expect(bad.code).toBe(1);
    expect(bad.err).toMatch(/opcuaBrowse: opc\.tcp:\/\/127\.0\.0\.1:\d+: /);
    expect(bad.err + bad.out).not.toContain('not-the-password');
  }, 60_000);

  it('refuses what it cannot run, naming the problem, and never echoes a password given on the command line', async () => {
    writeFileSync(at('open-password'), 'x\n');
    chmodSync(at('open-password'), 0o644);
    const map = ex('parcel-hub-opcua-client.json');
    const cases: [string[], RegExp, Record<string, string>?][] = [
      [['live-bridge', '--map', map, '--password', 'hunter2-secret'], /--password is not accepted: a password on the command line shows in process lists/],
      [['opcua-browse', plc.endpoint, '--password=hunter2-secret'], /--password is not accepted/],
      [['live-bridge', '--map', ex('parcel-hub-modbus.json'), '--opcua', plc.endpoint], /--opcua: the bridge map has no points read with opcuaNode/],
      [['live-bridge', '--map', ex('parcel-hub-modbus.json'), '--user', USER], /--user: the bridge map has no points read with opcuaNode/],
      [['live-bridge', '--map', map, '--opcua', 'http://10.0.0.20:4840'], /--opcua must be an opc\.tcp:\/\/ endpoint/],
      [['live-bridge', '--map', map, '--opcua', 'opc.tcp://op:pw@10.0.0.20:4840'], /no user name or password in it/],
      [['live-bridge', '--map', map, '--user', USER], /--user needs a password: put it in a file for --password-file .* or in OPENFLOW3D_OPCUA_PASSWORD; never on the command line/],
      [['live-bridge', '--map', map, '--user', USER, '--password-file', at('password')], /either with --password-file or in OPENFLOW3D_OPCUA_PASSWORD, not both/, { OPENFLOW3D_OPCUA_PASSWORD: 'x' }],
      [['live-bridge', '--map', map, '--password-file', at('password')], /--password-file needs --user/],
      [['live-bridge', '--map', map, '--user-cert', at('password')], /--user-cert and --user-key go together/],
      [['live-bridge', '--map', map, '--user-cert', at('password'), '--user-key', at('password')], /not a PEM certificate/],
      [['live-bridge', '--map', map, '--security', 'Basic256Sha256:None'], /a policy needs mode Sign or SignAndEncrypt/],
      [['live-bridge', '--map', map, '--security', 'Basic128'], /--security must be a policy/],
      [['live-bridge', '--map', map, '--opcua', plc.endpoint, '--replay', ex('parcel-hub-opcua.jsonl')], /--replay plays recorded OPC UA PubSub messages: the bridge map has no opcua points/],
      [['opcua-browse'], /give the server's endpoint/],
      [['opcua-browse', plc.endpoint, '--depth', '0'], /--depth must be a whole number from 1 to 20/],
      [['opcua-browse', 'http://h:4840', ...PKI], /opcuaBrowse: endpoint must be an opc\.tcp:\/\/ URL/],
      [['opcua-browse', plc.endpoint, '--map', map], /--map does not apply to opcua-browse/],
    ];
    for (const [args, re, e] of cases) {
      const r = await cli(args, e ? { env: e } : {});
      expect(r.code, args.join(' ')).toBe(1);
      expect(r.err, args.join(' ')).toMatch(re);
      expect(r.err + r.out).not.toContain('hunter2-secret');
    }
    // A password file other users can read: a warning, and it still runs.
    const w = await cli(['opcua-browse', plc.endpoint, '--user', USER, '--password-file', at('open-password'), ...PKI]);
    expect(w.err).toMatch(/warning: --password-file .* can be read by other users; chmod 600 it/);
  }, 60_000);

  it('says to install node-opcua when it is missing', async () => {
    const msg = /needs the optional package node-opcua, which is not installed\. Install it beside openflow3d with: npm install node-opcua@"\^2\.187\.32"/;
    const browse = await cli(['opcua-browse', plc.endpoint], { pre: ['--import', noOpcUa] });
    expect(browse.code).toBe(1);
    expect(browse.err).toMatch(msg);
    const bridge = await cli(['live-bridge', '--map', ex('parcel-hub-opcua-client.json'), '--duration', '1'], { pre: ['--import', noOpcUa] });
    expect(bridge.code).toBe(1);
    expect(bridge.err).toMatch(msg);
    // The library: the bridge says so through onStatus and problems, and stops trying.
    const script = `import { OpcUaClientBridge } from ${JSON.stringify(new URL('../dist/live/node/index.js', import.meta.url).href)};
const b = new OpcUaClientBridge({ version: 1, source: 's', points: [{ kind: 'state', node: 'n', opcuaNode: { nodeId: 'ns=2;s=X' } }] }, { endpoint: 'opc.tcp://127.0.0.1:1', onMessage() {}, onStatus: (s, d) => console.log(s, d) });
b.start();
await new Promise((r) => setTimeout(r, 300));
console.log('problems', b.problems.length, 'reconnects', b.stats.reconnects);
await b.stop();`;
    writeFileSync(at('missing.mjs'), script);
    const lib = await runNode(['--import', noOpcUa, at('missing.mjs')], { timeout: 30_000 });
    expect(lib.out).toMatch(/^error OpcUaClientBridge: the OPC UA client needs the optional package node-opcua/m);
    expect(lib.out).toMatch(/problems 1 reconnects 0/);
  }, 60_000);
});
