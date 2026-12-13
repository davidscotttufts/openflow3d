// The evidence a page can carry, for scene-evidence.js only: the proof panel
// (verdict, checks, figures, and a rerun of the reference run in this tab) and
// the equipment card (the OpenEBF record of a clicked node). Pages without a
// proof or records use scene.js, which leaves all of this out.
import { buildScenario } from '../scenario/build.js';
import { canonicalJson, runFingerprint, scenarioDigest, sha256Hex } from '../scenario/fingerprint.js';
import { Simulation } from '../core/simulation.js';
import type { Proof } from '../ai/proof.js';
import type { ScenarioSpec } from '../scenario/spec.js';
import type { EquipmentRecord } from '../scenario/equipment.js';
import type { FlowView } from '../three/view.js';
import type { Strings } from '../three/strings.js';
import type { SceneData } from './scene-data.js';
import { el, formatKpi } from './mount.js';

/** Adds the proof panel and the equipment card a page's data asks for (MountOptions.evidence). */
export function showEvidence(data: SceneData, view: FlowView, t: Strings): void {
  const spec = data.scenario;
  if (data.proof) document.body.append(proofPanel(data.proof, spec, t));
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
    for (const f of r.failures ?? []) list.append(el('li', {}, `${f.component ? `${f.component} ` : ''}MTBF ${quantityText(f.mtbf)} s, MTTR ${quantityText(f.mttr)} s`));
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
function proofPanel(proof: Proof, spec: ScenarioSpec, t: Strings): HTMLElement {
  const box = el('details', { id: 'proof' });
  const s = proof.settings;
  const { digest: _d, ...rest } = proof;
  // Catches a proof changed by mistake, not an edit whose author computed a new digest: that needs the re-run.
  const intact = sha256Hex(canonicalJson(rest)) === proof.digest;
  const mine = scenarioDigest(spec) === proof.scenario.digest;
  const ok = intact && mine;
  const head = el('summary', {}, ok ? `${MARK.skip} ${t.evidence}: not re-run yet (the proof says ${proof.verdict})` : `${MARK.fail} ${t.evidence}: fail`);
  box.append(head);
  const body = el('div', { class: 'body' });
  const list = el('ul');
  const line = (mark: string, text: string) => list.append(el('li', {}, `${mark} ${text}`));
  if (!intact) line(MARK.fail!, 'This proof was changed after it was written: its figures cannot be trusted.');
  if (!mine) line(MARK.fail!, 'This proof is for another scenario than the one in this page.');
  line(MARK[proof.determinism.status]!, proof.determinism.detail);
  for (const c of proof.checks) line(MARK[c.status]!, `${c.name}: ${c.detail}`);
  for (const k of proof.kpis) line('·', `${k.name}: ${formatKpi(k.mean)}${k.half !== null ? ` ± ${formatKpi(k.half)} (${Math.round(s.level * 100)}%, ${k.n} seeds)` : ''}`);
  list.append(el('li', { class: 'muted' }, `These are the proof's figures. The button re-runs seed ${proof.reference.seed} here; openflow3d verify re-runs every seed.`));
  for (const l of proof.limits) list.append(el('li', { class: 'muted' }, l));
  const check = el('button', { type: 'button' }, t.evidenceCheck);
  const result = el('div', { role: 'status' });
  check.onclick = () => {
    check.disabled = true;
    result.textContent = t.evidenceRunning;
    const sim = new Simulation({ seed: proof.reference.seed, dt: spec.dt, streams: spec.streams });
    const built = buildScenario(sim, spec);
    const slice = () => {
      const end = performance.now() + 30;
      while (sim.time + sim.dt / 2 < s.duration && performance.now() < end) sim.advanceTo(s.duration, 200);
      if (sim.time + sim.dt / 2 < s.duration) {
        result.textContent = `${t.evidenceRunning} ${Math.floor((100 * sim.time) / s.duration)}%`;
        return void setTimeout(slice, 0);
      }
      const kpis = Object.fromEntries(built.kpis.map((k) => [k.name, k.value(sim)]));
      // The fingerprint, and the reference run's KPIs as the proof records them (not finite: null).
      const same =
        ok &&
        runFingerprint(sim, kpis) === proof.reference.fingerprint &&
        canonicalJson(Object.fromEntries(Object.entries(kpis).map(([k, v]) => [k, Number.isFinite(v) ? v : null]))) === canonicalJson(proof.reference.kpis);
      result.textContent = `${MARK[same ? 'pass' : 'fail']} ${same ? t.evidenceSame : t.evidenceDifferent} Seed ${proof.reference.seed} here: ${Object.entries(kpis).map(([k, v]) => `${k} ${formatKpi(v)}`).join(', ')}.`;
      // Only the reference run was repeated: the verdict stays the proof's word.
      head.textContent = same ? `${MARK.pass} ${t.evidence}: seed ${proof.reference.seed} re-run here, same (the proof says ${proof.verdict})` : `${MARK.fail} ${t.evidence}: fail`;
      check.disabled = false;
    };
    setTimeout(slice, 0);
  };
  body.append(list, check, result, el('div', {}, ''), el('code', {}, `scenario ${proof.scenario.digest.slice(0, 16)}… proof ${proof.digest.slice(0, 16)}… engine ${proof.engine}`));
  box.append(body);
  return box;
}
