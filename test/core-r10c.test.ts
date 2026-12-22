// Round 10, core finding 2: where a spur leaves and an infeed joins at the same point, the infeed's loads
// touched loads coming onto the spur, with no warning.
import { describe, expect, it } from 'vitest';
import { Path, Simulation, Sink, Source, loadOverlaps, vec3 } from '../src/core/index.js';
import { pacer } from './helpers/yielding.js';

const V = (x: number, z: number) => vec3(x, 0.8, z);
const four = async (both: boolean) => {
  const sim = new Simulation({ seed: 1 });
  const warnings: string[] = [];
  sim.on('warning', (e: { message: string }) => warnings.push(e.message));
  const k = new Sink(sim, { id: 'k' });
  const q = new Sink(sim, { id: 'q' });
  const m1 = sim.track({ id: 'm1', path: Path.line(V(0, 0), V(8, 0)) });
  const m2 = sim.track({ id: 'm2', path: Path.line(V(8, 0), V(16, 0)) }).connect(k);
  const spur = sim.track({ id: 'spur', path: Path.line(V(8, 0), V(8, 6)) }).connect(q);
  const infeed = sim.track({ id: 'infeed', path: Path.line(V(8, -6), V(8, 0)) });
  m1.connect(m2, spur);
  if (both) infeed.connect(m2, spur);
  else infeed.connect(m2);
  const make = (dests: string[]) => {
    let i = 0;
    return () => ({ length: 0.6, width: 0.4, height: 0.3, dest: dests[i++ % dests.length] });
  };
  new Source(sim, { id: 'a', output: m1, interval: 1, make: make(['k', 'q']) });
  new Source(sim, { id: 'b', output: infeed, interval: 1.5, make: make(both ? ['k', 'q'] : ['k']) });
  let overlaps = 0;
  const pace = pacer(); // lets the test worker answer during the run (seconds of work under load)
  for (let t = 0.5; t <= 300; t += 0.5) {
    await pace();
    sim.advanceTo(t);
    if (loadOverlaps(sim, 0.01).length) overlaps++;
  }
  return { warnings, overlaps };
};

describe('an infeed that ends where a spur starts', () => {
  it('is warned of when it does not lead into the spur (its loads touch those coming onto it)', async () => {
    const { warnings, overlaps } = await four(false);
    expect(overlaps).toBeGreaterThan(0);
    expect(warnings).toEqual([
      'Track "infeed" ends where "spur" starts but doesn\'t lead into it, so its loads waiting at the end can touch loads coming onto "spur". To fix the layout, connect "infeed" to "spur" too, or move the start of one of them',
    ]);
  }, 60_000);
  it('is not warned of when it leads into the spur too, and nothing touches', async () => {
    const { warnings, overlaps } = await four(true);
    expect(overlaps).toBe(0);
    expect(warnings).toEqual([]);
  }, 60_000);
});

// Round 11, tools finding 7: a loop of two tracks was warned of, because the check ran before the second was connected.
describe('the end-on-start warning and the order tracks are connected in', () => {
  const warnings = (order: 'infeed first' | 'main first') => {
    const sim = new Simulation({ seed: 1 });
    const w: string[] = [];
    sim.on('warning', (e: { message: string }) => w.push(e.message));
    const k = new Sink(sim, { id: 'k' });
    const q = new Sink(sim, { id: 'q' });
    const m1 = sim.track({ id: 'm1', path: Path.line(V(0, 0), V(8, 0)) });
    const m2 = sim.track({ id: 'm2', path: Path.line(V(8, 0), V(16, 0)) }).connect(k);
    const spur = sim.track({ id: 'spur', path: Path.line(V(8, 0), V(8, 6)) }).connect(q);
    const infeed = sim.track({ id: 'infeed', path: Path.line(V(8, -6), V(8, 0)) });
    if (order === 'infeed first') {
      infeed.connect(m2);
      m1.connect(m2, spur);
    } else {
      m1.connect(m2, spur);
      infeed.connect(m2);
    }
    return w.filter((m) => m.includes('ends where'));
  };
  it('still warns of an infeed that ends where a spur starts, whichever is connected first', () => {
    expect(warnings('infeed first')).toHaveLength(1);
    expect(warnings('main first')).toHaveLength(1);
  });
  it('does not warn of a loop of two tracks, in either order', () => {
    for (const bFirst of [false, true]) {
      const sim = new Simulation({ seed: 1 });
      const w: string[] = [];
      sim.on('warning', (e: { message: string }) => w.push(e.message));
      const out = new Sink(sim, { id: 'out' });
      const a = sim.track({ id: 'A', path: Path.line(V(0, 0), V(10, 0)) });
      const b = sim.track({ id: 'B', path: Path.from(V(10, 0)).to(V(10, -10)).to(V(0, -10)).to(V(0, 0)).build() });
      const o = sim.track({ id: 'o', path: Path.line(V(10, 0), V(10, 5)) }).connect(out);
      if (bFirst) b.connect(a);
      a.connect(b, o);
      if (!bFirst) b.connect(a);
      expect(w.filter((m) => m.includes('ends where')), bFirst ? 'B first' : 'A first').toEqual([]);
    }
  });
});
