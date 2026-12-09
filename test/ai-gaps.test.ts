// Gaps in the AI layer found by grading: recording storage decisions, malformed
// driver answers, language-model errors and sharing, agents, learned scoring,
// optimisation guards, nearestLoad on split graphs, env invalid actions, people.
import { describe, expect, it } from 'vitest';
import { runYielding } from './helpers/yielding.js';
import { distributionCentreSpec } from '../examples/scenarios/distribution-centre.js';
import { goodsToPersonSpec } from '../examples/scenarios/goods-to-person.js';
import {
  DecisionDriver,
  ReplayCursor,
  ScenarioEnv,
  crewAgents,
  emptyLog,
  evaluateBatch,
  fleetAgents,
  languageModelDecider,
  modelDecider,
  optimize,
  recordPolicy,
  replayPolicy,
  runDecisions,
  runDecisionsSync,
  surrogateSearch,
  type DecisionRequest,
} from '../src/ai/index.js';
import { type FleetPolicy, Simulation, type StoragePolicy, fleetNearestLoad, linearPolicy, makePolicy, mlpPolicy } from '../src/core/index.js';
import { buildScenario, validateScenario } from '../src/scenario/index.js';

/** A goods-to-person run's measurements (yielding to the test worker as it runs: seconds under load). */
async function runG2P(policy: object | undefined, secs = 1800): Promise<string> {
  const spec = structuredClone(goodsToPersonSpec());
  const sim = new Simulation({ seed: 1, dt: spec.dt });
  const b = buildScenario(sim, spec, { policy: (kind) => (kind === 'storage' ? policy : undefined) });
  await runYielding(sim, secs);
  return JSON.stringify([b.kpis.map((k) => [k.name, k.value(sim)]), sim.metrics.snapshot()]);
}

function drivenDC(): { sim: Simulation; drv: DecisionDriver } {
  const spec = distributionCentreSpec();
  const sim = new Simulation({ seed: 1, dt: spec.dt });
  const drv = new DecisionDriver(sim);
  buildScenario(sim, spec, { policy: (_k, id) => (id === 'forklifts' ? drv.fleet() : undefined) });
  return { sim, drv };
}

describe('recordPolicy and storage', () => {
  it('records lift and shuttle decisions, decides exactly like the policy, and replays', async () => {
    const ob = makePolicy<StoragePolicy>('storage', 'storage.outboundFirst');
    const direct = await runG2P(ob);
    expect(direct).not.toBe(await runG2P(undefined)); // the policy matters here
    const log = emptyLog();
    const rec = recordPolicy(ob, log);
    expect(Object.keys(rec)).toEqual(expect.arrayContaining(['lift', 'shuttle', 'store', 'retrieve']));
    expect(await runG2P(rec)).toBe(direct);
    const points = new Set(log.records.map((r) => r.point));
    expect(points.has('lift') && points.has('shuttle')).toBe(true);
    const cursor = new ReplayCursor(JSON.parse(JSON.stringify(log)));
    expect(await runG2P(replayPolicy(cursor.log, ob, cursor))).toBe(direct);
    expect(cursor.done).toBe(true);
  }, 120_000);

  it('passes members that are not decisions through', () => {
    const p = { name: 'mine', weight: 3, assign: () => undefined } as FleetPolicy & { name: string; weight: number };
    const r = recordPolicy(p, emptyLog());
    expect(r.name).toBe('mine');
    expect(r.weight).toBe(3);
  });
});

describe('DecisionDriver answers', () => {
  it('throws on a malformed answer, naming the decision, instead of asking again forever', () => {
    const { drv } = drivenDC();
    let asks = 0;
    expect(() => runDecisionsSync(drv, () => (asks++, 42 as never), 600)).toThrow(/Decision \d+ \(forklifts assign at t=.*malformed answer 42/);
    expect(asks).toBe(1);
  }, 60_000);

  it('throws on a pickup that is not offered, and accepts null and undefined', () => {
    const { drv } = drivenDC();
    const [r] = drv.advance(600);
    expect(r).toBeDefined();
    expect(() => drv.answer(r!.id, { pickup: 'nowhere', vehicle: 0 })).toThrow(/pickup "nowhere" is not one of/);
    expect(() => drv.answer(r!.id, { pickup: (r!.view as { pickups: { id: string }[] }).pickups[0]!.id, vehicle: 999 })).toThrow(/vehicle 999/);
    drv.answer(r!.id, null);
    const { drv: d2 } = drivenDC();
    expect(() => runDecisionsSync(d2, () => undefined, 300)).not.toThrow();
  }, 60_000);
});

describe('languageModelDecider', () => {
  const firstChoice = (p: string) => {
    const m = /"id":"([^"]+)"/.exec(p);
    const v = /"index":(\d+)/.exec(p);
    return `{"pickup":"${m?.[1]}","vehicle":${v?.[1]}}`;
  };

  it('counts provider errors and falls back instead of rejecting the run', async () => {
    const { drv } = drivenDC();
    let n = 0;
    const dec = languageModelDecider({
      model: {
        name: 'm',
        complete: () => {
          if (++n === 3) throw new Error('provider 503');
          return '{"wait": true}';
        },
      },
    });
    await runDecisions(drv, dec.decide, 600);
    expect(dec.stats.errors).toBe(1);
    expect(dec.stats.fallbacks).toBeGreaterThanOrEqual(1);
    expect(Object.values(dec.cache)).not.toContain(undefined);
  }, 60_000);

  it('retries a failed call', async () => {
    const { drv } = drivenDC();
    let n = 0;
    const dec = languageModelDecider({
      retries: 2,
      model: {
        name: 'm',
        complete: async (p) => {
          if (++n <= 2) throw new Error('flaky');
          return firstChoice(p);
        },
      },
    });
    await runDecisions(drv, dec.decide, 600);
    expect(dec.stats.calls).toBeGreaterThan(2);
    expect(dec.stats.errors).toBe(2);
    expect(dec.stats.fallbacks).toBe(0);
  }, 60_000);

  it('shares cache entries by shareKey and rounds time with timeBucket', async () => {
    const plain = languageModelDecider({ model: { name: 'm', complete: firstChoice } });
    await runDecisions(drivenDC().drv, plain.decide, 900);
    const shared = languageModelDecider({ model: { name: 'm', complete: firstChoice }, shareKey: (req: DecisionRequest) => `${req.owner}:${(req.view as { pickups: { id: string }[] }).pickups.map((p) => p.id).join(',')}` });
    await runDecisions(drivenDC().drv, shared.decide, 900);
    expect(shared.stats.calls).toBeLessThan(plain.stats.calls);
    expect(shared.stats.cacheHits).toBeGreaterThan(0);
    // A rounded time makes the prompts of nearby decisions the same where the rest is.
    const req = { id: 1, t: 61.3, owner: 'f', point: 'station', view: { line: { sku: 'a', order: 1, waited: 0 }, stations: [{ id: 's', assigned: 0 }] } } as DecisionRequest;
    const seen: string[] = [];
    const bucketed = languageModelDecider({ timeBucket: 60, model: { name: 'm', complete: (p) => (seen.push(p), '{"station":"s"}') } });
    await bucketed.decide(req);
    await bucketed.decide({ ...req, id: 2, t: 75 });
    expect(bucketed.stats.calls).toBe(1);
    expect(seen[0]).toContain('about 60 s');
    expect(() => languageModelDecider({ model: { name: 'm', complete: () => '' }, timeBucket: 0 })).toThrow(/timeBucket/);
  }, 120_000);
});

describe('agents', () => {
  const crewObs = () => {
    const crew = { id: 'c', sim: new Simulation(), members: [{ index: 0, pos: { x: 0, y: 0, z: 0 } }, { index: 1, pos: { x: 1, y: 0, z: 0 } }], distance: () => 1 };
    return { crew, task: { at: { x: 0, y: 0, z: 0 } }, free: crew.members } as never;
  };

  it('crew agents skip NaN and infinite proposals', () => {
    for (const bad of [NaN, Infinity]) {
      const ca = crewAgents({ policyFor: (a) => (a.index === 0 ? { propose: () => bad } : undefined) });
      expect(ca.choosePerson!(crewObs(), {} as never)).toBe(1);
    }
  });

  it('fleet and crew agents refuse to serve a second fleet or crew', () => {
    const ca = crewAgents();
    ca.choosePerson!(crewObs(), {} as never);
    const other = crewObs() as { crew: { id: string } };
    other.crew.id = 'other';
    expect(() => ca.choosePerson!(other as never, {} as never)).toThrow(/belong to crew "c"/);
    const fa = fleetAgents();
    const fleet = (id: string) => ({ id, kind: 'amr', sim: new Simulation(), vehicles: [{ index: 0 }] }) as never;
    fa.agentsOf(fleet('a'));
    expect(() => fa.agentsOf(fleet('b'))).toThrow(/belong to fleet "a"/);
  });
});

describe('scored choices', () => {
  const req = { id: 1, t: 0, owner: 'x', point: 'station', view: { line: { sku: 'a', order: 1, waited: 0 }, stations: [{ id: 'a', assigned: 0 }, { id: 'b', assigned: 1 }] } } as DecisionRequest;

  it('modelDecider checks the score count and treats NaN as -Infinity', async () => {
    await expect(modelDecider({ score: () => [1] })(req)).rejects.toThrow(/1 scores for 2 choices/);
    expect(await modelDecider({ score: () => [NaN, 5] })(req)).toBe('b');
    expect(await modelDecider({ score: () => [NaN, NaN] })(req)).toBe('a');
  });

  it('learned policies treat NaN as -Infinity and need a finite scale', () => {
    expect(() => linearPolicy('fleet', [1, 0, 0, 0], [NaN, 1, 1, 1])).toThrow(/finite/);
    expect(() => mlpPolicy('release', { layers: [{ w: [[1]], b: [0] }] }, [Infinity])).toThrow(/finite/);
    // A NaN feature gives a NaN score; it must lose to any real score.
    const p = linearPolicy('release', [-1]) as { station: (o: never, c: never) => unknown };
    const obs = { release: { id: 'r' }, line: { sku: 'a', order: 1, createdAt: 0 }, stations: [{ station: { id: 'a' }, assigned: NaN }, { station: { id: 'b' }, assigned: 3 }] };
    expect(p.station(obs as never, { sim: { time: 0 } } as never)).toBe('b');
  });
});

describe('optimisation guards', () => {
  const DC = distributionCentreSpec();
  const vars = [{ name: 'v', path: 'nodes[id=forklifts].vehicles', type: 'int' as const, min: 1, max: 6 }];

  it('evaluateBatch needs seeds; optimize needs seeds', () => {
    expect(() => evaluateBatch(DC, vars, [[2]], { seeds: [], duration: 60 })).toThrow(/at least one seed/);
    expect(() => optimize(DC, vars, { seeds: [], duration: 60 })).toThrow(/at least one seed/);
  });

  it('surrogateSearch: clear error for a budget below two candidates, and a single-choice space works', () => {
    expect(() => surrogateSearch(DC, vars, { budget: 2, seeds: [1, 2, 3], duration: 60 })).toThrow(/budget of 2 runs can't cover 2 starting candidates × 3 seeds/);
    const r = surrogateSearch(DC, [{ name: 'c', path: 'nodes[id=forklifts].vehicles', type: 'choice', choices: [2] }], { budget: 10, seeds: [1], duration: 60 });
    expect(r.best.values).toEqual({ c: 2 });
    expect(r.history.length).toBe(1);
  }, 60_000);
});

describe('fleet.nearestLoad', () => {
  it('passes over a free vehicle that cannot reach any pickup', () => {
    const fleet = { distanceTo: (v: number) => (v === 0 ? Infinity : 5) };
    const obs = { fleet, pickups: [{ id: 'p', waypoint: 'w' }], vehicles: [{ index: 0 }, { index: 1 }] };
    expect(fleetNearestLoad.assign!(obs as never, {} as never)).toEqual({ pickup: 'p', vehicle: 1 });
    const none = { ...obs, fleet: { distanceTo: () => Infinity } };
    expect(fleetNearestLoad.assign!(none as never, {} as never)).toBeNull();
  });
});

describe('ScenarioEnv invalidAction', () => {
  it("'first' (default) takes the first choice; 'error' throws naming the decision", () => {
    const a = new ScenarioEnv(distributionCentreSpec(), { drive: ['forklifts'], horizon: 600 });
    const s = a.reset(1);
    const d = s.decisions[0]!;
    expect(() => a.step({ [d.id]: 99 })).not.toThrow();
    const b = new ScenarioEnv(distributionCentreSpec(), { drive: ['forklifts'], horizon: 600, invalidAction: 'error' });
    const s2 = b.reset(1);
    expect(() => b.step({ [s2.decisions[0]!.id]: 99 })).toThrow(/Decision \d+ \(forklifts assign .*action 99 is not a valid choice/);
    expect(() => new ScenarioEnv(distributionCentreSpec(), { drive: ['forklifts'], invalidAction: 'x' as never })).toThrow(/invalidAction/);
  }, 60_000);
});

describe('people', () => {
  const withCrew = (crew: object) => ({ ...distributionCentreSpec(), nodes: [...(distributionCentreSpec().nodes as object[]), { type: 'crew', id: 'walkers', home: [0, 0, 0], size: 1, ...crew }] });

  it('rejects a shift with no length', () => {
    const issues = validateScenario(withCrew({ shifts: [[3600, 3600]] }));
    expect(issues.map((i) => i.path)).toContain('nodes[' + (distributionCentreSpec().nodes as object[]).length + '].shifts[0]');
    expect(validateScenario(withCrew({ shifts: [[0, 86400]] }))).toEqual([]);
  });

  it('warns about a walk graph in unconnected parts', () => {
    const waypoints = { a: [0, 0, 0], b: [5, 0, 0], c: [20, 0, 0], d: [25, 0, 0] };
    const split = buildScenario(new Simulation({ seed: 1 }), withCrew({ walkGraph: { waypoints, lanes: [['a', 'b'], ['c', 'd']] } }));
    expect(split.warnings).toHaveLength(1);
    expect(split.warnings[0]).toMatch(/walkers: the walk graph is in 2 unconnected parts/);
    const joined = buildScenario(new Simulation({ seed: 1 }), withCrew({ walkGraph: { waypoints, lanes: [['a', 'b'], ['b', 'c'], ['c', 'd']] } }));
    expect(joined.warnings).toEqual([]);
  });
});

describe('DecisionDriver reaskAfter', () => {
  const waitingRun = (reaskAfter?: number) => {
    const spec = distributionCentreSpec();
    const sim = new Simulation({ seed: 1, dt: spec.dt });
    const drv = new DecisionDriver(sim, reaskAfter === undefined ? {} : { reaskAfter });
    buildScenario(sim, spec, { policy: (_k, id) => (id === 'forklifts' ? drv.fleet() : undefined) });
    const asked: number[] = [];
    runDecisionsSync(drv, (r) => (asked.push(r.t), null), 600);
    return asked;
  };

  it('asks a waiting decision again only after reaskAfter seconds; default unchanged', () => {
    const every = waitingRun();
    expect(waitingRun(0)).toEqual(every);
    const spaced = waitingRun(30);
    expect(spaced.length).toBeGreaterThan(1);
    expect(spaced.length * 10).toBeLessThan(every.length);
    for (let i = 1; i < spaced.length; i++) expect(spaced[i]! - spaced[i - 1]!).toBeGreaterThanOrEqual(30 - 1e-9);
    expect(() => new DecisionDriver(new Simulation(), { reaskAfter: -1 })).toThrow(/reaskAfter/);
  }, 60_000);

  it('still applies real answers at once', () => {
    const spec = distributionCentreSpec();
    const run = (reaskAfter: number) => {
      const sim = new Simulation({ seed: 1, dt: spec.dt });
      const drv = new DecisionDriver(sim, { reaskAfter });
      buildScenario(sim, spec, { policy: (_k, id) => (id === 'forklifts' ? drv.fleet() : undefined) });
      runDecisionsSync(drv, () => undefined, 900);
      return JSON.stringify(sim.metrics.snapshot());
    };
    expect(run(60)).toBe(run(0));
  }, 60_000);
});
