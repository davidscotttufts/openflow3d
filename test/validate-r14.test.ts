// Round 14: order stream ids, and failure targets that would do nothing.
import { describe, expect, it } from 'vitest';
import { validateScenario, type ScenarioSpec } from '../src/core/index.js';

const mod = (m: string) => import(m) as Promise<any>;
const { readFileSync } = await mod('node:fs');
const read = (p: string): ScenarioSpec => JSON.parse(readFileSync(new URL(`../${p}`, import.meta.url), 'utf8'));
const problems = (s: unknown) => validateScenario(s).map((i) => `${i.path}: ${i.message}`);

describe('validate: order stream ids (round 14)', () => {
  const g2p = read('examples/scenarios/goods-to-person-5-stations.json');
  const withDemand = (demand: unknown[]) => ({ ...g2p, demand });
  const d0 = g2p.demand![0]!;

  it('the example is valid as it is', () => expect(problems(g2p)).toEqual([]));

  it('refuses an id that is not a non-empty string, at its path', () => {
    expect(problems(withDemand([{ ...d0, id: 5 }]))).toEqual(['demand[0].id: must be a non-empty string']);
    expect(problems(withDemand([{ ...d0, id: '' }]))).toEqual(['demand[0].id: must be a non-empty string']);
  });

  it('refuses two order streams with one id, or two without one, whose counters would add up', () => {
    expect(problems(withDemand([{ ...d0, id: 'a' }, { ...d0, id: 'a' }]))).toEqual([expect.stringMatching(/^demand\[1\]\.id: demand\[0\] already has the id "a"/)]);
    expect(problems(withDemand([d0, d0]))).toEqual([expect.stringMatching(/^demand\[1\]: demand\[0\] already has the id "orders" \(the id of an order stream without one\)/)]);
    expect(problems(withDemand([d0, { ...d0, id: 'orders' }]))).toHaveLength(1);
    expect(problems(withDemand([{ ...d0, id: 'a' }, { ...d0, id: 'b' }]))).toEqual([]);
  });
});

describe('validate: failures on a crew or a sink (round 14)', () => {
  const s = read('examples/operations/forklift-crew.json');
  const fail = (target: string) => ({ ...s, failures: [{ target, mtbf: { exp: 3600 }, mttr: 600 }] });

  it('refuses them, saying what to fail instead: they would be counted but change nothing', () => {
    expect(problems(fail('floor'))).toEqual([expect.stringMatching(/^failures\[0\]\.target: "floor" is a crew, which can't fail/)]);
    expect(problems(fail('reserve'))).toEqual([expect.stringMatching(/^failures\[0\]\.target: "reserve" is a sink, which can't fail; to stop loads leaving for a while, fail the track that leads into it/)]);
  });
});
