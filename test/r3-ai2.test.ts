// AI round 3, part 2: the lockup rescue switches method when PIBT can't untangle
// a lockup (a corridor with dead-end spurs), and replays check themselves at the
// end of a run (the simulation's `end` event).
import { describe, expect, it } from 'vitest';
import { corridorScenario, variant } from '../bench/dispatch.js';
import { ReplayCursor, emptyLog, recordPolicy, replayPolicy } from '../src/ai/index.js';
import { type FleetPolicy, Simulation, fleetRandom } from '../src/core/index.js';
import { buildScenario, runScenario } from '../src/scenario/index.js';

describe('lockup rescue on a corridor with dead-end spurs', () => {
  // Seed 101: a loaded vehicle heads into the drop-off spur while an empty one
  // sits in it waiting to leave, and a third comes the other way along the
  // aisle. PIBT shuffled the three back and forth for good (3 loads/h over
  // 4 h); the second rescue now reserves with clear refuges instead.
  it('no seed stays locked up: the rule keeps delivering on the seeds that used to stop', () => {
    const s = variant(corridorScenario(), 'reserve');
    for (const seed of [101, 105, 109]) {
      const { sim } = runScenario(s, { seed });
      expect(sim.metrics.count('out.consumed') / 4).toBeGreaterThan(60);
      expect(sim.metrics.count('amr.deadlocks')).toBeLessThanOrEqual(4);
    }
  }, 120_000);

  // Seed 112: since a vehicle at a pickup or drop-off in a dead end moves first (round 10), PIBT untangles
  // seed 101 at the first try, so it no longer locks up a second time.
  it('the warning says which method untangles; a second lockup switches to reservation with clear refuges', () => {
    const spec = variant(corridorScenario(), 'reserve');
    const sim = new Simulation({ seed: 112, dt: 0.1 });
    const seen: string[] = [];
    sim.on('warning', ({ message }) => seen.push(message));
    buildScenario(sim, spec as never);
    sim.run(4 * 3600);
    const lockups = seen.filter((m) => m.includes('locked up'));
    expect(lockups[0]).toMatch(/untangling with PIBT for a while/);
    expect(lockups.some((m) => /untangling with reservation and clear refuges/.test(m))).toBe(true);
  }, 120_000);

  it('with PIBT traffic nothing changes: the rescue is for reserve traffic only', () => {
    const { sim } = runScenario(variant(corridorScenario(), 'pibt'), { seed: 101, duration: 3600 });
    expect(sim.warnings.some((m) => m.includes('clear refuges'))).toBe(false);
  }, 120_000);
});

describe('the end event and replays that check themselves', () => {
  it("sim.on('end') fires after each run(), not after advanceTo", () => {
    const sim = new Simulation({ seed: 1, dt: 0.5 });
    const ends: number[] = [];
    sim.on('end', ({ time }) => ends.push(time));
    sim.run(10);
    sim.advanceTo(20);
    sim.run(5);
    expect(ends).toEqual([10, 25]);
  });

  // A small fleet run whose dispatch decisions are recorded, then replayed.
  const fleetRun = (policy: FleetPolicy, secs: number, onWarn?: (m: string) => void) => {
    const spec = variant(corridorScenario(), 'reserve');
    const sim = new Simulation({ seed: 3, dt: 0.1 });
    if (onWarn) sim.on('warning', ({ message }) => onWarn(message));
    buildScenario(sim, spec as never, { policy: (kind) => (kind === 'fleet' ? policy : undefined) });
    sim.run(secs);
    return sim;
  };

  it('a replay that stops early warns by itself at the end of the run, once', () => {
    const log = emptyLog();
    const pol = fleetRandom;
    fleetRun(recordPolicy(pol, log), 1200);
    expect(log.records.length).toBeGreaterThan(20);
    const warnings: string[] = [];
    const cursor = new ReplayCursor(log);
    const sim = fleetRun(replayPolicy(log, pol, cursor), 600, (m) => warnings.push(m));
    const mine = warnings.filter((m) => m.startsWith('Replay'));
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatch(new RegExp(`Replay stopped early: the run ended at t=600\\.00 s with ${cursor.position} of ${log.records.length} recorded decisions replayed`));
    sim.run(10); // still short: no second warning from the same cursor
    expect(sim.warnings.filter((m) => m.startsWith('Replay'))).toHaveLength(1);
    expect(() => cursor.finish()).toThrow(/Replay stopped early/);
  }, 120_000);

  it('a whole replay is silent, and warnAtEnd: false turns the check off', () => {
    const log = emptyLog();
    const pol = fleetRandom;
    fleetRun(recordPolicy(pol, log), 900);
    const whole: string[] = [];
    fleetRun(replayPolicy(log, pol, new ReplayCursor(log)), 900, (m) => whole.push(m));
    expect(whole.filter((m) => m.startsWith('Replay'))).toEqual([]);
    const part: string[] = [];
    fleetRun(replayPolicy(log, pol, new ReplayCursor(log, { warnAtEnd: false })), 300, (m) => part.push(m));
    expect(part.filter((m) => m.startsWith('Replay'))).toEqual([]);
    expect(() => new ReplayCursor(log, { warnAtEnd: 'yes' as never })).toThrow(/warnAtEnd must be true or false/);
  }, 120_000);

  it('a run that passes recorded decisions without asking them is flagged at its end', () => {
    const log = emptyLog();
    log.records.push({ t: 0.1, owner: 'x', point: 'assign', obs: 'o', answer: null }, { t: 5, owner: 'x', point: 'assign', obs: 'o', answer: null });
    const cursor = new ReplayCursor(log);
    const sim = new Simulation({ seed: 1, dt: 0.1 });
    const msgs: string[] = [];
    sim.on('warning', ({ message }) => msgs.push(message));
    sim.at(0.1, () => cursor.next({ sim, owner: 'x', point: 'assign' } as never, 'o'));
    sim.run(30);
    expect(msgs).toEqual([expect.stringMatching(/^Replay: the run passed t=5\.00 s without asking recorded decision 1 \(x\.assign\); 1 of 2 recorded decisions replayed/)]);
  });
});
