// The evidence a page can carry, for scene-evidence.js only: the proof panel
// (verdict, checks, figures, and a rerun of the reference run in this tab) and
// the equipment card (the OpenEBF record of a clicked node). Pages without a
// proof or records use scene.js, which leaves all of this out.
import { assembleScenario } from '../scenario/assemble.js';
import { canonicalJson, runFingerprint, scenarioDigest, sha256Hex } from '../scenario/fingerprint.js';
import { Simulation } from '../core/simulation.js';
import type { Proof } from '../ai/proof.js';
import type { BuiltScenario } from '../scenario/build.js';
import type { ScenarioSpec } from '../scenario/spec.js';
import type { EquipmentRecord } from '../scenario/equipment.js';
import type { FlowView } from '../three/view.js';
import type { Strings } from '../three/strings.js';
import type { SceneData } from './scene-data.js';
import { validLocale } from '../three/strings.js';
import { el, formatKpi } from './mount.js';

type Build = (sim: Simulation, spec: ScenarioSpec) => Pick<BuiltScenario, 'kpis'>;

/** The English text of the evidence strings, which defaultStrings leaves empty so that only this runtime carries it. */
const EN = {
  evidencePass: 'pass',
  evidenceWarn: 'warn',
  evidenceFail: 'fail',
  evidenceNotRerun: 'not re-run yet',
  evidenceRerunSame: 'its first seed re-run here, same',
  evidenceProofSays: 'the proof says',
  evidenceChanged: 'This proof was changed after it was written: its figures cannot be trusted.',
  evidenceOtherScenario: 'This proof is for another scenario than the one in this page.',
  evidenceOwnFigures: "These are the proof's figures. The button re-runs its first seed here; openflow3d verify re-runs every seed.",
  evidenceThisRun: 'This run:',
  evidenceSeeds: 'seeds',
  equipmentMtbf: 'MTBF',
  equipmentMttr: 'MTTR',
};

/**
 * Adds the proof panel and the equipment card a page's data asks for (MountOptions.evidence).
 * `build` makes the model the proof's reference run is of: by default the scenario alone.
 */
export function showEvidence(data: SceneData, view: FlowView, given: Strings, build: Build = assembleScenario): void {
  const t = { ...given };
  for (const [k, v] of Object.entries(EN)) if (!t[k as keyof typeof EN]) t[k as keyof typeof EN] = v;
  const spec = data.scenario;
  // Numbers as the KPI box gives them: strings.locale, else the page's language, else en-US.
  const locale = validLocale(t.locale) ? t.locale : validLocale(data.lang) ? data.lang : 'en-US';
  // A malformed proof (a hand-edited page) says fail, and the page still mounts in full: it threw halfway.
  if (data.proof)
    try {
      document.body.append(proofPanel(data.proof, data, t, locale, build));
    } catch {
      document.body.append(el('div', { id: 'proof' }, `${MARK.fail} ${t.evidence}: ${t.evidenceFail}`));
    }
  if (data.equipment?.length && spec.equipment?.length) {
    const card = equipmentCard(data.equipment, spec, t);
    document.body.append(card.box);
    // A station's operator stands on it, so a click there picks the operator: show the station's record.
    view.on('pick', (p) => card.show(p?.kind === 'equipment' ? p.id : p?.kind === 'rider' ? (view.riders.find((r) => r.id === p.id)?.node ?? null) : null, p?.kind === 'equipment' ? p.label : ''));
  }
}

const MARK: Record<string, string> = { pass: '✓', warn: '⚠', fail: '✗', skip: '–' };

/** A record's value as short text: 0.5, "triangular 30 / 45 / 75", or a group's values. */
function quantityText(v: unknown): string {
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    const { distribution, ...rest } = v as Record<string, unknown>;
    return distribution ? `${distribution} ${Object.values(rest).map(quantityText).join(' / ')}` : '';
  }
  return Array.isArray(v) ? v.map(quantityText).join(', ') : String(v);
}

/** Behaviour parameters as [path, text] rows, groups flattened to dotted paths. */
function behaviourRows(b: Record<string, unknown>, at = ''): [string, string][] {
  return Object.entries(b).flatMap(([k, v]): [string, string][] =>
    v && typeof v === 'object' && !Array.isArray(v) && !('distribution' in v) ? behaviourRows(v as Record<string, unknown>, `${at}${k}.`) : [[`${at}${k}`, quantityText(v)]],
  );
}

/**
 * The equipment card: when a node set from an OpenEBF record is clicked, the
 * record's name, behaviour, failures and basis, and whether it is still the
 * record the scenario's note names (by its digest).
 */
function equipmentCard(records: EquipmentRecord[], spec: ScenarioSpec, t: Strings): { box: HTMLElement; show: (id: string | null, label: string) => void } {
  const box = el('div', { id: 'equip', role: 'region', 'aria-label': t.equipmentRecord });
  box.hidden = true;
  const notes = new Map((spec.equipment ?? []).map((n) => [n.node, n]));
  const show = (id: string | null, label: string) => {
    const note = id === null ? undefined : notes.get(id);
    const r = note && records.find((x) => x.id === note.id && x.version === note.version);
    box.hidden = !r;
    if (!note || !r) return;
    const { $schema: _s, ...rest } = r as EquipmentRecord & { $schema?: string };
    const same = sha256Hex(canonicalJson(rest)) === note.digest;
    const list = el('ul');
    for (const [k, v] of behaviourRows(r.behaviour as Record<string, unknown>)) list.append(el('li', {}, `${k}: ${v}`));
    for (const f of r.failures ?? []) list.append(el('li', {}, `${f.component ? `${f.component} ` : ''}${t.equipmentMtbf} ${quantityText(f.mtbf)} s, ${t.equipmentMttr} ${quantityText(f.mttr)} s`));
    box.replaceChildren(
      el('b', {}, `${t.equipmentRecord}: ${label || note.node}`),
      el('div', {}, `${r.name} (${r.id} ${r.version}, ${r.class})`),
      list,
      el('div', { class: 'muted' }, `${r.basis.confidence}: ${r.basis.source}`),
      el('div', {}, `${MARK[same ? 'pass' : 'fail']} ${same ? t.equipmentSame : t.equipmentChanged}`),
    );
  };
  return { box, show };
}

/**
 * The evidence panel: the proof's verdict, checks and figures, and a button
 * that runs the reference run again in this tab and compares its fingerprint
 * and KPIs with the proof's. The digest is not a signature (whoever edits a
 * proof can compute a new one), so nothing is shown as passing until the
 * viewer has re-run it; the figures over the other seeds stay the proof's own.
 */
function proofPanel(proof: Proof, { scenario: spec, operations }: SceneData, t: Strings, locale: string, build: Build): HTMLElement {
  const box = el('details', { id: 'proof' });
  const s = proof.settings;
  const { digest: _d, ...rest } = proof;
  // Catches a proof changed by mistake, not an edit whose author computed a new digest: that needs the re-run.
  const intact = sha256Hex(canonicalJson(rest)) === proof.digest;
  // A proof with an operations file is of both, and one without is of the scenario alone.
  const mine = scenarioDigest(spec) === proof.scenario.digest && proof.operations?.digest === (operations && scenarioDigest(operations));
  const ok = intact && mine;
  const word = { pass: t.evidencePass, warn: t.evidenceWarn, fail: t.evidenceFail };
  const says = ` (${t.evidenceProofSays} ${word[proof.verdict]})`;
  const failed = `${MARK.fail} ${t.evidence}: ${t.evidenceFail}`;
  // A KPI as the KPI box shows it: by the scenario's unit for it (percent, count), in the page's locale.
  const units = new Map([...(spec.kpis ?? []), ...(operations?.kpis ?? [])].map((k) => [k.name, k.utilisation !== undefined ? ('percent' as const) : k.count !== undefined ? ('count' as const) : undefined]));
  const fmt = (name: string, v: number) => formatKpi(v, units.get(name), locale);
  const head = el('summary', {}, ok ? `${MARK.skip} ${t.evidence}: ${t.evidenceNotRerun}${says}` : failed);
  box.append(head);
  const body = el('div', { class: 'body' });
  const list = el('ul');
  const line = (mark: string, text: string) => list.append(el('li', {}, `${mark} ${text}`));
  if (!intact) line(MARK.fail!, t.evidenceChanged);
  if (!mine) line(MARK.fail!, t.evidenceOtherScenario);
  line(MARK[proof.determinism.status]!, proof.determinism.detail);
  for (const c of proof.checks) line(MARK[c.status]!, `${c.name}: ${c.detail}`);
  for (const k of proof.kpis) line('·', `${k.name}: ${fmt(k.name, k.mean)}${k.half !== null ? ` ± ${fmt(k.name, k.half)} (${Math.round(s.level * 100)}%, ${k.n} ${t.evidenceSeeds})` : ''}`);
  list.append(el('li', { class: 'muted' }, t.evidenceOwnFigures));
  for (const l of proof.limits) list.append(el('li', { class: 'muted' }, l));
  const check = el('button', { type: 'button' }, t.evidenceCheck);
  const result = el('div', { role: 'status' });
  check.onclick = () => {
    check.disabled = true;
    result.textContent = t.evidenceRunning;
    const sim = new Simulation({ seed: proof.reference.seed, dt: spec.dt, streams: spec.streams });
    const built = build(sim, spec);
    const slice = () => {
      const end = performance.now() + 30;
      while (sim.time + sim.dt / 2 < s.duration && performance.now() < end) sim.advanceTo(s.duration, 200);
      if (sim.time + sim.dt / 2 < s.duration) {
        result.textContent = `${t.evidenceRunning} ${Math.floor((100 * sim.time) / s.duration)}%`;
        return void setTimeout(slice, 0);
      }
      const kpis = Object.fromEntries(built.kpis.map((k) => [k.name, k.value(sim)]));
      // The fingerprint, and the reference run's KPIs as the proof records them (canonicalJson writes a value that is not finite as null, as the proof does).
      const same = ok && runFingerprint(sim, kpis) === proof.reference.fingerprint && canonicalJson(kpis) === canonicalJson(proof.reference.kpis);
      result.textContent = `${MARK[same ? 'pass' : 'fail']} ${same ? t.evidenceSame : t.evidenceDifferent} ${t.evidenceThisRun} ${Object.entries(kpis).map(([k, v]) => `${k} ${fmt(k, v)}`).join(', ')}.`;
      // Only the reference run was repeated: the verdict stays the proof's word.
      head.textContent = same ? `${MARK.pass} ${t.evidence}: ${t.evidenceRerunSame}${says}` : failed;
      check.disabled = false;
    };
    setTimeout(slice, 0);
  };
  body.append(list, check, result, el('div'), el('code', {}, `scenario ${proof.scenario.digest.slice(0, 16)}…${proof.operations ? ` operations ${proof.operations.digest.slice(0, 16)}…` : ''} proof ${proof.digest.slice(0, 16)}… engine ${proof.engine}`));
  box.append(body);
  return box;
}
