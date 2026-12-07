// A large layout for benchmarks: `lines` parallel conveyor loops, each a
// 200 m oval with a station spur, filled with loads.
import { Path, Simulation, Sink, Source, Station, vec3 } from '../src/core/index.js';

export function bigLayout(sim: Simulation, opts: { lines?: number; loadsPerLine?: number } = {}) {
  const lines = opts.lines ?? 40;
  const per = opts.loadsPerLine ?? 500;
  for (let i = 0; i < lines; i++) {
    const z = i * 6;
    const loop = sim.track({ id: `loop-${i}`, path: Path.from(vec3(0, 0.8, z)).straight(95).arc(2, 180).straight(95).arc(2, 180).build(), speed: 1, spacing: 0.02, policy: 'recirculate' });
    loop.connect(loop);
    const st = new Station(sim, { id: `st-${i}`, position: vec3(50, 0.8, z + 1.5), processTime: 2, output: new Sink(sim, { id: `out-${i}` }) });
    const spur = sim.track({ id: `spur-${i}`, path: Path.line(vec3(98, 0.8, z + 2), vec3(98, 0.8, z + 3)) }).connect(st);
    loop.exits.unshift(spur);
    new Source(sim, { id: `src-${i}`, output: loop, interval: 0.3, limit: per, make: (s) => ({ dest: s.rng.next() < 0.02 ? `out-${i}` : null }) });
  }
}
