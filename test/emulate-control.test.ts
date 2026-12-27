// openflow3d/emulate: virtual commissioning end to end. The sample control
// program (examples/emulate/control-program.mjs) runs the example parcel hub
// over Modbus TCP in lockstep: it starts the motors, diverts from the barcode
// scan and detects a jam by photo-eye timeout; the test cases
// (examples/emulate/parcel-hub-cases.json) pass with it and fail with the
// buggy version that has no jam handling. Lockstep runs repeat exactly. And
// the OPC UA PubSub JSON link over MQTT, against a fake broker.
import { describe, expect, it } from 'vitest';
import { Simulation, buildScenario } from '../src/core/index.js';
import type { ControllerMap } from '../src/live/index.js';
import type { BridgeMap } from '../src/live/node/index.js';
import {
  type EmulatorTestFile,
  type EmulatorTestReport,
  ModbusClient,
  ModbusEmulatorServer,
  MqttEmulatorLink,
  PlantEmulator,
  emulatorJunitXml,
  evaluateCase,
  mqttPublish,
  runEmulatorTests,
  scheduleFaults,
  validateEmulatorTests,
} from '../src/emulate/index.js';

const mod = (m: string) => import(m) as Promise<any>;
const { readFileSync } = await mod('node:fs');
const json = (f: string) => JSON.parse(readFileSync(new URL(`../${f}`, import.meta.url), 'utf8'));
const { runControlProgram } = await mod(new URL('../examples/emulate/control-program.mjs', import.meta.url).href);
const HUB = json('examples/live/parcel-hub.json');
const TAGS: ControllerMap = json('examples/live/parcel-hub-map.json');
const PLANT: BridgeMap = json('examples/emulate/parcel-hub-plant.json');
const CASES: EmulatorTestFile = json('examples/emulate/parcel-hub-cases.json');

function makePlant(opts: Record<string, unknown> = {}, seed?: number, map = PLANT) {
  const sim = new Simulation({ seed: seed ?? HUB.seed });
  buildScenario(sim, HUB);
  return new PlantEmulator(sim, { map, controllerMap: TAGS, ...opts });
}

/** Run test cases against the sample control program over Modbus TCP, in lockstep. */
async function commission(tests: EmulatorTestFile, handleJams = true): Promise<{ report: EmulatorTestReport; plants: PlantEmulator[] }> {
  const plants: PlantEmulator[] = [];
  const server = new ModbusEmulatorServer(makePlant());
  await server.listen();
  let finished = false;
  const done = runEmulatorTests({
    tests,
    timeout: 30,
    makePlant: (i, c, onEnd) => {
      const p = makePlant({ until: c.duration, caseNumber: i + 1, onEnd }, c.seed);
      plants.push(p);
      return p;
    },
    serve: (p) => (server.plant = p),
  });
  const client = new ModbusClient({ port: server.port, allowWrite: true });
  await client.connect();
  const program = runControlProgram({ client, handleJams, stop: () => finished });
  const report = await done;
  finished = true;
  await program;
  client.close();
  await server.close();
  return { report, plants };
}

describe('virtual commissioning of the sample control program', { timeout: 30_000 }, () => {
  it('the cases file is valid against the plant', () => {
    expect(validateEmulatorTests(CASES, makePlant())).toEqual([]);
  });

  it('passes every case: the loop runs and delivers loads, a jam stops upstream within the deadline, a stuck eye raises the alarm, a faulted spur reroutes', async () => {
    const { report } = await commission(CASES);
    const lines = report.cases.flatMap((c) => [`${c.passed ? 'pass' : 'FAIL'} ${c.name}`, ...c.expectations.map((e) => `  ${e.passed ? 'ok' : 'FAIL'} ${e.text}: ${e.detail}`)]);
    expect(report.failed, lines.join('\n')).toBe(0);
    expect(report.passed).toBe(4);
    const jam = report.cases[1]!;
    for (const e of jam.expectations) expect(e.responseTime).toBeLessThanOrEqual(5);
    expect(jam.expectations.map((e) => e.detail)).toEqual([
      expect.stringMatching(/^CV01\.RUN became 0 at 58\.\d+ s, 3\.\d+ s after the fault$/),
      expect.stringMatching(/^CV02\.RUN became 0 at 58\.\d+ s/),
      expect.stringMatching(/^JAM-ALARM became 1 at 58\.\d+ s/),
    ]);
    const xml = emulatorJunitXml(report);
    expect(xml).toMatch(/<testsuite name="Parcel hub control program" tests="4" failures="0"/);
    expect(xml.match(/<testcase /g)).toHaveLength(4);
    expect(xml).not.toMatch(/<failure/);
  });

  it('the buggy program (no jam handling) fails its jam cases, with what happened', async () => {
    const { report } = await commission(CASES, false);
    expect(report.cases.map((c) => c.passed)).toEqual([true, false, false, true]);
    expect(report.cases[1]!.expectations[0]!.detail).toBe('CV01.RUN did not become 0 within 5 s (it was 1 when the fault began)');
    const xml = emulatorJunitXml(report);
    expect(xml).toMatch(/failures="2"/);
    expect(xml).toMatch(/<failure message="CV01\.RUN = 0 within 5 s of fault 0 \(jam at 55 s\); CV02\.RUN = 0 within 5 s of fault 0 \(jam at 55 s\); JAM-ALARM = 1 within 5 s of fault 0 \(jam at 55 s\)" type="ControllerResponse">/);
  });

  it('lockstep is deterministic: the same commands give the same plant, step for step', async () => {
    const tests: EmulatorTestFile = { version: 1, cases: [CASES.cases[1]!] };
    const a = await commission(tests);
    const b = await commission(tests);
    expect(a.plants[0]!.commandLog.length).toBeGreaterThan(10);
    expect(b.plants[0]!.commandLog).toEqual(a.plants[0]!.commandLog);
    const state = (p: PlantEmulator) => [...p.sim.loads].map((l) => `${l.id} ${l.holder?.id} ${l.s.toFixed(9)}`).join('\n');
    expect(state(b.plants[0]!)).toBe(state(a.plants[0]!));
    expect(b.report.cases[0]!.expectations).toEqual(a.report.cases[0]!.expectations);
  });

  it('a plant run in-process judges the same as over Modbus (evaluateCase, scheduleFaults)', () => {
    const c = CASES.cases[1]!;
    const p = makePlant({ until: c.duration });
    scheduleFaults(p, c.faults!);
    // A "controller" that never stops anything.
    p.write('coil', 0, [1, 1, 1, 1]);
    p.write('holding', 0, [2]);
    p.advance(100000);
    const r = evaluateCase(c, p);
    expect(r.passed).toBe(false);
    expect(r.time).toBe(90);
  });

  it('a response after the deadline fails, and says how late it was', () => {
    const c = CASES.cases[1]!;
    const p = makePlant({ until: c.duration });
    scheduleFaults(p, c.faults!);
    p.write('coil', 0, [1, 1, 1, 1]);
    p.write('holding', 0, [2]);
    p.advance(3500); // 70 s: 15 s after the jam
    p.write('coil', 0, [0, 0]);
    p.write('coil', 10, [1]);
    p.advance(100000);
    const r = evaluateCase(c, p);
    expect(r.expectations.map((e) => [e.passed, e.detail])).toEqual([
      [false, 'CV01.RUN became 0 only at 70 s, 15 s after the fault (deadline 5 s)'],
      [false, 'CV02.RUN became 0 only at 70 s, 15 s after the fault (deadline 5 s)'],
      [false, 'JAM-ALARM became 1 only at 70 s, 15 s after the fault (deadline 5 s)'],
    ]);
    // In time, it passes, with its response time.
    const q = makePlant({ until: c.duration });
    scheduleFaults(q, c.faults!);
    q.write('coil', 0, [1, 1, 1, 1]);
    q.advance(2900); // 58 s
    q.write('coil', 10, [1]);
    q.advance(100000);
    expect(evaluateCase(c, q).expectations[2]).toMatchObject({ passed: true, responseTime: 3 });
  });
});

describe('test files', () => {
  it('validation names the case and field', () => {
    const p = makePlant();
    const v = (cases: unknown[]) => validateEmulatorTests({ version: 1, cases }, p);
    expect(validateEmulatorTests({ version: 2, cases: [] })).toEqual(['version must be 1, got 2', 'cases must be a non-empty list [ { name, duration, faults, expect } ]']);
    expect(v([{ name: 'a', duration: 10, expect: [{ command: 'CV01.RUN', equals: 0, within: 1 }] }])).toEqual(['cases[0] (a).expect[0]: a deadline is counted from a fault, and this case has none (or use never, or a counter)']);
    expect(v([{ name: 'a', duration: 10, faults: [{ at: 1, type: 'jam', node: 'main', position: 5 }], expect: [{ command: 'NOPE', equals: 0, within: 1 }] }])[0]).toMatch(/^cases\[0\] \(a\)\.expect\[0\]: no command "NOPE" in the map \(commands: CV01\.RUN, /);
    expect(v([{ name: 'a', duration: 10, faults: [{ at: 20, type: 'jam', node: 'main', position: 5 }], expect: [{ counter: 'x', atLeast: 1 }] }])).toEqual(['cases[0] (a).faults[0].at (20 s) is not before the end of the case (10 s)']);
    expect(v([{ name: 'a', duration: 10, faults: [{ at: 1, type: 'jam', node: 'pack', position: 1 }], expect: [{ counter: 'x', atLeast: 1 }] }])).toEqual(['cases[0] (a).faults[0]: "pack" is not a track: jams and motor faults are on conveyors']);
    expect(v([{ name: 'a', duration: 10, faults: [{ at: 1, type: 'stuck', sensor: 'HUB1.CV01.PE1' }], expect: [{ counter: 'x' }] }])).toEqual([
      'cases[0] (a).faults[0]: a "stuck" fault needs on: true (sees a load) or false (sees none)',
      'cases[0] (a).expect[0]: give atLeast, atMost or both',
    ]);
    expect(v([{ name: 'a', duration: 10, expect: [{ counter: 'x', atLeast: 5, atMost: 1 }] }])).toEqual(['cases[0] (a).expect[0]: atLeast (5) is over atMost (1), so it can never pass']);
    expect(v([{ name: 'a', duration: 10, expect: [{ counter: 'x', atLeast: 1, atMost: 1 }] }])).toEqual([]);
    expect(v([{ name: 'a', duration: 10, expect: [{ counter: 'x', atLeast: 1 }] }, { name: 'a', duration: 5, expect: [{ counter: 'x', atLeast: 1 }] }])).toEqual(['cases[1] (a): another case is called "a"']);
  });

  it('JUnit XML escapes what it quotes', () => {
    const xml = emulatorJunitXml({ name: 'a & <b>', passed: 0, failed: 1, cases: [{ name: 'say "hi"', passed: false, time: 1, wall: 0.5, expectations: [{ text: "x < 'y'", passed: false, detail: 'z' }] }] });
    expect(xml).toContain('<testsuites name="a &amp; &lt;b&gt;" tests="1" failures="1" time="0.500">');
    expect(xml).toContain('<testcase classname="a &amp; &lt;b&gt;" name="say &quot;hi&quot;" time="0.500">');
    expect(xml).toContain('<failure message="x &lt; &apos;y&apos;" type="ControllerResponse">x &lt; &apos;y&apos;: z</failure>');
  });

  it('a case times out when the controller stops stepping', async () => {
    const report = await runEmulatorTests({ tests: { version: 1, cases: [{ name: 'idle', duration: 10, expect: [{ counter: 'ship.consumed', atLeast: 0 }] }] }, timeout: 0.2, makePlant: (_i, c, onEnd) => makePlant({ until: c.duration, onEnd }) });
    expect(report.cases[0]!.passed).toBe(false);
    expect(report.cases[0]!.error).toBe('timed out after 0.2 s of wall time at 0 of 10 s (did the controller stop writing the step register?)');
  });
});

describe('OPC UA PubSub JSON over MQTT', () => {
  /** A WebSocket to a fake broker: it records what is sent and lets the test deliver packets. */
  function fakeBroker() {
    const sent: Uint8Array[] = [];
    let sock: any;
    class FakeSocket {
      binaryType = '';
      readyState = 1;
      onopen: any = null;
      onmessage: any = null;
      onclose: any = null;
      onerror: any = null;
      constructor(
        readonly url: string,
        readonly protocols?: string,
      ) {
        sock = this;
      }
      send(d: Uint8Array) {
        sent.push(d);
      }
      close() {
        this.readyState = 3;
      }
    }
    const deliver = (bytes: Uint8Array) => sock.onmessage({ data: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) });
    const parse = (p: Uint8Array) => {
      let i = 1;
      while (p[i]! & 128) i++;
      i++;
      const tlen = (p[i]! << 8) | p[i + 1]!;
      return { topic: new TextDecoder().decode(p.subarray(i + 2, i + 2 + tlen)), body: JSON.parse(new TextDecoder().decode(p.subarray(i + 2 + tlen))) };
    };
    /** Sensor messages published so far, parsed. */
    const published = () => sent.filter((p) => p[0] === 0x30).map(parse);
    /** The last sensor message published, parsed (without parsing all the others). */
    const lastPublished = () => {
      for (let k = sent.length - 1; k >= 0; k--) if (sent[k]![0] === 0x30) return parse(sent[k]!);
      return undefined;
    };
    return { FakeSocket, sent, deliver, published, lastPublished, open: () => sock.onopen({}) };
  }

  const MQTT_MAP: BridgeMap = {
    ...structuredClone(PLANT),
    opcua: { url: 'ws://127.0.0.1:9001', topics: ['openflow3d/emulate/sensors'] },
  };
  MQTT_MAP.points[0] = { kind: 'occupancy', tag: 'HUB1.CV01.PE1', opcua: { field: 'CV01.PE1' } };
  MQTT_MAP.points[5] = { ...MQTT_MAP.points[5]!, opcua: { field: 'CV01.STATE' } };
  delete MQTT_MAP.points[5]!.modbus;
  MQTT_MAP.emulate!.commands![0] = { ...MQTT_MAP.emulate!.commands![0]!, opcua: { publisher: 'plc-1', field: 'CV01.RUN' } };
  MQTT_MAP.emulate!.clock = { ...MQTT_MAP.emulate!.clock, step: { modbus: { table: 'holding', address: 100 }, opcua: { publisher: 'plc-1', field: 'STEP' } }, time: { modbus: { table: 'input', address: 100, type: 'uint32' }, opcua: { field: 'TIME' } } };

  const command = (fields: Record<string, unknown>, publisher = 'plc-1') => JSON.stringify({ MessageId: '1', MessageType: 'ua-data', PublisherId: publisher, Messages: [{ DataSetWriterId: 1, Payload: fields }] });

  it('publishes the sensors, takes commands, and in lockstep steps the plant and publishes again', () => {
    const p = makePlant({}, undefined, MQTT_MAP);
    const b = fakeBroker();
    const link = new MqttEmulatorLink(p, MQTT_MAP, { url: 'ws://127.0.0.1:9001', clientId: 'emu', keepAlive: 0, WebSocket: b.FakeSocket as never });
    link.connect();
    b.open();
    expect(b.sent[0]![0]).toBe(0x10); // CONNECT
    b.deliver(new Uint8Array([0x20, 2, 0, 0])); // CONNACK
    expect(link.open).toBe(true);
    expect(b.sent[1]![0]).toBe(0x82); // SUBSCRIBE
    expect(new TextDecoder().decode(b.sent[1]!)).toContain('openflow3d/emulate/commands');
    const first = b.published()[0]!;
    expect(first.topic).toBe('openflow3d/emulate/sensors');
    expect(first.body).toMatchObject({ MessageType: 'ua-data', PublisherId: 'plant-emulator', Messages: [{ DataSetWriterId: 1, MessageType: 'ua-keyframe', Payload: { 'CV01.PE1': false, 'CV01.STATE': 0, TIME: 0 } }] });
    // A command from the controller: the induct motor on.
    b.deliver(mqttPublish('openflow3d/emulate/commands', command({ 'CV01.RUN': true })));
    expect(p.command('CV01.RUN')).toBe(1);
    // Another publisher's field of the same name is not the controller's.
    b.deliver(mqttPublish('openflow3d/emulate/commands', command({ 'CV01.RUN': false }, 'someone-else')));
    expect(p.command('CV01.RUN')).toBe(1);
    // Lockstep over MQTT: 50 steps, then the sensors go out.
    b.deliver(mqttPublish('openflow3d/emulate/commands', command({ STEP: { Type: 7, Body: 50 } })));
    expect(p.sim.time).toBeCloseTo(1, 9);
    const last = b.published().at(-1)!;
    expect(last.body.Messages[0].Payload).toMatchObject({ 'CV01.STATE': 1, TIME: 1000 });
    expect(last.body.Messages[0].Timestamp).toBe('1970-01-01T00:00:01.000Z');
    // Bad input is counted, not thrown.
    expect(link.feed('not json')).toBe(0);
    expect(link.feed(command({ STEP: 1e9 }))).toBe(0);
    expect(link.problems.slice(-2)).toEqual(['text that is not JSON', 'step: 1000000000 is not a whole number of steps from 0 to 6000']);
    link.close();
    expect(b.sent.at(-1)).toEqual(new Uint8Array([0xe0, 0]));
  });

  it('a slow controller cannot miss a photo-eye in lockstep: the plant waits for its step', () => {
    const p = makePlant({}, undefined, MQTT_MAP);
    const b = fakeBroker();
    const link = new MqttEmulatorLink(p, MQTT_MAP, { url: 'ws://x', keepAlive: 0, WebSocket: b.FakeSocket as never });
    link.connect();
    b.open();
    b.deliver(new Uint8Array([0x20, 2, 0, 0]));
    b.deliver(mqttPublish('openflow3d/emulate/commands', command({ 'CV01.RUN': 1 })));
    let ons = 0;
    for (let i = 0; i < 1500; i++) {
      b.deliver(mqttPublish('openflow3d/emulate/commands', command({ STEP: 1 })));
      if (b.lastPublished()!.body.Messages[0].Payload['CV01.PE1'] === true) ons++; // parsing all of them each step made this quadratic
    }
    // Every step was published: the eye's on-time is seen, step for step, however slow the controller.
    expect(b.published().length).toBe(1501);
    expect(ons).toBeGreaterThan(0);
    link.close();
  });
});
