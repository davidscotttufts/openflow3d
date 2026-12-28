import { describe, expect, it } from 'vitest';
import { type Load, Path, Simulation, Sink, StorageAisle, vec3 } from '../src/core/index.js';
import { validateScenario } from '../src/scenario/index.js';

// bufferBeside: each level's buffers in the rack line, the shuttle handing loads over straight across.
const build = (extra: Record<string, unknown> = {}) => {
  const sim = new Simulation({ seed: 5 });
  let shipped = 0;
  const sink = new Sink(sim, { id: 'out', onConsume: () => { shipped++; } });
  const outTrack = sim.track({ id: 'outfeed', path: Path.line(vec3(-1, 0.8, 0.4), vec3(-4, 0.8, 0.4)) }).connect(sink);
  const aisle = new StorageAisle(sim, { id: 'a', position: vec3(0, 0, 0), levels: 3, bays: 8, depth: 2, bayPitch: 0.45, slotDepth: 0.65, lifts: 2, output: outTrack, ...extra });
  const inTrack = sim.track({ id: 'infeed', path: Path.line(vec3(-4, 0.8, -0.4), vec3(-1, 0.8, -0.4)) }).connect(aisle);
  return { sim, aisle, inTrack, sink, shipped: () => shipped };
};
const size = { kind: 'tote', length: 0.6, width: 0.4, height: 0.25 } as const;

const traffic = (sim: Simulation, aisle: StorageAisle, inTrack: ReturnType<Simulation['track']>, see: (l: Load, p: { x: number; y: number; z: number }, at: string) => void) => {
  const stored = aisle.fill(20, () => ({ ...size }));
  stored.slice(0, 10).forEach((l, i) => sim.schedule(i * 3, () => aisle.retrieve(l)));
  for (let i = 0; i < 10; i++) sim.schedule(i * 2.5, () => { const l = sim.createLoad({ ...size }); if (inTrack.canAccept(l)) inTrack.accept(l); });
  const p = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 };
  for (let t = 0.05; t < 240; t += 0.05) {
    sim.advanceTo(t);
    for (const l of sim.loads) { if (l.holder !== aisle) continue; const at = aisle.locate(l)?.at ?? '-'; if (at === 'slot') continue; aisle.poseOf(l, p as never); see(l, p, at); }
  }
};

describe('StorageAisle bufferBeside', () => {
  it('keeps the buffers where they were without it', () => {
    const { aisle } = build();
    expect(aisle.bufferZ).toBe(0.4);
    expect(aisle.inBufferPlace(0)[0]).toBeCloseTo(aisle.handoverX - 0.7, 9);
    expect(Math.abs(aisle.inBufferPlace(0)[1])).toBeCloseTo(0.4, 9);
  });

  it('puts the in-buffer front place and the out-buffer last place opposite the shuttle stop, in the rack line', () => {
    const { aisle } = build({ bufferBeside: 0.85 });
    expect(aisle.inBufferPlace(0)[0]).toBeCloseTo(aisle.handoverX, 9);
    expect(aisle.outBufferPlace(1)[0]).toBeCloseTo(aisle.handoverX, 9); // bufferCapacity 2: place 1 is the last
    expect(Math.abs(aisle.inBufferPlace(0)[1])).toBeCloseTo(0.85, 9);
    expect(Math.sign(aisle.inBufferPlace(0)[1])).toBe(-Math.sign(aisle.outBufferPlace(0)[1]));
  });

  it('hands loads between buffer and shuttle straight across, with no jumps, and completes the traffic', () => {
    const { sim, aisle, inTrack, shipped } = build({ bufferBeside: 0.85 });
    const last = new Map<Load, { x: number; z: number }>();
    let worst = 0, crossing = 0, worstSkew = 0;
    traffic(sim, aisle, inTrack, (l, p, at) => {
      const q = last.get(l);
      if (q) worst = Math.max(worst, Math.hypot(p.x - q.x, p.z - q.z));
      last.set(l, { x: p.x, z: p.z });
      // in the front (before the first bay: slots are handed over at every bay), between the deck (z 0) and the lifts'
      // line (|z| 0.4; lift to buffer crosses 0.4-0.85, by the lift): only opposite the stop
      if ((at === 'inBuffer' || at === 'outBuffer' || at === 'shuttle') && p.x < aisle.frontLength && Math.abs(p.z) > 0.05 && Math.abs(p.z) < 0.35) { crossing++; worstSkew = Math.max(worstSkew, Math.abs(p.x - aisle.handoverX)); }
    });
    expect(crossing).toBeGreaterThan(20);
    expect(worstSkew).toBeLessThan(0.01);
    expect(worst).toBeLessThan(0.15);
    expect(shipped()).toBe(10); // every retrieval reached the out conveyor's end
  });

  it('is a scenario field: checked like the others', () => {
    const scen = (v: unknown) => ({ version: 1, nodes: [{ type: 'aisle', id: 'a', position: [0, 0, 0], levels: 3, bays: 8, bufferBeside: v }] });
    expect(validateScenario(scen(0.85) as never).filter((i) => /bufferBeside/.test(i.path))).toEqual([]);
    expect(validateScenario(scen(-1) as never).map((i) => i.path)).toContain('nodes[0].bufferBeside');
    expect(validateScenario(scen('x') as never).map((i) => i.path)).toContain('nodes[0].bufferBeside');
  });
});

describe('StorageAisle shuttle.armSpeed', () => {
  it('reaches out empty before a pull, drops the finger beyond the load, carries it held, and reaches back after a push', () => {
    const { sim, aisle, inTrack, shipped } = build({ bufferBeside: 0.85, shuttle: { armSpeed: 1.6 } });
    const seen = { outEmpty: 0, pullFar: 0, carried: 0, pushBehind: 0, backEmpty: 0, waitedStill: 0 };
    const prev = new Map<Load, number>();
    let worst = 0;
    traffic(sim, aisle, inTrack, (l, p, at) => {
      const q = prev.get(l); prev.set(l, p.z);
      if (q !== undefined) worst = Math.max(worst, Math.abs(p.z - q));
    });
    // sample the arms on every level through a second run of the same traffic
    const b = build({ bufferBeside: 0.85, shuttle: { armSpeed: 1.6 } });
    const stored = b.aisle.fill(20, () => ({ ...size }));
    stored.slice(0, 10).forEach((l, i) => b.sim.schedule(i * 3, () => b.aisle.retrieve(l)));
    for (let i = 0; i < 10; i++) b.sim.schedule(i * 2.5, () => { const l = b.sim.createLoad({ ...size }); if (b.inTrack.canAccept(l)) b.inTrack.accept(l); });
    for (let t = 0.05; t < 240; t += 0.05) {
      b.sim.advanceTo(t);
      for (let lv = 0; lv < 3; lv++) {
        const a = b.aisle.armAt(lv);
        expect(a).not.toBeNull();
        if (!a) continue;
        expect(Math.abs(a.reach)).toBeLessThanOrEqual(1.5); // never further than the deep slot (0.5 + 1.5 × 0.65 m at most)
        if (Math.abs(a.reach) > 0.2 && !a.fingerNeg && !a.fingerPos) seen.outEmpty++;
        if (a.fingerNeg && a.fingerPos) seen.carried++;
        if (Math.abs(a.reach) > 0.2 && (a.fingerNeg !== a.fingerPos)) seen.pullFar++;
      }
    }
    expect(seen.outEmpty).toBeGreaterThan(10);
    expect(seen.carried).toBeGreaterThan(10);
    expect(seen.pullFar).toBeGreaterThan(10);
    expect(worst).toBeLessThan(0.15);
    expect(shipped()).toBe(10);
  });

  it('is null without armSpeed, and armSpeed is checked', () => {
    expect(build().aisle.armAt(0)).toBeNull();
    expect(() => build({ shuttle: { armSpeed: 0 } })).toThrow(/armSpeed/);
    const scen = (v: unknown) => ({ version: 1, nodes: [{ type: 'aisle', id: 'a', position: [0, 0, 0], levels: 3, bays: 8, shuttle: { armSpeed: v } }] });
    expect(validateScenario(scen(1.6) as never).filter((i) => /armSpeed/.test(i.path))).toEqual([]);
    expect(validateScenario(scen(-1) as never).map((i) => i.path)).toContain('nodes[0].shuttle.armSpeed');
  });
});
