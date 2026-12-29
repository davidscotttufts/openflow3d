// openflow3d/editor/three (experimental): the layout editor in the browser.
// A plan of the layout drawn in SVG over a FlowView in plan view, a palette,
// an item list, a properties panel from the scenario schema, live problems,
// and Run, which plays the edited layout in the same place. Everything it
// changes goes through LayoutModel (./model.ts): this file only turns pointer
// and key events into model calls and draws the model.
import '../core/aisle-stages.js';
import { WebGLRenderer } from 'three';
import { Simulation } from '../core/simulation.js';
import { buildScenario } from '../scenario/build.js';
import type { NodeSpec, Point } from '../scenario/spec.js';
import { clock } from '../three/strings.js';
import { FlowView, type FlowViewOptions, type ViewMode } from '../three/view.js';
import { type FieldSpec, fieldText, parseField } from './fields.js';
import { type XZ, dist, tracePath } from './geometry.js';
import { type EditorIssue, type Hit, LayoutModel, type LayoutModelOptions, TrackDraft } from './model.js';
import { type PaletteKind, extraPaletteKind, paletteKinds } from './palette.js';
import { type EditorStrings, editorStrings } from './strings.js';
import { Viewport } from './viewport.js';

/**
 * What the editor needs of a FlowView (a fake one will do in tests). When the
 * view also has `pause`, `playing`, `speed`, `view` and `on` (a FlowView does),
 * the run controls use them.
 */
export type EditorView = Pick<FlowView, 'plan' | 'controls' | 'renderAt' | 'setView' | 'dispose' | 'play' | 'time'>;
/** The view as the run controls use it: the extra parts are there on a FlowView. */
type Ctl = EditorView & Partial<Pick<FlowView, 'pause' | 'playing' | 'speed' | 'view' | 'on'>>;

/** Options of `mountLayoutEditor`. */
export interface LayoutEditorOptions extends LayoutModelOptions {
  /** The scenario to edit (an object or JSON text). Default: a small starting layout. */
  scenario?: unknown;
  /** A model to edit instead (its own options apply). */
  model?: LayoutModel;
  /** Text, for translation. */
  strings?: Partial<EditorStrings>;
  /** Draw the layout in 3D under the plan (a FlowView in plan view). Default true. */
  preview?: boolean;
  /** Options for the FlowViews it makes (models, lighting, theme, …); `container`, `source` and `renderer` are its own. */
  viewOptions?: Partial<Omit<FlowViewOptions, 'container' | 'source' | 'renderer'>>;
  /** Makes a view; default `new FlowView(options)` on a WebGL renderer the editor keeps (given your own, no renderer is passed unless `shareRenderer`). */
  createView?: (options: FlowViewOptions) => EditorView;
  /**
   * With your own `createView`: pass it the editor's WebGL renderer as
   * `options.renderer`, so every view it makes shares one WebGL context, and
   * `dispose()` releases it. Default false (no renderer is passed).
   */
  shareRenderer?: boolean;
  /**
   * Which of its own panels to show: the toolbar, the palette and the side
   * panel (items, properties, problems). Default all; `false` leaves one out,
   * for a host app that drives the editor through its handle and model.
   */
  parts?: { toolbar?: boolean; palette?: boolean; side?: boolean };
  /**
   * Light (default) or dark colours for its panels and plan. Either is
   * restyled by the `--of3d-ed-*` CSS custom properties (docs/editor.md).
   * The 3D view's colours are `viewOptions.theme`.
   */
  theme?: 'light' | 'dark';
  /** Called after every change with the scenario as it is now. */
  onChange?: (scenario: LayoutModel['scenario']) => void;
  /** Called with a view the editor made just before it frees it (on a rebuild, `run`, `edit`, `restart` or `dispose`), while it still works: take your overlays off it here. */
  onViewDispose?: (view: EditorView) => void;
  /** Called when the 3D look while editing goes on or off (the V key, `look`, or the editor ending it). */
  onLook?: (on: boolean) => void;
  /** Called by Export with the JSON text; default: the browser downloads it as `<name>.json`. */
  onExport?: (json: string) => void;
  /** Milliseconds to wait after a change before rebuilding the 3D view and the build check. Default 250. */
  settle?: number;
}

/** A mounted layout editor. */
export interface LayoutEditor {
  readonly model: LayoutModel;
  readonly viewport: Viewport;
  /** Editing, or running the edited layout. */
  readonly mode: 'edit' | 'run';
  /** The tool the pointer uses: select and move, or draw a track. */
  readonly tool: 'select' | 'track';
  /** The FlowView shown now (under the plan, or running), if any. */
  readonly view: EditorView | null;
  setTool(tool: 'select' | 'track'): void;
  /** Run the edited layout in the same place. False (and the problems are shown) if it has errors. */
  run(): boolean;
  /** Back from running to editing. */
  edit(): void;
  /**
   * Running: start the run again from time 0, keeping the speed and the view.
   * False when not running (or the layout no longer builds). Play, pause,
   * speed, time and plan/3D are on `view`, a FlowView unless `createView` made
   * something else (`play()`, `pause()`, `speed`, `seek(t)`, `setView(mode)`).
   */
  restart(): boolean;
  /** True while the 3D look is on (editing, the preview in an orbit view). */
  readonly looking: boolean;
  /** Turn the 3D look on or off, as the V key does. Only while editing with a preview. */
  look(on: boolean): void;
  /** Show the whole layout. */
  fit(): void;
  /** Rebuild the 3D view and the build check now, instead of after `settle` ms. */
  flush(): void;
  /** Remove everything it added and stop. */
  dispose(): void;
}

const SVG = 'http://www.w3.org/2000/svg';
let editors = 0;

const CSS = `
.of3d-ed{display:grid;grid-template-rows:auto 1fr;height:100%;min-height:420px;font:13px/1.35 system-ui,sans-serif;color:var(--of3d-ed-text,#1d2733);background:var(--of3d-ed-bg,#f4f6f8)}
.of3d-ed[data-theme=dark]{--of3d-ed-text:#e3e8ee;--of3d-ed-bg:#12171d;--of3d-ed-panel:#1b222b;--of3d-ed-line:#3a4552;--of3d-ed-muted:#a7b2be;--of3d-ed-stage:#0e1319;--of3d-ed-grid:#56626f;--of3d-ed-ink:#d5dde6;--of3d-ed-accent:#2f74d0;--of3d-ed-error:#ff8a80;--of3d-ed-warning:#f2b84b;--of3d-ed-warning-text:#f2b84b;--of3d-ed-link:#93a0ae;--of3d-ed-paper:#1b222b}
.of3d-ed button,.of3d-ed input,.of3d-ed select,.of3d-ed textarea{font:inherit;color:inherit}
.of3d-ed-bar{display:flex;flex-wrap:wrap;gap:6px;align-items:center;padding:6px 8px;background:var(--of3d-ed-panel,#fff);border-bottom:1px solid var(--of3d-ed-line,#c9d1da)}
.of3d-ed-bar button,.of3d-ed-pal button,.of3d-ed-side button{border:1px solid #8a96a3;background:var(--of3d-ed-panel,#fff);border-radius:5px;padding:4px 9px;cursor:pointer}
.of3d-ed button[aria-pressed=true],.of3d-ed button[aria-current=true]{background:var(--of3d-ed-accent,#1f5fae);border-color:var(--of3d-ed-accent,#1f5fae);color:#fff}
.of3d-ed button:disabled{opacity:.55;cursor:default}
.of3d-ed :focus-visible{outline:3px solid #f0a000;outline-offset:1px}
.of3d-ed-sep{width:1px;align-self:stretch;background:var(--of3d-ed-line,#c9d1da);margin:0 2px}
.of3d-ed-main{display:grid;grid-template-columns:auto 1fr auto;grid-row:2;min-height:0}
.of3d-ed-pal{display:flex;flex-direction:column;gap:4px;padding:8px;background:var(--of3d-ed-panel,#fff);border-right:1px solid var(--of3d-ed-line,#c9d1da);overflow:auto}
.of3d-ed-pal h2,.of3d-ed-side h2{font-size:12px;text-transform:uppercase;letter-spacing:.04em;margin:2px 0 4px;color:var(--of3d-ed-muted,#46525e)}
.of3d-ed-stage{grid-column:2;position:relative;min-height:0;overflow:hidden;background:var(--of3d-ed-stage,#e9edf1)}
.of3d-ed-stage>svg{position:absolute;inset:0;width:100%;height:100%;touch-action:none;z-index:2}
.of3d-ed-side{grid-column:3;width:300px;box-sizing:border-box;overflow:auto;background:var(--of3d-ed-panel,#fff);border-left:1px solid var(--of3d-ed-line,#c9d1da);padding:8px;display:flex;flex-direction:column;gap:12px}
.of3d-ed-side ul{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:2px;max-height:200px;overflow:auto}
.of3d-ed-side li button{width:100%;text-align:left}
.of3d-ed-field{display:flex;flex-direction:column;gap:2px;margin-bottom:6px}
.of3d-ed-field input,.of3d-ed-field select,.of3d-ed-field textarea{border:1px solid #8a96a3;border-radius:4px;padding:3px 5px;background:var(--of3d-ed-panel,#fff)}
.of3d-ed-field [aria-invalid=true]{border-color:#b3261e;border-width:2px}
.of3d-ed-field fieldset{border:0;padding:0;margin:0;display:flex;gap:4px}
.of3d-ed-field fieldset input{width:30%}
.of3d-ed-desc{color:var(--of3d-ed-muted,#46525e);font-size:12px}
.of3d-ed-err{color:var(--of3d-ed-error,#b3261e);font-size:12px}
.of3d-ed-warn{color:var(--of3d-ed-warning-text,#7a4d00);font-size:12px}
.of3d-ed-sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.of3d-ed[data-mode=run] .of3d-ed-pal,.of3d-ed[data-mode=run] .of3d-ed-side,.of3d-ed[data-mode=run] .of3d-ed-stage>svg,.of3d-ed[data-mode=run] [data-edit]{display:none}
.of3d-ed:not([data-mode=run]) [data-run],.of3d-ed[data-look] .of3d-ed-stage>svg{display:none}
.of3d-ed[data-look] .of3d-ed-pal,.of3d-ed[data-look] .of3d-ed-side{opacity:.5}
.of3d-ed-time{font-variant-numeric:tabular-nums}
`;

const KIND_MARK: Record<string, string> = { source: 'S', sink: 'K', crew: 'C' };
/** The plan's colours: `--of3d-ed-<key>` on the editor (or a parent), else these. */
const PLAN = { grid: '#9aa5b1', ink: '#2f3b47', accent: '#1f5fae', error: '#b3261e', warning: '#a86b00', link: '#5b6876', paper: '#fff' };
type PlanKey = keyof typeof PLAN;

/**
 * Mount a layout editor in `container` (give it a size). Change the layout
 * with the mouse or the keyboard, see problems as you go, Export the scenario
 * JSON, and Run it in the same place. Returns a handle; `dispose()` removes it.
 */
export function mountLayoutEditor(container: HTMLElement, options: LayoutEditorOptions = {}): LayoutEditor {
  if (!container || typeof (container as Partial<HTMLElement>).appendChild !== 'function') throw new TypeError(`mountLayoutEditor: container must be an HTML element, got ${String(container)}`);
  if (!options || typeof options !== 'object') throw new TypeError(`mountLayoutEditor: options must be an object, got ${String(options)}`);
  const t = editorStrings(options.strings, 'mountLayoutEditor');
  const model = options.model ?? new LayoutModel(options.scenario, options);
  if (!(model instanceof LayoutModel)) throw new TypeError('mountLayoutEditor: model must be a LayoutModel');
  const settle = options.settle ?? 250;
  if (!(typeof settle === 'number' && settle >= 0)) throw new RangeError(`mountLayoutEditor: settle must be milliseconds ≥ 0, got ${String(settle)}`);
  const preview = options.preview ?? true;
  const makeView = options.createView ?? ((o: FlowViewOptions) => new FlowView(o));
  const { theme, parts = {} } = options;
  if (theme !== undefined && theme !== 'light' && theme !== 'dark') throw new RangeError(`mountLayoutEditor: theme must be "light" or "dark", got ${String(theme)}`);
  const doc = container.ownerDocument;
  const uid = `of3d-ed-${++editors}`;
  const vp = new Viewport();

  // ------------------------------------------------------------ DOM
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, text?: string): HTMLElementTagNameMap[K] => {
    const e = doc.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    if (text !== undefined) e.textContent = text;
    return e;
  };
  const root = el('div', { class: 'of3d-ed', 'data-mode': 'edit', ...(theme && { 'data-theme': theme }) });
  const style = el('style', {}, CSS);
  const button = (label: string, onClick: () => void, attrs: Record<string, string> = {}) => {
    const b = el('button', { type: 'button', ...attrs }, label);
    b.addEventListener('click', onClick);
    return b;
  };
  const bar = el('div', { class: 'of3d-ed-bar', role: 'toolbar', 'aria-label': t.toolbar });
  const selectBtn = button(t.select, () => setTool('select'), { 'aria-pressed': 'true', 'data-edit': '' });
  const drawBtn = button(t.drawTrack, () => setTool('track'), { 'aria-pressed': 'false', 'data-edit': '' });
  const undoBtn = button(t.undo, () => undo(), { 'data-edit': '' });
  const redoBtn = button(t.redo, () => redo(), { 'data-edit': '' });
  const dupBtn = button(t.duplicate, () => model.selection && guard(() => model.duplicate(model.selection!)), { 'data-edit': '' });
  const turnBtn = button(t.rotate, () => model.selection && guard(() => model.rotate(model.selection!, 15)), { 'data-edit': '' });
  const delBtn = button(t.remove, () => removeSelected(), { 'data-edit': '' });
  const gridLabel = el('label', { 'data-edit': '' }, `${t.grid} `);
  const gridInput = el('input', { type: 'number', min: '0.05', step: '0.05', value: String(model.grid), style: 'width:5em' });
  gridLabel.append(gridInput);
  gridInput.addEventListener('change', () => {
    const v = Number(gridInput.value);
    if (v > 0) model.grid = v;
    else gridInput.value = String(model.grid);
  });
  const snapLabel = el('label', { 'data-edit': '' });
  const snapInput = el('input', { type: 'checkbox' });
  snapInput.checked = model.snap;
  snapLabel.append(snapInput, ` ${t.snap}`);
  snapInput.addEventListener('change', () => (model.snap = snapInput.checked));
  const tip = (label: string, k: string) => ({ 'aria-label': label, title: `${label} (${k})` });
  const zoomInBtn = button('+', () => zoomKey(1.25), { ...tip(t.zoomIn, '+'), 'data-edit': '' });
  const zoomOutBtn = button('−', () => zoomKey(0.8), { ...tip(t.zoomOut, '−'), 'data-edit': '' });
  const fitBtn = button(t.fit, () => fit(), { title: `${t.fit} (F)`, 'data-edit': '' });
  const lookBtn = button(t.look, () => look(!state.look), { title: `${t.look} (V)`, 'aria-pressed': 'false', 'data-edit': '' });
  const fileInput = el('input', { type: 'file', accept: '.json,application/json', class: 'of3d-ed-sr', tabindex: '-1', 'aria-hidden': 'true' });
  const loadBtn = button(t.load, () => fileInput.click(), { 'data-edit': '' });
  fileInput.addEventListener('change', async () => {
    const f = fileInput.files?.[0];
    if (!f) return;
    const text = await f.text();
    guard(() => {
      model.load(text);
      fit();
    });
    fileInput.value = '';
  });
  const exportBtn = button(t.exportJson, () => exportJson(), { 'data-edit': '' });
  const runBtn = button(t.run, () => (state.mode === 'run' ? edit() : run()));
  const sep = () => el('span', { class: 'of3d-ed-sep', 'aria-hidden': 'true', 'data-edit': '' });
  // Running: play or pause, speed, the clock, restart, and the view (the FlowView's own keys, when it has focus, do the same).
  const ctl = () => (state.mode === 'run' ? (state.view as Ctl | null) : null);
  const playBtn = button(t.pause, () => {
    const v = ctl();
    if (v) v.playing === false ? v.play() : v.pause?.();
    syncRun();
  }, { title: `${t.play} / ${t.pause} (Space)`, 'data-run': '' });
  const speedLabel = el('label', { 'data-run': '', title: `${t.speed} (+ −)` }, `${t.speed} `);
  const speedSel = el('select');
  for (const x of [1, 2, 5, 10, 20, 50, 100, 200, 500]) speedSel.append(el('option', { value: String(x) }, `${x}×`));
  speedLabel.append(speedSel);
  speedSel.addEventListener('change', () => {
    const v = ctl();
    if (v) v.speed = Number(speedSel.value);
  });
  const timeEl = el('span', { role: 'timer', class: 'of3d-ed-time', 'aria-label': t.time, 'data-run': '' }, clock(0));
  const restartBtn = button(t.restart, () => restart(), { 'data-run': '' });
  const viewGrp = el('span', { role: 'group', 'aria-label': t.viewGroup, 'data-run': '' });
  const viewBtns = ([['plan', t.viewPlan, '2'], ['orbit', t.view3D, '1'], ['walk', t.viewWalk, '4']] as const).map(([m, label, k]) => {
    const b = button(label, () => {
      ctl()?.setView(m);
      if (m === 'walk') state.renderer?.domElement.focus();
      syncRun();
    }, { title: `${label} (${k})`, 'aria-pressed': 'false', 'data-view': m });
    viewGrp.append(b);
    return b;
  });
  bar.append(selectBtn, drawBtn, sep(), undoBtn, redoBtn, sep(), dupBtn, turnBtn, delBtn, sep(), gridLabel, snapLabel, sep(), zoomOutBtn, zoomInBtn, fitBtn, lookBtn, sep(), loadBtn, fileInput, exportBtn, sep(), runBtn, playBtn, speedLabel, timeEl, restartBtn, viewGrp);

  const main = el('div', { class: 'of3d-ed-main' });
  const pal = el('section', { class: 'of3d-ed-pal', 'aria-labelledby': `${uid}-pal` });
  pal.append(el('h2', { id: `${uid}-pal` }, t.palette));
  for (const kind of paletteKinds() as PaletteKind[]) {
    const b = button(t.kinds[kind] ?? extraPaletteKind(kind)?.label ?? kind, () => placeAtCentre(kind), { draggable: 'true', 'data-kind': kind });
    b.addEventListener('dragstart', (e) => e.dataTransfer?.setData('application/x-openflow3d-kind', kind));
    pal.append(b);
  }
  // Focusable, so a drag on the 3D view keeps the keys (Escape ends the 3D look) in the editor.
  const stage = el('div', { class: 'of3d-ed-stage', tabindex: '-1' });
  const svg = doc.createElementNS(SVG, 'svg');
  svg.setAttribute('role', 'application');
  svg.setAttribute('tabindex', '0');
  svg.setAttribute('aria-label', t.canvasLabel);
  svg.setAttribute('aria-describedby', `${uid}-help`);
  stage.append(svg);
  const side = el('div', { class: 'of3d-ed-side' });
  const itemsSec = el('section', { 'aria-labelledby': `${uid}-items` });
  const itemsList = el('ul');
  itemsSec.append(el('h2', { id: `${uid}-items` }, t.items), itemsList);
  const propsSec = el('section', { 'aria-labelledby': `${uid}-props` });
  const propsBody = el('div');
  propsSec.append(el('h2', { id: `${uid}-props` }, t.properties), propsBody);
  const probSec = el('section', { 'aria-labelledby': `${uid}-probs` });
  const probSummary = el('p', { class: 'of3d-ed-desc' });
  const probList = el('ul');
  probSec.append(el('h2', { id: `${uid}-probs`, tabindex: '-1' }, t.problems), probSummary, probList);
  side.append(itemsSec, propsSec, probSec);
  main.append(...[parts.palette !== false && pal, stage, parts.side !== false && side].filter((x) => !!x));
  const help = el('p', { id: `${uid}-help`, class: 'of3d-ed-sr' }, t.keyboardHelp);
  const live = el('div', { class: 'of3d-ed-sr', role: 'status', 'aria-live': 'polite' });
  root.append(...[style, parts.toolbar !== false && bar, main, help, live].filter((x) => !!x));
  container.append(root);

  const announce = (text: string) => {
    live.textContent = '';
    live.textContent = text;
  };
  /** Run a model call; an error is announced instead of thrown (a person did it). */
  const guard = (fn: () => unknown): void => {
    try {
      fn();
    } catch (e) {
      announce(e instanceof Error ? e.message : String(e));
    }
  };

  // ------------------------------------------------------------ state
  const pc: Record<PlanKey, string> = { ...PLAN };
  const state = {
    mode: 'edit' as 'edit' | 'run',
    look: false,
    raf: 0,
    offFrame: null as (() => void) | null,
    tool: 'select' as 'select' | 'track',
    view: null as EditorView | null,
    renderer: null as WebGLRenderer | null,
    draft: null as TrackDraft | null,
    hover: null as XZ | null,
    arc: false,
    drag: null as null | { kind: 'move'; id: string; from: XZ; anchor: XZ; moved: XZ } | { kind: 'end'; id: string; end: 'start' | 'end'; snap: XZ | null } | { kind: 'pan'; x: number; y: number; moved: boolean },
    buildIssues: null as EditorIssue[] | null,
    timer: 0 as ReturnType<typeof setTimeout> | 0,
    disposed: false,
    lastDoc: model.scenario,
    previewDoc: null as unknown,
  };

  const sizeOf = () => {
    const r = stage.getBoundingClientRect();
    vp.resize(r.width || stage.clientWidth || 800, r.height || stage.clientHeight || 600);
  };
  sizeOf();
  vp.fit(model.bounds());

  // ------------------------------------------------------------ 3D view
  const renderer = () => (state.renderer ??= new WebGLRenderer({ antialias: true, preserveDrawingBuffer: true }));
  const syncCamera = () => {
    const v = state.view;
    if (!v || state.mode !== 'edit' || state.look) return;
    const [hw, hh] = vp.halfSize();
    const cam = v.plan;
    Object.assign(cam, { left: -hw, right: hw, top: hh, bottom: -hh, zoom: 1 });
    cam.position.set(vp.centre[0], cam.position.y, vp.centre[1]);
    cam.lookAt(vp.centre[0], 0, vp.centre[1]);
    cam.updateProjectionMatrix();
    v.controls.target.set(vp.centre[0], 0, vp.centre[1]);
    v.renderAt(v.time);
  };
  const buildSim = (): Simulation | null => {
    const spec = model.exportScenario();
    const sim = new Simulation({ seed: spec.seed ?? 1, dt: spec.dt, streams: spec.streams });
    try {
      buildScenario(sim, spec);
      return sim;
    } catch {
      return null;
    }
  };
  const showView = (autoplay: boolean): boolean => {
    const sim = buildSim();
    if (!sim) return false;
    // Each view it makes draws on the one renderer (one WebGL context however often the layout changes).
    // The old view goes first: on dispose it gives the shared canvas back the style it found, which the new view then sets again.
    look(false);
    dropView();
    const run = autoplay;
    // Running starts playing unless the reader asked for reduced motion (as a FlowView does).
    if (run) autoplay = !(options.viewOptions?.reducedMotion ?? !!globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
    const next = makeView({ ...options.viewOptions, container: stage, source: sim, autoplay, keyboard: run, tooltip: run, ...((!options.createView || options.shareRenderer) && { renderer: renderer() }) });
    state.view = next;
    next.setView('plan');
    if (run) state.offFrame = (next as Ctl).on?.('frame', syncRun as never) ?? null;
    // The SVG stays on top of the canvas.
    stage.append(svg);
    syncCamera();
    return true;
  };
  const dropView = () => {
    state.offFrame?.();
    state.offFrame = null;
    if (state.view) options.onViewDispose?.(state.view);
    state.view?.dispose();
    state.view = null;
  };
  /** Keep the run controls in step with the view (its keys change it too). */
  const syncRun = () => {
    const v = ctl();
    if (!v) return;
    const label = v.playing === false ? t.play : t.pause;
    if (playBtn.textContent !== label) playBtn.textContent = label;
    const c = clock(v.time);
    if (timeEl.textContent !== c) timeEl.textContent = c;
    if (v.speed !== undefined && doc.activeElement !== speedSel) speedSel.value = String(v.speed);
    for (const b of viewBtns) b.setAttribute('aria-pressed', String(b.dataset.view === (v.view ?? 'plan')));
  };
  /** Start the run again from time 0, in the same view (a run only goes forward, so going back means building it again). */
  const restart = (): boolean => {
    const v = ctl();
    if (!v) return false;
    const { view: m, speed } = v;
    if (!showView(true)) return false;
    const n = state.view as Ctl;
    if (speed !== undefined) n.speed = speed;
    if (m && m !== 'plan') n.setView(m as ViewMode);
    syncRun();
    return true;
  };
  /** The 3D look while editing: the preview in an orbit view, the plan and the tools put away until it ends. */
  const orbitFrame = () => {
    state.raf ||= requestAnimationFrame(() => {
      state.raf = 0;
      const v = state.view;
      if (!state.look || !v) return;
      v.controls.update(); // goes on (through 'change') while the orbit eases out
      v.renderAt(v.time);
    });
  };
  const look = (on: boolean) => {
    const v = state.view;
    if (on === state.look || (on && (!v || state.mode !== 'edit'))) return;
    state.look = on;
    state.draft = null;
    root.toggleAttribute('data-look', on);
    for (const x of [pal, side]) x.toggleAttribute('inert', on);
    if (v) {
      if (on) v.controls.addEventListener('change', orbitFrame);
      else v.controls.removeEventListener('change', orbitFrame);
      v.setView(on ? 'orbit' : 'plan');
    }
    if (on) announce(t.looking);
    syncCamera();
    redraw();
    options.onLook?.(on);
  };
  const refreshPreview = () => {
    if (!preview || state.mode !== 'edit' || state.disposed) return;
    if (state.view && state.previewDoc === model.scenario) return;
    if (model.issues().some((i) => i.severity === 'error')) return;
    if (showView(false)) state.previewDoc = model.scenario;
  };

  // ------------------------------------------------------------ drawing
  const ns = (tag: string, attrs: Record<string, string | number>, text?: string) => {
    const e = doc.createElementNS(SVG, tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
    if (text !== undefined) e.textContent = text;
    return e;
  };
  const scr = (p: XZ) => vp.toScreen(p);
  const pts = (list: XZ[]) => list.map((p) => scr(p).map((v) => v.toFixed(1)).join(',')).join(' ');
  const issues = (): EditorIssue[] => {
    const plain = model.issues();
    return state.buildIssues && state.lastDoc === model.scenario ? state.buildIssues : plain;
  };

  const drawPlan = () => {
    svg.replaceChildren();
    const cs = (doc.defaultView ?? globalThis).getComputedStyle(root);
    for (const k in PLAN) pc[k as PlanKey] = cs.getPropertyValue(`--of3d-ed-${k}`).trim() || PLAN[k as PlanKey];
    const g = ns('g', { 'aria-hidden': 'true' });
    svg.append(g);
    // Grid: lines every grid step, or every 2, 5, 10… steps when they would be closer than 8 px.
    let step = model.grid;
    for (const k of [2, 2.5, 2, 2, 2.5, 2, 2, 2.5, 2]) if (step * vp.scale < 8) step *= k;
    const [x0, z0] = vp.toWorld(0, 0);
    const [x1, z1] = vp.toWorld(vp.width, vp.height);
    let d = '';
    for (let x = Math.ceil(x0 / step) * step; x <= x1; x += step) d += `M${scr([x, z0])[0].toFixed(1)} 0V${vp.height}`;
    for (let z = Math.ceil(z0 / step) * step; z <= z1; z += step) d += `M0 ${scr([x0, z])[1].toFixed(1)}H${vp.width}`;
    g.append(ns('path', { d, stroke: pc.grid, 'stroke-opacity': preview && state.view ? 0.35 : 0.5, 'stroke-width': 1, fill: 'none' }));
    const bad = new Map<string, 'error' | 'warning'>();
    for (const i of issues()) if (i.id && bad.get(i.id) !== 'error') bad.set(i.id, i.severity);
    const sel = model.selection;
    const colour = (id: string) => (id === sel ? pc.accent : bad.get(id) === 'error' ? pc.error : bad.get(id) === 'warning' ? pc.warning : pc.ink);
    // Links that the layout does not show by touching: dashed from the out side to the in side.
    const ports = model.ports();
    const port = (id: string, kinds: string[]) => ports.find((p) => p.id === id && kinds.includes(p.port))?.at;
    const anchors = new Map(model.shapes().map((s) => [s.id, s.anchor]));
    for (const c of model.connections()) {
      const a = port(c.from, ['end', 'out']) ?? anchors.get(c.from);
      const b = port(c.to, ['start', 'in']) ?? anchors.get(c.to);
      if (!a || !b || dist(a, b) < 0.05) continue;
      const [ax, ay] = scr(a);
      const [bx, by] = scr(b);
      g.append(ns('line', { x1: ax, y1: ay, x2: bx, y2: by, stroke: pc.link, 'stroke-dasharray': '4 3', 'stroke-width': 1.2 }));
    }
    for (const s of model.shapes()) {
      const c = colour(s.id);
      const w = s.id === sel ? 3 : 1.5;
      if (s.line) {
        const px = Math.max(3, (s.width ?? 0.6) * vp.scale);
        g.append(ns('polyline', { points: pts(s.line), fill: 'none', stroke: c, 'stroke-opacity': 0.35, 'stroke-width': px, 'stroke-linejoin': 'round' }));
        g.append(ns('polyline', { points: pts(s.line), fill: 'none', stroke: c, 'stroke-width': w }));
        if (s.type === 'track') {
          const [sx, sy] = scr(s.line[0]!);
          const [ex, ey] = scr(s.line[s.line.length - 1]!);
          g.append(ns('circle', { cx: sx, cy: sy, r: 4, fill: pc.paper, stroke: c, 'stroke-width': 1.5 }));
          g.append(ns('circle', { cx: ex, cy: ey, r: 4, fill: c }));
          // An arrow halfway along shows which way it runs.
          const mid = Math.floor((s.line.length - 1) / 2);
          const a = s.line[mid]!;
          const b = s.line[mid + 1]!;
          const [mx, my] = scr([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
          const ang = (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI;
          g.append(ns('path', { d: 'M-5 -4L4 0L-5 4Z', fill: c, transform: `translate(${mx.toFixed(1)} ${my.toFixed(1)}) rotate(${ang.toFixed(1)})` }));
        }
      } else if (s.outline) {
        g.append(ns('polygon', { points: pts(s.outline), fill: pc.paper, 'fill-opacity': 0.15, stroke: c, 'stroke-width': w }));
      } else if (s.points) {
        for (const [a, b] of s.lanes ?? []) {
          const [ax, ay] = scr(a);
          const [bx, by] = scr(b);
          g.append(ns('line', { x1: ax, y1: ay, x2: bx, y2: by, stroke: c, 'stroke-width': w, 'stroke-dasharray': '6 4' }));
        }
        for (const p of s.points) {
          const [px, py] = scr(p);
          g.append(ns('circle', { cx: px, cy: py, r: 4, fill: c }));
        }
      } else if (s.anchor) {
        const [px, py] = scr(s.anchor);
        g.append(ns('circle', { cx: px, cy: py, r: 8, fill: pc.paper, stroke: c, 'stroke-width': w }));
        g.append(ns('text', { x: px, y: py + 4, 'text-anchor': 'middle', 'font-size': 10, fill: c }, KIND_MARK[s.type] ?? ''));
      }
      if (s.anchor && vp.scale > 12) {
        const [px, py] = scr(s.anchor);
        g.append(ns('text', { x: px + 8, y: py - 8, 'font-size': 11, fill: c, 'paint-order': 'stroke', stroke: pc.paper, 'stroke-width': 3 }, s.id));
      }
    }
    for (const j of model.junctions()) {
      if (!j.at) continue;
      const [px, py] = scr(j.at);
      const mark = j.kind === 'divert' ? ns('path', { d: `M${px} ${py - 8}L${px + 8} ${py}L${px} ${py + 8}L${px - 8} ${py}Z`, fill: '#f0a000', stroke: '#5c3d00' }) : ns('rect', { x: px - 6, y: py - 6, width: 12, height: 12, fill: '#2a9d8f', stroke: '#114a43' });
      mark.append(ns('title', {}, `${j.kind}: ${j.ids.join(', ')}`));
      g.append(mark);
    }
    // The track being drawn, and where the pointer would add to it.
    const draft = state.draft;
    if (draft) {
      const line = draft.segments.length ? (draftLine(draft) ?? [draft.start]) : [draft.start];
      g.append(ns('polyline', { points: pts(line), fill: 'none', stroke: pc.accent, 'stroke-width': 3 }));
      if (state.hover) {
        const v = draft.preview(state.hover, state.arc ? 'arc' : 'straight');
        g.append(ns('polyline', { points: pts(v.line), fill: 'none', stroke: pc.accent, 'stroke-width': 2, 'stroke-dasharray': '5 4' }));
        if (v.into) ring(g, v.into.at);
      }
    } else if (state.tool === 'track' && state.hover) {
      const s = model.snapTo(state.hover, { ports: ['end', 'out'] });
      ring(g, s.point, !s.target);
    }
    if (state.drag?.kind === 'end' && state.drag.snap) ring(g, state.drag.snap);
  };
  const draftLine = (d: TrackDraft): XZ[] | null => tracePath(d.path())?.points ?? null;
  const ring = (g: Element, p: XZ, faint = false) => {
    const [x, y] = scr(p);
    g.append(ns('circle', { cx: x, cy: y, r: faint ? 4 : 9, fill: 'none', stroke: '#f0a000', 'stroke-width': faint ? 1.5 : 2.5 }));
  };

  // ------------------------------------------------------------ side panel
  const kindName = (n: NodeSpec | undefined) => (n ? (t.kinds[n.type] ?? n.type) : '');
  const drawItems = () => {
    const sel = model.selection;
    const bad = new Map<string, number>();
    for (const i of issues()) if (i.id && i.severity === 'error') bad.set(i.id, (bad.get(i.id) ?? 0) + 1);
    itemsList.replaceChildren(
      ...model.scenario.nodes.map((n) => {
        const li = el('li');
        const b = button(`${n.id} (${kindName(n)})${bad.has(n.id) ? ' ⚠' : ''}`, () => {
          model.select(n.id);
          announce(t.selected(n.id, kindName(n)));
        }, { 'data-id': n.id, ...(n.id === sel && { 'aria-current': 'true' }) });
        li.append(b);
        return li;
      }),
    );
  };

  const fieldId = (key: string) => `${uid}-f-${key}`;
  const drawProps = () => {
    const id = model.selection;
    const n = id ? model.node(id) : undefined;
    if (!id || !n) {
      propsBody.replaceChildren(el('p', { class: 'of3d-ed-desc' }, t.noSelection));
      return;
    }
    const mine = issues().filter((i) => i.id === id);
    const out: HTMLElement[] = [el('p', {}, `${id} (${kindName(n)})`)];
    for (const f of model.fields(id)) out.push(fieldRow(n, f, mine.filter((i) => i.field === f.key)));
    const general = mine.filter((i) => !i.field || !model.fields(id).some((f) => f.key === i.field));
    for (const i of general) out.push(el('p', { class: i.severity === 'error' ? 'of3d-ed-err' : 'of3d-ed-warn' }, `${i.path}: ${i.message}`));
    propsBody.replaceChildren(...out);
  };
  const fieldRow = (n: NodeSpec, f: FieldSpec, probs: EditorIssue[]): HTMLElement => {
    const row = el('div', { class: 'of3d-ed-field' });
    const fid = fieldId(f.key);
    const value = (n as unknown as Record<string, unknown>)[f.key];
    const described: string[] = [];
    const notes: HTMLElement[] = [];
    if (f.description) notes.push(el('span', { id: `${fid}-d`, class: 'of3d-ed-desc' }, f.description)), described.push(`${fid}-d`);
    probs.forEach((p, k) => {
      notes.push(el('span', { id: `${fid}-e${k}`, class: p.severity === 'error' ? 'of3d-ed-err' : 'of3d-ed-warn' }, p.message));
      described.push(`${fid}-e${k}`);
    });
    const invalid = probs.some((p) => p.severity === 'error');
    const common = { id: fid, ...(described.length && { 'aria-describedby': described.join(' ') }), ...(invalid && { 'aria-invalid': 'true' }) };
    const commit = (v: unknown) => guard(() => model.setField(n.id, f.key, v));
    const label = `${f.key}${f.required ? ' *' : ''}`;
    if (f.kind === 'point') {
      const fs = el('fieldset', common);
      fs.append(el('legend', {}, label));
      const p = Array.isArray(value) ? (value as Point) : undefined;
      ['x', 'y', 'z'].forEach((axis, k) => {
        const inp = el('input', { type: 'number', step: 'any', id: `${fid}-${axis}`, 'aria-label': `${f.key} ${axis}`, value: p ? String(p[k]) : '' });
        inp.addEventListener('change', () => {
          const cur = (Array.isArray(value) ? [...(value as number[])] : [0, 0, 0]) as number[];
          const v = Number(inp.value);
          cur[k] = Number.isFinite(v) && inp.value.trim() !== '' ? v : (cur[k] ?? 0);
          commit(cur);
        });
        fs.append(inp);
      });
      row.append(fs, ...notes);
      return row;
    }
    if (f.kind === 'refs') {
      const list = Array.isArray(value) ? (value as string[]) : [];
      row.append(el('span', { id: `${fid}-l` }, t.exits));
      const ul = el('ul', { 'aria-labelledby': `${fid}-l` });
      for (const x of list) {
        const li = el('li');
        li.append(el('span', {}, `${x} `), button('×', () => guard(() => model.disconnect(n.id, x)), { 'aria-label': t.removeExit(x) }));
        ul.append(li);
      }
      const pick = el('select', { ...common, 'aria-label': t.addExit });
      pick.append(el('option', { value: '' }, '—'), ...(f.options ?? []).filter((o) => !list.includes(o)).map((o) => el('option', { value: o }, o)));
      const add = button(t.addExit, () => pick.value && guard(() => model.connect(n.id, pick.value)));
      row.append(ul, pick, add, ...notes);
      return row;
    }
    row.append(el('label', { for: fid }, label));
    let input: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
    if (f.kind === 'choice' || f.kind === 'boolean' || f.kind === 'ref') {
      const s = el('select', common);
      const opts = f.kind === 'boolean' ? ['true', 'false'] : [...(f.options ?? [])];
      const cur = fieldText(f, value);
      if (cur && !opts.includes(cur)) opts.push(cur);
      s.append(el('option', { value: '' }, t.unset), ...opts.map((o) => el('option', { value: o }, o)));
      s.value = cur;
      input = s;
    } else if (f.kind === 'json') {
      input = el('textarea', { ...common, rows: '2', spellcheck: 'false' });
      input.value = fieldText(f, value);
    } else {
      input = el('input', { ...common, type: f.kind === 'text' ? 'text' : 'number', step: f.kind === 'integer' ? '1' : 'any', ...(f.min !== undefined && !f.minExclusive && { min: String(f.min) }), ...(f.max !== undefined && { max: String(f.max) }) });
      input.value = fieldText(f, value);
    }
    input.addEventListener('change', () => {
      const v = parseField(f, input.value);
      if (f.key === 'id') {
        if (typeof v !== 'string' || !v.trim()) return void (input.value = n.id);
        guard(() => model.setField(n.id, 'id', v.trim()));
        if (model.node(n.id)) input.value = n.id;
        return;
      }
      commit(v);
    });
    row.append(input, ...notes);
    return row;
  };

  const drawProblems = () => {
    const list = issues();
    const e = list.filter((i) => i.severity === 'error').length;
    probSummary.textContent = list.length ? t.problemCount(e, list.length - e) : t.noProblems;
    probList.replaceChildren(
      ...list.map((i) => {
        const li = el('li');
        const text = `${i.severity === 'error' ? '✖' : '!'} ${i.id ?? i.path}${i.field ? `.${i.field}` : ''}: ${i.message}`;
        const b = button(text, () => {
          if (!i.id) return;
          model.select(i.id);
          const target = doc.getElementById(fieldId(i.field ?? '')) ?? doc.getElementById(`${fieldId(i.field ?? '')}-x`);
          (target as HTMLElement | null)?.focus();
        }, { class: i.severity === 'error' ? 'of3d-ed-err' : 'of3d-ed-warn' });
        li.append(b);
        return li;
      }),
    );
    const errs = e;
    runBtn.disabled = false;
    runBtn.title = errs && state.mode === 'edit' ? t.cannotRun(errs) : '';
  };

  const drawBar = () => {
    undoBtn.disabled = !model.canUndo;
    redoBtn.disabled = !model.canRedo;
    undoBtn.title = model.undoLabel ?? '';
    redoBtn.title = model.redoLabel ?? '';
    for (const b of [dupBtn, turnBtn, delBtn]) b.disabled = !model.selection;
    const lk = state.look;
    if (lk) for (const b of [selectBtn, drawBtn, undoBtn, redoBtn, dupBtn, turnBtn, delBtn, gridInput, snapInput, zoomInBtn, zoomOutBtn, fitBtn, loadBtn]) b.disabled = true;
    else for (const b of [selectBtn, drawBtn, gridInput, snapInput, zoomInBtn, zoomOutBtn, fitBtn, loadBtn]) b.disabled = false;
    lookBtn.disabled = !state.view;
    lookBtn.setAttribute('aria-pressed', String(lk));
    selectBtn.setAttribute('aria-pressed', String(state.tool === 'select'));
    drawBtn.setAttribute('aria-pressed', String(state.tool === 'track'));
    runBtn.textContent = state.mode === 'run' ? t.edit : t.run;
    if (doc.activeElement !== gridInput) gridInput.value = String(model.grid);
    snapInput.checked = model.snap;
  };

  /** Redraw what shows; keeps focus on the field (or item) that had it. */
  const redraw = () => {
    if (state.disposed) return;
    const focused = doc.activeElement as HTMLElement | null;
    const focusId = focused && side.contains(focused) ? (focused.id || (focused.dataset.id ? `item:${focused.dataset.id}` : '')) : '';
    drawBar();
    drawPlan();
    drawItems();
    drawProps();
    drawProblems();
    if (focusId) {
      const back = focusId.startsWith('item:') ? itemsList.querySelector<HTMLElement>(`[data-id="${CSS_ESCAPE(focusId.slice(5))}"]`) : doc.getElementById(focusId);
      back?.focus();
    }
  };

  const schedule = () => {
    if (state.timer) clearTimeout(state.timer);
    state.timer = setTimeout(flush, settle);
  };
  /** The build check, now. */
  const check = () => {
    if (state.timer) clearTimeout(state.timer);
    state.timer = 0;
    state.lastDoc = model.scenario;
    state.buildIssues = model.issues({ build: true });
  };
  const flush = () => {
    if (state.disposed) return;
    check();
    refreshPreview();
    redraw();
  };

  const off = model.on('change', () => {
    if (state.mode === 'run') return;
    redraw();
    options.onChange?.(model.scenario);
    schedule();
  });

  // ------------------------------------------------------------ actions
  const setTool = (tool: 'select' | 'track') => {
    if (tool !== 'select' && tool !== 'track') throw new RangeError(`LayoutEditor.setTool: tool must be "select" or "track", got ${String(tool)}`);
    state.tool = tool;
    if (tool === 'select') state.draft = null;
    else announce(t.drawing);
    redraw();
  };
  const undo = () => {
    if (state.draft) return void ((state.draft = null), redraw());
    const label = model.undoLabel;
    if (model.undo()) announce(t.undone(label ?? ''));
    else announce(t.nothingToUndo);
  };
  const redo = () => {
    const label = model.redoLabel;
    if (model.redo()) announce(t.redone(label ?? ''));
  };
  const removeSelected = () => {
    const id = model.selection;
    if (!id) return;
    guard(() => {
      model.remove(id);
      announce(t.removed(id));
    });
  };
  const placeAt = (kind: PaletteKind, at: XZ) =>
    guard(() => {
      const id = model.place(kind, at);
      announce(t.added(id));
    });
  const placeAtCentre = (kind: PaletteKind) => placeAt(kind, [vp.centre[0], vp.centre[1]]);
  const fit = () => {
    sizeOf();
    vp.fit(model.bounds());
    syncCamera();
    redraw();
  };
  const exportJson = () => {
    const json = model.exportJson();
    if (options.onExport) return options.onExport(json);
    const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
    const a = el('a', { href: url, download: `${(model.scenario.name ?? 'layout').replace(/[^\w.-]+/g, '-') || 'layout'}.json` });
    doc.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const run = (): boolean => {
    if (state.mode === 'run') return true;
    check();
    const errs = issues().filter((i) => i.severity === 'error').length;
    if (errs) {
      announce(t.cannotRun(errs));
      doc.getElementById(`${uid}-probs`)?.focus();
      return false;
    }
    state.draft = null;
    state.mode = 'run';
    root.dataset.mode = 'run';
    if (!showView(true)) {
      state.mode = 'edit';
      root.dataset.mode = 'edit';
      redraw();
      return false;
    }
    state.previewDoc = null;
    announce(t.running);
    drawBar();
    syncRun();
    return true;
  };
  const edit = () => {
    if (state.mode === 'edit') return;
    state.mode = 'edit';
    root.dataset.mode = 'edit';
    dropView();
    state.previewDoc = null;
    refreshPreview();
    redraw();
    svg.focus();
  };

  // ------------------------------------------------------------ pointer
  const local = (e: { clientX: number; clientY: number }): XZ => {
    const r = svg.getBoundingClientRect();
    return vp.toWorld(e.clientX - r.left, e.clientY - r.top);
  };
  const tol = () => 8 / vp.scale;
  const onDown = (e: PointerEvent) => {
    if (state.mode !== 'edit') return;
    svg.focus();
    const p = local(e);
    if (e.button === 1 || (e.button === 0 && e.altKey)) {
      state.drag = { kind: 'pan', x: e.clientX, y: e.clientY, moved: false };
      capture(e);
      return;
    }
    if (e.button !== 0) return;
    if (state.tool === 'track') {
      if (!state.draft) state.draft = new TrackDraft(model, p);
      else if (e.detail < 2) state.draft.add(p, e.shiftKey ? 'arc' : 'straight');
      redraw();
      return;
    }
    const hit: Hit | null = model.hitTest(p, tol());
    if (!hit) {
      state.drag = { kind: 'pan', x: e.clientX, y: e.clientY, moved: false };
      capture(e);
      return;
    }
    model.select(hit.id);
    const n = model.node(hit.id);
    if (hit.part !== 'body' && n?.type === 'track') {
      model.begin(`Move an end of ${hit.id}`);
      state.drag = { kind: 'end', id: hit.id, end: hit.part, snap: null };
    } else {
      const a = model.shapes().find((s) => s.id === hit.id)?.anchor ?? p;
      model.begin(`Move ${hit.id}`);
      state.drag = { kind: 'move', id: hit.id, from: p, anchor: a, moved: [0, 0] };
    }
    capture(e);
  };
  const capture = (e: PointerEvent) => {
    if (typeof e.pointerId === 'number') svg.setPointerCapture?.(e.pointerId);
  };
  const onMove = (e: PointerEvent) => {
    if (state.mode !== 'edit') return;
    const p = local(e);
    state.hover = p;
    state.arc = e.shiftKey;
    const d = state.drag;
    if (!d) {
      if (state.tool === 'track') drawPlan();
      return;
    }
    if (d.kind === 'pan') {
      vp.pan(e.clientX - d.x, e.clientY - d.y);
      d.moved ||= Math.abs(e.clientX - d.x) + Math.abs(e.clientY - d.y) > 0;
      d.x = e.clientX;
      d.y = e.clientY;
      syncCamera();
      drawPlan();
    } else if (d.kind === 'end') {
      const s = model.dragEnd(d.id, d.end, p);
      d.snap = s.target ? s.point : null;
    } else {
      const want = model.snapPoint([d.anchor[0] + p[0] - d.from[0], d.anchor[1] + p[1] - d.from[1]]).point;
      const by: XZ = [want[0] - d.anchor[0] - d.moved[0], want[1] - d.anchor[1] - d.moved[1]];
      if (Math.abs(by[0]) > 1e-9 || Math.abs(by[1]) > 1e-9) {
        guard(() => model.move(d.id, by));
        d.moved = [d.moved[0] + by[0], d.moved[1] + by[1]];
      }
    }
  };
  const onUp = () => {
    const d = state.drag;
    state.drag = null;
    if (!d) return;
    if (d.kind === 'pan') {
      if (!d.moved) model.select(null);
      return;
    }
    model.commit();
    if (d.kind === 'end') {
      // Only the joins that hold where the end was dropped (one made on the way and taken back is not news).
      const now = new Set(model.connections().map((c) => `${c.from}\n${c.to}`));
      const said = new Set<string>();
      for (const c of model.history.at(-1)?.edits ?? []) {
        if (c.op !== 'connect') continue;
        const k = `${c.from}\n${c.to}`;
        if (now.has(k) && !said.has(k)) said.add(k), announce(t.connected(c.from, c.to));
      }
    } else if (d.kind === 'move' && (d.moved[0] || d.moved[1])) {
      const a = model.shapes().find((s) => s.id === d.id)?.anchor;
      if (a) announce(t.moved(d.id, a[0], a[1]));
    }
    redraw();
  };
  const onDouble = () => {
    if (state.tool === 'track' && state.draft) finishDraft();
  };
  const finishDraft = () => {
    const d = state.draft;
    state.draft = null;
    if (!d) return;
    guard(() => {
      const id = d.finish();
      if (id) announce(t.added(id));
    });
    redraw();
  };
  const onWheel = (e: WheelEvent) => {
    if (state.mode !== 'edit') return;
    e.preventDefault();
    const r = svg.getBoundingClientRect();
    vp.zoomAt(e.clientX - r.left, e.clientY - r.top, Math.exp(-e.deltaY * 0.0015));
    syncCamera();
    drawPlan();
  };
  const onDrop = (e: DragEvent) => {
    const kind = e.dataTransfer?.getData('application/x-openflow3d-kind') as PaletteKind | undefined;
    if (!kind || !paletteKinds().includes(kind) || state.mode !== 'edit') return;
    e.preventDefault();
    placeAt(kind, local(e));
    svg.focus();
  };
  svg.addEventListener('pointerdown', onDown);
  svg.addEventListener('pointermove', onMove);
  svg.addEventListener('pointerup', onUp);
  svg.addEventListener('pointercancel', () => {
    if (state.drag && state.drag.kind !== 'pan') model.cancel();
    state.drag = null;
  });
  svg.addEventListener('dblclick', onDouble);
  svg.addEventListener('wheel', onWheel, { passive: false });
  svg.addEventListener('dragover', (e) => e.preventDefault());
  svg.addEventListener('drop', onDrop);
  svg.addEventListener('pointerleave', () => {
    state.hover = null;
    if (state.tool === 'track') drawPlan();
  });

  // ------------------------------------------------------------ keyboard
  const typing = (e: Event) => {
    const x = e.target as HTMLElement | null;
    return !!x && (x.tagName === 'INPUT' || x.tagName === 'TEXTAREA' || x.tagName === 'SELECT' || x.isContentEditable);
  };
  const onKey = (e: KeyboardEvent) => {
    if (state.mode !== 'edit' || typing(e)) return;
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key;
    const sel = model.selection;
    let done = true;
    if (!mod && (k === 'v' || k === 'V' || (state.look && k === 'Escape'))) look(!state.look);
    else if (state.look) done = false;
    else if (mod && (k === 'z' || k === 'Z')) e.shiftKey ? redo() : undo();
    else if (mod && (k === 'y' || k === 'Y')) redo();
    else if (mod && (k === 'd' || k === 'D')) sel ? guard(() => model.duplicate(sel)) : (done = false);
    else if (mod) done = false;
    else if ((k === 'Delete' || k === 'Backspace') && sel) removeSelected();
    else if (k.startsWith('Arrow')) {
      const dir = k.slice(5).toLowerCase() as 'left' | 'right' | 'up' | 'down';
      if (sel) {
        guard(() => model.nudge(dir, e.shiftKey ? 10 : 1));
        const a = model.shapes().find((s) => s.id === sel)?.anchor;
        if (a) announce(t.moved(sel, a[0], a[1]));
      } else {
        const px = e.shiftKey ? 200 : 60;
        vp.pan(dir === 'left' ? px : dir === 'right' ? -px : 0, dir === 'up' ? px : dir === 'down' ? -px : 0);
        syncCamera();
        drawPlan();
      }
    } else if ((k === 'r' || k === 'R') && sel) {
      guard(() => model.rotate(sel, e.shiftKey ? 90 : 15));
      const n = model.node(sel) as { yaw?: number; path?: { heading?: number } } | undefined;
      announce(t.turned(sel, n?.yaw ?? n?.path?.heading ?? 0));
    } else if (k === 'Escape') {
      if (state.draft) state.draft = null;
      else if (state.tool === 'track') state.tool = 'select';
      else model.select(null);
      redraw();
    } else if (k === 'Enter' && state.draft) finishDraft();
    else if (k === '+' || k === '=') zoomKey(1.25);
    else if (k === '-' || k === '_') zoomKey(0.8);
    else if (k === 'f' || k === 'F') fit();
    else done = false;
    if (done) e.preventDefault();
  };
  const zoomKey = (f: number) => {
    vp.zoomAt(vp.width / 2, vp.height / 2, f);
    syncCamera();
    drawPlan();
  };
  root.addEventListener('keydown', onKey);

  const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => (sizeOf(), syncCamera(), drawPlan())) : null;
  ro?.observe(stage);

  redraw();
  flush();

  return {
    model,
    viewport: vp,
    get mode() {
      return state.mode;
    },
    get tool() {
      return state.tool;
    },
    get view() {
      return state.view;
    },
    get looking() {
      return state.look;
    },
    look: (on: boolean) => look(!!on),
    setTool,
    run,
    edit,
    restart,
    fit,
    flush,
    dispose() {
      if (state.disposed) return;
      state.disposed = true;
      if (state.timer) clearTimeout(state.timer);
      off();
      ro?.disconnect();
      root.removeEventListener('keydown', onKey);
      look(false);
      cancelAnimationFrame(state.raf);
      dropView();
      if (state.renderer) {
        // The views on it are gone: give its WebGL context back too (a host app may mount the editor many times).
        state.renderer.dispose();
        state.renderer.forceContextLoss?.();
        state.renderer.domElement.remove();
      }
      root.remove();
    },
  };
}

/** CSS.escape where there is one (ids are plain text, but may hold quotes). */
const CSS_ESCAPE = (s: string): string => (typeof globalThis.CSS?.escape === 'function' ? globalThis.CSS.escape(s) : s.replace(/["\\]/g, '\\$&'));
