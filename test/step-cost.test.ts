// Step cost, pinned by work done rather than by the clock (the clock is unreliable on a loaded machine).
// curveSpacing on by default (#74) and corner spacing (#86) once sampled a load's box hundreds of times
// per 5 cm of track the first time a queue moved onto it, straight or bent: the stress bench went from
// 0.45 ms to 8.8 ms per step. Path.pointAt is called for every box placed, so it counts that work.
import { afterEach, describe, expect, it } from 'vitest';
import { Path, Simulation, Sink, Source, Station, vec3 } from '../src/core/index.js';

// One loop of the stress bench (bench/big.ts): 95 m straight, a 180° turn of radius 2 m, back, and round.
function loopLine(sim: Simulation): void {
  const loop = sim.track({ id: 'loop', path: Path.from(vec3(0, 0.8, 0)).straight(95).arc(2, 180).straight(95).arc(2, 180).build(), speed: 1, spacing: 0.02, policy: 'recirculate' });
  loop.connect(loop);
  const st = new Station(sim, { id: 'st', position: vec3(50, 0.8, 1.5), processTime: 2, output: new Sink(sim, { id: 'out' }) });
  const spur = sim.track({ id: 'spur', path: Path.line(vec3(98, 0.8, 2), vec3(98, 0.8, 3)) }).connect(st);
  loop.exits.unshift(spur);
  new Source(sim, { id: 'src', output: loop, interval: 0.3, limit: 520, make: (s) => ({ dest: s.rng.next() < 0.02 ? 'out' : null }) });
}

const original = Path.prototype.pointAt;
let calls = 0;
afterEach(() => {
  Path.prototype.pointAt = original;
});

/** Path.pointAt calls per step while the simulation runs from `from` to `to` seconds. */
function perStep(sim: Simulation, from: number, to: number): number {
  sim.run(from - sim.time);
  const c0 = calls;
  const s0 = sim.stepCount;
  sim.run(to - from);
  return (calls - c0) / (sim.stepCount - s0);
}

describe('step cost (Path.pointAt calls per step)', () => {
  it('a queue moving along a straight piece of a bent track samples nothing (main before the fix: 800 per step)', () => {
    const sim = new Simulation({ seed: 1 });
    loopLine(sim);
    Path.prototype.pointAt = function (this: Path, ...a: Parameters<Path['pointAt']>) {
      calls++;
      return original.apply(this, a);
    };
    // The front load is on the first 95 m straight from 20 s to 90 s.
    expect(perStep(sim, 20, 90)).toBeLessThan(10);
  });

  it('the same queue going round the 180° turn samples less than half as much (before: 776 per step)', () => {
    const sim = new Simulation({ seed: 1 });
    loopLine(sim);
    Path.prototype.pointAt = function (this: Path, ...a: Parameters<Path['pointAt']>) {
      calls++;
      return original.apply(this, a);
    };
    // The front load is in the first turn from 95 s to 102 s (now about 254 per step).
    expect(perStep(sim, 95, 102)).toBeLessThan(388);
  });
});
