import { describe, expect, it } from 'vitest';
import { type Load, Path, Simulation, Sink, StorageAisle, vec3 } from '../src/core/index.js';

const build = (extra: Record<string, unknown> = {}) => {
  const sim = new Simulation({ seed: 3 });
  const sink = new Sink(sim, { id: 'out' });
  const outTrack = sim.track({ id: 'outfeed', path: Path.line(vec3(-1, 0.8, 0.4), vec3(-4, 0.8, 0.4)) }).connect(sink);
  const aisle = new StorageAisle(sim, { id: 'a', position: vec3(0, 0, 0), levels: 3, bays: 8, depth: 2, bayPitch: 0.45, slotDepth: 0.65, lifts: 2, output: outTrack, ...extra });
  const inTrack = sim.track({ id: 'infeed', path: Path.line(vec3(-4, 0.8, -0.4), vec3(-1, 0.8, -0.4)) }).connect(aisle);
  return { sim, aisle, inTrack };
};
const tote = (sim: Simulation) => sim.createLoad({ kind: 'tote', length: 0.6, width: 0.4, height: 0.25 });

/** Runs traffic through the aisle and calls `see` for every load it holds, every 0.05 s. */
const traffic = (sim: Simulation, aisle: StorageAisle, inTrack: ReturnType<Simulation['track']>, see: (l: Load, p: { x: number; y: number; z: number; yaw: number }, at: string) => void) => {
  const stored = aisle.fill(20, () => ({ kind: 'tote', length: 0.6, width: 0.4, height: 0.25 }));
  stored.slice(0, 10).forEach((l, i) => sim.schedule(i * 3, () => aisle.retrieve(l)));
  for (let i = 0; i < 10; i++) sim.schedule(i * 2.5, () => { const l = tote(sim); if (inTrack.canAccept(l)) inTrack.accept(l); });
  const p = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 };
  for (let t = 0.05; t < 240; t += 0.05) {
    sim.advanceTo(t);
    for (const l of sim.loads) { if (l.holder !== aisle) continue; const at = aisle.locate(l)?.at ?? '-'; if (at === 'slot') continue; aisle.poseOf(l, p as never); see(l, p, at); }
  }
};

describe('StorageAisle front', () => {
  it('moves every load between its places: no jumps along or across the front', () => {
    const { sim, aisle, inTrack } = build();
    const last = new Map<Load, { x: number; z: number }>();
    let worst = 0, n = 0;
    traffic(sim, aisle, inTrack, (l, p) => {
      const q = last.get(l);
      if (q) { worst = Math.max(worst, Math.hypot(p.x - q.x, p.z - q.z)); n++; }
      last.set(l, { x: p.x, z: p.z });
    });
    expect(n).toBeGreaterThan(500);
    expect(worst).toBeLessThan(0.15); // under the shuttle's top speed over 0.05 s
  });

  it('keeps a crosswise tote crosswise from feed to feed with frontCrosswise', () => {
    const { sim, aisle, inTrack } = build({ frontCrosswise: true });
    const yaws = new Set<number>();
    traffic(sim, aisle, inTrack, (_l, p) => yaws.add(Math.round(p.yaw * 1000)));
    expect([...yaws]).toEqual([Math.round((Math.PI / 2) * 1000)]);
  });

  it('puts the in places on inSide and the feeds and lifts at feedX', () => {
    const { sim, aisle, inTrack } = build({ inSide: 1, feedX: 0.2 });
    const zs = new Map<string, Set<number>>(), xs = new Map<string, Set<number>>();
    traffic(sim, aisle, inTrack, (_l, p, at) => {
      (zs.get(at) ?? zs.set(at, new Set()).get(at)!).add(Math.round(p.z * 100));
      (xs.get(at) ?? xs.set(at, new Set()).get(at)!).add(Math.round(p.x * 100));
    });
    for (const at of ['infeed', 'inBuffer']) expect(zs.get(at)).toContain(40);
    expect(zs.get('outBuffer')).toContain(-40); // (an out-going load leaves the out-feed at once here)
    expect(xs.get('infeed')).toContain(20);
    expect(aisle.liftStates().map((l) => l.z)).toEqual([0.4, -0.4]);
    expect(() => build({ inSide: 2 })).toThrow(/inSide/);
  });

  it('takes no load onto the in-feed place while the lift is still carrying the last one off it', () => {
    const { sim, aisle } = build({ queueCapacity: 1, frontCrosswise: true, inSide: 1, feedX: 0.2 });
    const first = tote(sim);
    aisle.accept(first);
    let refusedWhileLeaving = 0, acceptedWhileNear = 0;
    const p = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 }, place = { x: 0, z: 0 };
    let placeSeen = false;
    for (let t = 0.02; t < 20; t += 0.02) {
      sim.advanceTo(t);
      const at = aisle.locate(first)?.at;
      if (at === 'infeed' && !placeSeen) { aisle.poseOf(first, p as never); place.x = p.x; place.z = p.z; placeSeen = true; }
      if (at !== 'lift') continue;
      aisle.poseOf(first, p as never);
      const near = Math.hypot(p.x - place.x, p.z - place.z) < 0.6;
      if (near && aisle.canAccept(tote(sim))) acceptedWhileNear++;
      if (near && !aisle.canAccept(tote(sim))) refusedWhileLeaving++;
    }
    expect(placeSeen).toBe(true);
    expect(refusedWhileLeaving).toBeGreaterThan(0);
    expect(acceptedWhileNear).toBe(0);
  });
});
