// Runtime for pages made by `openflow3d build`: reads the embedded scene, shows
// it, and installs window.render(t) for frame-by-frame capture. No network.
import { assembledTimeline } from '../scenario/assemble.js';
import type { ScenarioSpec } from '../scenario/spec.js';
import type { HeatKind } from '../core/monitor.js';
import { FlowView } from '../three/view.js';
import type { BuiltScenario } from '../scenario/build.js';
import type { CheckpointOptions, Timeline } from '../core/timeline.js';
import type { EquipmentRenderer } from '../three/equipment.js';
import { type RenderHookOptions, installRenderHook } from '../three/render-hook.js';
import type { serveEmbed } from '../embed/scene-side.js';
import type { ModelLibrary, ModelSource, loadModels } from '../three/models.js';
import { darkTheme } from '../three/theme.js';
import { type Strings, clock, defaultStrings, validLocale } from '../three/strings.js';
import type { SceneData } from './scene-data.js';
import type { KpiUnit } from '../core/export.js';
import { sceneWork } from './budget.js';
// Aisles' front lanes, banded and climbing shuttles and deep racks, for every page script that runs a scenario.
import './aisle-stages.js';

const PALETTE = [0x2f6fd6, 0x0f9d8a, 0x8a4fd1, 0xd1662f, 0xc23b6c, 0x5c8a1f, 0x1f7a9c, 0xa8781a];

const bytes = (b64: string): ArrayBuffer => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)).buffer;

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, text?: string): HTMLElementTagNameMap[K] {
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
  /**
   * Shows a page's proof and equipment records (src/standalone/evidence.ts).
   * Only scene-evidence.js passes it: pages without a proof or records leave it
   * out, keeping the panels, hashing and the in-browser rerun out of their scripts.
   */
  evidence?: (data: SceneData, view: FlowView, t: Strings) => void;
  /**
   * Puts the scene's cinema script on the view (src/standalone/film.ts): it
   * installs the render contract itself, and may add a camera control to the
   * bar. Only scene-cinema.js passes it.
   */
  cinema?: (data: SceneData, view: FlowView, o: { capture: boolean; hook: RenderHookOptions; ready: Promise<unknown> }) => ((bar: HTMLElement) => void) | null;
  /**
   * Runs the scenario together with its operations file, draws what that adds
   * and may add controls to the bar. Only scene-operations.js passes it.
   */
  site?: (checkpoints: CheckpointOptions) => { timeline: Timeline<BuiltScenario>; renderers: EquipmentRenderer[]; added: (view: FlowView, bar: HTMLElement) => void };
}

/** Show a scene (scenario, optional models and view settings) in the page: #view plus controls. */
export function mountScene(data: SceneData, opts: MountOptions = {}): FlowView {
  const capture = !!opts.capture;
  if (capture) document.body.classList.add('capture');
  const spec = data.scenario;
  const duration = spec.duration ?? 3600;
  const checkpoints = { every: Math.max(60, duration / 8), keep: 8, horizon: duration };
  const site = opts.site?.(checkpoints);
  const timeline = site?.timeline ?? assembledTimeline(spec, { checkpoints });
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
    renderers: site?.renderers,
    speed: data.view?.speed ?? 10,
    lighting: data.view?.lighting,
    heat: data.view?.heat ?? null,
    // The warm-up runs below in slices, so the page paints and answers at once.
    autoplay: autoplay && !(warmup > 0),
    maxStepsPerFrame,
    bottlenecks: data.view?.bottlenecks ?? false,
    theme: data.view?.dark ? darkTheme : undefined,
    strings: textStrings(data.strings, data.lang),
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
  const mode = data.view?.view;
  if (mode === 'ride') {
    // Ride the first load in the system, once there is one.
    const off = view.on('frame', () => {
      const l = view.sim.loads.next().value;
      if (l) off(), view.select(l.id), view.setView('ride');
    });
  } else if (mode && mode !== 'orbit') view.setView(mode);
  (globalThis as unknown as { view: FlowView }).view = view;
  if (warmup > 0) warmUp(view, timeline, warmup, autoplay, view.strings.warmingUp);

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
  const hook = { ready: capture ? ready : undefined, duration };
  const film = data.cinema && opts.cinema ? opts.cinema(data, view, { capture, hook, ready }) : undefined;
  if (film === undefined) installRenderHook(view, hook);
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
  film?.(bar);
  site?.added(view, bar);
  const kpis = el('div', { id: 'kpis', role: 'region', 'aria-label': t.keyFigures });
  // Every part of the page sits in a landmark: the toolbar in a banner, the scene in <main> (the page shell).
  const header = el('header');
  header.append(bar);
  document.body.append(header, kpis);
  if (opts.evidence && !capture) opts.evidence(data, view, t);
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
  // Numbers follow strings.locale, else the page's language (textStrings), else en-US.
  const locale = t.locale || 'en-US';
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

/** Entity-steps one frame may take (see maxStepsPerFrame in mountScene). */
const FRAME_WORK = 200_000;

/**
 * Run the scenario's warm-up in slices of about 30 ms, with a progress line
 * (role=status), then play if the page autoplays. Seeking, playing or closing
 * the view stops it: the viewer took over.
 */
function warmUp(view: FlowView, timeline: Timeline<BuiltScenario>, until: number, autoplay: boolean, text: string): void {
  const note = el('div', { role: 'status', class: 'of3d-warmup' });
  note.style.cssText = 'position:absolute;left:16px;padding:8px 12px;border-radius:8px;font:13px system-ui;background:#11161c14';
  document.body.append(note);
  let chunk = 50;
  let at = view.sim.time;
  const show = () => {
    // Above the heat legend while that is shown (both sit bottom left). The legend is
    // four lines of fixed-size text, 80 px tall, 12 px up: the line goes 12 px above it.
    note.style.bottom = view.heat ? '104px' : '16px';
    note.textContent = `${text}: ${clock(at)} / ${clock(until)} (${Math.floor((100 * at) / until)}%)`;
  };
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
      show();
      setTimeout(slice, 0);
    } else {
      note.remove();
      if (autoplay) view.play();
    }
  };
  show();
  setTimeout(slice, 0);
}

/** The plain-text entries of a page's `strings` (functions can't travel in JSON). */
function textStrings(given: Record<string, string> = {}, lang?: string): Partial<Strings> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(given)) {
    // Entries that format values are functions: text can't replace them here.
    if (typeof v === 'string' && typeof (defaultStrings as unknown as Record<string, unknown>)[k] !== 'function') out[k] = v;
    else if (k in defaultStrings) console.warn(`openflow3d: strings.${k} is formatted by code and can't be set from page JSON; ignored`);
    else out[k] = v; // unknown: FlowView warns about it
  }
  // Without a locale, numbers (the KPI box, the heat legend) follow the page's language.
  if (!out.locale && validLocale(lang)) out.locale = lang;
  return out as Partial<Strings>;
}
