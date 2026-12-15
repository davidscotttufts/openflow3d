// Regrade 8 fixes for the proof tools, compare and layout import:
// verifyProof works the verdict out again from the proof's own checks, refuses
// equipment rows the scenario's notes do not name, holds a proof's settings to
// SCENARIO_LIMITS before it runs anything, and says a proof with equipment
// rows was not proved again in full without the records; compare's % change
// has the right sign; the layout import's loop warning, unfed stations and
// points with a third coordinate. The CLI side is in r8-tools-cli.test.ts.
import { describe, expect, it } from 'vitest';
import { type Proof, proofDigest, proveScenario, verifyProof } from '../src/ai/proof.js';
import { sizingScenario } from '../src/ai/sizing.js';
import { type EquipmentRecord, applyEquipment } from '../src/data/index.js';
import { compareScenarios } from '../src/scenario/compare.js';
import { layoutToScenario } from '../src/scenario/layout.js';
import { SCENARIO_LIMITS } from '../src/scenario/limits.js';

const { readFileSync } = (await (import('node:fs' as string) as Promise<any>)) as { readFileSync: (p: unknown, e: string) => string };

const P = (x: number, z: number) => [x, 0.8, z];
const line = (interval: unknown = { exp: 20 }) => ({
  version: 1,
  name: 'fix line',
  nodes: [
    { type: 'source', id: 'src', output: 'belt', interval },
    { type: 'track', id: 'belt', path: { start: P(0, 0), segments: [{ straight: 6 }] }, exits: ['pack'] },
    { type: 'station', id: 'pack', position: P(7, 0), processTime: 12, output: 'out' },
    { type: 'sink', id: 'out' },
  ],
  kpis: [{ name: 'Shipped / h', rate: 'out.consumed' }],
});
const forge = (p: Proof, edit: (p: Proof) => void): Proof => {
  const f = JSON.parse(JSON.stringify(p)) as Proof;
  edit(f);
  f.digest = proofDigest(f);
  return f;
};
/** An invented equipment row, marked measured. */
const fakeRow = { node: 'station1', id: 'acme.fast', version: '1', digest: 'x', confidence: 'measured' as const, source: 'site study' };

describe('verifyProof: the verdict and the equipment rows are checked, not taken from the proof (finding 1)', () => {
  // The grader's scenario: overloaded, so its honest verdict is warn.
  const over = sizingScenario({ demandPerHour: 600, processTime: 30, hours: 0.5 }, 1);
  const real = proveScenario(over, { seeds: [1, 2, 3], selfTest: false });

  it('the honest proof warns, and verifies', () => {
    expect(real.verdict).toBe('warn');
    expect(verifyProof(over, real)).toEqual({ ok: true, problems: [], notes: [], rerun: true });
  });

  it('warn → pass with one invented equipment row and a new digest is refused by a full verify (it passed before)', () => {
    const forged = forge(real, (f) => {
      f.verdict = 'pass';
      f.equipment = [fakeRow];
    });
    const r = verifyProof(over, forged);
    expect(r.ok).toBe(false);
    expect(r.problems.join(' ')).toMatch(/verdict \(pass\) does not follow from its own checks, which give warn/);
    expect(r.problems.join(' ')).toMatch(/equipment record acme\.fast on node station1, which the scenario's equipment notes do not name/);
    // The quick check too: neither needs a run.
    expect(verifyProof(over, forged, { full: false }).ok).toBe(false);
  });

  it('a changed verdict alone is refused, quick or full, whatever else compares', () => {
    const forged = forge(real, (f) => void (f.verdict = 'pass'));
    for (const full of [true, false]) {
      const r = verifyProof(over, forged, { full });
      expect(r.ok).toBe(false);
      expect(r.problems).toEqual(['Its verdict (pass) does not follow from its own checks, which give warn.']);
    }
  });

  it('an invented equipment row with the checks forged to match is refused', () => {
    const forged = forge(real, (f) => {
      for (const c of f.checks) c.status = 'pass';
      f.verdict = 'pass';
      f.equipment = [fakeRow];
    });
    expect(verifyProof(over, forged).problems.join(' ')).toMatch(/equipment notes do not name/);
  });

  it('a check status that is not a status is refused (it made the worst status NaN, and the verdict pass)', () => {
    const forged = forge(real, (f) => {
      for (const c of f.checks) if (c.status === 'warn') (c as { status: string }).status = 'fine';
      f.verdict = 'pass';
    });
    expect(verifyProof(over, forged, { full: false }).problems[0]).toMatch(/every check status must be pass, warn, fail or skip/);
  });
});

describe('verifyProof without the equipment records says it did not prove the proof in full (finding 1)', () => {
  const library: EquipmentRecord[] = JSON.parse(readFileSync(new URL('../equipment/generic.json', import.meta.url), 'utf8')).records;
  const { scenario } = applyEquipment(line(), library, { pack: 'generic.station.manual-pack' });
  const proof = proveScenario(scenario, { seeds: [1, 2], duration: 600, selfTest: false, equipment: library });

  it('with the records: proved again in full; without: ok, but rerun is false and the note says why', () => {
    expect(proof.equipment.map((e) => e.node)).toEqual(['pack']);
    expect(verifyProof(scenario, proof, { equipment: library })).toEqual({ ok: true, problems: [], notes: [], rerun: true });
    const without = verifyProof(scenario, proof);
    expect(without).toMatchObject({ ok: true, rerun: false });
    expect(without.notes.join(' ')).toMatch(/equipment checks, and the verdict that rests on them, were not proved again/);
  });

  it('a row moved to a node the notes do not name is refused, with or without the records', () => {
    const moved = forge(proof, (f) => void (f.equipment[0]!.node = 'src'));
    expect(verifyProof(scenario, moved).problems.join(' ')).toMatch(/on node src, which the scenario's equipment notes do not name/);
    expect(verifyProof(scenario, moved, { equipment: library }).ok).toBe(false);
  });

  it('with the records, a forged equipment row (estimate → measured) is caught by the re-run', () => {
    const forged = forge(proof, (f) => void (f.equipment[0]!.confidence = 'measured'));
    const r = verifyProof(scenario, forged, { equipment: library });
    expect(r.ok).toBe(false);
    expect(r.problems.join(' ')).toMatch(/different evidence/);
  });
});

describe("a proof's settings are held to SCENARIO_LIMITS before anything runs (finding 2)", () => {
  const proof = proveScenario(line(), { seeds: [1, 2, 3], duration: 600, selfTest: false });
  const refused = (edit: (p: Proof) => void, msg: RegExp) => {
    for (const full of [true, false]) {
      const t0 = Date.now();
      const r = verifyProof(line(), forge(proof, edit), { full });
      expect(r.ok).toBe(false);
      expect(r.problems[0]).toMatch(/^The proof cannot be checked: /);
      expect(r.problems[0]).toMatch(msg);
      // Refused, not run: a 1e9 s run took hours.
      expect(Date.now() - t0).toBeLessThan(5000);
    }
  };

  it('a duration of 1e9 s (31 years), or over 30 days, is refused (it ran for hours)', () => {
    refused((f) => void (f.settings.duration = 1e9), /its duration must be more than 0 and at most 2592000 s \(30 days\), not 1000000000/);
    refused((f) => void (f.settings.duration = SCENARIO_LIMITS.maxDuration + 1), /its duration must be/);
    refused((f) => void (f.settings.duration = Number.NaN), /its duration must be/);
  });

  it('a warm-up not shorter than the duration, too many or bad seeds, another reference seed, a bad level', () => {
    refused((f) => void (f.settings.warmup = 600), /its warm-up must be at least 0 and less than its duration/);
    refused((f) => void (f.settings.seeds = Array.from({ length: 1001 }, (_, i) => i)), /its seeds must be 1 to 1000 distinct whole numbers/);
    refused((f) => void (f.settings.seeds = [1, 2, 2 ** 40]), /its seeds must be/);
    refused((f) => void (f.settings.seeds = [1, 1, 2]), /its seeds must be/);
    refused((f) => void (f.reference.seed = 9), /its reference run must be on its first seed \(1\), not 9/);
    refused((f) => void (f.settings.level = 5), /its level must be 0\.9, 0\.95 or 0\.99, not 5/);
    refused((f) => void (f.settings.precision = 0), /its precision must be a share between 0 and 1/);
  });

  it('proveScenario refuses a duration over 30 days and a seed over the largest, before it runs', () => {
    expect(() => proveScenario(line(), { seeds: [1], duration: 1e9, selfTest: false })).toThrow(/at most 2592000 \(30 days\)/);
    expect(() => proveScenario(line(), { seeds: [2 ** 40], duration: 60, selfTest: false })).toThrow(/from 0 to 4294967295/);
  });
});

describe("compare: the % change has the variant's sign (finding 5)", () => {
  it('a KPI 20% above the baseline is +20.0%, one 20% below is −20.0%', () => {
    // The KPI is the source's interval, so the figures are exact.
    const gap = (b: { spec: { nodes: unknown[] } }) => [{ name: 'gap', value: () => (b.spec.nodes[0] as { interval: number }).interval }];
    const cmp = compareScenarios(
      [
        { name: 'base', scenario: line(10) },
        { name: 'slower', scenario: line(12) },
        { name: 'faster', scenario: line(8) },
      ],
      { duration: 60, kpis: gap as never },
    );
    expect(cmp.runs.map((r) => r.values[0])).toEqual([10, 12, 8]);
    const row = cmp.table().split('\n')[2]!;
    expect(row).toMatch(/ 12 \(\+20\.0%\) /);
    expect(row).toMatch(/ 8 \(-20\.0%\)$/);
  });
});

describe('layout import nits (finding 8)', () => {
  const run = (layout: unknown) => {
    const warnings: string[] = [];
    const spec = layoutToScenario(layout as never, { onWarning: (m) => warnings.push(m) });
    return { warnings, spec };
  };

  it('a straight conveyor into a station that has its id is not called a closed loop', () => {
    const { warnings } = run({ conveyors: [{ id: 'x', points: [[0, 0], [10, 0]] }], stations: [{ id: 'x', at: [11, 0] }] });
    expect(warnings.join(' ')).not.toMatch(/closed loop/);
    // A real loop still warns.
    expect(run({ conveyors: [{ id: 'x', points: [[0, 0], [10, 0], [10, 10], [0, 0]] }] }).warnings.join(' ')).toMatch(/conveyor x is a closed loop/);
  });

  it('a station that no conveyor reaches is warned about (stations only gave no warning)', () => {
    expect(run({ stations: [{ at: [0, 0] }] }).warnings).toEqual(['station station1: no conveyor ends at it, so nothing reaches it']);
    // One that a conveyor reaches is not.
    expect(run({ conveyors: [{ points: [[0, 0], [10, 0]] }], stations: [{ at: [11, 0] }] }).warnings).toEqual([]);
  });

  it('a point with a third coordinate is refused: the docs say [x, y]', () => {
    expect(() => run({ conveyors: [{ points: [[0, 0, 99], [10, 0]] }] })).toThrow(/points\[0\] must be \[x, y\] \(finite numbers\), not \[0,0,99\]/);
    expect(() => run({ conveyors: [{ points: [[0, 0], [10, 0, 'z']] }] })).toThrow(/points\[1\] must be \[x, y\]/);
    expect(() => run({ stations: [{ at: [0, 0, 1] }] })).toThrow(/stations\[0\] must be \{ at: \[x, y\] \}/);
  });
});
