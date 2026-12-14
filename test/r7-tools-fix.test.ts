// Regrade 7 fixes for the proof tools and DXF/layout import:
// verifyProof says what a quick check covered and refuses an empty reference
// run, edited reference figures and malformed proofs; outside figures need a
// numeric tolerance and are compared with the interval's slack; precision
// warns with two seeds; a closed loop split by a merge warns, without a
// zero-length segment at the corner. Sizing is in r7-sizing.test.ts.
import { describe, expect, it } from 'vitest';
import { type Proof, proofDigest, proveScenario, verifyProof } from '../src/ai/proof.js';
import { layoutToScenario } from '../src/scenario/layout.js';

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
const opts = { seeds: [1, 2, 3], duration: 600, selfTest: false };
const proof = proveScenario(line(), opts);
const forge = (p: Proof, edit: (p: Proof) => void): Proof => {
  const f = JSON.parse(JSON.stringify(p)) as Proof;
  edit(f);
  f.digest = proofDigest(f);
  return f;
};

describe('verifyProof: a quick check says it did not re-run, and refuses what it cannot check', () => {
  it('an intact proof: quick is ok but not re-run; full is ok and re-run', () => {
    expect(verifyProof(line(), proof, { full: false })).toMatchObject({ ok: true, rerun: false });
    expect(verifyProof(line(), proof)).toMatchObject({ ok: true, rerun: true });
  });

  it('a proof with tripled figures and a new digest is only "consistent, not re-run" quick, and fails in full', () => {
    const forged = forge(proof, (f) => {
      for (const k of f.kpis) k.mean *= 3;
      for (const c of f.checks) c.status = 'pass';
      f.verdict = 'pass';
    });
    expect(verifyProof(line(), forged, { full: false })).toMatchObject({ ok: true, rerun: false });
    const full = verifyProof(line(), forged);
    expect(full.ok).toBe(false);
    expect(full.problems.join(' ')).toMatch(/gives different evidence/);
  });

  it('an empty reference fingerprint is refused, not passed without a run', () => {
    // Before: `if (proof.reference.fingerprint)` skipped the run, and quick verify passed.
    const r = verifyProof(line(), forge(proof, (f) => void (f.reference.fingerprint = '')), { full: false });
    expect(r.ok).toBe(false);
    expect(r.problems.join(' ')).toMatch(/records no reference run/);
    // Still with an impossible duration (nothing is run before the refusal).
    const long = verifyProof(line(), forge(proof, (f) => ((f.reference.fingerprint = ''), (f.settings.duration = 1e9))), { full: false });
    expect(long.ok).toBe(false);
  });

  it('the reference run KPIs edited and re-digested fail the quick check', () => {
    const r = verifyProof(line(), forge(proof, (f) => void (f.reference.kpis['Shipped / h'] = 999)), { full: false });
    expect(r.ok).toBe(false);
    expect(r.problems.join(' ')).toMatch(/reference run's KPIs here are not the ones the proof records/);
  });

  it('a malformed proof gets a sentence naming what is missing, not a TypeError', () => {
    const cases: [unknown, RegExp][] = [
      [{ format: 'openflow3d.proof/1' }, /no digest/],
      [{ format: 'openflow3d.proof/1', digest: 'x' }, /no scenario digest/],
      [{ ...proof, settings: undefined }, /no settings/],
      [{ ...proof, reference: {} }, /no reference run/],
      [{ ...proof, checks: null }, /no checks list/],
    ];
    for (const [p, msg] of cases) {
      const r = verifyProof(line(), p as Proof, { full: false });
      expect(r.ok).toBe(false);
      expect(r.problems[0]).toMatch(/^Not a complete proof: it has /);
      expect(r.problems[0]).toMatch(msg);
    }
  });
});

describe('outside figures', () => {
  const kpi = proof.kpis[0]!;

  it('a tolerance given as text is refused (it compared as a string and failed a perfect match)', () => {
    expect(() => proveScenario(line(), { ...opts, references: [{ kpi: 'Shipped / h', value: kpi.mean, tolerance: '0.05' as never, source: 't' }] })).toThrow(/tolerance above 0 \(numbers\)/);
  });

  it("allows the KPI's interval as slack, and no more", () => {
    const half = kpi.half!;
    expect(half).toBeGreaterThan(0);
    const tol = 0.01;
    // |diff| = tol + 2 × slack: outside, so fail (with the slack ×10 it would pass).
    const far = kpi.mean * (1 + tol) + 3 * half;
    const out = proveScenario(line(), { ...opts, references: [{ kpi: 'Shipped / h', value: -far, tolerance: tol, source: 't' }, { kpi: 'Shipped / h', value: far, tolerance: tol, source: 't' }] });
    const ext = out.checks.filter((c) => c.kind === 'external');
    expect(ext[1]!.status).toBe('fail');
    expect(ext[1]!.detail).toMatch(/allowed ±1%, ±[\d.]+% with the interval/);
    // Within the slack alone (the difference is the interval's half-width): pass.
    const near = proveScenario(line(), { ...opts, references: [{ kpi: 'Shipped / h', value: kpi.mean + half * 0.9, tolerance: 0.0001, source: 't' }] });
    expect(near.checks.find((c) => c.kind === 'external')!.status).toBe('pass');
  });

  it('an outside figure of 0 prints an absolute difference, not a percentage', () => {
    const z = proveScenario(line(), { ...opts, references: [{ kpi: 'Shipped / h', value: 0, tolerance: 0.5, source: 't' }] });
    expect(z.checks.find((c) => c.kind === 'external')!.detail).toMatch(/the outside figure is 0, so the difference is absolute/);
  });
});

describe('precision', () => {
  it('warns with two seeds when a KPI is wider than allowed', () => {
    const wide = proveScenario(line({ exp: 60 }), { seeds: [1, 2], duration: 300, selfTest: false, precision: 0.01 });
    const c = wide.checks.find((x) => x.name === 'precision')!;
    expect(c.status).toBe('warn');
    expect(c.detail).toMatch(/wider than ±1%/);
  });
});

describe('layout import: loops', () => {
  const warnings = (layout: unknown) => {
    const out: string[] = [];
    const spec = layoutToScenario(layout as never, { onWarning: (m) => out.push(m) });
    return { out, spec };
  };

  it('a closed loop that another conveyor merges into (split in two) warns that it has no way off', () => {
    // An 8 × 4 closed rectangle; a feeder ends on its side at (8, 2), splitting it.
    const { out, spec } = warnings({
      conveyors: [
        { id: 'L1', points: [[0, 0], [8, 0], [8, 4], [0, 4], [0, 0]] },
        { id: 'feed', points: [[14, 2], [8, 2]] },
      ],
      stations: [],
    });
    expect(spec.nodes.filter((n) => n.type === 'track').map((n) => n.id).sort()).toEqual(['L1', 'L1b', 'feed']);
    expect(out).toEqual([expect.stringMatching(/^conveyors L1, L1b form a closed loop with no way off it/)]);
  });

  it('a split at a corner gives no zero-length segment', () => {
    const { spec } = warnings({
      conveyors: [
        { id: 'L1', points: [[0, 0], [8, 0], [8, 4], [0, 4], [0, 0]] },
        { id: 'feed', points: [[14, 0], [8, 0]] },
      ],
      stations: [],
    });
    for (const n of spec.nodes) {
      if (n.type !== 'track') continue;
      const path = n.path as { start: number[]; segments: { to: number[] }[] };
      let at = path.start;
      for (const s of path.segments) {
        expect(Math.hypot(s.to[0]! - at[0]!, s.to[2]! - at[2]!), n.id).toBeGreaterThan(0.001);
        at = s.to;
      }
    }
  });

  it('a loop with a spur off it, and a single self-loop, keep their old behaviour', () => {
    expect(warnings({ conveyors: [{ id: 'L', points: [[0, 0], [8, 0], [8, 4], [0, 4], [0, 0]] }], stations: [] }).out).toEqual([
      expect.stringMatching(/^conveyor L is a closed loop with no way off it/),
    ]);
    expect(
      warnings({
        conveyors: [
          { id: 'L', points: [[0, 0], [8, 0], [8, 4], [0, 4], [0, 0]] },
          { id: 'off', points: [[0, 0], [-6, 0]] },
        ],
        stations: [],
      }).out,
    ).toEqual([]);
  });
});
