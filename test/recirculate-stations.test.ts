// A track that recirculates takes another exit when the best one is full, but not one that leads
// through a station: that station would do work that isn't its own (203 totes in an hour at the
// first pick station of the fulfilment centre, with retrievals spread over the aisles).
import { describe, expect, it } from 'vitest';
import { Path, Simulation, Sink, Station, vec3 } from '../src/core/index.js';

/** `in` feeds `a` (one load long, held up at its end by `far`) or `b`, which leads to `far` as well. */
function site(through: 'station' | 'belt') {
  const sim = new Simulation({ dt: 0.1 });
  const far = new Station(sim, { id: 'far', position: vec3(12, 0, 0), processTime: 1e6, output: new Sink(sim, { id: 'out' }) });
  const a = sim.track({ id: 'a', path: Path.line(vec3(10, 0, 0), vec3(10.7, 0, 0)) }).connect(far);
  const round = sim.track({ id: 'round', path: Path.line(vec3(10, 0, 6), vec3(10, 0, 12)) }).connect(far);
  const near = new Station(sim, { id: 'near', position: vec3(10, 0, 5.4), processTime: 5, output: round });
  const b = sim.track({ id: 'b', path: Path.line(vec3(10, 0, 0), vec3(10, 0, 5)) }).connect(through === 'station' ? near : round);
  const feed = sim.track({ id: 'in', path: Path.line(vec3(0, 0, 0), vec3(10, 0, 0)), policy: 'recirculate' }).connect(a, b);
  for (const s of [9, 7, 5, 3]) feed.place(sim.createLoad({ dest: 'far' }), s);
  sim.run(60);
  return { sim, near: sim.metrics.count('near.processed'), waiting: feed.loads.length, b: b.loads.length + round.loads.length };
}

describe('recirculate', () => {
  it('waits for a full exit rather than send a load through a station that has no work at it', () => {
    const r = site('station');
    expect(r.near).toBe(0);
    expect(r.waiting).toBe(2);
    expect(r.sim.metrics.count('route.recirculated')).toBe(0);
  });

  it('still takes another way round that is all conveyor', () => {
    const r = site('belt');
    expect(r.waiting).toBe(0);
    expect(r.b).toBe(2);
    expect(r.sim.metrics.count('route.recirculated')).toBe(2);
  });
});
