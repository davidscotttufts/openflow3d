// Seeded random merges for test/merge-fuzz-wide.test.ts, wider than test/helpers/merge-fuzz.ts:
// 2 to 5 approaches turning 5° to 175° into the exit (spread out, or at random so some lie close
// together), straight or ending in an arc, 1.5 to 6 m long; an exit that is straight or turns
// soon after the merge; belt speeds of 0.3 to 2 m/s; default, mixed or big loads up to 1.2 × 0.8 m
// (wider than the belt); and the three merge policies in turn. Half the cases end the exit in a divert:
// a straight run on and a spur turning 15° to 90° off, at its own speed, with loads sent down either.
import { type MergePolicy, Path, Rng, Simulation, Sink, Source, loadOverlaps, vec3 } from '../../src/core/index.js';

export interface WideMergeCase {
  index: number;
  policy: MergePolicy;
  /** Each approach's heading where it meets the exit, in degrees from the exit's (0 = straight on). */
  angles: number[];
  /** Per approach: the turn (degrees) of the arc it ends with, 0 for a straight approach. */
  curves: number[];
  sizes: 'default' | 'mixed' | 'big';
  /** Radius of the exit's 90° turn after 0.5 m (negative turns the other way), 0 for a straight exit. */
  exitArc: number;
  exitSpeed: number;
  /** The spur's turn (degrees) where the exit ends in a divert, 0 for none; and the spur's speed. */
  divert: number;
  spurSpeed: number;
  feeders: { speed: number; weight: number; priority: number; meanGap: number; length: number; radius: number }[];
}

export interface WideMergeResult {
  index: number;
  angles: number[];
  /** Samples (every 0.25 s) in which two loads overlapped. */
  overlaps: number;
  /** True if no load was delivered for 120 s at some point: the merge locked up. */
  locked: boolean;
  delivered: number;
  /** The layout warnings raised (belts overlapping, a turn of more than 150°, a feeder over its exit). */
  warned: string[];
}

export function wideMergeCases(n: number, seed = 11): WideMergeCase[] {
  const r = new Rng(seed);
  const out: WideMergeCase[] = [];
  for (let index = 0; index < n; index++) {
    const policy = (['first-come', 'alternate', 'priority'] as const)[index % 3]!;
    const nf = 2 + (index % 4);
    const turn = () => (r.next() < 0.5 ? -1 : 1) * r.range(5, 175);
    // Half the cases spread the approaches round the junction; half place them at random.
    const angles = (index >> 2) % 2 ? Array.from({ length: nf }, turn) : Array.from({ length: nf }, (_, i) => -170 + (i + 0.5) * (340 / nf) + r.range(-12, 12));
    const curves = angles.map(() => (r.next() < 0.4 ? (r.next() < 0.5 ? -1 : 1) * r.range(30, 90) : 0));
    const sizes = (['default', 'mixed', 'big'] as const)[r.int(0, 2)]!;
    const exitArc = r.next() < 0.35 ? (r.next() < 0.5 ? -1 : 1) * r.range(1, 3) : 0;
    const exitSpeed = r.range(0.3, 2);
    const feeders = angles.map(() => ({ speed: r.range(0.3, 2), weight: r.range(0.3, 4), priority: r.int(0, 3), meanGap: r.range(0.7, 5), length: r.range(1.5, 6), radius: r.range(0.8, 2) }));
    // Drawn from their own stream, so adding diverts left the merge cases (and the pinned ones) as they were.
    const d = new Rng(seed * 1000 + index);
    const divert = d.next() < 0.5 ? Math.round((d.next() < 0.5 ? -1 : 1) * d.range(15, 90)) : 0;
    const spurSpeed = d.range(0.3, 2);
    out.push({ index, policy, angles: angles.map((a) => Math.round(a)), curves: curves.map((c) => Math.round(c)), sizes, exitArc, exitSpeed, divert, spurSpeed, feeders });
  }
  return out;
}

const LAYOUT = /belts|overlap|turn, running back|runs over the belt|starts so close beside|can touch loads on its exit|loads on the two can touch/;

export function runWideMergeCase(c: WideMergeCase, seconds = 300): WideMergeResult {
  const sim = new Simulation({ seed: c.index + 1 });
  const warned: string[] = [];
  sim.on('warning', (w) => {
    if (LAYOUT.test(w.message)) warned.push(w.message);
  });
  const sink = new Sink(sim, { id: 'k' });
  const eb = Path.from(vec3(0, 0.8, 0), 0);
  if (c.exitArc) eb.straight(0.5).arc(Math.abs(c.exitArc), Math.sign(c.exitArc) * 90).straight(4);
  else eb.straight(8);
  const out = sim.track({ id: 'out', speed: c.exitSpeed, path: eb.build(), mergePolicy: c.policy });
  if (c.divert) {
    const at = eb.position;
    const on = sim.track({ id: 'on', speed: c.exitSpeed, path: Path.from(at, eb.headingDeg).straight(4).build() }).connect(sink);
    const spur = sim.track({ id: 'spur', speed: c.spurSpeed, path: Path.from(at, eb.headingDeg + c.divert).straight(4).build() }).connect(new Sink(sim, { id: 'k2' }));
    out.connect(on, spur);
  } else out.connect(sink);
  c.angles.forEach((deg, i) => {
    const f = c.feeders[i]!;
    const curve = c.curves[i]!;
    // Build forwards from the origin, then move the path so that it ends at the junction.
    const b = Path.from(vec3(0, 0, 0), deg - curve).straight(f.length);
    if (curve) b.arc(f.radius, curve).straight(0.6);
    const end = b.position;
    const path = new Path(b.build().points.map((p) => vec3(p.x - end.x, 0.8, p.z - end.z)));
    const t = sim.track({ id: `f${i}`, speed: f.speed, mergeWeight: f.weight, mergePriority: f.priority, path }).connect(out);
    new Source(sim, {
      id: `s${i}`,
      output: t,
      interval: (_s, rng) => rng.exp(f.meanGap),
      make: (_s, m) => ({
        ...(c.divert ? { dest: (m + i) % 3 ? 'k' : 'k2' } : {}),
        ...(c.sizes === 'default'
          ? {}
          : c.sizes === 'mixed'
            ? { length: 0.3 + ((m * 7 + i) % 6) * 0.1, width: 0.25 + ((m * 5 + i) % 5) * 0.1 }
            : { length: [0.3, 1.2, 0.6, 0.9][(m + i) % 4]!, width: [0.6, 0.3, 0.5, 0.8][(m * 3 + i) % 4]!, height: 0.4 }),
      }),
    });
  });
  let overlaps = 0;
  let last = 0;
  let progress = 0;
  let locked = false;
  for (let t = 0; t < seconds; t += 0.25) {
    sim.advanceTo(t);
    if (loadOverlaps(sim).length) overlaps++;
    if (sim.loadsRemoved > last) {
      last = sim.loadsRemoved;
      progress = t;
    }
    if (t - progress > 120) locked = true;
  }
  return { index: c.index, angles: c.angles, overlaps, locked, delivered: sim.loadsRemoved, warned: [...new Set(warned)] };
}
