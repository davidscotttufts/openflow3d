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

  // A load the lift takes off an in-feed place stands in it until the lift has carried it away along the aisle or
  // lifted it a load's height: the next one waits for that (it used to roll into the leaving one). Main, before the
  // fix, took in 119, 119 and 194 loads in these 600 s.
  const feedRun = (extra: Record<string, unknown>, retrieveEvery = 0) => {
    const sim = new Simulation({ seed: 3 });
    const outTrack = sim.track({ id: 'outfeed', path: Path.line(vec3(-1, 0.8, 0.4), vec3(-4, 0.8, 0.4)) }).connect(new Sink(sim, { id: 'out' }));
    const aisle = new StorageAisle(sim, { id: 'a', position: vec3(0, 0, 0), levels: 6, bays: 40, depth: 1, bayPitch: 0.45, slotDepth: 0.65, lifts: 2, output: outTrack, feedX: 0.2, frontCrosswise: true, inSide: 1, ...extra });
    const p = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 };
    let accepted = 0, overlaps = 0, inOverlaps = 0, retrieved = 0;
    const stock = retrieveEvery ? aisle.fill(120, () => ({ kind: 'tote', length: 0.6, width: 0.4, height: 0.25 })) : [];
    const stocked = stock.slice();
    for (let t = 0.05; t < 600; t += 0.05) {
      sim.advanceTo(t);
      if (retrieveEvery && Math.round(t * 20) % Math.round(retrieveEvery * 20) === 0 && stock.length) aisle.retrieve(stock.shift()!), retrieved++;
      const l = tote(sim);
      if (aisle.canAccept(l)) aisle.accept(l), accepted++;
      const near: [number, number, number, number, boolean][] = [];
      for (const x of sim.loads) {
        const at = x.holder === aisle && aisle.locate(x)?.at;
        if (!at || at === 'slot' || at === 'shuttle') continue;
        aisle.poseOf(x, p as never);
        near.push([p.x, p.y, p.z, Math.abs(Math.sin(p.yaw)), at === 'infeed']);
      }
      // boxes overlapping by more than 1 cm each way (totes 0.6 × 0.4 × 0.25 m)
      const half = (s: number) => [(0.6 * (1 - s) + 0.4 * s) / 2, (0.6 * s + 0.4 * (1 - s)) / 2];
      for (let i = 0; i < near.length; i++)
        for (let j = i + 1; j < near.length; j++) {
          const a = near[i]!, b = near[j]!, [ax, az] = half(a[3]), [bx, bz] = half(b[3]);
          if (Math.abs(a[0] - b[0]) < ax! + bx! - 0.01 && Math.abs(a[2] - b[2]) < az! + bz! - 0.01 && Math.abs(a[1] - b[1]) < 0.24) overlaps++, (a[4] || b[4]) && inOverlaps++;
        }
    }
    const out = stocked.filter((l) => l.holder !== aisle).length;
    return { accepted, overlaps, inOverlaps, retrieved, out, slots: aisle.slots.map((l) => l?.id ?? 0).join() };
  };

  it('takes no load onto an in-feed place until the load lifted off it is clear, at about the same rate', () => {
    const plain = feedRun({ queueCapacity: 1 });
    expect(plain.overlaps).toBe(0);
    expect(plain.accepted).toBeGreaterThanOrEqual(115);
    expect(plain.accepted).toBeLessThanOrEqual(123);
    expect(feedRun({ queueCapacity: 1 })).toEqual(plain);
  });

  it('takes no load onto a front lane until the load lifted off it is clear', () => {
    const r = feedRun({ front: [{ height: 0.8, role: 'in', queueCapacity: 1 }, { height: 0.8, role: 'out' }] });
    expect(r.overlaps).toBe(0);
    expect(r.accepted).toBeGreaterThanOrEqual(115);
    expect(r.accepted).toBeLessThanOrEqual(123);
  });

  it('with lifts serving both ways, the next load waits only while the last one is lifted clear', () => {
    const r = feedRun({ queueCapacity: 1, liftRoles: 'both' });
    expect(r.overlaps).toBe(0);
    // the lift must raise the tote its height (about half a second) before the next comes in: 182, against 194
    // overlapping ones before; then 130 since no load comes in to the in-side lift's places while the other lift is on
    // a trip across its line (175 when it reached across whatever stood there); 180 since loads wait behind the lifts'
    // carriages, out of their places
    expect(r.accepted).toBeGreaterThanOrEqual(175);
    expect(r.accepted).toBeLessThanOrEqual(185);
  });

  // With lifts serving both ways, a lift carrying loads comes to heights where loads wait to come in: it waits until
  // no load waits in its places there, and no load is let in to them until it has handed its loads on. Before, in
  // these 600 s: 1,323 overlaps with a load coming in on the in-feed and 1,282 on a both lane, with 133 and 134 loads
  // taken in and 91 and 92 sent out; now 122 and 84 on both. (Overlaps between loads going out, at the out-buffers,
  // are older and counted apart.)
  it('with lifts serving both ways and loads going out, no load comes in under a lift carrying loads', () => {
    const r = feedRun({ queueCapacity: 1, liftRoles: 'both' }, 3);
    expect(r.inOverlaps).toBe(0);
    expect(r.retrieved).toBe(120);
    expect(r.out).toBeGreaterThanOrEqual(80);
    expect(r.accepted).toBeGreaterThanOrEqual(115);
    expect(feedRun({ queueCapacity: 1, liftRoles: 'both' }, 3)).toEqual(r);
  });

  it('with lifts serving both ways and loads going out, no load comes in under a lift on a both lane', () => {
    const r = feedRun({ liftRoles: 'both', front: [{ height: 0.8, role: 'both', queueCapacity: 1 }] }, 3);
    expect(r.inOverlaps).toBe(0);
    expect(r.out).toBeGreaterThanOrEqual(80);
    expect(r.accepted).toBeGreaterThanOrEqual(115);
  });
});
