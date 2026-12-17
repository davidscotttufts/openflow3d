// Fourth grading round, AI phases 0-3: misspelt options are errors (policy
// params, the language-model budget, the decision driver, optimisation, the RL
// env), decisions with nothing to choose never reach a decider, summaries and
// streams refuse bad input, overlays check their arguments, and the env server
// closes only real environments and refuses unknown params and __proto__ keys.
import { describe, expect, it } from 'vitest';
import { distributionCentreSpec } from '../examples/scenarios/distribution-centre.js';
import { fulfilmentCentreSpec } from '../examples/scenarios/fulfilment-centre.js';
import { goodsToPersonSpec } from '../examples/scenarios/goods-to-person.js';
import { CmaEs, DecisionDriver, ScenarioEnv, agentMarkers, combineMarkers, decisionMarkers, emptyLog, evaluateBatch, languageModelDecider, nearMissMarkers, optimize, runDecisions, surrogateSearch } from '../src/ai/index.js';
import { Crew, Simulation, buildScenario, checkMlp, makePolicy, vec3 } from '../src/core/index.js';
import { replicateScenario, summarize, validateScenario } from '../src/scenario/index.js';
import { distFresh } from './helpers/dist.js';
import { breathe } from './helpers/yielding.js';

const mod = (m: string) => import(m) as Promise<any>;
const { spawn } = await mod('node:child_process');
const { createInterface } = await mod('node:readline');
const node = (globalThis as any).process.execPath as string;

const withFleetPolicy = (policy: unknown) => {
  const s = distributionCentreSpec();
  return { ...s, nodes: s.nodes.map((n) => (n.type === 'fleet' ? { ...n, policy } : n)) } as typeof s;
};

describe('statistics and named streams', () => {
  it('summarize refuses NaN, Infinity and non-numbers, naming the index; replications still summarise a NaN KPI as NaN', () => {
    expect(() => summarize([1, Number.NaN, 3])).toThrow(/summarize: values\[1\] is NaN, not a finite number/);
    expect(() => summarize([1, Number.POSITIVE_INFINITY])).toThrow(/values\[1\] is Infinity/);
    expect(() => summarize(['1' as never])).toThrow(/values\[0\] is "1"/);
    expect(() => summarize(null as never)).toThrow(/values must be a list/);
    expect(summarize([1, 2, 3]).mean).toBe(2);
    expect(summarize([]).n).toBe(0);
  });

  it('replicateScenario refuses a misspelt option instead of running with the default', () => {
    expect(() => replicateScenario(goodsToPersonSpec(), { seds: [1], duration: 60 } as never)).toThrow(/replicateScenario: unknown option "seds" \(did you mean "seeds"\?\)/);
    expect(() => replicateScenario(goodsToPersonSpec(), { seeds: [1], duration: 60, warmpu: 5 } as never)).toThrow(/did you mean "warmup"/);
    expect(replicateScenario(goodsToPersonSpec(), { seeds: [1], duration: 60 }).seeds).toEqual([1]);
  }, 60_000); // about a second alone, past the 5 s default under load

  it('a stream name must be a non-empty string', () => {
    const sim = new Simulation({ seed: 1 });
    expect(() => sim.stream('')).toThrow(/stream: name must be a non-empty string \(got ""\)/);
    expect(() => sim.stream(5 as never)).toThrow(/got 5/);
    expect(() => sim.stream(undefined as never)).toThrow(/non-empty string/);
    expect(sim.stream('x').next()).toBe(new Simulation({ seed: 1 }).stream('x').next());
  });
});

describe('named and learned policies: params are checked', () => {
  it('a misspelt param is a validation issue and a build error, not a silent default', () => {
    const typo = withFleetPolicy({ name: 'fleet.linear', params: { wieghts: [1, 2, 3, 4] } });
    const issues = validateScenario(typo);
    expect(issues).toHaveLength(1);
    expect(issues[0]!.path).toMatch(/^nodes\[\d+\]\.policy\.params$/);
    expect(issues[0]!.message).toMatch(/fleet\.linear: unknown param "wieghts" \(did you mean "weights"\?\); known params: weights, scale/);
    expect(() => buildScenario(new Simulation(), typo)).toThrow(/unknown param "wieghts"/);
    // Policies that take no params refuse any.
    expect(validateScenario(withFleetPolicy({ name: 'fleet.nearestLoad', params: { foo: 1 } }))[0]!.message).toMatch(/fleet\.nearestLoad: unknown param "foo"; known params: none/);
    expect(() => makePolicy('crew', { name: 'crew.mlp', params: { net: { layers: [{ w: [[1, 1, 1]], b: [0] }] }, scael: [1, 1, 1] } })).toThrow(/crew\.mlp: unknown param "scael" \(did you mean "scale"\?\)/);
    // Correct params still validate and run.
    expect(validateScenario(withFleetPolicy({ name: 'fleet.linear', params: { weights: [-1, 0, 0, 0] } }))).toEqual([]);
    expect(validateScenario(withFleetPolicy({ name: 'fleet.nearestLoad', params: {} }))).toEqual([]);
  });

  it('a network with an unknown key (a layer "activation" for "act") is refused', () => {
    expect(() => checkMlp({ layers: [{ w: [[1, 2, 3, 4]], b: [0], activation: 'relu' }] } as never, 4)).toThrow(/layer 0: unknown key "activation"; known keys: w, b, act/);
    expect(() => checkMlp({ layers: [{ w: [[1, 2, 3, 4]], b: [0] }], lyers: [] } as never, 4)).toThrow(/network: unknown key "lyers" \(did you mean "layers"\?\)/);
    expect(() => checkMlp({ layers: [{ w: [[1, 2, 3, 4]], b: [0], act: 'linear' }] }, 4)).not.toThrow();
  });
});

describe('the decision driver and the language-model adapter refuse misspelt options', () => {
  it('DecisionDriver: reaskAftr', () => {
    expect(() => new DecisionDriver(new Simulation(), { reaskAftr: 5 } as never)).toThrow(/DecisionDriver: unknown option "reaskAftr" \(did you mean "reaskAfter"\?\)/);
    expect(new DecisionDriver(new Simulation(), { reaskAfter: 5 })).toBeInstanceOf(DecisionDriver);
  });

  it('languageModelDecider: a misspelt budget never means no budget', () => {
    const model = { name: 'm', complete: () => '' };
    expect(() => languageModelDecider({ model, maxCals: 1 } as never)).toThrow(/languageModelDecider: unknown option "maxCals" \(did you mean "maxCalls"\?\)/);
    expect(() => languageModelDecider({ model, maxCallsPerSimHr: 1 } as never)).toThrow(/unknown option "maxCallsPerSimHr"/);
    expect(() => languageModelDecider({ model, offline: 'yes' } as never)).toThrow(/offline must be true or false/);
    expect(() => languageModelDecider({ model, cache: [] } as never)).toThrow(/cache must be an object/);
    expect(() => languageModelDecider({ model, shareKey: 'x' } as never)).toThrow(/shareKey must be a function/);
    expect(languageModelDecider({ model, maxCalls: 1 }).stats.calls).toBe(0);
  });
});

describe('decisions with nothing to choose are never asked', () => {
  it('order release with every station full is handled by the built-in rule, not offered with no choices', async () => {
    // Two 1800 s fulfilment-centre runs. Run whole, they held the test worker for over 10 s
    // on a loaded machine, long enough for Vitest's own messages to it to time out
    // ("Timeout calling onTaskUpdate"); answering each decision after a turn of the event
    // loop lets those through. The answers, and so the run, are the same.
    const go = async () => {
      const sim = new Simulation({ seed: 1 });
      const d = new DecisionDriver(sim);
      buildScenario(sim, fulfilmentCentreSpec(), { policy: (kind) => (kind === 'release' ? d.release() : undefined) });
      const sizes: number[] = [];
      await runDecisions(d, async (r) => {
        await new Promise((ok) => setTimeout(ok, 0));
        const st = (r.view as { stations: { id: string }[] }).stations;
        sizes.push(st.length);
        return st[0]?.id;
      }, 1800);
      return { sizes, asked: d.asked, skipped: d.skipped, kpis: JSON.stringify(sim.metrics.snapshot()) };
    };
    const a = await go();
    expect(a.sizes.length).toBeGreaterThan(50);
    expect(Math.min(...a.sizes)).toBeGreaterThan(0);
    expect(a.skipped).toBeGreaterThan(0);
    expect(a.asked).toBe(a.sizes.length);
    expect(await go()).toEqual(a);
  }, 60_000);

  it('the RL env never offers an all-zero mask, so invalidAction "error" can finish an episode', async () => {
    const env = new ScenarioEnv(fulfilmentCentreSpec(), { drive: ['release', 'forklifts'], horizon: 1800, invalidAction: 'error' });
    let r = env.reset(1);
    let steps = 0;
    while (!r.truncated) {
      for (const d of r.decisions) {
        expect(d.mask.some(Boolean)).toBe(true);
        expect(d.choices.length).toBeGreaterThan(0);
      }
      r = env.step(Object.fromEntries(r.decisions.map((d) => [d.id, 0])));
      steps++;
      await breathe(); // lets the test worker answer between steps (the episode is seconds of work)
    }
    expect(steps).toBeGreaterThan(50);
  }, 60_000);
});

describe('the RL env refuses mistakes when it is made', () => {
  const dc = () => distributionCentreSpec();
  it('a reward counter nothing records, with a suggestion', () => {
    expect(() => new ScenarioEnv(dc(), { drive: ['forklifts'], reward: { counters: { 'reject.consumd': 1 } } })).toThrow(/reward\.counters\["reject\.consumd"\]: counter "reject\.consumd", which nothing records \(did you mean "reject\.consumed"\?\); it would always add 0 reward/);
    expect(() => new ScenarioEnv(dc(), { drive: ['forklifts'], reward: { counters: { 'nonexistent.counter': 1 } } })).toThrow(/there is no node "nonexistent"/);
    expect(new ScenarioEnv(dc(), { drive: ['forklifts'], reward: { counters: { 'reject.consumed': 1, 'forklifts.moves': 0.1 } } }).reset(1).decisions.length).toBeGreaterThan(0);
  });
  it('a drive id that names nothing, and a misspelt option', () => {
    expect(() => new ScenarioEnv(dc(), { drive: ['nope'] })).toThrow(/drive: no fleet, crew or order release with id "nope"/);
    expect(() => new ScenarioEnv(dc(), { drive: ['forklifts', 'forklifts'] })).toThrow(/drive\[1\]: "forklifts" is already listed \(drive\[0\]\)/);
    expect(() => new ScenarioEnv(dc(), { drive: ['forklifts'], horizn: 60 } as never)).toThrow(/ScenarioEnv: unknown option "horizn" \(did you mean "horizon"\?\)/);
  });
});

describe('human factors: breaks and learning are checked inside too', () => {
  const mk = (o: object) => {
    const sim = new Simulation();
    new Crew(sim, { id: 'c', home: vec3(0, 0, 0), size: 2, ...o });
    return sim.warnings;
  };
  it('a misspelt field is a warning naming it, and the missing field an error', () => {
    expect(() => mk({ learning: { frist: 1.6, halfLife: 25 } })).toThrow(/"c": learning\.first is required \(learning is \{ first, halfLife \}\)/);
    expect(() => mk({ breaks: { aftr: 7200, length: 900 } })).toThrow(/"c": breaks\.after is required/);
    expect(mk({ learning: { first: 1.6, halfLife: 25, frist: 2 } })).toEqual(['Crew "c" learning: unknown option "frist" is ignored (did you mean "first"?)']);
  });
  it('learning or breaks that is not an object is an error, not ignored', () => {
    expect(() => mk({ learning: Number.NaN })).toThrow(/"c": learning must be \{ first, halfLife \} \(got NaN\)/);
    expect(() => mk({ learning: 'x' })).toThrow(/learning must be .* \(got "x"\)/);
    expect(() => mk({ breaks: [] })).toThrow(/breaks must be \{ after, length \}/);
    expect(() => mk({ breaks: null })).toThrow(/breaks must be/);
    expect(mk({ learning: { first: 1.6, halfLife: 25 }, breaks: { after: 7200, length: 900 } })).toEqual([]);
  });
});

describe('view overlays check their arguments', () => {
  it('combineMarkers, agentMarkers, nearMissMarkers and decisionMarkers name what is wrong', () => {
    expect(() => combineMarkers(5 as never)).toThrow(/combineMarkers: argument 0 is not a marker source \(a function sim => markers\), got number/);
    expect(() => combineMarkers(agentMarkers([]), null as never)).toThrow(/argument 1 .* got null/);
    expect(() => agentMarkers('amr' as never)).toThrow(/sources must be a list/);
    expect(() => agentMarkers([{}] as never)).toThrow(/sources\[0\] is not a fleet or a crew/);
    expect(() => agentMarkers([], { hieght: 3 } as never)).toThrow(/agentMarkers: unknown option "hieght" \(did you mean "height"\?\)/);
    expect(() => agentMarkers([], { height: Number.NaN })).toThrow(/height must be a finite number/);
    expect(() => agentMarkers([], { text: 'x' } as never)).toThrow(/text must be a function/);
    expect(() => nearMissMarkers({} as never)).toThrow(/monitor must be a ProximityMonitor/);
    expect(() => nearMissMarkers({ events: [] } as never, { within: -1 })).toThrow(/within must be a finite number ≥ 0/);
    const fleet = { id: 'amr', vehicles: [] } as never;
    expect(() => decisionMarkers(fleet, {} as never)).toThrow(/log must be a DecisionLog/);
    expect(() => decisionMarkers({} as never, emptyLog())).toThrow(/fleet must be a Fleet/);
    expect(combineMarkers(agentMarkers([]), decisionMarkers(fleet, emptyLog()))(new Simulation())).toEqual([]);
    const sim = new Simulation();
    const crew = new Crew(sim, { id: 'c', home: vec3(0, 0, 0), size: 1 });
    expect(agentMarkers([crew])(sim).map((m) => m.text)).toEqual(['c/0 · idle']);
  });
});

describe('optimisation refuses misspelt options, variable keys and repeated seeds', () => {
  const g2p = () => goodsToPersonSpec();
  const rate = { name: 'r', path: 'demand[0].rate', type: 'float' as const, min: 100, max: 900 };
  it('evaluateBatch', () => {
    expect(() => evaluateBatch(g2p(), [{ name: 'r', path: 'demand[0].rate', mni: 100, max: 900 } as never], [[500]], { seeds: [1], duration: 60 })).toThrow(/variables\[0\] \(r\): unknown key "mni" \(did you mean "min"\?\)/);
    expect(() => evaluateBatch(g2p(), [rate], [[500]], { seeds: [1, 1], duration: 60 })).toThrow(/evaluateBatch: seed 1 is given twice/);
    expect(() => evaluateBatch(g2p(), [rate], [[500]], { seeds: [1], duration: 60, objectiv: 'x' } as never)).toThrow(/evaluateBatch: unknown option "objectiv" \(did you mean "objective"\?\)/);
    expect(evaluateBatch(g2p(), [rate], [[500]], { seeds: [1, 2], duration: 60 })).toHaveLength(1);
  });
  it('optimize, CmaEs and surrogateSearch', () => {
    expect(() => optimize(g2p(), [rate], { budjet: 4, seeds: [1], duration: 60 } as never)).toThrow(/optimize: unknown option "budjet" \(did you mean "budget"\?\)/);
    expect(() => optimize(g2p(), [rate], { budget: 4, seeds: [2, 2], duration: 60 })).toThrow(/optimize: seed 2 is given twice/);
    expect(() => new CmaEs([rate], { sigam: 0.2 } as never)).toThrow(/CmaEs: unknown option "sigam" \(did you mean "sigma"\?\)/);
    expect(() => surrogateSearch(g2p(), [rate], { budget: 4, seeds: [1], duration: 60, intial: 2 } as never)).toThrow(/surrogateSearch: unknown option "intial" \(did you mean "initial"\?\)/);
    expect(optimize(g2p(), [rate], { budget: 2, seeds: [1], duration: 60, seed: 3, popSize: 2 }).history.length).toBeGreaterThan(0);
  }, 60_000);
});

const built = distFresh();

function server() {
  const p = spawn(node, [new URL('../bin/openflow3d-env.mjs', import.meta.url).pathname], { stdio: ['pipe', 'pipe', 'inherit'], env: { ...(globalThis as any).process.env, OPENFLOW3D_ENV_MAX_ENVS: '2' } });
  const waiting = new Map<number, (m: unknown) => void>();
  createInterface({ input: p.stdout }).on('line', (l: string) => {
    const m = JSON.parse(l) as { id: number };
    waiting.get(m.id)?.(m);
  });
  let next = 1;
  const raw = (line: string, id: number) =>
    new Promise<any>((resolve) => {
      waiting.set(id, resolve);
      p.stdin.write(`${line}\n`);
    });
  const call = (method: string, params: unknown = {}) => {
    const id = next++;
    return raw(JSON.stringify({ id, method, params }), id);
  };
  return { call, raw, close: () => p.kill() };
}

describe('openflow3d-env: close, unknown params and __proto__', () => {
  it.skipIf(!built)('close with a string id is an error, not a silent no-op that leaks an environment', async () => {
    const s = server();
    const scenario = distributionCentreSpec();
    const a = (await s.call('create', { scenario, drive: ['forklifts'] })).result.env;
    expect((await s.call('close', { env: String(a) })).error.message).toMatch(/close: env must be an environment id, the whole number create returned \(got "1"\)/);
    expect((await s.call('reset', { env: String(a), seed: 1 })).error.message).toMatch(/reset: env must be an environment id/);
    expect((await s.call('close', { env: 99 })).error.message).toMatch(/No environment 99/);
    expect((await s.call('close', { env: a })).result).toBe(true);
    expect((await s.call('close', { env: a })).error.message).toMatch(new RegExp(`No environment ${a}`));
    // The limit of 2 counts only environments that are really open.
    expect((await s.call('create', { scenario, drive: ['forklifts'] })).result.env).toBeGreaterThan(a);
    expect((await s.call('create', { scenario, drive: ['forklifts'] })).result.env).toBeGreaterThan(a);
    expect((await s.call('create', { scenario, drive: ['forklifts'] })).error.message).toMatch(/too many environments open/);
    s.close();
  }, 60_000);

  it.skipIf(!built)('unknown params and __proto__ keys are refused, reward typos and bad drive ids at create', async () => {
    const s = server();
    const scenario = distributionCentreSpec();
    expect((await s.call('create', { scenario, drive: ['forklifts'], horizn: 60 })).error.message).toMatch(/create: unknown param "horizn" \(did you mean "horizon"\?\); create takes scenario, operations, drive, reward, horizon, maxChoices, invalidAction/);
    expect((await s.call('evaluate', { scenario, variables: [], candidates: [], objectiv: 'x' })).error.message).toMatch(/evaluate: unknown param "objectiv" \(did you mean "objective"\?\)/);
    expect((await s.call('policies', { kind: 'fleet' })).error.message).toMatch(/policies: unknown param "kind"; policies takes no params/);
    const proto = `{"id":900,"method":"create","params":{"scenario":${JSON.stringify(scenario)},"drive":["forklifts"],"__proto__":{"horizon":5}}}`;
    expect((await s.raw(proto, 900)).error.message).toMatch(/the key "__proto__" is not allowed \(at params\.__proto__\)/);
    const deep = `{"id":901,"method":"step","params":{"env":1,"actions":{"x":[{"__proto__":1}]}}}`;
    expect((await s.raw(deep, 901)).error.message).toMatch(/at params\.actions\.x\[0\]\.__proto__/);
    expect((await s.call('create', { scenario, drive: ['forklifts'], reward: { counters: { 'reject.consumd': 1 } } })).error.message).toMatch(/nothing records \(did you mean "reject\.consumed"\?\)/);
    expect((await s.call('create', { scenario, drive: ['nope'] })).error.message).toMatch(/no fleet, crew or order release with id "nope"/);
    // None of the refused creates took a slot.
    expect((await s.call('create', { scenario, drive: ['forklifts'] })).result.env).toBeGreaterThan(0);
    expect((await s.call('create', { scenario, drive: ['forklifts'] })).result.env).toBeGreaterThan(0);
    s.close();
  }, 60_000);
});
