// Third grading round, AI phases 0-3: learned-policy and agent option checks,
// replays that stop early, the language-model budget and reply parser, crew
// lanes and skills, overlays after a seek, the env server and reward spec,
// optimisation (NaN scores, duplicate names, duration cap), ShiftingBottleneck.
import { describe, expect, it } from 'vitest';
import { distributionCentreSpec } from '../examples/scenarios/distribution-centre.js';
import {
  CmaEs,
  type DecisionRequest,
  ReplayCursor,
  ScenarioEnv,
  applyVariables,
  crewAgents,
  decisionMarkers,
  emptyLog,
  evaluateBatch,
  fleetAgents,
  languageModelDecider,
  nearMissMarkers,
  parseDecision,
} from '../src/ai/index.js';
import { ShiftingBottleneck, Simulation, linearPolicy, makePolicy, mlpPolicy } from '../src/core/index.js';
import { validateScenario } from '../src/scenario/index.js';
import { distFresh } from './helpers/dist.js';

const mod = (m: string) => import(m) as Promise<any>;
const { spawnSync } = await mod('node:child_process');
const proc = (globalThis as any).process;
const node = proc.execPath as string;
const built = distFresh();

const queue = {
  version: 1,
  dt: 0.5,
  nodes: [
    { type: 'source', id: 'in', output: 'q', interval: { exp: 60 } },
    { type: 'track', id: 'q', path: { start: [0, 0.8, 0], segments: [{ straight: 30 }] }, speed: 1, exits: ['servers'] },
    { type: 'station', id: 'servers', position: [31, 0.8, 0], capacity: 3, processTime: { exp: 150 }, output: 'out' },
    { type: 'sink', id: 'out' },
  ],
  kpis: [{ name: 'Time in system', mean: 'out.timeInSystem' }],
};

const stationReq = (t = 0): DecisionRequest => ({ id: 1, t, owner: 'release', point: 'station', view: { line: { sku: 'a', order: 1, waited: 0 }, stations: [{ id: 's1', assigned: 0 }, { id: 's2', assigned: 1 }] } });

describe('learned policies: weights, scale and network size', () => {
  it('non-array weights or scale give the policy error, not "weights.every is not a function"', () => {
    for (const w of ['abcd', { length: 4 }, 4, null]) expect(() => linearPolicy('fleet', w as never)).toThrow(/fleet\.linear: weights needs 4 numbers/);
    expect(() => linearPolicy('fleet', [1, 0, 0, 0], 'abcd' as never)).toThrow(/fleet\.linear: scale needs 4 finite numbers/);
    expect(() => makePolicy('fleet', { name: 'fleet.linear', params: { weights: 'wxyz' } })).toThrow(/weights needs 4 numbers/);
    expect(() => linearPolicy('fleet', [1, 0, 0, 0], null as never)).not.toThrow();
  });

  it('a network over the size cap is refused at once, naming the limit', () => {
    const wide = { layers: [{ w: Array.from({ length: 300_000 }, () => [0, 0, 0, 0]), b: new Array(300_000).fill(0) }, { w: [new Array(300_000).fill(0)], b: [0] }] };
    expect(() => mlpPolicy('fleet', wide)).toThrow(/more than 1000000 weights \(layer 0\)/);
    const deep = { layers: Array.from({ length: 65 }, () => ({ w: [[1]], b: [0] })) };
    expect(() => mlpPolicy('release', deep)).toThrow(/65 layers; at most 64/);
    expect(() => mlpPolicy('release', { layers: [null] } as never)).toThrow(/layer 0: must be \{ w, b, act\? \}/);
    expect(() => mlpPolicy('release', { layers: [{ w: [[2]], b: [0] }] })).not.toThrow();
  });
});

describe('agents: options are checked', () => {
  it('null, wrong types and unknown keys give errors that name the option', () => {
    expect(() => fleetAgents(null as never)).toThrow(/fleetAgents: options must be an object \(got null\)/);
    expect(() => crewAgents(null as never)).toThrow(/crewAgents: options must be an object/);
    expect(() => fleetAgents({ attributes: 5 } as never)).toThrow(/fleetAgents: attributes must be a function \(got number\)/);
    expect(() => crewAgents({ policyFor: 'x' } as never)).toThrow(/crewAgents: policyFor must be a function/);
    expect(() => fleetAgents({ kind: 'robot' } as never)).toThrow(/kind must be one of person, forklift, amr, agv/);
    expect(() => fleetAgents({ policyfor: () => undefined } as never)).toThrow(/unknown option "policyfor"/);
    expect(() => fleetAgents()).not.toThrow();
  });

  it('attributes() must return an object of numbers, named by agent', () => {
    const spec = distributionCentreSpec();
    const sim = new Simulation({ seed: 1, dt: spec.dt });
    const fake = { id: 'f', kind: 'amr', sim, vehicles: [{ index: 0 }] } as never;
    expect(() => fleetAgents({ attributes: () => 5 as never }).agentsOf(fake)).toThrow(/f\/0: attributes\(\) must return an object of numbers \(got number\)/);
    expect(() => fleetAgents({ attributes: () => ({ skill: 'high' }) as never }).agentsOf(fake)).toThrow(/f\/0: attribute "skill" must be a number/);
    expect(fleetAgents({ attributes: () => ({ skill: 1.1 }) }).agentsOf(fake)[0]!.attrs).toEqual({ skill: 1.1 });
  });
});

describe('replay: a run that stops early', () => {
  it('cursor.finish() throws, naming how far the replay got and the next decision', () => {
    const log = emptyLog();
    for (let i = 0; i < 3; i++) log.records.push({ t: i * 10, owner: 'amr', point: 'assign', obs: 'x', answer: null });
    const c = new ReplayCursor(log);
    const sim = { time: 0 } as never;
    c.next({ sim, owner: 'amr', point: 'assign' } as never, 'x');
    expect(c.remaining).toBe(2);
    expect(() => c.finish()).toThrow(/Replay stopped early: 1 of 3 recorded decisions replayed; the next was amr\.assign at t=10\.00 s/);
    const whole = new ReplayCursor({ version: 1, records: [] });
    expect(whole.remaining).toBe(0);
    expect(() => whole.finish()).not.toThrow();
  });
});

describe('language-model adapter', () => {
  it('retries count against maxCalls and are not made past it', async () => {
    let made = 0;
    const llm = languageModelDecider({ model: { name: 'm', complete: () => { made++; throw new Error('down'); } }, maxCalls: 1, retries: 3 });
    expect(await llm.decide(stationReq())).toBeUndefined();
    expect(made).toBe(1);
    expect(llm.stats.calls).toBe(1);
  });

  it('retries count against maxCallsPerSimHour too', async () => {
    let made = 0;
    const llm = languageModelDecider({ model: { name: 'm', complete: () => { made++; throw new Error('down'); } }, maxCallsPerSimHour: 2, retries: 5 });
    await llm.decide(stationReq(10));
    await llm.decide(stationReq(20));
    expect(made).toBe(2);
    await llm.decide(stationReq(3700)); // the next simulated hour has its own budget
    expect(made).toBe(4);
    expect(llm.stats.calls).toBe(4);
  });

  it('retries within the budget still happen', async () => {
    let made = 0;
    const llm = languageModelDecider({ model: { name: 'm', complete: () => (++made < 3 ? Promise.reject(new Error('busy')) : '{"station": "s2"}') }, retries: 3 });
    expect(await llm.decide(stationReq())).toBe('s2');
    expect(llm.stats).toMatchObject({ calls: 3, errors: 2 });
  });

  it('the reply parser finds the first JSON object that is a valid answer', () => {
    const r = stationReq();
    expect(parseDecision(r, 'The schema is {"station": "<id>"}. I pick {"station": "s2"}.')).toBe('s2');
    expect(parseDecision(r, 'Thinking {about it}... {"station": "s1"} done {x}')).toBe('s1');
    expect(parseDecision(r, '```json\n{"station": "s2", "why": "fewer {totes} here"}\n```')).toBe('s2');
    expect(parseDecision(r, '{"reason": {"load": 3}, "station": "s1"}')).toBe('s1');
    expect(parseDecision(r, '{"station": "nope"} then {"wait": true}')).toBeNull();
    expect(parseDecision(r, '{"station": "nope"}')).toBe('invalid');
    expect(parseDecision(r, 'no json here')).toBe('invalid');
    expect(parseDecision(r, '[{"station": "s1"}]')).toBe('s1');
    expect(parseDecision(r, 'null')).toBe('invalid');
  });
});

describe('human factors: crew lanes and skills', () => {
  const crew = (extra: object) => ({
    version: 1,
    nodes: [
      { type: 'source', id: 'in', output: 'st', interval: 30 },
      { type: 'crew', id: 'c', home: [0, 0, 0], size: 2, ...extra },
      { type: 'station', id: 'st', position: [5, 0, 0], processTime: 10, crew: 'c', output: 'out' },
      { type: 'sink', id: 'out' },
    ],
  });
  it('a lane naming a waypoint "toString" (not one of its own) is a validation error, not a build crash', () => {
    const r = validateScenario(crew({ walkGraph: { waypoints: { a: [0, 0, 0] }, lanes: [['a', 'toString']] } }));
    expect(r.map((i) => i.path)).toContain('nodes[1].walkGraph.lanes[0]');
    expect(validateScenario(crew({ walkGraph: { waypoints: { a: [0, 0, 0], toString: [3, 0, 0] }, lanes: [['a', 'toString']] } }))).toEqual([]);
  });
  it('a crewSkill nobody in the crew has is a validation error, as the build would throw', () => {
    const bad = crew({ skills: [['pack'], ['pack']] });
    (bad.nodes[2] as Record<string, unknown>).crewSkill = 'weld';
    expect(validateScenario(bad).find((i) => i.path === 'nodes[2].crewSkill')?.message).toMatch(/"weld" is a skill nobody in crew "c" has/);
    const none = crew({});
    (none.nodes[2] as Record<string, unknown>).crewSkill = 'weld';
    expect(validateScenario(none).find((i) => i.path === 'nodes[2].crewSkill')?.message).toMatch(/lists no skills/);
    // Only the first `size` people exist: a skill on a third list nobody gets.
    const third = crew({ skills: [['pack'], ['pack'], ['weld']] });
    (third.nodes[2] as Record<string, unknown>).crewSkill = 'weld';
    expect(validateScenario(third).map((i) => i.path)).toContain('nodes[2].crewSkill');
    const ok = crew({ skills: [['pack'], ['weld']] });
    (ok.nodes[2] as Record<string, unknown>).crewSkill = 'weld';
    expect(validateScenario(ok)).toEqual([]);
  });
});

describe('view overlays after seeking back', () => {
  const fleet = { id: 'amr', vehicles: [{ index: 0, pos: { x: 0, y: 0, z: 0 } }, { index: 1, pos: { x: 5, y: 0, z: 0 } }] } as never;
  const log = emptyLog();
  log.records.push({ t: 90, owner: 'amr', point: 'assign', obs: '', answer: { pickup: 'p1', vehicle: 0 } });
  log.records.push({ t: 200, owner: 'amr', point: 'assign', obs: '', answer: { pickup: 'p2', vehicle: 0 } });
  log.records.push({ t: 210, owner: 'amr', point: 'assign', obs: '', answer: { pickup: 'p3', vehicle: 1 } });

  it('decision markers show only decisions up to now: no negative ages', () => {
    const at = (time: number) => decisionMarkers(fleet, log)({ time } as never).map((m) => m.text);
    expect(at(100)).toEqual(['→ p1 (10 s ago)']);
    expect(at(215)).toEqual(['→ p2 (15 s ago)', '→ p3 (5 s ago)']);
    expect(at(50)).toEqual([]);
    for (const t of [0, 95, 205, 230]) for (const s of at(t)) expect(s).not.toMatch(/\(-\d/);
  });

  it('decision markers honour within, height and color, and skip non-assign records and other fleets', () => {
    const l = emptyLog();
    l.records.push({ t: 10, owner: 'amr', point: 'assign', obs: '', answer: { pickup: 'p1', vehicle: 1 } });
    l.records.push({ t: 12, owner: 'other', point: 'assign', obs: '', answer: { pickup: 'pX', vehicle: 0 } });
    l.records.push({ t: 14, owner: 'amr', point: 'dropoff', obs: '', answer: 'd' });
    l.records.push({ t: 16, owner: 'amr', point: 'assign', obs: '', answer: null });
    const m = decisionMarkers(fleet, l, { within: 10, height: 1, color: 7 })({ time: 18 } as never);
    expect(m).toEqual([{ at: { x: 5, y: 1, z: 0 }, text: '→ p1 (8 s ago)', color: 7 }]);
    expect(decisionMarkers(fleet, l, { within: 5 })({ time: 18 } as never)).toEqual([]);
  });

  it('near-miss markers show none later than now', () => {
    const mon = { events: [{ t: 10, at: { x: 0, y: 0, z: 0 }, distance: 0.4, person: 'c/0', vehicle: 'amr/0' }, { t: 50, at: { x: 1, y: 0, z: 0 }, distance: 0.3, person: 'c/1', vehicle: 'amr/1' }] } as never;
    expect(nearMissMarkers(mon)({ time: 20 } as never).map((m) => m.text)).toEqual(['near miss 0.40 m · c/0 / amr/0']);
    expect(nearMissMarkers(mon)({ time: 5 } as never)).toEqual([]);
    expect(nearMissMarkers(mon)({ time: 55 } as never)).toHaveLength(2);
  });
});

describe('env: reward spec and caps', () => {
  const dc = () => distributionCentreSpec();
  it('a reward that is not finite numbers is refused when the env is made, never a NaN reward', () => {
    expect(() => new ScenarioEnv(dc(), { drive: ['forklifts'], reward: { counters: { 'ship.consumed': 'abc' as never } } })).toThrow(/reward\.counters\["ship\.consumed"\] must be a finite number \(got "abc"\)/);
    expect(() => new ScenarioEnv(dc(), { drive: ['forklifts'], reward: { perSecond: Number.NaN } })).toThrow(/reward\.perSecond must be a finite number/);
    expect(() => new ScenarioEnv(dc(), { drive: ['forklifts'], reward: { counters: [] as never } })).toThrow(/reward\.counters must be an object/);
    expect(() => new ScenarioEnv(dc(), { drive: ['forklifts'], reward: { count: {} } as never })).toThrow(/reward: unknown key "count"/);
    expect(() => new ScenarioEnv(dc(), { drive: ['forklifts'], reward: 5 as never })).toThrow(/reward must be/);
    const env = new ScenarioEnv(dc(), { drive: ['forklifts'], reward: { counters: { 'reject.consumed': 1 }, perSecond: -0.01 }, horizon: 60 });
    expect(Number.isFinite(env.reset(1).reward)).toBe(true);
  });

  it('maxChoices and horizon have caps with clear errors', () => {
    expect(() => new ScenarioEnv(dc(), { drive: ['forklifts'], maxChoices: 5e7 })).toThrow(/maxChoices must be a whole number ≥ 1 and at most 4096/);
    expect(() => new ScenarioEnv(dc(), { drive: ['forklifts'], horizon: 1e12 })).toThrow(/horizon must be a finite number of seconds > 0 and at most 2592000/);
    expect(new ScenarioEnv(dc(), { drive: ['forklifts'], maxChoices: 4096 }).maxChoices).toBe(4096);
  });

  it.skipIf(!built)('the env server answers null, numbers, lists and bad params with an error and keeps serving', () => {
    const env = new URL('../bin/openflow3d-env.mjs', import.meta.url).pathname;
    const lines = ['null', '5', '"create"', '[1,2]', '{"id":9,"method":"policies","params":null}', '{"id":10,"method":"policies","params":[1]}', '{"id":{"x":1},"method":"nope"}', '{"id":11,"method":"policies"}'];
    const r = spawnSync(node, [env], { input: `${lines.join('\n')}\n`, encoding: 'utf8', timeout: 30_000 });
    expect(r.status).toBe(0);
    expect(r.stderr).toBe('');
    const out = r.stdout.trim().split('\n').map((l: string) => JSON.parse(l));
    expect(out).toHaveLength(8);
    for (const o of out.slice(0, 4)) expect(o).toMatchObject({ id: null, error: { message: expect.stringMatching(/a request must be a JSON object/) } });
    expect(out[4].result.map((p: { name: string }) => p.name)).toContain('fleet.linear'); // null params mean none
    expect(out[5]).toMatchObject({ id: 10, error: { message: 'params must be an object' } });
    expect(out[6]).toMatchObject({ id: null, error: { message: 'Unknown method "nope"' } });
    expect(out[7]).toMatchObject({ id: 11 });
    expect(out[7].result.length).toBeGreaterThan(5);
  }, 60_000);

  it.skipIf(!built)('the env server refuses an evaluate longer than 30 days and a bad reward, by request', () => {
    const env = new URL('../bin/openflow3d-env.mjs', import.meta.url).pathname;
    const lines = [
      JSON.stringify({ id: 1, method: 'evaluate', params: { scenario: queue, candidates: [[]], duration: 1e9 } }),
      JSON.stringify({ id: 2, method: 'create', params: { scenario: distributionCentreSpec(), drive: ['forklifts'], reward: { counters: { 'ship.consumed': 'abc' } } } }),
      JSON.stringify({ id: 3, method: 'create', params: { scenario: distributionCentreSpec(), drive: ['forklifts'], maxChoices: 5e7 } }),
    ];
    const r = spawnSync(node, [env], { input: `${lines.join('\n')}\n`, encoding: 'utf8', timeout: 30_000 });
    const out = r.stdout.trim().split('\n').map((l: string) => JSON.parse(l));
    expect(out[0].error.message).toMatch(/duration must be a number of seconds > 0 and at most 2592000/);
    expect(out[1].error.message).toMatch(/reward\.counters\["ship\.consumed"\] must be a finite number/);
    expect(out[2].error.message).toMatch(/maxChoices must be a whole number ≥ 1 and at most 4096/);
  }, 60_000);
});

describe('optimisation', () => {
  const vars = [{ name: 'servers', path: 'nodes[id=servers].capacity', type: 'int' as const, min: 1, max: 8 }];

  it('a NaN score never poisons CmaEs.best: it ranks last', () => {
    const es = new CmaEs(vars, { seed: 1 });
    const first = es.ask();
    es.tell(first.map((_, i) => (i === 0 ? Number.NaN : 10 + i)));
    expect(es.best!.score).toBe(11);
    for (let g = 0; g < 5; g++) {
      const c = es.ask();
      es.tell(c.map((x) => (x[0]! % 2 ? Number.NaN : 20 - x[0]!)));
    }
    expect(Number.isNaN(es.best!.score)).toBe(false);
    expect(es.best!.score).toBeLessThanOrEqual(11);
  });

  it('all-NaN generations leave best unset rather than NaN; a non-number score throws', () => {
    const es = new CmaEs(vars, { seed: 1 });
    es.tell(es.ask().map(() => Number.NaN));
    expect(es.best).toBeNull();
    const c = es.ask();
    expect(() => es.tell(c.map(() => 'x' as never))).toThrow(/CmaEs: tell: score 0 is string, not a number/);
  });

  it('duplicate variable names are refused', () => {
    const dup = [vars[0]!, { ...vars[0]!, path: 'nodes[id=servers].processTime.exp' }];
    expect(() => applyVariables(queue, dup, [2, 3])).toThrow(/variables\[1\]: the name "servers" is already used by variables\[0\]/);
    expect(() => new CmaEs(dup)).toThrow(/already used/);
  });

  it('evaluateBatch refuses a duration over 30 days (it would hang) and accepts null as "the scenario\'s"', () => {
    expect(() => evaluateBatch(queue, [], [[]], { duration: 1e9 })).toThrow(/duration must be a number of seconds > 0 and at most 2592000/);
    expect(() => evaluateBatch(queue, [], [[]], { duration: 0 })).toThrow(/duration must be/);
    expect(evaluateBatch(queue, [], [[]], { duration: null as never, seeds: [1] })[0]!.perSeed).toHaveLength(1);
  });
});

describe('statistics: ShiftingBottleneck interval', () => {
  it('an interval shorter than the time step is refused', () => {
    const sim = new Simulation({ seed: 1, dt: 0.5 });
    expect(() => new ShiftingBottleneck(sim, { interval: 1e-9 })).toThrow(/interval \(1e-9 s\) must be at least the time step \(dt = 0.5 s\)/);
    expect(() => new ShiftingBottleneck(sim, { interval: 0.5 })).not.toThrow();
  });
});
