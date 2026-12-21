// Grading round 11, AI layer: equipment refuses each kind of bad policy answer
// with a message (a removed check is caught), the recorder keeps a copy of each
// answer, the digest names loads, decision markers show the latest decision, an
// out-of-range env action takes the first choice, and the nits (outranks,
// agent attributes, a surrogate that predicts NaN).
import { describe, expect, it } from 'vitest';
import { distributionCentreSpec } from '../examples/scenarios/distribution-centre.js';
import { ScenarioEnv, decisionMarkers, emptyLog, fleetAgents, observationDigest, recordPolicy, replayPolicy, surrogateSearch } from '../src/ai/index.js';
import { Crew, Fleet, type FleetPolicy, Load, Simulation, Sink, Source, fleetNearestIdle } from '../src/core/index.js';
import { vec3 } from '../src/core/math.js';

/** Two vehicles, two pickups and two drop-offs on a square loop (or a line), loads arriving at both pickups. */
function fleetRun(policy: FleetPolicy, secs = 120, line = false): { sim: Simulation; fleet: Fleet } {
  const sim = new Simulation({ seed: 1, dt: 0.1 });
  const fleet = new Fleet(sim, {
    id: 'amr',
    vehicles: 2,
    speed: 1,
    handlingTime: 1,
    waypoints: { a: vec3(0, 0, 0), b: vec3(10, 0, 0), c: vec3(10, 0, 10), d: vec3(0, 0, 10) },
    // A line (no passing place) makes vehicles meet head on, so outranks is asked.
    lanes: line ? [['a', 'b'], ['b', 'c'], ['c', 'd']] : [['a', 'b'], ['b', 'c'], ['c', 'd'], ['d', 'a']],
    homes: ['a', 'b'],
    policy,
  });
  const out = new Sink(sim, { id: 'out' });
  const p1 = fleet.addPickup({ id: 'p1', at: 'c' });
  const p2 = fleet.addPickup({ id: 'p2', at: 'd' });
  fleet.addDropoff({ id: 'd1', at: 'a', output: out });
  fleet.addDropoff({ id: 'd2', at: 'b', output: out });
  new Source(sim, { id: 's1', output: p1, interval: 7 });
  new Source(sim, { id: 's2', output: p2, interval: 11 });
  sim.run(secs);
  return { sim, fleet };
}

/** One person, four tasks waiting. */
function crewRun(policy: object): Simulation {
  const sim = new Simulation({ seed: 1 });
  const crew = new Crew(sim, { id: 'c', home: vec3(0, 0, 0), size: 1, policy });
  for (let i = 0; i < 4; i++) sim.schedule(i, () => crew.request({ at: vec3(i * 3, 0, 0), work: 5 }));
  sim.run(200);
  return sim;
}

describe('equipment refuses a bad policy answer, naming it', () => {
  it('fleet assign: an unknown pickup, a vehicle that is not free, or a non-answer', () => {
    for (const bad of [{ pickup: 'zz', vehicle: 0 }, { pickup: 'p1', vehicle: 5 }, { pickup: 'p1', vehicle: 0.5 }, 5]) {
      expect(() => fleetRun({ assign: () => bad as never }), JSON.stringify(bad)).toThrow(/amr: policy assigned vehicle .* which isn't a free vehicle and a pickup with an unclaimed load/);
    }
    // A good answer runs.
    expect(() => fleetRun({ assign: (o) => ({ pickup: o.pickups[0]!.id, vehicle: o.vehicles[0]!.index }) })).not.toThrow();
  });

  it('fleet outranks: a non-boolean answer is an error, not taken as truthy', () => {
    const blocking = { assign: (o: { pickups: { id: string }[]; vehicles: { index: number }[] }) => ({ pickup: o.pickups[0]!.id, vehicle: o.vehicles[0]!.index }) };
    let asked = 0;
    // The run must reach a standoff for outranks to be asked: count it, so the test can't pass vacuously.
    fleetRun({ ...blocking, outranks: () => (asked++, undefined) } as never, 600, true);
    expect(asked).toBeGreaterThan(0);
    expect(() => fleetRun({ ...blocking, outranks: () => 'no' } as never, 600, true)).toThrow(/amr: policy outranks must return true, false or undefined \(got "no"\)/);
    expect(() => fleetRun({ ...blocking, outranks: () => 1 } as never, 600, true)).toThrow(/got 1\)/);
  });

  it('crew chooseTask: out of range, fractional, boolean or a string is an error naming the answer', () => {
    for (const [bad, shown] of [[7, '7'], [-1, '-1'], [0.5, '0.5'], [true, 'true'], ['0', '"0"'], [Number.NaN, 'null']] as const) {
      expect(() => crewRun({ chooseTask: ({ waiting }: { waiting: unknown[] }) => (waiting.length ? bad : null) }), String(bad)).toThrow(
        new RegExp(`^c: policy chose waiting task ${shown.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} of \\d+ \\(give a whole number from 0, or null\\)$`),
      );
    }
    expect(() => crewRun({ chooseTask: ({ waiting }: { waiting: unknown[] }) => (waiting.length ? waiting.length - 1 : null) })).not.toThrow();
  });
});

describe('recordPolicy keeps each answer as it was given', () => {
  it('a policy that reuses one result object records every decision, and the log replays', () => {
    const shared = { pickup: '', vehicle: 0 };
    const reuse: FleetPolicy = {
      assign(o, c) {
        const a = fleetNearestIdle.assign!(o, c);
        if (!a) return a;
        shared.pickup = a.pickup;
        shared.vehicle = a.vehicle;
        return shared;
      },
    };
    const log = emptyLog();
    const live = fleetRun(recordPolicy(reuse, log), 300);
    const answers = log.records.map((r) => JSON.stringify(r.answer));
    expect(log.records.length).toBeGreaterThan(5);
    expect(new Set(answers).size).toBeGreaterThan(1);
    // The replay answers from the log and sees the same run.
    const again = fleetRun(replayPolicy<FleetPolicy>(JSON.parse(JSON.stringify(log)), ['assign']), 300);
    expect(again.sim.metrics.snapshot()).toEqual(live.sim.metrics.snapshot());
  });
});

describe('observationDigest', () => {
  it('names loads by id: two observations that differ only in which load differ', () => {
    const a = new Load(1, 0);
    const b = new Load(2, 0);
    expect(observationDigest({ load: a })).not.toBe(observationDigest({ load: b }));
    expect(observationDigest({ load: a })).toBe(observationDigest({ load: new Load(1, 0) }));
  });
});

describe('decisionMarkers', () => {
  it('shows the latest decision for a vehicle in the window, not the oldest', () => {
    const { sim, fleet } = fleetRun({}, 20);
    const log = emptyLog();
    log.records.push({ t: 5, owner: 'amr', point: 'assign', obs: '', answer: { pickup: 'p2', vehicle: 0 } });
    log.records.push({ t: 15, owner: 'amr', point: 'assign', obs: '', answer: { pickup: 'p1', vehicle: 0 } });
    const texts = decisionMarkers(fleet, log)(sim).map((m) => m.text);
    expect(texts).toEqual(['→ p1 (5 s ago)']);
  });
});

describe('ScenarioEnv invalidAction "first"', () => {
  it('an out-of-range action takes the first choice, not another one', () => {
    /** Answer the first decision with `first`, then always choice 0, and return the episode. */
    const episode = (first: number) => {
      const env = new ScenarioEnv(distributionCentreSpec(), { drive: ['forklifts'], horizon: 600 });
      let s = env.reset(1);
      const d = s.decisions.find((x) => x.choices.length > 1)!;
      expect(d).toBeDefined();
      const trace: unknown[] = [];
      s = env.step({ [d.id]: first === -1 ? d.choices.length - 1 : first });
      while (!s.truncated && !s.terminated) {
        trace.push([s.t, s.decisions.map((x) => [x.owner, x.choices])]);
        s = env.step(Object.fromEntries(s.decisions.map((x) => [x.id, 0])));
      }
      return JSON.stringify([trace, env.kpis()]);
    };
    const first = episode(0);
    // The test has power: taking the last choice gives another episode.
    expect(episode(-1)).not.toBe(first);
    expect(episode(99)).toBe(first);
  }, 60_000);
});

describe('nits', () => {
  it('agent attributes must be finite numbers', () => {
    const fake = { id: 'f', kind: 'amr', sim: new Simulation({ seed: 1 }), vehicles: [{ index: 0 }] } as never;
    expect(() => fleetAgents({ attributes: () => ({ skill: Number.NaN }) }).agentsOf(fake)).toThrow(/f\/0: attribute "skill" must be a number \(got NaN\)/);
    expect(() => fleetAgents({ attributes: () => ({ skill: Infinity }) }).agentsOf(fake)).toThrow(/got Infinity/);
  });

  it('surrogateSearch: a custom surrogate that predicts NaN is an error, not a silent early stop', () => {
    const spec = {
      version: 1,
      dt: 0.5,
      nodes: [
        { type: 'source', id: 'in', output: 'servers', interval: { exp: 60 } },
        { type: 'station', id: 'servers', position: [0, 0, 0], capacity: 3, processTime: { exp: 150 }, output: 'out' },
        { type: 'sink', id: 'out' },
      ],
      kpis: [{ name: 'Time in system', mean: 'out.timeInSystem' }],
    };
    const variables = [{ name: 'servers', path: 'nodes[id=servers].capacity', type: 'int' as const, min: 1, max: 8 }];
    const opts = { seeds: [1], duration: 600, objective: 'Time in system', budget: 12, initial: 3 };
    expect(() => surrogateSearch(spec, variables, { ...opts, fit: () => ({ predict: () => ({ mean: Number.NaN, sd: 1 }) }) })).toThrow(
      /surrogateSearch: the surrogate's predict returned \{"mean":"NaN","sd":"1"\}; it must return a finite mean and a finite sd of 0 or more/,
    );
  }, 60_000);
});
