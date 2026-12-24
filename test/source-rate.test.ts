// Source.setRate and Source.override: the public hooks that co-simulation and system dynamics drive sources with.
import { describe, expect, it } from 'vitest';
import { Simulation, Sink, Source } from '../src/core/index.js';
import { breathe } from './helpers/yielding.js';

const make = (interval: number | ((s: Simulation) => number) = 10) => {
  const sim = new Simulation({ seed: 1, dt: 0.1 });
  const kinds: string[] = [];
  const sink = new Sink(sim, { id: 'out', onConsume: (l) => kinds.push(l.kind) });
  const src = new Source(sim, { id: 'src', output: sink, interval });
  return { sim, src, kinds };
};

describe('Source.setRate', () => {
  it('divides every later gap by the factor; 1 goes back', async () => {
    await breathe();
    const { sim, src } = make(10);
    expect(src.rateFactor).toBe(1);
    sim.run(100); // arrivals at 0, 10, …, 100: 11
    expect(src.count).toBe(11);
    src.setRate(2); // the arrival at 110 stays; then every 5 s
    sim.run(100);
    expect(src.count).toBe(11 + 1 + 18);
    src.setRate(1);
    expect(src.rateFactor).toBe(1);
  });
  it('refuses a factor that is not more than 0', () => {
    const { src } = make();
    for (const f of [0, -1, Number.NaN, Infinity]) expect(() => src.setRate(f)).toThrow(/setRate needs a factor > 0/);
  });
});

describe('Source.override', () => {
  it('draws gaps and loads another way until cleared, and setRate still applies', async () => {
    await breathe();
    const { sim, src, kinds } = make(10);
    // Before the first arrival (at 0): it makes cases every 2 s, then every 1 s at twice the rate.
    src.override({ interval: 2, make: () => ({ kind: 'case' }) });
    sim.run(9.95); // 0, 2, 4, 6, 8
    expect(kinds).toEqual(['case', 'case', 'case', 'case', 'case']);
    src.setRate(2);
    sim.run(4); // 10, then 11, 12, 13
    expect(kinds).toHaveLength(9);
    src.override(null);
    src.setRate(1);
    sim.run(40); // 14 (its time set by the override, its load by the source's own make), then every 10 s
    expect(kinds.slice(9)).toEqual(['load', 'load', 'load', 'load']);
  });
  it('refuses what it can\'t use', () => {
    const { src } = make();
    expect(() => src.override({ interval: 0 })).toThrow(/override takes \{ interval\?, make\? \}/);
    expect(() => src.override({ make: 3 } as never)).toThrow(/override takes/);
    expect(() => src.override({ rate: 2 } as never)).toThrow(/or null, not "rate"/);
    expect(() => src.override(5 as never)).toThrow();
  });
});
