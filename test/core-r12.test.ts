// Fixes from grading round 12, engine core and equipment: pinning tests for breaks the suite missed
// (the spacing a load needs to come onto a track, vehicle travel speed, a crewed station's work
// time, and the start of a rate window).
import { describe, expect, it } from 'vitest';
import { Crew, Fleet, Metrics, Path, Simulation, Sink, Source, Station, vec3 } from '../src/core/index.js';

describe('round 12 grading, engine core and equipment', () => {
  it('keeps the spacing between loads coming onto a slower track (G1)', () => {
    // A belt at 1 m/s with 0.1 m spacing feeds one at 0.3 m/s with 0.5 m spacing: loads queue at the
    // end of the fast belt, and each one may only come onto the slow belt once the last load on it
    // is its length plus 0.5 m on. Half that spacing at entry left gaps of 0.25 m.
    const sim = new Simulation({ seed: 1, dt: 0.02 });
    const out = new Sink(sim, { id: 'out' });
    const slow = sim.track({ id: 'slow', path: Path.line(vec3(6, 0, 0), vec3(16, 0, 0)), speed: 0.3, spacing: 0.5 }).connect(out);
    const fast = sim.track({ id: 'fast', path: Path.line(vec3(0, 0, 0), vec3(6, 0, 0)), speed: 1, spacing: 0.1 }).connect(slow);
    new Source(sim, { id: 'src', output: fast, interval: 0.5 });
    let min = Infinity;
    let pairs = 0;
    for (let i = 0; i < 15_000; i++) {
      sim.run(0.02);
      for (let k = 1; k < slow.loads.length; k++) {
        const a = slow.loads[k - 1]!;
        const b = slow.loads[k]!;
        min = Math.min(min, a.s - a.length / 2 - (b.s + b.length / 2));
        pairs++;
      }
    }
    expect(pairs).toBeGreaterThan(1000);
    expect(min).toBeGreaterThanOrEqual(0.5 - 1e-9);
    // 0.3 m/s over 0.6 m loads plus 0.5 m spacing: one load every 3.67 s, after the first
    // takes 39 s to arrive: 71 in 300 s, so the spacing isn't kept by holding loads back for longer.
    expect(sim.metrics.count('out.consumed')).toBe(71);
  });

  it('moves a vehicle at its travel speed: one vehicle over 15 m carries 3600 / 28 an hour (G2)', () => {
    // 15 m at 1.5 m/s is 10 s each way, plus 4 s to pick up and 4 s to set down: a 28 s round trip.
    const sim = new Simulation({ seed: 1, dt: 0.05 });
    const out = new Sink(sim, { id: 'out', position: vec3(15, 0, 0) });
    const f = new Fleet(sim, { id: 'amr', waypoints: { a: vec3(0, 0, 0), b: vec3(15, 0, 0) }, lanes: [['a', 'b']], vehicles: 1, homes: ['a'], speed: 1.5, handlingTime: 4 });
    const from = f.addPickup({ id: 'in', at: 'a' });
    f.addDropoff({ id: 'drop', at: 'b', output: out });
    new Source(sim, { id: 'src', output: from, interval: 1 });
    sim.run(3600);
    const perHour = sim.metrics.count('out.consumed');
    expect(Math.abs(perHour - 3600 / 28) / (3600 / 28)).toBeLessThan(0.01);
  });

  it('works a crewed station for its processTime: 10 s each is about 360 an hour (G3)', () => {
    const sim = new Simulation({ seed: 1, dt: 0.05 });
    const out = new Sink(sim, { id: 'out' });
    const crew = new Crew(sim, { id: 'crew', home: vec3(0, 0, 0), size: 1 });
    const st = new Station(sim, { id: 'st', position: vec3(0, 0, 0), processTime: 10, crew, output: out });
    new Source(sim, { id: 'src', output: st, interval: 1 });
    sim.run(3600);
    // The operator walks over once, then stays: one fewer than 360 at most.
    const done = sim.metrics.count('out.consumed');
    expect(done).toBeGreaterThanOrEqual(356);
    expect(done).toBeLessThanOrEqual(360);
  });

  it('counts a rate over the half-open window (now − window, now] (N2)', () => {
    const m = new Metrics();
    for (const t of [100, 400, 700]) m.mark('x', t);
    // An event exactly at now − window belongs to the window before, so adjacent windows don't both count it.
    expect(m.ratePerHour('x', 700, 300)).toBeCloseTo(12, 9); // only 700
    expect(m.ratePerHour('x', 400, 300)).toBeCloseTo(12, 9); // only 400
    expect(m.ratePerHour('x', 700, 600)).toBeCloseTo(12, 9); // 400 and 700 in (100, 700]
  });
});
