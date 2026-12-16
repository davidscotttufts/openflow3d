import { describe, expect, it } from 'vitest';
import { box, Buffer, CollisionWorld, Path, pose, Simulation, Sink, Source, Station, type Track, vec3 } from '../src/core/index.js';

// Saturated junctions: 0.6 m loads, 0.1 m apart, at 1 m/s. The ideal belt rate is 3600 / 0.7 = 5,143 an hour.
const IDEAL = 3600 / 0.7;
const v = (x: number, z: number) => vec3(x, 0.8, z);
const track = (sim: Simulation, id: string, a: ReturnType<typeof v>, b: ReturnType<typeof v>) => sim.track({ id, path: Path.line(a, b), speed: 1, spacing: 0.1 });
const feed = (sim: Simulation, id: string, output: Track, dest?: () => string) =>
  new Source(sim, { id, output, interval: 0.05, make: () => ({ length: 0.6, width: 0.4, height: 0.3, dest: dest?.() }) });

/** Share of the ideal rate through the sinks over 10 minutes, checking every half second that no loads touch. */
function share(sim: Simulation): number {
  const done = () => sim.metrics.count('k.consumed') + sim.metrics.count('k2.consumed');
  sim.advanceTo(120);
  const before = done();
  const p = pose();
  for (let t = 120; t <= 720; t += 0.5) {
    sim.advanceTo(t);
    const w = new CollisionWorld();
    for (const l of sim.loads) {
      l.holder!.poseOf(l, p);
      w.add(String(l.id), box(l.length - 0.01, l.width - 0.01, l.height - 0.01), { ...p, y: p.y + 0.005 });
    }
    expect(w.pairs(), `at ${t} s`).toEqual([]);
  }
  return ((done() - before) * 6) / IDEAL;
}

function divert(exit: number, dest: () => string): Simulation {
  const sim = new Simulation({ seed: 1, dt: 0.02 });
  const a = track(sim, 'a', v(10, 0), v(10 + exit, 0)).connect(new Sink(sim, { id: 'k' }));
  const b = track(sim, 'b', v(10, 0), v(10, exit)).connect(new Sink(sim, { id: 'k2' }));
  feed(sim, 's', track(sim, 'i', v(0, 0), v(10, 0)).connect(a, b), dest);
  return sim;
}

describe('saturated junctions', () => {
  it('a divert with every load going straight on nearly keeps the belt rate', () => {
    expect(share(divert(10, () => 'k'))).toBeGreaterThan(0.9); // 0.57 before
    expect(share(divert(3, () => 'k'))).toBeGreaterThan(0.75);
  });

  it('a merge with one busy approach nearly keeps the belt rate', () => {
    const sim = new Simulation({ seed: 1, dt: 0.02 });
    const e = track(sim, 'e', v(10, 0), v(20, 0)).connect(new Sink(sim, { id: 'k' }));
    feed(sim, 's', track(sim, 'a', v(0, 0), v(10, 0)).connect(e));
    track(sim, 'b', v(10, -10), v(10, 0)).connect(e);
    expect(share(sim)).toBeGreaterThan(0.9); // 0.54 before
  });

  it('no load comes to rest across a divert: a spur queued back from its far end leaves the other exit its traffic', () => {
    let n = 0;
    const sim = new Simulation({ seed: 1, dt: 0.02 });
    const a = track(sim, 'a', v(10, 0), v(20, 0)).connect(new Sink(sim, { id: 'k' }));
    const stuck = new Station(sim, { id: 'stuck', position: v(10, 5), yaw: Math.PI / 2, processTime: 1e6 });
    const b = track(sim, 'b', v(10, 0), v(10, 4)).connect(stuck);
    // Five loads for the spur: one in the station, four that fit on 4 m clear of the junction.
    feed(sim, 's', track(sim, 'i', v(0, 0), v(10, 0)).connect(a, b), () => (n++ % 2 && n <= 10 ? 'stuck' : 'k'));
    sim.advanceTo(60);
    expect(b.loads.length).toBe(4);
    for (const l of b.loads) expect(l.s - l.length / 2).toBeGreaterThanOrEqual(0);
    const before = sim.metrics.count('k.consumed');
    sim.advanceTo(360);
    expect(((sim.metrics.count('k.consumed') - before) * 12) / IDEAL).toBeGreaterThan(0.9);
  });
});

describe('loops', () => {
  it('a merge into a loop keeps the stricter rule, as a loop filled tightly locks up', () => {
    const room = (loop: boolean) => {
      const sim = new Simulation({ seed: 1, dt: 0.02 });
      const e = track(sim, 'e', v(10, 0), v(20, 0));
      const back = track(sim, 'back', v(20, 0), v(10, 10));
      const b = track(sim, 'b', v(10, 10), v(10, 0)).connect(e);
      if (loop) e.connect(back.connect(b));
      const a = track(sim, 'a', v(0, 0), v(10, 0)).connect(e);
      void a;
      const size = { length: 0.6, width: 0.4, height: 0.3 };
      e.accept(sim.createLoad({ kind: 'box', ...size }, 'x'));
      let t = 0;
      while (!e.canAccept(size)) sim.advanceTo((t += 0.02));
      return t;
    };
    expect(room(false)).toBeLessThan(0.75); // its length and the gap, at 1 m/s
    expect(room(true)).toBeGreaterThan(0.95); // and clear of the junction
  });
});

describe('loads too big for their places', () => {
  const run = (make: (sim: Simulation, out: Sink) => void) => {
    const warned: string[] = [];
    const sim = new Simulation({ seed: 1 });
    sim.on('warning', (w) => warned.push(typeof w === 'string' ? w : w.message));
    make(sim, new Sink(sim, { id: 'k' }));
    sim.advanceTo(120);
    return warned;
  };
  const pallet = () => ({ length: 1.2, width: 0.8, height: 1 });

  it('a station warns once, with the slotPitch to set', () => {
    const at = (slotPitch?: number) => run((sim, output) => new Source(sim, { id: 's', interval: 2, make: pallet, output: new Station(sim, { id: 'st', position: v(0, 0), capacity: 2, processTime: 10, output, slotPitch }) }));
    expect(at()).toEqual([expect.stringMatching(/^"st": loads 1\.2 × 0\.8 m overlap at a slotPitch of 0\.7 m.*set slotPitch to 0\.8 or more$/)]);
    expect(at(0.8)).toEqual([]);
  });

  it('a buffer warns once, with the pitch to set', () => {
    const at = (pitch?: number) =>
      run((sim, output) => new Source(sim, { id: 's', interval: 2, make: pallet, output: new Buffer(sim, { id: 'b', pitch, output: new Station(sim, { id: 'st', position: v(0, 5), processTime: 10, output }) }) }));
    expect(at()).toEqual([expect.stringMatching(/^"b": waiting loads 1\.2 m long overlap at a pitch of 0\.7 m.*set pitch to 1\.2 or more$/)]);
    expect(at(1.2)).toEqual([]);
  });
});
