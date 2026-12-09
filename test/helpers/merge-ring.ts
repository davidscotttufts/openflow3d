// The search for a two-approach merge ring (test/merge-ring.test.ts). The ring: loads a1 ahead of a2 on
// approach A, b on approach B. b holds the merge against a1, so a1 waits; a2 is past its entry against b,
// so b waits for a2; a2 waits behind a1. Merge entries are worked out per pair of load sizes, so this
// needs a1's entry against b to lie more than the gap between a1 and a2 beyond a2's, while b's entry
// against a2 lies beyond its entry against a1.
import { type MergePolicy, Path, Rng, Simulation, Sink, Source, type Track, loadOverlaps, vec3 } from '../../src/core/index.js';

type Size = { length: number; width: number; height: number };

/** Belt width (m): loads here are up to 0.7 m wide and must fit on the belt (the early-overlap warning goes by belt widths). */
const BELT = 0.75;

/** Two straight approaches into one exit: A along +x, B at `angle` degrees; null if their belts overlap early (that warns) or B's start lies over the exit. */
function layout(angle: number, lenA: number, lenB: number, spacing: number, speeds: [number, number] = [1, 1], policy: MergePolicy = 'first-come') {
  const sim = new Simulation({ seed: 1 });
  sim.on('warning', () => {});
  const sink = new Sink(sim, { id: 'k' });
  const out = sim.track({ id: 'out', width: BELT, path: Path.line(vec3(0, 0, 0), vec3(8, 0, 0)), mergePolicy: policy }).connect(sink);
  const mk = (id: string, deg: number, len: number, speed: number) => {
    const a = (deg * Math.PI) / 180;
    return sim.track({ id, spacing, speed, width: BELT, path: Path.line(vec3(-Math.cos(a) * len, 0, -Math.sin(a) * len), vec3(0, 0, 0)) }).connect(out);
  };
  const A = mk('A', 0, lenA, speeds[0]);
  const B = mk('B', angle, lenB, speeds[1]);
  if (sim.warnings.some((w) => w.includes('belts overlap'))) return null;
  // B's start already lies over the exit for the biggest loads (a short approach turning back sharply): no order
  // of moves keeps such loads apart, so Track skips those checks there (see liesOver), as with turns over 150°.
  const big = { length: 0.9, width: 0.7, height: 0.3 };
  if ((B as unknown as { liesOver(e: Track, a: Size, b: Size): boolean }).liesOver(out, big, big)) return null;
  return { sim, out, A, B };
}

/**
 * Static check over random layouts and size triples: how close the ring's two conditions come to holding
 * at once (both slacks positive means a ring is possible). Returns the triples where it is, and the best margin.
 */
export function ringStatic(layouts: number, triples: number, seed = 11): { tried: number; possible: number; closest: number } {
  const r = new Rng(seed);
  let tried = 0;
  let possible = 0;
  let closest = -Infinity;
  for (let g = 0; g < layouts; g++) {
    const angle = Math.round(r.range(12, 150)) * (r.next() < 0.5 ? 1 : -1);
    const l = layout(angle, r.range(1.5, 6), r.range(1.5, 6), r.range(0, 0.2));
    if (!l) continue;
    const { out, A, B } = l;
    for (let k = 0; k < triples; k++) {
      tried++;
      const sz = (): Size => ({ length: r.range(0.2, 0.9), width: r.range(0.2, 0.7), height: 0.3 });
      const a1 = sz();
      const a2 = sz();
      const b = sz();
      const slackA = A.mergeEntry(out, a1, b) - A.mergeEntry(out, a2, b) - ((a1.length + a2.length) / 2 + A.spacing);
      const slackB = B.mergeEntry(out, b, a2) - B.mergeEntry(out, b, a1);
      const m = Math.min(slackA, slackB);
      if (Number.isFinite(m)) closest = Math.max(closest, m);
      if (slackA > 0 && slackB > 0) possible++;
    }
  }
  return { tried, possible, closest };
}

export interface RingResult {
  index: number;
  overlaps: number;
  /** Loads delivered in the last 60 s (0: locked up). */
  late: number;
  /** Samples in which the ring's three conditions held at once. */
  ringSamples: number;
}

export interface RingCase {
  index: number;
  angle: number;
  policy: MergePolicy;
  lengths: [number, number];
  spacing: number;
  speeds: [number, number];
  gaps: [number, number];
  sizeSeed: number;
}

/** Cases built to provoke the ring: two approaches, very mixed sizes, mixed speeds and lengths, busy arrivals. Layouts that warn are skipped. */
export function ringCases(n: number, seed = 23): RingCase[] {
  const r = new Rng(seed);
  const cases: RingCase[] = [];
  for (let k = 0; cases.length < n; k++) {
    const c: RingCase = {
      index: cases.length,
      angle: Math.round(r.range(12, 150)) * (r.next() < 0.5 ? 1 : -1),
      policy: (['first-come', 'alternate', 'priority'] as const)[k % 3]!,
      lengths: [r.range(1.5, 6), r.range(1.5, 6)],
      spacing: r.range(0, 0.2),
      speeds: [r.range(0.3, 2), r.range(0.3, 2)],
      gaps: [r.range(0.5, 3), r.range(0.5, 3)],
      sizeSeed: r.int(0, 1e6),
    };
    if (layout(c.angle, c.lengths[0], c.lengths[1], c.spacing)) cases.push(c);
  }
  return cases;
}

/** The case's simulation, ready to run. */
export function buildRingCase(c: RingCase) {
  const l = layout(c.angle, c.lengths[0], c.lengths[1], c.spacing, c.speeds, c.policy)!;
  [l.A, l.B].forEach((t: Track, i) => {
    const sr = new Rng(c.sizeSeed + i);
    new Source(l.sim, { id: `s${i}`, output: t, interval: (_s, rng) => rng.exp(c.gaps[i]!), make: () => ({ length: sr.range(0.2, 0.9), width: sr.range(0.2, 0.7) }) });
  });
  return l;
}

export function runRingCase(c: RingCase, seconds = 240) {
  const { sim, out, A, B } = buildRingCase(c);
  let overlaps = 0;
  let ringSamples = 0;
  for (let t = 0; t < seconds - 60; t += 0.2) {
    sim.advanceTo(t);
    if (loadOverlaps(sim).length) overlaps++;
    const [a1, a2] = A.loads;
    const b = B.loads[0];
    if (a1 && a2 && b && b.s > B.mergeEntry(out, b, a1) && !(a1.s > A.mergeEntry(out, a1, b)) && a2.s > A.mergeEntry(out, a2, b) && !(b.s > B.mergeEntry(out, b, a2))) ringSamples++;
  }
  const before = sim.metrics.count('k.consumed');
  sim.run(60);
  const result: RingResult = { index: c.index, overlaps, late: sim.metrics.count('k.consumed') - before, ringSamples };
  return { result, sim, out, A, B };
}

export function runRingCases(n: number, seconds = 240, seed = 23): RingResult[] {
  return ringCases(n, seed).map((c) => runRingCase(c, seconds).result);
}
