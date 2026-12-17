import { Path, Simulation, Sink, Source, Station, vec3 } from '../dist/core/index.js';
import type { Router } from '../dist/core/index.js';
for (const gap of [8,5]) for (const N of [3,4]) for (const seed of [1,2,3]) {
const sim = new Simulation({ seed });

const H = 0.8; // conveyor height
const done = new Sink(sim, { id: 'done' });
const stations = (N===4?[3,6,9,12]:[3,6,9]).map((x, i) =>
  new Station(sim, {
    id: `pick${i + 1}`,
    position: vec3(x, H, 2.2),
    processTime: (_load, s) => 20 + s.rng.next() * 20, // 20–40 s
    output: sim.track({ id: `out${i + 1}`, path: Path.line(vec3(x, H, 2.9), vec3(x, H, 5)) }).connect(done),
  }),
);

const xs = (N===4?[3,6,9,12]:[3,6,9]);
const spurs = xs.map((x, i) => sim.track({ id: `spur${i + 1}`, path: Path.line(vec3(x, H, 0), vec3(x, H, 1.6)) }).connect(stations[i]!));
const prefersSpur: Router = (load, track) => track.exits.find((e) => e.canAccept(load)) ?? null;
const segments = xs.map((x, i) =>
  sim.track({ id: `main${i + 1}`, path: Path.line(vec3(i ? xs[i - 1] : 0, H, 0), vec3(x, H, 0)), speed: 0.6, router: prefersSpur }),
);
segments.forEach((seg, i) => seg.connect(spurs[i]!, ...(segments[i + 1] ? [segments[i + 1]!] : [])));

new Source(sim, { id: 'arrivals', output: segments[0]!, interval: (s) => s.rng.exp(gap) });

sim.run(3600);console.log(gap,N,seed,'done',sim.metrics.count('done.consumed'),'blocked',sim.metrics.count('arrivals.blocked'),stations.map(s=>s.utilisation().toFixed(3)).join(' '));}
