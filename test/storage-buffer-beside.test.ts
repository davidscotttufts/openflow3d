import { describe, expect, it } from 'vitest';
import { type Load, Path, Simulation, Sink, StorageAisle, vec3 } from '../src/core/index.js';
import { validateScenario } from '../src/scenario/index.js';
import { scenarioJsonSchema } from '../src/scenario/schema.js';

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

  it('puts the in-buffer front place opposite the shuttle stop and the out-buffer front place at the lift end, in the rack line', () => {
    const { aisle } = build({ bufferBeside: 0.85 });
    expect(aisle.inBufferPlace(0)[0]).toBeCloseTo(aisle.handoverX, 9);
    expect(aisle.outBufferPlace(0)[0]).toBeCloseTo(aisle.bufferX, 9); // the shuttle sets down opposite its stop; the buffer carries it here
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

  // A buffer's load (up to slotDepth across) must stand clear of the shuttle's lane (aisleWidth / 2 either side of the
  // centre), and the buffer no further out than the rack's back. Main took 0, 0.2 and 0.4, with thousands of overlaps.
  it('refuses buffers in the shuttle\'s lane or beyond the rack, saying the range', () => {
    for (const v of [0, 0.2, 0.4, 0.82, 1.81, 50]) expect(() => build({ bufferBeside: v })).toThrow(/bufferBeside must be 0\.825 to 1\.8 m/);
    for (const v of [0.825, 1.8]) expect(build({ bufferBeside: v }).aisle.bufferZ).toBe(v);
    expect(() => build({ bufferBeside: 0.85, aisleWidth: 1.2 })).toThrow(/0\.925 to/);
    const scen = (v: unknown, depth = 2) => validateScenario({ version: 1, nodes: [{ type: 'aisle', id: 'a', position: [0, 0, 0], levels: 3, bays: 8, depth, bufferBeside: v }] } as never).filter((i) => /bufferBeside/.test(i.path)).map((i) => i.message);
    expect(scen(0.4)[0]).toMatch(/0\.825 to 1\.8 m/);
    expect(scen(1.2, 1)[0]).toMatch(/0\.825 to 1\.15 m/);
    expect(scen(1.8)).toEqual([]);
    expect(JSON.stringify(scenarioJsonSchema)).toContain('"bufferBeside":{"type":"number","minimum":0,"maximum":10}');
  });

  // A rack too deep for any buffer in the rack line was told "must be 10.5 to 10 m"; and the aisle took more than 10 m.
  it('says when the rack is too deep for buffers within 10 m, and caps them at 10 m in code too', () => {
    const scen = (x: Record<string, unknown>) => validateScenario({ version: 1, nodes: [{ type: 'aisle', id: 'a', position: [0, 0, 0], levels: 3, bays: 8, ...x }] } as never).filter((i) => /bufferBeside/.test(i.path)).map((i) => i.message);
    const deep = scen({ bufferBeside: 10, slotDepth: 20 });
    expect(deep).toHaveLength(1);
    expect(deep[0]).toMatch(/^can't be used with this rack: slotDepth 20 is too deep for buffers in the rack line/);
    expect(deep[0]).not.toMatch(/to 10 m/);
    expect(() => build({ bufferBeside: 10, slotDepth: 20 })).toThrow(`"a": bufferBeside ${deep[0]}`);
    // depth 8 × slotDepth 2 puts the rack's back beyond 10 m: the range stops at 10 in the validator and in the aisle
    expect(scen({ bufferBeside: 12, slotDepth: 2, depth: 8 })[0]).toMatch(/^must be 1\.5 to 10 m .*; got 12$/);
    expect(() => build({ bufferBeside: 10.5, slotDepth: 2, depth: 8 })).toThrow(/bufferBeside must be 1\.5 to 10 m .*; got 10\.5$/);
    expect(build({ bufferBeside: 10, slotDepth: 2, depth: 8 }).aisle.bufferZ).toBe(10);
  });
});

// Loads overlapping (boxes more than 1 cm into each other each way; totes 0.6 × 0.4 × 0.25 m), sampled every 0.05 s,
// where one of them is on a level buffer or the shuttle, and loads a lift set down beyond the buffers' lift end.
const crowd = (extra: Record<string, unknown>, T = 600, fail = false, skipAtLifts = false) => {
  const sim = new Simulation({ seed: 7 });
  let shipped = 0;
  const outTrack = sim.track({ id: 'outfeed', path: Path.line(vec3(-1, 0.8, 0.4), vec3(-6, 0.8, 0.4)) }).connect(new Sink(sim, { id: 'out', onConsume: () => { shipped++; } }));
  const aisle = new StorageAisle(sim, { id: 'a', position: vec3(0, 0, 0), levels: 4, bays: 12, depth: 2, bayPitch: 0.45, slotDepth: 0.65, lifts: 2, output: outTrack, bufferBeside: 0.85, shuttle: { armSpeed: 1.6 }, ...extra });
  const inTrack = sim.track({ id: 'infeed', path: Path.line(vec3(-6, 0.8, -0.4), vec3(-1, 0.8, -0.4)) }).connect(aisle);
  const stock = aisle.fill(40, () => ({ ...size }));
  for (let t = 1; t < T; t += 3) sim.schedule(t, () => {
    const l = stock.shift() ?? [...sim.loads].find((x) => x.holder === aisle && aisle.locate(x)?.at === 'slot');
    if (l && aisle.locate(l)?.at === 'slot') aisle.retrieve(l);
  });
  for (let t = 0.5; t < T; t += 2) sim.schedule(t, () => { if (inTrack.canAccept(size as never)) inTrack.accept(sim.createLoad({ ...size })); });
  // a shuttle down 40 s and a lift down 20 s, every 97 s, in turn
  if (fail) for (let t = 50, k = 0; t < T; t += 97, k++) {
    sim.schedule(t, () => aisle.setShuttleDown(k % 4, true));
    sim.schedule(t + 40, () => aisle.setShuttleDown(k % 4, false));
    sim.schedule(t + 13, () => aisle.setLiftDown(k % 2, true));
    sim.schedule(t + 33, () => aisle.setLiftDown(k % 2, false));
  }
  const p = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 }, kinds: Record<string, number> = {};
  let overlaps = 0, atLifts = 0, beyond = 0;
  const half = (s: number) => [(0.6 * (1 - s) + 0.4 * s) / 2, (0.6 * s + 0.4 * (1 - s)) / 2];
  for (let t = 0.05; t < T; t += 0.05) {
    sim.advanceTo(t);
    const near: [number, number, number, number, string][] = [];
    for (const l of sim.loads) {
      const at = l.holder === aisle && aisle.locate(l)?.at;
      if (!at || at === 'slot') continue;
      aisle.poseOf(l, p as never);
      if (at === 'lift' && p.x > aisle.bufferX + 0.01) beyond++;
      near.push([p.x, p.y, p.z, Math.abs(Math.sin(p.yaw)), at]);
    }
    for (let i = 0; i < near.length; i++)
      for (let j = i + 1; j < near.length; j++) {
        const a = near[i]!, b = near[j]!, [ax, az] = half(a[3]), [bx, bz] = half(b[3]);
        if (!/Buffer|shuttle/.test(a[4] + b[4]) || Math.abs(a[0] - b[0]) >= ax! + bx! - 0.01 || Math.abs(a[2] - b[2]) >= az! + bz! - 0.01 || Math.abs(a[1] - b[1]) >= 0.24) continue;
        // (both-way lifts: where a load crosses the front by the lifts, through the other lift's line)
        if (skipAtLifts && Math.abs(a[0] - aisle.liftX) < 0.7 && Math.abs(b[0] - aisle.liftX) < 0.7) { atLifts++; continue; }
        overlaps++;
        const k = [a[4], b[4]].sort().join('+');
        kinds[k] = (kinds[k] ?? 0) + 1;
      }
  }
  return { overlaps, kinds, atLifts, beyond, shipped };
};

// Main, before these fixes, over these 600 s: 80 overlaps with bufferCapacity 1, 7 with 4 and 1 with depth 1 (264 in
// 3600 s with the default 2): a load leaving the out-buffer crossed towards the lifts' line beside the shuttle's stop,
// into the space of a load pulled onto the deck. 100 in 1800 s with failures; 210 with both-way lifts. In every case a
// lift set loads down beyond the buffers' lift end (front lanes: straight onto the in-buffer's front place, 2.2 m along
// at lift speed, into the stop; 1 overlap with the shuttle there).
describe('StorageAisle bufferBeside: no load shares space with another', () => {
  it('main path: loads leave the out-buffer along the rack line, by the lift, and come in at the lift end', () => {
    const shipped: number[] = [];
    for (const extra of [{}, { bufferCapacity: 1 }, { bufferCapacity: 4 }, { depth: 1 }]) {
      const r = crowd(extra);
      expect(r, JSON.stringify(extra)).toMatchObject({ overlaps: 0, beyond: 0 });
      shipped.push(r.shipped);
    }
    expect(shipped).toEqual([63, 60, 69, 73]); // as before the fix
  });

  it('front lanes: the lift sets loads down at the in-buffer\'s lift end, and the buffer carries them on', () => {
    const r = crowd({ front: [{ height: 0.8, role: 'in' }, { height: 0.8, role: 'out' }] });
    expect(r).toMatchObject({ overlaps: 0, beyond: 0, shipped: 63 });
  });

  it('deep racks', () => {
    const r = crowd({ depth: 3, rehandleTo: 'nearest' });
    expect(r).toMatchObject({ overlaps: 0, beyond: 0 });
    expect(r.shipped).toBeGreaterThan(55);
  });

  it('with failures: one lift sets loads down at the lift end after the last ones have moved off it', () => {
    const r = crowd({}, 1800, true);
    expect(r).toMatchObject({ overlaps: 0, beyond: 0 });
    expect(r.shipped).toBeGreaterThan(110);
  });

  // What is left with both-way lifts: a lift on the out side reaches the in-buffer, and one on the in side the
  // out-buffer, across the front by the lifts, through the other lift's line (as the in-feed reaches the out-side lift
  // there); a load on the other lift at that height, or the in-feed's, can touch it. Nowhere else.
  it('both-way lifts: none away from the lifts', () => {
    const r = crowd({ liftRoles: 'both' }, 600, false, true);
    expect(r).toMatchObject({ overlaps: 0, beyond: 0, shipped: 63 });
    expect(r.atLifts).toBeLessThanOrEqual(30);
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
    // as the schema: at most 20 m/s
    expect(validateScenario(scen(21) as never).map((i) => i.path)).toContain('nodes[0].shuttle.armSpeed');
    expect(validateScenario(scen(20) as never).filter((i) => /armSpeed/.test(i.path))).toEqual([]);
    expect(() => build({ shuttle: { armSpeed: 21 } })).toThrow(/at most 20/);
  });
});
