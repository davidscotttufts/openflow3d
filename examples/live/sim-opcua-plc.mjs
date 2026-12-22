// A simulated PLC with an OPC UA server for the example parcel hub with a
// palletizer cell (parcel-hub-palletizer.json, an invented site), so the OPC UA
// client can be tried without a plant. The "plant" is the scenario simulated
// with its own seed, in real time (or faster with --speed), with a jam on
// main2 at 100 s and the palletizer faulted at 220 s, as in sim-plc.mjs. The
// address space is invented; parcel-hub-opcua-client.json reads it. Listens on
// 127.0.0.1 only, security None. Needs the optional package node-opcua.
//
//   npm run build
//   node examples/live/sim-opcua-plc.mjs                  # opc.tcp://127.0.0.1:4841, real time, 300 s
//   node examples/live/sim-opcua-plc.mjs --speed 10 --port 4841
//
// then, in another terminal (see docs/live-bridges.md):
//   node bin/openflow3d.mjs live-bridge --map examples/live/parcel-hub-opcua-client.json \
//     --controller-map examples/live/parcel-hub-map.json \
//     --scenario examples/live/parcel-hub-palletizer.json --mode shadow --speed 10 --duration 290
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { Simulation, buildScenario, failures } from '../../dist/core/index.js';
import { SimulatedOpcUaPlc } from '../../dist/live/node/index.js';

const here = dirname(fileURLToPath(import.meta.url));
const { values: a } = parseArgs({
  options: {
    port: { type: 'string', default: '4841' },
    speed: { type: 'string', default: '1' },
    seed: { type: 'string', default: '11' },
    duration: { type: 'string', default: '300' },
    quiet: { type: 'boolean', default: false },
  },
});
const port = Number(a.port);
const speed = Number(a.speed);
const duration = Number(a.duration);
if (!(Number.isInteger(port) && port >= 1 && port <= 65535)) throw new Error(`--port must be 1 to 65535, got ${a.port}`);
if (!(speed > 0 && speed <= 100)) throw new Error(`--speed must be more than 0 and at most 100, got ${a.speed}`);
if (!(duration > 0)) throw new Error(`--duration must be more than 0 seconds, got ${a.duration}`);

const spec = JSON.parse(readFileSync(join(here, 'parcel-hub-palletizer.json'), 'utf8'));
const sim = new Simulation({ seed: Number(a.seed) });
buildScenario(sim, { ...spec, seed: Number(a.seed) });
const f = failures(sim);

// The address space (invented), in parcel-hub-opcua-plc.json: conveyor states 0 stopped, 1 running,
// 2 blocked, 3 faulted; CV04's fault as text ("" none, "E07" jam at PE-41); the packing station 10 idle,
// 11 working, 12 starved, 13 blocked, 19 faulted, with fault 2 (out of labels); the palletizer cell 1 idle,
// 2 working, 3 starved, 4 faulted, with fault 5 (stretch wrapper); photo-eyes true when a load is seen,
// except CV04's (true when clear); CV02's two photo-eyes as bits 0 and 1 of one status word; counters of
// pallets shipped and cartons packed.
const space = JSON.parse(readFileSync(join(here, 'parcel-hub-opcua-plc.json'), 'utf8'));
const plc = new SimulatedOpcUaPlc({ port, variables: space.variables, namespaceUri: space.namespaceUri });
await plc.listen();
const log = (s) => a.quiet || console.log(`${String(Math.round(sim.time)).padStart(4)} s  ${s}`);
log(`simulated OPC UA PLC on ${plc.endpoint}, ${speed}x real time, for ${duration} s of plant time`);

const faults = [
  { target: 'main2', from: 100, to: 170, down: () => { plc.set('Hub1.CV04.Fault', 'E07'); plc.set('Hub1.CV04.State', 3); }, up: () => { plc.set('Hub1.CV04.Fault', ''); plc.set('Hub1.CV04.State', 1); }, text: 'main2 jammed at PE-41' },
  { target: 'pal', from: 220, to: 250, down: () => { plc.set('Hub1.Pal.Fault', 5); plc.set('Hub1.Pal.State', 4); }, up: () => plc.set('Hub1.Pal.Fault', 0), text: 'palletizer faulted: stretch wrapper' },
];
const seen = (track, at) => sim.node(track).loads.some((l) => Math.abs(l.s - at) <= l.length / 2);
const setIf = (name, v) => {
  if (plc.get(name) !== v) plc.set(name, v);
};

function update() {
  const now = sim.time;
  for (const x of faults) {
    if (Math.abs(now - x.from) < 1e-9) {
      f.set(x.target, true);
      x.down();
      log(x.text);
    }
    if (Math.abs(now - x.to) < 1e-9) {
      f.set(x.target, false);
      x.up();
      log(`${x.target} back`);
    }
  }
  setIf('Hub1.CV01.PE1', seen('induct', 7));
  setIf('Hub1.CV02.Eyes', (seen('main', 5) ? 1 : 0) | (seen('main', 9.5) ? 2 : 0));
  setIf('Hub1.CV03.PE1', seen('spur', 3));
  setIf('Hub1.CV04.PE1Clear', !seen('main2', 2));
  if (!f.isDown('pack')) setIf('Hub1.PK1.State', sim.node('pack').occupancy > 0 ? 11 : 12);
  if (!f.isDown('pal')) setIf('Hub1.Pal.State', sim.node('pal').placement ? 2 : 3);
  setIf('Hub1.Counters.Shipped', sim.metrics.count('ship.consumed'));
  setIf('Hub1.Counters.Packed', sim.metrics.count('packed.consumed'));
}

// Run the plant in step with the clock: each tick, advance to where the clock says.
const start = performance.now();
update();
const timer = setInterval(() => {
  const target = Math.min(duration, ((performance.now() - start) / 1000) * speed);
  while (sim.time < target - 1e-9) {
    sim.step();
    update();
  }
  if (sim.time >= duration - 1e-9) {
    clearInterval(timer);
    const services = Object.keys(plc.requests).sort().join(', ');
    log(`done: requests received ${services} (no Write or Call: the client only reads)`);
    plc.close().then(() => process.exit(0));
  }
}, 20);
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => plc.close().then(() => process.exit(0)));
