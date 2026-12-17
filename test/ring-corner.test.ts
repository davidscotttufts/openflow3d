// Rings at right-angle corners: what a full one does, and what a corner can pass at most.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { box, CollisionWorld, Path, pose, Simulation, Sink, Source, Station, vec3, type MergePolicy, type Track } from '../src/core/index.js';
import { breathe, pacer } from './helpers/yielding.js';

vi.setConfig({ testTimeout: 60_000 });
afterEach(breathe);

/** A ring with one infeed and two stations off it, all drawn from the seed, fed faster than the stations empty it. */
function ring(seed: number) {
  let r = (seed * 7919) % 2147483647;
  const R = () => (r = (r * 48271) % 2147483647) / 2147483647;
  const sim = new Simulation({ seed, dt: 0.05 });
  sim.on('warning', () => {});
  const w = 6 + R() * 10;
  const h = 4 + R() * 6;
  const speed = 0.5 + R();
  const spacing = 0.05 + R() * 0.1;
  const policy = R() < 0.5 ? 'recirculate' : 'wait';
  const t = (id: string, a: [number, number], b: [number, number], mergePolicy?: MergePolicy) =>
    sim.track({ id, path: Path.line(vec3(a[0], 0.8, a[1]), vec3(b[0], 0.8, b[1])), speed, spacing, policy, ...(mergePolicy && { mergePolicy }) });
  const a = t('a', [0, 0], [w / 2, 0], (['first-come', 'alternate', 'priority'] as const)[seed % 3]);
  const b = t('b', [w / 2, 0], [w, 0]);
  const c = t('c', [w, 0], [w, h]);
  const d = t('d', [w, h], [0, h]);
  const e = t('e', [0, h], [0, 0]);
  const out = new Sink(sim, { id: 'k' });
  const station = (id: string, x: number, z: number, yaw: number) => new Station(sim, { id, position: vec3(x, 0.8, z), yaw, processTime: 1 + R() * 6, output: out });
  const s1 = t('s1', [w / 2, 0], [w / 2, -3]);
  s1.connect(station('S1', w / 2, -4.2, -Math.PI / 2));
  const s2 = t('s2', [w, h], [w, h + 3]);
  s2.connect(station('S2', w, h + 4.2, Math.PI / 2));
  a.connect(b, s1);
  b.connect(c);
  c.connect(d, s2);
  d.connect(e);
  e.connect(a);
  const infeed = t('i', [-6, 0], [0, 0]).connect(a) as Track;
  new Source(sim, { id: 'src', output: infeed, interval: 0.5 + R() * 4, make: () => ({ length: 0.4 + R() * 0.4, width: 0.3 + R() * 0.3, height: 0.3, dest: R() < 0.5 ? 'S1' : 'S2' }) });
  return sim;
}

const overlaps = (sim: Simulation) => {
  const p = pose();
  const world = new CollisionWorld();
  for (const l of sim.loads) {
    l.holder!.poseOf(l, p);
    world.add(String(l.id), box(l.length - 0.01, l.width - 0.01, l.height - 0.01), { x: p.x, y: p.y + 0.005, z: p.z, yaw: p.yaw, pitch: p.pitch });
  }
  return world.pairs().length;
};

describe('a full recirculating ring', () => {
  it('keeps loads apart at a corner when the front load takes another exit at the last moment', async () => {
    const sim = ring(21);
    const pace = pacer();
    let hits = 0;
    for (let s = 1; s <= 545; s++) {
      sim.advanceTo(s);
      if (s > 530) hits += overlaps(sim);
      await pace();
    }
    expect(hits).toBe(0);
  });

  // These stood still for good from 126 s and 222 s, before a load had to leave the ring room to move.
  it.each([[17, 190], [51, 290]])('keeps moving when it is fed faster than it empties (layout %i)', async (seed, until) => {
    const sim = ring(seed);
    const pace = pacer();
    let before = 0;
    for (let s = 1; s <= until; s++) {
      sim.advanceTo(s);
      if (s === until - 60) before = sim.metrics.count('k.consumed');
      await pace();
    }
    expect(sim.metrics.count('k.consumed')).toBeGreaterThan(before + 5);
  });
});

describe('what a right-angle corner passes', () => {
  // A load L x W may come nearer the corner than (L + W) / 2 only once the turned one ahead is that far past it: L + W from
  // centre to centre. (The engine's boxes are 1 cm smaller each way, so it passes loads 2 cm closer than that.)
  it.each([[0.6, 0.4], [0.4, 0.6], [1.2, 0.8]])('is the most its geometry allows (%f x %f m)', async (length, width) => {
    const sim = new Simulation({ seed: 1, dt: 0.005 });
    const a = sim.track({ id: 'a', path: Path.line(vec3(0, 0.8, 0), vec3(6, 0.8, 0)), speed: 1, spacing: 0.1 });
    const b = sim.track({ id: 'b', path: Path.line(vec3(6, 0.8, 0), vec3(6, 0.8, 6)), speed: 1, spacing: 0.1 });
    a.connect(b);
    b.connect(new Sink(sim, { id: 'k' }));
    new Source(sim, { id: 'src', output: a, interval: 0.05, make: () => ({ length, width, height: 0.3 }) });
    const pace = pacer();
    let from = 0;
    for (let s = 1; s <= 260; s++) {
      sim.advanceTo(s);
      if (s === 60) from = sim.metrics.count('k.consumed');
      await pace();
    }
    const apart = 200 / (sim.metrics.count('k.consumed') - from);
    expect(Math.abs(apart - (length + width))).toBeLessThan(0.03);
  });
});
