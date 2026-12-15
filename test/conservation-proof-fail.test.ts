import { describe, expect, it, vi } from 'vitest';

// No scenario loses a load (test/conservation.test.ts checks them all), so to see the proof report one this
// file makes the conservation count lose a load on seed 2 only.
vi.mock('../src/ai/conservation.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/ai/conservation.js')>();
  return {
    ...real,
    conservation: (sim: import('../src/core/simulation.js').Simulation) => {
      const c = real.conservation(sim);
      return sim.seed === 2 ? { ...c, inSystem: c.inSystem - 1, unplaced: 1, ok: false } : c;
    },
  };
});

const { proveScenario, proofReport } = await import('../src/ai/index.js');
const { readFileSync } = (await (import('node:fs' as string) as Promise<any>)) as { readFileSync: (p: unknown, e: string) => string };
const spec = JSON.parse(readFileSync(new URL('./fixtures/proof-before-conservation/scenario.json', import.meta.url), 'utf8'));

describe('a proof of a run that loses a load', () => {
  it('fails the "loads conserved" check, names the seed, and fails the verdict', () => {
    const p = proveScenario(spec, { seeds: [1, 2, 3], selfTest: false });
    const c = p.checks.find((x) => x.name === 'loads conserved')!;
    expect(c.status).toBe('fail');
    expect(c.seeds).toEqual([2]);
    expect(c.detail).toMatch(/^On seed 2 of 3 a load was lost or counted twice, a modelling or engine bug \(seed 2: loads NOT conserved: .*1 unaccounted for; 1 held by no node\)\.$/);
    // Its figures stay the reference run's (seed 1), which conserved.
    expect(c.values!.unplaced).toBe(0);
    expect(p.verdict).toBe('fail');
    expect(proofReport(p).some((l) => l.includes('✗ loads conserved'))).toBe(true);
  }, 60_000);
});
