import { afterEach, expect, it } from 'vitest';
import { type MergePolicy, Path, Simulation, Sink, Source, Station, vec3 } from '../src/core/index.js';
import { breathe, runYielding } from './helpers/yielding.js';

/**
 * Round 10: a ring with two infeeds, fed faster than its stations empty it.
 * Under "alternate" (the default) and "priority" a load on the ring gave way to
 * an infeed load whose turn it was, while that one waited for room on the ring:
 * nothing moved again, beside an empty belt and idle stations.
 */
function ring(seed: number, mergePolicy: MergePolicy, mergePriority = 0) {
  let r = ((seed + 11) * 7919) % 2147483647;
  const R = () => (r = (r * 48271) % 2147483647) / 2147483647;
  for (let i = 0; i < 5; i++) R();
  const sim = new Simulation({ seed, dt: 0.05 });
  const w = 8 + R() * 12;
  const h = 6 + R() * 8;
  const base = { speed: 0.4 + R(), spacing: R() * 0.15, policy: 'recirculate' as const, mergePolicy };
  const t = (id: string, a: [number, number], b: [number, number], more = {}) => sim.track({ id, path: Path.line(vec3(a[0], 0.8, a[1]), vec3(b[0], 0.8, b[1])), ...base, ...more });
  const out = new Sink(sim, { id: 'k' });
  const exit = (n: number, from: [number, number], to: [number, number]) => t(`s${n}`, from, to).connect(new Station(sim, { id: `S${n}`, position: vec3(to[0], 0.8, to[1] + Math.sign(to[1] - from[1]) * 1.2), processTime: 1 + R() * 8, output: out }));
  const a = t('a', [0, 0], [w / 3, 0]);
  const a2 = t('a2', [w / 3, 0], [(2 * w) / 3, 0]);
  const a3 = t('a3', [(2 * w) / 3, 0], [w, 0]);
  const c = t('c', [w, 0], [w, h]);
  const d = t('d', [w, h], [w / 2, h]);
  const d2 = t('d2', [w / 2, h], [0, h]);
  const e = t('e', [0, h], [0, 0]);
  a.connect(a2, exit(1, [w / 3, 0], [w / 3, -3]));
  a2.connect(a3);
  a3.connect(c);
  c.connect(d, exit(2, [w, h], [w, h + 3]));
  d.connect(d2, exit(3, [w / 2, h], [w / 2, h + 3]));
  d2.connect(e);
  e.connect(a);
  const make = () => ({ length: 0.3 + Math.floor(R() * 4) * 0.2, width: 0.3 + Math.floor(R() * 3) * 0.17, height: 0.3, dest: `S${1 + Math.floor(R() * 3)}` });
  new Source(sim, { id: 'src', output: t('i', [-6, 0], [0, 0], { mergePriority }).connect(a), interval: 0.5 + R() * 2, make });
  new Source(sim, { id: 'src2', output: t('j', [(2 * w) / 3, -6], [(2 * w) / 3, 0], { mergePriority }).connect(a3), interval: 0.5 + R() * 2, make });
  return sim;
}

afterEach(breathe);

// Seeds that locked up under both policies without the fix.
it.each([['first-come', 0], ['alternate', 0], ['priority', 1]] as const)('a full ring with two infeeds keeps moving under %s', async (policy, priority) => {
  const stuck: number[] = [];
  for (const seed of [1, 2, 7]) {
    const sim = ring(seed, policy, priority);
    await runYielding(sim, 600);
    const before = sim.metrics.count('k.consumed');
    await runYielding(sim, 120);
    if (sim.metrics.count('k.consumed') === before) stuck.push(seed);
  }
  expect(stuck).toEqual([]);
}, 120_000);
