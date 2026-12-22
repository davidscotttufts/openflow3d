// Round 10, tools finding 1: sound proofs failed when arrivals or service times vary a lot. The tolerances
// assumed a coefficient of variation of at most 1, and a normal's mean ignored the clamp at 0.
import { describe, expect, it } from 'vitest';
import { proveScenario } from '../src/ai/index.js';
import type { ScenarioSpec } from '../src/scenario/index.js';
import { breathe } from './helpers/yielding.js';

const line = (source: object, processTime: unknown, duration = 28_800): ScenarioSpec =>
  ({
    version: 1,
    name: 'line',
    duration,
    nodes: [
      { type: 'source', id: 'in', output: 'belt', ...source },
      { type: 'track', id: 'belt', path: { start: [0, 0.8, 0], segments: [{ straight: 30 }] }, exits: ['pack'] },
      { type: 'station', id: 'pack', position: [31, 0.8, 0], processTime, output: 'out' },
      { type: 'sink', id: 'out' },
    ],
    kpis: [{ name: 'Out/h', rate: 'out.consumed' }],
  }) as ScenarioSpec;
const check = (p: { checks: { name: string; status: string; values?: Record<string, number> }[] }, name: string) => p.checks.find((c) => c.name === name)!;

describe('reference checks for a model that varies a lot', () => {
  it.each([
    ['bursts of arrivals', line({ interval: { choice: [[2, 0.95], [400, 0.05]] } }, 5), 'demand'],
    ['arrivals normal [20, 20], clamped at 0', line({ interval: { normal: [20, 20] } }, 5), 'demand'],
    ['a rare long job', line({ interval: { exp: 60 } }, { choice: [[5, 0.995], [1800, 0.005]] }), 'utilisation law: pack'],
  ])('%s: passes on seeds that failed before', async (_, spec, name) => {
    for (const seeds of [[1, 2, 3, 4, 5], [11, 12, 13, 14, 15], [21, 22, 23, 24, 25]]) {
      await breathe(); // lets the test worker answer between proofs
      const c = check(proveScenario(spec, { seeds }), name);
      expect(c.status, `${name} on seeds ${seeds.join(',')}`).toBe('pass');
    }
    // Three proofs of 5 seeds × 8 h: a few seconds here, more on a busy CI runner.
  }, 120_000);

  it('a normal interval is expected at its clamped mean, 21.67 s for [20, 20], not 20 s', () => {
    const c = check(proveScenario(line({ interval: { normal: [20, 20] } }, 5, 3600), { seeds: [1, 2] }), 'demand');
    // 20 Φ(1) + 20 φ(1) = 21.666 s.
    expect(c.values!.expected).toBeCloseTo(3600 / 21.666, 0);
  });

  it('Poisson arrivals keep the tolerance they had: 4 √(expected ÷ seeds) + 2', () => {
    const c = check(proveScenario(line({ interval: { exp: 30 } }, 5, 3600), { seeds: [1, 2, 3] }), 'demand');
    expect(c.values!.expected).toBe(120);
    expect(c.values!.tolerance).toBeCloseTo(4 * Math.sqrt(120 / 3) + 2, 1);
  });
});
