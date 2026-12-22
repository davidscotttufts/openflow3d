// Fixes from grading round 11, engine core: junctions where two approaches share two exits, a source
// onto a track that a belt also feeds, and pinning tests for breaks the suite missed.
import { describe, expect, it } from 'vitest';
import { Crew, type MergePolicy, Metrics, Path, ProximityMonitor, Simulation, Sink, Source, loadOverlaps, monitor, summarizeStates, toCSV, vec3 } from '../src/core/index.js';
import { box, obbOf, obbOverlap } from '../src/core/collide/shapes.js';
import { Rng } from '../src/core/rng.js';
import { badShifts } from '../src/core/shifts.js';
import { validateScenario } from '../src/scenario/index.js';
import { inChild } from './helpers/child.js';
import type { JunctionRingResult } from './helpers/junction-ring.js';
import { pacer } from './helpers/yielding.js';

const size = { length: 0.6, width: 0.4, height: 0.3 };

/**
 * Main line R and infeed I meet at P at 90°; both lead to a spur S (90° off) and to X (straight on), as the
 * "ends where ... starts" warning advises. Each approach's merge zone for S starts where the other's for X does
 * not, so with the zones taken one by one each front load held one and waited for the other, for ever.
 */
function sharedJunction(dest: (g: { chance(p: number): boolean }) => string) {
  const sim = new Simulation({ seed: 1 });
  const ks = new Sink(sim, { id: 'ks' });
  const kx = new Sink(sim, { id: 'kx' });
  const P = vec3(0, 0.8, 0);
  const S = sim.track({ id: 'S', path: Path.line(P, vec3(0, 0.8, -5)) }).connect(ks);
  const X = sim.track({ id: 'X', path: Path.line(P, vec3(6, 0.8, 0)) }).connect(kx);
  const R = sim.track({ id: 'R', path: Path.line(vec3(-6, 0.8, 0), P) }).connect(S, X);
  const I = sim.track({ id: 'I', path: Path.line(vec3(0, 0.8, 5), P) }).connect(S, X);
  for (const t of [R, I]) new Source(sim, { id: `src${t.id}`, output: t, interval: (_s, g) => g.exp(2.2), make: (_s, _m, g) => ({ ...size, dest: dest(g) }) });
  return sim;
}

/** Runs to `until`, sampling overlaps every 0.2 s; returns loads delivered in the last 200 s and overlap samples. */
async function runFor(sim: Simulation, until: number): Promise<{ late: number; overlaps: number }> {
  let overlaps = 0;
  let at = 0;
  const pace = pacer(); // lets the test worker answer during the run (seconds of work under load)
  for (let k = 1; k * 0.2 <= until + 1e-9; k++) {
    await pace();
    sim.advanceTo(k * 0.2);
    if (loadOverlaps(sim).length) overlaps++;
    if (Math.abs(k * 0.2 - (until - 200)) < 0.1) at = sim.loadsRemoved;
  }
  return { late: sim.loadsRemoved - at, overlaps };
}

describe('two approaches that share two exits (F1)', () => {
  it('keep flowing, all bound straight on', async () => {
    const sim = sharedJunction(() => 'kx');
    const r = await runFor(sim, 800);
    // Before: the first two loads held one zone each and nothing moved after them (0 in the last 200 s).
    expect(r.late).toBeGreaterThan(100);
    expect(r.overlaps).toBe(0);
    expect(sim.warnings).toEqual([]);
  }, 60_000);

  it('keep flowing, with loads for both exits', async () => {
    const sim = sharedJunction((g) => (g.chance(0.5) ? 'kx' : 'ks'));
    const r = await runFor(sim, 800);
    expect(r.late).toBeGreaterThan(100);
    expect(r.overlaps).toBe(0);
  }, 60_000);

  /** A and B both lead into X (straight on from A) and Y (90° off), each exit with its own merge policy; B has priority 1. */
  async function twoPolicies(y: MergePolicy, x: MergePolicy, dest: 'ky' | 'mix') {
    const sim = new Simulation({ seed: 1 });
    const kx = new Sink(sim, { id: 'kx' });
    const ky = new Sink(sim, { id: 'ky' });
    const X = sim.track({ id: 'X', path: Path.line(vec3(0, 0, 0), vec3(6, 0, 0)), mergePolicy: x }).connect(kx);
    const Y = sim.track({ id: 'Y', path: Path.line(vec3(0, 0, 0), vec3(0, 0, -6)), mergePolicy: y }).connect(ky);
    const A = sim.track({ id: 'A', path: Path.line(vec3(-6, 0, 0), vec3(0, 0, 0)) }).connect(Y, X);
    const B = sim.track({ id: 'B', mergePriority: 1, path: Path.line(vec3(-4, 0, 4), vec3(0, 0, 0)) }).connect(Y, X);
    for (const [id, t] of [['sa', A], ['sb', B]] as const) new Source(sim, { id, output: t, interval: 1.5, make: (_s, _m, g) => ({ dest: dest === 'mix' ? (g.chance(0.5) ? 'kx' : 'ky') : dest }) });
    let overlaps = 0;
    const pace = pacer();
    for (let k = 1; k <= 1000; k++) {
      await pace();
      sim.advanceTo(k * 0.4);
      if (loadOverlaps(sim).length) overlaps++;
    }
    return { delivered: sim.metrics.count('kx.consumed') + sim.metrics.count('ky.consumed'), overlaps };
  }

  it('follow only the rules of the exit each load takes, where the two exits have different merge policies', async () => {
    // Before: with Y "alternate" and X "priority", X's turn rules held loads bound for Y: none delivered.
    const toY = await twoPolicies('alternate', 'priority', 'ky');
    expect(toY.delivered).toBeGreaterThan(250);
    expect(toY.overlaps).toBe(0);
    // Loads for both: each yields by its own exit's rules, and two never wait for each other.
    for (const [y, x] of [['alternate', 'priority'], ['priority', 'alternate']] as const) {
      const mix = await twoPolicies(y, x, 'mix');
      expect(mix.delivered, `${y}/${x}`).toBeGreaterThan(250);
      expect(mix.overlaps).toBe(0);
    }
  }, 60_000);

  it('keep random rings with an infeed at a divert flowing, with no overlaps (in a child process)', async () => {
    // Layouts from the grader's ring fuzz, with the infeed connected to the spur too. Before, all four stood still:
    // 16 and 19 at a junction like the one above; 8 with the infeed's front load, bound for the spur, held back by
    // the room left on the ring it wasn't joining; 20 with a load for the ring past the spur's merge entry, waiting
    // inside it for room on the ring. 19 also had an infeed load bound for the ring stop where a load turning off
    // onto the spur then swung into it.
    const ids = [8, 16, 19, 20];
    const rs = await inChild<JunctionRingResult[]>(new URL('./helpers/junction-ring.ts', import.meta.url), 'runJunctionRings', ids, 400, 100);
    expect(rs).toHaveLength(ids.length);
    rs.forEach((r, k) => {
      expect(r.late, `layout ${ids[k]}`).toBeGreaterThan(20);
      expect(r.overlaps, `layout ${ids[k]}`).toBe(0);
      expect(r.warnings, `layout ${ids[k]}`).toBe(0);
    });
  }, 300_000);
});

describe('a source onto a track that a belt also feeds (F2)', () => {
  it('waits for the load coming off the belt instead of placing its load inside it', () => {
    const sim = new Simulation({ seed: 1 });
    const k = new Sink(sim, { id: 'k' });
    const B = sim.track({ id: 'B', path: Path.line(vec3(5, 0, 0), vec3(10, 0, 0)) }).connect(k);
    const A = sim.track({ id: 'A', path: Path.line(vec3(0, 0, 0), vec3(5, 0, 0)) }).connect(B);
    new Source(sim, { id: 'sa', output: A, interval: 1 });
    new Source(sim, { id: 'sb', output: B, interval: 1.3 });
    let overlaps = 0;
    for (let k = 1; k <= 3000; k++) {
      sim.advanceTo(k * 0.1);
      if (loadOverlaps(sim).length) overlaps++;
    }
    // Before: 420 of 3000 samples had a load from sb placed inside one coming off A.
    expect(overlaps).toBe(0);
    expect(sim.metrics.count('k.consumed')).toBeGreaterThan(250);
  }, 60_000);

  it('also onto a ring track at a divert, clear of a load that just turned off (in a child process)', async () => {
    const rs = await inChild<JunctionRingResult[]>(new URL('./helpers/junction-ring.ts', import.meta.url), 'runJunctionRings', [8], 300, 100, false, true);
    expect(rs[0]!.overlaps).toBe(0);
    expect(rs[0]!.late).toBeGreaterThan(10);
  }, 120_000);
});

// Breaks the grader made that no test noticed (G1 to G4), and the shift with no length (N1).
describe('pinning tests for breaks the suite missed', () => {
  it('runs an event due exactly at the end of a step in that step (G1)', () => {
    const sim = new Simulation({ seed: 1 });
    let ran = -1;
    sim.schedule(1, () => (ran = sim.time));
    sim.advanceTo(1);
    expect(ran).toBe(1);
    // And one due at the end of a later step, scheduled mid-run.
    sim.schedule(0.5, () => (ran = sim.time));
    sim.advanceTo(1.5);
    expect(ran).toBe(1.5);
  });

  it('divides a rate early in a run by the time so far, not the whole window (G2)', () => {
    const m = new Metrics();
    for (const t of [10, 20, 30, 40, 50, 60]) m.mark('x', t);
    // 6 events in the first 60 s: 360 an hour, not 6 in 600 s (36 an hour).
    expect(m.ratePerHour('x', 60, 600)).toBeCloseTo(360, 9);
    expect(m.ratePerHour('x', 600, 600)).toBeCloseTo(36, 9);
  });

  it('quotes a CSV cell with a line break in it (G2)', () => {
    expect(toCSV([{ a: 'x\ny', b: 'p\rq', c: 1 }])).toBe('a,b,c\n"x\ny","p\rq",1\n');
  });

  it('counts the spacing behind each load in the congestion of a conveyor (G3)', () => {
    const sim = new Simulation({ seed: 1 });
    const t = sim.track({ id: 't', path: Path.line(vec3(0, 0, 0), vec3(10, 0, 0)), spacing: 0.5, speed: 0 });
    t.place(sim.createLoad({ length: 0.6 }), 5);
    t.place(sim.createLoad({ length: 0.6 }), 2);
    const mon = monitor(sim, { every: 1 });
    sim.advanceTo(1);
    // (0.6 + 0.5) × 2 of 10 m, not 0.6 × 2.
    expect(mon.meanCongestion().get('t')).toBeCloseTo(0.22, 9);
  });

  it('clips segments to the period asked for when summing states (G3)', () => {
    const log = { resources: ['a'], from: 0, to: 10, segments: [{ resource: 'a', state: 'busy' as const, from: 0, to: 10 }] };
    const [s] = summarizeStates(log, 5, 10);
    expect(s!.time.busy).toBe(5);
    expect(s!.share.busy).toBe(1);
    expect(summarizeStates(log, 0, 4)[0]!.time.busy).toBe(4);
  });

  it('gives the same answer for two boxes either way round, tilted as well as turned (G4)', () => {
    // Dropping the second box's face axes from the separating-axis test makes it 4,844 of these pairs, and the
    // answer depends on the order; with boxes only turned (no pitch) the edge axes would cover for it.
    const r = new Rng(3);
    let n = 0;
    let differ = 0;
    for (let k = 0; k < 20000; k++) {
      const A = obbOf(box(r.range(0.1, 2), r.range(0.1, 2), r.range(0.1, 2)), { x: 0, y: 0, z: 0, yaw: r.range(-3, 3), pitch: r.range(-1, 1) });
      const B = obbOf(box(r.range(0.1, 2), r.range(0.05, 0.3), r.range(0.1, 2)), { x: r.range(-1.5, 1.5), y: r.range(-1.5, 1.5), z: r.range(-1.5, 1.5), yaw: r.range(-3, 3), pitch: r.range(-1, 1) });
      const ab = obbOverlap(A, B);
      if (ab) n++;
      if (ab !== obbOverlap(B, A)) differ++;
    }
    expect(differ).toBe(0);
    expect(n).toBe(4747);
  });

  it('keeps a near miss open until the two are 1.25 radii apart, so one pass counts once (G4)', () => {
    const sim = new Simulation({ seed: 1 });
    const person = { index: 0, state: 'idle', pos: { x: 0, y: 0, z: 0 } };
    const truck = { index: 0, pos: { x: 0.9, y: 0, z: 0 } };
    const crews = [{ id: 'c', members: [person] }] as unknown as Crew[];
    const fleets = [{ id: 'f', lanes: [], waypoints: [], vehicles: [truck] }] as never[];
    const mon = new ProximityMonitor(sim, { crews, fleets, radius: 1 });
    const at = (x: number) => {
      truck.pos.x = x;
      sim.advanceTo(sim.time + 0.02);
    };
    at(0.9);
    expect([mon.count, mon.openCount]).toEqual([1, 1]);
    // Just outside the radius, inside 1.25 × it: still the same near miss.
    at(1.1);
    at(0.9);
    expect([mon.count, mon.openCount]).toEqual([1, 1]);
    at(1.3);
    expect(mon.openCount).toBe(0);
    at(0.9);
    expect(mon.count).toBe(2);
  });

  it('rejects a shift that starts and ends at midnight, [86400, 0] (N1)', () => {
    expect(badShifts([[86400, 0]])).toMatch(/not the same time of day/);
    expect(badShifts([[0, 86400]])).toBeNull();
    expect(badShifts([[79200, 21600]])).toBeNull();
    const sim = new Simulation({ seed: 1 });
    expect(() => new Crew(sim, { id: 'c', home: vec3(0, 0, 0), shifts: [[86400, 0]] })).toThrow(/same time of day/);
    expect(() => new Crew(sim, { id: 'd', home: vec3(0, 0, 0), shifts: [[0, 86400]] })).not.toThrow();
    const crew = (shifts: number[][]) => validateScenario({ nodes: [{ type: 'crew', id: 'w', home: [0, 0, 0], size: 1, shifts }] }).map((i) => i.path);
    expect(crew([[86400, 0]])).toContain('nodes[0].shifts[0]');
    expect(crew([[0, 86400]])).not.toContain('nodes[0].shifts[0]');
  });
});
