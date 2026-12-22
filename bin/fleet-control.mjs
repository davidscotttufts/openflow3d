// `openflow3d fleet-control`: run a scenario and turn its fleet's dispatch
// decisions into VDA 5050 orders (openflow3d/fleet-control, docs/fleet-control.md).
// Dry-run unless --live AND --i-understand-this-moves-real-vehicles are both
// given. `--broker memory` runs everything in this process with simulated
// vehicles; a ws:// broker is for a test fleet manager or simulator.
// Called from bin/openflow3d.mjs, which checks the flags.
import { writeFileSync, appendFileSync } from 'node:fs';
import { LiveFleet, Simulation, assertScenario, buildScenario, vda5050Report, vda5050Topic } from '../dist/core/index.js';
import { FleetController, FleetOrderBridge, MemoryBroker, SimulatedVda5050Vehicle, connectVda5050Mqtt } from '../dist/fleet-control/index.js';

const FILE_KEYS = ['fleetControl', 'fleet', 'mapId', 'vehicles', 'geofence', 'interfaceName', 'majorVersion', 'limits', 'watchdog', 'offset', 'baseNodes'];
export const I_UNDERSTAND = 'i-understand-this-moves-real-vehicles';

const SAFETY = `Safety: openflow3d fleet-control is built and tested only against simulated vehicles and a local
test broker. Use it with test fleet managers and simulators. Using it on a real site needs the owner's
approval first, and the site's own safety rules apply. It does not replace the vehicles' own safety
systems (scanners, bumpers, emergency stops) or the site's fleet manager. See docs/fleet-control.md.`;

/**
 * @param {object} o
 * @param {Record<string, any>} o.flags   the parsed flags
 * @param {string} o.scenarioFile         the scenario file
 * @param {(file: string) => any} o.read  read a JSON file or fail
 * @param {(msg: string) => never} o.fail print and exit 1
 * @param {(k: string) => number | undefined} o.num a checked number flag
 */
export async function fleetControl({ flags, scenarioFile, read, fail, num }) {
  if (flags.vehicles === undefined) fail('give the vehicle file (allow-list, map, geofence) with --vehicles allow.json');
  if (flags.broker === undefined) fail('give the broker with --broker ws://host:port (a test broker) or --broker memory (in this process, with simulated vehicles)');
  const memory = flags.broker === 'memory';
  if (!memory && !/^wss?:\/\//.test(flags.broker)) fail(`--broker must be a ws:// or wss:// broker URL, or "memory", not "${flags.broker}"`);
  if (flags[I_UNDERSTAND] && !flags.live) fail(`--${I_UNDERSTAND} goes with --live`);
  const file = read(flags.vehicles);
  if (!file || typeof file !== 'object' || Array.isArray(file)) fail(`${flags.vehicles}: must be an object { fleetControl: 1, mapId, vehicles, geofence, ... }`);
  if (file.fleetControl !== 1) fail(`${flags.vehicles}: must say "fleetControl": 1 (the file format version)`);
  for (const k of Object.keys(file)) if (!FILE_KEYS.includes(k)) fail(`${flags.vehicles}: unknown key "${k}"; known keys: ${FILE_KEYS.join(', ')}`);
  const speed = num('speed') ?? 1;
  if (speed > 100) fail(`--speed must be at most 100, not ${flags.speed}`);
  if (memory && flags.speed !== undefined) fail('--broker memory runs as fast as it can: --speed does not apply');
  if (memory && flags.simulate) fail('--broker memory always runs simulated vehicles: --simulate is for a ws:// broker');

  let spec;
  try {
    spec = assertScenario(read(scenarioFile));
  } catch (e) {
    fail(`${scenarioFile}: ${e.message}`);
  }
  const fleets = spec.nodes.filter((n) => n.type === 'fleet');
  const fleetId = file.fleet ?? (fleets.length === 1 ? fleets[0].id : undefined);
  if (fleetId === undefined) fail(fleets.length ? `${scenarioFile} has ${fleets.length} fleets (${fleets.map((f) => f.id).join(', ')}): say which in the vehicle file as "fleet"` : `${scenarioFile} has no fleet`);
  if (!fleets.some((f) => f.id === fleetId)) fail(`${flags.vehicles}: fleet "${fleetId}" is not a fleet in ${scenarioFile}`);
  if (!Array.isArray(file.vehicles)) fail(`${flags.vehicles}: vehicles must be a list of { manufacturer, serialNumber }, one per simulated vehicle in order`);

  const sim = new Simulation({ seed: num('seed') ?? spec.seed ?? 1, dt: spec.dt, streams: spec.streams });
  buildScenario(sim, spec);
  const fleet = sim.node(fleetId);
  // Live only with both flags: without the second, it is refused below once the safety summary is printed.
  const live = !!flags.live && !!flags[I_UNDERSTAND];
  const broker = memory ? new MemoryBroker({ autoFlush: false }) : null;
  let transport = null;
  const opened = [];
  const status = (what) => (s, detail) => {
    if (!flags.json || s === 'error') console.error(`${what}: ${s}${detail ? ` ${detail}` : ''}`);
  };
  if (!memory) {
    if (typeof globalThis.WebSocket !== 'function') fail('a ws:// broker needs a WebSocket client: Node 22 or newer has one built in');
    transport = connectVda5050Mqtt(flags.broker, { onStatus: status('broker') });
    opened.push(transport);
    try {
      await transport.ready;
    } catch (e) {
      fail(e.message.replace(/^connectVda5050Mqtt: /, ''));
    }
  } else transport = broker.client();

  // Controller time: simulated seconds. With a ws:// broker they follow the wall clock × --speed.
  const audit = [];
  const alarms = [];
  const out = flags.out;
  if (out) writeFileSync(out, '');
  let controller;
  try {
    controller = new FleetController({
      transport,
      enabled: true,
      mode: live ? 'live' : 'dry-run',
      vehicles: file.vehicles,
      mapId: file.mapId,
      geofence: file.geofence,
      ...(file.interfaceName !== undefined && { interfaceName: file.interfaceName }),
      ...(file.majorVersion !== undefined && { majorVersion: file.majorVersion }),
      ...(file.limits !== undefined && { limits: file.limits }),
      ...(file.watchdog !== undefined && { watchdog: file.watchdog }),
      now: () => sim.time,
      ...(memory && { timestamp: () => new Date(Date.UTC(2026, 0, 1) + sim.time * 1000).toISOString() }),
      onAudit: (e) => {
        audit.push(e);
        if (out) appendFileSync(out, `${JSON.stringify(e)}\n`);
      },
      onAlarm: (a) => {
        alarms.push(a);
        if (!flags.json) console.log(`${String(Math.round(a.t * 10) / 10).padStart(7)} s  alarm  ${a.serialNumber}  ${a.kind}: ${a.text}`);
      },
    });
  } catch (e) {
    fail(`${flags.vehicles}: ${e.message.replace(/^FleetController: /, '')}`);
  }
  const summary = `${controller.safetySummary()}\n\n${SAFETY}`;
  if (flags.live && !flags[I_UNDERSTAND]) {
    for (const t of opened) t.close();
    console.error(`--live was asked for; these are the guards it would run with:\n${summary.replace(/^mode: .*\n/, '')}\n`);
    fail(`--live publishes real orders: add --${I_UNDERSTAND} if this is a test fleet manager or simulator and the owner has approved it. Without --live it is a dry run and sends nothing.`);
  }
  if (!flags.json) console.log(`${summary}\n`);

  let bridge;
  try {
    bridge = new FleetOrderBridge(fleet, controller, {
      vehicles: file.vehicles.map((v) => v.serialNumber),
      ...(file.offset !== undefined && { offset: file.offset }),
      ...(file.baseNodes !== undefined && { baseNodes: file.baseNodes }),
    });
  } catch (e) {
    fail(`${flags.vehicles}: ${e.message.replace(/^FleetOrderBridge: /, '')}`);
  }

  // Simulated vehicles (always with --broker memory; with --simulate on a ws:// broker), and the twin.
  const vehicles = [];
  if (memory || flags.simulate) {
    for (const [i, ref] of file.vehicles.entries()) {
      const w = fleet.vehicles[i].node;
      const p = bridge.mapPosition(w);
      let t = transport;
      if (!memory) {
        t = connectVda5050Mqtt(flags.broker, { onStatus: status(`vehicle ${ref.serialNumber}`) });
        opened.push(t);
        await t.ready;
      } else t = broker.client();
      vehicles.push(new SimulatedVda5050Vehicle({ transport: t, manufacturer: ref.manufacturer, serialNumber: ref.serialNumber, mapId: file.mapId, start: { x: p.x, y: p.y, nodeId: fleet.waypointIds[w] }, speed: fleet.speed, handlingTime: fleet.handlingTime, ...(file.interfaceName !== undefined && { interfaceName: file.interfaceName }), ...(file.majorVersion !== undefined && { majorVersion: file.majorVersion }), ...(memory && { timestamp: () => new Date(Date.UTC(2026, 0, 1) + sim.time * 1000).toISOString() }) }));
    }
  }
  const twin = new Simulation({ seed: 1 });
  const mirror = new LiveFleet(twin, { id: 'mirror', kind: fleet.kind });
  transport.subscribe([vda5050Topic({ interfaceName: file.interfaceName, majorVersion: file.majorVersion })], (_t, p) => {
    const r = p && typeof p === 'object' ? vda5050Report(p) : null;
    if (r) mirror.report(r);
  });

  const duration = num('duration') ?? spec.duration ?? 3600;
  const dt = 0.5;
  const step = () => {
    sim.run(dt);
    for (const v of vehicles) v.step(sim.time);
    broker?.flush();
    controller.tick();
    bridge.update();
    broker?.flush();
    twin.advanceTo(sim.time);
  };
  let interrupted = false;
  if (memory) {
    while (sim.time < duration - 1e-9) step();
  } else {
    // One step per tick, so messages travel between steps; ticks every dt / speed seconds (at least 5 ms).
    // Past --speed 10 or so, a slow broker can trip the watchdog: its time is simulated seconds.
    const start = performance.now();
    await new Promise((resolve) => {
      const timer = setInterval(() => {
        const due = Math.min(duration, ((performance.now() - start) / 1000) * speed);
        if (sim.time < due - 1e-9) step();
        if (sim.time >= duration - 1e-9) {
          clearInterval(timer);
          resolve();
        }
      }, Math.max(5, (dt / speed) * 1000));
      const stop = () => {
        interrupted = true;
        clearInterval(timer);
        resolve();
      };
      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);
    });
  }
  // Leave nothing moving: stop and cancel every vehicle that was ordered.
  controller.stop(interrupted ? 'interrupted' : 'the run ended');
  broker?.flush();
  await new Promise((r) => setTimeout(r, memory ? 0 : 200));
  for (const v of vehicles) v.close();
  for (const t of opened) t.close();
  controller.close();

  const byOutcome = {};
  const reasons = {};
  for (const a of audit) {
    byOutcome[a.outcome] = (byOutcome[a.outcome] ?? 0) + 1;
    if (a.outcome === 'suppressed' || a.outcome === 'failed') {
      const r = a.reason.replace(/[":(].*$/, '').trim();
      reasons[r] = (reasons[r] ?? 0) + 1;
    }
  }
  const res = {
    scenario: scenarioFile,
    fleet: fleetId,
    broker: memory ? 'memory' : flags.broker,
    mode: live ? 'live' : 'dry-run',
    seconds: Math.round(sim.time * 10) / 10,
    ...(interrupted && { interrupted: true }),
    trips: bridge.counts.trips,
    messages: byOutcome,
    notSentReasons: reasons,
    alarms: alarms.map((a) => ({ t: Math.round(a.t * 10) / 10, serialNumber: a.serialNumber, kind: a.kind, text: a.text })),
    ...(vehicles.length && { simulatedVehicles: vehicles.map((v) => ({ serialNumber: v.serialNumber, picked: v.picked, delivered: v.delivered, rejected: v.rejected })) }),
    twin: mirror.vehicles.map((v) => ({ id: v.id, x: Math.round(v.pos.x * 100) / 100, z: Math.round(v.pos.z * 100) / 100, loaded: v.loaded })),
    ...(out && { audit: out }),
  };
  if (flags.json) {
    console.log(JSON.stringify(res, null, 2));
    return;
  }
  console.log(`fleet-control (${res.mode}): ${res.seconds} s of ${scenarioFile}, fleet "${fleetId}", ${res.trips} trips decided`);
  console.log(`  messages: ${Object.entries(byOutcome).map(([k, n]) => `${n} ${k}`).join(', ') || 'none'}${out ? ` (audit log: ${out})` : ''}`);
  for (const [r, n] of Object.entries(reasons)) console.log(`    not sent: ${n} × ${r}`);
  console.log(`  alarms: ${alarms.length}`);
  for (const v of res.simulatedVehicles ?? []) console.log(`  simulated ${v.serialNumber}: ${v.picked} picked, ${v.delivered} delivered${v.rejected ? `, ${v.rejected} orders rejected` : ''}`);
  console.log(`  twin: ${mirror.vehicles.length} vehicle(s) seen${mirror.vehicles.length ? `: ${res.twin.map((v) => `${v.id} at (${v.x}, ${v.z})`).join(', ')}` : ''}`);
  if (!live) console.log('  dry run: nothing was published. Each message it would have sent is in the audit log (-o audit.jsonl).');
}
