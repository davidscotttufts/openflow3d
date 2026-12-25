import { describe, expect, it } from 'vitest';
import { Simulation, StorageAisle, vec3 } from '../src/core/index.js';

const aisle = (extra: Record<string, unknown> = {}) => {
  const sim = new Simulation({ seed: 1 });
  const a = new StorageAisle(sim, { id: 'a', position: vec3(0, 0, 0), levels: 2, bays: 10, depth: 2, bayPitch: 0.45, slotDepth: 0.65, ...extra });
  return { sim, a };
};

describe('StorageAisle rack geometry options', () => {
  it('keeps the old slots and positions by default', () => {
    const { a } = aisle();
    expect(a.slotCount).toBe(2 * 2 * 10 * 2);
    expect(a.slotLocal(a.slotIndex({ level: 1, side: 1, bay: 3, deep: 1 }))).toEqual([a.frontLength + 3.5 * 0.45, a.levelY(1), 0.5 + 1.5 * 0.65]);
    expect(a.slotAddress(a.slotIndex({ level: 1, side: -1, bay: 9, deep: 0 }))).toEqual({ level: 1, side: -1, bay: 9, deep: 0, tier: 0 });
  });

  it('stacks tiers a level\'s shuttle reaches, round-tripping every address', () => {
    const { a } = aisle({ tiers: 2, tierHeight: 0.5, levelHeight: 1 });
    expect(a.slotCount).toBe(2 * 2 * 10 * 2 * 2);
    for (let s = 0; s < a.slotCount; s++) expect(a.slotIndex(a.slotAddress(s))).toBe(s);
    const lo = a.slotLocal(a.slotIndex({ level: 1, side: 1, bay: 0, deep: 0, tier: 0 }));
    const hi = a.slotLocal(a.slotIndex({ level: 1, side: 1, bay: 0, deep: 0, tier: 1 }));
    expect(hi[1] - lo[1]).toBeCloseTo(0.5);
    expect(a.fits({ length: 0.6, width: 0.4, height: 0.25 })).toBe(true);
    expect(a.fits({ length: 0.6, width: 0.4, height: 0.6 })).toBe(false);
  });

  it('leaves a gap for the upright after every bay group, and widens the aisle', () => {
    const { a } = aisle({ bayGroup: 5, uprightGap: 0.25, aisleWidth: 1.05 });
    expect(a.bayX(5) - a.bayX(4)).toBeCloseTo(0.7);
    expect(a.bayX(4) - a.bayX(3)).toBeCloseTo(0.45);
    expect(a.rackLength).toBeCloseTo(10 * 0.45 + 0.25);
    expect(a.slotLocal(a.slotIndex({ level: 0, side: -1, bay: 0, deep: 0 }))[2]).toBeCloseTo(-(0.525 + 0.325));
  });

  it('sets stored loads below or above the rail height', () => {
    const { a } = aisle({ slotOffset: -0.045 });
    expect(a.slotLocal(a.slotIndex({ level: 1, side: 1, bay: 0, deep: 0 }))[1]).toBeCloseTo(a.levelY(1) - 0.045);
  });

  it('keeps a load at that height on the shuttle and the buffers (pulled, not lifted)', () => {
    const { sim, a } = aisle({ levels: 1, slotOffset: -0.045, transferHeight: 0.555, firstLevel: 0.6 });
    const l = sim.createLoad({ kind: 'tote', length: 0.6, width: 0.4, height: 0.25 });
    a.place(l, a.slotIndex({ level: 0, side: 1, bay: 6, deep: 0 }));
    a.retrieve(l);
    const seen = new Map<string, number[]>(), p = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 };
    for (let t = 0.1; t < 60 && l.holder === a; t += 0.1) { sim.advanceTo(t); const at = a.locate(l)?.at ?? '-'; (seen.get(at) ?? seen.set(at, []).get(at)!).push(a.poseOf(l, p as never).y); }
    for (const at of ['shuttle', 'outBuffer']) { expect(seen.get(at)?.length).toBeGreaterThan(0); for (const y of seen.get(at)!) expect(y).toBeCloseTo(0.555, 3); }
  });

  it('fills, stores and retrieves through every tier', () => {
    const { sim, a } = aisle({ levels: 1, bays: 4, tiers: 2, tierHeight: 0.5, levelHeight: 1 });
    // All but two slots full: a deep load can come out once its front one moves aside.
    const loads = Array.from({ length: a.slotCount - 2 }, () => sim.createLoad({ kind: 'tote', length: 0.6, width: 0.4, height: 0.25 }));
    loads.forEach((l) => a.place(l));
    expect(a.stored).toBe(a.slotCount - 2);
    const ys = new Set(loads.map((l) => Math.round(a.poseOf(l, { x: 0, y: 0, z: 0, yaw: 0 } as never).y * 100)));
    expect(ys.size).toBe(2);
    const deepHigh = loads.find((l) => { const s = a.locate(l); return s?.at === 'slot' && a.slotAddress(s.slot).tier === 1 && a.slotAddress(s.slot).deep === 1; })!;
    a.retrieve(deepHigh);
    sim.run(600);
    expect(a.stored).toBe(a.slotCount - 3);
  });

  it('brings a tote from an upper tier down onto the shuttle while pulling it, never in one step', () => {
    const { sim, a } = aisle({ levels: 1, bays: 4, tiers: 2, tierHeight: 0.5, levelHeight: 1 });
    const l = sim.createLoad({ kind: 'tote', length: 0.6, width: 0.4, height: 0.25 });
    a.place(l, a.slotIndex({ level: 0, side: 1, bay: 2, deep: 0, tier: 1 }));
    a.retrieve(l);
    const p = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 } as never as { y: number };
    let last = a.poseOf(l, p as never).y, worst = 0;
    for (let t = 0.05; t < 60 && a.locate(l)?.at !== 'outBuffer'; t += 0.05) { sim.advanceTo(t); const y = a.poseOf(l, p as never).y; worst = Math.max(worst, Math.abs(y - last)); last = y; }
    expect(a.locate(l)?.at).toBe('outBuffer');
    expect(worst).toBeLessThan(0.05);
  });

  it('takes a tote out of an upper tier behind a lower one over it, lowering it only on the deck', () => {
    const { sim, a } = aisle({ levels: 1, bays: 4, tiers: 2, tierHeight: 0.5, levelHeight: 1, depth: 2 });
    const front = sim.createLoad({ kind: 'tote', length: 0.6, width: 0.4, height: 0.25 }), l = sim.createLoad({ kind: 'tote', length: 0.6, width: 0.4, height: 0.25 });
    a.place(front, a.slotIndex({ level: 0, side: 1, bay: 2, deep: 0, tier: 0 }));
    a.place(l, a.slotIndex({ level: 0, side: 1, bay: 2, deep: 1, tier: 1 }));
    const p = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 }, q = { ...p };
    a.poseOf(front, q as never);
    expect(a.retrieve(l)).toBe(true);
    // wherever the moving tote is over the front tote's place it is above it
    let clash = 0, passed = false;
    for (let t = 0.05; t < 60 && a.locate(l)?.at !== 'outBuffer'; t += 0.05) {
      sim.advanceTo(t); a.poseOf(l, p as never);
      const over = Math.abs(p.z - q.z) < 0.4 && Math.abs(p.x - q.x) < 0.4;
      if (over) passed = true;
      if (over && p.y < q.y + 0.25 - 1e-3) clash++;
    }
    expect(passed).toBe(true);
    expect(clash).toBe(0);
  });
});

describe('StorageAisle crosswise loads', () => {
  it('stands a load across the aisle in its slot when it fits a bay only that way', () => {
    const { sim, a } = aisle();
    const l = sim.createLoad({ kind: 'tote', length: 0.6, width: 0.4, height: 0.25 });
    a.place(l);
    expect(a.poseOf(l, { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 } as never).yaw).toBeCloseTo(Math.PI / 2);
    const { sim: s2, a: wide } = aisle({ bayPitch: 0.75 });
    const m = s2.createLoad({ kind: 'tote', length: 0.6, width: 0.4, height: 0.25 });
    wide.place(m);
    expect(wide.poseOf(m, { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 } as never).yaw).toBeCloseTo(0);
  });
});
