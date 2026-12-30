import { describe, expect, it } from 'vitest';
import { type Load, Path, Simulation, Sink, StorageAisle, vec3 } from '../src/core/index.js';
import { validateScenario } from '../src/scenario/index.js';
import { pacer } from './helpers/yielding.js';

// Storage aisles whose lifts wait for each other (liftRoles "both"), feeds in the rack line (feedBeside) and lifts that
// carry two loads (liftLoads 2). The traffic of test/storage-lift-down.test.ts: 40 stored loads, one asked for every 3 s
// and one offered every 2 s; with failures, a shuttle down 40 s and a lift down 20 s every 97 s, in turn. `sample`
// looks every 0.05 s for boxes more than 1 cm into each other each way (totes 0.6 × 0.4 × 0.25 m) off the slots.
const size = { kind: 'tote', length: 0.6, width: 0.4, height: 0.25 } as const;
const run = (extra: Record<string, unknown>, { seed = 7, fail = true, T = 600, sample = true } = {}) => {
  const sim = new Simulation({ seed });
  let shipped = 0, created = 0, last = 0, gap = 0;
  const outTrack = sim.track({ id: 'outfeed', path: Path.line(vec3(-1, 0.8, 0.4), vec3(-6, 0.8, 0.4)) }).connect(new Sink(sim, { id: 'out', onConsume: () => void (shipped++, (gap = Math.max(gap, sim.time - last)), (last = sim.time)) }));
  const aisle = new StorageAisle(sim, { id: 'a', position: vec3(0, 0, 0), levels: 4, bays: 12, depth: 2, bayPitch: 0.45, slotDepth: 0.65, lifts: 2, output: outTrack, ...extra });
  const inTrack = sim.track({ id: 'infeed', path: Path.line(vec3(-6, 0.8, -0.4), vec3(-1, 0.8, -0.4)) }).connect(aisle);
  const stock = aisle.fill(40, () => ({ ...size }));
  created += stock.length;
  for (let t = 1; t < T; t += 3) sim.schedule(t, () => {
    const l = stock.shift() ?? [...sim.loads].find((x) => x.holder === aisle && aisle.locate(x)?.at === 'slot');
    if (l && aisle.locate(l)?.at === 'slot') aisle.retrieve(l);
  });
  for (let t = 0.5; t < T; t += 2) sim.schedule(t, () => void (inTrack.canAccept(size as never) && (inTrack.accept(sim.createLoad({ ...size })), created++)));
  for (let t = 50, k = 0; fail && t < T; t += 97, k++) {
    sim.schedule(t, () => aisle.setShuttleDown(k % 4, true));
    sim.schedule(t + 40, () => aisle.setShuttleDown(k % 4, false));
    sim.schedule(t + 13, () => aisle.setLiftDown(k % 2, true));
    sim.schedule(t + 33, () => aisle.setLiftDown(k % 2, false));
  }
  const p = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 }, kinds: Record<string, number> = {}, seen = new Map<Load, number[]>();
  let jump = 0; // the largest step a load off the slots makes between two samples
  for (let t = 0.05; sample && t < T; t += 0.05) {
    sim.advanceTo(t);
    const at: [number, number, number, number, string][] = [];
    for (const l of sim.loads as Iterable<Load>) {
      const s = l.holder === aisle && aisle.locate(l)?.at;
      if (!s || s === 'slot') {
        seen.delete(l);
        continue;
      }
      aisle.poseOf(l, p as never);
      const q = seen.get(l);
      if (q) jump = Math.max(jump, Math.hypot(p.x - q[0]!, p.y - q[1]!, p.z - q[2]!));
      seen.set(l, [p.x, p.y, p.z]);
      at.push([p.x, p.y, p.z, Math.abs(Math.sin(p.yaw)), s]);
    }
    const half = (s: number) => [(0.6 * (1 - s) + 0.4 * s) / 2, (0.6 * s + 0.4 * (1 - s)) / 2];
    for (let i = 0; i < at.length; i++)
      for (let j = i + 1; j < at.length; j++) {
        const a = at[i]!, b = at[j]!, [ax, az] = half(a[3]), [bx, bz] = half(b[3]), k = [a[4], b[4]].sort().join('+');
        if (Math.abs(a[0] - b[0]) < ax! + bx! - 0.01 && Math.abs(a[2] - b[2]) < az! + bz! - 0.01 && Math.abs(a[1] - b[1]) < 0.24) kinds[k] = (kinds[k] ?? 0) + 1;
      }
  }
  sim.advanceTo(T);
  let held = 0;
  for (const l of sim.loads) if (l.holder) held++;
  return { kinds, shipped, jump, gap: Math.max(gap, T - last), conserved: created === shipped + held };
};

/** What a run must show: no overlaps (by kind) and every load accounted for. */
const clean = ({ kinds, conserved }: ReturnType<typeof run>) => ({ kinds, conserved });

describe('StorageAisle: two lifts that work both ways never wait for each other for ever', () => {
  // Main: with feedX 0.2 a lift bringing a load down to the in-feed's height waited for the load standing in its place
  // there, while the other lift, which could take that load, waited for it to leave the height it needed: one load
  // shipped in 7200 s (seed 7), and seeds 1 to 8 all stopped between 21 and 516 s. Now the other moves it aside, as an
  // idle lift, and no new load comes in at that height while a lift waits there.
  const variants: Record<string, unknown>[] = [{}, { bufferBeside: 0.85 }, { bufferBeside: 0.85, shuttle: { armSpeed: 1.6 } }];
  for (const feedX of [0, 0.2, 0.5, 1, undefined])
    it(`keeps shipping over 7200 s, "both" and "split", seeds 1 to 20, feedX ${feedX ?? 'default'}`, async () => {
      const pace = pacer();
      for (let seed = 1; seed <= 20; seed++) {
        const extra = { liftRoles: seed % 2 ? 'both' : 'split', frontCrosswise: true, inSide: 1, ...(feedX === undefined ? {} : { feedX }), ...variants[seed % 3] };
        const r = run(extra, { seed, fail: seed % 4 < 2, T: 7200, sample: false });
        expect(r, JSON.stringify({ seed, extra })).toMatchObject({ conserved: true });
        expect(r.gap, JSON.stringify({ seed, extra })).toBeLessThan(120); // the longest wait between two loads out
        await pace();
      }
    }, 120_000);

  // #450 made a lift wait for a load moving up to the other's place too. With "split", the feed at the lifts and lift 0
  // failing, lift 1 then took in-feed loads and waited at a level to reach across lift 0's line, while lift 0, back up,
  // went on feeding through that height: nothing shipped for 475 to 830 s (seed 7: 668.7 s from 264.7 s). Now a lift
  // the other waits for takes no new trip, so it is idle and moved aside.
  it('"split" with the feed at the lifts and a lift failing: a lift the other waits for takes no new trip', () => {
    for (const feedX of [0, 0.2, 0.5, 1])
      for (const seed of [7, 13]) {
        const r = run({ liftRoles: 'split', feedX }, { seed, T: 2400, sample: false });
        expect(r.gap, JSON.stringify({ feedX, seed })).toBeLessThan(120);
        expect(r.conserved).toBe(true);
      }
  });

  it('no load meets another at the lifts while they wait, with failures too', () => {
    for (const extra of [{ liftRoles: 'both' }, { liftRoles: 'both', bufferBeside: 0.85, shuttle: { armSpeed: 1.6 } }, { liftRoles: 'both', feedX: 0.2, queueCapacity: 1 }])
      for (const fail of [false, true]) expect(clean(run(extra, { fail })), JSON.stringify({ extra, fail })).toEqual({ kinds: {}, conserved: true });
  });
});

describe('StorageAisle with the feed at the lifts (feedX): loads wait behind the lifts', () => {
  // Main put the feeds' first place in the lift's own place, so with three places the in-feed's next load moved up into
  // it while the lift, carrying the last one, was still within a load's height (level 0 is 0.2 m below the feeds): over
  // these 600 s (seed 7, with and without failures), 719 to 1,410 samples with "both", 1,022 and 1,027 with "split", and
  // 1,016 to 2,050 with liftLoads 2, where the in-feed's loads also met each other (358 to 779). Now loads wait on the
  // places behind the lifts' carriages and move onto a lift as it takes them.
  for (const extra of [{ liftRoles: 'both' }, { liftRoles: 'split' }, { liftRoles: 'both', liftLoads: 2 }, { liftRoles: 'split', liftLoads: 2 }])
    it(`no overlaps with feedX 0.2, ${JSON.stringify(extra)}, with and without failures`, async () => {
      const pace = pacer();
      for (const fail of [false, true]) {
        expect(clean(run({ feedX: 0.2, ...extra }, { fail })), JSON.stringify({ extra, fail })).toEqual({ kinds: {}, conserved: true });
        await pace();
      }
    });

  // With feedX 0.5 the lifts stood in the level buffers by the lift end (bufferX didn't follow feedX): lifts and loads on
  // the buffers met: 1,422 to 3,102 overlaps over 600 s in these three (up to 2,101 between a lift and an out-buffer, 425
  // between the in-feed and an in-buffer). The buffers now start behind the lift, as far from it as without feedX.
  it('feedX 0.5: the buffers start behind the lift', async () => {
    const pace = pacer();
    for (const extra of [{ liftRoles: 'both' }, { liftRoles: 'split', bufferBeside: 0.85, shuttle: { armSpeed: 1.6 } }, { liftRoles: 'both', liftLoads: 2, bufferBeside: 0.85, feedBeside: true }]) {
      expect(clean(run({ feedX: 0.5, ...extra })), JSON.stringify(extra)).toEqual({ kinds: {}, conserved: true });
      await pace();
    }
    const a = new StorageAisle(new Simulation(), { id: 'a', position: vec3(), lifts: 2, feedX: 0.5 });
    expect(a.bufferX).toBeCloseTo(1.3);
    expect(new StorageAisle(new Simulation(), { id: 'b', position: vec3(), lifts: 2 }).bufferX).toBeCloseTo(0.8);
  });
});

describe('StorageAisle feedBeside: loads cross between the sides by the lifts only', () => {
  // Main took a load from the out-buffer to the lift on the other side across first, through the in-buffer's lift end
  // (11 overlaps with a lift down, "split"), and a lift on the far side pulled a load still rolling up the in-feed across
  // first, so the next one ran into it (37 with "both", no failures).
  it('no overlaps, with either lift roles, with and without failures', () => {
    for (const roles of ['split', 'both'])
      for (const inSide of [-1, 1])
        for (const fail of [false, true]) expect(clean(run({ liftRoles: roles, bufferBeside: 0.85, feedBeside: true, inSide }, { fail })), JSON.stringify({ roles, inSide, fail })).toEqual({ kinds: {}, conserved: true });
  });

  it('is checked the same in code as in a scenario', () => {
    const sim = new Simulation();
    const make = (o: Record<string, unknown>) => () => new StorageAisle(sim, { id: `a${Math.random()}`, position: vec3(), ...o });
    const said = (o: Record<string, unknown>) => validateScenario({ version: 1, nodes: [{ type: 'aisle', id: 'a', position: [0, 0, 0], ...o }] } as never).find((i) => /feedBeside/.test(i.path))!.message;
    for (const o of [{ feedBeside: true }, { bufferBeside: 0.85, feedBeside: 'yes' }, { feedBeside: 1 }]) expect(make(o)).toThrow(`feedBeside ${said(o)}`);
    expect(make({ bufferBeside: 0.85, feedBeside: true })).not.toThrow();
    expect(make({ feedBeside: false })).not.toThrow();
  });
});

describe('StorageAisle liftLoads 2: the loads on a lift never pass through each other', () => {
  // Main set the in-feed's first load on the lift's near place and the second on its far one, so the second passed
  // through the first; set them down on a buffer the same way round; and handed them to the outfeed crossed over. With
  // "both" over 3600 s: 579 overlaps between a lift's loads and 990 at the in-feed (v1.6.0: 537 and 597); "split" too.
  it('no overlaps, "split" and "both", with and without failures', () => {
    for (const extra of [{ liftLoads: 2 }, { liftLoads: 2, liftRoles: 'both' }, { liftLoads: 2, liftRoles: 'both', bufferBeside: 0.85, shuttle: { armSpeed: 1.6 } }, { liftLoads: 2, liftRoles: 'both', bufferBeside: 0.85, feedBeside: true }])
      for (const fail of [false, true]) expect(clean(run(extra, { fail })), JSON.stringify({ extra, fail })).toEqual({ kinds: {}, conserved: true });
  });

  // With telescopic arms the shuttle pulled the in-buffer's first load while it still rolled up to its place, so the
  // load held there for the arms' reach and the next one, rolling up behind it, ran into it (10 or 11 overlaps, seed 13).
  // Now the shuttle starts once the load is in its place.
  it('arms: the shuttle takes an in-buffer load once it has rolled up to its place', () => {
    for (const roles of ['split', 'both'])
      for (const feedBeside of [false, true]) {
        const extra = { liftLoads: 2, liftRoles: roles, bufferBeside: 0.85, feedBeside, shuttle: { armSpeed: 1.6 } };
        expect(clean(run(extra, { seed: 13, T: 600 })), JSON.stringify(extra)).toEqual({ kinds: {}, conserved: true });
      }
  });
});

describe('StorageAisle: one lift at feedX, long carriages and deep racks', () => {
  // Main (after #456) still put the feeds' first place in the one lift's own place (the feed beside it, 0.4 m off
  // centre): over 600 s with feedX 0.2 and 0.5, the in-feed's loads met the lift's and the out-buffers' (and each other
  // with liftLoads 2). Now the feeds start behind one lift's carriage too.
  it('one lift with feedX 0.2 and 0.5: no overlaps, with and without failures', async () => {
    const pace = pacer();
    for (const feedX of [0.2, 0.5])
      for (const extra of [{}, { liftLoads: 2 }, { bufferBeside: 0.85, shuttle: { armSpeed: 1.6 } }])
        for (const fail of [false, true]) {
          expect(clean(run({ lifts: 1, feedX, ...extra }, { fail })), JSON.stringify({ feedX, extra, fail })).toEqual({ kinds: {}, conserved: true });
          await pace();
        }
  });

  // With buffers in the rack line a lift took an out-buffer's load while it still rolled from the shuttle's stop to the
  // lift end, so it covered the rest of the way (up to 4 m with liftLoads 4) in the handling time: steps of 0.34 m
  // between samples over these 1200 s (0.28 with liftLoads 3). Now the lift waits for it to reach its place.
  it('rack-line buffers: a lift takes an out-buffer load once it has rolled up to its place (steps under 0.3 m)', async () => {
    const pace = pacer();
    for (const extra of [{ liftLoads: 4, bufferBeside: 0.85, feedBeside: true }, { liftLoads: 3, liftRoles: 'both', bufferBeside: 0.85 }]) {
      const r = run({ ...extra, shuttle: { armSpeed: 1.6 } }, { seed: 1, T: 1200 });
      expect(r.jump, JSON.stringify(extra)).toBeLessThan(0.3);
      expect(clean(r)).toEqual({ kinds: {}, conserved: true });
      await pace();
    }
  });

  // Racks three deep with arms: the shuttle pulled the in-buffer's first load while it still rolled up to its place, so
  // the next one, moving up behind it, ran into it (12 overlaps in 600 s, seed 7). It waits now, as on racks two deep.
  it('depth 3 with arms: the shuttle takes an in-buffer load once it is in its place', () => {
    for (const seed of [5, 7]) expect(clean(run({ depth: 3, liftLoads: 2, liftRoles: 'both', bufferBeside: 0.85, shuttle: { armSpeed: 1.6 } }, { seed })), String(seed)).toEqual({ kinds: {}, conserved: true });
  });
});
