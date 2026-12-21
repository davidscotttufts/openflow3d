// Round-11 fixes from the eleventh grading of the MCP server, the assistant
// benchmark and the data modules: compare, sweep and run results say which
// seed, duration, warm-up and streams they used (and a variant's own seed or
// duration that was not used is named); provenance hashes don't depend on key
// order; event-log dates without a zone are read as UTC wherever the code runs;
// the benchmark's tool calls and grading have a wall-clock limit; and a link
// title is never cut inside an emoji.
import { describe, expect, it } from 'vitest';
import { readEventLog } from '../src/data/index.js';
import { decodeSceneLink, encodeSceneLink } from '../src/standalone/link.js';
import { grade } from '../bench/agents/grade.js';
import { TASKS } from '../bench/agents/tasks.js';
import type { ScenarioSpec } from '../src/core/index.js';
import { distFresh } from './helpers/dist.js';

const mod = (m: string) => import(m) as Promise<any>;
const fs = await mod('node:fs');
const proc = (globalThis as any).process;
const root = new URL('..', import.meta.url).pathname.replace(/\/$/, '');

const built = distFresh();
const mcp = () => import('../bin/mcp-tools.mjs' as string) as Promise<any>;
const g2p = () => JSON.parse(fs.readFileSync(`${root}/examples/scenarios/goods-to-person.json`, 'utf8'));

/** Run `f` with the process's time zone set to `tz`, then put it back. */
function inZone<T>(tz: string, f: () => T): T {
  const before = proc.env.TZ;
  proc.env.TZ = tz;
  try {
    return f();
  } finally {
    if (before === undefined) delete proc.env.TZ;
    else proc.env.TZ = before;
  }
}

describe('event-log dates without a time zone are UTC (F2)', () => {
  // 2026-03-08 is the spring change in the USA: at 2:00 Chicago's clocks go to 3:00.
  const csv = 'case,activity,timestamp\n1,a,2026-03-08 01:30:00\n1,b,2026-03-08 03:30:00\n';
  const ocel = JSON.stringify({
    objectTypes: [{ name: 'load', attributes: [] }],
    eventTypes: [{ name: 'a', attributes: [] }],
    objects: [{ id: 'load-1', type: 'load' }],
    events: [
      { id: 'e1', type: 'a', time: '2026-03-08T01:30:00', relationships: [{ objectId: 'load-1', qualifier: 'load' }] },
      { id: 'e2', type: 'a', time: '2026-03-08T03:30:00', relationships: [{ objectId: 'load-1', qualifier: 'load' }] },
    ],
  });
  const other = 'case,activity,timestamp\n1,a,03/08/2026 01:30\n1,b,03/08/2026 03:30\n';

  it('gives the same times in every zone, as UTC', () => {
    for (const tz of ['America/Chicago', 'Europe/Berlin', 'UTC', 'Pacific/Chatham']) {
      expect(inZone(tz, () => readEventLog(csv).map((e) => e.t)), tz).toEqual([0, 7200]);
      expect(inZone(tz, () => readEventLog(ocel).map((e) => e.t)), tz).toEqual([0, 7200]);
      expect(inZone(tz, () => readEventLog(other).map((e) => e.t)), tz).toEqual([0, 7200]);
    }
  });

  it('keeps a zone that is given', () => {
    const zoned = 'case,activity,timestamp\n1,a,2026-03-08T01:30:00-06:00\n1,b,2026-03-08T03:30:00-05:00\n1,c,2026-03-08 04:30:00Z\n1,d,"Sun, 08 Mar 2026 10:30:00 GMT"\n';
    // 07:30, 08:30, 04:30 and 10:30 UTC, from the earliest.
    expect(inZone('Europe/Berlin', () => readEventLog(zoned).map((e) => e.t))).toEqual([0, 10800, 14400, 21600]);
  });
});

describe.skipIf(!built)('runs say which seed, duration, warm-up and streams they used (F1)', () => {
  it('compare_scenarios gives them, and names a variant whose own seed or duration was not used', async () => {
    const { handlers } = await mcp();
    const a = { ...g2p(), duration: 900 };
    const b = { ...a, seed: 99, duration: 600 };
    const r = await handlers.compare_scenarios({ variants: [{ name: 'a', scenario: a }, { name: 'b', scenario: b }] });
    expect(r).toMatchObject({ seed: a.seed ?? 1, duration: 900, warmup: 0, streams: 'separate' });
    expect(r.provenance).toMatchObject({ seed: a.seed ?? 1, duration: 900, warmup: 0, streams: 'separate' });
    expect(r.warnings).toHaveLength(2);
    expect(r.warnings[0]).toMatch(/^b: its own seed 99 was not used; every variant ran on seed \d+ \(the first variant's seed\)/);
    expect(r.warnings[1]).toMatch(/^b: its own duration 600 s was not used; every variant ran for 900 s \(the first variant's duration\)/);
    // The call's own values are said to be the call's; variants alike give no warning.
    const c = await handlers.compare_scenarios({ variants: [{ name: 'a', scenario: a }, { name: 'b', scenario: { ...a } }], seed: 4, duration: 300, warmup: 60, streams: 'shared' });
    expect(c).toMatchObject({ seed: 4, duration: 300, warmup: 60, streams: 'shared' });
    expect(c.warnings.every((w: string) => /the call's (seed|duration)/.test(w))).toBe(true);
    const same = await handlers.compare_scenarios({ variants: [{ name: 'a', scenario: a }, { name: 'b', scenario: { ...a } }] });
    expect(same.warnings).toBeUndefined();
    // Streams that differ by variant are given by name.
    const mixed = await handlers.compare_scenarios({ variants: [{ name: 'a', scenario: a }, { name: 'b', scenario: { ...a, streams: 'shared' } }] });
    expect(mixed.streams).toEqual({ a: 'separate', b: 'shared' });
  }, 60_000);

  it('capacity_sweep, sweep_parameters and the single runs give them, in the result and its provenance', async () => {
    const { handlers } = await mcp();
    const s = { ...g2p(), duration: 600 };
    const cs = await handlers.capacity_sweep({ scenario: s, rates: [100, 200], seeds: [1], warmup: 60 });
    expect(cs).toMatchObject({ seeds: [1], duration: 600, warmup: 60, streams: 'separate' });
    expect(cs.provenance).toMatchObject({ seeds: [1], duration: 600, warmup: 60, streams: 'separate' });
    const sw = await handlers.sweep_parameters({ scenario: s, variables: [{ name: 'c', path: 'nodes[id=pick1].capacity', type: 'int', min: 1, max: 2 }], candidates: [[1]], seeds: [2], duration: 300, streams: 'shared' });
    expect(sw).toMatchObject({ seeds: [2], duration: 300, streams: 'shared' });
    expect(sw.provenance).toMatchObject({ seeds: [2], duration: 300, streams: 'shared' });
    const run = await handlers.run_scenario({ scenario: s, seed: 3, warmup: 30, streams: 'shared' });
    expect(run.provenance).toMatchObject({ seed: 3, duration: 600, warmup: 30, streams: 'shared' });
    const ex = await handlers.explain_bottleneck({ scenario: s, seed: 3, duration: 300 });
    expect(ex).toMatchObject({ seed: 3, duration: 300, warmup: 0, streams: 'separate' });
    const ks = await handlers.kpi_series({ scenario: s, seed: 5, duration: 300 });
    expect(ks).toMatchObject({ seed: 5, duration: 300, streams: 'separate' });
    const ck = await handlers.check_scenario({ scenario: s, seed: 5, duration: 300 });
    expect(ck.provenance).toMatchObject({ seed: 5, duration: 300, streams: 'separate' });
    // The settings key is not left in the result.
    expect(Object.getOwnPropertySymbols(run)).toEqual([]);
  }, 60_000);

  it('the scenario hash does not depend on the order keys are written in, and streams tell two runs apart', async () => {
    const { handlers } = await mcp();
    const s = { ...g2p(), duration: 300 };
    const reordered = Object.fromEntries(Object.entries(s).reverse());
    const x = await handlers.run_scenario({ scenario: s });
    const y = await handlers.run_scenario({ scenario: reordered });
    expect(y.provenance.scenarioHash).toBe(x.provenance.scenarioHash);
    expect(y.kpis).toEqual(x.kpis);
    // A change to the order of a list is a change.
    const swapped = { ...s, nodes: [...s.nodes].reverse() };
    expect((await handlers.validate_scenario({ scenario: swapped })).provenance.scenarioHash).not.toBe(x.provenance.scenarioHash);
    const shared = await handlers.run_scenario({ scenario: s, streams: 'shared' });
    expect(shared.provenance.scenarioHash).toBe(x.provenance.scenarioHash);
    expect(shared.provenance.streams).not.toBe(x.provenance.streams);
  }, 60_000);
});

describe.skipIf(!built)('the benchmark has a wall-clock limit (F3)', () => {
  const slow = (): ScenarioSpec => ({ ...(TASKS[0]!.reference as ScenarioSpec), dt: 0.0001, duration: 86400 });

  it('stops a tool call that runs too long, and answers other calls meanwhile', async () => {
    const { createTools } = await import('../bench/agents/tools.js');
    const bench = await createTools({ timeoutMs: 1500 });
    try {
      const t0 = performance.now();
      const pending = bench.call('check_scenario', { scenario: slow() });
      // The main thread is free while it runs.
      const schema = await bench.call('validate_scenario', { scenario: TASKS[0]!.reference });
      expect(schema.isError).toBe(false);
      expect(performance.now() - t0).toBeLessThan(1500);
      const r = await pending;
      expect(r).toMatchObject({ isError: true, timedOut: true });
      expect(r.text).toMatch(/stopped after 1\.5 s of wall-clock time/);
      expect(performance.now() - t0).toBeLessThan(15_000);
    } finally {
      bench.close();
    }
  }, 30_000);

  it('grades a scenario too slow to run as caught', () => {
    const t0 = performance.now();
    const g = grade(TASKS[0]!, slow(), null, { timeoutMs: 500 });
    expect(g.outcome).toBe('caught');
    expect(g.reason).toMatch(/took over 0\.5 s of wall-clock time/);
    expect(performance.now() - t0).toBeLessThan(10_000);
  }, 30_000);
});

describe('a link title is never cut inside a character (F5)', () => {
  it('drops a half emoji at the cut', async () => {
    const scenario = { version: 1, nodes: [{ id: 'src', type: 'source' }] };
    const title = 'T😀'.repeat(150);
    const link = await decodeSceneLink(await encodeSceneLink({ title, scenario }, '1.0.0'));
    expect(link.title.length).toBeLessThanOrEqual(200);
    expect(link.title).not.toMatch(/[\uD800-\uDBFF]$/);
    expect(title.startsWith(link.title)).toBe(true);
    expect(link.title.length).toBe(199);
    // A cut between characters keeps all 200 units.
    expect((await decodeSceneLink(await encodeSceneLink({ title: 'x'.repeat(300), scenario }, '1.0.0'))).title).toBe('x'.repeat(200));
  });
});
