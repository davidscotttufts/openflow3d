import { describe, expect, it } from 'vitest';
import { type Load, Path, Simulation, Sink, StorageAisle, vec3 } from '../src/core/index.js';

// Two lifts, "split": while one is down the other does its work too, handing loads to and from the far side of the
// front (docs/equipment.md, "Lifts that work both ways": a lift that is down leaves the work to the other). Loads off
// the slots are sampled every 0.05 s: boxes more than 1 cm into each other each way (totes 0.6 × 0.4 × 0.25 m), and the
// furthest any load moves in one sample.
const run = (extra: Record<string, unknown>, fail = true, T = 600) => {
  const sim = new Simulation({ seed: 7 });
  let shipped = 0, created = 0;
  const size = { kind: 'tote', length: 0.6, width: 0.4, height: 0.25 } as const;
  const outTrack = sim.track({ id: 'outfeed', path: Path.line(vec3(-1, 0.8, 0.4), vec3(-6, 0.8, 0.4)) }).connect(new Sink(sim, { id: 'out', onConsume: () => void shipped++ }));
  const aisle = new StorageAisle(sim, { id: 'a', position: vec3(0, 0, 0), levels: 4, bays: 12, depth: 2, bayPitch: 0.45, slotDepth: 0.65, lifts: 2, output: outTrack, ...extra });
  const inTrack = sim.track({ id: 'infeed', path: Path.line(vec3(-6, 0.8, -0.4), vec3(-1, 0.8, -0.4)) }).connect(aisle);
  const stock = aisle.fill(40, () => ({ ...size }));
  created += stock.length;
  for (let t = 1; t < T; t += 3) sim.schedule(t, () => {
    const l = stock.shift() ?? [...sim.loads].find((x) => x.holder === aisle && aisle.locate(x)?.at === 'slot');
    if (l && aisle.locate(l)?.at === 'slot') aisle.retrieve(l);
  });
  for (let t = 0.5; t < T; t += 2) sim.schedule(t, () => void (inTrack.canAccept(size as never) && (inTrack.accept(sim.createLoad({ ...size })), created++)));
  // a shuttle down 40 s and a lift down 20 s, every 97 s, in turn
  for (let t = 50, k = 0; fail && t < T; t += 97, k++) {
    sim.schedule(t, () => aisle.setShuttleDown(k % 4, true));
    sim.schedule(t + 40, () => aisle.setShuttleDown(k % 4, false));
    sim.schedule(t + 13, () => aisle.setLiftDown(k % 2, true));
    sim.schedule(t + 33, () => aisle.setLiftDown(k % 2, false));
  }
  const p = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 }, last = new Map<Load, number[]>(), kinds: Record<string, number> = {};
  let overlaps = 0, jump = 0;
  for (let t = 0.05; t < T; t += 0.05) {
    sim.advanceTo(t);
    const near: [number, number, number, number, string][] = [];
    for (const l of sim.loads) {
      const at = l.holder === aisle && aisle.locate(l)?.at;
      if (!at || at === 'slot') { last.delete(l); continue; }
      aisle.poseOf(l, p as never);
      const q = last.get(l);
      if (q) jump = Math.max(jump, Math.hypot(p.x - q[0]!, p.y - q[1]!, p.z - q[2]!));
      last.set(l, [p.x, p.y, p.z]);
      near.push([p.x, p.y, p.z, Math.abs(Math.sin(p.yaw)), at]);
    }
    const half = (s: number) => [(0.6 * (1 - s) + 0.4 * s) / 2, (0.6 * s + 0.4 * (1 - s)) / 2];
    for (let i = 0; i < near.length; i++)
      for (let j = i + 1; j < near.length; j++) {
        const a = near[i]!, b = near[j]!, [ax, az] = half(a[3]), [bx, bz] = half(b[3]), k = [a[4], b[4]].sort().join('+');
        if (Math.abs(a[0] - b[0]) < ax! + bx! - 0.01 && Math.abs(a[2] - b[2]) < az! + bz! - 0.01 && Math.abs(a[1] - b[1]) < 0.24) overlaps++, (kinds[k] = (kinds[k] ?? 0) + 1);
      }
  }
  let held = 0;
  for (const l of sim.loads) if (l.holder) held++;
  return { overlaps, kinds, jump, shipped, conserved: created === shipped + held, at: [...sim.loads].map((l) => l.holder && aisle.locate(l)?.at).join() };
};

describe('StorageAisle: two "split" lifts, one down', () => {
  // Main took the loads along the working lift's own line, through the places of the buffers on its side, then across
  // the front opposite the buffer, through the shuttles' line, and it took over while the lift going down still finished
  // its trip: over these 600 s, 88 overlaps (5 with a load on a shuttle, 31 at the buffers, 51 at the in-feed, 1 between
  // the lifts), the same with telescopic arms; over 3600 s, 70 with shuttles' loads, 85 with arms, whose pulls and pushes
  // move loads at other moments. Taking a store from the in-feed while the other lift still took the first load, the
  // second passed through the first and then jumped 0.8 m.
  it('the other lift hands loads across the front by the lifts, takes over once the lift that went down has stopped, and takes the first load only', () => {
    for (const extra of [{}, { shuttle: { armSpeed: 1.6 } }]) {
      const r = run(extra);
      expect(r, JSON.stringify(extra)).toMatchObject({ overlaps: 0, kinds: {}, conserved: true });
      expect(r.jump).toBeLessThan(0.15); // under the fastest handling over 0.05 s
      expect(r.shipped).toBeGreaterThanOrEqual(58); // 60 on main
    }
  });
});

describe('StorageAisle: two lifts that work both ways', () => {
  // Main handed loads across the other lift's line whatever stood there, and a lift took the in-feed's second load while
  // the other still took the first, which then jumped 1.13 m. Over these 600 s, with buffers in the rack line and arms:
  // 22 overlaps at the buffers by the lifts and 56 between the lifts' loads (44 and 39 with failures); without: 16 and
  // 32 (16 and 19), and 215 (274) at the buffers beside the lifts; over 600 more in each case with the in-feed's loads.
  it('a lift reaches across the other lift\'s line only while it is clear at that height, with failures too', () => {
    const shipped: number[] = [];
    for (const extra of [{ liftRoles: 'both' }, { liftRoles: 'both', bufferBeside: 0.85, shuttle: { armSpeed: 1.6 } }])
      for (const fail of [false, true]) {
        const r = run(extra, fail);
        expect(r, JSON.stringify({ ...extra, fail })).toMatchObject({ overlaps: 0, kinds: {}, conserved: true });
        expect(r.jump).toBeLessThan(0.25); // the fastest handling over 0.05 s (a load onto a buffer in the rack line)
        shipped.push(r.shipped);
      }
    // main: 63, 55, 63 and 59; 65 with arms before they waited for a load to roll up; 59 with failures before the lift
    // waited for an out-buffer's load to roll up to the lift end
    expect(shipped).toEqual([62, 59, 61, 58]);
    expect(run({ liftRoles: 'both' }, true)).toEqual(run({ liftRoles: 'both' }, true));
  });
});
