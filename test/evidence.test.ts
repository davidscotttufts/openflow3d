// @vitest-environment jsdom
// The evidence a page carries (src/standalone/evidence.ts, scene-evidence.js):
// the proof panel's digest check, the re-run button, and the equipment card's
// "still the record" check. The proof's digest is not a signature, so a proof
// whose figures were edited and re-digested must never show as passing before
// the viewer has re-run it, and the re-run must catch an edited reference run.
import { afterEach, describe, expect, it } from 'vitest';
import { type Proof, proofDigest, proveScenario } from '../src/ai/proof.js';
import { type EquipmentRecord, applyEquipment } from '../src/data/index.js';
import { showEvidence } from '../src/standalone/evidence.js';
import { defaultStrings as t } from '../src/three/strings.js';

const { readFileSync } = (await (import('node:fs' as string) as Promise<any>)) as { readFileSync: (p: unknown, e: string) => string };

const P = (x: number, z: number) => [x, 0.8, z];
const line = () => ({
  version: 1,
  name: 'evidence line',
  nodes: [
    { type: 'source', id: 'src', output: 'belt', interval: { exp: 20 } },
    { type: 'track', id: 'belt', path: { start: P(0, 0), segments: [{ straight: 6 }] }, exits: ['pack'] },
    { type: 'station', id: 'pack', position: P(7, 0), processTime: 12, output: 'out' },
    { type: 'sink', id: 'out' },
  ],
  kpis: [{ name: 'Shipped / h', rate: 'out.consumed' }],
});
const proof = proveScenario(line(), { seeds: [1, 2, 3], duration: 300, selfTest: false });
/** An edited proof with a new digest: what anyone can make, as the digest is not a signature. */
const forge = (p: Proof, edit: (p: Proof) => void): Proof => {
  const f = JSON.parse(JSON.stringify(p)) as Proof;
  edit(f);
  f.digest = proofDigest(f);
  return f;
};
type Pick = { kind: string; id: string; label: string } | null;
const fakeView = () => {
  const v = { pick: null as ((p: Pick) => void) | null, riders: [] as { id: string; node: string }[], on: (_e: string, cb: (p: Pick) => void) => void (v.pick = cb) };
  return v;
};
const show = (p: Proof | undefined, scenario: unknown = line(), equipment?: EquipmentRecord[], strings = t, lang?: string) => {
  document.body.innerHTML = '';
  const view = fakeView();
  showEvidence({ title: 'x', scenario, proof: p, equipment, lang } as never, view as never, strings);
  return view;
};
const summary = () => document.querySelector('#proof summary')!.textContent!;
const rerun = async () => {
  (document.querySelector('#proof button') as HTMLButtonElement).click();
  const status = document.querySelector('#proof [role=status]')!;
  for (let i = 0; i < 400 && !/[✓✗]/.test(status.textContent ?? ''); i++) await new Promise((r) => setTimeout(r, 10));
  return status.textContent!;
};
afterEach(() => (document.body.innerHTML = ''));

describe('the proof panel', () => {
  it('shows an intact proof as not re-run yet, then as re-run and the same after the button', async () => {
    show(proof);
    expect(summary()).toMatch(/not re-run yet \(the proof says (pass|warn)\)/);
    expect(summary()).not.toMatch(/✓/);
    const result = await rerun();
    expect(result).toContain(t.evidenceSame);
    expect(result).toMatch(/This run: Shipped \/ h /);
    expect(summary()).toMatch(/^✓ Evidence: its first seed re-run here, same \(the proof says (pass|warn)\)$/);
  });

  it('never shows a re-digested proof with edited figures as passing before the re-run', () => {
    const forged = forge(proof, (f) => {
      for (const k of f.kpis) k.mean *= 3;
      for (const c of f.checks) c.status = 'pass';
      f.verdict = 'pass';
    });
    show(forged);
    // Before: the digest matched, so the panel said "✓ Evidence: pass" with the tripled figures.
    expect(summary()).not.toMatch(/✓/);
    expect(summary()).toMatch(/not re-run yet/);
    expect(document.querySelector('#proof ul')!.textContent).toMatch(/These are the proof's figures\. The button re-runs its first seed here/);
  });

  it('the re-run fails a proof whose reference run figures were edited and re-digested', async () => {
    const forged = forge(proof, (f) => {
      f.reference.kpis['Shipped / h'] = 999;
    });
    show(forged);
    const result = await rerun();
    expect(result).toContain(t.evidenceDifferent);
    expect(summary()).toBe(`✗ ${t.evidence}: fail`);
  });

  it('the re-run fails a proof whose reference fingerprint is not this run', async () => {
    show(forge(proof, (f) => void (f.reference.fingerprint = 'f'.repeat(64))));
    expect(await rerun()).toContain(t.evidenceDifferent);
    expect(summary()).toMatch(/^✗/);
  });

  it('an honest proof with a warm-up that is not a whole number of steps re-runs the same (it showed fail)', async () => {
    // The page runs straight to the duration; the proof's run stopped one step short of it after a warm-up of 100.01 s.
    for (const warmup of [100.01, 0.01]) {
      show(proveScenario(line(), { seeds: [3, 4], duration: 300, warmup, selfTest: false }));
      expect(await rerun(), String(warmup)).toContain(t.evidenceSame);
      expect(summary()).toMatch(/^✓ Evidence: its first seed re-run here, same/);
    }
  });

  it('a proof changed without a new digest, or for another scenario, shows as fail at once', () => {
    const edited = JSON.parse(JSON.stringify(proof)) as Proof;
    edited.kpis[0]!.mean += 1;
    show(edited);
    expect(summary()).toBe(`✗ ${t.evidence}: fail`);
    expect(document.querySelector('#proof ul')!.textContent).toMatch(/changed after it was written/);
    const other = { ...line(), name: 'another' };
    show(proof, other);
    expect(summary()).toBe(`✗ ${t.evidence}: fail`);
    expect(document.querySelector('#proof ul')!.textContent).toMatch(/for another scenario/);
  });
});

describe('the proof panel: a proof it cannot trust stays fail after the re-run (regrade 9, finding 5)', () => {
  it('an edited proof without a new digest, or one for another scenario, is not "same" after the button', async () => {
    // The reference run itself is untouched, so it repeats: only `ok` (intact and this scenario) keeps it at fail.
    const edited = JSON.parse(JSON.stringify(proof)) as Proof;
    edited.kpis[0]!.mean += 1;
    for (const [p, scenario] of [
      [edited, line()],
      [proof, { ...line(), name: 'another' }],
    ] as const) {
      show(p, scenario);
      const result = await rerun();
      expect(result).toContain(t.evidenceDifferent);
      expect(result).not.toContain(t.evidenceSame);
      expect(summary()).toBe(`✗ ${t.evidence}: fail`);
    }
  });
});

describe('the proof panel: a malformed proof fails cleanly (regrade 9, finding 2)', () => {
  it('a null KPI, a null check or no settings: one fail line, no throw, the equipment card still added', () => {
    const library: EquipmentRecord[] = JSON.parse(readFileSync(`${(globalThis as any).process.cwd()}/equipment/generic.json`, 'utf8')).records;
    const { scenario } = applyEquipment(line() as never, library, { pack: 'generic.station.manual-pack' });
    const record = library.find((r) => r.id === 'generic.station.manual-pack')!;
    for (const edit of [(f: any) => void (f.kpis = [null]), (f: any) => void f.checks.push(null), (f: any) => void delete f.settings, (f: any) => void (f.determinism = null)]) {
      const bad = forge(proveScenario(scenario, { seeds: [1, 2], duration: 300, selfTest: false, equipment: library }), edit);
      expect(() => show(bad, scenario, [record])).not.toThrow();
      expect(document.querySelector('#proof')!.textContent).toBe(`✗ ${t.evidence}: fail`);
      expect(document.querySelector('#equip')).toBeTruthy();
    }
  });
});

describe('the proof panel: numbers and words as the page gives them', () => {
  const busy = { ...line(), kpis: [...line().kpis, { name: 'Pack busy', utilisation: 'pack' }, { name: 'Shipped', count: 'out.consumed' }] };
  const p2 = proveScenario(busy, { seeds: [1, 2, 3], duration: 300, selfTest: false });
  const kpiLine = (name: string) => [...document.querySelectorAll('#proof li')].map((li) => li.textContent!).find((x) => x.startsWith(`· ${name}:`))!;

  it('a utilisation KPI is a percentage, as in the KPI box (it was "0.7 ± 0.07")', () => {
    show(p2, busy);
    expect(kpiLine('Pack busy')).toMatch(/^· Pack busy: \d+% ± \d+% \(95%, 3 seeds\)$/);
    expect(kpiLine('Shipped')).toMatch(/^· Shipped: \d+ ± \d+ /);
  });

  it("numbers follow the page's language, and every word comes from the strings", () => {
    const de = {
      ...t,
      evidence: 'Nachweis',
      evidenceNotRerun: 'noch nicht wiederholt',
      evidenceProofSays: 'laut Nachweis',
      evidencePass: 'bestanden',
      evidenceWarn: 'Warnung',
      evidenceFail: 'durchgefallen',
      evidenceSeeds: 'Startwerte',
      evidenceOwnFigures: 'Die Zahlen des Nachweises.',
      evidenceChanged: 'Geändert.',
    };
    show(p2, busy, undefined, de, 'de');
    expect(document.querySelector('#proof summary')!.textContent).toMatch(/^– Nachweis: noch nicht wiederholt \(laut Nachweis (bestanden|Warnung)\)$/);
    expect(kpiLine('Shipped / h')).toMatch(/\(95%, 3 Startwerte\)$/);
    expect(document.querySelector('#proof ul')!.textContent).toContain('Die Zahlen des Nachweises.');
    // German numbers: "62 %" (with a no-break space), not "62%".
    expect(kpiLine('Pack busy')).toMatch(/^· Pack busy: \d+\s%[\s\S]*\d+\s% /);
    const edited = JSON.parse(JSON.stringify(p2)) as Proof;
    edited.kpis[0]!.mean += 1;
    show(edited, busy, undefined, de, 'de');
    expect(document.querySelector('#proof summary')!.textContent).toBe('✗ Nachweis: durchgefallen');
    expect(document.querySelector('#proof ul')!.textContent).toContain('✗ Geändert.');
  });
});

describe('the equipment card', () => {
  const library: EquipmentRecord[] = JSON.parse(readFileSync(`${(globalThis as any).process.cwd()}/equipment/generic.json`, 'utf8')).records;
  const { scenario } = applyEquipment(line() as never, library, { pack: 'generic.station.manual-pack' });
  const record = library.find((r) => r.id === 'generic.station.manual-pack')!;

  it('shows the record of a clicked node and says it is the record the scenario was set from', () => {
    const view = show(undefined, scenario as never, [record]);
    const card = document.querySelector('#equip') as HTMLElement;
    expect(card.hidden).toBe(true);
    view.pick!({ kind: 'equipment', id: 'pack', label: 'Pack' });
    expect(card.hidden).toBe(false);
    expect(card.textContent).toContain(`${record.name} (${record.id} ${record.version}, ${record.class})`);
    expect(card.textContent).toContain(`✓ ${t.equipmentSame}`);
    view.pick!({ kind: 'equipment', id: 'belt', label: 'Belt' }); // no record for it
    expect(card.hidden).toBe(true);
  });

  it('flags a record that changed since the scenario was set from it (its digest differs)', () => {
    const changed = { ...record, name: `${record.name} (edited)` };
    const view = show(undefined, scenario as never, [changed]);
    view.pick!({ kind: 'equipment', id: 'pack', label: 'Pack' });
    expect(document.querySelector('#equip')!.textContent).toContain(`✗ ${t.equipmentChanged}`);
  });

  it('MTBF and MTTR come from the strings', () => {
    const failing = { ...record, failures: [{ mtbf: 3600, mttr: 120 }] } as EquipmentRecord;
    const { scenario: sc } = applyEquipment(line() as never, [failing], { pack: failing.id });
    const view = show(undefined, sc as never, [failing], { ...t, equipmentMtbf: 'MZA', equipmentMttr: 'MRZ' });
    view.pick!({ kind: 'equipment', id: 'pack', label: 'Pack' });
    expect(document.querySelector('#equip')!.textContent).toContain('MZA 3600 s, MRZ 120 s');
  });

  it('a click on the operator standing on a station shows the station record', () => {
    const view = show(undefined, scenario as never, [record]);
    view.riders.push({ id: 'op1', node: 'pack' });
    view.pick!({ kind: 'rider', id: 'op1', label: '' });
    expect((document.querySelector('#equip') as HTMLElement).hidden).toBe(false);
  });
});
