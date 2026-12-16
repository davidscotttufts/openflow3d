// Merge policies: a saturated merge no longer starves one approach when asked not to.
// Every test here failed before the feature (or its warning text) existed.
import { describe, expect, it } from 'vitest';
import { Path, Simulation, Sink, Source, loadOverlaps, vec3 } from '../src/core/index.js';
import type { MergePolicy, TrackOptions } from '../src/core/track.js';
import type { LoadInit } from '../src/core/load.js';
import { assertScenario, buildScenario, validateScenario } from '../src/scenario/index.js';
import { pacer } from './helpers/yielding.js';

// Loaded at run time, so the typecheck doesn't need Node's types.
const { readFileSync } = (await import('node:fs' as string)) as { readFileSync: (u: URL, e: 'utf8') => string };

const mixed = (n: number, i: number): LoadInit => ({ length: 0.3 + ((n * 7 + i * 3) % 6) * 0.1, width: 0.25 + ((n * 5 + i) % 5) * 0.1 });

/** Feeders 3 m long at the given angles into one 8 m exit, a load every `interval` s each (0.5 s: more than the exit can take). */
const run = async (angles: number[], policy?: MergePolicy, feeder: (i: number) => Partial<TrackOptions> = () => ({}), size: (n: number, i: number) => LoadInit = mixed, interval = 1.5) => {
  const sim = new Simulation({ seed: 1 });
  sim.on('warning', () => {});
  const k = new Sink(sim, { id: 'k' });
  const got = angles.map(() => 0);
  const out = sim.track({ id: 'out', path: Path.line(vec3(0, 0, 0), vec3(8, 0, 0)), mergePolicy: policy }).connect(k);
  angles.forEach((deg, i) => {
    const a = (deg * Math.PI) / 180;
    const f = sim.track({ id: `f${i}`, path: Path.line(vec3(-Math.cos(a) * 3, 0, -Math.sin(a) * 3), vec3(0, 0, 0)), ...feeder(i) }).connect(out);
    new Source(sim, { id: `s${i}`, output: f, interval, make: (_s, n) => ({ ...size(n, i), data: { feeder: i } }) });
  });
  const take = k.accept.bind(k);
  k.accept = (l) => {
    got[l.data.feeder as number]!++;
    take(l);
  };
  let overlaps = 0;
  const pace = pacer(); // lets the test worker answer during the run (seconds of work under load)
  for (let t = 0; t < 300; t += 0.2) {
    sim.advanceTo(t);
    if (loadOverlaps(sim).length) overlaps++;
    await pace();
  }
  return { got, overlaps, sim };
};

describe('merge policies', () => {
  it('first-come (the default) keeps the merge for whoever got there first: one approach starves', async () => {
    const r = await run([0, 90], undefined, undefined, mixed, 0.5);
    expect(r.got[0]).toBeGreaterThan(150);
    expect(r.got[1]).toBeLessThan(20);
  }, 60_000);

  it('"alternate" shares a saturated merge about evenly, at any angle, without touching', async () => {
    for (const angles of [[0, 90], [0, 45], [-90, 90], [0, 135]]) {
      const r = await run(angles, 'alternate');
      const [a, b] = r.got as [number, number];
      expect(Math.min(a, b) / Math.max(a, b)).toBeGreaterThan(0.75);
      expect(a + b).toBeGreaterThan(150);
      expect(r.overlaps).toBe(0);
    }
  }, 60_000);

  it('the figures docs/equipment.md gives for 0°/90° with mixed sizes: first-come 345 against 0, alternate 140 against 138', async () => {
    const docs = readFileSync(new URL('../docs/equipment.md', import.meta.url), 'utf8');
    const first = (await run([0, 90], undefined, undefined, mixed, 0.5)).got;
    const alt = (await run([0, 90], 'alternate', undefined, mixed, 0.5)).got;
    expect([first, alt]).toEqual([[345, 0], [140, 138]]);
    expect(docs).toContain(`${first[0]} loads against ${first[1]} in 5 minutes`);
    expect(docs).toContain(`gives ${alt[0]} against ${alt[1]} in the same case`);
  }, 60_000);

  it('"alternate" shares turns by mergeWeight', async () => {
    const r = await run([0, 90], 'alternate', (i) => ({ mergeWeight: i === 0 ? 2 : 1 }), () => ({}));
    const [a, b] = r.got as [number, number];
    expect(a / b).toBeGreaterThan(1.8);
    expect(a / b).toBeLessThan(2.2);
  }, 60_000);

  it('"priority" lets the higher mergePriority go first; the other gets the gaps', async () => {
    const r = await run([0, 90], 'priority', (i) => ({ mergePriority: i }), mixed, 0.5);
    expect(r.got[1]).toBeGreaterThan(170);
    expect(r.got[0]).toBeLessThan(30);
    expect(r.overlaps).toBe(0);
  }, 60_000);

  it('three approaches with "alternate" take a third each, and nothing locks up', async () => {
    const r = await run([-90, 0, 90], 'alternate', () => ({}), () => ({}));
    for (const n of r.got) expect(n).toBeGreaterThan(50);
    expect(r.overlaps).toBe(0);
  }, 60_000);

  it('options are checked', () => {
    const sim = new Simulation();
    const p = Path.line(vec3(0, 0, 0), vec3(1, 0, 0));
    expect(() => sim.track({ id: 'a', path: p, mergePolicy: 'fair' as MergePolicy })).toThrow(/"a": mergePolicy must be one of/);
    expect(() => sim.track({ id: 'b', path: p, mergeWeight: 0 })).toThrow(/mergeWeight must be a finite number above 0/);
    expect(() => sim.track({ id: 'c', path: p, mergePriority: NaN })).toThrow(/mergePriority must be a finite number/);
  });

  it('scenarios take mergePolicy, mergeWeight and mergePriority, and check them', () => {
    const spec = {
      version: 1,
      nodes: [
        { type: 'source', id: 'in1', output: 'f1', interval: 1.5 },
        { type: 'source', id: 'in2', output: 'f2', interval: 1.5 },
        { type: 'track', id: 'f1', path: { start: [-3, 0.8, 0], segments: [{ straight: 3 }] }, exits: ['out'], mergeWeight: 2 },
        { type: 'track', id: 'f2', path: { start: [0, 0.8, -3], heading: 90, segments: [{ straight: 3 }] }, exits: ['out'], mergePriority: 1 },
        { type: 'track', id: 'out', path: { start: [0, 0.8, 0], segments: [{ straight: 8 }] }, exits: ['k'], mergePolicy: 'alternate' },
        { type: 'sink', id: 'k' },
      ],
    };
    const sim = new Simulation();
    const built = buildScenario(sim, assertScenario(spec));
    const out = built.tracks.find((t) => t.id === 'out')!;
    expect(out.mergePolicy).toBe('alternate');
    expect(built.tracks.find((t) => t.id === 'f1')!.mergeWeight).toBe(2);
    expect(built.tracks.find((t) => t.id === 'f2')!.mergePriority).toBe(1);
    const bad = structuredClone(spec) as { nodes: Record<string, unknown>[] };
    bad.nodes[4]!.mergePolicy = 'fair';
    bad.nodes[2]!.mergeWeight = -1;
    const errors = validateScenario(bad).map((e) => e.path);
    expect(errors).toContain('nodes[4].mergePolicy');
    expect(errors).toContain('nodes[2].mergeWeight');
  });

  it('a junction turning back more than 150° says how to fix the layout', () => {
    const sim = new Simulation();
    sim.on('warning', () => {});
    const out = sim.track({ id: 'out', path: Path.line(vec3(0, 0, 0), vec3(8, 0, 0)) });
    const a = (170 * Math.PI) / 180;
    sim.track({ id: 'f', path: Path.line(vec3(-Math.cos(a) * 3, 0, -Math.sin(a) * 3), vec3(0, 0, 0)) }).connect(out);
    const w = sim.warnings.find((m) => m.includes('170° turn'));
    expect(w).toMatch(/make "f" meet "out" at 150° or less/);
    expect(w).toMatch(/end it with an arc/);
  });
});
