// openflow3d: the same system, with a conveyor in front of the pickers.
import { Path, Simulation, Sink, Source, Station, vec3 } from '../dist/core/index.js';
for (const seed of [1,2,3,4,5]) {

const sim = new Simulation({ seed });
const done = new Sink(sim, { id: 'done' });
const pick = new Station(sim, { id: 'pick', position: vec3(4, 0.8, 0), capacity: 2, processTime: (_l, s) => 20 + s.rng.next() * 20, output: done });
const feed = sim.track({ id: 'feed', path: Path.line(vec3(0, 0.8, 0), vec3(3.4, 0.8, 0)) }).connect(pick);
new Source(sim, { id: 'arrivals', output: feed, interval: (s) => s.rng.exp(8) });
sim.run(3600);
console.log(pick.utilisation(), sim.metrics.count('done.consumed'), sim.metrics.count('arrivals.blocked'));
// 0.999, 241 done, 215 blocked (seeds 1–5: 237–244 done, 148–224 blocked):
// two pickers at 30 s (240 an hour) can't keep up with 450 totes an hour

}
