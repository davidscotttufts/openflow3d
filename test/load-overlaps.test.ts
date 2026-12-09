// Loads that stood inside each other after #100 (pick stations): at a storage aisle's infeed, at a
// fleet's pickup, and on the cookbook's storage-aisle page. Each test failed before its fix.
import { describe, expect, it } from 'vitest';
import { CollisionWorld, Path, Simulation, Source, StorageAisle, box, pose, vec3 } from '../src/core/index.js';
import type { Load } from '../src/core/load.js';
import { buildScenario } from '../src/scenario/index.js';
import { pacer } from './helpers/yielding.js';

const mod = (m: string) => import(m) as Promise<any>;
const { readFileSync } = await mod('node:fs');
const { fileURLToPath } = await mod('node:url');
const cookbook = (name: string) => JSON.parse(readFileSync(fileURLToPath(new URL(`../docs/cookbook/${name}.json`, import.meta.url)), 'utf8'));

/** New contacts between two loads (loads stored in rack slots left out), by the kinds of node holding them. */
function counter(sim: Simulation): () => Record<string, number> {
  const seen: Record<string, number> = {};
  let was = new Set<string>();
  const p = pose();
  return () => {
    const world = new CollisionWorld();
    const byId = new Map<string, Load>();
    for (const l of sim.loads as Iterable<Load>) {
      const h = l.holder as (Load['holder'] & { locate?: (l: Load) => { at: string } | null }) | null;
      if (!h || h.locate?.(l)?.at === 'slot') continue;
      h.poseOf(l, p);
      byId.set(String(l.id), l);
      world.add(String(l.id), box(l.length - 0.01, l.width - 0.01, l.height - 0.01), { x: p.x, y: p.y + 0.005, z: p.z, yaw: p.yaw, pitch: p.pitch });
    }
    const now = new Set<string>();
    for (const [a, b] of world.pairs()) {
      const key = `${a}|${b}`;
      now.add(key);
      if (was.has(key)) continue;
      const kinds = [a, b].map((id) => byId.get(id)!.holder!.id.replace(/\d+$/, '')).sort().join('/');
      seen[kinds] = (seen[kinds] ?? 0) + 1;
    }
    was = now;
    return seen;
  };
}

async function count(sim: Simulation, until: number, step = 0.1): Promise<Record<string, number>> {
  const tick = counter(sim);
  const pace = pacer();
  let seen: Record<string, number> = {};
  for (let t = step; t <= until + 1e-9; t += step) {
    await pace();
    sim.advanceTo(t);
    seen = tick();
  }
  return seen;
}

describe('a storage aisle with a full infeed', () => {
  it('a feeder ending at x = −2.6, inside the last of three infeed places: the waiting load stays clear of it', async () => {
    const sim = new Simulation({ seed: 1 });
    sim.on('warning', () => {});
    const aisle = new StorageAisle(sim, { id: 'aisle', position: vec3(), levels: 4, bays: 20 });
    // As the examples and the cookbook have it: the feeder ends 0.4 m behind the third place (x = −2.2), for 0.6 m totes.
    const feed = sim.track({ id: 'feed', path: Path.line(vec3(-10, 0.8, -0.4), vec3(-2.6, 0.8, -0.4)), speed: 1 }).connect(aisle);
    new Source(sim, { id: 'in', output: feed, interval: 2, make: () => ({ length: 0.6, width: 0.4, height: 0.32 }) });
    const seen = await count(sim, 600);
    expect(seen).toEqual({});
    // Loads are fed faster than the lift stores them, so the infeed was full most of the time; storing goes on.
    expect(aisle.stored).toBeGreaterThan(100);
  });
});

describe('a fleet pickup', () => {
  it('the next waiting load is drawn behind the load a vehicle has just taken, while the vehicle is still on the place', async () => {
    const spec = cookbook('amr-fleet');
    const sim = new Simulation({ seed: 1, dt: spec.dt });
    sim.on('warning', () => {});
    buildScenario(sim, { ...spec, seed: 1 });
    // The AMRs carry loads on their deck (carry.ahead 0), so before the fix a loaded AMR still at
    // the pickup stood in the next waiting load (about 20 times an hour, up to 20 s each).
    expect(await count(sim, 900)).toEqual({});
    expect(sim.metrics.count('ship.consumed')).toBeGreaterThan(10);
  });
});

describe('the cookbook storage-aisle page', () => {
  it('no overlaps at seeds 1 to 5', async () => {
    const spec = cookbook('storage-aisle');
    for (const seed of [1, 2, 3, 4, 5]) {
      const sim = new Simulation({ seed, dt: spec.dt });
      sim.on('warning', () => {});
      buildScenario(sim, { ...spec, seed });
      let done = 0;
      sim.on('processed', () => done++);
      expect({ seed, seen: await count(sim, 3600) }).toEqual({ seed, seen: {} });
      expect(done, `seed ${seed}`).toBeGreaterThan(120);
    }
  }, 120_000);
});
