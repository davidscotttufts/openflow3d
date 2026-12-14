// Step cost, pinned by work done rather than by the clock (the clock is unreliable on a loaded machine).
// curveSpacing on by default (#74) and corner spacing (#86) once sampled a load's box hundreds of times
// per 5 cm of track the first time a queue moved onto it, straight or bent: the stress bench went from
// 0.45 ms to 8.8 ms per step. Path.pointAt is called for every box placed, so it counts that work.
import { afterEach, describe, expect, it } from 'vitest';
import { Path, Simulation, Sink, Source, Station, Track, vec3 } from '../src/core/index.js';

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

  it('the same queue going round the 180° turn samples a third as much (before: 776 per step)', () => {
    const sim = new Simulation({ seed: 1 });
    loopLine(sim);
    Path.prototype.pointAt = function (this: Path, ...a: Parameters<Path['pointAt']>) {
      calls++;
      return original.apply(this, a);
    };
    // The front load is in the first turn from 95 s to 102 s (now about 254 per step).
    // Without the straight-piece shortcut in bendGapAt: 386 (it samples the straight just before the turn).
    expect(perStep(sim, 95, 102)).toBeLessThan(320);
  });
});

// The guards that save work without saving pointAt calls: counted by the calls they spare.
describe('step cost (work without pointAt)', () => {
  /** Count calls to a method on Track.prototype, or to a Map's `get` on chosen tracks, while `run` runs. */
  const counting = (target: object, name: string) => {
    const o = target as Record<string, (...a: unknown[]) => unknown>;
    const was = o[name]!;
    const c = { n: 0, restore: () => void (o[name] = was) };
    o[name] = function (this: unknown, ...a: unknown[]) {
      c.n++;
      return was.apply(this, a);
    };
    return c;
  };
  const proto = Track.prototype as unknown as object;

  it('a load far behind the one ahead on a bend skips the bend gap (no lookup at all)', () => {
    // Loads 6 m apart going round and round a loop with two 180° turns: none is ever near the one ahead.
    const sim = new Simulation({ seed: 1 });
    const loop = sim.track({ id: 'loop', path: Path.from(vec3(0, 0.8, 0)).straight(20).arc(2, 180).straight(20).arc(2, 180).build(), speed: 1 });
    loop.connect(loop);
    new Source(sim, { id: 'src', output: loop, interval: 6, limit: 8 });
    sim.run(60);
    const gap = counting(proto, 'bendGap');
    const s0 = sim.stepCount;
    sim.run(60);
    gap.restore();
    expect(loop.loads.length).toBe(8);
    // Without the skip: one per load per step (8).
    expect(gap.n / (sim.stepCount - s0)).toBeLessThan(0.5);
  });

  it('a queue of loads of one size finds its bend table without building a key (bendCache lookups)', () => {
    const sim = new Simulation({ seed: 1 });
    loopLine(sim);
    sim.run(95);
    const loop = sim.node('loop') as unknown as { bendCache: object };
    const gap = counting(proto, 'bendGap');
    const lookups = counting(loop.bendCache, 'get');
    sim.run(7);
    gap.restore();
    lookups.restore();
    expect(gap.n).toBeGreaterThan(1000);
    // Without the fast path: one lookup per bendGap.
    expect(lookups.n / gap.n).toBeLessThan(0.01);
  });

  it('loads near a divert with bent exits find their contact spans without building a key (zoneCache lookups)', () => {
    const sim = new Simulation({ seed: 1 });
    sim.on('warning', () => {});
    const k = new Sink(sim, { id: 'k' });
    const main = sim.track({ id: 'main', path: Path.line(vec3(0, 0.8, 0), vec3(5, 0.8, 0)) });
    const exits = [-30, 30].map((a, j) => {
      const p = Path.from(vec3(5, 0.8, 0), 0).arc(1, a).straight(2).build();
      return sim.track({ id: `d${j}`, path: p, speed: 0.5 }).connect(new Station(sim, { id: `st${j}`, position: vec3(p.end.x, 0.8, p.end.z), processTime: 3, output: k }));
    });
    main.connect(...exits);
    let n = 0;
    new Source(sim, { id: 'src', output: main, interval: 1, make: () => ({ dest: `st${n++ % 2}` }) });
    sim.run(30);
    const spans = counting(proto, 'exitSpan');
    const lookups = [main, ...exits].map((t) => counting((t as unknown as { zoneCache: object }).zoneCache, 'get'));
    sim.run(60);
    spans.restore();
    for (const l of lookups) l.restore();
    expect(spans.n).toBeGreaterThan(1000);
    // Without the fast path: one lookup per exitSpan.
    expect(lookups.reduce((a, l) => a + l.n, 0) / spans.n).toBeLessThan(0.01);
  });
});
