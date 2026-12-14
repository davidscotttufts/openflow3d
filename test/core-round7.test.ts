// Core engine: bugs and gaps found by the seventh independent review (regrade 7).
// Every test here failed before its fix.
import { describe, expect, it } from 'vitest';
import { Path, Rng, Simulation, Station, vec3 } from '../src/core/index.js';

describe('Track.place', () => {
  const setup = () => {
    const sim = new Simulation({ seed: 1 });
    const a = sim.track({ id: 'a', path: Path.line(vec3(0, 0, 0), vec3(5, 0, 0)) });
    const b = sim.track({ id: 'b', path: Path.line(vec3(0, 0, 2), vec3(5, 0, 2)) });
    return { sim, a, b, l: sim.createLoad({}) };
  };

  it('moves a load from the track holding it to another', () => {
    const { a, b, l } = setup();
    a.place(l, 2);
    b.place(l, 2);
    expect([l.holder, a.loads.length, b.loads.length]).toEqual([b, 0, 1]);
  });

  it('moves a load along the track holding it, without counting it as in its own way', () => {
    const { a, l } = setup();
    a.place(l, 2);
    a.place(l, 2.2);
    expect(a.loads).toEqual([l]);
    expect(l.s).toBe(2.2);
  });

  it('refuses a load something other than a track holds', () => {
    const { sim, a, l } = setup();
    const st = new Station(sim, { id: 'st', position: vec3(6, 0, 0), processTime: 100 });
    a.connect(st);
    a.place(l, 5);
    sim.run(1);
    expect(l.holder).toBe(st);
    expect(() => a.place(l, 1)).toThrow(/held by "st"/);
    expect(a.loads).toEqual([]);
  });
});

describe('nits', () => {
  it('Rng.int over a range wider than 2^32 can give every value', () => {
    const r = new Rng(1);
    const low = new Set<number>();
    for (let i = 0; i < 1000; i++) low.add(r.int(0, 2 ** 40) % 256);
    // Before: 1 (only every 256th value could come out).
    expect(low.size).toBeGreaterThan(200);
    for (let i = 0; i < 1000; i++) {
      const v = r.int(-(2 ** 50), 2 ** 50);
      expect(Number.isSafeInteger(v) && Math.abs(v) <= 2 ** 50).toBe(true);
    }
  });

  it('Rng.int draws as before for ranges up to 2^32', () => {
    const a = new Rng(7);
    const b = new Rng(7);
    for (let i = 0; i < 100; i++) expect(a.int(0, 2 ** 32 - 1)).toBe(Math.floor(b.next() * 2 ** 32));
  });

  it('new Path([null, null]) says what is wrong', () => {
    expect(() => new Path([null, null] as never)).toThrow(/Path point 0 must have finite x, y, z/);
    expect(() => new Path(null as never)).toThrow(/at least two points/);
  });
});
