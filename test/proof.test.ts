import { describe, expect, it } from 'vitest';
import { PROOF_ENGINE, PROOF_FORMAT, engineSelfTest, proofDigest, proofReport, proveScenario, sizeLine, sizingScenario, verifyProof } from '../src/ai/index.js';
import { VERSION, canonicalJson, runFingerprint, runScenario, scenarioDigest, sha256Hex, validateScenario } from '../src/core/index.js';

// Node modules through variables: the project has no Node type declarations.
const { readFileSync } = (await (import('node:fs' as string) as Promise<any>)) as { readFileSync: (p: unknown, e: string) => string };

const line = () => ({
  version: 1 as const,
  name: 'Two packers',
  dt: 0.1,
  duration: 1800,
  nodes: [
    { type: 'source', id: 'in', output: 'belt', rate: 120, load: { dest: ['a', 'b'] } },
    { type: 'track', id: 'belt', path: { start: [0, 0.8, 0], segments: [{ straight: 6 }] }, speed: 1, exits: ['sa', 'sb'] },
    { type: 'track', id: 'sa', path: { start: [6, 0.8, 0], segments: [{ to: [7, 0.8, 1] }, { to: [7, 0.8, 4] }] }, speed: 0.5, exits: ['a'] },
    { type: 'track', id: 'sb', path: { start: [6, 0.8, 0], segments: [{ to: [7, 0.8, -1] }, { to: [7, 0.8, -4] }] }, speed: 0.5, exits: ['b'] },
    { type: 'station', id: 'a', position: [7, 0.8, 4.6], processTime: { uniform: [30, 50] }, output: 'out' },
    { type: 'station', id: 'b', position: [7, 0.8, -4.6], processTime: { uniform: [30, 50] }, output: 'out' },
    { type: 'sink', id: 'out' },
  ],
  kpis: [
    { name: 'Packed / h', rate: 'out.consumed' },
    { name: 'a busy', utilisation: 'a' },
  ],
});

describe('fingerprints', () => {
  it('sha256Hex matches the standard test vectors', () => {
    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(sha256Hex('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq')).toBe('248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1');
    // More than one block, and non-ASCII (UTF-8 bytes).
    expect(sha256Hex('a'.repeat(1000))).toBe('41edece42d63e8d9bf515a9ba6932e1c20cbc9f5a5d134645adb5db1b9737ea3');
    expect(sha256Hex('é')).toBe('4a99557e4033c3539de2eb65472017cad5f9557f7a0625a09f1c3f6e2ba69c4c');
  });

  it('canonical JSON does not depend on key order, and the scenario digest ignores $schema only', () => {
    expect(canonicalJson({ b: 1, a: [{ d: 2, c: null }] })).toBe('{"a":[{"c":null,"d":2}],"b":1}');
    const s = line();
    const shuffled = Object.fromEntries(Object.entries(s).reverse());
    expect(scenarioDigest(shuffled)).toBe(scenarioDigest(s));
    expect(scenarioDigest({ $schema: 'x', ...s })).toBe(scenarioDigest(s));
    expect(scenarioDigest({ ...s, duration: 1801 })).not.toBe(scenarioDigest(s));
  });

  it('the same run gives the same fingerprint; another seed gives another', () => {
    const fp = (seed: number) => {
      const { sim, built } = runScenario(line(), { seed, duration: 600 });
      return runFingerprint(sim, Object.fromEntries(built.kpis.map((k) => [k.name, k.value(sim)])));
    };
    expect(fp(3)).toBe(fp(3));
    expect(fp(3)).not.toBe(fp(4));
  });
});

describe('proveScenario', () => {
  it('records the engine version', () => {
    expect(PROOF_ENGINE).toBe(VERSION);
  });

  it('is deterministic, and verifies against its scenario', () => {
    const a = proveScenario(line(), { seeds: [1, 2, 3], selfTest: false });
    const b = proveScenario(line(), { seeds: [1, 2, 3], selfTest: false });
    expect(a).toEqual(b);
    expect(a.format).toBe(PROOF_FORMAT);
    expect(a.digest).toBe(proofDigest(a));
    expect(a.determinism.status).toBe('pass');
    expect(a.verdict).not.toBe('fail');
    expect(a.kpis.map((k) => k.name)).toEqual(['Packed / h', 'a busy']);
    expect(a.kpis[0]!.n).toBe(3);
    expect(a.kpis[0]!.half).toBeGreaterThan(0);
    for (const name of ['valid', 'conservation', "Little's law", 'demand', 'utilisation law: a', 'utilisation law: b', 'precision']) expect(a.checks.map((c) => c.name)).toContain(name);
    expect(a.checks.find((c) => c.name === 'demand')!.status).toBe('pass');
    expect(a.checks.find((c) => c.name === 'utilisation law: a')!.status).toBe('pass');
    expect(verifyProof(line(), a)).toEqual({ ok: true, problems: [], notes: [], rerun: true });
    expect(verifyProof(line(), a, { full: false }).ok).toBe(true);
    expect(proofReport(a)[0]).toMatch(/Two packers: (pass|warn)/);
  }, 120_000);

  it('verification refuses a changed scenario, a changed proof and a wrong fingerprint', () => {
    const proof = proveScenario(line(), { seeds: [1, 2], selfTest: false, duration: 900 });
    const other = line();
    (other.nodes[0] as { rate: number }).rate = 121;
    expect(verifyProof(other, proof).problems[0]).toMatch(/another scenario/);
    const edited = { ...proof, kpis: proof.kpis.map((k) => ({ ...k, mean: k.mean * 1.1 })) };
    expect(verifyProof(line(), edited).problems[0]).toMatch(/changed after it was written/);
    // A proof re-digested after its figures were changed is caught by running again.
    const forged = { ...edited, digest: proofDigest(edited) };
    expect(verifyProof(line(), forged).problems.join(' ')).toMatch(/different evidence/);
    const wrongRun = { ...proof, reference: { ...proof.reference, fingerprint: 'f'.repeat(64) } };
    expect(verifyProof(line(), { ...wrongRun, digest: proofDigest(wrongRun) }, { full: false }).problems[0]).toMatch(/different state/);
  }, 120_000);

  it('an invalid scenario gives a failing proof, not an exception', () => {
    const p = proveScenario({ version: 1, nodes: [{ type: 'sink' }] });
    expect(p.verdict).toBe('fail');
    expect(p.checks[0]).toMatchObject({ name: 'valid', status: 'fail' });
  });

  it('one seed is reported as no evidence of precision', () => {
    const p = proveScenario(line(), { seeds: [1], selfTest: false, duration: 600 });
    expect(p.checks.find((c) => c.name === 'precision')).toMatchObject({ status: 'warn' });
    expect(p.kpis[0]!.half).toBeNull();
  }, 60_000);

  it('compares KPIs with outside figures', () => {
    const base = proveScenario(line(), { seeds: [1, 2, 3], selfTest: false });
    const mean = base.kpis[0]!.mean;
    const ok = proveScenario(line(), { seeds: [1, 2, 3], selfTest: false, references: [{ kpi: 'Packed / h', value: mean * 1.01, source: 'a spreadsheet' }] });
    expect(ok.checks.find((c) => c.kind === 'external')).toMatchObject({ status: 'pass' });
    expect(verifyProof(line(), ok).ok).toBe(true);
    const off = proveScenario(line(), { seeds: [1, 2, 3], selfTest: false, references: [{ kpi: 'Packed / h', value: mean * 3, tolerance: 0.05, source: 'a spreadsheet' }, { kpi: 'No such KPI', value: 1, source: 'x' }] });
    expect(off.checks.filter((c) => c.kind === 'external').map((c) => c.status)).toEqual(['fail', 'fail']);
    expect(off.verdict).toBe('fail');
  }, 180_000);

  it('no capacity bound fails on an honest run', () => {
    // The bound is arithmetic from the scenario: it holds for every honest run.
    const p = proveScenario(line(), { seeds: [1, 2], selfTest: false, duration: 900 });
    expect(p.checks.filter((c) => c.name.startsWith('capacity bound') && c.status === 'fail')).toEqual([]);
  }, 60_000);

  it('the engine self-test passes', () => {
    const rows = engineSelfTest();
    expect(rows.map((r) => r.status)).toEqual(['pass', 'pass', 'pass', 'pass']);
    expect(rows[0]!.got).toBe(360);
  }, 60_000);
});

describe('sizeLine', () => {
  it('makes a valid scenario for any station count', () => {
    for (const n of [1, 3, 12]) expect(validateScenario(sizingScenario({ demandPerHour: 100, processTime: 30 }, n))).toEqual([]);
  });

  it('finds the fewest stations, deterministically, with a proof that verifies', () => {
    const brief = { demandPerHour: 200, processTime: 30, hours: 1, seeds: [1, 2] };
    const a = sizeLine(brief);
    const b = sizeLine(brief);
    expect(a.stations).toBe(b.stations);
    expect(a.proof.digest).toBe(b.proof.digest);
    // 200 × 30 s ÷ 3600 ÷ 0.85 = 1.96: at least 2.
    expect(a.arithmetic).toBe(2);
    expect(a.stations).toBeGreaterThanOrEqual(2);
    expect(a.stations).toBeLessThanOrEqual(4);
    expect(a.trials.at(-1)!.meets).toBe(true);
    expect(a.answer[0]).toMatch(/^You need \d+ stations for 200 units an hour/);
    expect(verifyProof(a.scenario, a.proof, { full: false }).ok).toBe(true);
  }, 240_000);

  it('says so when no line fits, and refuses a bad brief', () => {
    const r = sizeLine({ demandPerHour: 600, processTime: 60, maxStations: 3, hours: 0.5, seeds: [1] });
    expect(r.stations).toBeNull();
    expect(r.answer[0]).toMatch(/^No line of up to 3 stations/);
    expect(() => sizeLine({ demandPerHour: 0, processTime: 30 })).toThrow(/demandPerHour/);
    expect(() => sizeLine({ demandPerHour: 10, processTime: 30, stations: 2 } as never)).toThrow(/unknown field "stations"/);
  }, 120_000);
});

describe('examples', () => {
  it('a cookbook scenario proves without a failing check', () => {
    const spec = JSON.parse(readFileSync(new URL('../docs/cookbook/spur-station.json', import.meta.url), 'utf8'));
    const p = proveScenario(spec, { seeds: [1, 2, 3], duration: 1800, selfTest: false });
    expect(p.checks.filter((c) => c.status === 'fail')).toEqual([]);
  }, 120_000);
});
