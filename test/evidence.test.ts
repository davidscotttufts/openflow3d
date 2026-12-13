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
const show = (p: Proof | undefined, scenario = line(), equipment?: EquipmentRecord[]) => {
  document.body.innerHTML = '';
  const view = fakeView();
  showEvidence({ title: 'x', scenario, proof: p, equipment } as never, view as never, t);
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
    expect(result).toMatch(/Seed 1 here: Shipped \/ h /);
    expect(summary()).toMatch(/^✓ Evidence: seed 1 re-run here, same/);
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
    expect(document.querySelector('#proof ul')!.textContent).toMatch(/These are the proof's figures\. The button re-runs seed 1 here/);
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

  it('a click on the operator standing on a station shows the station record', () => {
    const view = show(undefined, scenario as never, [record]);
    view.riders.push({ id: 'op1', node: 'pack' });
    view.pick!({ kind: 'rider', id: 'op1', label: '' });
    expect((document.querySelector('#equip') as HTMLElement).hidden).toBe(false);
  });
});
