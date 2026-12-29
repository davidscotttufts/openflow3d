// The cameras in a FlowView: bodies with their view cones and labels, a
// keyboard list, Camera View (glide to a camera's exact pose and lens, and
// Back to exactly where you were), PTZ heads, and the floor coverage overlay.
// Loaded on demand (openflow3d/cameras): nothing of it is in openflow3d.js.
import {
  BoxGeometry,
  BufferGeometry,
  CanvasTexture,
  CylinderGeometry,
  DataTexture,
  DoubleSide,
  Float32BufferAttribute,
  Group,
  LineBasicMaterial,
  LineSegments,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  NearestFilter,
  type Object3D,
  PerspectiveCamera,
  PlaneGeometry,
  Quaternion,
  Raycaster,
  RGBAFormat,
  SRGBColorSpace,
  Sprite,
  SpriteMaterial,
  Vector2,
  Vector3,
} from 'three';
import { ease } from '../cinema/math.js';
import type { FlowView, ViewMode } from '../three/view.js';
import type { CoverageResult } from './coverage.js';
import { type CameraLens, type CameraPose, cameraName, cameraPose, frustumTangents, isSensitive, lensOf, pixelRay, poseAxes } from './model.js';
import type { CameraKind, CameraSpec, CamerasFile } from './spec.js';
import { type CameraStrings, defaultCameraStrings, fill } from './strings.js';

/** Colours of camera bodies and cones, by kind. */
export const CAMERA_COLOURS: Record<CameraKind, number> = { security: 0xc8463d, tracking: 0x2f78c8, inspection: 0x2e9a5a, other: 0x7d8590 };

/** How cameras are drawn: not at all, all of them, or bodies only with the cone and label of the one under the pointer or keyboard focus. */
export type CameraVisibility = 'hidden' | 'shown' | 'hover';

/** A clock for the glide, so tests (and capture) can drive it. Default: requestAnimationFrame and performance.now. */
export interface GlideClock {
  now(): number;
  frame(cb: () => void): unknown;
}

export interface CameraLayerOptions {
  /** The scenario, to check attached cameras' equipment ids against. Default: not checked here (a missing carrier throws when drawn). */
  scenario?: unknown;
  /** Default 'shown'. */
  visibility?: CameraVisibility;
  /** Seconds of the glide into and out of a camera. Default 1; 0 under reduced motion (the view's setting). */
  glide?: number;
  /** Length of the drawn view cones, metres. Default 3. */
  coneLength?: number;
  /** Show names over the cameras. Default true. */
  labels?: boolean;
  /** Add the keyboard and screen-reader list of cameras. Default true. */
  list?: boolean;
  /** Show the bar (name, kind, Back) in a camera's view. Default true. */
  bar?: boolean;
  /** A press on a camera's body looks through it. Default true; false leaves presses to the view and the host (change it later with `setClicks`). */
  clicks?: boolean;
  /** Where the bar goes in a camera's view: along the bottom (the default, clear of a page's own toolbar at the top) or the top. It is kept inside the view's rectangle either way. */
  barPosition?: 'top' | 'bottom';
  /** Leave sensitive cameras out of this view too (they are always left out of exports and shares unless allowed). Default false. */
  hideSensitive?: boolean;
  /** What each camera sees, for the list: e.g. from `visibilityMatrix`. */
  describe?: (camera: CameraSpec) => string | null;
  strings?: Partial<CameraStrings>;
  clock?: GlideClock;
}

type Tangents = { left: number; right: number; top: number; bottom: number };

interface Saved {
  mode: ViewMode;
  position: Vector3;
  quaternion: Quaternion;
  up: Vector3;
  fov: number;
  aspect: number;
  zoom: number;
  near: number;
  far: number;
  filmOffset: number;
  target: Vector3;
  plan: { position: Vector3; quaternion: Quaternion; zoom: number; left: number; right: number; top: number; bottom: number };
  controlsEnabled: boolean;
}

interface Drawn {
  spec: CameraSpec;
  root: Group;
  body: Group;
  cone: Group;
  label: Sprite | null;
  listItem: HTMLButtonElement | null;
}

const CSS = `
.of3d-cam-sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.of3d-cam-list:focus-within{position:absolute;left:8px;bottom:8px;width:auto;height:auto;clip:auto;overflow:auto;max-height:60%;z-index:6;background:#fff;border-radius:6px;padding:6px;box-shadow:0 4px 14px rgba(0,0,0,.18);font:13px/1.35 system-ui,sans-serif}
.of3d-cam-list ul{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:2px}
.of3d-cam-list button{font:inherit;text-align:left;border:1px solid #c9d1da;background:#fff;border-radius:5px;padding:4px 8px;cursor:pointer}
.of3d-cam-list button:focus-visible,.of3d-cam-bar button:focus-visible,.of3d-cam-grid button:focus-visible,.of3d-cam-grid select:focus-visible{outline:3px solid #f0a000;outline-offset:1px}
.of3d-cam-bar[hidden],.of3d-cam-frame[hidden]{display:none}
.of3d-cam-bar{position:absolute;z-index:6;box-sizing:border-box;display:flex;flex-wrap:wrap;gap:6px 10px;align-items:center;background:rgba(20,26,33,.86);color:#fff;border-radius:6px;padding:6px 10px;font:13px/1.35 system-ui,sans-serif}
.of3d-cam-bar b{font-weight:600}
.of3d-cam-bar span{opacity:.85}
.of3d-cam-bar button{font:inherit;border:1px solid #fff;background:transparent;color:#fff;border-radius:5px;padding:3px 10px;cursor:pointer}
.of3d-cam-frame{position:absolute;z-index:5;pointer-events:none;box-shadow:0 0 0 9999px rgba(10,14,20,.5);outline:1px solid rgba(255,255,255,.6)}
.of3d-cam-grid{position:absolute;inset:0;z-index:7;background:#11161c;color:#fff;display:flex;flex-direction:column;font:13px/1.35 system-ui,sans-serif}
.of3d-cam-grid header{display:flex;gap:10px;align-items:center;padding:8px 10px}
.of3d-cam-grid header h2{font-size:14px;margin:0 auto 0 0}
.of3d-cam-grid select,.of3d-cam-grid header button{font:inherit;border-radius:5px;padding:3px 8px}
.of3d-cam-grid ul{list-style:none;margin:0;padding:8px;display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:8px;overflow:auto}
.of3d-cam-grid li button{display:block;width:100%;padding:0;border:2px solid transparent;background:#000;color:#fff;border-radius:6px;overflow:hidden;cursor:pointer;font:inherit;text-align:left}
.of3d-cam-grid li button:hover{border-color:#f0a000}
.of3d-cam-grid canvas{display:block;width:100%;height:auto;aspect-ratio:16/9;background:#222}
.of3d-cam-grid li span{display:block;padding:3px 6px}
`;

/** The few private parts of FlowView this module uses, in one place (a test checks they are there). */
export const CAMERA_VIEW_INTERNALS = ['render'] as const;
const redraw = (view: FlowView) => {
  if (!view.playing) (view as unknown as { render(): void }).render();
};
/** Where a share session looks for an active camera view on a FlowView (see openflow3d/share). */
export const CAMERA_VIEW_KEY = Symbol.for('openflow3d.cameraView');

/** What a share session is told about an active camera view. */
export interface ActiveCameraView {
  camera: string;
  /** The camera is sensitive, or the view is still gliding away from a sensitive camera's place. */
  sensitive: boolean;
  /** Where the viewer was before (position and orbit target), to share instead of a sensitive camera's pose. */
  previous: { view: ViewMode; position: [number, number, number]; target: [number, number, number]; zoom?: number };
}

const DEFAULT_CLOCK: GlideClock = {
  now: () => (typeof performance !== 'undefined' ? performance.now() : Date.now()),
  frame: (cb) => (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(cb) : setTimeout(cb, 16)),
};

/** The three.js rotation of a camera pose (three's cameras look down −Z). */
export function poseQuaternion(p: Pick<CameraPose, 'pan' | 'tilt' | 'roll'>, out = new Quaternion()): Quaternion {
  const { right, up, forward } = poseAxes(p);
  const m = new Matrix4().makeBasis(new Vector3(...right), new Vector3(...up), new Vector3(-forward[0], -forward[1], -forward[2]));
  return out.setFromRotationMatrix(m);
}

/** Tangents widened to fill a canvas of `aspect` (width / height) with the whole picture in the middle. */
export function fitTangents(t: Tangents, aspect: number): Tangents {
  const w = t.right - t.left;
  const h = t.top - t.bottom;
  if (w / h < aspect) {
    const extra = (h * aspect - w) / 2;
    return { left: t.left - extra, right: t.right + extra, top: t.top, bottom: t.bottom };
  }
  const extra = (w / aspect - h) / 2;
  return { left: t.left, right: t.right, top: t.top + extra, bottom: t.bottom - extra };
}

/** Set a three.js camera's projection from image-plane tangents (exact for a pinhole lens with any principal point). */
export function setProjection(cam: PerspectiveCamera, t: Tangents): void {
  const n = cam.near;
  cam.projectionMatrix.makePerspective(t.left * n, t.right * n, t.top * n, t.bottom * n, n, cam.far);
  cam.projectionMatrixInverse.copy(cam.projectionMatrix).invert();
}

/**
 * A three.js camera that sees what the cameras-file camera sees: its pose, and
 * its lens (undistorted: the picture is drawn as a pinhole, distortion is in
 * the projection maths). Without `aspect` it maps the picture exactly onto a
 * width × height image, even with fx ≠ fy; with one, the picture is fitted
 * inside a canvas of that shape (bands at the sides or top and bottom).
 */
export function cameraObject(spec: CameraSpec, pose: CameraPose, lens: CameraLens = lensOf(spec), aspect?: number): PerspectiveCamera {
  const t = frustumTangents(lens);
  const cam = new PerspectiveCamera(verticalFovOf(t), aspect ?? lens.width / lens.height, lens.near, 2000);
  cam.name = `camera:${spec.id}`;
  cam.position.set(...pose.position);
  poseQuaternion(pose, cam.quaternion);
  cam.updateMatrixWorld(true);
  setProjection(cam, aspect === undefined ? t : fitTangents(t, aspect));
  cam.userData = { cameraId: spec.id, kind: spec.kind };
  return cam;
}

const verticalFovOf = (t: Tangents) => ((Math.atan(t.top) - Math.atan(t.bottom)) * 180) / Math.PI;

const lerpT = (a: Tangents, b: Tangents, u: number): Tangents => ({ left: a.left + (b.left - a.left) * u, right: a.right + (b.right - a.right) * u, top: a.top + (b.top - a.top) * u, bottom: a.bottom + (b.bottom - a.bottom) * u });

/** The cameras of a cameras file, drawn in a FlowView and ready to fly into. Make it with `attachCameras`. */
export class CameraLayer {
  /** Everything drawn in the scene: one group per camera. */
  readonly group = new Group();
  readonly strings: CameraStrings;
  private readonly drawn = new Map<string, Drawn>();
  private readonly specs: CameraSpec[];
  private visibilityValue: CameraVisibility;
  private hovered: string | null = null;
  private readonly ptz = new Map<string, { pan?: number; tilt?: number; zoom?: number }>();
  private readonly raycaster = new Raycaster();
  private readonly clock: GlideClock;
  private readonly glideSeconds: number;
  private readonly coneLength: number;
  /** The element the view's canvas sits in (the bar, list and live video go here). */
  readonly container: HTMLElement;
  private readonly cameraListeners = new Set<(id: string | null) => void>();
  private readonly offs: (() => void)[] = [];
  private activeId: string | null = null;
  private saved: Saved | null = null;
  private current: Tangents | null = null;
  private glideToken = 0;
  /** The running glide set out from a sensitive camera's place: until it ends, the view still shows (near) that place. */
  private glideFromSensitive = false;
  private barEl: HTMLElement | null = null;
  private frameEl: HTMLElement | null = null;
  private listEl: HTMLElement | null = null;
  private coverageMesh: Mesh | null = null;
  private disposed = false;
  private pressed: { id: string; x: number; y: number } | null = null;
  private clicksOn: boolean;

  constructor(
    readonly view: FlowView,
    readonly file: CamerasFile,
    private readonly opts: CameraLayerOptions = {},
  ) {
    this.strings = { ...defaultCameraStrings, ...opts.strings, kinds: { ...defaultCameraStrings.kinds, ...opts.strings?.kinds } };
    this.visibilityValue = opts.visibility ?? 'shown';
    this.clicksOn = opts.clicks !== false;
    this.clock = opts.clock ?? DEFAULT_CLOCK;
    this.glideSeconds = view.reducedMotion ? 0 : (opts.glide ?? 1);
    this.coneLength = opts.coneLength ?? 3;
    this.specs = file.list.filter((c) => !(opts.hideSensitive && isSensitive(c)));
    this.container = view.renderer.domElement.parentElement!;
    this.group.name = 'cameras';
    view.scene.add(this.group);
    for (const spec of this.specs) this.draw(spec);
    this.applyVisibility();
    if (opts.list !== false) this.buildList();
    this.installEvents();
    (view as unknown as Record<symbol, unknown>)[CAMERA_VIEW_KEY] = (): ActiveCameraView | null => this.activeInfo();
    redraw(view);
  }

  /** The cameras drawn (sensitive ones too, unless `hideSensitive`). */
  get cameras(): readonly CameraSpec[] {
    return this.specs;
  }

  get visibility(): CameraVisibility {
    return this.visibilityValue;
  }

  /** Hidden, shown, or shown on hover (bodies always; cone and label for the camera under the pointer or focused in the list). */
  setVisibility(mode: CameraVisibility): void {
    if (mode !== 'hidden' && mode !== 'shown' && mode !== 'hover') throw new RangeError(`CameraLayer.setVisibility: mode must be "hidden", "shown" or "hover", got ${JSON.stringify(mode)}`);
    this.visibilityValue = mode;
    this.applyVisibility();
    redraw(this.view);
  }

  /** Whether a press on a camera's body looks through it (option `clicks`). */
  get clicks(): boolean {
    return this.clicksOn;
  }

  /** Let a press on a camera's body look through it, or leave presses to the view and the host (while a tool picks points, say). */
  setClicks(on: boolean): void {
    this.clicksOn = on === true;
    if (!this.clicksOn) this.pressed = null;
  }

  /** The camera whose view is shown, or null. */
  get active(): string | null {
    return this.activeId;
  }

  /** The camera bar shown in a camera's view (null before the first, or with `bar: false`). openflow3d/cameras' live video adds its switch here. */
  get bar(): HTMLElement | null {
    return this.barEl;
  }

  /** Called with a camera's id when its view starts, and with null when it ends. Returns a function that stops the calls. */
  on(event: 'camera', fn: (id: string | null) => void): () => void {
    if (event !== 'camera') throw new RangeError(`CameraLayer.on: unknown event ${JSON.stringify(event)} (events: camera)`);
    this.cameraListeners.add(fn);
    return () => void this.cameraListeners.delete(fn);
  }

  private tell(id: string | null): void {
    for (const fn of [...this.cameraListeners]) fn(id);
  }

  /**
   * Where the active camera's picture is on the canvas, in pixels from the
   * container's top-left corner (the rest of the canvas is dimmed), or null
   * when no camera's view is shown.
   */
  /**
   * Put the camera bar in its place (`barPosition`: bottom or top, centred,
   * at most the view's width less a margin, inside the view's rectangle) and
   * say where it is, in pixels from the container's top-left corner. Null
   * when no bar is shown. Call it after changing what is in the bar.
   */
  placeBar(): { left: number; top: number; width: number; height: number; position: 'top' | 'bottom' } | null {
    const bar = this.barEl;
    if (!bar || bar.hidden) return null;
    const m = BAR_MARGIN;
    const cw = this.container.clientWidth;
    const ch = this.container.clientHeight;
    bar.style.maxWidth = `${Math.max(0, cw - 2 * m)}px`;
    const width = Math.min(bar.offsetWidth, Math.max(0, cw - 2 * m));
    const height = bar.offsetHeight;
    const position = this.opts.barPosition ?? 'bottom';
    const left = Math.round(Math.max(m, (cw - width) / 2));
    const top = Math.round(position === 'top' ? m : Math.max(m, ch - height - m));
    Object.assign(bar.style, { left: `${left}px`, top: `${top}px` });
    bar.dataset.position = position;
    return { left, top, width, height, position };
  }

  pictureRect(): { left: number; top: number; width: number; height: number } | null {
    if (this.activeId === null || !this.current) return null;
    const pic = this.pictureOf(this.activeId);
    const full = fitTangents(this.current, this.canvasAspect());
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    const x0 = ((pic.left - full.left) / (full.right - full.left)) * w;
    const x1 = ((pic.right - full.left) / (full.right - full.left)) * w;
    const y0 = ((full.top - pic.top) / (full.top - full.bottom)) * h;
    const y1 = ((full.top - pic.bottom) / (full.top - full.bottom)) * h;
    return { left: x0, top: y0, width: Math.max(0, x1 - x0), height: Math.max(0, y1 - y0) };
  }

  /**
   * Put a changed camera in place of the one with the same id (for example
   * after lining it up with its real picture: `applyAlignment`). It is drawn
   * again, and if its view is shown, the view moves to the new pose and lens.
   */
  replaceCamera(spec: CameraSpec): void {
    this.assertLive('replaceCamera');
    const i = this.specs.findIndex((c) => c.id === spec?.id);
    if (i < 0) throw new RangeError(`CameraLayer.replaceCamera: no camera "${String(spec?.id)}"${this.specs.length ? ` (cameras: ${this.specs.map((c) => c.id).join(', ')})` : ''}`);
    this.specs[i] = spec;
    const old = this.drawn.get(spec.id)!;
    this.group.remove(old.root);
    freeObject(old.root);
    this.draw(spec);
    const fresh = this.drawn.get(spec.id)!;
    fresh.listItem = old.listItem;
    this.applyVisibility();
    if (this.activeId === spec.id) {
      this.showActiveNow();
      this.placeFrame();
    }
    redraw(this.view);
  }

  private spec(id: string): CameraSpec {
    const s = this.specs.find((c) => c.id === id);
    if (!s) throw new RangeError(`CameraLayer: no camera "${id}"${this.specs.length ? ` (cameras: ${this.specs.map((c) => c.id).join(', ')})` : ''}`);
    return s;
  }

  /** A camera's pose now (attached cameras ride their equipment; PTZ heads as set). */
  poseOf(id: string): CameraPose {
    return cameraPose(this.spec(id), this.view.sim, this.ptz.get(id));
  }

  /** A camera's lens now (a PTZ head's zoom applied). */
  lensOf(id: string): CameraLens {
    return lensOf(this.spec(id), this.ptz.get(id)?.zoom ?? 1);
  }

  /** The PTZ head's pan, tilt and zoom (only what was set). */
  ptzOf(id: string): { pan?: number; tilt?: number; zoom?: number } {
    this.spec(id);
    return { ...this.ptz.get(id) };
  }

  /** Turn a PTZ camera's head: pan and tilt in degrees, zoom (1 = the lens as given), each kept within the mount's limits. Returns what was set. */
  setPtz(id: string, head: { pan?: number; tilt?: number; zoom?: number }): { pan?: number; tilt?: number; zoom?: number } {
    const spec = this.spec(id);
    if (spec.mount?.type !== 'ptz') throw new Error(`CameraLayer.setPtz: camera "${id}" is not on a PTZ mount`);
    const m = spec.mount;
    const clamp = (v: number | undefined, lim: [number, number] | undefined, what: string) => {
      if (v === undefined) return undefined;
      if (typeof v !== 'number' || !Number.isFinite(v)) throw new TypeError(`CameraLayer.setPtz: ${what} must be a number, got ${String(v)}`);
      return lim ? Math.min(lim[1], Math.max(lim[0], v)) : v;
    };
    const next = { ...this.ptz.get(id) };
    if (head.pan !== undefined) next.pan = clamp(head.pan, m.pan, 'pan');
    if (head.tilt !== undefined) next.tilt = clamp(head.tilt, m.tilt ?? [-90, 90], 'tilt');
    if (head.zoom !== undefined) {
      if (!(head.zoom > 0)) throw new RangeError(`CameraLayer.setPtz: zoom must be above 0, got ${head.zoom}`);
      next.zoom = clamp(head.zoom, m.zoom, 'zoom');
    }
    this.ptz.set(id, next);
    this.place(this.drawn.get(id)!);
    if (this.activeId === id) this.showActiveNow();
    redraw(this.view);
    return { ...next };
  }

  // ------------------------------------------------------------ drawing

  private draw(spec: CameraSpec): void {
    const colour = CAMERA_COLOURS[spec.kind];
    const root = new Group();
    root.name = `camera:${spec.id}`;
    root.userData.cameraId = spec.id;
    const body = new Group();
    const mat = new MeshBasicMaterial({ color: colour });
    // Looking down −Z, like three's cameras: a box with a lens in front.
    const box = new Mesh(new BoxGeometry(0.16, 0.14, 0.26), mat);
    box.position.z = 0.05;
    const lensMesh = new Mesh(new CylinderGeometry(0.05, 0.06, 0.08, 16), new MeshBasicMaterial({ color: 0x1d2329 }));
    lensMesh.rotation.x = Math.PI / 2;
    lensMesh.position.z = -0.11;
    for (const m of [box, lensMesh]) m.userData.cameraId = spec.id;
    body.add(box, lensMesh);
    const cone = this.coneFor(spec, colour);
    root.add(body, cone);
    let label: Sprite | null = null;
    if (this.opts.labels !== false) label = labelSprite(cameraName(spec), colour);
    if (label) root.add(label);
    this.group.add(root);
    const d: Drawn = { spec, root, body, cone, label, listItem: null };
    this.drawn.set(spec.id, d);
    this.place(d);
  }

  /** The view cone: edges from the lens to the picture's outline `coneLength` away (following distortion), and its faces. */
  private coneFor(spec: CameraSpec, colour: number): Group {
    const g = new Group();
    const lens = lensOf(spec, this.ptz.get(spec.id)?.zoom ?? 1);
    const L = this.coneLength;
    // Rays through the picture's outline, in the camera's own frame (x right, y up, z back), at L metres.
    const pose0 = { position: [0, 0, 0] as [number, number, number], pan: -90, tilt: 0, roll: 0 };
    // With pan -90: forward is −Z, right is +X, up is +Y: three's camera frame.
    const outline: Vector3[] = [];
    const n = lens.distortion ? 8 : 1;
    const edge = (u0: number, v0: number, u1: number, v1: number) => {
      for (let i = 0; i < n; i++) {
        const s = i / n;
        const d = pixelRay(pose0, lens, u0 + (u1 - u0) * s, v0 + (v1 - v0) * s);
        outline.push(new Vector3(d[0] * L, d[1] * L, d[2] * L));
      }
    };
    const { width: W, height: H } = lens;
    edge(0, 0, W, 0);
    edge(W, 0, W, H);
    edge(W, H, 0, H);
    edge(0, H, 0, 0);
    const lines: number[] = [];
    const corners = [0, n, 2 * n, 3 * n];
    for (const k of corners) lines.push(0, 0, 0, outline[k]!.x, outline[k]!.y, outline[k]!.z);
    for (let i = 0; i < outline.length; i++) {
      const a = outline[i]!;
      const b = outline[(i + 1) % outline.length]!;
      lines.push(a.x, a.y, a.z, b.x, b.y, b.z);
    }
    const lg = new BufferGeometry();
    lg.setAttribute('position', new Float32BufferAttribute(lines, 3));
    g.add(new LineSegments(lg, new LineBasicMaterial({ color: colour, transparent: true, opacity: 0.9 })));
    const faces: number[] = [];
    for (let i = 0; i < outline.length; i++) {
      const a = outline[i]!;
      const b = outline[(i + 1) % outline.length]!;
      faces.push(0, 0, 0, a.x, a.y, a.z, b.x, b.y, b.z);
    }
    const fg = new BufferGeometry();
    fg.setAttribute('position', new Float32BufferAttribute(faces, 3));
    const fm = new Mesh(fg, new MeshBasicMaterial({ color: colour, transparent: true, opacity: 0.12, side: DoubleSide, depthWrite: false }));
    fm.raycast = () => {}; // the cone never takes a click from what is behind it
    g.add(fm);
    g.name = 'cone';
    return g;
  }

  private place(d: Drawn): void {
    let p: CameraPose;
    try {
      p = this.poseOf(d.spec.id);
    } catch {
      d.root.visible = false; // its carrier isn't in this simulation
      return;
    }
    d.root.position.set(...p.position);
    poseQuaternion(p, d.root.quaternion);
    if (d.label) {
      // The label stays upright over the camera.
      d.label.quaternion.copy(d.root.quaternion).invert();
      d.label.position.copy(new Vector3(0, 0.35, 0).applyQuaternion(d.label.quaternion));
    }
    // A PTZ zoom changes the cone.
    const zoom = this.ptz.get(d.spec.id)?.zoom ?? 1;
    if (d.cone.userData.zoom !== zoom) {
      const fresh = this.coneFor(d.spec, CAMERA_COLOURS[d.spec.kind]);
      fresh.userData.zoom = zoom;
      fresh.visible = d.cone.visible;
      d.root.remove(d.cone);
      freeObject(d.cone);
      d.cone = fresh;
      d.root.add(fresh);
    }
  }

  private applyVisibility(): void {
    const mode = this.visibilityValue;
    this.group.visible = mode !== 'hidden';
    for (const d of this.drawn.values()) {
      const lit = mode === 'shown' || d.spec.id === this.hovered;
      // In a camera's own view, its body and cone would fill the picture.
      const self = d.spec.id === this.activeId;
      d.body.visible = !self;
      d.cone.visible = lit && !self;
      if (d.label) d.label.visible = lit && !self;
    }
  }

  // ------------------------------------------------------------ list and events

  private buildList(): void {
    ensureCss();
    const nav = document.createElement('nav');
    nav.className = 'of3d-cam-list of3d-cam-sr';
    nav.setAttribute('aria-label', this.strings.listLabel);
    const ul = document.createElement('ul');
    for (const spec of this.specs) {
      const li = document.createElement('li');
      const b = document.createElement('button');
      b.type = 'button';
      b.dataset.camera = spec.id;
      b.textContent = fill(this.strings.listItem, { name: cameraName(spec), kind: this.strings.kinds[spec.kind], sees: this.opts.describe?.(spec) ?? this.strings.seesUnknown });
      b.addEventListener('click', () => void this.enter(spec.id));
      b.addEventListener('focus', () => this.setHover(spec.id));
      b.addEventListener('blur', () => this.setHover(null));
      li.append(b);
      ul.append(li);
      this.drawn.get(spec.id)!.listItem = b;
    }
    nav.append(ul);
    this.container.append(nav);
    this.listEl = nav;
  }

  private setHover(id: string | null): void {
    if (this.hovered === id) return;
    this.hovered = id;
    if (this.visibilityValue === 'hover') {
      this.applyVisibility();
      redraw(this.view);
    }
  }

  /** The camera body under a canvas pixel, or null. */
  cameraAt(clientX: number, clientY: number): string | null {
    if (!this.group.visible) return null;
    const rect = this.view.renderer.domElement.getBoundingClientRect();
    const p = new Vector2(((clientX - rect.left) / (rect.width || 1)) * 2 - 1, -((clientY - rect.top) / (rect.height || 1)) * 2 + 1);
    this.raycaster.setFromCamera(p, this.view.camera);
    this.group.updateWorldMatrix(true, true); // as drawn now, even before the next frame
    const bodies = [...this.drawn.values()].filter((d) => d.root.visible && d.body.visible).map((d) => d.body);
    for (const h of this.raycaster.intersectObjects(bodies, true)) if (h.object.userData.cameraId) return h.object.userData.cameraId as string;
    return null;
  }

  private installEvents(): void {
    const c = this.container;
    const down = (e: PointerEvent) => {
      if (!this.clicksOn) return;
      const id = this.cameraAt(e.clientX, e.clientY);
      if (id === null) return;
      // A press on a camera is the camera's: the view doesn't start a drag or a pick.
      e.stopPropagation();
      this.pressed = { id, x: e.clientX, y: e.clientY };
    };
    const up = (e: PointerEvent) => {
      const p = this.pressed;
      this.pressed = null;
      if (!p) return;
      e.stopPropagation();
      if (Math.hypot(e.clientX - p.x, e.clientY - p.y) <= 5) void this.enter(p.id);
    };
    const move = (e: PointerEvent) => {
      if (this.visibilityValue !== 'hover' || e.buttons) return;
      this.setHover(this.cameraAt(e.clientX, e.clientY));
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && this.activeId !== null) {
        e.stopPropagation();
        void this.back();
      }
    };
    c.addEventListener('pointerdown', down, true);
    c.addEventListener('pointerup', up, true);
    c.addEventListener('pointermove', move);
    c.addEventListener('keydown', key, true);
    this.offs.push(() => {
      c.removeEventListener('pointerdown', down, true);
      c.removeEventListener('pointerup', up, true);
      c.removeEventListener('pointermove', move);
      c.removeEventListener('keydown', key, true);
    });
    // Each frame: move attached cameras with their equipment; follow one whose view is shown; notice the host changing the view.
    this.offs.push(
      this.view.on('frame', () => {
        if (this.disposed) return;
        for (const d of this.drawn.values()) if (d.spec.mount?.type === 'attached') this.place(d);
        if (this.activeId !== null && this.view.view !== 'orbit') this.abandon();
        else if (this.activeId !== null && this.glideToken === 0 && this.spec(this.activeId).mount?.type === 'attached') this.showActiveNow();
      }),
    );
  }

  // ------------------------------------------------------------ camera view

  private activeInfo(): ActiveCameraView | null {
    if (this.activeId === null || !this.saved) return null;
    const s = this.saved;
    const plan = s.mode === 'plan';
    const pos = plan ? s.plan.position : s.position;
    return {
      camera: this.activeId,
      sensitive: this.glideFromSensitive || isSensitive(this.spec(this.activeId)),
      previous: { view: s.mode === 'walk' ? 'orbit' : s.mode, position: [pos.x, pos.y, pos.z], target: [s.target.x, s.target.y, s.target.z], ...(plan ? { zoom: s.plan.zoom } : {}) },
    };
  }

  private canvasAspect(): number {
    const el = this.view.renderer.domElement;
    const w = el.parentElement?.clientWidth || el.clientWidth || 1;
    const h = el.parentElement?.clientHeight || el.clientHeight || 1;
    return w / h;
  }

  /** The projection while a camera's view is shown: the current tangents fitted to the canvas. */
  private applyProjection(): void {
    const cam = this.view.perspective;
    if (!this.current) return;
    cam.aspect = this.canvasAspect();
    setProjection(cam, fitTangents(this.current, cam.aspect));
    this.placeFrame();
  }

  private patch(): void {
    const v = this.view;
    (v.controls as unknown as { update: () => boolean }).update = () => false;
    v.controls.enabled = false;
    (v.perspective as unknown as { updateProjectionMatrix: () => void }).updateProjectionMatrix = () => this.applyProjection();
  }

  private unpatch(): void {
    const v = this.view;
    delete (v.controls as unknown as { update?: unknown }).update;
    delete (v.perspective as unknown as { updateProjectionMatrix?: unknown }).updateProjectionMatrix;
  }

  private snapshot(): Saved {
    const v = this.view;
    const c = v.perspective;
    const p = v.plan;
    return {
      mode: v.view,
      position: c.position.clone(),
      quaternion: c.quaternion.clone(),
      up: c.up.clone(),
      fov: c.fov,
      aspect: c.aspect,
      zoom: c.zoom,
      near: c.near,
      far: c.far,
      filmOffset: c.filmOffset,
      target: v.controls.target.clone(),
      plan: { position: p.position.clone(), quaternion: p.quaternion.clone(), zoom: p.zoom, left: p.left, right: p.right, top: p.top, bottom: p.bottom },
      controlsEnabled: v.controls.enabled,
    };
  }

  /** The perspective camera's own frustum as tangents (fov, aspect, zoom and film offset). */
  private ownTangents(): Tangents {
    const c = this.view.perspective;
    const top = Math.tan((c.fov * Math.PI) / 360) / c.zoom;
    const aspect = this.canvasAspect();
    const off = (c.filmOffset / c.getFilmWidth()) * 2 * top * aspect;
    return { left: -top * aspect + off / 2, right: top * aspect + off / 2, top, bottom: -top };
  }

  /** The tangents of a camera's picture. */
  private pictureOf(id: string): Tangents {
    return frustumTangents(this.lensOf(id));
  }

  /**
   * Show what a camera sees: the view glides (about a second; at once under
   * reduced motion or with `glide: 0`) to the camera's exact position,
   * direction and lens. Resolves when it is there. Picking still works in
   * the camera's view. `back()` returns to where you were.
   */
  async enter(id: string, opts: { glide?: number } = {}): Promise<void> {
    this.assertLive('enter');
    const spec = this.spec(id);
    const pose = this.poseOf(id);
    const v = this.view;
    if (this.activeId === null) {
      this.saved = this.snapshot();
      if (v.view !== 'orbit') v.setView('orbit');
      // From the plan, start at the plan camera's place (and the 3D camera's lens).
      if (this.saved.mode === 'plan') {
        v.perspective.position.copy(this.saved.plan.position);
        v.perspective.quaternion.copy(this.saved.plan.quaternion);
      }
      this.current = this.ownTangents();
      this.patch();
    }
    const changed = this.activeId !== id;
    // Leaving a sensitive camera (or a glide that set out from one): the poses on the way still give its place away.
    const was = this.activeId === null ? undefined : this.specs.find((c) => c.id === this.activeId);
    this.glideFromSensitive = (was !== undefined && isSensitive(was)) || (this.glideToken !== 0 && this.glideFromSensitive);
    this.activeId = id;
    this.applyVisibility();
    this.showBar(spec);
    if (changed) this.tell(id);
    v.announce(fill(this.strings.entered, { name: cameraName(spec), kind: this.strings.kinds[spec.kind] }));
    const to = { position: new Vector3(...pose.position), quaternion: poseQuaternion(pose), tangents: this.pictureOf(id), near: this.lensOf(id).near };
    await this.glideTo(to, opts.glide ?? this.glideSeconds);
    if (this.activeId === id) this.showActiveNow();
  }

  /** Put the view exactly on the active camera's pose and lens now (no glide). */
  private showActiveNow(): void {
    const id = this.activeId!;
    const pose = this.poseOf(id);
    const lens = this.lensOf(id);
    const cam = this.view.perspective;
    cam.position.set(...pose.position);
    poseQuaternion(pose, cam.quaternion);
    cam.near = lens.near;
    this.current = frustumTangents(lens);
    cam.fov = verticalFovOf(this.current);
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld(true);
    redraw(this.view);
  }

  private glideTo(to: { position: Vector3; quaternion: Quaternion; tangents: Tangents; near: number }, seconds: number): Promise<void> {
    const cam = this.view.perspective;
    const token = ++this.glideToken;
    const from = { position: cam.position.clone(), quaternion: cam.quaternion.clone(), tangents: this.current ?? this.ownTangents(), near: cam.near };
    const step = (u: number) => {
      const k = ease('in-out', u);
      cam.position.lerpVectors(from.position, to.position, k);
      cam.quaternion.slerpQuaternions(from.quaternion, to.quaternion, k);
      cam.near = from.near + (to.near - from.near) * k;
      this.current = lerpT(from.tangents, to.tangents, k);
      cam.fov = verticalFovOf(this.current);
      cam.updateProjectionMatrix();
      cam.updateMatrixWorld(true);
      redraw(this.view);
    };
    if (!(seconds > 0)) {
      step(1);
      this.glideToken = 0;
      this.glideFromSensitive = false;
      return Promise.resolve();
    }
    const start = this.clock.now();
    return new Promise((resolve) => {
      const tick = () => {
        if (token !== this.glideToken || this.disposed) return resolve();
        const u = Math.min(1, (this.clock.now() - start) / (seconds * 1000));
        step(u);
        if (u >= 1) {
          this.glideToken = 0;
          this.glideFromSensitive = false;
          resolve();
        } else this.clock.frame(tick);
      };
      tick();
    });
  }

  /**
   * Leave the camera's view: glide back and put the view exactly as it was
   * before `enter` (mode, camera, orbit target, plan zoom). Resolves when done.
   */
  async back(opts: { glide?: number } = {}): Promise<void> {
    if (this.activeId === null || !this.saved) return;
    const s = this.saved;
    const plan = s.mode === 'plan';
    // Glide back to the 3D camera's old frustum (the plan's place for a plan view).
    const top = Math.tan((s.fov * Math.PI) / 360) / s.zoom;
    const a = this.canvasAspect();
    const back = { left: -top * a, right: top * a, top, bottom: -top };
    await this.glideTo({ position: plan ? s.plan.position : s.position, quaternion: plan ? s.plan.quaternion : s.quaternion, tangents: back, near: s.near }, opts.glide ?? this.glideSeconds);
    if (this.activeId === null) return;
    this.restore(true);
    this.view.announce(this.strings.left);
  }

  /** Back without a glide: the view is put as it was at once. */
  private restore(setMode: boolean): void {
    const s = this.saved!;
    const v = this.view;
    this.unpatch();
    this.activeId = null;
    this.saved = null;
    this.current = null;
    this.glideToken = 0;
    this.glideFromSensitive = false;
    this.hideBar();
    this.applyVisibility();
    this.tell(null);
    const c = v.perspective;
    c.position.copy(s.position);
    c.quaternion.copy(s.quaternion);
    c.up.copy(s.up);
    c.fov = s.fov;
    c.aspect = s.aspect;
    c.zoom = s.zoom;
    c.near = s.near;
    c.far = s.far;
    c.filmOffset = s.filmOffset;
    v.controls.target.copy(s.target);
    v.controls.enabled = s.controlsEnabled;
    if (setMode && s.mode !== 'orbit') v.setView(s.mode);
    // setView may have refitted the plan or moved the cameras: put every value back as it was.
    c.position.copy(s.position);
    c.quaternion.copy(s.quaternion);
    c.updateProjectionMatrix();
    c.updateMatrixWorld(true);
    const p = v.plan;
    p.position.copy(s.plan.position);
    p.quaternion.copy(s.plan.quaternion);
    p.zoom = s.plan.zoom;
    p.left = s.plan.left;
    p.right = s.plan.right;
    p.top = s.plan.top;
    p.bottom = s.plan.bottom;
    p.updateProjectionMatrix();
    p.updateMatrixWorld(true);
    v.controls.target.copy(s.target);
    v.controls.enabled = s.controlsEnabled;
    redraw(v);
  }

  /** The host changed the view (setView) during a camera view: drop the camera view, keep the host's choice. */
  private abandon(): void {
    this.unpatch();
    this.activeId = null;
    this.saved = null;
    this.current = null;
    this.glideToken = 0;
    this.glideFromSensitive = false;
    this.hideBar();
    this.applyVisibility();
    this.tell(null);
    this.view.controls.enabled = this.view.view !== 'ride' && this.view.view !== 'walk';
    this.view.perspective.updateProjectionMatrix();
  }

  private showBar(spec: CameraSpec): void {
    if (this.opts.bar === false) return;
    ensureCss();
    if (!this.barEl) {
      const bar = document.createElement('div');
      bar.className = 'of3d-cam-bar';
      bar.setAttribute('role', 'group');
      const name = document.createElement('b');
      const kind = document.createElement('span');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = this.strings.back;
      btn.addEventListener('click', () => void this.back());
      bar.append(name, kind, btn);
      this.container.append(bar);
      this.barEl = bar;
      const frame = document.createElement('div');
      frame.className = 'of3d-cam-frame';
      frame.setAttribute('aria-hidden', 'true');
      this.container.append(frame);
      this.frameEl = frame;
    }
    const [name, kind, btn] = [...this.barEl.children] as HTMLElement[];
    name!.textContent = cameraName(spec);
    kind!.textContent = this.strings.kinds[spec.kind];
    this.barEl.setAttribute('aria-label', cameraName(spec));
    this.barEl.hidden = false;
    this.frameEl!.hidden = false;
    btn!.focus?.();
    this.placeFrame();
  }

  private hideBar(): void {
    if (this.barEl) this.barEl.hidden = true;
    if (this.frameEl) this.frameEl.hidden = true;
  }

  /** The camera's picture on the canvas (the rest is dimmed). */
  private placeFrame(): void {
    this.placeBar();
    const el = this.frameEl;
    const r = this.pictureRect();
    if (!el || !r) return;
    Object.assign(el.style, { left: `${Math.round(r.left)}px`, top: `${Math.round(r.top)}px`, width: `${Math.round(r.width)}px`, height: `${Math.round(r.height)}px` });
  }

  // ------------------------------------------------------------ coverage overlay

  /**
   * Tint the floor with what the cameras see (a result of `cameraCoverage`):
   * blind spots in the warm heat colour, floor seen once pale, twice or more
   * in teal; with `camera`, only that camera's footprint, in its kind's colour.
   * Pass null to remove it.
   */
  showCoverage(result: CoverageResult | null, opts: { camera?: string; opacity?: number } = {}): void {
    this.assertLive('showCoverage');
    if (this.coverageMesh) {
      this.group.parent?.remove(this.coverageMesh);
      freeObject(this.coverageMesh);
      this.coverageMesh = null;
    }
    if (!result) return redraw(this.view);
    const { cols, rows, counts, cell, bounds } = result;
    const foot = opts.camera !== undefined ? result.footprints.get(opts.camera) : undefined;
    if (opts.camera !== undefined && !foot) throw new RangeError(`CameraLayer.showCoverage: camera "${opts.camera}" is not in the coverage result`);
    const alpha = Math.round(255 * (opts.opacity ?? 0.55));
    const data = new Uint8Array(cols * rows * 4);
    const own = opts.camera !== undefined ? CAMERA_COLOURS[this.file.list.find((c) => c.id === opts.camera)?.kind ?? 'other'] : 0;
    for (let r = 0; r < rows; r++)
      for (let c = 0; c < cols; c++) {
        const i = r * cols + c;
        const o = ((rows - 1 - r) * cols + c) * 4;
        const n = counts[i]!;
        let col: number | null;
        if (n === 255) col = null;
        else if (foot) col = foot[i] ? own : null;
        else col = n === 0 ? 0xd2491b : n === 1 ? 0xf9c784 : 0x3aa6a0;
        if (col === null) continue;
        data[o] = (col >> 16) & 255;
        data[o + 1] = (col >> 8) & 255;
        data[o + 2] = col & 255;
        data[o + 3] = alpha;
      }
    const tex = new DataTexture(data, cols, rows, RGBAFormat);
    tex.magFilter = NearestFilter;
    tex.minFilter = NearestFilter;
    tex.colorSpace = SRGBColorSpace;
    tex.needsUpdate = true;
    const w = cols * cell;
    const h = rows * cell;
    const mesh = new Mesh(new PlaneGeometry(w, h), new MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, toneMapped: false }));
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set(bounds[0] + w / 2, result.height + 0.015, bounds[1] + h / 2);
    mesh.name = 'camera-coverage';
    mesh.raycast = () => {};
    this.view.scene.add(mesh);
    this.coverageMesh = mesh;
    redraw(this.view);
  }

  private assertLive(what: string): void {
    if (this.disposed) throw new Error(`CameraLayer.${what}: the layer has been disposed`);
  }

  /** Remove everything it added (and leave a camera's view at once, as before). */
  dispose(): void {
    if (this.disposed) return;
    if (this.activeId !== null && this.saved) this.restore(true);
    this.showCoverage(null);
    this.disposed = true;
    this.cameraListeners.clear();
    for (const off of this.offs.splice(0)) off();
    this.view.scene.remove(this.group);
    freeObject(this.group);
    for (const el of [this.barEl, this.frameEl, this.listEl]) el?.remove();
    delete (this.view as unknown as Record<symbol, unknown>)[CAMERA_VIEW_KEY];
    redraw(this.view);
  }
}

function labelSprite(text: string, colour: number): Sprite | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  let g: CanvasRenderingContext2D | null = null;
  try {
    g = canvas.getContext('2d');
  } catch {
    // No canvas here (a test's DOM): no label sprite; the list still names it.
  }
  if (!g) return null;
  const px = 28;
  g.font = `600 ${px}px system-ui, sans-serif`;
  const w = Math.ceil(g.measureText(text).width) + 20;
  canvas.width = w;
  canvas.height = px + 16;
  g.font = `600 ${px}px system-ui, sans-serif`;
  g.fillStyle = `#${colour.toString(16).padStart(6, '0')}`;
  g.fillRect(0, 0, canvas.width, canvas.height);
  g.fillStyle = '#fff';
  g.textBaseline = 'middle';
  g.fillText(text, 10, canvas.height / 2);
  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  const s = new Sprite(new SpriteMaterial({ map: tex, depthTest: false, transparent: true }));
  s.renderOrder = 900;
  const h = 0.22;
  s.scale.set((h * canvas.width) / canvas.height, h, 1);
  s.raycast = () => {};
  return s;
}

function freeObject(root: Object3D): void {
  root.traverse((o) => {
    const m = o as Mesh;
    m.geometry?.dispose();
    const mats = Array.isArray(m.material) ? m.material : m.material ? [m.material] : [];
    for (const mat of mats) {
      (mat as MeshBasicMaterial).map?.dispose();
      mat.dispose();
    }
  });
}

/** Pixels between the camera bar and the view's edge. */
const BAR_MARGIN = 10;

let cssAdded = false;
function ensureCss(): void {
  if (cssAdded || typeof document === 'undefined') return;
  if (document.getElementById('of3d-cams-css')) return void (cssAdded = true);
  const s = document.createElement('style');
  s.id = 'of3d-cams-css';
  s.textContent = CSS;
  document.head.append(s);
  cssAdded = true;
}

/** Internal: the shared style sheet (the grid uses it). */
export const addCameraCss = ensureCss;

