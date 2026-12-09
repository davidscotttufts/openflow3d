// Runtime for pages made by `openflow3d build`: reads the embedded scene, shows
// it, and installs window.render(t) for frame-by-frame capture. No network.
import { buildScenario, scenarioTimeline } from '../scenario/build.js';
import { canonicalJson, runFingerprint, scenarioDigest, sha256Hex } from '../scenario/fingerprint.js';
import { Simulation } from '../core/simulation.js';
import type { Proof } from '../ai/proof.js';
import type { ScenarioSpec } from '../scenario/spec.js';
import type { EquipmentRecord } from '../scenario/equipment.js';
import type { HeatKind } from '../core/monitor.js';
import { FlowView } from '../three/view.js';
import { installRenderHook } from '../three/render-hook.js';
import type { serveEmbed } from '../embed/scene-side.js';
import type { ModelLibrary, ModelSource, loadModels } from '../three/models.js';
import { darkTheme } from '../three/theme.js';
import { type Strings, clock, defaultStrings, validLocale } from '../three/strings.js';
import type { SceneData } from './scene-data.js';
import type { KpiUnit } from '../core/export.js';
import { sceneWork } from './budget.js';

const PALETTE = [0x2f6fd6, 0x0f9d8a, 0x8a4fd1, 0xd1662f, 0xc23b6c, 0x5c8a1f, 0x1f7a9c, 0xa8781a];

function bytes(b64: string): ArrayBuffer {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out.buffer;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (text !== undefined) e.textContent = text;
  return e;
}

/**
 * A KPI value as text, by its `unit`, with the number conventions of `locale`
 * (a BCP 47 tag; default en-US). Percent only for KPIs marked 'percent'; values
 * are never guessed to be percentages, so a rate of 0.5 per hour shows as 0.5,
 * not 50%.
 */
export function formatKpi(v: number, unit?: KpiUnit, locale = 'en-US'): string {
  if (!Number.isFinite(v)) return '—';
  if (unit === 'percent') return new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 0 }).format(v);
  if (unit === 'count') return new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(Math.round(v));
  if (Math.abs(v) < 10 && v % 1 !== 0) return new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(v);
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(Math.round(v));
}

export interface MountOptions {
  /** Hide the controls and wait for models before render(t) (video capture). */
  capture?: boolean;
  /**
   * Answers an embedding host's postMessage control messages: scene.js passes
   * serveEmbed; pages that never answer them leave it out, keeping it out of
   * their scripts.
   */
  embed?: typeof serveEmbed;
  /**
   * Loads the scene's embedded models. Pages whose scenes can carry models
   * (scene.js, openwop-viewer.js) pass it; the others (view.js, mcp-app.js) never
   * get models and leave it out, which keeps the glTF and meshopt decoders out
   * of their scripts.
   */
  loadModels?: typeof loadModels;
}

/** Show a scene (scenario, optional models and view settings) in the page: #view plus controls. */
export function mountScene(data: SceneData, opts: MountOptions = {}): FlowView {
  const capture = !!opts.capture;
  if (capture) document.body.classList.add('capture');
  const spec = data.scenario;
  const duration = spec.duration ?? 3600;
  const timeline = scenarioTimeline(spec, { checkpoints: { every: Math.max(60, duration / 8), keep: 8, horizon: duration } });
  const warmup = capture ? 0 : spec.warmup ?? 0;
  const autoplay = !capture && (data.view?.autoplay ?? true);
  // Steps per frame scale down with the scene's moving parts, so one frame of
  // a big scene at 200× stays a fraction of a second (5000 for small scenes, as before).
  const maxStepsPerFrame = Math.max(50, Math.min(5000, Math.floor(FRAME_WORK / Math.max(1, sceneWork(spec).entities))));

  // Colour loads by destination: one colour per destination id.
  const colours = new Map<string, number>();
  const view = new FlowView({
    container: document.getElementById('view')!,
    source: timeline,
    speed: data.view?.speed ?? 10,
    lighting: data.view?.lighting,
    heat: data.view?.heat ?? null,
    // The warm-up runs below in slices, so the page paints and answers at once.
    autoplay: autoplay && !(warmup > 0),
    maxStepsPerFrame,
    bottlenecks: data.view?.bottlenecks ?? false,
    theme: data.view?.dark ? darkTheme : undefined,
    strings: textStrings(data.strings),
    colorOf: (l) => {
      if (!l.dest) return undefined;
      let c = colours.get(l.dest);
      if (c === undefined) {
        c = PALETTE[colours.size % PALETTE.length]!;
        colours.set(l.dest, c);
      }
      return c;
    },
  });
  if (data.view?.view === 'plan') view.setView('plan');
  (globalThis as unknown as { view: FlowView }).view = view;
  if (warmup > 0) warmUp(view, timeline, warmup, autoplay);

  // Models, from embedded files.
  let ready: Promise<unknown> = Promise.resolve();
  if (data.models && Object.keys(data.models).length) {
    if (!opts.loadModels) throw new Error('openflow3d: this page cannot show models');
    const load = opts.loadModels;
    const files = new Map<string, ArrayBuffer>();
    const file = (name: string): ModelSource => {
      let b = files.get(name);
      if (!b) {
        const b64 = data.files?.[name];
        if (!b64) throw new Error(`openflow3d: missing embedded file ${name}`);
        b = bytes(b64);
        files.set(name, b);
      }
      return b;
    };
    const slots = Object.fromEntries(
      Object.entries(data.models).map(([slot, m]) => [slot, { ...m, src: file(m.src), lod: m.lod?.map((x) => ({ distance: x.distance, src: x.src === null ? null : file(x.src) })) }]),
    );
    ready = load(slots, { meshopt: !!data.meshopt })
      .then((lib: ModelLibrary) => view.setModels(lib))
      .catch((e) => console.error('openflow3d: models failed to load', e));
  }
  installRenderHook(view, { ready: capture ? ready : undefined, duration });
  if (opts.embed) opts.embed(view, { title: data.title, duration, kpis: timeline.context.kpis, ready });

  // Interface: title, controls, KPIs.
  document.title = data.title;
  if (data.lang) document.documentElement.lang = data.lang;
  const t = view.strings;
  const bar = el('div', { id: 'bar', role: 'toolbar', 'aria-label': t.controls });
  const title = el('strong', {}, data.title);
  const play = el('button', { type: 'button' }, t.pause);
  const time = el('span', { id: 'clock' }, '00:00:00');
  const seek = el('input', { type: 'range', min: '0', max: String(duration), step: '1', value: '0', 'aria-label': t.seek });
  const group = (label: string, items: [string, () => void, () => boolean][]) => {
    const g = el('span', { class: 'group', role: 'group', 'aria-label': label });
    g.append(el('span', { class: 'label' }, label));
    const buttons = items.map(([text, fn, on]) => {
      const b = el('button', { type: 'button', 'aria-pressed': 'false' }, text);
      b.onclick = () => {
        fn();
        sync();
      };
      return { b, on };
    });
    for (const x of buttons) g.append(x.b);
    return { g, buttons };
  };
  const speeds = group(
    t.speedGroup,
    [1, 10, 50, 200].map((s) => [`${s}×`, () => ((view.speed = s), view.playing || view.play()), () => view.speed === s]),
  );
  const views = group(t.viewGroup, [
    [t.view3D, () => view.setView('orbit'), () => view.view === 'orbit'],
    [t.viewPlanShort, () => view.setView('plan'), () => view.view === 'plan'],
    [t.viewWalkShort, () => view.setView('walk'), () => view.view === 'walk'],
  ]);
  const heats = group(
    t.heatGroup,
    ([null, 'congestion', 'utilisation'] as (HeatKind | null)[]).map((k) => [k === null ? t.heatOff : k === 'congestion' ? t.heatConveyors : t.heatEquipment, () => view.setHeat(k), () => view.heat === k]),
  );
  play.onclick = () => {
    view.playing ? view.pause() : view.play();
    sync();
  };
  seek.oninput = () => view.seek(Number(seek.value));
  bar.append(title, play, time, seek, speeds.g, views.g, heats.g);
  const kpis = el('div', { id: 'kpis', role: 'region', 'aria-label': t.keyFigures });
  // Every part of the page sits in a landmark: the toolbar in a banner, the scene in <main> (the page shell).
  const header = el('header');
  header.append(bar);
  document.body.append(header, kpis);
  if (data.proof && !capture) document.body.append(proofPanel(data.proof, spec, t));
  if (data.equipment?.length && spec.equipment?.length && !capture) {
    const card = equipmentCard(data.equipment, spec, t);
    document.body.append(card.box);
    // A station's operator stands on it, so a click there picks the operator: show the station's record.
    view.on('pick', (p) => card.show(p?.kind === 'equipment' ? p.id : p?.kind === 'rider' ? (view.riders.find((r) => r.id === p.id)?.node ?? null) : null, p?.kind === 'equipment' ? p.label : ''));
  }
  const all = [...speeds.buttons, ...views.buttons, ...heats.buttons];
  function sync() {
    play.textContent = view.playing ? t.pause : t.play;
    for (const x of all) {
      x.b.classList.toggle('on', x.on());
      x.b.setAttribute('aria-pressed', String(x.on()));
    }
  }
  sync();

  const kpiDefs = timeline.context.kpis;
  // Numbers follow strings.locale, else the page's language, else en-US.
  const locale = validLocale(t.locale) ? t.locale : validLocale(data.lang) ? data.lang : 'en-US';
  let last = 0;
  view.on('frame', () => {
    const now = performance.now();
    if (view.playing && now - last < 250) return;
    last = now;
    const sim = view.sim;
    time.textContent = clock(sim.time);
    if (document.activeElement !== seek) seek.value = String(Math.min(duration, Math.floor(sim.time)));
    kpis.replaceChildren(
      ...timeline.context.kpis.map((k) => {
        const row = el('div');
        row.append(el('span', {}, k.name), el('b', {}, formatKpi(k.value(sim), k.unit, locale)));
        return row;
      }),
    );
    kpis.hidden = !kpiDefs.length;
    sync();
  });
  return view;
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
 * with the proof's, so the viewer need not take the figures on trust.
 */
function proofPanel(proof: Proof, spec: ScenarioSpec, t: Strings): HTMLElement {
  const box = el('details', { id: 'proof' });
  const s = proof.settings;
  const { digest: _d, ...rest } = proof;
  // The proof's own digest covers every figure shown here: a figure edited in the page no longer matches it.
  const intact = sha256Hex(canonicalJson(rest)) === proof.digest;
  const mine = scenarioDigest(spec) === proof.scenario.digest;
  const ok = intact && mine;
  box.append(el('summary', {}, `${MARK[ok ? proof.verdict : 'fail']} ${t.evidence}: ${ok ? proof.verdict : 'fail'}`));
  const body = el('div', { class: 'body' });
  const list = el('ul');
  const line = (mark: string, text: string) => list.append(el('li', {}, `${mark} ${text}`));
  if (!intact) line(MARK.fail!, 'This proof was changed after it was written: its figures cannot be trusted.');
  if (!mine) line(MARK.fail!, 'This proof is for another scenario than the one in this page.');
  line(MARK[proof.determinism.status]!, proof.determinism.detail);
  for (const c of proof.checks) line(MARK[c.status]!, `${c.name}: ${c.detail}`);
  for (const k of proof.kpis) line('·', `${k.name}: ${formatKpi(k.mean)}${k.half !== null ? ` ± ${formatKpi(k.half)} (${Math.round(s.level * 100)}%, ${k.n} seeds)` : ''}`);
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
      const same = runFingerprint(sim, Object.fromEntries(built.kpis.map((k) => [k.name, k.value(sim)]))) === proof.reference.fingerprint;
      result.textContent = `${MARK[same ? 'pass' : 'fail']} ${same ? t.evidenceSame : t.evidenceDifferent}`;
      check.disabled = false;
    };
    setTimeout(slice, 0);
  };
  body.append(list, check, result, el('div', {}, ''), el('code', {}, `scenario ${proof.scenario.digest.slice(0, 16)}… proof ${proof.digest.slice(0, 16)}… engine ${proof.engine}`));
  box.append(body);
  return box;
}

/** Entity-steps one frame may take (see maxStepsPerFrame in mountScene). */
const FRAME_WORK = 200_000;

/**
 * Run the scenario's warm-up in slices of about 30 ms, with a progress line
 * (role=status), then play if the page autoplays. Seeking, playing or closing
 * the view stops it: the viewer took over.
 */
function warmUp(view: FlowView, timeline: ReturnType<typeof scenarioTimeline>, until: number, autoplay: boolean): void {
  const note = el('div', { role: 'status', class: 'of3d-warmup' });
  note.style.cssText = 'position:absolute;left:16px;bottom:16px;padding:8px 12px;border-radius:8px;font:13px system-ui;background:#11161c14';
  document.body.append(note);
  let chunk = 50;
  let at = view.sim.time;
  const slice = () => {
    // Stop when the view was closed (or its page cleared), played or seeked.
    if (!note.isConnected || view.playing || view.sim.time !== at) return note.remove();
    const sim = timeline.sim;
    const end = performance.now() + 30;
    while (sim.time < until - sim.dt / 2 && performance.now() < end) {
      const t0 = performance.now();
      timeline.seek(Math.min(until, sim.time + chunk * sim.dt));
      // Aim for chunks of about 5 ms.
      chunk = Math.max(1, Math.min(100_000, Math.round((chunk * 5) / Math.max(0.1, performance.now() - t0))));
    }
    try {
      view.seek(timeline.sim.time);
    } catch {
      return note.remove(); // disposed
    }
    at = view.sim.time;
    if (at < until - sim.dt / 2) {
      note.textContent = `Warming up: ${clock(at)} of ${clock(until)} (${Math.floor((100 * at) / until)}%)`;
      setTimeout(slice, 0);
    } else {
      note.remove();
      if (autoplay) view.play();
    }
  };
  note.textContent = `Warming up: ${clock(0)} of ${clock(until)} (0%)`;
  setTimeout(slice, 0);
}

/** The plain-text entries of a page's `strings` (functions can't travel in JSON). */
function textStrings(given: Record<string, string> | undefined): Partial<Strings> | undefined {
  if (!given) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(given)) {
    // Entries that format values are functions: text can't replace them here.
    if (typeof v === 'string' && typeof (defaultStrings as unknown as Record<string, unknown>)[k] !== 'function') out[k] = v;
    else if (k in defaultStrings) console.warn(`openflow3d: strings.${k} is formatted by code and can't be set from page JSON; ignored`);
    else out[k] = v; // unknown: FlowView warns about it
  }
  return out as Partial<Strings>;
}
