import { Simulation, Station, failures, recordStates, statesCSV, vec3 } from '../dist/core/index.js';

const sim = new Simulation({ seed: 1, dt: 0.25 });
const pack = new Station(sim, { id: 'pack', position: vec3(5, 0, 0), processTime: 30 });
const pick = new Station(sim, { id: 'pick', position: vec3(0, 0, 0), processTime: 10, output: pack });
for (const t of [0, 12, 50]) sim.at(t, () => pick.accept(sim.createLoad()));
failures(sim).schedule('pack', 100, 20);

const rec = recordStates(sim);
sim.run(150);
const log = rec.log();

console.log(statesCSV(log));
// resource,state,from,to,duration
// pick,busy,0,10,10
// pick,starved,10,12,2
// pick,busy,12,22,10
// pick,blocked,22,40,18
// ...
const pickRow = log.summary.find((r) => r.resource === 'pick')!;
console.log(`pick blocked ${(pickRow.share.blocked * 100).toFixed(0)}% of the time`);
if (pickRow.time.blocked !== 28) throw new Error('expected 28 s blocked: 22–40 and 60–70');
