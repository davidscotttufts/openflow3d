// A simulated PLC for the example parcel hub with a palletizer cell
// (parcel-hub-palletizer.json, an invented site), serving its registers over
// Modbus TCP so a bridge can be tried without a plant. The "plant" is the
// scenario simulated with its own seed, in real time (or faster with
// --speed), with a jam on main2 at 100 s and the palletizer faulted at 220 s.
// The register layout is in parcel-hub-modbus.json. Listens on 127.0.0.1 only.
//
//   npm run build
//   node examples/live/sim-plc.mjs                     # port 5020, real time, 300 s
//   node examples/live/sim-plc.mjs --speed 5 --port 5020
//
// then, in another terminal (see docs/live-bridges.md):
//   node bin/openflow3d.mjs live-bridge --map examples/live/parcel-hub-modbus.json \
//     --controller-map examples/live/parcel-hub-map.json \
//     --scenario examples/live/parcel-hub-palletizer.json --mode shadow --speed 5 --duration 64
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { Simulation, buildScenario, failures } from '../../dist/core/index.js';
import { SimulatedModbusPlc } from '../../dist/live/node/index.js';

const here = dirname(fileURLToPath(import.meta.url));
const { values: a } = parseArgs({
  options: {
    port: { type: 'string', default: '5020' },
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

const plc = new SimulatedModbusPlc({ port });
await plc.listen();
const log = (s) => a.quiet || console.log(`${String(Math.round(sim.time)).padStart(4)} s  ${s}`);
log(`simulated PLC on 127.0.0.1:${plc.port}, unit 1, ${speed}x real time, for ${duration} s of plant time`);

// The register layout (parcel-hub-modbus.json). Holding registers:
const CONVEYORS = [['induct', 0], ['main', 1], ['spur', 2], ['main2', 3]]; // state: 0 stopped, 1 running, 2 blocked, 3 faulted
const CV04_FAULT = 4; // 0 none, 7 jam at PE-41
const PK1_STATE = 10; // 10 idle, 11 working, 12 starved, 13 blocked, 19 faulted
const PK1_FAULT = 11; // 0 none, 2 out of labels
const SHIP_COUNT = 40; // uint32, high word first (ABCD): pallets shipped
const PACK_COUNT = 42; // uint32, low word first (CDAB): cartons packed
// Input registers: the palletizer cell.
const PAL_STATE = 30; // 1 idle, 2 working, 3 starved, 4 faulted
const PAL_FAULT = 31; // 0 none, 5 stretch wrapper fault
// Discrete inputs: photo-eyes (1 = load seen), except CV04's, whose beam is made when clear (1 = clear).
const EYES = [['induct', 7, 0], ['main', 5, 1], ['main', 9.5, 2], ['spur', 3, 3], ['main2', 2, 4, true]];

const faults = [
  { target: 'main2', from: 100, to: 170, down: () => { plc.set('holding', 3, 3); plc.set('holding', CV04_FAULT, 7); }, up: () => { plc.set('holding', 3, 1); plc.set('holding', CV04_FAULT, 0); }, text: 'main2 jammed at PE-41' },
  { target: 'pal', from: 220, to: 250, down: () => { plc.set('input', PAL_STATE, 4); plc.set('input', PAL_FAULT, 5); }, up: () => plc.set('input', PAL_FAULT, 0), text: 'palletizer faulted: stretch wrapper' },
];
for (const [, r] of CONVEYORS) plc.set('holding', r, 1);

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
  for (const [track, at, addr, inverted] of EYES) {
    const seen = sim.node(track).loads.some((l) => Math.abs(l.s - at) <= l.length / 2);
    plc.set('discrete', addr, seen !== !!inverted);
  }
  const pack = sim.node('pack');
  if (!f.isDown('pack')) plc.set('holding', PK1_STATE, pack.occupancy > 0 ? 11 : 12);
  const pal = sim.node('pal');
  if (!f.isDown('pal')) plc.set('input', PAL_STATE, pal.placement ? 2 : 3);
  plc.setValue('holding', SHIP_COUNT, sim.metrics.count('ship.consumed'), 'uint32', 'ABCD');
  plc.setValue('holding', PACK_COUNT, sim.metrics.count('packed.consumed'), 'uint32', 'CDAB');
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
    log(`done: ${plc.received.length} requests answered, every one a read (function codes ${[...new Set(plc.received.map((r) => r.fc))].sort().join(', ')})`);
    plc.close().then(() => process.exit(0));
  }
}, 20);
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => plc.close().then(() => process.exit(0)));
