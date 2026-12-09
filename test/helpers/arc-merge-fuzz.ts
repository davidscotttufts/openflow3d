// A seeded merge fuzz with arc-ended feeders, chained sub-merges, mixed belt speeds and load
// sizes (the fourth independent review's own fuzz). `arcMergeCase(seed, i)` builds case i of the
// sequence for `seed` and runs it, sampling overlaps every 0.2 s (`seconds: 0` only builds it).
import { type MergePolicy, Path, Rng, Simulation, Sink, Source, Station, loadOverlaps, pose, vec3 } from '../../src/core/index.js';

export interface ArcMergeResult {
  overlaps: number;
  /** Loads delivered in the last 100 s. */
  late: number;
  warnings: string[];
  /** A layout warning about the merge was raised. */
  warned: boolean;
}

export function arcMergeCase(seed: number, index: number, opts: { curveSpacing?: boolean; seconds?: number } = {}): ArcMergeResult {
  const r = new Rng(seed);
  for (let c = 0; ; c++) {
    const run = c === index;
    const policy = (['first-come', 'alternate', 'priority'] as MergePolicy[])[c % 3]!;
    const nf = 2 + Math.floor(r.next() * 4);
    const exitSpeed = r.range(0.3, 2.0);
    const spacing = r.next() < 0.3 ? 0 : r.range(0.02, 0.3);
    const chained = r.next() < 0.3;
    const blocking = r.next() < 0.3;
    const sim = new Simulation({ seed: c + 1, ...(opts.curveSpacing === undefined ? {} : { curveSpacing: opts.curveSpacing }) });
    const warnings: string[] = [];
    sim.on('warning', (w) => warnings.push(w.message));
    const sink = new Sink(sim, { id: 'k' });
    const down = blocking ? new Station(sim, { id: 'st', position: vec3(12, 0, 0), processTime: (l) => 0.5 + (l.id % 5) * 0.4, output: sink }) : sink;
    const out = sim.track({ id: 'out', speed: exitSpeed, spacing, path: Path.line(vec3(0, 0, 0), vec3(8, 0, 0)), mergePolicy: policy }).connect(down);
    for (let i = 0; i < nf; i++) {
      const deg = Math.round(r.range(-175, 175));
      const a = (deg * Math.PI) / 180;
      const sp = r.range(0.2, 2.5);
      const useArc = r.next() < 0.4;
      let path: Path;
      if (useArc) {
        const rad = r.range(0.6, 2);
        const turn = Math.round(r.range(-90, 90));
        r.range(1, 3); // an unused draw, kept so the sequence matches the review's
        const s = r.range(1, 3);
        const e = Path.from(vec3(0, 0, 0), deg - turn).straight(s).arc(rad, turn).build().end;
        path = Path.from(vec3(-e.x, 0, -e.z), deg - turn).straight(s).arc(rad, turn).build();
      } else path = Path.line(vec3(-Math.cos(a) * 3, 0, -Math.sin(a) * 3), vec3(0, 0, 0));
      const f = sim.track({ id: `f${i}`, speed: sp, spacing, mergeWeight: r.range(0.2, 4), mergePriority: Math.floor(r.range(0, 3)), path });
      f.connect(out);
      const mixed = r.next() < 0.5;
      const gap = r.range(0.5, 4);
      if (chained && i === 0) {
        for (let j = 0; j < 2; j++) {
          const a2 = ((deg + (j ? 60 : -60)) * Math.PI) / 180;
          const st = f.path.pointAt(0, pose());
          const g = sim.track({ id: `g${j}`, speed: r.range(0.3, 2), spacing, path: Path.line(vec3(st.x - Math.cos(a2) * 2.5, 0, st.z - Math.sin(a2) * 2.5), vec3(st.x, 0, st.z)) }).connect(f);
          new Source(sim, { id: `sg${j}`, output: g, interval: (_s, rng) => rng.exp(gap * 1.5) });
        }
        continue;
      }
      new Source(sim, { id: `s${i}`, output: f, interval: (_s, rng) => rng.exp(gap), make: (_s, m) => (mixed ? { length: 0.3 + ((m * 7 + i) % 6) * 0.1, width: 0.25 + ((m * 5 + i) % 5) * 0.1 } : {}) });
    }
    if (!run) continue;
    if (opts.seconds === 0) return { overlaps: 0, late: 0, warnings, warned: warnings.some((w) => /belts overlap|turn: it runs back|runs over the belt|belts of tracks/.test(w)) };
    const T = opts.seconds ?? 300;
    let overlaps = 0;
    for (let t = 0; t < T - 100; t += 0.2) {
      sim.advanceTo(t);
      if (loadOverlaps(sim).length) overlaps++;
    }
    const before = sim.metrics.count('k.consumed');
    sim.run(100);
    return { overlaps, late: sim.metrics.count('k.consumed') - before, warnings, warned: warnings.some((w) => /belts overlap|turn: it runs back|runs over the belt|belts of tracks/.test(w)) };
  }
}
