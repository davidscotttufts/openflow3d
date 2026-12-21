// Round 10 fixes for the engine core (grading/round10/core-report.md on the branch round10-notes).
import { describe, expect, it } from 'vitest';
import { Path, Simulation, Sink, Source, failures, loadOverlaps, vec3 } from '../src/core/index.js';

describe('a divert while the way to the destination is down', () => {
  // Finding 3: the loads went to the first exit that was up, but the clearance check behind the
  // front load looked for an exit to the destination, found none, and let the next load move into
  // the space the front one turned through. Only loads wider than they are long showed it here.
  it.each([
    [0.4, 0.6],
    [0.6, 0.8],
  ])('keeps %s × %s m loads apart while they turn off', (length, width) => {
    const sim = new Simulation({ seed: 1 });
    sim.on('warning', () => {});
    const V = (x: number, z: number) => vec3(x, 0.8, z);
    const k = new Sink(sim, { id: 'k' });
    const q = new Sink(sim, { id: 'q' });
    const i = sim.track({ id: 'in', path: Path.line(V(0, 0), V(8, 0)), speed: 1 });
    const spur = sim.track({ id: 'spur', path: Path.line(V(8, 0), V(8, 6)), speed: 0.3 }).connect(q);
    const m = sim.track({ id: 'm', path: Path.line(V(8, 0), V(16, 0)), speed: 3 }).connect(k);
    i.connect(m, spur);
    new Source(sim, { id: 'a', output: i, interval: 1.2, make: () => ({ length, width, height: 0.3, dest: 'k' }) });
    failures(sim).schedule('m', 60, 60);
    let overlaps = 0;
    for (let t = 1; t <= 1800; t++) {
      sim.advanceTo(t / 10);
      if (loadOverlaps(sim).length) overlaps++;
    }
    expect(sim.metrics.count('q.consumed')).toBeGreaterThan(10);
    expect(overlaps).toBe(0);
  });
});

describe('atDrawn and reseed', () => {
  // Finding 5: a draw of Infinity (never) was forgotten, so reseed did not draw it again.
  it('draws again a time that was never to come', () => {
    const sim = new Simulation({ seed: 1 });
    let calls = 0;
    let ran = 0;
    sim.atDrawn(() => [++calls === 1 ? Infinity : 50, () => ran++]);
    sim.run(10);
    sim.reseed(2);
    sim.run(100);
    expect([calls, ran]).toEqual([2, 1]);
  });

  it('a cancelled one is not drawn again', () => {
    const sim = new Simulation({ seed: 1 });
    let calls = 0;
    const cancel = sim.atDrawn(() => (++calls, [Infinity, () => {}]));
    cancel();
    sim.reseed(2);
    expect(calls).toBe(1);
  });

  it('names a wrong argument', () => {
    const sim = new Simulation();
    expect(() => sim.atDrawn(5 as never)).toThrow('atDrawn: draw must be a function giving [time, run], got number');
    expect(() => sim.atDrawn((() => 5) as never)).toThrow('atDrawn: draw must return [time, run], got number');
  });
});
