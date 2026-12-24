// The …Async and …Steps variants run one simulation at a time and give the same result as the one-call functions,
// with progress after each run and a way to stop.
import { describe, expect, it } from 'vitest';
import { delayImpact, delayImpactAsync, delayImpactSteps, forecastTrucks, forecastTrucksAsync, planAgainstActual, planAgainstActualAsync, runSteps, tryChanges, tryChangesAsync, type StepProgress } from '../src/operations/index.js';
import { proveScenario, proveScenarioAsync, proveScenarioSteps } from '../src/ai/index.js';
import { breathe } from './helpers/yielding.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
/** One inbound door; A then B, so a late A holds B up (as in delay-impact.test.ts). */
const dock = (): [Loose, Loose] => [
  { version: 1, duration: 7200, nodes: [{ type: 'dock', id: 'd', position: [0, 0, 0], mode: 'inbound', interval: 3600, capacity: 24, handlingTime: 60, output: 'out' }, { type: 'sink', id: 'out' }] },
  { operations: 1, docks: { d: { appointments: [{ id: 'A', at: 600, loads: 10, leaveBy: 2400 }, { id: 'B', at: 1800, loads: 10, leaveBy: 2700 }] } } },
];
const line = () => ({
  version: 1 as const,
  dt: 0.1,
  duration: 900,
  nodes: [
    { type: 'source', id: 'in', output: 'belt', rate: 120, load: {} },
    { type: 'track', id: 'belt', path: { start: [0, 0.8, 0], segments: [{ to: [6, 0.8, 0] }] }, speed: 1, exits: ['pack'] },
    { type: 'station', id: 'pack', position: [6.6, 0.8, 0], processTime: { uniform: [10, 20] }, output: 'out' },
    { type: 'sink', id: 'out' },
  ],
  kpis: [{ name: 'Packed / h', rate: 'out.consumed' }],
});
const watch = () => {
  const seen: StepProgress[] = [];
  return { seen, opts: { onProgress: (p: StepProgress) => void seen.push(p) } };
};
const counts = (seen: StepProgress[]) => {
  expect(seen.map((p) => p.done)).toEqual(seen.map((_, i) => i + 1));
  expect(seen.at(-1)!.done).toBe(seen.at(-1)!.total);
  for (const p of seen) expect(p.done).toBeLessThanOrEqual(p.total);
};

describe('step-by-step runs', () => {
  it('tryChanges, forecastTrucks and planAgainstActual: the same result, one progress call per run', async () => {
    const [s, o] = dock();
    const plans = [{ name: 'A late', changes: [{ truck: 'A', delay: 900 }] }];
    const w = watch();
    expect(await tryChangesAsync(s, o, plans, { seeds: [1, 2, 3] }, w.opts)).toEqual(tryChanges(s, o, plans, { seeds: [1, 2, 3] }));
    counts(w.seen);
    expect(w.seen.at(-1)!.total).toBe(6);
    await breathe();
    const f = watch();
    expect(await forecastTrucksAsync(s, o, { seeds: [1, 2, 3, 4], now: 1200 }, f.opts)).toEqual(forecastTrucks(s, o, { seeds: [1, 2, 3, 4], now: 1200 }));
    expect(f.seen.map((p) => p.total)).toEqual([4, 4, 4, 4]);
    await breathe();
    const p = watch();
    expect(await planAgainstActualAsync(s, o, { seeds: [1, 2, 3], now: 1200 }, p.opts)).toEqual(planAgainstActual(s, o, { seeds: [1, 2, 3], now: 1200 }));
    counts(p.seen);
  });

  it('delayImpact: the same result with its fix search, and a total that ends at the runs made', async () => {
    const [s, o] = dock();
    const opts = { truck: 'A', delay: 900, seeds: [1, 2] };
    const w = watch();
    const got = await delayImpactAsync(s, o, opts, w.opts);
    expect(got).toEqual(delayImpact(s, o, opts));
    expect(got.tried.length).toBeGreaterThan(0);
    counts(w.seen);
    // 2 × 2 runs, one per change tried, 2 per fix found.
    expect(w.seen.at(-1)!.done).toBe(4 + got.tried.length + 2 * got.fixes.length);
    await breathe();
    // The generator by hand gives the same.
    const g = delayImpactSteps(s, o, opts);
    let r = g.next();
    while (!r.done) r = g.next();
    expect(r.value).toEqual(got);
  });

  it('proveScenario: the same proof; seeds, the repeat run and the self-test are steps', async () => {
    const w = watch();
    const a = await proveScenarioAsync(line(), { seeds: [1, 2, 3] }, w.opts);
    expect(a).toEqual(proveScenario(line(), { seeds: [1, 2, 3] }));
    expect(w.seen.map((p) => `${p.done}/${p.total}`)).toEqual(['1/5', '2/5', '3/5', '4/5', '5/5']);
    await breathe();
    const b = watch();
    await proveScenarioAsync(line(), { seeds: [1, 2], selfTest: false }, b.opts);
    expect(b.seen.map((p) => p.total)).toEqual([3, 3, 3]);
    // An invalid scenario makes no runs.
    expect([...proveScenarioSteps({ version: 1, nodes: [{ type: 'nope' }] })]).toEqual([]);
  });

  it('stops when asked, with the signal’s reason or an AbortError', async () => {
    const [s, o] = dock();
    const stop = new AbortController();
    const seen: number[] = [];
    const run = forecastTrucksAsync(s, o, { seeds: [1, 2, 3, 4, 5, 6] }, { signal: stop.signal, onProgress: (p) => (seen.push(p.done), p.done === 2 && stop.abort()) });
    await expect(run).rejects.toMatchObject({ name: 'AbortError' });
    expect(seen).toEqual([1, 2]);
    const why = new Error('the user left');
    await expect(tryChangesAsync(s, o, [{ name: 'x', changes: [] }], { seeds: [1, 2] }, { signal: AbortSignal.abort(why) })).rejects.toBe(why);
    await expect(runSteps((function* () { yield { done: 1, total: 1 }; return 1; })(), { every: 2 } as never)).rejects.toThrow(/unknown step option "every"/);
    await expect(planAgainstActualAsync(s, o, {}, { onProgress: 5 as never })).rejects.toThrow(/onProgress must be a function/);
    // Option errors of the analysis itself come as a rejection too.
    await expect(tryChangesAsync(s, o, [], {})).rejects.toThrow(/at least one plan/);
  });
});
