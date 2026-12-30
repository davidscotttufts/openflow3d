import { batchHitId, batchStatic } from './batch.js';
import { type Strings, clock, defaultStrings, nonNegative, resolveStrings } from './strings.js';
import {
  ACESFilmicToneMapping,
  Box3,
  Color,
  DirectionalLight,
  Group,
  HemisphereLight,
  type InstancedMesh,
  Mesh,
  MeshStandardMaterial,
  OrthographicCamera,
  PerspectiveCamera,
  Raycaster,
  RingGeometry,
  Scene,
  SRGBColorSpace,
  Vector2,
  Vector3,
  WebGLRenderer,
  type LineBasicMaterial,
  type Material,
  PCFShadowMap,
  MeshBasicMaterial,
  DoubleSide,
  Object3D,
  Plane,
  BoxGeometry,
} from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { FlowNode, Load } from '../core/load.js';
import { Station } from '../core/equipment/station.js';
import { WorkstationPort } from '../core/equipment/workstation.js';
import { StorageAisle } from '../core/equipment/storage.js';
import { LoopSorter } from '../core/equipment/sorter.js';
import { Track } from '../core/track.js';
import { type Pose, pose as newPose, toWorld } from '../core/math.js';
import { Simulation } from '../core/simulation.js';
import { Timeline } from '../core/timeline.js';
import { type BuildContext, type EquipmentRenderer, type EquipmentVisual, type Rider, checkViewParts, defaultRenderers, materialCache, shown } from './equipment.js';
import { warnUnknownKeys } from '../core/equipment/check.js';
import { floorCuts, floorMesh, gridLines } from './ground.js';
import { HeatLayer, heatGradientCSS } from './heat.js';
import { LIGHTING_PRESETS, type Lighting, type LightingPreset, applyLighting } from './lighting.js';
import { checkModelSlots, type ModelLibrary } from './models.js';
import { LoadLayer } from './loads.js';
import type { LoadMotion } from './motion.js';
import { floorCheck } from './obstacles.js';
import { type HeatKind, monitor } from '../core/monitor.js';
import { type Theme, defaultTheme } from './theme.js';
import { Walker, type WalkOptions, walkOptions } from './walk.js';
import { Gallery } from './gallery.js';
import { type QualityOptions, type QualityPreset, type ViewQualitySettings, filterTextures, qualityOf, shadowMapSizeFor } from './quality.js';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { type CollisionWorld, box, simulationWorld } from '../core/collide/index.js';

export type { QualityOptions, QualityPreset, ViewQualitySettings };

/** Orbit (free 3D), plan (top-down), ride (behind the selected load) or walk (first person at eye height). */
export type ViewMode = 'orbit' | 'plan' | 'ride' | 'walk';

/** The last thing clicked in the view, for the gallery (`FlowView.picked`, `openGallery`). */
export interface PickedAsset {
  kind: 'equipment' | 'rider' | 'load';
  /** A node id, a rider id, or a load id as a string. */
  id: string;
  label: string;
}

/** A person, vehicle or machine the ride view can look out of (`FlowView.riders`). */
export interface RiderInfo {
  id: string;
  label: string;
  /** Id of the equipment it belongs to (a fleet, a crew, an aisle). */
  node: string;
}

/** A text marker pinned to a point in the scene (`FlowView.setMarkers`). */
export interface ViewMarker {
  /** World position, metres. */
  at: { x: number; y: number; z: number };
  text: string;
  /** Accent colour (0xRRGGBB). Default: the theme's highlight. */
  color?: number;
}

export interface FlowViewOptions {
  /** Element the canvas is added to. It should have a size; the view follows it. */
  container: HTMLElement;
  /** Models that replace built-in shapes (see `loadModels`). */
  models?: ModelLibrary | null;
  /** Lighting preset. Default 'daylight'. */
  lighting?: LightingPreset;
  /** Start with a heat map shown: 'congestion' (conveyors) or 'utilisation' (stations, shuttles, lifts). */
  heat?: HeatKind | null;
  /** What to show: a simulation, or a seekable timeline. */
  source: Simulation | Timeline<unknown>;
  theme?: Partial<Theme>;
  /** Simulated seconds per real second. Default 1. */
  speed?: number;
  /** Start playing straight away. Default true. */
  autoplay?: boolean;
  /**
   * Simulation time (seconds) to open on: the model runs forward this far
   * before the first frame (a warm-up), so the view opens on a system already
   * in its working state instead of an empty one. Default 0.
   */
  startAt?: number;
  /**
   * Bottleneck callouts: label the busiest parts (stations, shuttles, lifts,
   * workstations…) and the fullest conveyors in 3D while they are above
   * `threshold` (moving average, 0–1). `true` means { threshold: 0.85, max: 3 }.
   * Default off.
   */
  bottlenecks?: boolean | { threshold?: number; max?: number };
  /** Cap on simulation steps per frame, so a fast speed can't freeze the page. Default 5000. */
  maxStepsPerFrame?: number;
  /**
   * Cap on simulation steps one `seek`/`renderAt` may take forward, so a huge
   * target time (seek(1e12)) can't hang the page: the view stops at the cap
   * (with a console warning). Default 10,000,000 (about 55 hours at dt 0.02 s).
   */
  maxSeekSteps?: number;
  /** Extra equipment renderers, tried before the built-in ones. */
  renderers?: EquipmentRenderer[];
  /** Height in metres that conveyor hangers (`supports: "hangers"`) reach up to: a number > 0 (else RangeError). Default 6. */
  ceiling?: number;
  /** Use this WebGL renderer instead of creating one. */
  renderer?: WebGLRenderer;
  /** Show the hover tooltip. Default true. */
  tooltip?: boolean;
  /** Text for the tooltip and selection label. Default: id, kind, destination and location. */
  describe?: (load: Load, sim: Simulation) => string;
  /** Colour rule for loads. */
  colorOf?: (load: Load) => number | undefined;
  /** Tooltip text for a piece of equipment. Default: id, type and live figures. Return null for none. */
  describeNode?: (node: FlowNode, sim: Simulation) => string | null;
  /** Show a profiling overlay (frame rate, simulation, sync and render times, loads, draw calls). Default false. */
  stats?: boolean;
  /**
   * Merge static equipment meshes into a few draw calls per 40 m cell.
   * "auto" (the default) batches layouts with more than 150 pieces of equipment.
   */
  batch?: boolean | 'auto';
  /** Text shown or announced by the view, for translation. Unset entries stay English. */
  strings?: Partial<Strings>;
  /**
   * Reduce motion: no autoplay (unless `autoplay` is set), no camera easing.
   * Default: the user's `prefers-reduced-motion` setting.
   */
  reducedMotion?: boolean;
  /**
   * Picture quality. 'high': antialiasing, shadows, up to 2× pixel ratio.
   * 'low': no antialiasing or shadows, 1× pixels (phones, tablets, old laptops).
   * 'auto' (default): 'low' on touch devices with small screens or little memory.
   */
  quality?: 'auto' | 'high' | 'low';
  /**
   * Finer picture settings over a preset: `preset` ('low', 'medium' or 'high';
   * default: `quality`) and any of shadows, shadowMapSize, pixelRatio,
   * anisotropy and lodScale (see `ViewQualitySettings`). Change them later
   * with `setQuality`. Unset, the view renders exactly as `quality` alone.
   */
  qualityOptions?: QualityOptions;
  /** Keyboard control when the canvas has focus (see `strings.keyboardHelp`). Default true. */
  keyboard?: boolean;
  /** The walk view's eye height, body size and pace (see `WalkOptions`). */
  walk?: WalkOptions;
  /** Makes the gallery dialog's renderer (`openGallery`); default a new `WebGLRenderer`. */
  galleryRenderer?: () => WebGLRenderer;
  /**
   * Nodes an imported model draws (ids, or a test per node): their built-in shapes step aside
   * from the start (`setNodeDrawing(id, 'imported')`). Default none.
   */
  drawnByModel?: readonly string[] | ((node: FlowNode) => boolean);
  /** Called when the WebGL context is lost (the GPU reset, or the browser took it back): the view pauses and draws nothing until it comes back. */
  onContextLost?: (view: FlowView) => void;
  /** Called when the WebGL context comes back: the view draws again, and plays on if it was playing. */
  onContextRestored?: (view: FlowView) => void;
  /**
   * Draw loads with this motion (from `loadMotion` in `openflow3d/three`):
   * visual only. The ride and follow camera, the selection ring and the label
   * keep to the drawn pose too. Change it with `setMotion`. Default: none,
   * loads drawn as simulated.
   */
  motion?: LoadMotion | null;
}

/**
 * Who draws a node: its built-in shapes (the default), an imported model ('imported'), or
 * nothing ('hidden'). Either way loads still move over it, and picking, labels and heat maps work.
 */
export type NodeDrawing = 'built-in' | 'imported' | 'hidden';

type Listener<T> = (value: T) => void;

/**
 * Renders a simulation in 3D and runs it in real time: play, pause, speed, seek,
 * click a load to select it, follow it with the camera, and switch views.
 */
export class FlowView {
  readonly scene = new Scene();
  readonly renderer: WebGLRenderer;
  readonly perspective: PerspectiveCamera;
  readonly plan: OrthographicCamera;
  readonly controls: OrbitControls;
  readonly theme: Theme;
  readonly loads: LoadLayer;
  readonly equipment = new Group();
  private speedValue: number;
  maxStepsPerFrame: number;
  /** See `FlowViewOptions.maxSeekSteps`. */
  maxSeekSteps: number;
  /** Keep the camera on the selected load. */
  follow = true;
  /** True when the last frame could not keep up with the requested speed. */
  lagging = false;

  private readonly container: HTMLElement;
  private readonly source: Simulation | Timeline<unknown>;
  private readonly visuals = new Map<string, EquipmentVisual>();
  private readonly materials = materialCache();
  private readonly raycaster = new Raycaster();
  private readonly pointer = new Vector2();
  private pointerInside = false;
  private readonly marker: Mesh;
  private readonly tooltipEl: HTMLDivElement | null;
  private readonly labelEl: HTMLDivElement;
  private calloutOpts: { threshold: number; max: number } | null = null;
  private readonly callouts: Pinned[] = [];
  private markerFn: ((sim: Simulation) => readonly ViewMarker[]) | null = null;
  /** Marker labels: the element, its anchor, its estimated size in px (from its text, no layout read) and a leader line, made when first needed. */
  private readonly markerEls: Pinned[] = [];
  private readonly describe: (load: Load, sim: Simulation) => string;
  private readonly describeNode: (node: FlowNode, sim: Simulation) => string | null;
  private pointerMoved = false;
  private readonly resizeObserver: ResizeObserver | null;
  private readonly ownsRenderer: boolean;
  private readonly canvasAttrs: (string | null)[] = [];
  private readonly styles: [string, string];
  private mode: ViewMode = 'orbit';
  private running = false;
  private raf = 0;
  private lastFrame = 0;
  /** Simulation time the clock wants to be at; carries fractions of a step between frames. */
  private wanted = 0;
  private bounds = new Box3();
  private listeners: { select: Listener<Load | null>[]; frame: Listener<FlowView>[]; rider: Listener<RiderInfo | null>[]; pick: Listener<PickedAsset | null>[] } = { select: [], frame: [], rider: [], pick: [] };
  private readonly scratchPose = newPose();
  private readonly heatLayer: HeatLayer;
  private readonly lighting: Lighting;
  private readonly renderers: EquipmentRenderer[];
  private readonly ceiling: number | undefined;
  private models: ModelLibrary | null;
  private readonly legendEl: HTMLDivElement;
  private disposed = false;
  /** The text in use (English unless `strings` was given). */
  readonly strings: Strings;
  /** True when motion is reduced (no camera easing; no autoplay by default). */
  readonly reducedMotion: boolean;
  /** The picture quality the view was built with ('auto' resolved; a 'medium' preset counts as 'high'). See `qualitySettings` for the settings in use. */
  readonly quality: 'high' | 'low';
  private q: ViewQualitySettings;
  private lost = false;
  private lostPlaying = false;
  private readonly contextCbs: [((view: FlowView) => void)?, ((view: FlowView) => void)?];
  private readonly liveEl: HTMLDivElement;
  private readonly helpEl: HTMLDivElement;
  private readonly keyboard: boolean;
  private readonly walkOpts: Required<WalkOptions>;
  private readonly galleryRenderer: (() => WebGLRenderer) | undefined;

  constructor(opts: FlowViewOptions) {
    if (!opts || typeof opts !== 'object') throw new TypeError(`FlowView: options must be an object with container and source, got ${String(opts)}`);
    if (!opts.container || typeof (opts.container as Partial<HTMLElement>).appendChild !== 'function')
      throw new TypeError(`FlowView: container must be an HTML element to draw in, got ${shown(opts.container)}`);
    if (!(opts.source instanceof Timeline) && typeof (opts.source as Partial<Simulation> | undefined)?.advanceTo !== 'function')
      throw new TypeError(
        `FlowView: source must be a Simulation or a Timeline, got ${opts.source === undefined ? 'nothing (is the source option missing?)' : opts.source === null ? 'null' : typeof opts.source === 'object' ? 'another object' : typeof opts.source}`,
      );
    this.container = opts.container;
    this.source = opts.source;
    this.theme = { ...defaultTheme, ...opts.theme };
    this.speedValue = checkSpeed(opts.speed ?? 1);
    this.maxStepsPerFrame = wholeAtLeast1('maxStepsPerFrame', opts.maxStepsPerFrame, 5000);
    this.maxSeekSteps = wholeAtLeast1('maxSeekSteps', opts.maxSeekSteps, 10_000_000);
    if (opts.startAt !== undefined && !(typeof opts.startAt === 'number' && Number.isFinite(opts.startAt) && opts.startAt >= 0))
      throw new RangeError(`FlowView: startAt must be a finite number of seconds >= 0, got ${shown(opts.startAt)}`);
    if (opts.quality !== undefined && !QUALITIES.includes(opts.quality))
      throw new RangeError(`FlowView: quality must be one of ${QUALITIES.join(', ')}, got ${JSON.stringify(opts.quality)}`);
    if (opts.heat != null) checkHeat(opts.heat);
    if (opts.lighting != null && !LIGHTING_PRESETS.includes(opts.lighting))
      throw new RangeError(`FlowView: lighting must be one of ${LIGHTING_PRESETS.join(', ')}, got ${String(opts.lighting)}`);
    checkViewOptions(opts);
    this.strings = resolveStrings(opts.strings, 'FlowView strings');
    const strings = this.strings;
    this.describe = opts.describe ?? ((l, s) => defaultDescribe(l, s, strings));
    this.describeNode = opts.describeNode ?? ((n, s) => defaultDescribeNode(n, s, strings));
    this.reducedMotion = opts.reducedMotion ?? !!globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    this.keyboard = opts.keyboard ?? true;
    this.walkOpts = walkOptions(opts.walk);
    this.galleryRenderer = opts.galleryRenderer;
    this.contextCbs = [opts.onContextLost, opts.onContextRestored];

    const qo = opts.qualityOptions;
    const q = (this.q = qualityOf(PRESETS, PRESETS[opts.quality && opts.quality !== 'auto' ? opts.quality : autoQuality()], qo ?? {}, 'FlowView qualityOptions'));
    this.quality = q.preset === 'low' ? 'low' : 'high';

    // Renderer
    this.ownsRenderer = !opts.renderer;
    const low = q.preset === 'low';
    this.renderer = opts.renderer ?? new WebGLRenderer({ antialias: !low, preserveDrawingBuffer: true, powerPreference: low ? 'low-power' : 'high-performance' });
    this.renderer.outputColorSpace = SRGBColorSpace;
    this.renderer.toneMapping = ACESFilmicToneMapping;
    this.renderer.shadowMap.type = PCFShadowMap;
    const canvas = this.renderer.domElement;
    for (const t of CONTEXT_EVENTS) canvas.addEventListener(t, this.onContext);
    // dispose() puts back the inline styles changed here (a caller's canvas, the container's position).
    this.styles = [canvas.style.cssText, this.container.style.position];
    canvas.style.cssText += ';display:block;width:100%;height:100%;touch-action:none';
    if (getComputedStyle(this.container).position === 'static') this.container.style.position = 'relative';
    this.container.appendChild(canvas);
    // Accessibility: a focusable, named canvas with keyboard help and a live region for announcements.
    this.helpEl = hidden(this.container, `of3d-help-${++viewCount}`);
    this.helpEl.textContent = this.strings.keyboardHelp;
    this.liveEl = hidden(this.container);
    this.liveEl.setAttribute('aria-live', 'polite');
    this.liveEl.setAttribute('role', 'status');
    // A caller's canvas gets its own attributes back on dispose.
    for (const a of CANVAS_ATTRS) this.canvasAttrs.push(canvas.getAttribute(a));
    canvas.setAttribute('aria-label', this.strings.canvasLabel);
    if (this.keyboard) {
      canvas.tabIndex = 0;
      canvas.setAttribute('role', 'application');
      canvas.setAttribute('aria-describedby', this.helpEl.id);
      canvas.addEventListener('keydown', this.onKeyDown);
    } else canvas.setAttribute('role', 'img');

    // Cameras and controls
    this.perspective = new PerspectiveCamera(45, 1, 0.05, 2000);
    this.plan = new OrthographicCamera(-10, 10, 10, -10, 0.1, 2000);
    this.plan.up.set(0, 0, -1);
    this.controls = new OrbitControls(this.perspective, canvas);
    this.controls.enableDamping = !this.reducedMotion;
    this.controls.maxPolarAngle = Math.PI * 0.495;

    // Scene
    this.scene.background = new Color(this.theme.background);
    this.lighting = applyLighting(this.scene, this.renderer, opts.lighting ?? 'daylight', this.theme.shadows && q.shadows);
    const sun = this.lighting.sun;
    this.equipment.name = 'equipment';
    this.scene.add(this.equipment);

    // Heat maps must sample from time 0 in every run, or seeking would change them.
    if (this.source instanceof Timeline) {
      const tl = this.source;
      const at = tl.time;
      tl.onBuild(monitorHook);
      // A run already under way has no monitor from 0: replay it with one.
      if (at > 0) (tl.reset(), tl.seek(at));
    } else monitor(this.sim);

    // Equipment
    this.renderers = [...(opts.renderers ?? []), ...defaultRenderers];
    this.ceiling = opts.ceiling;
    this.models = opts.models ?? null;
    this.warnUnusedSlots(this.models);
    this.batchMode = opts.batch ?? 'auto';
    const dm = opts.drawnByModel;
    if (dm) for (const n of this.sim.nodes) if (typeof dm === 'function' ? dm(n) : dm.includes(n.id)) this.drawing.set(n.id, 'imported');
    this.buildEquipment();
    // Only what is shown counts (a truck away from its dock door is hidden).
    this.bounds.makeEmpty();
    const part = new Box3();
    this.equipment.updateMatrixWorld(true);
    this.equipment.traverseVisible((o) => {
      if ((o as Mesh).isMesh && !o.children.length) this.bounds.union(part.setFromObject(o));
    });
    if (this.bounds.isEmpty()) this.bounds.set(new Vector3(-5, 0, -5), new Vector3(5, 2, 5));
    // Nodes drawn by a model step aside after the bounds: the layout is framed with them.
    this.applyDrawing();

    // Floor sized to the layout
    const size = this.bounds.getSize(new Vector3());
    const centre = this.bounds.getCenter(new Vector3());
    const span = Math.max(size.x, size.z) * 4 + 60;
    // Left open where equipment goes below floor level (the truck wells in front of docks).
    const cuts = floorCuts(this.scene);
    const floor = floorMesh(centre.x, centre.z, span, this.theme.floor, cuts);
    const gridSpan = Math.ceil(Math.max(size.x, size.z) + 20);
    const grid = gridLines(centre.x, centre.z, gridSpan, this.theme.grid, cuts);
    const gm = grid.material as LineBasicMaterial;
    gm.transparent = true;
    gm.opacity = 0.5;
    this.scene.add(floor, grid);

    // Sun covers the layout
    const r = Math.max(size.x, size.z) / 2 + 4;
    if (sun) this.placeSun(sun, centre, size, r);

    // Loads
    this.loads = new LoadLayer(this.theme, 1024, this.models);
    this.loads.colorOf = opts.colorOf;
    if (opts.motion) this.loads.motion = opts.motion;
    this.loads.object.name = 'loads';
    this.scene.add(this.loads.object);
    this.applyQuality();

    // Selection marker: a ring on the floor under the selected load
    this.marker = new Mesh(
      new RingGeometry(0.5, 0.62, 40),
      new MeshBasicMaterial({ color: this.theme.highlight, side: DoubleSide, transparent: true, opacity: 0.9, depthTest: false }),
    );
    this.marker.rotation.x = -Math.PI / 2;
    this.marker.visible = false;
    this.marker.renderOrder = 10;
    this.scene.add(this.marker);

    // Heat map overlay and its legend
    this.heatLayer = new HeatLayer(this.sim.nodes);
    this.heatLayer.group.name = 'heat';
    this.scene.add(this.heatLayer.group);
    this.setBottlenecks(opts.bottlenecks ?? false);
    this.legendEl = overlay(this.container, 'of3d-heat-legend', this.theme);
    Object.assign(this.legendEl.style, { left: '12px', bottom: '12px', top: 'auto', pointerEvents: 'none', minWidth: '180px' });

    // Overlay
    this.labelEl = overlay(this.container, 'of3d-label', this.theme);
    this.labelEl.style.borderLeft = `3px solid #${this.theme.highlight.toString(16).padStart(6, '0')}`;
    this.tooltipEl = opts.tooltip === false ? null : overlay(this.container, 'of3d-tooltip', this.theme);
    if (opts.stats) this.showStats(true);

    // Events
    canvas.addEventListener('pointermove', this.onPointerMove);
    canvas.addEventListener('pointerleave', this.onPointerLeave);
    canvas.addEventListener('pointerdown', this.onPointerDown);
    canvas.addEventListener('pointerup', this.onPointerUp);
    canvas.addEventListener('keyup', this.onKeyUp);
    canvas.addEventListener('blur', this.onBlur);
    this.resizeObserver = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => this.resize()) : null;
    this.resizeObserver?.observe(this.container);
    this.resize();
    this.frameAll();
    this.setHeat(opts.heat ?? null);
    this.syncFrame();
    if (opts.startAt && opts.startAt > this.sim.time) this.seek(opts.startAt);
    this.scheduleWarm();
    if (opts.autoplay ?? !this.reducedMotion) this.play();
    else this.render();
  }

  // ------------------------------------------------------------ accessibility

  /** A one-paragraph description of what is on screen now, for screen readers. */
  summary(): string {
    const t = this.strings;
    const sim = this.sim;
    const parts = [t.time(clock(sim.time)), this.running ? `${t.playing}, ${t.speed(this.speedValue)}` : t.paused, t.loadsInSystem(sim.loadCount)];
    const down = [...sim.nodes].filter((n) => n.down).map((n) => n.id);
    if (down.length) parts.push(t.equipmentDown(down));
    const sel = this.selected;
    if (sel) parts.push(t.selected(this.describe(sel, sim).replace(/\n/g, ', ')));
    return `${parts.join('. ')}.`;
  }

  /** Say something through the view's live region (screen readers read it out). */
  announce(text: string): void {
    // Clearing first makes a repeat of the same text be read again.
    this.liveEl.textContent = '';
    queueMicrotask(() => (this.liveEl.textContent = text));
  }

  private readonly onKeyDown = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const t = this.strings;
    const wk = walkKeyOf(e);
    if (this.walkKey(wk, true)) {
      e.preventDefault();
      return;
    }
    const speeds = [1, 2, 5, 10, 20, 50, 100, 200, 500];
    // The next step up or down from any speed; never slower on + or faster on − (outside 1–500× it stays).
    const step = (dir: 1 | -1) => {
      const v = this.speedValue;
      const next = dir > 0 ? (speeds.find((x) => x > v) ?? Math.max(v, 500)) : ([...speeds].reverse().find((x) => x < v) ?? Math.min(v, 1));
      this.speed = next;
      this.announce(t.speed(next));
    };
    const pan = (dx: number, dz: number) => {
      const size = this.bounds.getSize(new Vector3());
      const d = Math.max(size.x, size.z, 10) * 0.05;
      const off = new Vector3(dx * d, 0, dz * d);
      if (this.mode !== 'plan') off.applyAxisAngle(new Vector3(0, 1, 0), Math.atan2(this.perspective.position.x - this.controls.target.x, this.perspective.position.z - this.controls.target.z));
      this.controls.target.add(off);
      this.camera.position.add(off);
      this.controls.update();
    };
    let handled = true;
    // Letters work with Caps Lock or Shift held too.
    const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    switch (key) {
      case ' ':
      case 'k':
        if (this.running) this.pause();
        else this.play();
        this.announce(this.running ? t.playing : t.paused);
        break;
      case '+':
      case '=':
        step(1);
        break;
      case '-':
      case '_':
        step(-1);
        break;
      case ',':
      case '.':
        this.seek(Math.max(0, this.sim.time + (key === '.' ? 10 : -10)));
        this.announce(t.time(clock(this.sim.time)));
        break;
      case 'n':
      case 'p': {
        const ids = [...this.sim.loads].map((l) => l.id).sort((a, b) => a - b);
        if (!ids.length) break;
        const cur = this.loads.selectedId;
        let i = cur === null ? -1 : ids.findIndex((x) => x >= cur);
        if (key === 'n') i = cur === null || i < 0 ? 0 : ids[i] === cur ? (i + 1) % ids.length : i;
        else i = cur === null || i < 0 ? ids.length - 1 : (i - 1 + ids.length) % ids.length;
        this.select(ids[i]!);
        const l = this.selected;
        if (l) this.announce(t.selected(this.describe(l, this.sim).replace(/\n/g, ', ')));
        break;
      }
      case 'Escape':
        if (this.loads.selectedId === null && this.riderId === null) handled = false;
        else this.select(null);
        break;
      case '1':
      case '2':
      case '3':
      case '4': {
        const mode = (['orbit', 'plan', 'ride', 'walk'] as const)[Number(e.key) - 1]!;
        this.setView(mode);
        this.announce(this.mode === 'plan' ? t.viewPlan : this.mode === 'ride' ? t.viewRide : this.mode === 'walk' ? t.viewWalk : t.viewOrbit);
        break;
      }
      case 'h': {
        const kinds: (HeatKind | null)[] = [null, 'congestion', 'utilisation'];
        const next = kinds[(kinds.indexOf(this.heat) + 1) % kinds.length] ?? null;
        this.setHeat(next);
        this.announce(next === 'congestion' ? t.heatCongestion : next === 'utilisation' ? t.heatUtilisation : t.heatOff);
        break;
      }
      // I reads the summary in every view; S too, except in the walk view, where S (and Shift+S) walks back.
      case 'i':
      case 's':
        this.announce(this.summary());
        break;
      case 'ArrowLeft':
        pan(-1, 0);
        break;
      case 'ArrowRight':
        pan(1, 0);
        break;
      case 'ArrowUp':
        pan(0, -1);
        break;
      case 'ArrowDown':
        pan(0, 1);
        break;
      default:
        handled = false;
    }
    if (handled) {
      e.preventDefault();
      if (!this.running) this.render();
    }
  };

  // ------------------------------------------------------------ simulation

  /** The current simulation (a timeline replaces it when seeking backward). */
  get sim(): Simulation {
    return this.source instanceof Timeline ? this.source.sim : this.source;
  }

  get time(): number {
    return this.sim.time;
  }

  get playing(): boolean {
    return this.running;
  }

  /** Simulated seconds per real second. */
  get speed(): number {
    return this.speedValue;
  }

  set speed(v: number) {
    checkSpeed(v);
    if (v === this.speedValue) return;
    this.speedValue = v;
    this.notify();
  }

  /** Throw a clear error for calls that need the scene after `dispose()` freed it. */
  private assertLive(what: string): void {
    if (this.disposed) throw new Error(`FlowView.${what}: the view has been disposed; make a new FlowView`);
  }

  /** Tell listeners the view's state changed, even with no new frame (paused, speed, view). */
  private notify(): void {
    if (!this.disposed) this.emit('frame', this);
  }

  play(): void {
    if (this.running || this.disposed) return;
    this.running = true;
    this.notify();
    this.lastFrame = performance.now();
    this.wanted = this.sim.time;
    this.nextFrame();
  }

  /** Ask for the next frame, in place of one already asked for: paused and played within a frame is still one loop. */
  private nextFrame(): void {
    cancelAnimationFrame(this.raf);
    this.raf = requestAnimationFrame(this.tick);
  }

  pause(): void {
    // Paused while the context is lost: stay paused when it comes back.
    if (this.lost) this.lostPlaying = false;
    if (!this.running) return;
    this.running = false;
    cancelAnimationFrame(this.raf);
    this.notify();
  }

  /**
   * Show simulation time `t`. With a Timeline source, seeking backward rebuilds
   * the run; with a plain Simulation, only forward seeks are possible.
   * `t` must be finite (else RangeError); below 0 means 0. A forward seek takes
   * at most `maxSeekSteps` steps.
   */
  seek(t: number): void {
    this.assertLive('seek');
    if (typeof t !== 'number' || !Number.isFinite(t)) throw new RangeError(`FlowView.seek: time must be a finite number of seconds, got ${String(t)}`);
    t = Math.max(0, t);
    const sim = this.sim;
    const reach = sim.time + this.maxSeekSteps * sim.dt;
    if (t > reach) {
      console.warn(`openflow3d: seek(${t}) is more than maxSeekSteps (${this.maxSeekSteps}) steps ahead; stopping at ${reach.toFixed(2)} s`);
      t = reach;
    }
    if (this.source instanceof Timeline) this.source.seek(t);
    else if (t < sim.time - sim.dt) console.warn(`openflow3d: seek(${t}) is before the simulation's time (${sim.time.toFixed(2)} s); a Simulation only runs forward (pass a Timeline to seek back)`);
    else sim.advanceTo(t, this.maxSeekSteps);
    this.wanted = this.sim.time;
    this.syncFrame();
    // Paused, the frame loop won't move a ride or follow camera: bring it along now (a no-op with nothing followed or ridden).
    if (!this.running) {
      this.updateFollow(1);
      this.syncLoads();
      this.render();
    }
  }

  /**
   * Seek to `t` and draw one frame synchronously. Same `t`, same picture: use it
   * for frame-by-frame video capture (pause first).
   */
  renderAt(t: number): void {
    this.assertLive('renderAt');
    this.seek(t);
    this.controls.update();
    this.updateFollow(1);
    // Level-of-detail models follow the camera's distance: choose them where the camera is now.
    this.syncLoads();
    this.render();
  }

  // ------------------------------------------------------------ selection

  /** The selected load, if it is still in the system. */
  get selected(): Load | null {
    const id = this.loads.selectedId;
    return id === null ? null : (this.sim.getLoad(id) ?? null);
  }

  /** Select a load by id (or null to clear). An id of a load not in the system selects nothing. */
  select(id: number | null): void {
    this.assertLive('select');
    if (id !== null && !(Number.isInteger(id) && id >= 0)) throw new RangeError(`FlowView.select: id must be a load id (a whole number >= 0) or null, got ${shown(id)}`);
    // An id not in the system selects nothing (so the frame update doesn't clear it again).
    this.loads.selectedId = id !== null && this.sim.getLoad(id) ? id : null;
    if (this.riderId !== null) this.setRider(null, id !== null);
    if (id === null && this.mode === 'ride') this.setView('orbit');
    this.pickLoad();
    this.emit('select', this.selected);
    this.syncFrame();
    if (!this.running) this.render();
  }

  /** Id of the load at a canvas pixel position, or null. */
  pickAt(clientX: number, clientY: number): number | null {
    this.assertLive('pickAt');
    this.aim(clientX, clientY);
    return this.loads.pick(this.raycaster);
  }

  /** Point the raycaster through a canvas pixel position. */
  private aim(cx: number, cy: number): void {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointer.set(((cx - rect.left) / (rect.width || 1)) * 2 - 1, -((cy - rect.top) / (rect.height || 1)) * 2 + 1);
    this.raycaster.setFromCamera(this.pointer, this.camera);
  }

  /**
   * Listen for selection changes or frames. Returns a function that stops listening.
   * A listener that throws doesn't stop playback or the other listeners: its
   * first error is reported with `console.error`.
   */
  on(event: 'select', fn: Listener<Load | null>): () => void;
  on(event: 'frame', fn: Listener<FlowView>): () => void;
  /** A person, vehicle or machine was selected (or the selection cleared): see `selectRider`. */
  on(event: 'rider', fn: Listener<RiderInfo | null>): () => void;
  /** Something was clicked (a load, a rider or equipment), or a click on nothing cleared it: see `picked`. */
  on(event: 'pick', fn: Listener<PickedAsset | null>): () => void;
  on(event: 'select' | 'frame' | 'rider' | 'pick', fn: Listener<never>): () => void {
    if (!Object.hasOwn(this.listeners, event)) throw new TypeError(`FlowView.on: unknown event ${JSON.stringify(event)} (events: select, frame, rider, pick)`);
    if (typeof fn !== 'function') throw new TypeError(`FlowView.on('${event}'): the listener must be a function, got ${fn === null ? 'null' : typeof fn}`);
    const list = this.listeners[event] as Listener<unknown>[];
    list.push(fn as Listener<unknown>);
    return () => {
      const i = list.indexOf(fn as Listener<unknown>);
      if (i >= 0) list.splice(i, 1);
    };
  }

  private emit(event: 'select', v: Load | null): void;
  private emit(event: 'frame', v: FlowView): void;
  private emit(event: 'rider', v: RiderInfo | null): void;
  private emit(event: 'pick', v: PickedAsset | null): void;
  private emit(event: 'select' | 'frame' | 'rider' | 'pick', v: unknown): void {
    // A listener that throws doesn't stop playback or the other listeners (as `sim.on`): its first error is reported.
    for (const fn of (this.listeners[event] as Listener<unknown>[]).slice())
      try {
        fn(v);
      } catch (err) {
        if (this.failed.has(fn)) continue;
        this.failed.add(fn);
        console.error(`openflow3d: a FlowView "${event}" listener threw (later errors from it are not reported):`, err);
      }
  }
  private readonly failed = new WeakSet<object>();

  // ------------------------------------------------------------ cameras

  get camera(): PerspectiveCamera | OrthographicCamera {
    return this.mode === 'plan' ? this.plan : this.perspective;
  }

  get view(): ViewMode {
    return this.mode;
  }

  /** Orbit (free 3D), plan (top-down) or ride (behind the selected load). */
  setView(mode: ViewMode): void {
    this.assertLive('setView');
    if (!VIEW_MODES.includes(mode)) throw new RangeError(`FlowView.setView: view must be one of ${VIEW_MODES.join(', ')}, got ${String(mode)}`);
    if (mode === 'ride' && !this.selected && !this.rider) mode = 'orbit';
    const prev = this.mode;
    if (prev === 'ride' && mode !== 'ride') this.showRiderBody(true);
    if (prev === 'walk' && mode !== 'walk') this.leaveWalk();
    this.mode = mode;
    const target = this.controls.target.clone();
    this.controls.object = this.camera;
    this.controls.enableRotate = mode === 'orbit';
    this.controls.enabled = mode !== 'ride' && mode !== 'walk';
    if (mode === 'walk' && prev !== 'walk') this.enterWalk(prev);
    if (mode === 'plan') {
      this.controls.screenSpacePanning = true;
      this.fitPlan(target);
    } else if (mode === 'orbit' && prev === 'walk') {
      this.controls.screenSpacePanning = true;
      this.controls.update();
    } else if (mode === 'orbit' && prev !== 'orbit') {
      this.controls.screenSpacePanning = true;
      this.frameAll();
    }
    this.resize();
    if (!this.running) this.render();
    this.notify();
  }

  /** Point the camera so the whole layout is in view. */
  frameAll(): void {
    this.assertLive('frameAll');
    const centre = this.bounds.getCenter(new Vector3());
    const size = this.bounds.getSize(new Vector3());
    const radius = Math.max(size.length() / 2, 3);
    if (this.mode === 'plan') {
      this.fitPlan(centre);
      return;
    }
    // Start from the bounding sphere, then tighten until the layout's corners fill
    // about 90% of the view in its tighter direction (the sphere alone leaves long,
    // flat layouts small in a wide view).
    const cam = this.perspective;
    cam.aspect = this.aspect();
    cam.updateProjectionMatrix();
    const dir = new Vector3(0.55, 0.6, 0.6).normalize();
    let dist = radius / Math.tan((cam.fov * Math.PI) / 360);
    const b = this.bounds;
    const corners = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => new Vector3(i & 1 ? b.max.x : b.min.x, i & 2 ? b.max.y : b.min.y, i & 4 ? b.max.z : b.min.z));
    const p = new Vector3();
    for (let k = 0; k < 6; k++) {
      cam.position.copy(centre).addScaledVector(dir, dist);
      cam.lookAt(centre);
      cam.updateMatrixWorld();
      let reach = 0;
      for (const c of corners) {
        p.copy(c).project(cam);
        if (p.z > 1) { reach = 2; break; } // behind the camera: back off
        reach = Math.max(reach, Math.abs(p.x), Math.abs(p.y));
      }
      if (reach <= 0) break;
      dist = Math.max(dist * (0.35 + 0.65 * (reach / 0.9)), radius * 0.6);
    }
    cam.position.copy(centre).addScaledVector(dir, dist);
    this.controls.target.copy(centre);
    this.controls.update();
  }

  /** Put the 3D camera at `position`, looking at `target` (world metres), and switch to the 3D view. */
  setCamera(position: { x: number; y: number; z: number }, target: { x: number; y: number; z: number }): void {
    this.assertLive('setCamera');
    checkPoint('position', position);
    checkPoint('target', target);
    if (this.mode !== 'orbit') this.setView('orbit');
    this.perspective.position.set(position.x, position.y, position.z);
    this.controls.target.set(target.x, target.y, target.z);
    this.controls.update();
    if (!this.running) this.render();
  }

  private fitPlan(centre: Vector3): void {
    const size = this.bounds.getSize(new Vector3());
    const aspect = this.aspect();
    const half = Math.max(size.x / aspect, size.z) / 2 + 1.5;
    this.plan.zoom = 1;
    this.plan.top = half;
    this.plan.bottom = -half;
    this.plan.left = -half * aspect;
    this.plan.right = half * aspect;
    this.plan.position.set(centre.x, this.bounds.max.y + 50, centre.z);
    this.plan.lookAt(centre.x, 0, centre.z);
    this.plan.updateProjectionMatrix();
    this.controls.target.set(centre.x, 0, centre.z);
    this.controls.update();
  }

  private aspect(): number {
    const w = this.container.clientWidth || 1;
    const h = this.container.clientHeight || 1;
    return w / h;
  }

  resize(): void {
    this.assertLive('resize');
    const w = this.container.clientWidth || 1;
    const h = this.container.clientHeight || 1;
    this.renderer.setSize(w, h, false);
    this.perspective.aspect = w / h;
    this.perspective.updateProjectionMatrix();
    const half = (this.plan.top - this.plan.bottom) / 2;
    this.plan.left = -half * (w / h);
    this.plan.right = half * (w / h);
    this.plan.updateProjectionMatrix();
    if (!this.running) this.render();
  }

  // ------------------------------------------------------------ quality and the WebGL context

  /** The picture settings in use (a copy): see `setQuality`. */
  get qualitySettings(): ViewQualitySettings {
    return { ...this.q };
  }

  /**
   * Change the picture settings: a preset ('low', 'medium', 'high'), or
   * overrides on the settings in use, with `preset` to start from that preset
   * instead. Antialiasing stays as the view was built.
   */
  setQuality(quality: QualityPreset | QualityOptions): void {
    this.assertLive('setQuality');
    this.q = qualityOf(PRESETS, this.q, typeof quality === 'string' ? { preset: quality } : quality, 'FlowView.setQuality');
    this.applyQuality();
    if (!this.running) this.render();
  }

  private applyQuality(): void {
    const { q, renderer: r } = this;
    const sun = this.lighting.sun;
    const shadows = this.theme.shadows && q.shadows;
    r.setPixelRatio(q.pixelRatio > 1 ? Math.min(q.pixelRatio, globalThis.devicePixelRatio ?? 1) : q.pixelRatio);
    r.shadowMap.enabled = shadows;
    if (sun) {
      sun.castShadow = shadows;
      const size = shadowMapSizeFor(r, q);
      if (sun.shadow.mapSize.x !== size) {
        sun.shadow.mapSize.setScalar(size);
        sun.shadow.map?.dispose();
        sun.shadow.map = null;
      }
    }
    this.loads.lodScale = q.lodScale;
    filterTextures(this.renderer, this.q, this.scene);
  }

  /** True while the WebGL context is lost (see `onContextLost`). */
  get contextLost(): boolean {
    return this.lost;
  }

  /** A lost context (the GPU reset, or the browser took it back) pauses the view; when it comes back the view draws, and plays on if it was playing. */
  private readonly onContext = (e: Event) => {
    const lost = e.type === 'webglcontextlost';
    if (lost) {
      e.preventDefault();
      this.lostPlaying = this.running;
      this.pause();
      this.lost = true;
    } else {
      // three.js has made its GL state again and uploads geometry and textures as they are drawn; the environment map is made on the GPU, so make it again.
      this.lost = false;
      this.lighting.restore?.();
      if (this.lostPlaying) this.play();
      else this.render();
    }
    (lost ? this.contextCbs[0] : this.contextCbs[1])?.(this);
  };

  // ------------------------------------------------------------ gallery

  private pickedValue: PickedAsset | null = null;
  private galleryValue: Gallery | null = null;

  /** The last thing clicked: a load, a person, vehicle or machine, or a piece of equipment (null after a click on nothing). */
  get picked(): PickedAsset | null {
    return this.pickedValue;
  }

  /** The selected load is what the gallery shows; clearing it clears a picked load. */
  private pickLoad(): void {
    const l = this.selected;
    if (l) this.setPicked({ kind: 'load', id: String(l.id), label: this.describe(l, this.sim).split('\n')[0] ?? String(l.id) });
    else if (this.pickedValue?.kind === 'load') this.setPicked(null);
  }

  private setPicked(p: PickedAsset | null): void {
    if (p?.kind === this.pickedValue?.kind && p?.id === this.pickedValue?.id) return;
    this.pickedValue = p;
    this.emit('pick', p);
  }

  /** True while the gallery dialog is open. */
  get galleryOpen(): boolean {
    return !!this.galleryValue?.open;
  }

  /**
   * Show one asset on its own in a dialog over the view, to rotate, pan and
   * zoom: by default the last thing clicked (`picked`); or name equipment by
   * node id, a rider by rider id, or a load. Its moving parts are where they
   * are now. Returns false when there is nothing to show.
   */
  openGallery(asset: PickedAsset | null = this.pickedValue): boolean {
    this.assertLive('openGallery');
    this.galleryValue?.close();
    if (!asset) return false;
    if (typeof asset !== 'object' || !['equipment', 'rider', 'load'].includes(asset.kind) || typeof asset.id !== 'string' || typeof asset.label !== 'string')
      throw new TypeError(`FlowView.openGallery: asset must be { kind: 'equipment' | 'rider' | 'load', id: string, label: string } (as picked gives), got ${JSON.stringify(asset)?.slice(0, 120)}`);
    const built = this.galleryObject(asset);
    if (!built) return false;
    const t = this.strings;
    this.galleryValue = new Gallery({
      object: built.object,
      title: built.title,
      subtitle: built.subtitle,
      theme: this.theme,
      text: { close: t.galleryClose, reset: t.galleryReset, help: t.galleryHelp },
      free: built.free,
      reducedMotion: this.reducedMotion,
      renderer: this.galleryRenderer?.(),
      onClose: () => {
        this.galleryValue = null;
      },
    });
    this.announce(`${t.gallery}: ${built.title}`);
    return true;
  }

  /** Close the gallery dialog, if it is open. */
  closeGallery(): void {
    this.galleryValue?.close();
  }

  private galleryObject(a: PickedAsset): { object: Object3D; title: string; subtitle?: string; free?: (o: Object3D) => void } | null {
    const sim = this.sim;
    if (a.kind === 'load') {
      const load = sim.getLoad(Number(a.id));
      if (!load) return null;
      const model = this.models?.forLoadOf(load) ?? null;
      let object: Object3D;
      if (model) object = model.instantiate();
      else {
        const m = new Mesh(new BoxGeometry(load.length, load.height, load.width).translate(0, load.height / 2, 0), new MeshStandardMaterial({ color: load.color ?? this.theme.load, roughness: 0.6 }));
        object = m;
      }
      return { object, title: a.label, subtitle: this.describe(load, sim), free: (o) => this.freeObject(o) };
    }
    if (a.kind === 'rider') {
      const r = this.riderIndex.get(a.id);
      if (!r) return null;
      const body = r.rider.object;
      if (body) {
        // A copy of the figure or vehicle as it stands now, its own geometry and materials shared.
        body.updateWorldMatrix(true, false);
        const copy = cloneSkinned(body);
        copy.traverse((o) => o.layers.set(0));
        body.matrixWorld.decompose(copy.position, copy.quaternion, copy.scale);
        return { object: copy, title: r.rider.label };
      }
      // Drawn as part of its equipment (instanced shuttles and vehicles): show the equipment.
      return this.galleryObject({ kind: 'equipment', id: r.node, label: r.rider.label });
    }
    let node: FlowNode;
    try {
      node = sim.node(a.id);
    } catch {
      return null;
    }
    // Built afresh: the view's own copy may be merged into batches with its neighbours.
    const ctx: BuildContext = { theme: this.theme, material: this.materials, models: this.models, ceiling: this.ceiling, strings: this.strings };
    for (const r of this.renderers) {
      const v = r(node, ctx);
      if (!v) continue;
      v.update?.(node, sim);
      return { object: v.object, title: a.label === a.id ? node.id : a.label, subtitle: this.describeNode(node, sim) ?? undefined, free: (o) => this.freeObject(o) };
    }
    return null;
  }

  // ------------------------------------------------------------ riders

  private readonly riderIndex = new Map<string, { rider: Rider; node: string }>();
  private riderId: string | null = null;
  private readonly riderPose = newPose();
  private hiddenBody: Object3D | null = null;

  /** Everything that can be ridden: people, vehicles, shuttles, lift carriages (from the renderers' `riders`). */
  get riders(): RiderInfo[] {
    return [...this.riderIndex.values()].map(({ rider, node }) => ({ id: rider.id, label: rider.label, node }));
  }

  /** The selected person, vehicle or machine, or null. */
  get rider(): RiderInfo | null {
    const r = this.riderId === null ? undefined : this.riderIndex.get(this.riderId);
    return r ? { id: r.rider.id, label: r.rider.label, node: r.node } : null;
  }

  /**
   * Select a person, vehicle or machine by id (see `riders`), or null to clear.
   * Selecting one clears the load selection; the ride view (`setView('ride')`)
   * then looks out through its eyes. Throws on an unknown id.
   */
  selectRider(id: string | null): void {
    this.assertLive('selectRider');
    if (id !== null && !this.riderIndex.has(id)) {
      const known = [...this.riderIndex.keys()];
      throw new RangeError(`FlowView.selectRider: no rider "${String(id)}"${known.length ? ` (there are ${known.length}, e.g. "${known[0]}")` : ' (nothing in this view can be ridden)'}`);
    }
    if (id !== null && this.loads.selectedId !== null) {
      this.loads.selectedId = null;
      this.emit('select', null);
    }
    this.setRider(id);
    if (id !== null) this.announce(this.strings.selected(this.rider!.label));
    this.syncFrame();
    if (!this.running) this.render();
  }

  /** Select a person, vehicle or machine and ride along with it (`selectRider` then the ride view). */
  ride(id: string): void {
    this.selectRider(id);
    this.setView('ride');
  }

  /** `keepPick`: a load is being picked instead, so leave the pick to it. */
  private setRider(id: string | null, keepPick = false): void {
    if (id === this.riderId) return;
    this.showRiderBody(true);
    this.riderId = id;
    if (id === null && this.mode === 'ride' && !this.selected) this.setView('orbit');
    const r = this.rider;
    if (r) this.setPicked({ kind: 'rider', id: r.id, label: r.label });
    else if (this.pickedValue?.kind === 'rider' && !keepPick) this.setPicked(null);
    this.emit('rider', r);
  }

  private riderEye(): Pose | null {
    const r = this.riderId === null ? undefined : this.riderIndex.get(this.riderId);
    if (!r) return null;
    let node: FlowNode;
    try {
      node = this.sim.node(r.node);
    } catch {
      return null;
    }
    return r.rider.eye(node, this.riderPose);
  }

  private readonly lookAhead = new Vector3();

  private followRider(alpha: number): void {
    const e = this.riderEye();
    if (!e) return;
    if (this.mode !== 'ride') {
      // Selected, not ridden: the orbit camera keeps it in view as it does a selected load.
      if (!this.follow) return;
      const delta = new Vector3(e.x, e.y * 0.6, e.z).sub(this.controls.target).multiplyScalar(alpha);
      this.controls.target.add(delta);
      if (this.mode === 'orbit') this.perspective.position.add(delta);
      else {
        this.plan.position.x += delta.x;
        this.plan.position.z += delta.z;
      }
      return;
    }
    this.showRiderBody(false);
    const cam = this.perspective;
    const cp = Math.cos(e.pitch);
    const want = new Vector3(e.x, e.y, e.z);
    // Eyes move with the rider; the gaze turns smoothly (people and vehicles turn on the spot).
    const look = new Vector3(Math.cos(e.yaw) * cp, Math.sin(e.pitch), Math.sin(e.yaw) * cp);
    if (alpha >= 1 || cam.position.distanceTo(want) > 3) {
      cam.position.copy(want);
      this.lookAhead.copy(look);
    } else {
      cam.position.lerp(want, Math.min(1, alpha * 3));
      this.lookAhead.lerp(look, alpha).normalize();
    }
    cam.lookAt(cam.position.x + this.lookAhead.x, cam.position.y + this.lookAhead.y, cam.position.z + this.lookAhead.z);
  }

  /** The ridden body would fill the view: hide it from the camera (layer 1) while riding. */
  private showRiderBody(show: boolean): void {
    if (show) {
      this.hiddenBody?.traverse((o) => o.layers.set(0));
      this.hiddenBody = null;
      return;
    }
    const body = this.riderId === null ? undefined : this.riderIndex.get(this.riderId)?.rider.object;
    if (!body || body === this.hiddenBody) return;
    this.hiddenBody?.traverse((o) => o.layers.set(0));
    body.traverse((o) => o.layers.set(1));
    this.hiddenBody = body;
  }

  /** The rider nearest a canvas pixel position (within 24 px of its body, eye to feet), or null. */
  pickRider(clientX: number, clientY: number): string | null {
    this.assertLive('pickRider');
    if (!this.riderIndex.size) return null;
    const rect = this.renderer.domElement.getBoundingClientRect();
    const w = rect.width || 1;
    const h = rect.height || 1;
    const cam = this.camera;
    cam.updateMatrixWorld();
    const p = new Vector3();
    const q = new Vector3();
    const out = newPose();
    let best: string | null = null;
    let bestD = 24;
    for (const [id, { rider, node }] of this.riderIndex) {
      let n: FlowNode;
      try {
        n = this.sim.node(node);
      } catch {
        continue;
      }
      const e = rider.eye(n, out);
      if (!e) continue;
      // The body as a line from the eye down to about the feet, on screen.
      p.set(e.x, e.y, e.z).project(cam);
      q.set(e.x, e.y - Math.min(1.5, e.y * 0.9), e.z).project(cam);
      if (p.z > 1 || p.z < -1 || q.z > 1 || q.z < -1) continue;
      const ax = rect.left + ((p.x + 1) / 2) * w;
      const ay = rect.top + ((1 - p.y) / 2) * h;
      const bx = rect.left + ((q.x + 1) / 2) * w;
      const by = rect.top + ((1 - q.y) / 2) * h;
      const len2 = (bx - ax) ** 2 + (by - ay) ** 2;
      const t = len2 ? Math.max(0, Math.min(1, ((clientX - ax) * (bx - ax) + (clientY - ay) * (by - ay)) / len2)) : 0;
      const d = Math.hypot(ax + t * (bx - ax) - clientX, ay + t * (by - ay) - clientY);
      if (d < bestD) {
        bestD = d;
        best = id;
      }
    }
    return best;
  }

  // ------------------------------------------------------------ walk

  private walkerValue: Walker | null = null;
  private walkWorldValue: CollisionWorld | null = null;
  private readonly walkKeys = new Set<string>();
  private walkRaf = 0;
  private walkLast = 0;

  /**
   * What the walk view can't walk through: the fixed equipment (`simulationWorld`)
   * and each storage aisle's racks, lifts and aisle as one block, and sorter loops, built on first
   * use. Add the building's walls and columns here, e.g.
   * `view.walkWorld.add('wall-n', box(80, 0.3, 10), { x: 0, y: 0, z: -20 })`.
   */
  get walkWorld(): CollisionWorld {
    this.assertLive('walkWorld');
    if (this.walkWorldValue) return this.walkWorldValue;
    const w = simulationWorld(this.sim);
    const p = newPose();
    const q = newPose();
    for (const n of this.sim.nodes) {
      if (n instanceof LoopSorter) {
        // The loop, floor to carrier deck, 1.4 m wide, in 1 m pieces.
        const k = Math.max(4, Math.ceil(n.path.length));
        for (let i = 0; i < k; i++) {
          n.path.pointAt((i / k) * n.path.length, p);
          n.path.pointAt(((i + 1) / k) * n.path.length, q);
          const run = Math.hypot(q.x - p.x, q.z - p.z);
          w.add(`${n.id}#${i}`, box(run + 0.05, 1.4, Math.max(0.4, p.y)), { x: (p.x + q.x) / 2, y: 0, z: (p.z + q.z) / 2, yaw: Math.atan2(q.z - p.z, q.x - p.x) }, n.id);
        }
      }
      (n as FlowNode).solids?.().forEach((s, i) => w.add(`${n.id}#solid${i}`, box(s.length, s.width, s.height), s.at, n.id));
      if (!(n instanceof StorageAisle)) continue;
      const len = n.frontLength + n.rackLength;
      toWorld(n.frame, len / 2, 0, 0, p);
      w.add(`${n.id}#rack`, box(len, 1 + 2 * n.depth * n.slotDepth, n.levelY(n.levels - 1) + n.levelHeight), { x: p.x, y: n.frame.origin.y, z: p.z, yaw: n.frame.yaw }, n.id);
    }
    return (this.walkWorldValue = w);
  }

  /** The walker behind the walk view: position, heading and gaze. */
  get walker(): Walker {
    return (this.walkerValue ??= new Walker(this.walkWorld, this.walkOpts));
  }

  /**
   * Switch to the walk view standing at the free spot nearest (x, z), facing
   * `yaw` radians (0 faces +x, π/2 faces +z). Returns false when no spot within
   * 30 m is free.
   */
  walkTo(position: { x: number; z: number }, yaw?: number): boolean {
    this.assertLive('walkTo');
    if (!(Number.isFinite(position?.x) && Number.isFinite(position?.z))) throw new RangeError(`FlowView.walkTo: position must be { x, z } with finite numbers, got ${shown(position)}`);
    if (yaw !== undefined && !Number.isFinite(yaw)) throw new RangeError(`FlowView.walkTo: yaw must be a finite number of radians, got ${shown(yaw)}`);
    if (this.mode !== 'walk') this.setView('walk');
    const w = this.walker;
    const ok = w.placeNear(position.x, position.z);
    if (yaw !== undefined) w.yaw = yaw;
    w.pitch = 0;
    this.placeWalkCamera();
    if (!this.running) this.render();
    return ok;
  }

  private enterWalk(prev: ViewMode): void {
    const w = this.walker;
    // Stand where the 3D view was looking, facing the same way.
    const t = this.controls.target;
    const from = prev === 'plan' ? null : this.perspective.position;
    if (!w.placeNear(t.x, t.z)) {
      w.x = t.x;
      w.z = t.z;
    }
    if (from && Math.hypot(t.x - from.x, t.z - from.z) > 0.1) w.yaw = Math.atan2(t.z - from.z, t.x - from.x);
    w.pitch = -0.05;
    this.placeWalkCamera();
  }

  private leaveWalk(): void {
    this.walkKeys.clear();
    this.walkerValue?.stop();
    cancelAnimationFrame(this.walkRaf);
    this.walkRaf = 0;
    // Back in 3D, orbit around the spot just ahead of where the walk ended.
    const w = this.walkerValue;
    if (!w) return;
    this.controls.target.set(w.x + Math.cos(w.yaw) * 4, w.y, w.z + Math.sin(w.yaw) * 4);
    this.perspective.position.set(w.x - Math.cos(w.yaw) * 6, w.y + 7, w.z - Math.sin(w.yaw) * 6);
  }

  private placeWalkCamera(): void {
    const w = this.walker;
    const cam = this.perspective;
    const cp = Math.cos(w.pitch);
    cam.position.set(w.x, w.y + w.eye, w.z);
    cam.lookAt(w.x + Math.cos(w.yaw) * cp, w.y + w.eye + Math.sin(w.pitch), w.z + Math.sin(w.yaw) * cp);
  }

  private walkInput(): { forward: number; side: number; turn: number; hurry: boolean } {
    const k = (...names: string[]) => (names.some((n) => this.walkKeys.has(n)) ? 1 : 0);
    return {
      forward: k('arrowup', 'w') - k('arrowdown', 's'),
      side: k('d') - k('a'),
      turn: k('arrowright', 'e') - k('arrowleft', 'q'),
      hurry: k('shift') === 1,
    };
  }

  private stepWalk(dt: number): boolean {
    const moved = this.walker.step(dt, this.walkInput());
    if (moved) this.placeWalkCamera();
    return moved;
  }

  /** While paused, keys and glides need frames of their own. */
  private walkLoop(): void {
    if (this.running || this.walkRaf || this.disposed) return;
    this.walkLast = performance.now();
    const go = (now: number) => {
      this.walkRaf = 0;
      if (this.running || this.disposed || this.mode !== 'walk') return;
      // A frame stamp can be earlier than the key press that started the loop: never step backwards.
      const dt = Math.min(0.1, Math.max(0, (now - this.walkLast) / 1000));
      this.walkLast = now;
      if (this.stepWalk(dt) || this.walkKeys.size) {
        this.render();
        this.walkRaf = requestAnimationFrame(go);
      }
    };
    this.walkRaf = requestAnimationFrame(go);
  }

  private walkToPointer(cx: number, cy: number): void {
    this.aim(cx, cy); // the walk view's camera is the perspective one
    // A tap walks on the level the walker stands on (stairs take it to another).
    const w = this.walker;
    FLOOR.constant = -w.y;
    const hit = this.raycaster.ray.intersectPlane(FLOOR, new Vector3());
    if (!hit || hit.distanceTo(this.perspective.position) > 60) return;
    if (this.reducedMotion) {
      w.placeNear(hit.x, hit.z, 3, w.y);
      this.placeWalkCamera();
      if (!this.running) this.render();
    } else if (w.goTo(hit.x, hit.z)) this.walkLoop();
  }

  private readonly onKeyUp = (e: KeyboardEvent) => {
    this.walkKey(walkKeyOf(e), false);
  };

  /**
   * Press (`down` true) or release a walk key: an arrow, W, A, S, D, Q, E or
   * Shift (`KeyboardEvent.key` values). For pages with `keyboard: false` that
   * handle keys themselves. Returns true when the key was used: in the walk
   * view, a walk key.
   */
  walkKey(key: string, down: boolean): boolean {
    this.assertLive('walkKey');
    // Any string is fine (keys it doesn't use return false); only a non-string is a mistake.
    if (typeof key !== 'string') throw new TypeError(`FlowView.walkKey: key must be a KeyboardEvent.key string such as "w" or "ArrowUp", got ${key === null ? 'null' : typeof key}`);
    const k = key.toLowerCase();
    if (!down) return this.walkKeys.delete(k);
    if (this.mode !== 'walk' || !WALK_KEYS.has(k)) return false;
    this.walkKeys.add(k);
    this.walkLoop();
    return true;
  }

  private readonly onBlur = () => {
    this.walkKeys.clear();
  };

  // ------------------------------------------------------------ frame loop

  private readonly tick = (now: number) => {
    if (!this.running || this.disposed) return;
    try {
      this.frame(now);
    } catch (err) {
      // The model or the renderer failed: stop, so \`playing\` says so, and let the error through.
      this.pause();
      throw err;
    }
    if (this.running) this.nextFrame();
  };

  private frame(now: number): void {
    const realDt = Math.min(0.1, (now - this.lastFrame) / 1000);
    this.lastFrame = now;
    const sim = this.sim;
    // Accumulate wanted time across frames: at high frame rates one frame is
    // shorter than a simulation step.
    if (this.wanted < sim.time - sim.dt) this.wanted = sim.time;
    this.wanted += realDt * this.speed;
    const t0 = performance.now();
    const steps = sim.stepCount;
    sim.advanceTo(this.wanted, this.maxStepsPerFrame);
    this.lagging = sim.time + sim.dt < this.wanted;
    if (this.lagging) this.wanted = sim.time; // don't build up a backlog
    const t1 = performance.now();
    this.syncFrame();
    if (this.mode === 'walk') this.stepWalk(realDt);
    else this.controls.update();
    this.updateFollow(this.reducedMotion ? 1 : 1 - Math.exp(-realDt * 6));
    const t2 = performance.now();
    this.render();
    const t3 = performance.now();
    this.measure(realDt, t1 - t0, t2 - t1, t3 - t2, sim.stepCount - steps);
  }

  /** Smoothed frame timings and scene counts (updated every frame while playing). */
  readonly stats = { fps: 0, simMs: 0, syncMs: 0, renderMs: 0, steps: 0, loads: 0, drawCalls: 0, triangles: 0 };
  private statsEl: HTMLElement | null = null;
  private statsShownAt = 0;

  private measure(realDt: number, simMs: number, syncMs: number, renderMs: number, steps: number): void {
    const st = this.stats;
    const now = { fps: realDt > 0 ? 1 / realDt : 0, simMs, syncMs, renderMs, steps };
    for (const k in now) st[k as keyof typeof now] += (now[k as keyof typeof now] - st[k as keyof typeof now]) * 0.1;
    st.loads = this.sim.loadCount;
    st.drawCalls = this.renderer.info.render.calls;
    st.triangles = this.renderer.info.render.triangles;
    const el = this.statsEl;
    const at = performance.now();
    if (el && at - this.statsShownAt > 250) {
      this.statsShownAt = at;
      el.textContent =
        `${st.fps.toFixed(0)} fps · ${st.loads.toLocaleString('en')} loads\n` +
        `sim ${st.simMs.toFixed(1)} ms (${st.steps.toFixed(0)} steps) · sync ${st.syncMs.toFixed(1)} ms · render ${st.renderMs.toFixed(1)} ms\n` +
        `${st.drawCalls} draw calls · ${(st.triangles / 1000).toFixed(0)}k triangles${this.lagging ? ' · behind' : ''}`;
    }
  }

  /** Show or hide the profiling overlay. */
  showStats(show: boolean): void {
    this.assertLive('showStats');
    if (show && !this.statsEl) {
      const el = document.createElement('div');
      el.className = 'of3d-stats';
      el.setAttribute('aria-hidden', 'true');
      el.style.cssText =
        'position:absolute;left:12px;bottom:12px;padding:6px 9px;border-radius:6px;background:rgba(17,22,28,0.78);color:#e9eef3;font:11px/1.45 ui-monospace,SFMono-Regular,Menlo,monospace;white-space:pre;pointer-events:none;z-index:3';
      this.container.append(el);
      this.statsEl = el;
      this.placeStats();
    } else if (!show && this.statsEl) {
      this.statsEl.remove();
      this.statsEl = null;
    }
  }

  /** The stats box sits above the heat legend while that is shown (both are bottom left). */
  private placeStats(): void {
    if (this.statsEl) this.statsEl.style.bottom = this.legendEl.style.display === 'block' ? `${(this.legendEl.offsetHeight || 64) + 20}px` : '12px';
  }

  /** Copy the simulation state into the scene (equipment, loads, labels). */
  private syncFrame(): void {
    const sim = this.sim;
    for (const [id, v] of this.visuals) {
      if (!v.update) continue;
      let node;
      try {
        node = sim.node(id);
      } catch {
        continue;
      }
      v.update(node, sim);
    }
    this.syncLoads();
    this.heatLayer.update(sim);
    this.updateCallouts();
    this.updateMarkers();
    this.updateHover();
    this.updateSelection();
    this.emit('frame', this);
  }

  private syncLoads(): void {
    let cam: Object3D = this.camera;
    const p = this.plan;
    if (cam === p) {
      // The plan zooms without moving: LOD as for the 3D camera (45° high) seeing the same span from straight above.
      LOD_EYE.position.set(p.position.x, ((p.top - p.bottom) / p.zoom) * 1.207, p.position.z);
      LOD_EYE.updateMatrixWorld();
      cam = LOD_EYE;
    }
    const old: InstancedMesh | null = this.loads.sync(this.sim, cam);
    old?.dispose();
    // A load model drawn for the first time gets the texture filtering too (nothing to do unless asked for).
    filterTextures(this.renderer, this.q, this.loads.object);
  }

  /** Where `load` is drawn: its simulated pose, through the load motion if one is set (`setMotion`). */
  private poseOf(load: Load): Pose | null {
    const p = this.sim.poseOf(load, this.scratchPose);
    return p && this.loads.motion ? this.loads.motion(load, p, this.sim) : p;
  }

  /**
   * Draw loads with `motion` (from `loadMotion`), or as simulated (null).
   * Visual only: the simulation, its events and KPIs are not touched. The
   * ride and follow camera, the selection ring and the label keep to the
   * drawn pose. A paused view is drawn again at once.
   */
  setMotion(motion: LoadMotion | null): void {
    this.assertLive('setMotion');
    if (motion != null && typeof motion !== 'function') throw new TypeError(`FlowView.setMotion: motion must be a function from loadMotion(...) or null, got ${typeof motion}`);
    this.loads.motion = motion ?? null;
    if (!this.running) this.renderAt(this.sim.time);
  }

  private updateSelection(): void {
    if (this.riderId !== null) {
      const e = this.riderEye();
      if (!e) {
        // It has gone (a vehicle that was removed, a rebuilt scene without it).
        this.setRider(null);
        return;
      }
      this.marker.visible = this.mode !== 'ride';
      this.marker.position.set(e.x, 0.005, e.z);
      this.marker.scale.setScalar(1);
      this.labelEl.textContent = this.riderIndex.get(this.riderId)?.rider.label ?? '';
      this.labelEl.style.display = 'block';
      return;
    }
    const load = this.selected;
    if (!load) {
      if (this.loads.selectedId !== null) {
        // It has left the system.
        this.loads.selectedId = null;
        this.emit('select', null);
        if (this.mode === 'ride') this.setView('orbit');
      }
      this.marker.visible = false;
      this.labelEl.style.display = 'none';
      return;
    }
    const p = this.poseOf(load);
    if (!p) return;
    this.marker.visible = true;
    this.marker.position.set(p.x, 0.005, p.z);
    const s = Math.max(load.length, load.width) * 0.9;
    this.marker.scale.set(s, s, s);
    this.labelEl.textContent = this.describe(load, this.sim);
    this.labelEl.style.display = 'block';
  }

  private updateFollow(alpha: number): void {
    if (this.mode === 'walk') return;
    if (this.riderId !== null) {
      this.followRider(alpha);
      return;
    }
    const load = this.selected;
    if (!load) return;
    const p = this.poseOf(load);
    if (!p) return;
    if (this.mode === 'ride') {
      const back = 2.4;
      const cam = this.perspective;
      const want = new Vector3(p.x - Math.cos(p.yaw) * back, p.y + 1.3, p.z - Math.sin(p.yaw) * back);
      cam.position.lerp(want, alpha);
      cam.lookAt(p.x + Math.cos(p.yaw) * 2, p.y + 0.3, p.z + Math.sin(p.yaw) * 2);
      return;
    }
    if (!this.follow) return;
    const target = new Vector3(p.x, p.y + load.height / 2, p.z);
    const delta = target.sub(this.controls.target).multiplyScalar(alpha);
    this.controls.target.add(delta);
    if (this.mode === 'orbit') this.perspective.position.add(delta);
    else {
      this.plan.position.x += delta.x;
      this.plan.position.z += delta.z;
    }
  }

  /** A replacement for the plain render step, e.g. post-processing; see `renderWith`. */
  private renderStep: ((renderer: WebGLRenderer, scene: Scene, camera: PerspectiveCamera | OrthographicCamera) => void) | null = null;

  /**
   * Draw each frame with `fn` instead of `renderer.render(scene, camera)`, for
   * example through an EffectComposer for ambient occlusion. `fn` is given the
   * camera in use (it changes between plan and 3D). Pass null to go back.
   */
  renderWith(fn: ((renderer: WebGLRenderer, scene: Scene, camera: PerspectiveCamera | OrthographicCamera) => void) | null): void {
    this.assertLive('renderWith');
    checkFn('renderWith', fn);
    this.renderStep = fn;
    if (!this.running) this.render();
  }

  private render(): void {
    if (this.lost) return;
    if (this.renderStep) this.renderStep(this.renderer, this.scene, this.camera);
    else this.renderer.render(this.scene, this.camera);
    this.placeLabel();
    this.placeCallouts();
    this.placeMarkers();
  }

  /**
   * Text markers pinned to points in the scene, such as agent names or near
   * misses: `fn` is called every frame and returns what to show. Pass null to
   * remove them. Markers are visual only (hidden from screen readers).
   */
  setMarkers(fn: ((sim: Simulation) => readonly ViewMarker[]) | null): void {
    this.assertLive('setMarkers');
    checkFn('setMarkers', fn);
    const was = this.markerFn;
    this.markerFn = fn;
    // A function that fails now would fail every frame: keep the markers shown before.
    if (fn)
      try {
        this.updateMarkers();
      } catch (e) {
        this.markerFn = was;
        throw e;
      }
    else this.markerEls.forEach(hidePinned);
  }

  private updateMarkers(): void {
    const fn = this.markerFn;
    if (!fn) return;
    const list = fn(this.sim);
    if (!Array.isArray(list)) throw new TypeError(`FlowView.setMarkers: the function must return a list of markers, got ${shown(list)}`);
    while (this.markerEls.length < list.length) {
      const el = overlay(this.container, 'of3d-marker', this.theme);
      el.setAttribute('aria-hidden', 'true');
      this.markerEls.push({ el, at: new Vector3(), w: 0, h: 0 });
    }
    this.markerEls.forEach((m, i) => {
      const k = list[i];
      if (!k) return hidePinned(m);
      if (!(Number.isFinite(k.at?.x) && Number.isFinite(k.at?.y) && Number.isFinite(k.at?.z)))
        throw new TypeError(`FlowView.setMarkers: marker ${i} needs at: { x, y, z } with finite numbers, got ${shown(k.at)}`);
      if (typeof k.text !== 'string') throw new TypeError(`FlowView.setMarkers: marker ${i} needs text, got ${shown(k.text)}`);
      if (k.color != null && k.color !== (k.color & 0xffffff)) throw new TypeError(`FlowView.setMarkers: marker ${i} needs color: a number 0xRRGGBB, got ${shown(k.color)}`);
      setPinnedText(m, k.text);
      const border = `3px solid #${(k.color ?? this.theme.highlight).toString(16).padStart(6, '0')}`;
      if (m.el.style.borderLeft !== border) m.el.style.borderLeft = border;
      m.el.style.display = 'block';
      m.at.set(k.at.x, k.at.y, k.at.z);
    });
    this.placeMarkers();
  }

  private placeMarkers(): void {
    if (this.markerFn) this.placePinned(this.markerEls);
  }

  /** Put labels at their points on screen, moved apart where they would overlap. */
  private placePinned(labels: Pinned[]): void {
    const shown: { m: Pinned; x: number; y: number; z: number; i: number; dy: number }[] = [];
    labels.forEach((m, i) => {
      if (m.el.style.display === 'none') return;
      const [x, y, z] = this.onScreen(m.at, m.el);
      if (z <= 1) shown.push({ m, x, y, z, i, dy: 0 });
      else if (m.leader) m.leader.style.display = 'none';
    });
    // Declutter: nearest first (then text, then order), each label moved up just
    // clear of the ones already placed. A pure function of this frame, so
    // renderAt(t) lays out the same whatever came before; labels that don't
    // overlap stay where they are.
    if (shown.length > 1) {
      shown.sort((a, b) => a.z - b.z || (a.m.el.textContent! < b.m.el.textContent! ? -1 : a.m.el.textContent! > b.m.el.textContent! ? 1 : a.i - b.i));
      shown.forEach((s, k) => {
        for (let moved = true; moved; ) {
          moved = false;
          const bottom = s.y - s.dy;
          for (let j = 0; j < k; j++) {
            const o = shown[j]!;
            const ob = o.y - o.dy;
            if (Math.abs(s.x - o.x) * 2 < s.m.w + o.m.w && bottom > ob - o.m.h && bottom - s.m.h < ob) {
              s.dy = s.y - (ob - o.m.h) + 2;
              moved = true;
            }
          }
        }
      });
    }
    for (const { m, x, y, dy } of shown) {
      m.el.style.transform = `translate(${Math.round(x)}px, ${Math.round(y - dy)}px) translate(-50%, -100%)`;
      // A leader line back to the point when the label moved more than its own height.
      if (dy > m.h && !m.leader) {
        m.leader = document.createElement('div');
        m.leader.setAttribute('aria-hidden', 'true');
        m.leader.style.cssText = 'position:absolute;left:0;top:0;width:1px;pointer-events:none;z-index:1';
        this.container.appendChild(m.leader);
      }
      if (m.leader) {
        m.leader.style.display = dy > m.h ? 'block' : 'none';
        m.leader.style.background = m.el.style.borderLeftColor || '#888';
        m.leader.style.height = `${Math.round(dy)}px`;
        m.leader.style.transform = `translate(${Math.round(x)}px, ${Math.round(y - dy)}px)`;
      }
    }
  }

  /** Turn bottleneck callouts on (true or options) or off. */
  setBottlenecks(on: boolean | { threshold?: number; max?: number }): void {
    this.assertLive('setBottlenecks');
    if (typeof on !== 'boolean') {
      if (!on || typeof on !== 'object' || Array.isArray(on))
        throw new TypeError(`FlowView.setBottlenecks: expected true, false or { threshold, max }, got ${shown(on)}`);
      const { threshold, max } = on;
      if (threshold !== undefined && !(typeof threshold === 'number' && threshold >= 0 && threshold <= 1))
        throw new RangeError(`FlowView.setBottlenecks: threshold must be a number from 0 to 1, got ${String(threshold)}`);
      if (max !== undefined && !(Number.isInteger(max) && max >= 0)) throw new RangeError(`FlowView.setBottlenecks: max must be a whole number >= 0, got ${String(max)}`);
    }
    this.calloutOpts = on ? { threshold: (on === true ? undefined : on.threshold) ?? 0.85, max: (on === true ? undefined : on.max) ?? 3 } : null;
    if (!this.calloutOpts) this.callouts.forEach(hidePinned);
    else this.updateCallouts();
    // Placed now, not at the next frame: while paused there is none (the constructor draws its own).
    this.notify();
    if (!this.running && this.labelEl) this.render();
  }

  /** The parts labelled as bottlenecks right now, busiest first. */
  get bottlenecks(): { id: string; value: number; kind: 'utilisation' | 'congestion' }[] {
    const o = this.calloutOpts;
    if (!o) return [];
    const m = monitor(this.sim);
    const out: { id: string; value: number; kind: 'utilisation' | 'congestion' }[] = [];
    for (const kind of ['utilisation', 'congestion'] as const)
      for (const [id, value] of m.heat(kind)) if (value >= o.threshold && this.heatLayer.anchor(id)) out.push({ id, value, kind });
    return out.sort((a, b) => b.value - a.value || (a.id < b.id ? -1 : 1)).slice(0, o.max);
  }

  private updateCallouts(): void {
    if (!this.calloutOpts) return;
    const list = this.bottlenecks;
    while (this.callouts.length < list.length) {
      const el = overlay(this.container, 'of3d-bottleneck', this.theme);
      el.style.borderLeft = '3px solid #d2491b';
      el.setAttribute('aria-hidden', 'true');
      this.callouts.push({ el, at: new Vector3(), w: 0, h: 0 });
    }
    this.callouts.forEach((c, i) => {
      const b = list[i];
      const at = b && this.heatLayer.anchor(b.id);
      if (!at) return hidePinned(c);
      setPinnedText(c, this.strings.bottleneck(b.id, Math.round(b.value * 100), b.kind));
      c.el.style.display = 'block';
      c.at.copy(at);
    });
  }

  private placeCallouts(): void {
    if (this.calloutOpts) this.placePinned(this.callouts);
  }

  /** A world point in the container's pixels, and its depth (> 1: off screen, where `el` is hidden). */
  private onScreen(at: Vector3, el: HTMLElement): [number, number, number] {
    const v = _screen.copy(at).project(this.camera);
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    const x = (v.x * 0.5 + 0.5) * w;
    const y = (-v.y * 0.5 + 0.5) * h;
    const z = v.z > 1 || x < 0 || y < 0 || x > w || y > h ? 2 : v.z;
    el.style.visibility = z > 1 ? 'hidden' : 'visible';
    return [x, y, z];
  }

  private placeLabel(): void {
    const { style } = this.labelEl;
    if (style.display === 'none') return;
    const load = this.selected;
    const p = load ? this.poseOf(load) : this.riderEye();
    if (!p) return;
    if (!load && this.mode === 'ride') {
      // Who is ridden is behind the camera: the name goes in the corner.
      style.transform = '';
      style.visibility = 'visible';
      return;
    }
    const [x, y] = this.onScreen(new Vector3(p.x, p.y + (load?.height ?? 0.1) + 0.15, p.z), this.labelEl);
    style.transform = `translate(${Math.round(x + 14)}px, ${Math.round(y - 14)}px) translateY(-100%)`;
  }

  // ------------------------------------------------------------ pointer

  private downAt: [number, number] | null = null;

  private readonly onPointerMove = (e: PointerEvent) => {
    if (this.mode === 'walk' && this.downAt && e.buttons) {
      // Drag to look: the view turns the way the pointer goes, a field of view per canvas height.
      const k = ((this.perspective.fov * Math.PI) / 180) / (this.container.clientHeight || 1);
      this.walker.look((e.clientX - this.lastPointer[0]) * k, -(e.clientY - this.lastPointer[1]) * k);
      this.lastPointer = [e.clientX, e.clientY];
      this.placeWalkCamera();
      if (!this.running) this.render();
      return;
    }
    this.pointerInside = true;
    this.lastPointer = [e.clientX, e.clientY];
    this.pointerMoved = true;
    if (!this.running) {
      this.updateHover();
      this.render();
    }
  };
  private lastPointer: [number, number] = [0, 0];

  private readonly onPointerLeave = () => {
    this.pointerInside = false;
    this.loads.hoveredId = null;
    if (this.tooltipEl) this.tooltipEl.style.display = 'none';
  };

  private readonly onPointerDown = (e: PointerEvent) => {
    this.downAt = [e.clientX, e.clientY];
    this.lastPointer = [e.clientX, e.clientY];
  };

  private readonly onPointerUp = (e: PointerEvent) => {
    if (!this.downAt) return;
    const moved = Math.hypot(e.clientX - this.downAt[0], e.clientY - this.downAt[1]);
    this.downAt = null;
    if (moved > 5) return; // a drag, not a click
    const id = this.pickAt(e.clientX, e.clientY);
    if (id === null && this.mode !== 'ride') {
      const r = this.pickRider(e.clientX, e.clientY);
      if (r !== null) {
        this.selectRider(r);
        return;
      }
    }
    // Equipment under the pointer (the raycaster is still set from pickAt).
    const node = id === null ? this.pickNode() : null;
    if (this.mode === 'walk' && id === null) {
      this.setPicked(node === null ? null : { kind: 'equipment', id: node, label: node });
      this.walkToPointer(e.clientX, e.clientY);
      return;
    }
    this.select(id);
    if (id === null) this.setPicked(node === null ? null : { kind: 'equipment', id: node, label: node });
  };

  private hoveredNode: string | null = null;

  private updateHover(): void {
    if (!this.pointerInside || this.mode === 'ride') return;
    const id = this.pickAt(this.lastPointer[0], this.lastPointer[1]);
    this.loads.hoveredId = id;
    const tip = this.tooltipEl;
    if (!tip) return;
    let text: string | null = null;
    const load = id === null ? null : this.sim.getLoad(id);
    if (load) {
      this.hoveredNode = null;
      if (id !== this.loads.selectedId) text = this.describe(load, this.sim);
    } else {
      // Equipment: only re-raycast when the pointer has moved.
      if (this.pointerMoved) this.hoveredNode = this.pickNode();
      if (this.hoveredNode) {
        try {
          text = this.describeNode(this.sim.node(this.hoveredNode), this.sim);
        } catch {
          text = null;
        }
      }
    }
    this.pointerMoved = false;
    if (!text) {
      tip.style.display = 'none';
      return;
    }
    const rect = this.container.getBoundingClientRect();
    tip.textContent = text;
    tip.style.display = 'block';
    tip.style.visibility = 'visible';
    tip.style.transform = `translate(${Math.round(this.lastPointer[0] - rect.left + 14)}px, ${Math.round(this.lastPointer[1] - rect.top + 14)}px)`;
  }

  /** Id of the equipment under the pointer (the raycaster is already set by pickAt). */
  private pickNode(): string | null {
    const hits = this.raycaster.intersectObject(this.equipment, true);
    for (const h of hits) {
      const batched = batchHitId(h.object, h.faceIndex, h.instanceId);
      if (batched) return batched;
      for (let o: Object3D | null = h.object; o; o = o.parent) {
        const id = o.userData.nodeId as string | undefined;
        if (id) return id;
      }
    }
    return null;
  }

  // ------------------------------------------------------------ checkpoints

  private warmHandle = 0;

  /** Prepare timeline checkpoints when the browser is idle (Timeline sources with `checkpoints` only). */
  private scheduleWarm(): void {
    const src = this.source;
    if (!(src instanceof Timeline) || this.disposed) return;
    const idle = (globalThis as { requestIdleCallback?: (cb: (d: { timeRemaining(): number }) => void, o?: { timeout: number }) => number })
      .requestIdleCallback;
    const run = (budget: number) => {
      if (this.disposed) return;
      src.warm(Math.max(2, Math.min(12, budget)));
      this.warmHandle = idle ? idle((d) => run(d.timeRemaining()), { timeout: 1000 }) : (setTimeout(() => run(6), 200) as unknown as number);
    };
    this.warmHandle = idle ? idle((d) => run(d.timeRemaining()), { timeout: 1000 }) : (setTimeout(() => run(6), 200) as unknown as number);
  }

  // ------------------------------------------------------------ equipment and models

  private buildEquipment(): void {
    const ctx: BuildContext = { theme: this.theme, material: this.materials, models: this.models, blocked: floorCheck(this.sim), ceiling: this.ceiling, strings: this.strings };
    for (const node of this.sim.nodes) {
      for (const r of this.renderers) {
        const v = r(node, ctx);
        if (v) {
          this.visuals.set(node.id, v);
          for (const rd of v.riders ?? []) this.riderIndex.set(rd.id, { rider: rd, node: node.id });
          v.object.userData.nodeId = node.id;
          this.equipment.add(v.object);
          break;
        }
      }
    }
    // Scenery (`scenery:<name>` slots): fixed models at their own place in the world, not equipment.
    for (const slot of this.models?.slots ?? [])
      if (slot.startsWith('scenery:')) {
        const o = this.models!.get(slot)!.instantiate();
        o.name = slot;
        this.scenery.push(o);
        this.equipment.add(o);
      }
    this.equipment.updateMatrixWorld(true);
    const want = this.batchMode === 'auto' ? this.visuals.size > 150 : this.batchMode;
    if (want) {
      const lib = this.models;
      const roots = [...this.visuals].map(([id, v]) => ({ id, object: v.object, static: !v.update && !this.drawing.has(id) && !this.heatLayer?.tints.has(id) }));
      const res = batchStatic(roots, { keep: (g) => !!lib?.owns(g) });
      this.batchGroup = res.group;
      this.equipment.add(res.group);
    }
  }

  private batchGroup: Group | null = null;
  private scenery: Object3D[] = [];
  private batchMode: boolean | 'auto' = 'auto';

  private placeSun(sun: DirectionalLight, centre: Vector3, size: Vector3, r: number): void {
    sun.position.set(centre.x + r * 0.6, Math.max(size.y, 4) + r, centre.z + r * 0.4);
    sun.target.position.copy(centre);
    const sc = sun.shadow.camera;
    sc.left = -r;
    sc.right = r;
    sc.top = r;
    sc.bottom = -r;
    sc.near = 0.5;
    sc.far = r * 4 + size.y;
    sc.updateProjectionMatrix();
  }

  /** Free an object's geometries, materials and instance buffers, except those owned by the model library. */
  private freeObject(root: Object3D): void {
    const lib = this.models;
    root.traverse((o) => {
      const m = o as Mesh;
      if ((o as InstancedMesh).isInstancedMesh) (o as InstancedMesh).dispose();
      if (m.geometry && !lib?.owns(m.geometry)) m.geometry.dispose();
      const mats = Array.isArray(m.material) ? m.material : m.material ? [m.material] : [];
      for (const x of mats) if (!lib?.owns(x) && !this.materials.owns(x)) x.dispose();
    });
  }

  /** Console warnings for slots this view never draws: unknown names, and `node:<id>` for ids not in the simulation. */
  private warnUnusedSlots(models: ModelLibrary | null): void {
    if (!models) return;
    for (const i of checkModelSlots(models.slots, [...this.sim.nodes].flatMap((n) => (n instanceof WorkstationPort && n.role === 'source' ? [n.id, n.station.id] : [n.id])))) console.warn(`openflow3d: ${i.message}`);
  }

  /** Swap the models in use (or go back to built-in shapes with null). The library stays yours to dispose. A slot it never draws (an unknown name, or `node:<id>` for a node not in the simulation) logs a warning with the likely slot. */
  setModels(models: ModelLibrary | null): void {
    this.assertLive('setModels');
    if (!isModels(models)) throw new TypeError(`FlowView.setModels: models must be a ModelLibrary (from loadModels) or null, got ${shown(models)}`);
    this.rebuild(models);
    this.warnUnusedSlots(models);
    this.loads.setModels(models);
    filterTextures(this.renderer, this.q, this.scene);
    this.syncFrame();
    if (!this.running) this.render();
  }

  /** Build the equipment again (with `models`), freeing the old shapes. */
  private rebuild(models: ModelLibrary | null): void {
    this.untint();
    for (const v of this.visuals.values()) {
      v.object.removeFromParent();
      this.freeObject(v.object);
    }
    if (this.batchGroup) {
      this.equipment.remove(this.batchGroup);
      // Merged geometries belong to the batch; instanced ones may be the model library's.
      const lib = this.models;
      this.batchGroup.traverse((o) => {
        const m = o as Mesh;
        if (m.geometry && !lib?.owns(m.geometry)) m.geometry.dispose();
        if ((o as InstancedMesh).isInstancedMesh) (o as InstancedMesh).dispose();
      });
      this.batchGroup = null;
    }
    for (const o of this.scenery) o.removeFromParent();
    this.scenery = [];
    this.visuals.clear();
    this.riderIndex.clear();
    this.models = models;
    this.buildEquipment();
    this.applyDrawing();
    this.applyTints();
  }

  // ------------------------------------------------------------ nodes drawn by imported models

  private readonly drawing = new Map<string, NodeDrawing>();
  private asideGroup: Group | null = null;

  /** Who draws node `id` now (see `setNodeDrawing`). */
  nodeDrawing(id: string): NodeDrawing {
    return this.drawing.get(id) ?? 'built-in';
  }

  /**
   * Say who draws nodes: 'imported' or 'hidden' puts their built-in shapes (rollers, frames,
   * racks, lifts…) aside, 'built-in' brings them back. Loads still move, and picking, labels
   * and heat maps still work. An unknown id throws, and then no node changes.
   */
  setNodeDrawing(ids: string | readonly string[], drawing: NodeDrawing): void {
    this.assertLive('setNodeDrawing');
    if (!NODE_DRAWINGS.includes(drawing)) throw new RangeError(`FlowView.setNodeDrawing: drawing must be one of ${NODE_DRAWINGS}, got ${shown(drawing)}`);
    const list = typeof ids === 'string' ? [ids] : ids;
    // Every id first, so an unknown one changes nothing.
    for (const id of list) this.sim.node(id);
    let batched = false;
    for (const id of list) {
      if (this.nodeDrawing(id) === drawing) continue;
      if (drawing === 'built-in') this.drawing.delete(id);
      else this.drawing.set(id, drawing);
      // A batched node's meshes are merged with others': only a rebuild takes them out or puts them back.
      batched ||= !!this.batchGroup && !this.visuals.get(id)?.update;
    }
    if (batched) {
      this.rebuild(this.models);
      this.syncFrame();
    } else this.applyDrawing();
    if (!this.running) this.render();
  }

  /** Nodes not drawn built-in go under one hidden group (still under `equipment`, so they are picked as before). */
  private applyDrawing(): void {
    for (const [id, v] of this.visuals) {
      const to = this.drawing.has(id) ? (this.asideGroup ??= Object.assign(new Group(), { name: 'drawn-by-model', visible: false })) : this.equipment;
      if (!to.parent) this.equipment.add(to);
      if (v.object.parent !== to) to.add(v.object);
    }
  }

  // ------------------------------------------------------------ node tints

  /** Each tinted mesh's own material(s), put back when the tint goes, and the copies made for it. */
  private readonly untinted = new Map<Mesh, [Mesh['material'], Material[]]>();

  /** The tint on node `id` as `#rrggbb`, or null (see `setNodeTint`). */
  nodeTint(id: string): string | null {
    const c = this.heatLayer.tints.get(id);
    return c ? `#${c.getHexString()}` : null;
  }

  /**
   * Colour nodes on their own, to mark a blocked stretch, say: `colour` is a CSS colour
   * (`'#d33'`, `'red'`, `'rgb(220 50 50)'`) or a number (`0xdd3333`), and null takes the tint off.
   * The node's built-in shapes take the colour, and so does its heat-map patch while a heat map
   * is shown. Tints stay through `setModels` and rebuilds. An unknown id or a bad colour throws,
   * and then no node changes.
   */
  setNodeTint(ids: string | readonly string[], colour: string | number | null): void {
    this.assertLive('setNodeTint');
    const c = colour === null ? null : tintColour(colour);
    const list = typeof ids === 'string' ? [ids] : ids;
    // Every id first, so an unknown one changes nothing.
    for (const id of list) this.sim.node(id);
    const tints = this.heatLayer.tints;
    let batched = false;
    for (const id of list) {
      // A batched node's meshes are merged with others': only a rebuild takes them out or puts them back.
      batched ||= tints.has(id) !== !!c && !!this.batchGroup && !this.visuals.get(id)?.update;
      if (c) tints.set(id, c);
      else tints.delete(id);
    }
    if (batched) {
      this.rebuild(this.models);
      this.syncFrame();
    } else this.applyTints();
    this.heatLayer.update(this.sim);
    if (!this.running) this.render();
  }

  /** Put back the materials tints replaced. */
  private untint(): void {
    for (const [m, [own, copies]] of this.untinted) {
      for (const x of copies) x.dispose();
      m.material = own;
    }
    this.untinted.clear();
  }

  /** Give tinted nodes' meshes copies of their materials in the tint's colour. */
  private applyTints(): void {
    this.untint();
    for (const [id, c] of this.heatLayer.tints)
      this.visuals.get(id)?.object.traverse((o) => {
        const m = o as Mesh;
        if (!m.material) return;
        const copies = [m.material].flat().map((x) => {
          const t = x.clone();
          (t as MeshBasicMaterial).color?.copy(c);
          return t;
        });
        this.untinted.set(m, [m.material, copies]);
        m.material = Array.isArray(m.material) ? copies : copies[0]!;
      });
  }

  // ------------------------------------------------------------ heat map

  /** The heat map shown, or null. */
  get heat(): HeatKind | null {
    return this.heatLayer.kind;
  }

  /**
   * Show a heat map over the equipment: 'congestion' colours each conveyor by
   * how full it is; 'utilisation' colours stations, shuttle levels and lifts by
   * how busy they are (both as moving averages). Null hides it.
   */
  setHeat(kind: HeatKind | null): void {
    this.assertLive('setHeat');
    if (kind === undefined) kind = null;
    if (kind !== null) checkHeat(kind);
    this.heatLayer.show(kind);
    if (kind) {
      const t = this.strings;
      const title = kind === 'congestion' ? t.heatCongestion : t.heatUtilisation;
      const lo = kind === 'congestion' ? t.heatEmpty : t.heatIdle;
      const hi = kind === 'congestion' ? t.heatFull : t.heatBusy;
      // The markup is fixed; the text (from strings) goes in as text.
      const el = this.legendEl;
      el.innerHTML =
        `<div style="font-weight:600;margin-bottom:4px"></div><div style="height:8px;border-radius:4px;background:${heatGradientCSS()}"></div>` +
        '<div style="display:flex;justify-content:space-between;margin-top:3px;opacity:.8"><span></span><span></span></div>' +
        '<div style="margin-top:3px;opacity:.8"><span style="display:inline-block;width:10px;height:8px;border-radius:2px;background:#5b6170;margin-right:5px"></span></div>';
      const [h, , ends, down] = el.children;
      // Percentages in the strings' locale, as the KPI box writes them ("0 %" in German).
      const pc = new Intl.NumberFormat(t.locale || 'en-US', { style: 'percent' }).format;
      h!.textContent = title;
      ends!.children[0]!.textContent = `${pc(0)} ${lo}`;
      ends!.children[1]!.textContent = `${pc(1)} ${hi}`;
      down!.append(t.heatDown);
      el.style.display = 'block';
      this.heatLayer.update(this.sim);
    } else this.legendEl.style.display = 'none';
    this.placeStats();
    this.notify();
    if (!this.running) this.render();
  }

  // ------------------------------------------------------------ cleanup

  dispose(): void {
    this.galleryValue?.close();
    if (this.disposed) return;
    this.disposed = true;
    this.running = false;
    cancelAnimationFrame(this.raf);
    const cancelIdle = (globalThis as { cancelIdleCallback?: (h: number) => void }).cancelIdleCallback;
    if (cancelIdle) cancelIdle(this.warmHandle);
    else clearTimeout(this.warmHandle);
    const canvas = this.renderer.domElement;
    canvas.removeEventListener('pointermove', this.onPointerMove);
    canvas.removeEventListener('pointerleave', this.onPointerLeave);
    canvas.removeEventListener('pointerdown', this.onPointerDown);
    canvas.removeEventListener('pointerup', this.onPointerUp);
    canvas.removeEventListener('keydown', this.onKeyDown);
    canvas.removeEventListener('keyup', this.onKeyUp);
    canvas.removeEventListener('blur', this.onBlur);
    for (const t of CONTEXT_EVENTS) canvas.removeEventListener(t, this.onContext);
    cancelAnimationFrame(this.walkRaf);
    this.resizeObserver?.disconnect();
    this.controls.dispose();
    this.lighting.dispose();
    this.loads.dispose();
    this.untint();
    this.freeObject(this.scene);
    this.materials.dispose();
    this.heatLayer.dispose();
    this.labelEl.remove();
    for (const m of [...this.callouts, ...this.markerEls]) m.el.remove(), m.leader?.remove();
    this.legendEl.remove();
    this.tooltipEl?.remove();
    this.liveEl.remove();
    this.helpEl.remove();
    this.statsEl?.remove();
    if (this.source instanceof Timeline) this.source.offBuild(monitorHook);
    if (this.ownsRenderer) {
      // Give the WebGL context back too: browsers keep only a few, and a host app may mount views many times.
      this.renderer.dispose();
      this.renderer.forceContextLoss?.();
      canvas.remove();
    } else {
      CANVAS_ATTRS.forEach((a, i) => (this.canvasAttrs[i] == null ? canvas.removeAttribute(a) : canvas.setAttribute(a, this.canvasAttrs[i]!)));
      canvas.style.cssText = this.styles[0];
    }
    this.container.style.position = this.styles[1];
  }
}

let viewCount = 0;

/** The camera views `setView` takes (bin/build-scene.mjs keeps its list equal to this one; a test checks). */
export const VIEW_MODES: readonly ViewMode[] = ['orbit', 'plan', 'ride', 'walk'];
const CANVAS_ATTRS = ['tabindex', 'role', 'aria-describedby', 'aria-label'];
/** One hook for every view of a timeline: added once, removed with the last view (Timeline counts them). */
const monitorHook = (sim: Simulation): void => void monitor(sim);
/** The walk key for a key event: letters by their place on the keyboard (so W A S D sit together on AZERTY too), else `key`. */
/** A callback argument must be a function or null. */
const checkFn = (what: string, fn: unknown): void => {
  if (fn !== null && typeof fn !== 'function') throw new TypeError(`FlowView.${what}: expected a function or null, got ${shown(fn)}`);
};
const walkKeyOf = (e: KeyboardEvent): string => (/^Key[A-Z]$/.test(e.code ?? '') ? e.code[3]!.toLowerCase() : e.key);
const HEAT_KINDS: readonly HeatKind[] = ['congestion', 'utilisation'];
const WALK_KEYS = new Set(['arrowup', 'arrowdown', 'arrowleft', 'arrowright', 'w', 'a', 's', 'd', 'q', 'e', 'shift']);
const FLOOR = new Plane(new Vector3(0, 1, 0), 0);
/** A label pinned to a point in the scene (a marker or a bottleneck callout), its size in px and its leader line. */
type Pinned = { el: HTMLDivElement; at: Vector3; w: number; h: number; leader?: HTMLDivElement };

const hidePinned = (m: Pinned): void => {
  for (const e of [m.el, m.leader]) if (e) e.style.display = 'none';
};

function setPinnedText(m: Pinned, text: string): void {
  if (m.el.textContent === text) return;
  m.el.textContent = text;
  // 12px text, 1.4 line height, 6 × 9 px padding and a 3 px border: about 6.6 px a character.
  const lines = text.split('\n');
  m.w = Math.max(...lines.map((l) => l.length)) * 6.6 + 21;
  m.h = lines.length * 16.8 + 12;
}

const LOD_EYE = new Object3D();
const _screen = new Vector3();


const QUALITIES = ['auto', 'high', 'low'] as const;
const CONTEXT_EVENTS = ['webglcontextlost', 'webglcontextrestored'];

/** 'high' and 'low' are what `quality` always gave; a test keeps them so. */
const settings = (preset: QualityPreset, shadows: boolean, shadowMapSize: number, pixelRatio: number, lodScale = 1): ViewQualitySettings => ({ preset, shadows, shadowMapSize, pixelRatio, anisotropy: 0, lodScale });
const PRESETS: Record<QualityPreset, ViewQualitySettings> = { high: settings('high', true, 2048, 2), medium: settings('medium', true, 1024, 1.5, 0.75), low: settings('low', false, 1024, 1) };

/** A tint's colour: a CSS colour string or a number 0 to 0xffffff. */
function tintColour(v: unknown): Color {
  const c = new Color(NaN, 0, 0);
  if (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 0xffffff) c.setHex(v);
  // Checked first: three.js only warns about an unknown name.
  else if (typeof v === 'string' && (v.trim().toLowerCase() in Color.NAMES || /^\s*(#|rgba?\(|hsla?\()/i.test(v))) c.setStyle(v);
  if (Number.isNaN(c.r)) throw new RangeError(`FlowView.setNodeTint: colour must be a CSS colour string, a number 0 to 0xffffff, or null, got ${shown(v)}`);
  return c;
}

const OPTION_KEYS = 'container source models lighting heat theme speed autoplay startAt bottlenecks maxStepsPerFrame maxSeekSteps renderers ceiling renderer tooltip describe colorOf describeNode stats batch strings reducedMotion quality qualityOptions keyboard walk galleryRenderer onContextLost onContextRestored motion drawnByModel'.split(' ');
const NODE_DRAWINGS: readonly NodeDrawing[] = ['built-in', 'imported', 'hidden'];

/** Option kinds the constructor doesn't check elsewhere; unknown keys warn. */
function checkViewOptions(opts: FlowViewOptions): void {
  const o = opts as unknown as Record<string, unknown>;
  warnUnknownKeys((m) => console.warn(`openflow3d: ${m}`), 'FlowView', o, OPTION_KEYS);
  const want = (k: string, ok: (v: unknown) => boolean, what: string) => {
    if (o[k] != null && !ok(o[k])) throw new TypeError(`FlowView: ${k} must be ${what}, got ${shown(o[k])}`);
  };
  for (const k of ['autoplay', 'tooltip', 'stats', 'keyboard', 'reducedMotion']) want(k, (v) => typeof v === 'boolean', 'true or false');
  for (const k of ['describe', 'colorOf', 'describeNode', 'galleryRenderer', 'onContextLost', 'onContextRestored']) want(k, (v) => typeof v === 'function', 'a function');
  want('motion', (v) => typeof v === 'function', 'a function from loadMotion(...) or null');
  want('batch', (v) => v === true || v === false || v === 'auto', "true, false or 'auto'");
  want('models', isModels, 'a ModelLibrary (from loadModels) or null');
  want('drawnByModel', (v) => Array.isArray(v) || typeof v === 'function', 'node ids or a function');
  checkViewParts('FlowView', o.ceiling, o.renderers);
  if (o.walk != null) walkOptions(o.walk as WalkOptions);
}

const isModels = (v: unknown): boolean => v === null || (!!v && typeof (v as ModelLibrary).owns === 'function' && Array.isArray((v as ModelLibrary).slots));

function wholeAtLeast1(name: string, v: number | undefined, fallback: number): number {
  if (v === undefined) return fallback;
  if (!(Number.isInteger(v) && v >= 1)) throw new RangeError(`FlowView: ${name} must be a whole number >= 1, got ${String(v)}`);
  return v;
}

function checkPoint(name: string, p: { x: number; y: number; z: number }): void {
  if (!p || typeof p !== 'object' || ![p.x, p.y, p.z].every((c) => typeof c === 'number' && Number.isFinite(c)))
    throw new RangeError(`FlowView.setCamera: ${name} must be { x, y, z } with finite numbers, got ${p && typeof p === 'object' ? `{ x: ${String(p.x)}, y: ${String(p.y)}, z: ${String(p.z)} }` : String(p)}`);
}

function checkSpeed(v: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new RangeError(`FlowView: speed must be a finite number >= 0, got ${String(v)}`);
  return v;
}

function checkHeat(kind: HeatKind): void {
  if (!HEAT_KINDS.includes(kind)) throw new RangeError(`FlowView.setHeat: heat must be null or one of ${HEAT_KINDS.join(', ')}, got ${String(kind)}`);
}

/** Text for screen readers only (visually hidden). */
function hidden(container: HTMLElement, id?: string): HTMLDivElement {
  const el = document.createElement('div');
  if (id) el.id = id;
  el.style.cssText = 'position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0';
  container.appendChild(el);
  return el;
}

/** 'low' on touch devices with a small screen or little memory, else 'high'. */
function autoQuality(): 'high' | 'low' {
  const g = globalThis as { matchMedia?: (q: string) => { matches: boolean }; navigator?: { deviceMemory?: number }; innerWidth?: number };
  const touch = !!g.matchMedia?.('(pointer: coarse)').matches;
  const small = (g.innerWidth ?? 1920) < 900;
  const memory = g.navigator?.deviceMemory;
  return (touch && small) || (memory !== undefined && memory < 4) ? 'low' : 'high';
}

function overlay(container: HTMLElement, cls: string, theme: Theme): HTMLDivElement {
  const el = document.createElement('div');
  el.className = cls;
  el.style.cssText = 'position:absolute;left:0;top:0;display:none;pointer-events:none;white-space:pre;font:12px/1.4 system-ui,-apple-system,Segoe UI,sans-serif;padding:6px 9px;border-radius:6px;box-shadow:0 2px 10px rgba(0,0,0,.18);z-index:2';
  // Theme colours by property: a bad one is dropped on its own.
  el.style.color = theme.labelText;
  el.style.background = theme.labelBackground;
  container.appendChild(el);
  return el;
}

/** Default label: id, kind, destination and where the load is now (text from `strings`, English by default). */
export function defaultDescribe(load: Load, sim: Simulation, strings: Strings = defaultStrings): string {
  const lines = [`${load.kind} #${load.id}`];
  if (load.holder) lines.push(strings.loadAt(load.holder.id));
  if (load.dest) lines.push(strings.loadTo(load.dest));
  lines.push(strings.loadInSystem(strings.duration(sim.time - load.createdAt)));
  return lines.join('\n');
}

/** Default equipment tooltip: id, type and a live figure or two (text from `strings`, English by default). */
export function defaultDescribeNode(node: FlowNode, sim: Simulation, strings: Strings = defaultStrings): string | null {
  const pct = (x: number) => Math.round(x * 100);
  if (node instanceof Station) return strings.nodeStation(node.id, pct(node.utilisation()), node.occupancy, node.capacity, node.open);
  if (node instanceof StorageAisle) {
    const lifts = node.liftStates().map((_, i) => pct(node.liftUtilisation(i)));
    return strings.nodeAisle(node.id, node.stored, node.slotCount, node.levels, lifts);
  }
  if (node instanceof Track) return strings.nodeConveyor(node.id, node.length, node.loads.length, node.speed, node.blocked, node.running);
  void sim;
  return node.id;
}

/** A duration in seconds as text (`strings.duration`; English by default). Below 0, NaN and infinite durations show as 0. */
export function formatDuration(s: number, strings: Strings = defaultStrings): string {
  return strings.duration(nonNegative(s));
}
