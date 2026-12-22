// `openflow3d live-bridge`: run a controller-protocol bridge (Modbus TCP,
// OPC UA PubSub JSON over MQTT, or the OPC UA client, docs/live-bridges.md) and print what came of
// it, feeding a model in shadow or mirror mode, or writing the controller
// messages as JSON lines that examples/live/replay.mjs replays. Read-only
// towards the PLC. Called from bin/openflow3d.mjs, which checks the flags.
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { Simulation, assertScenario, buildScenario } from '../dist/core/index.js';
import { LiveConveyor, parseControllerRecording, validateControllerMap } from '../dist/live/index.js';
import { ModbusPoller, OpcUaClientBridge, OpcUaPubSubBridge, validateBridgeMap } from '../dist/live/node/index.js';
import { OPCUA_CONNECT_FLAGS, needOpcUaPackage, opcuaConnectOptions } from './opcua-cli.mjs';

/**
 * @param {object} o
 * @param {Record<string, any>} o.flags   the parsed flags
 * @param {(file: string) => any} o.read  read a JSON file or fail
 * @param {(msg: string) => never} o.fail print and exit 1
 * @param {(k: string) => number | undefined} o.num a checked number flag
 */
export async function liveBridge({ flags, read, fail, num }) {
  const map = read(flags.map);
  const problems = validateBridgeMap(map);
  if (problems.length) fail(`${flags.map}: ${problems.length === 1 ? problems[0] : `\n  ${problems.join('\n  ')}`}`);
  const modbusPoints = map.points.filter((p) => p.modbus || p.reason?.modbus).length;
  const opcuaPoints = map.points.filter((p) => p.opcua || p.reason?.opcua).length;
  const clientPoints = map.points.filter((p) => p.opcuaNode || p.reason?.opcuaNode).length;
  const clientFlags = OPCUA_CONNECT_FLAGS.filter((k) => flags[k] !== undefined);
  if (flags.mode !== undefined && flags.mode !== 'shadow' && flags.mode !== 'mirror') fail(`--mode must be shadow or mirror, not "${flags.mode}"`);
  if (flags.mode !== undefined && flags.scenario === undefined) fail('--mode needs --scenario (the model to check or drive)');
  if (flags.seed !== undefined && flags.scenario === undefined) fail('--seed needs --scenario');
  if (flags['controller-map'] !== undefined && flags.scenario === undefined) fail('--controller-map needs --scenario (it ties tags to the scenario\'s ids)');
  if (flags.replay !== undefined) {
    if (!opcuaPoints) fail('--replay plays recorded OPC UA PubSub messages: the bridge map has no opcua points');
    if (flags.modbus !== undefined || flags.mqtt !== undefined || flags.opcua !== undefined) fail('--replay reads a recording: --modbus, --mqtt and --opcua do not apply');
    if (clientFlags.length) fail(`--replay reads a recording: --${clientFlags[0]} does not apply`);
    if (flags.speed !== undefined) fail('--replay runs as fast as it can: --speed does not apply');
  }
  if (flags.modbus !== undefined && !modbusPoints) fail('--modbus: the bridge map has no points read over Modbus');
  if (flags.mqtt !== undefined && !opcuaPoints) fail('--mqtt: the bridge map has no opcua points');
  if (flags.opcua !== undefined && !clientPoints) fail('--opcua: the bridge map has no points read with opcuaNode (the OPC UA client reads only those; opcua points are PubSub fields)');
  if (clientFlags.length && !clientPoints) fail(`--${clientFlags[0]}: the bridge map has no points read with opcuaNode`);
  let opcuaOptions = null;
  if (clientPoints && flags.replay === undefined) {
    const endpoint = flags.opcua ?? map.opcuaClient?.endpoint;
    if (endpoint === undefined) fail('the bridge map has opcuaNode points but no opcuaClient.endpoint; give the server with --opcua opc.tcp://host:4840');
    // Never echo an endpoint with a user name or password in it.
    if (/^[a-z.]+:\/\/[^/]*@/i.test(endpoint)) fail('--opcua must be an opc.tcp:// endpoint with no user name or password in it: give the user with --user and the password in --password-file or OPENFLOW3D_OPCUA_PASSWORD');
    if (!/^opc\.tcp:\/\/[^@/]+(\/.*)?$/.test(endpoint)) fail(`--opcua must be an opc.tcp:// endpoint, such as opc.tcp://10.0.0.20:4840, not "${endpoint}"`);
    opcuaOptions = { endpoint, ...opcuaConnectOptions(flags, fail) };
    await needOpcUaPackage('openflow3d live-bridge (OPC UA client)', fail);
  }
  let host;
  let port;
  if (flags.modbus !== undefined) {
    const m = /^(.+):(\d{1,5})$/.exec(flags.modbus);
    if (!m || Number(m[2]) < 1 || Number(m[2]) > 65535) fail(`--modbus must be host:port (port 1 to 65535), not "${flags.modbus}"`);
    host = m[1];
    port = Number(m[2]);
  }
  if (flags.mqtt !== undefined && !/^wss?:\/\//.test(flags.mqtt)) fail(`--mqtt must be a ws:// or wss:// broker URL, not "${flags.mqtt}"`);
  const speed = num('speed') ?? 1;
  if (speed > 100) fail(`--speed must be at most 100, not ${flags.speed}`);

  // The model, when there is one.
  let sim = null;
  let live = null;
  const mode = flags.mode ?? 'shadow';
  const alarms = [];
  const r1 = (x) => Math.round(x * 10) / 10;
  if (flags.scenario !== undefined) {
    let spec;
    try {
      spec = assertScenario(read(flags.scenario));
    } catch (e) {
      fail(`${flags.scenario}: ${e.message}`);
    }
    let cmap;
    if (flags['controller-map'] !== undefined) cmap = read(flags['controller-map']);
    else if (map.points.some((p) => p.tag !== undefined)) console.error(`warning: points name tags, but there is no --controller-map to tie them to the scenario: their messages will be "unknown"`);
    const model = mode === 'mirror' ? { ...spec, nodes: spec.nodes.filter((n) => n.type !== 'source') } : spec;
    sim = new Simulation({ seed: num('seed') ?? spec.seed ?? 1, dt: spec.dt, streams: spec.streams });
    buildScenario(sim, model);
    if (cmap !== undefined) {
      const bad = validateControllerMap(cmap, sim);
      if (bad.length) fail(`${flags['controller-map']}: ${bad.length === 1 ? bad[0] : `\n  ${bad.join('\n  ')}`}`);
    }
    live = new LiveConveyor(sim, {
      id: 'live',
      mode,
      ...(cmap !== undefined ? { map: cmap } : {}),
      onAlarm: (a) => {
        alarms.push(a);
        if (!flags.json) console.log(`${String(r1(a.t)).padStart(7)} s  alarm  ${a.kind.padEnd(10)} ${a.text}`);
      },
    });
  }

  // Where messages go: the model, a JSON-lines file, or (with neither) standard output.
  const out = flags.out;
  if (out) writeFileSync(out, `# Controller messages from openflow3d live-bridge (${map.source}${map.name ? `: ${map.name}` : ''}). Replay: node examples/live/replay.mjs --stream ${out}\n`);
  const counts = { messages: 0, applied: 0 };
  let clock = () => 0;
  const onMessage = (m) => {
    const at = Math.round(clock() * 1000) / 1000;
    counts.messages++;
    if (sim) {
      if (sim.time < at) sim.advanceTo(at);
      const [res] = live.feed(m);
      if (res === 'applied') counts.applied++;
    }
    if (out) appendFileSync(out, `${JSON.stringify({ at, topic: `bridge/${map.source}`, payload: m })}\n`);
    else if (!sim && !flags.json) console.log(JSON.stringify(m));
  };
  const status = (what) => (s, detail) => {
    if (!flags.json || s === 'error') console.error(`${what}: ${s}${detail ? ` ${detail}` : ''}`);
  };

  let poller = null;
  let pubsub = null;
  let client = null;
  let conn = null;
  let elapsed = 0;
  if (flags.replay !== undefined) {
    let records;
    try {
      records = parseControllerRecording(readFileSync(flags.replay, 'utf8'));
    } catch (e) {
      fail(`${flags.replay}: ${e.message}`);
    }
    // Offline and deterministic: the recording's own times are the clock, from a fixed start.
    let at = 0;
    const T0 = 1767225600;
    clock = () => at;
    pubsub = new OpcUaPubSubBridge(map, { onMessage, now: () => T0 + at });
    const duration = num('duration');
    for (const r of records) {
      if (duration !== undefined && r.at > duration) break;
      at = r.at;
      if (sim && sim.time < at) sim.advanceTo(at);
      pubsub.feed(r.payload);
    }
    elapsed = duration ?? (records.length ? records[records.length - 1].at : 0);
    if (sim && sim.time < elapsed) sim.advanceTo(elapsed);
  } else {
    const duration = num('duration');
    if (duration === undefined && !process.stdout.isTTY && !flags.out && !sim) console.error('runs until stopped (Ctrl-C); --duration sets a time');
    const start = performance.now();
    clock = () => ((performance.now() - start) / 1000) * speed;
    if (modbusPoints) {
      poller = new ModbusPoller(map, { onMessage, onStatus: status('modbus'), ...(host !== undefined ? { host, port } : {}) });
      poller.start();
    }
    if (opcuaPoints) {
      const url = flags.mqtt ?? map.opcua?.url;
      if (!url) fail('the bridge map has opcua points but no opcua.url; give the broker with --mqtt ws://host:port');
      if (typeof globalThis.WebSocket !== 'function') fail('reading OPC UA PubSub over MQTT needs a WebSocket client: Node 22 or newer has one built in');
      pubsub = new OpcUaPubSubBridge(map, { onMessage });
      conn = pubsub.connect({ url, onStatus: status('mqtt') });
    }
    if (opcuaOptions) {
      try {
        client = new OpcUaClientBridge(map, { onMessage, onStatus: status('opcua'), ...opcuaOptions });
      } catch (e) {
        fail(e.message);
      }
      client.start();
    }
    await new Promise((resolve) => {
      const timer = setInterval(() => {
        const now = clock();
        if (sim && sim.time < now) sim.advanceTo(duration !== undefined ? Math.min(now, duration) : now);
        if (duration !== undefined && now >= duration) {
          clearInterval(timer);
          resolve();
        }
      }, 50);
      const stop = () => {
        clearInterval(timer);
        resolve();
      };
      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);
    });
    elapsed = duration ?? clock();
    if (poller) await poller.stop();
    if (client) await client.stop();
    conn?.close();
  }

  // The summary.
  const bridges = {};
  if (poller) bridges.modbus = { host: poller.host, port: poller.port, ...poller.stats };
  if (pubsub) bridges.opcua = { ...(flags.replay !== undefined ? { replay: flags.replay } : { url: flags.mqtt ?? map.opcua?.url }), ...pubsub.stats };
  if (client) bridges.opcuaClient = { endpoint: client.endpoint, securityPolicy: client.securityPolicy, securityMode: client.securityMode, ...client.stats };
  const bridgeProblems = [...(poller?.problems ?? []), ...(pubsub?.problems ?? []), ...(client?.problems ?? [])].sort((a, b) => a.t - b.t);
  if (flags.json) {
    const res = { source: map.source, seconds: r1(elapsed), messages: counts.messages, bridges, problems: bridgeProblems.slice(-20) };
    if (live)
      Object.assign(res, {
        model: { scenario: flags.scenario, mode, stats: live.stats },
        alarms: alarms.map((a) => ({ t: r1(a.t), kind: a.kind, target: a.target, side: a.side, text: a.text, ...(a.cleared !== undefined ? { cleared: r1(a.cleared) } : {}) })),
        equipment: live.equipment.map((e) => ({ target: e.target, state: e.state, reason: e.reason })),
        notApplied: live.problems.slice(-20).map((p) => ({ t: r1(p.t), result: p.result, reason: p.reason })),
      });
    if (out) res.written = out;
    console.log(JSON.stringify(res, null, 2));
    return;
  }
  console.log(`live-bridge: ${r1(elapsed)} s, ${counts.messages} messages from ${map.source}${out ? ` (written to ${out})` : ''}`);
  if (poller) {
    const s = poller.stats;
    console.log(`  Modbus TCP ${poller.host}:${poller.port}: ${s.polls} polls, ${s.requests} requests, ${s.exceptions} exceptions, ${s.timeouts} timeouts, ${s.malformed} malformed, ${s.reconnects} reconnects; ${s.heartbeats} of the messages were heartbeats`);
  }
  if (pubsub) {
    const s = pubsub.stats;
    console.log(`  OPC UA PubSub ${flags.replay ?? flags.mqtt ?? map.opcua?.url}: ${s.payloads} payloads, ${s.dataSets} dataset messages, ${s.unmatched} unmatched, ${s.duplicate} duplicate, ${s.outOfOrder} out of order, ${s.bad} bad, ${s.uncertain} uncertain, ${s.malformed} malformed`);
  }
  if (client) {
    const s = client.stats;
    console.log(
      `  OPC UA client ${client.endpoint} (${client.securityPolicy}, ${client.securityMode}): ${s.connects} sessions, ${s.reconnects} reconnects, ${s.failures} failed connections, ${s.monitored} nodes watched, ${s.refused} refused, ${s.dataChanges} data changes, ${s.bad} bad, ${s.uncertain} uncertain; ${s.heartbeats} of the messages were heartbeats`,
    );
  }
  if (bridgeProblems.length) {
    console.log(`  not sent (newest ${Math.min(10, bridgeProblems.length)} of ${bridgeProblems.length}):`);
    for (const p of bridgeProblems.slice(-10)) console.log(`    ${p.point ? `${p.point}: ` : ''}${p.reason}`);
  }
  if (live) {
    const st = live.stats;
    console.log(`model (${mode}, ${flags.scenario}): ${st.applied} applied, ${st.unknown} unknown, ${st.invalid} invalid, ${st.duplicate} duplicate, ${st.outOfOrder} out of order`);
    for (const e of live.equipment) console.log(`  ${e.target.padEnd(10)} ${e.state.padEnd(8)} since ${r1(e.since)} s${e.reason ? `  ${e.reason}` : ''}`);
    for (const p of live.problems.slice(-5)) console.log(`  not applied: ${p.result} ${p.reason}`);
    if (mode === 'shadow') {
      console.log(`alarms: ${alarms.length} (${live.activeAlarms.length} still active)`);
      for (const a of alarms) console.log(`  ${String(r1(a.t)).padStart(7)} s  ${a.kind.padEnd(10)} ${a.text}${a.cleared !== undefined ? ` (cleared at ${r1(a.cleared)} s)` : ''}`);
    }
  }
}
