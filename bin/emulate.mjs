// `openflow3d emulate`: play the plant for a controller under test
// (virtual commissioning, docs/emulate.md). Serves a scenario's sensors and
// takes its actuator commands over a Modbus TCP server and/or OPC UA PubSub
// JSON over MQTT, as the map's `emulate` section says; with --test runs test
// cases against the controller and writes a pass/fail report (JUnit XML with
// --junit). Called from bin/openflow3d.mjs, which checks the flags.
// A test tool: it listens on 127.0.0.1 unless told otherwise; never point it at a plant's network.
import { writeFileSync } from 'node:fs';
import { Simulation, assertScenario, buildScenario } from '../dist/core/index.js';
import { validateControllerMap } from '../dist/live/index.js';
import { ModbusEmulatorServer, MqttEmulatorLink, PlantEmulator, emulatorJunitXml, runEmulatorTests, validateEmulationMap, validateEmulatorTests } from '../dist/emulate/index.js';

const LOOPBACK = /^(127\.\d+\.\d+\.\d+|::1|localhost)$/;

/**
 * @param {object} o
 * @param {string} o.file the scenario file
 * @param {Record<string, any>} o.flags   the parsed flags
 * @param {(file: string) => any} o.read  read a JSON file or fail
 * @param {(msg: string) => never} o.fail print and exit 1
 * @param {(k: string) => number | undefined} o.num a checked number flag
 */
export async function emulate({ file, flags, read, fail, num }) {
  let spec;
  try {
    spec = assertScenario(read(file));
  } catch (e) {
    fail(`${file}: ${e.message}`);
  }
  const map = read(flags.map);
  const problems = validateEmulationMap(map);
  if (problems.length) fail(`${flags.map}: ${problems.length === 1 ? problems[0] : `\n  ${problems.join('\n  ')}`}`);
  if (!map.emulate) console.error(`warning: ${flags.map} has no "emulate" section: the plant serves its sensors but takes no commands`);
  const cmap = flags['controller-map'] !== undefined ? read(flags['controller-map']) : undefined;
  if (flags.modbus === undefined && flags.mqtt === undefined) fail('give --modbus <port> (a Modbus TCP server) or --mqtt <ws://broker> (OPC UA PubSub JSON over MQTT), or both');
  let host = '127.0.0.1';
  let port;
  if (flags.modbus !== undefined) {
    const m = /^(?:(.+):)?(\d{1,5})$/.exec(flags.modbus);
    if (!m || Number(m[2]) > 65535) fail(`--modbus must be a port (1502) or host:port (127.0.0.1:1502), port 0 to 65535, not "${flags.modbus}"`);
    host = m[1] ?? host;
    port = Number(m[2]);
  }
  if (flags.mqtt !== undefined && !/^wss?:\/\/./.test(flags.mqtt)) fail(`--mqtt must be a ws:// or wss:// broker URL, not "${flags.mqtt}"`);
  let allow;
  if (flags.allow !== undefined) {
    allow = flags.allow.split(',').map((a) => a.trim()).filter(Boolean);
    if (!allow.length) fail('--allow needs client addresses, separated by commas (127.0.0.1,::1)');
    if (flags.modbus === undefined) fail('--allow is for the Modbus server: give --modbus too');
  }
  const lockstep = !!flags.lockstep;
  const scan = num('scan') ?? 0;
  if (scan > 60) fail(`--scan must be at most 60 s, not ${flags.scan}`);
  const speed = num('speed') ?? 1;
  if (lockstep && flags.speed !== undefined) fail('--speed is for the real-time clock; with --lockstep the controller sets the pace');
  if (speed > 1000) fail(`--speed must be at most 1000, not ${flags.speed}`);
  if (flags.junit !== undefined && flags.test === undefined) fail('--junit writes the report of --test: give --test too');
  if (flags.test !== undefined && flags.duration !== undefined) fail('--duration does not apply with --test: each case has its own');
  const timeout = num('timeout') ?? 120;
  if (flags.timeout !== undefined && flags.test === undefined) fail('--timeout is the wall-time limit of each --test case: give --test too');
  const seed = num('seed');
  const r1 = (x) => Math.round(x * 10) / 10;

  /** A plant on a fresh simulation of the scenario. */
  const makePlant = (extra = {}, caseSeed) => {
    const sim = new Simulation({ seed: caseSeed ?? seed ?? spec.seed ?? 1, dt: spec.dt, streams: spec.streams });
    buildScenario(sim, spec);
    if (cmap !== undefined) {
      const bad = validateControllerMap(cmap, sim);
      if (bad.length) fail(`${flags['controller-map']}: ${bad.length === 1 ? bad[0] : `\n  ${bad.join('\n  ')}`}`);
    }
    try {
      return new PlantEmulator(sim, { map, ...(cmap !== undefined ? { controllerMap: cmap } : {}), clock: lockstep ? 'lockstep' : 'realtime', scan, ...extra });
    } catch (e) {
      fail(e.message.replace(/^PlantEmulator: /, `${flags.map}: `));
    }
  };

  let tests;
  if (flags.test !== undefined) {
    tests = read(flags.test);
    const bad = validateEmulatorTests(tests, makePlant());
    if (bad.length) fail(`${flags.test}: ${bad.length === 1 ? bad[0] : `\n  ${bad.join('\n  ')}`}`);
  }
  const duration = num('duration');
  let plant = tests ? makePlant() : makePlant(duration !== undefined ? { until: duration } : {});

  // The servers.
  let server = null;
  if (port !== undefined) {
    if (!LOOPBACK.test(host)) console.error(`warning: listening on ${host}, not this machine only. This is a test tool: never put it on a plant's network.`);
    server = new ModbusEmulatorServer(plant, { host, port, ...(allow ? { allow } : {}) });
    try {
      await server.listen();
    } catch (e) {
      fail(`--modbus: cannot listen on ${host}:${port} (${e.message})`);
    }
  }
  let link = null;
  if (flags.mqtt !== undefined) {
    link = new MqttEmulatorLink(plant, map, { url: flags.mqtt, onStatus: (s, d) => console.error(`mqtt: ${s}${d ? ` (${d})` : ''}`) });
    link.connect();
  }
  const serve = (p) => {
    plant = p;
    if (server) server.plant = p;
    if (link) link.plant = p;
  };
  const where = [server ? `Modbus TCP on ${host}:${server.port}` : '', link ? `OPC UA PubSub over ${flags.mqtt} (sensors ${link.sensorTopic}, commands ${link.commandTopic})` : ''].filter(Boolean).join(', ');
  const clockText = `${lockstep ? 'lockstep: the controller advances the clock' : `real time${speed !== 1 ? ` ×${speed}` : ''}`}${scan ? `, I/O every ${scan} s` : ''}`;
  console.error(`emulate: ${where} (${clockText})`);
  const close = async () => {
    link?.close();
    await server?.close();
  };

  if (tests) {
    if (!flags.json) console.log(`${tests.name ?? flags.test}: ${tests.cases.length} case${tests.cases.length === 1 ? '' : 's'}`);
    const report = await runEmulatorTests({
      tests,
      timeout,
      makePlant: (i, c, onEnd) => makePlant({ until: c.duration, caseNumber: i + 1, onEnd }, c.seed),
      serve,
      ...(lockstep ? {} : { realtime: { speed } }),
      onCase: (r) => {
        if (flags.json) return;
        console.log(`${r.passed ? 'pass' : 'FAIL'}  ${r.name} (${r.time} s, ${r.wall} s wall)`);
        if (r.error) console.log(`        ${r.error}`);
        for (const e of r.expectations) console.log(`      ${e.passed ? 'ok  ' : 'FAIL'}  ${e.text}: ${e.detail}`);
      },
    });
    await close();
    if (flags.junit !== undefined) writeFileSync(flags.junit, emulatorJunitXml(report));
    if (flags.json) console.log(JSON.stringify(report, null, 2));
    else console.log(`${report.passed} passed, ${report.failed} failed${flags.junit !== undefined ? ` (JUnit XML in ${flags.junit})` : ''}`);
    if (report.failed) process.exitCode = 1;
    return;
  }

  // One run: until --duration of plant time, or Ctrl-C.
  if (!lockstep) plant.start(speed);
  await new Promise((resolve) => {
    let timer = setInterval(() => {
      if (plant.ended) done();
    }, 50);
    const done = () => {
      if (!timer) return;
      clearInterval(timer);
      timer = null;
      resolve();
    };
    process.once('SIGINT', done);
    process.once('SIGTERM', done);
  });
  plant.stop();
  await close();
  const counters = Object.fromEntries((spec.kpis ?? []).flatMap((k) => (typeof k.rate === 'string' ? [[k.rate, plant.sim.metrics.count(k.rate)]] : [])));
  const summary = { seconds: r1(plant.sim.time), steps: plant.stats.steps, modbus: server ? { port: server.port, ...server.stats } : undefined, mqtt: link ? link.stats : undefined, commands: plant.stats.commands, counters, faults: plant.faults.length };
  if (flags.json) console.log(JSON.stringify(summary, null, 2));
  else {
    console.log(`emulate: ${summary.seconds} s of plant time, ${summary.steps} steps, ${summary.commands} command changes`);
    if (server) console.log(`  Modbus TCP: ${server.stats.connections} connections (${server.stats.refused} refused), ${server.stats.requests} requests, ${server.stats.exceptions} exceptions, ${server.stats.malformed} malformed`);
    if (link) console.log(`  MQTT: ${link.stats.published} published, ${link.stats.received} received, ${link.stats.applied} applied, ${link.stats.problems} problems`);
    for (const [k, v] of Object.entries(counters)) console.log(`  ${k}: ${v}`);
  }
}
