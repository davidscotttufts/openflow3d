// Seeded random merges for test/merge-fuzz.test.ts: 2 or 3 straight 3 m feeders at random angles
// (up to 150° either way) into one 8 m exit, random belt speeds, weights and priorities, exponential
// arrivals, square or mixed load sizes, and the three merge policies in turn.
import { type MergePolicy, Path, Rng, Simulation, Sink, Source, loadOverlaps, vec3 } from '../../src/core/index.js';

export interface MergeCase {
  index: number;
  policy: MergePolicy;
  angles: number[];
  mixed: boolean;
  feeders: { speed: number; weight: number; priority: number; meanGap: number }[];
}

export interface MergeResult {
  index: number;
  angles: number[];
  /** Samples (every 0.2 s) in which two loads overlapped. */
  overlaps: number;
  /** Loads delivered in the last 100 s: 0 means the merge locked up. */
  late: number;
  /** True if connecting the feeders warned that their belts overlap before the merge. */
  beltsWarned: boolean;
}

export function mergeCases(n: number, seed = 7): MergeCase[] {
  const r = new Rng(seed);
  const out: MergeCase[] = [];
  for (let index = 0; index < n; index++) {
    const policy = (['first-come', 'alternate', 'priority'] as const)[index % 3]!;
    const angles = Array.from({ length: 2 + (index % 2) }, () => Math.round(r.range(-150, 150)));
    const mixed = r.next() < 0.5;
    const feeders = angles.map(() => ({ speed: r.range(0.4, 1.5), weight: r.range(0.5, 3), priority: Math.floor(r.range(0, 3)), meanGap: r.range(1, 4) }));
    out.push({ index, policy, angles, mixed, feeders });
  }
  return out;
}

export function runMergeCase(c: MergeCase, seconds = 400, policy: MergePolicy = c.policy): MergeResult {
  const sim = new Simulation({ seed: c.index });
  let beltsWarned = false;
  sim.on('warning', (w) => {
    if (w.message.includes('belts overlap')) beltsWarned = true;
  });
  const sink = new Sink(sim, { id: 'k' });
  const out = sim.track({ id: 'out', path: Path.line(vec3(0, 0, 0), vec3(8, 0, 0)), mergePolicy: policy }).connect(sink);
  c.angles.forEach((deg, i) => {
    const a = (deg * Math.PI) / 180;
    const f = c.feeders[i]!;
    const t = sim.track({ id: `f${i}`, speed: f.speed, mergeWeight: f.weight, mergePriority: f.priority, path: Path.line(vec3(-Math.cos(a) * 3, 0, -Math.sin(a) * 3), vec3(0, 0, 0)) }).connect(out);
    new Source(sim, {
      id: `s${i}`,
      output: t,
      interval: (_s, rng) => rng.exp(f.meanGap),
      make: (_s, m) => (c.mixed ? { length: 0.3 + ((m * 7 + i) % 6) * 0.1, width: 0.25 + ((m * 5 + i) % 5) * 0.1 } : {}),
    });
  });
  let overlaps = 0;
  for (let t = 0; t < seconds - 100; t += 0.2) {
    sim.advanceTo(t);
    if (loadOverlaps(sim).length) overlaps++;
  }
  const before = sim.metrics.count('k.consumed');
  sim.run(100);
  return { index: c.index, angles: c.angles, overlaps, late: sim.metrics.count('k.consumed') - before, beltsWarned };
}

/** runMergeCase on the cases `ids` of mergeCases(n): for running pinned cases in a child process (test/helpers/child.ts). */
export function runMergeCasesById(n: number, ids: number[], seconds = 400, policy?: MergePolicy): MergeResult[] {
  const cases = mergeCases(n);
  return ids.map((i) => runMergeCase(cases[i]!, seconds, policy ?? cases[i]!.policy));
}
