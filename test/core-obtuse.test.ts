// Core engine: merges where an approach joins at more than 90° (it leans over the exit).
// Every test here failed before its fix.
import { describe, expect, it } from 'vitest';
import { Path, Simulation, Sink, Source, loadOverlaps, vec3 } from '../src/core/index.js';
import type { LoadInit } from '../src/core/load.js';
import { pacer } from './helpers/yielding.js';

/**
 * Feeders 3 m long at the given angles (0 = straight on) into one 8 m exit; overlaps sampled every 0.2 s.
 * One load every 3 s per feeder: below the exit's capacity (when it is saturated, the approach that gets to
 * a merge first keeps it, so another can be starved, at any angle).
 */
const run = async (angles: number[], size: (n: number, feeder: number) => LoadInit, seconds = 300, interval = 3) => {
  const sim = new Simulation({ seed: 1 });
  sim.on('warning', () => {});
  const k = new Sink(sim, { id: 'k' });
  const got = angles.map(() => 0);
  const out = sim.track({ id: 'out', path: Path.line(vec3(0, 0, 0), vec3(8, 0, 0)) }).connect(k);
  angles.forEach((deg, i) => {
    const a = (deg * Math.PI) / 180;
    const f = sim.track({ id: `f${i}`, path: Path.line(vec3(-Math.cos(a) * 3, 0, -Math.sin(a) * 3), vec3(0, 0, 0)) }).connect(out);
    new Source(sim, { id: `s${i}`, output: f, interval, make: (_s, n) => ({ ...size(n, i), data: { feeder: i } }) });
  });
  const take = k.accept.bind(k);
  k.accept = (l) => {
    got[l.data.feeder as number]!++;
    take(l);
  };
  let overlaps = 0;
  const pace = pacer(); // lets the test worker answer during the run (seconds of work under load)
  for (let t = 0; t < seconds; t += 0.2) {
    sim.advanceTo(t);
    if (loadOverlaps(sim).length) overlaps++;
    await pace();
  }
  return { overlaps, got, sim };
};

const wide = () => ({ length: 0.3, width: 0.6 });
const mixed = (n: number, i: number) => ({ length: 0.3 + ((n * 7 + i * 3) % 6) * 0.1, width: 0.25 + ((n * 5 + i) % 5) * 0.1 });

describe('merges at more than 90°', () => {
  for (const angles of [[0, 100], [0, 120], [0, 135], [-100, 100]])
    it(`${angles.join('°/')}°: loads wider than long and mixed sizes never touch, and both approaches deliver`, async () => {
      for (const size of [wide, mixed]) {
        const r = await run(angles, size);
        expect(r.overlaps).toBe(0);
        for (const n of r.got) expect(n).toBeGreaterThan(60);
      }
    }, 60_000);

  it('a single conveyor turning back at 150° at a joint: the load behind keeps clear of the one ahead', async () => {
    const r = await run([150], wide);
    expect(r.overlaps).toBe(0);
    expect(r.got[0]).toBeGreaterThan(80);
  }, 60_000);

  it('a junction turning back more than 150° warns; it still runs (no lockup)', async () => {
    const r = await run([0, 170], wide, 200);
    expect(r.sim.warnings.some((w) => w.includes('Track "f1" joins "out" at a 170° turn'))).toBe(true);
    expect(r.got[0]! + r.got[1]!).toBeGreaterThan(50);
    const ok = await run([0, 150], wide, 20);
    expect(ok.sim.warnings.some((w) => w.includes('turn'))).toBe(false);
  }, 60_000);
});
