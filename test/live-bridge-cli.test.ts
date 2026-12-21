// `openflow3d live-bridge`: against a simulated PLC served from this test, a
// replay of recorded OPC UA PubSub messages, the JSON-lines output and the
// errors. Runs the built CLI (dist/).
import { afterEach, describe, expect, it } from 'vitest';
import { checkControllerMessage, parseControllerRecording } from '../src/live/index.js';
import { SimulatedModbusPlc } from '../src/live/node/index.js';
import { distFresh } from './helpers/dist.js';
import { runNode } from './helpers/spawn.js';

const mod = (m: string) => import(m) as Promise<any>;
const { mkdtempSync, writeFileSync, readFileSync } = await mod('node:fs');
const { tmpdir } = await mod('node:os');
const { join } = await mod('node:path');

const built = distFresh();
const bin = new URL('../bin/openflow3d.mjs', import.meta.url).pathname;
const ex = (f: string) => new URL(`../examples/live/${f}`, import.meta.url).pathname;
const dir: string = mkdtempSync(join(tmpdir(), 'of3d-bridge-'));
const at = (f: string) => join(dir, f);
const cli = async (...args: string[]) => {
  const r = await runNode([bin, 'live-bridge', ...args], { timeout: 55_000 });
  return { code: r.code ?? -1, out: r.out, err: r.err };
};
const SHADOW = ['--controller-map', ex('parcel-hub-map.json'), '--scenario', ex('parcel-hub-palletizer.json')];

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanup.splice(0)) await c();
});

describe.skipIf(!built)('openflow3d live-bridge', () => {
  it('polls a simulated PLC, raises the alarms in shadow mode and writes the messages for replay', async () => {
    const plc = new SimulatedModbusPlc();
    await plc.listen();
    cleanup.push(() => plc.close());
    for (const r of [0, 1, 2]) plc.set('holding', r, 1);
    plc.set('holding', 3, 3); // main2 jammed from the start
    plc.set('holding', 4, 7);
    plc.set('holding', 10, 12);
    plc.set('input', 30, 4); // the palletizer cell faulted
    plc.set('input', 31, 5);
    plc.set('discrete', 4, true);
    const out = at('messages.jsonl');
    const r = await cli('--map', ex('parcel-hub-modbus.json'), ...SHADOW, '--modbus', `127.0.0.1:${plc.port}`, '--speed', '20', '--duration', '40', '-o', out);
    expect(r.err).toMatch(/modbus: open 127\.0\.0\.1:\d+/);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/alarm {2}equipment {2}main2 faulted in the plant \(Jam at photo-eye PE-41\), up in the model/);
    expect(r.out).toMatch(/alarm {2}equipment {2}pal faulted in the plant \(Stretch wrapper fault\), up in the model/);
    expect(r.out).toMatch(/^live-bridge: 40 s, \d+ messages from plc-a \(written to .*messages\.jsonl\)$/m);
    expect(r.out).toMatch(/Modbus TCP 127\.0\.0\.1:\d+: \d+ polls, \d+ requests, 0 exceptions, 0 timeouts, 0 malformed, 0 reconnects/);
    expect(r.out).toMatch(/model \(shadow, .*\): \d+ applied, 0 unknown, 0 invalid, 0 duplicate, 0 out of order/);
    expect(r.out).toMatch(/alarms: 2 \(2 still active\)/);
    const records = parseControllerRecording(readFileSync(out, 'utf8'));
    expect(records.length).toBeGreaterThanOrEqual(13);
    for (const rec of records) expect(checkControllerMessage(rec.payload)).toBeNull();
    expect(records.map((x) => (x.payload as { seq: number }).seq)).toEqual(records.map((_, i) => i));
    for (const q of plc.received) expect([1, 2, 3, 4]).toContain(q.fc);
    // The written stream replays with the example script: every message applies.
    const rep = await runNode([ex('replay.mjs'), '--scenario', ex('parcel-hub-palletizer.json'), '--stream', out, '--mode', 'shadow'], { timeout: 55_000 });
    expect(rep.out).toMatch(new RegExp(`shadow: ${records.length} records`));
    expect(rep.out).toMatch(new RegExp(`applied: ${records.length},`));
    expect(rep.out).toMatch(/main2 +faulted .*Jam at photo-eye PE-41/);
  }, 60_000);

  it('--replay plays recorded OPC UA PubSub messages, deterministically', async () => {
    const r = await cli('--map', ex('parcel-hub-opcua.json'), ...SHADOW, '--replay', ex('parcel-hub-opcua.jsonl'));
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/^ +110 s {2}alarm {2}equipment {2}main2 faulted in the plant \(Jam at photo-eye PE-41\)/m);
    expect(r.out).toMatch(/^ +230 s {2}alarm {2}equipment {2}pal faulted in the plant \(Stretch wrapper fault\)/m);
    expect(r.out).toMatch(/OPC UA PubSub .*: 13 payloads, 13 dataset messages, 0 unmatched, 1 duplicate, 0 out of order, 1 bad, 1 uncertain, 1 malformed/);
    expect(r.out).toMatch(/HUB1\.CNT\.SHIP: status Bad \(0x80000000\): the value is not known/);
    const j1 = JSON.parse((await cli('--map', ex('parcel-hub-opcua.json'), ...SHADOW, '--replay', ex('parcel-hub-opcua.jsonl'), '--json')).out);
    const j2 = JSON.parse((await cli('--map', ex('parcel-hub-opcua.json'), ...SHADOW, '--replay', ex('parcel-hub-opcua.jsonl'), '--json')).out);
    expect(j1).toEqual(j2);
    expect(j1).toMatchObject({ source: 'plc-b', seconds: 280, bridges: { opcua: { duplicate: 1, malformed: 1 } }, model: { mode: 'shadow', stats: { unknown: 0, invalid: 0 } } });
    expect(j1.alarms.map((a: { t: number; target: string; cleared: number }) => [a.t, a.target, a.cleared])).toEqual([
      [110, 'main2', 170],
      [230, 'pal', 250],
    ]);
    // Without a model or -o, the messages themselves are printed, one per line.
    const plain = await cli('--map', ex('parcel-hub-opcua.json'), '--replay', ex('parcel-hub-opcua.jsonl'), '--duration', '100');
    const lines = plain.out.split('\n').filter((l: string) => l.startsWith('{'));
    expect(lines.length).toBeGreaterThan(5);
    for (const l of lines) expect(checkControllerMessage(JSON.parse(l))).toBeNull();
    expect(lines.map((l: string) => JSON.parse(l))).toContainEqual(expect.objectContaining({ kind: 'state', tag: 'HUB1.CV04.STATE', state: 3, reason: 'E07', t: 1767225700 }));
  }, 60_000);

  it('refuses what it cannot run, naming the problem', async () => {
    const badMap = at('bad-map.json');
    writeFileSync(badMap, JSON.stringify({ version: 1, source: 'x', points: [{ kind: 'state', tag: 'T', modbus: { table: 'holding', address: 0, type: 'int64' } }] }));
    const cases: [string[], RegExp][] = [
      [[], /give the bridge map with --map/],
      [['--map', badMap], /points\[0\] \(T\)\.modbus\.type must be one of[\s\S]*need a "modbus" section/],
      [['--map', ex('parcel-hub-modbus.json'), '--mode', 'shadow'], /--mode needs --scenario/],
      [['--map', ex('parcel-hub-modbus.json'), ...SHADOW, '--mode', 'watch'], /--mode must be shadow or mirror, not "watch"/],
      [['--map', ex('parcel-hub-modbus.json'), '--modbus', 'plc'], /--modbus must be host:port/],
      [['--map', ex('parcel-hub-modbus.json'), '--replay', ex('parcel-hub-opcua.jsonl')], /no opcua points/],
      [['--map', ex('parcel-hub-opcua.json'), '--modbus', '127.0.0.1:502'], /no points read over Modbus/],
      [['--map', ex('parcel-hub-opcua.json'), '--replay', ex('parcel-hub-opcua.jsonl'), '--speed', '5'], /--speed does not apply/],
      [['--map', ex('parcel-hub-opcua.json'), '--mqtt', 'tcp://broker:1883'], /--mqtt must be a ws:\/\/ or wss:\/\/ broker URL/],
      [['--map', ex('parcel-hub-opcua.json'), '--replay', ex('parcel-hub-opcua.jsonl'), '-o', ex('parcel-hub-opcua.jsonl')], /output is the input file/],
      [['--map', ex('parcel-hub-modbus.json'), '--every', '5'], /--every does not apply to live-bridge/],
      [['--map', ex('parcel-hub-modbus.json'), '--controller-map', ex('parcel-hub-map.json')], /--controller-map needs --scenario/],
      [['--map', ex('parcel-hub-opcua.json'), '--controller-map', ex('parcel-hub-modbus.json'), '--scenario', ex('parcel-hub-palletizer.json'), '--replay', ex('parcel-hub-opcua.jsonl')], /unknown key/],
    ];
    for (const [args, re] of cases) {
      const r = await cli(...args);
      expect(r.code, args.join(' ')).toBe(1);
      expect(r.err, args.join(' ')).toMatch(re);
    }
  }, 60_000);
});
