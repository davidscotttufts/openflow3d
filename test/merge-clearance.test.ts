// Merge clearance: a merge keeps an extra clear gap around loads in its zone, for loads drawn turning as they come in
// (a 0.6 x 0.4 m tote's corners swing 0.06 m past its length). Every test here failed before the option existed.
import { describe, expect, it } from 'vitest';
import { Path, Simulation, Sink, Source, loadOverlaps, vec3 } from '../src/core/index.js';
import { pacer } from './helpers/yielding.js';

const tote = { length: 0.6, width: 0.4, height: 0.3 };

/** Two saturated approaches meeting at a right angle (a tote each every 0.9 s; the exit takes one a second). */
const build = (mergeClearance?: number) => {
  const sim = new Simulation({ seed: 3 });
  sim.on('warning', () => {});
  const k = new Sink(sim, { id: 'k' });
  const out = sim.track({ id: 'out', path: Path.line(vec3(0, 0, 0), vec3(8, 0, 0)), spacing: 0.2, ...(mergeClearance === undefined ? {} : { mergeClearance }) }).connect(k);
  const main = sim.track({ id: 'main', path: Path.line(vec3(-4, 0, 0), vec3(0, 0, 0)), spacing: 0.2 }).connect(out);
  const side = sim.track({ id: 'side', path: Path.line(vec3(0, 0, -4), vec3(0, 0, 0)), spacing: 0.2 }).connect(out);
  new Source(sim, { id: 'a', output: main, interval: 0.9, make: () => ({ ...tote }) });
  new Source(sim, { id: 'b', output: side, interval: 0.9, make: () => ({ ...tote }) });
  return { sim, out, main, side };
};

/** Frames (every 0.1 s over 200 s) where two loads stand closer than `gap` (each box grown by half of it). */
const closeFrames = async (mergeClearance: number | undefined, gap: number) => {
  const { sim } = build(mergeClearance);
  const pace = pacer();
  let n = 0;
  for (let t = 0; t < 200; t += 0.1) {
    sim.advanceTo(t);
    if (loadOverlaps(sim, -gap / 2).length) n++;
    await pace();
  }
  return n;
};

describe('merge clearance', () => {
  it('moves where an approach enters the merge back by about the clearance', () => {
    const a = build(), b = build(0.1);
    a.sim.advanceTo(1);
    b.sim.advanceTo(1);
    const without = a.side.mergeEntry(a.out, tote), withIt = b.side.mergeEntry(b.out, tote);
    expect(Number.isFinite(without)).toBe(true);
    expect(without - withIt).toBeGreaterThanOrEqual(0.05);
    expect(without - withIt).toBeLessThanOrEqual(0.2);
  });

  it('keeps loads on different approaches that far apart (without it they stand closer than 4 cm)', async () => {
    expect(await closeFrames(undefined, 0.04)).toBeGreaterThan(0);
    expect(await closeFrames(0.1, 0.04)).toBe(0);
  });

  it('defaults to 0 and takes only a number from 0 to 1', () => {
    const { sim, out } = build();
    expect(out.mergeClearance).toBe(0);
    for (const bad of [-0.1, 1.5, Number.NaN, '0.1' as unknown as number]) expect(() => sim.track({ id: `x${String(bad)}`, path: Path.line(vec3(0, 0, 5), vec3(1, 0, 5)), mergeClearance: bad })).toThrow(/mergeClearance/);
  });
});
