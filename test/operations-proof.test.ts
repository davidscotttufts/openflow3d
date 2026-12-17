import { afterEach, describe, expect, it } from 'vitest';
import { proofDigest, proofReport, proveScenario, verifyProof } from '../src/ai/index.js';
import { proveSite, runOperations, verifySiteProof } from '../src/operations/index.js';
import { breathe } from './helpers/yielding.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
afterEach(breathe);

const site: Loose = {
  version: 1,
  name: 'Small hall',
  dt: 0.5,
  duration: 900,
  nodes: [
    { type: 'source', id: 'in', interval: 30, output: 'pack' },
    { type: 'station', id: 'pack', position: [0, 0, 0], processTime: 8, output: 'out' },
    { type: 'sink', id: 'out' },
    { type: 'sink', id: 'elsewhere' },
    { type: 'crew', id: 'people', home: [20, 0, 0], size: 1 },
  ],
  kpis: [{ name: 'Out', count: 'out.consumed' }],
};
const ops = (more: Loose = {}): Loose => ({
  operations: 1,
  pickAreas: [{ id: 'racks', position: [20, 0, 5], aisles: 1, bays: 4, crew: 'people', output: 'pack', ...more }],
  orders: [{ area: 'racks', list: [{ at: 0, skus: ['A-1'] }, { at: 60, skus: ['A-2'] }] }],
  kpis: [{ name: 'Orders made', count: 'orders.created' }],
});
const quick = { seeds: [1, 2], selfTest: false };
const check = (p: Loose, name: string) => p.checks.find((c: Loose) => c.name === name);

describe('a proof of a scenario with its operations file', () => {
  const proof = proveSite(site, ops(), quick);

  it('proves the KPIs of both files, as they come out of a run', () => {
    expect(proof.verdict).not.toBe('fail');
    expect(proof.kpis.map((k) => k.name)).toEqual(['Out', 'Orders made']);
    const { sim, built } = runOperations(site, ops(), { seed: 1 });
    expect(proof.reference.kpis).toEqual(Object.fromEntries(built.kpis.map((k) => [k.name, k.value(sim)])));
    expect(proof.reference.kpis['Orders made']).toBe(2);
    expect(proofReport(proof)[1]).toContain(`operations ${proof.operations!.digest.slice(0, 16)}`);
  });

  it("doesn't blame the sources for loads that orders make", () => {
    expect(check(proof, 'demand')).toMatchObject({ status: 'skip', detail: expect.stringContaining('racks') });
    expect(check(proveScenario(site, quick), 'demand').status).toBe('pass');
  });

  it('holds only with the same operations file', () => {
    expect(verifySiteProof(site, ops(), proof)).toMatchObject({ ok: true, problems: [], rerun: true });
    expect(verifySiteProof(site, { $schema: 'x', ...ops() }, proof).ok).toBe(true);
    expect(verifySiteProof(site, ops({ bays: 5 }), proof).problems[0]).toMatch(/with another operations file/);
    expect(verifyProof(site, proof).problems[0]).toMatch(/give that file too/);
    expect(verifySiteProof(site, ops(), proveScenario(site, quick)).problems[0]).toMatch(/of the scenario alone/);
  });

  it('is not fooled by a digest that was taken out', () => {
    const { operations: _, ...rest } = proof;
    const forged = { ...rest, digest: '' } as typeof proof;
    forged.digest = proofDigest(forged);
    expect(verifyProof(site, forged).problems[0]).toMatch(/different state/);
  });

  it('leaves the warm-up out of the KPIs of both files', () => {
    const warm = proveSite(site, ops(), { ...quick, warmup: 300 });
    expect(warm.kpis[1]).toMatchObject({ name: 'Orders made', mean: 0 });
    expect(warm.kpis[0]!.mean).toBeGreaterThan(0);
  });

  it('fails for files that are not valid, or that send orders nowhere', () => {
    const bad = proveSite(site, { operations: 1, docks: { nowhere: {} } }, quick);
    expect(bad.verdict).toBe('fail');
    expect(check(bad, 'valid').detail).toContain('nowhere');
    expect(proveSite(site, null, quick).verdict).toBe('fail');
    expect(check(proveSite(site, ops({ load: { dest: 'elsewhere' } }), quick), 'reachable')).toMatchObject({ status: 'fail', detail: expect.stringContaining('racks') });
  });
});

describe('a proof of a scenario alone', () => {
  it('says nothing of operations', () => {
    const p = proveScenario(site, quick);
    expect('operations' in p).toBe(false);
    expect(verifyProof(site, p).ok).toBe(true);
  });
});
