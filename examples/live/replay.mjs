// Replay a recorded controller stream into a model, without a plant, and print
// what LiveConveyor made of it. Needs the built library (npm run build).
//
//   node examples/live/replay.mjs                       # mirror the example parcel hub
//   node examples/live/replay.mjs --mode shadow         # compare it with the model instead
//   node examples/live/replay.mjs --scenario s.json --map m.json --stream s.jsonl --mode shadow --every 60
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { Simulation, buildScenario } from '../../dist/core/index.js';
import { forecast } from '../../dist/data/index.js';
import { ControllerReplay, LiveConveyor, parseControllerRecording } from '../../dist/live/index.js';

const here = dirname(fileURLToPath(import.meta.url));
const { values: a } = parseArgs({
  options: {
    scenario: { type: 'string', default: join(here, 'parcel-hub.json') },
    map: { type: 'string', default: join(here, 'parcel-hub-map.json') },
    stream: { type: 'string', default: join(here, 'parcel-hub-stream.jsonl') },
    mode: { type: 'string', default: 'mirror' },
    seed: { type: 'string', default: '1' },
    every: { type: 'string', default: '60' },
  },
});
if (a.mode !== 'mirror' && a.mode !== 'shadow') throw new Error(`--mode must be mirror or shadow, got ${a.mode}`);
const spec = JSON.parse(readFileSync(a.scenario, 'utf8'));
const map = JSON.parse(readFileSync(a.map, 'utf8'));
const records = parseControllerRecording(readFileSync(a.stream, 'utf8'));
const seed = Number(a.seed);

// Mirror: loads come from the plant, so the model's own sources are left out.
const model = a.mode === 'mirror' ? { ...spec, nodes: spec.nodes.filter((n) => n.type !== 'source') } : spec;
const sim = new Simulation({ seed });
buildScenario(sim, model);
const end = records.length ? records[records.length - 1].at : 0;
const every = Number(a.every);
const fc = a.mode === 'shadow' && end >= every ? forecast(spec, {}, { every, horizon: Math.floor(end / every) * every }) : undefined;
const live = new LiveConveyor(sim, { id: 'live', mode: a.mode, map, ...(fc ? { forecast: fc } : {}) });
new ControllerReplay(live, records);
sim.advanceTo(end + 1);

const r = (x) => Math.round(x * 10) / 10;
console.log(`${a.mode}: ${records.length} records over ${r(end)} s`);
console.log('messages', live.stats);
console.log('plant counters', live.counters);
for (const e of live.equipment) console.log(`  ${e.target.padEnd(10)} ${e.state.padEnd(8)} since ${r(e.since)} s${e.reason ? `  ${e.reason}` : ''}`);
if (live.problems.length) console.log('not applied:');
for (const p of live.problems) console.log(`  ${String(r(p.t)).padStart(6)} s  ${p.result.padEnd(10)} ${p.reason}`);
if (a.mode === 'shadow') {
  console.log(`alarms: ${live.alarms.length}`);
  for (const al of live.alarms) console.log(`  ${String(r(al.t)).padStart(6)} s  ${al.kind.padEnd(10)} ${al.text}${al.cleared !== undefined ? ` (cleared at ${r(al.cleared)} s)` : ''}`);
}
