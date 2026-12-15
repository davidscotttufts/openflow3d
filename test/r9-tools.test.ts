// Regrade 9 fixes for the tools, in the library: sizing at very low demand
// (finding 1), a proof made with equipment records the verifier was not given
// (finding 4), the shape of every entry of a proof (finding 2), and a
// confidence level tCritical has no table for (finding 3).
import { describe, expect, it } from 'vitest';
import { type Proof, proofDigest, proveScenario, verifyProof } from '../src/ai/proof.js';
import { sizeLine } from '../src/ai/sizing.js';
import { type EquipmentRecord, applyEquipment } from '../src/data/index.js';

const { readFileSync } = (await (import('node:fs' as string) as Promise<any>)) as { readFileSync: (p: unknown, e: string) => string };

const P = (x: number, z: number) => [x, 0.8, z];
const line = () => ({
  version: 1,
  name: 'r9 line',
  nodes: [
    { type: 'source', id: 'src', output: 'belt', interval: { exp: 20 } },
    { type: 'track', id: 'belt', path: { start: P(0, 0), segments: [{ straight: 6 }] }, exits: ['pack'] },
    { type: 'station', id: 'pack', position: P(7, 0), processTime: 12, output: 'out' },
    { type: 'sink', id: 'out' },
  ],
  kpis: [{ name: 'Shipped / h', rate: 'out.consumed' }],
});
const proof = proveScenario(line(), { seeds: [1, 2, 3], duration: 300, selfTest: false });
/** An edited proof with a new digest: what anyone can make. */
const forge = (p: Proof, edit: (p: any) => void): Proof => {
  const f = JSON.parse(JSON.stringify(p));
  edit(f);
  f.digest = proofDigest(f);
  return f;
};

describe('sizeLine at very low demand (finding 1)', () => {
  it('1 and 2 units an hour need 1 station, not "no line of up to 24 stations"', () => {
    for (const demandPerHour of [1, 2]) {
      const r = sizeLine({ demandPerHour, processTime: 60 });
      expect(r.stations, `${demandPerHour}/h: ${r.answer.join(' ')}`).toBe(1);
      expect(r.trials).toHaveLength(1);
      expect(r.answer[0]).toMatch(/^You need 1 station for/);
    }
  }, 60_000);

  it('a line that really falls short is still refused: one 60 s station for 120 an hour', () => {
    const r = sizeLine({ demandPerHour: 120, processTime: 60, maxStations: 1 });
    expect(r.stations).toBeNull();
  }, 60_000);
});

describe('verifyProof names equipment records the proof was made with and the verifier was not given (finding 4)', () => {
  const library: EquipmentRecord[] = JSON.parse(readFileSync(new URL('../equipment/generic.json', import.meta.url), 'utf8')).records;
  const generic = library.find((r) => r.id === 'generic.station.manual-pack')!;
  // A site's own record: not in the generic library.
  const acme = { ...JSON.parse(JSON.stringify(generic)), id: 'acme.station.pack', name: 'Acme pack bench' } as EquipmentRecord;
  const { scenario } = applyEquipment(line() as never, [acme], { pack: 'acme.station.pack' });
  const honest = proveScenario(scenario, { seeds: [1, 2], duration: 300, selfTest: false, equipment: [acme] });

  it('with the generic library: not ok, and the problem names the missing record', () => {
    const r = verifyProof(scenario, honest, { equipment: library });
    expect(r.ok).toBe(false);
    expect(r.problems.join(' ')).toMatch(/The records given do not include acme\.station\.pack \S+, which the proof names: give the equipment records it was made with\./);
  });

  it('with its own records it holds, and a tampered proof gets no such hint', () => {
    expect(verifyProof(scenario, honest, { equipment: [acme] })).toMatchObject({ ok: true, rerun: true });
    const tampered = forge(honest, (f) => void (f.kpis[0].mean *= 2));
    const r = verifyProof(scenario, tampered, { equipment: [acme] });
    expect(r.ok).toBe(false);
    expect(r.problems.join(' ')).not.toMatch(/do not include/);
  });
});

describe('a proof is refused unless every entry has the shape the page and the report read (finding 2)', () => {
  const cases: [string, (f: any) => void, RegExp][] = [
    ['a null KPI', (f) => void (f.kpis = [null]), /a KPI that is not/],
    ['a KPI with no name', (f) => void delete f.kpis[0].name, /a KPI that is not/],
    ['a KPI mean as text', (f) => void (f.kpis[0].mean = '5'), /a KPI that is not/],
    ['a check with no detail', (f) => void delete f.checks[0].detail, /a check that is not/],
    ['a null check', (f) => void f.checks.push(null), /a check that is not/],
    ['determinism with no detail', (f) => void delete f.determinism.detail, /no determinism/],
    ['no determinism', (f) => void delete f.determinism, /no determinism/],
    ['a limit that is a number', (f) => void f.limits.push(5), /a limit that is not text/],
    ['reference KPIs as a list', (f) => void (f.reference.kpis = []), /no reference run KPIs/],
    ['an outside figure with no source', (f) => void f.references.push({ kpi: 'Shipped / h', value: 1 }), /an outside figure that is not/],
    ['a null equipment row', (f) => void f.equipment.push(null), /an equipment row that is not/],
    ['a self-test row with no figures', (f) => void f.selfTest.push({ name: 'x' }), /a self-test row that is not/],
  ];
  for (const [what, edit, msg] of cases)
    it(`${what}: refused by the quick and the full check, before anything runs`, () => {
      const bad = forge(proof, edit);
      for (const full of [false, true]) {
        const r = verifyProof(line(), bad, { full });
        expect(r.ok, `${what} full=${full}`).toBe(false);
        expect(r.problems[0]).toMatch(/^Not a complete proof: it has /);
        expect(r.problems[0]).toMatch(msg);
      }
    });

  it('an honest proof, with a KPI that is not finite (null in JSON), still passes', () => {
    const empty = { ...line(), kpis: [{ name: 'Wait', mean: 'nothing.wait' }] };
    const p = JSON.parse(JSON.stringify(proveScenario(empty, { seeds: [1, 2], duration: 60, selfTest: false })));
    expect(verifyProof(empty, p, { full: false }).problems.filter((x: string) => /complete proof/.test(x))).toEqual([]);
    expect(verifyProof(line(), proof)).toMatchObject({ ok: true });
  });
});

describe('a confidence level other than 0.9, 0.95 or 0.99 is refused, not thrown (finding 3)', () => {
  it('verifyProof, quick and full, refuses it with the levels it takes', () => {
    for (const level of [0.5, 0.8, 0.975]) {
      const bad = forge(proof, (f) => void (f.settings.level = level));
      for (const full of [false, true]) {
        const r = verifyProof(line(), bad, { full });
        expect(r.ok).toBe(false);
        expect(r.problems).toEqual([`The proof cannot be checked: its level must be 0.9, 0.95 or 0.99, not ${level}.`]);
      }
    }
  });

  it('proveScenario says which levels it takes, by its own name', () => {
    expect(() => proveScenario(line(), { level: 0.8, seeds: [1, 2], duration: 60 })).toThrow(/^proveScenario: level must be 0\.9, 0\.95 or 0\.99 \(a confidence level\), not 0\.8$/);
    for (const level of [0.9, 0.95, 0.99]) expect(proveScenario(line(), { level, seeds: [1, 2], duration: 60, selfTest: false }).settings.level).toBe(level);
  });
});
