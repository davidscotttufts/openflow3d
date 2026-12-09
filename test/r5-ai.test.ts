// Fifth grading round, AI phases 0-3: a misspelt replay decision, a misspelt
// bottleneck option, non-text cache entries and NaN surrogate points are
// errors; crews refuse empty or overlapping shifts and name a misspelt break
// key; the RL env refuses a single-string drive and out-of-range seeds, and
// evaluate refuses a non-boolean maximize.
import { describe, expect, it } from 'vitest';
import { distributionCentreSpec } from '../examples/scenarios/distribution-centre.js';
import { ScenarioEnv, emptyLog, evaluateBatch, fitGaussianProcess, languageModelDecider, recordPolicy, replayPolicy } from '../src/ai/index.js';
import { Crew, ShiftingBottleneck, Simulation, buildScenario, makePolicy, vec3 } from '../src/core/index.js';
import { validateScenario } from '../src/scenario/index.js';
import { distFresh } from './helpers/dist.js';

const built = distFresh();

const { readFileSync } = (await import('node:fs' as string)) as { readFileSync: (u: URL, e: string) => string };

const fake = { name: 'fake', complete: async () => '0' };

describe('decision driver and record/replay', () => {
  it('replayPolicy refuses a misspelt decision name instead of replaying nothing', () => {
    const log = emptyLog();
    expect(() => replayPolicy(log, ['asign'])).toThrow(/replayPolicy: shape\[0\] "asign" is not a decision \(did you mean "assign"\?\); decisions are assign, dropoff/);
    expect(() => replayPolicy(log, ['assign', 42 as never])).toThrow(/shape\[1\] 42 is not a decision/);
    expect(() => replayPolicy(log, [])).toThrow(/names no decision/);
    expect(() => replayPolicy(log, {})).toThrow(/names no decision/);
    expect(() => replayPolicy(null as never, ['assign'])).toThrow(/log must be a DecisionLog/);
    expect(typeof (replayPolicy(log, ['assign', 'dropoff']) as unknown as Record<string, unknown>).assign).toBe('function');
  });

  it('a recorded run still replays exactly, from a list of names or from the policy', () => {
    const run = (wrap: (p: object) => object) => {
      const sim = new Simulation({ seed: 4 });
      buildScenario(sim, distributionCentreSpec(), { policy: (kind, id) => (kind === 'fleet' && id === 'forklifts' ? wrap(makePolicy('fleet', 'fleet.nearestLoad')) : undefined) });
      sim.run(900);
      return sim.metrics.snapshot();
    };
    const log = emptyLog();
    const recorded = run((p) => recordPolicy(p, log));
    expect(log.records.length).toBeGreaterThan(5);
    expect(run(() => replayPolicy(log, ['assign']))).toEqual(recorded);
    expect(run((p) => replayPolicy(log, p))).toEqual(recorded);
  }, 60_000);
});

describe('shifting bottleneck', () => {
  it('a misspelt option is an error, not a warning and a run with the default', () => {
    const sim = new Simulation({ seed: 1 });
    expect(() => new ShiftingBottleneck(sim, { intervall: 60 } as never)).toThrow(/ShiftingBottleneck: unknown option "intervall" \(did you mean "interval"\?\); known options: interval, active, include/);
    expect(() => new ShiftingBottleneck(sim, null as never)).toThrow(/options must be an object/);
    expect(new ShiftingBottleneck(sim, { interval: 30 }).interval).toBe(30);
  });
});

describe('language-model adapter', () => {
  it('cache entries must be completions (strings)', () => {
    expect(() => languageModelDecider({ model: fake, cache: { a: 1 } as never })).toThrow(/languageModelDecider: cache\["a"\] must be a completion \(a string\), got number/);
    expect(() => languageModelDecider({ model: fake, cache: { a: '0', b: null } as never })).toThrow(/cache\["b"\] must be a completion \(a string\), got null/);
    expect(() => languageModelDecider({ model: fake, cache: { a: { choice: 0 } } as never })).toThrow(/got object/);
    expect(languageModelDecider({ model: fake, cache: { a: '0' } }).cache).toEqual({ a: '0' });
  });
});

describe('optimisation', () => {
  it('fitGaussianProcess refuses NaN, Infinity and ragged points instead of returning a NaN model', () => {
    expect(() => fitGaussianProcess([[1], [Number.NaN]], [1, 2])).toThrow(/fitGaussianProcess: X\[1\]\[0\] is NaN, not a finite number/);
    expect(() => fitGaussianProcess([[0.1], [0.2]], [1, Number.POSITIVE_INFINITY])).toThrow(/y\[1\] is Infinity, not a finite number/);
    expect(() => fitGaussianProcess([[0.1, 0.2], [0.3]], [1, 2])).toThrow(/X\[1\] must be a list of 2 numbers, like X\[0\] \(got 1 numbers\)/);
    expect(() => fitGaussianProcess([[], []], [1, 2])).toThrow(/X\[0\] must be a list of at least 1 numbers/);
    expect(() => fitGaussianProcess([[0.1], [0.2]], [1, '2' as never])).toThrow(/y\[1\] is "2"/);
    const gp = fitGaussianProcess([[0.1], [0.5], [0.9]], [1, 2, 1]);
    expect(Number.isFinite(gp.predict([0.5]).mean)).toBe(true);
  });

  it('evaluateBatch refuses a maximize that is not true or false', () => {
    const s = distributionCentreSpec();
    expect(() => evaluateBatch(s, [], [[]], { seeds: [1], duration: 60, maximize: 'yes' as never })).toThrow(/evaluateBatch: maximize must be true or false \(got "yes"\)/);
    expect(() => evaluateBatch(s, [], [[]], { seeds: [1], duration: 60, maximize: 0 as never })).toThrow(/got 0/);
    expect(evaluateBatch(s, [], [[]], { seeds: [1], duration: 60, maximize: true }).length).toBe(1);
  }, 60_000);
});

describe('RL env', () => {
  it('drive given as one string says it must be a list', () => {
    expect(() => new ScenarioEnv(distributionCentreSpec(), { drive: 'forklifts' as never })).toThrow(/drive must be a list of ids, such as \["forklifts"\], not a single string/);
  });

  it('reset refuses seeds outside 0 to 2^32 − 1, as evaluate does', () => {
    const env = new ScenarioEnv(distributionCentreSpec(), { drive: ['forklifts'], horizon: 60 });
    expect(() => env.reset(-1)).toThrow(/reset: seed -1 must be a whole number from 0 to 4294967295/);
    expect(() => env.reset(2 ** 32)).toThrow(/seed 4294967296 must be a whole number/);
    expect(() => env.reset(1.5)).toThrow(/seed 1.5/);
    expect(Array.isArray(env.reset(0).decisions)).toBe(true);
    expect(Array.isArray(env.reset(2 ** 32 - 1).decisions)).toBe(true);
  }, 60_000);
});

describe('human factors', () => {
  const crewSpec = (crew: Record<string, unknown>) => ({
    version: 1,
    duration: 3600,
    nodes: [
      { type: 'crew', id: 'pickers', home: [0, 0, 0], size: 2, ...crew },
      { type: 'source', id: 'in', output: 'st', interval: { exp: 30 } },
      { type: 'station', id: 'st', position: [5, 0.8, 0], processTime: 20, crew: 'pickers', output: 'out' },
      { type: 'sink', id: 'out' },
    ],
  });
  const issues = (crew: Record<string, unknown>) => validateScenario(crewSpec(crew)).map((i) => `${i.path}: ${i.message}`);

  it('the validator names a misspelt key in breaks and learning', () => {
    expect(issues({ breaks: { afer: 7200, length: 900 } })).toContain('nodes[0].breaks.afer: unknown key (did you mean "after"?); breaks is { after, length }');
    expect(issues({ learning: { frist: 2, halfLife: 25 } })).toContain('nodes[0].learning.frist: unknown key (did you mean "first"?); learning is { first, halfLife }');
    expect(issues({ breaks: { after: 7200, length: 900 }, learning: { first: 2, halfLife: 25 } })).toEqual([]);
  });

  it('empty and overlapping shifts are refused, in scenarios and in code; touching and overnight shifts are fine', () => {
    expect(issues({ shifts: [] })).toEqual(['nodes[0].shifts: is an empty list; leave out shifts for round-the-clock work, or list at least one [start, end]']);
    expect(issues({ shifts: [[0, 7200], [3600, 9000]] })).toEqual(['nodes[0].shifts[1]: overlaps shifts[0] ([0,7200] and [3600,9000]); shifts must not cover the same time of day (one may end as the next starts)']);
    // An overnight shift wraps: 22:00-06:00 overlaps 05:00-13:00.
    expect(issues({ shifts: [[79200, 21600], [18000, 46800]] })[0]).toMatch(/shifts\[1\]: overlaps shifts\[0\]/);
    expect(issues({ shifts: [[0, 28800], [28800, 57600], [57600, 86400]] })).toEqual([]);
    expect(issues({ shifts: [[79200, 21600], [21600, 50400]] })).toEqual([]);
    const sim = new Simulation({ seed: 1 });
    expect(() => new Crew(sim, { id: 'c', home: vec3(0, 0, 0), shifts: [] })).toThrow(/"c": shifts is an empty list/);
    expect(() => new Crew(sim, { id: 'd', home: vec3(0, 0, 0), shifts: [[0, 7200], [3600, 9000]] })).toThrow(/"d": shifts\[0\] \[0,7200\] and shifts\[1\] \[3600,9000\] overlap/);
    expect(new Crew(sim, { id: 'e', home: vec3(0, 0, 0), shifts: [[0, 28800], [28800, 57600]] }).id).toBe('e');
  });

  it('crew size: 10 000 in code, 2 000 in a scenario file (docs/equipment.md says both)', () => {
    expect(issues({ size: 2000 })).toEqual([]);
    expect(issues({ size: 2001 })[0]).toMatch(/nodes\[0\]\.size: must be ≤ 2,000/);
    const sim = new Simulation({ seed: 1 });
    expect(() => new Crew(sim, { id: 'big', home: vec3(0, 0, 0), size: 10_001 })).toThrow(/size must be at most 10000/);
    expect(new Crew(sim, { id: 'ok', home: vec3(0, 0, 0), size: 2001 }).members.length).toBe(2001);
    // The doc used to give only 10 000 and say scenario files take the same fields.
    const doc = readFileSync(new URL('../docs/equipment.md', import.meta.url), 'utf8');
    expect(doc).toContain('`size` is at most 10 000 with `new Crew`, and at most 2 000 in a scenario file (`SCENARIO_LIMITS.maxCrew`');
  });
});

const mod = (m: string) => import(m) as Promise<any>;
const { spawn } = await mod('node:child_process');
const node = (globalThis as any).process.execPath as string;
const envBin = new URL('../bin/openflow3d-env.mjs', import.meta.url).pathname;

/** Start openflow3d-env with these extra env vars and node flags, write `chunks` (then end stdin), and collect its replies and exit. */
function feed(chunks: (string | Uint8Array)[], vars: Record<string, string>, flags: string[] = []): Promise<{ replies: any[]; code: number | null; signal: string | null; stderr: string }> {
  return new Promise((resolve) => {
    const p = spawn(node, [...flags, envBin], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...(globalThis as any).process.env, ...vars } });
    let out = '';
    let err = '';
    p.stdout.on('data', (d: unknown) => (out += String(d)));
    p.stderr.on('data', (d: unknown) => (err += String(d)));
    p.stdin.on('error', () => {});
    p.on('exit', (code: number | null, signal: string | null) => resolve({ replies: out.split('\n').filter(Boolean).map((l) => JSON.parse(l)), code, signal, stderr: err.slice(-400) }));
    let i = 0;
    const pump = () => {
      while (i < chunks.length) if (!p.stdin.write(chunks[i++])) return void p.stdin.once('drain', pump);
      p.stdin.end();
    };
    pump();
  });
}

describe('openflow3d-env: request lines are read with a bounded buffer, sized in bytes', () => {
  it.skipIf(!built)('a 200 MB line with a 48 MB heap is refused and the server carries on (it used to keep the whole line and die)', async () => {
    const mb = new Uint8Array(1 << 20).fill(0x61);
    const chunks: (string | Uint8Array)[] = Array.from({ length: 200 }, () => mb);
    chunks.push('\n{"id":2,"method":"policies"}\n');
    const r = await feed(chunks, { OPENFLOW3D_ENV_MAX_REQUEST_MB: '1' }, ['--max-old-space-size=48']);
    expect(r.signal, r.stderr).toBe(null);
    expect(r.code).toBe(0);
    expect(r.replies[0]).toEqual({ id: null, error: { message: "the request is 200 MB, over this server's limit of 1 MB (set OPENFLOW3D_ENV_MAX_REQUEST_MB to change it)" } });
    expect(r.replies[1].id).toBe(2);
    expect(r.replies[1].result.length).toBeGreaterThan(5);
  }, 60_000);

  it.skipIf(!built)('the limit counts UTF-8 bytes: 600 000 "€" (1.8 MB, 0.6 M UTF-16 units) is over 1 MB', async () => {
    const big = JSON.stringify({ id: 1, method: 'policies', params: { x: '€'.repeat(600_000) } });
    const r = await feed([`${big}\n`, '{"id":2,"method":"policies"}\n', '\r\n', '{"id":3,"method":"policies"}\r\n'], { OPENFLOW3D_ENV_MAX_REQUEST_MB: '1' });
    expect(r.replies[0].error.message).toMatch(/the request is 1\.7 MB, over this server's limit of 1 MB/);
    expect(r.replies.slice(1).map((x) => [x.id, Array.isArray(x.result)])).toEqual([
      [2, true],
      [3, true],
    ]);
    expect(r.code).toBe(0);
  }, 60_000);
});
