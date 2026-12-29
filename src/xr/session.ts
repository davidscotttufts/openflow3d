import {
  BackSide,
  Box3,
  BoxGeometry,
  BufferGeometry,
  Float32BufferAttribute,
  Group,
  Line,
  LineBasicMaterial,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  type Object3D,
  Quaternion,
  Raycaster,
  RingGeometry,
  type Scene,
  SphereGeometry,
  Vector3,
  type WebGLRenderer,
} from 'three';
import { warnUnknownKeys } from '../core/equipment/check.js';
import { pose as newPose } from '../core/math.js';
import { batchHitId } from '../three/batch.js';
import { clock as clockText } from '../three/strings.js';
import type { FlowView, ViewMode } from '../three/view.js';
import { type ViewInternals, internals } from './internals.js';
import {
  ComfortFade,
  type RideMotion,
  SnapTurn,
  type TablePlacement,
  type XRMenuAction,
  type XRRig,
  type XRVec,
  XRClock,
  faceRig,
  forwardOf,
  menuButtonAt,
  menuButtons,
  nextSpeed,
  raySegment,
  rayFloor,
  rideDue,
  rideRig,
  rigOffset,
  rigToScene,
  tableInFront,
  tabletopFit,
  teleportRig,
  turnRig,
} from './logic.js';
import { TextPanel } from './panel.js';
import { type XRStrings, resolveXRStrings } from './strings.js';

/** The parts of `navigator.xr` this module uses (pass your own, e.g. a polyfill, as `xr`). */
export interface XRSystemLike {
  isSessionSupported(mode: 'immersive-vr' | 'immersive-ar'): Promise<boolean>;
  requestSession(mode: 'immersive-vr' | 'immersive-ar', init?: { requiredFeatures?: string[]; optionalFeatures?: string[] }): Promise<XRSession>;
}

/** How riding along with a selected load, person or vehicle moves you in XR. */
export interface XRRideOptions {
  /** 'steps' (default): jump after the rider every `stepDistance` metres, with the comfort fade. 'smooth': follow every frame. Reduced motion always uses 'steps'. */
  motion?: RideMotion;
  /** Metres between jumps in 'steps'. Default 3. */
  stepDistance?: number;
  /** Turn with the rider (default false: you keep facing where you face, which is easier on the stomach). Off under reduced motion. */
  turns?: boolean;
}

/** Options of `enterXR`. */
export interface XROptions {
  /** 'vr' (default): an `immersive-vr` session, standing in the site. 'ar': an `immersive-ar` session, the site on a real table. */
  mode?: 'vr' | 'ar';
  /** In VR, start at life size (default) or as a model on a table ('table'). AR is always 'table'. */
  scale?: 'life' | 'table';
  /** Width of the site as a table model, metres. Default 1.2 in VR, 0.8 in AR. */
  tableSize?: number;
  /** Degrees turned by one snap turn (thumbstick left or right, or the menu). Default 30. */
  snapAngle?: number;
  /** Seconds of the comfort fade each way when you teleport or jump. Default 0.2, or 0 (a plain cut) under reduced motion. */
  fade?: number;
  /** Move smoothly with the left thumbstick as well as by teleporting. Default false; never under reduced motion. */
  smoothMove?: boolean;
  /** Riding along: see `XRRideOptions`. */
  ride?: XRRideOptions;
  /** Show the menu when the session starts (the grip buttons show and hide it). Default true. */
  menu?: boolean;
  /** Translated text (see `XRStrings`). */
  strings?: Partial<XRStrings>;
  /** The WebXR system to use. Default `navigator.xr`. */
  xr?: XRSystemLike;
}

/** What `xrSupport` finds. */
export interface XRSupport {
  vr: boolean;
  ar: boolean;
  /** Why neither works, in plain words; null when one does. */
  reason: string | null;
  /**
   * Why neither works, as a code a page can translate or branch on: `no-webxr` (no
   * `navigator.xr`), `insecure` (not https or localhost), `no-device` (WebXR, but
   * neither session), `bad-xr` (the `xr` given is not a WebXR system); null when one does.
   */
  code: XRSupportCode | null;
}

/** `XRSupport.code`: why neither VR nor AR can start. */
export type XRSupportCode = 'no-webxr' | 'insecure' | 'no-device' | 'bad-xr';

/** Options of `xrSupport`. */
export interface XRSupportOptions {
  /** Translated text for `reason` (the `noXR`, `insecure` and `noMode` strings, as for `enterXR`). */
  strings?: Partial<XRStrings>;
}

const KEYS = ['mode', 'scale', 'tableSize', 'snapAngle', 'fade', 'smoothMove', 'ride', 'menu', 'strings', 'xr'];
const RIDE_KEYS = ['motion', 'stepDistance', 'turns'];
/** Walking pace of the optional smooth movement, m/s. */
const SMOOTH_PACE = 1.4;
/** How far below the eyes a table starts, metres (tableInFront's default). */
const TABLE_BELOW_EYES = 0.55;
/** Furthest a teleport reaches, metres. */
const REACH = 30;
const active = new WeakMap<FlowView, XRWalkthrough>();
/** Views whose session is being requested (between the button press and the session). */
const starting = new WeakSet<FlowView>();
/** Every menu action, whether or not it is on the menu now. */
const MENU_ACTIONS: Record<XRMenuAction, true> = { play: true, pause: true, slower: true, faster: true, turnLeft: true, turnRight: true, lifeSize: true, tabletop: true, ride: true, stopRide: true, exit: true };

const num = (k: string, v: unknown, min: number, max: number, dflt: number): number => {
  if (v === undefined) return dflt;
  if (!(typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max)) throw new RangeError(`enterXR: ${k} must be a number from ${min} to ${max}, got ${JSON.stringify(v) ?? String(v)}`);
  return v;
};
const bool = (k: string, v: unknown, dflt: boolean): boolean => {
  if (v === undefined) return dflt;
  if (typeof v !== 'boolean') throw new TypeError(`enterXR: ${k} must be true or false, got ${JSON.stringify(v) ?? String(v)}`);
  return v;
};

/** The system to use: the option, else navigator.xr, else null. */
function system(given: XRSystemLike | undefined, who = 'enterXR'): XRSystemLike | null {
  if (given !== undefined) {
    if (!given || typeof given.requestSession !== 'function' || typeof given.isSessionSupported !== 'function')
      throw new TypeError(`${who}: xr must be a WebXR system (with isSessionSupported and requestSession), as navigator.xr is`);
    return given;
  }
  return ((globalThis as { navigator?: { xr?: XRSystemLike } }).navigator?.xr ?? null) as XRSystemLike | null;
}

/** Why WebXR is not there at all, in plain words. */
function missing(s: XRStrings): string {
  return (globalThis as { isSecureContext?: boolean }).isSecureContext === false ? s.insecure : s.noXR;
}

/**
 * Whether this browser can start a VR or an AR session (`navigator.xr`, or
 * `xr`). Never throws or rejects; `reason` says why when neither works
 * (for an `xr` that is not a WebXR system, it says that). Use it to show or
 * hide an "Enter VR" button before the person presses it.
 */
export function xrSupport(xr?: XRSystemLike): Promise<XRSupport>;
/** With `options.strings`, `reason` is in your words (the `noXR`, `insecure` and `noMode` strings). */
export function xrSupport(xr: XRSystemLike | undefined, options: XRSupportOptions): Promise<XRSupport>;
export async function xrSupport(xr?: XRSystemLike, options: XRSupportOptions = {}): Promise<XRSupport> {
  let sys: XRSystemLike | null;
  let s: XRStrings;
  try {
    if (!options || typeof options !== 'object' || Array.isArray(options)) throw new TypeError('xrSupport: options must be an object { strings }');
    warnUnknownKeys((m) => console.warn(m), 'xrSupport', options, ['strings']);
    s = resolveXRStrings(options.strings, 'xrSupport');
    sys = system(xr, 'xrSupport');
  } catch (e) {
    return { vr: false, ar: false, reason: (e as Error).message, code: 'bad-xr' };
  }
  if (!sys) {
    const insecure = (globalThis as { isSecureContext?: boolean }).isSecureContext === false;
    return { vr: false, ar: false, reason: missing(s), code: insecure ? 'insecure' : 'no-webxr' };
  }
  const ask = async (m: 'immersive-vr' | 'immersive-ar') => {
    try {
      return (await sys.isSessionSupported(m)) === true;
    } catch {
      return false;
    }
  };
  const [vr, ar] = [await ask('immersive-vr'), await ask('immersive-ar')];
  return vr || ar ? { vr, ar, reason: null, code: null } : { vr, ar, reason: s.noMode('vr'), code: 'no-device' };
}

/** The view's XR session, or null. */
export function currentXR(view: FlowView): FlowXR | null {
  return active.get(view) ?? null;
}

/** End the view's XR session, if it has one; resolves once the view is back as it was. */
export async function exitXR(view: FlowView): Promise<void> {
  await active.get(view)?.exit();
}

/**
 * Take a FlowView into WebXR: `immersive-vr` (stand in the site at eye
 * height, teleport, snap turn, pick, ride along) or `immersive-ar` (the site
 * on a real table). Call it from a button press: browsers start a session only
 * on a user's action. Rejects, saying why, when there is no WebXR, when the
 * device can't start that kind of session, or when the view draws with
 * WebGPU. The simulation keeps its own clock; `exitXR` (or `exit()`) puts the
 * view's camera, size and render loop back as they were.
 */
export async function enterXR(view: FlowView, options: XROptions = {}): Promise<FlowXR> {
  if (!view || typeof view !== 'object' || !(view as Partial<FlowView>).scene || !(view as Partial<FlowView>).renderer)
    throw new TypeError(`enterXR: view must be a FlowView, got ${view === null ? 'null' : typeof view}`);
  if ((options as XROptions | null) == null) options = {};
  if (typeof options !== 'object' || Array.isArray(options)) throw new TypeError(`enterXR: options must be an object, got ${typeof options}`);
  const I = internals(view);
  if (I.disposed) throw new Error('enterXR: the view has been disposed; make a new FlowView');
  if (active.has(view)) throw new Error('enterXR: this view is already in an XR session (call exitXR(view) first)');
  // A second press while the first is still starting: the device would refuse it with a misleading reason.
  if (starting.has(view)) throw new Error('enterXR: this view is already starting an XR session');
  warnUnknownKeys((m) => console.warn(`openflow3d: ${m}`), 'enterXR', options, KEYS);
  const strings = resolveXRStrings(options.strings);
  const mode = options.mode ?? 'vr';
  if (mode !== 'vr' && mode !== 'ar') throw new RangeError(`enterXR: mode must be 'vr' or 'ar', got ${JSON.stringify(mode)}`);
  const scale = options.scale ?? (mode === 'ar' ? 'table' : 'life');
  if (scale !== 'life' && scale !== 'table') throw new RangeError(`enterXR: scale must be 'life' or 'table', got ${JSON.stringify(scale)}`);
  if (mode === 'ar' && scale !== 'table') throw new RangeError("enterXR: in AR the site is always on a table: leave scale out or use 'table'");
  const reduced = view.reducedMotion;
  const ride = options.ride ?? {};
  if (typeof ride !== 'object' || Array.isArray(ride)) throw new TypeError(`enterXR: ride must be an object (motion, stepDistance, turns), got ${typeof ride}`);
  warnUnknownKeys((m) => console.warn(`openflow3d: ${m}`), 'enterXR ride', ride, RIDE_KEYS);
  let motion = ride.motion ?? 'steps';
  if (motion !== 'steps' && motion !== 'smooth') throw new RangeError(`enterXR: ride.motion must be 'steps' or 'smooth', got ${JSON.stringify(motion)}`);
  let turns = bool('ride.turns', ride.turns, false);
  let smooth = bool('smoothMove', options.smoothMove, false);
  if (reduced && (smooth || motion === 'smooth' || turns)) {
    console.warn('openflow3d enterXR: the view asks for reduced motion, so smooth movement, smooth riding and turning with the rider are off');
    smooth = false;
    motion = 'steps';
    turns = false;
  }
  const cfg: Config = {
    mode,
    scale,
    tableSize: num('tableSize', options.tableSize, 0.2, 10, mode === 'ar' ? 0.8 : 1.2),
    snap: (num('snapAngle', options.snapAngle, 5, 180, 30) * Math.PI) / 180,
    fade: num('fade', options.fade, 0, 2, reduced ? 0 : 0.2),
    smooth,
    motion,
    stepDistance: num('ride.stepDistance', ride.stepDistance, 0.5, 50, 3),
    turns,
    menu: bool('menu', options.menu, true),
    strings,
  };

  const renderer = view.renderer as WebGLRenderer & { isWebGPURenderer?: boolean };
  if (renderer.isWebGPURenderer || (view as { backend?: string }).backend === 'webgpu' || !renderer.xr || typeof renderer.xr.setSession !== 'function') {
    view.announce(strings.webgpu);
    throw new Error(`enterXR: ${strings.webgpu}`);
  }
  const sys = system(options.xr);
  if (!sys) {
    const why = missing(strings);
    view.announce(why);
    throw new Error(`enterXR: ${why}`);
  }
  // No support check first: a browser starts a session only close to the button press.
  const kind = mode === 'vr' ? 'immersive-vr' : 'immersive-ar';
  let session: XRSession;
  starting.add(view);
  try {
    session = await sys.requestSession(kind, { optionalFeatures: ['local-floor', 'hand-tracking', ...(mode === 'ar' ? ['hit-test'] : [])] });
  } catch (e) {
    starting.delete(view);
    const why = (e as { name?: string })?.name === 'SecurityError' ? `${strings.noMode(mode)} (${(e as Error).message || 'it must be started from a button press'})` : strings.noMode(mode);
    view.announce(why);
    throw new Error(`enterXR: ${why}`, { cause: e });
  }
  starting.delete(view);
  if (I.disposed) {
    await session.end().catch(() => {});
    throw new Error('enterXR: the view was disposed while the session was starting');
  }
  const xr = new XRWalkthrough(view, I, session, cfg);
  active.set(view, xr);
  try {
    await xr.start();
  } catch (e) {
    await xr.exit().catch(() => {});
    throw e;
  }
  return xr;
}

interface Config {
  mode: 'vr' | 'ar';
  scale: 'life' | 'table';
  tableSize: number;
  snap: number;
  fade: number;
  smooth: boolean;
  motion: RideMotion;
  stepDistance: number;
  turns: boolean;
  menu: boolean;
  strings: XRStrings;
}

/** What `exit` puts back. */
interface Saved {
  mode: ViewMode;
  playing: boolean;
  renderStep: ViewInternals['renderStep'];
  xrEnabled: boolean;
  camera: { position: Vector3; quaternion: Quaternion; up: Vector3; fov: number; zoom: number; near: number; far: number; aspect: number };
  target: Vector3;
  plan: { position: Vector3; zoom: number; left: number; right: number; top: number; bottom: number };
  walker: { x: number; y: number; z: number; yaw: number; pitch: number } | null;
  scene: { position: Vector3; quaternion: Quaternion; scale: Vector3; background: Scene['background']; fog: Scene['fog'] };
  shown: [Object3D, boolean][];
  dispose: PropertyDescriptor | undefined;
}

/** One controller (or hand) and what it is pointing at. */
type RaySpace = ReturnType<WebGLRenderer['xr']['getController']>;

interface Pointer {
  group: RaySpace;
  ray: Line;
  source: XRInputSource | null;
  snap: SnapTurn;
  onSelect: () => void;
  onSqueeze: () => void;
  onConnect: (e: { data: XRInputSource }) => void;
  onDisconnect: () => void;
}

/**
 * A FlowView in a WebXR session (from `enterXR`). The view's camera, size and
 * render loop come back as they were on `exit()`; disposing the view ends the
 * session.
 */
export interface FlowXR {
  /** The view in the session. */
  readonly view: FlowView;
  /** The WebXR session. */
  readonly session: XRSession;
  /** 'vr' or 'ar'. */
  readonly mode: 'vr' | 'ar';
  /** Resolves when the session has ended and the view is back as it was. */
  readonly ended: Promise<void>;
  /** 'life' (standing in the site) or 'table' (the site as a model on a table). */
  readonly scale: 'life' | 'table';
  /** True while the simulation plays in XR (the view's own loop waits until the session ends). */
  readonly playing: boolean;
  /** Simulated seconds per real second: the view's own speed. */
  speed: number;
  /** Where the tracked space sits in the site (a copy). */
  readonly rig: XRRig;
  /** The site's place on the table, or null at life size (a copy). */
  readonly placement: TablePlacement | null;
  readonly menuOpen: boolean;
  /** The menu's text: title, status, then each button ("[Play]", or "(Ride along)" when it does nothing now). */
  readonly menuText: readonly string[];
  /** What the inspector panel shows (the selected load's or rider's description, or the equipment's), or null. */
  readonly inspectorText: string | null;
  /** True while riding along with the selected load, person or vehicle. */
  readonly ridingAlong: boolean;
  play(): void;
  pause(): void;
  /** Show or hide the menu; shown, it comes up in front of you. */
  showMenu(open: boolean): void;
  /** Switch between life size and the table model (VR only). */
  setScale(scale: 'life' | 'table'): void;
  /** Snap turn: −1 left, 1 right, by `snapAngle` (life size only). */
  turn(direction: -1 | 1): void;
  /** Teleport to the free floor spot nearest (x, z), with the comfort fade (life size only); false when there is none within a metre. */
  teleport(to: { x: number; z: number }): boolean;
  /** Ride along with the selected load, person or vehicle (true), or stop (false); false when there is nothing to ride. */
  ride(on: boolean): boolean;
  /**
   * Put your eyes at a point of the site (metres, `y` up, off the floor too),
   * facing `heading` (radians from +x toward +z), with the comfort fade: for
   * example a camera's place (openflow3d/cameras `stepIntoCamera`). Life size
   * only; returns false at table scale or after the session ended.
   */
  standAt(at: { x: number; y: number; z: number; heading: number }): boolean;
  /** Press a menu button, as pointing at it and pulling the trigger does; false when it does nothing now. */
  press(action: XRMenuAction): boolean;
  /** End the session; resolves once the view's camera, size and render loop are back as they were. */
  exit(): Promise<void>;
}

/** The session behind `FlowXR`. */
class XRWalkthrough implements FlowXR {
  /** 'vr' or 'ar'. */
  readonly mode: 'vr' | 'ar';
  /** Resolves when the session has ended and the view is back as it was. */
  readonly ended: Promise<void>;
  private endedResolve!: () => void;
  private done = false;
  private started = false;
  private saved: Saved | null = null;
  private readonly clock = new XRClock();
  private readonly fade: ComfortFade;
  private rigValue: XRRig = { x: 0, y: 0, z: 0, yaw: 0 };
  /** Height of the tracked space's floor below its origin: 0 for 'local-floor', the eye height for 'local'. */
  private lift = 0;
  private base: XRReferenceSpace | null = null;
  private scaleValue: 'life' | 'table';
  private lifeRig: XRRig | null = null;
  private table: TablePlacement | null = null;
  private placed = false;
  private head: XRVec = { x: 0, y: 1.6, z: 0 };
  private headForward = { x: 0, z: -1 };
  private now = 0;
  private inFrame = false;
  private readonly bounds = new Box3();
  private readonly raycaster = new Raycaster();
  private readonly ui = new Group();
  private readonly rigSpace = new Group();
  private readonly anchor = new Group();
  private readonly menu: TextPanel;
  private readonly info: TextPanel;
  private menuShown: boolean;
  private readonly reticle: Mesh<RingGeometry, MeshBasicMaterial>;
  private readonly blackout: Mesh<SphereGeometry, MeshBasicMaterial>;
  private readonly plate: Mesh<BoxGeometry, MeshStandardMaterial>;
  private readonly pointers: Pointer[] = [];
  private hitSource: XRHitTestSource | null = null;
  private hitPoint: XRVec | null = null;
  private riding = false;
  private rideKey: string | null = null;
  private rideLast: { x: number; y: number; z: number; heading: number } | null = null;
  private hiddenBody: Object3D | null = null;
  private infoAt = -1;
  private readonly scratch = newPose();
  // three's own 'end' handler (it gives the canvas its size back) runs first.
  private readonly onEnd = () => queueMicrotask(() => this.finish());

  constructor(
    readonly view: FlowView,
    private readonly I: ViewInternals,
    /** The WebXR session. */
    readonly session: XRSession,
    private readonly cfg: Config,
  ) {
    this.mode = cfg.mode;
    this.scaleValue = cfg.scale;
    this.menuShown = cfg.menu;
    this.fade = new ComfortFade(cfg.fade);
    this.ended = new Promise((r) => (this.endedResolve = r));
    this.menu = new TextPanel(0.36, 0.3);
    this.info = new TextPanel(0.36, 0.16);
    this.reticle = new Mesh(new RingGeometry(0.16, 0.22, 32).rotateX(-Math.PI / 2), new MeshBasicMaterial({ color: 0x3ad27a, transparent: true, opacity: 0.9, depthTest: false }));
    this.reticle.renderOrder = 900;
    this.blackout = new Mesh(new SphereGeometry(0.4, 16, 12), new MeshBasicMaterial({ color: 0x000000, side: BackSide, transparent: true, opacity: 0, depthTest: false }));
    this.blackout.renderOrder = 2000;
    this.plate = new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial({ color: 0x8a939c, roughness: 0.9 }));
  }

  // ------------------------------------------------------------ public

  /** 'life' (standing in the site) or 'table' (the site as a model on a table). */
  get scale(): 'life' | 'table' {
    return this.scaleValue;
  }

  /** True while the simulation plays in XR. */
  get playing(): boolean {
    return this.clock.playing;
  }

  /** Simulated seconds per real second (the view's own speed). */
  get speed(): number {
    return this.view.speed;
  }

  set speed(v: number) {
    this.view.speed = v;
  }

  /** Where the tracked space sits in the site (`XRRig`): a copy. */
  get rig(): XRRig {
    return { ...this.rigValue };
  }

  /** The site's place on the table, or null at life size: a copy. */
  get placement(): TablePlacement | null {
    return this.scaleValue === 'table' && this.table ? { ...this.table, position: { ...this.table.position } } : null;
  }

  /** True while the menu is shown. */
  get menuOpen(): boolean {
    return this.menuShown;
  }

  /** The menu's text: title, status, then each button ("[Play]", or "(Ride along)" when it does nothing now). */
  get menuText(): readonly string[] {
    this.drawMenu();
    return this.menu.lines;
  }

  /** What the inspector panel shows (the selected load's or rider's description, or the equipment's), or null. */
  get inspectorText(): string | null {
    return this.describePicked();
  }

  /** True while riding along with the selected load, person or vehicle. */
  get ridingAlong(): boolean {
    return this.riding;
  }

  play(): void {
    if (this.clock.playing || this.done) return;
    this.clock.playing = true;
    this.clock.start(this.now, this.view.time);
    this.view.announce(this.view.strings.playing);
  }

  pause(): void {
    if (!this.clock.playing) return;
    this.clock.playing = false;
    this.view.announce(this.view.strings.paused);
  }

  /** Show or hide the menu; shown, it comes up in front of you. */
  showMenu(open: boolean): void {
    this.menuShown = !!open;
    if (open) this.placeAnchor();
  }

  /** Switch between life size and the table model (VR only). */
  setScale(scale: 'life' | 'table'): void {
    if (scale !== 'life' && scale !== 'table') throw new RangeError(`FlowXR.setScale: scale must be 'life' or 'table', got ${JSON.stringify(scale)}`);
    if (this.mode === 'ar' && scale === 'life') throw new RangeError('FlowXR.setScale: in AR the site stays on the table');
    if (scale === this.scaleValue || this.done) return;
    this.cut(() => {
      if (this.riding) this.stopRide(false);
      if (scale === 'table') {
        this.lifeRig = { ...this.rigValue };
        this.scaleValue = 'table';
        this.placeTable();
      } else {
        this.scaleValue = 'life';
        this.applyTable();
        if (this.lifeRig) this.setRig(this.lifeRig);
        else this.placeLife();
      }
      this.placeAnchor();
    });
  }

  /** Snap turn: −1 left, 1 right, by `snapAngle` (life size only). */
  turn(direction: -1 | 1): void {
    if (direction !== -1 && direction !== 1) throw new RangeError(`FlowXR.turn: direction must be -1 (left) or 1 (right), got ${JSON.stringify(direction)}`);
    if (this.scaleValue !== 'life' || this.done) return;
    // A snap turn is a cut, never a smooth turn.
    this.setRig(turnRig(this.rigValue, this.head, -direction * this.cfg.snap));
    this.placeAnchor();
  }

  /**
   * Teleport to the free floor spot nearest (x, z) (within a metre; equipment
   * is in the way otherwise), with the comfort fade. Life size only. Returns
   * false (and stays) when there is no free spot there.
   */
  teleport(to: { x: number; z: number }): boolean {
    if (!(Number.isFinite(to?.x) && Number.isFinite(to?.z))) throw new RangeError(`FlowXR.teleport: to must be { x, z } with finite numbers, got ${JSON.stringify(to)}`);
    if (this.scaleValue !== 'life' || this.done) return false;
    const spot = this.freeSpot(to.x, to.z, 1);
    if (!spot) return false;
    if (this.riding) this.stopRide(false);
    this.cut(() => {
      this.setRig(teleportRig(this.rigValue, this.head, spot, 0, this.lift));
      this.placeAnchor();
    });
    return true;
  }

  standAt(at: { x: number; y: number; z: number; heading: number }): boolean {
    if (!at || ![at.x, at.y, at.z, at.heading].every((v) => Number.isFinite(v))) throw new RangeError(`FlowXR.standAt: at must be { x, y, z, heading } with finite numbers, got ${JSON.stringify(at)}`);
    if (this.scaleValue !== 'life' || this.done) return false;
    if (this.riding) this.stopRide(false);
    this.cut(() => {
      const r = faceRig(this.rigValue, this.head, this.headForward, at.heading);
      const h = rigToScene({ ...r, x: 0, y: 0, z: 0 }, this.head);
      this.setRig({ x: at.x - h.x, y: at.y - this.head.y, z: at.z - h.z, yaw: r.yaw });
      this.placeAnchor();
    });
    return true;
  }

  /**
   * Ride along with the selected load, person or vehicle (true), or stop
   * (false). Life size only; returns false when there is nothing to ride.
   */
  ride(on: boolean): boolean {
    if (this.done) return false;
    if (!on) {
      if (this.riding) this.stopRide(true);
      return true;
    }
    if (this.scaleValue !== 'life' || !this.rideKeyNow()) return false;
    this.riding = true;
    this.rideKey = this.rideKeyNow();
    this.rideLast = null;
    this.hideRiderBody(true);
    return true;
  }

  /** Press a menu button (as pointing at it and pulling the trigger does). Returns false when the button does nothing now. */
  press(action: XRMenuAction): boolean {
    if (typeof action !== 'string' || !Object.hasOwn(MENU_ACTIONS, action)) throw new RangeError(`FlowXR.press: no menu button "${String(action)}"`);
    const b = menuButtons(this.menuState()).find((x) => x.action === action);
    // A real action not on the menu now (Play while playing, Life size at life size): it does nothing.
    if (!b?.enabled || this.done) return false;
    const t = this.view.strings;
    switch (action) {
      case 'play':
        this.play();
        break;
      case 'pause':
        this.pause();
        break;
      case 'slower':
      case 'faster':
        this.view.speed = nextSpeed(this.view.speed, action === 'faster' ? 1 : -1);
        this.view.announce(t.speed(this.view.speed));
        break;
      case 'turnLeft':
        this.turn(-1);
        break;
      case 'turnRight':
        this.turn(1);
        break;
      case 'tabletop':
        this.setScale('table');
        break;
      case 'lifeSize':
        this.setScale('life');
        break;
      case 'ride':
        this.ride(true);
        break;
      case 'stopRide':
        this.ride(false);
        break;
      case 'exit':
        void this.exit();
        break;
    }
    this.drawMenu();
    return true;
  }

  /** End the session. Resolves once the view's camera, size and render loop are back as they were. */
  async exit(): Promise<void> {
    if (this.done) return this.ended;
    try {
      await this.session.end();
    } catch {
      // Already ended, or never fully started: put the view back anyway.
    }
    this.finish();
    return this.ended;
  }

  // ------------------------------------------------------------ start and end

  /** Set the renderer and the scene up for the session. */
  async start(): Promise<void> {
    const view = this.view;
    const renderer = view.renderer;
    const cam = view.perspective;
    this.saved = {
      mode: view.view,
      playing: view.playing,
      renderStep: this.I.renderStep,
      xrEnabled: renderer.xr.enabled,
      camera: { position: cam.position.clone(), quaternion: cam.quaternion.clone(), up: cam.up.clone(), fov: cam.fov, zoom: cam.zoom, near: cam.near, far: cam.far, aspect: cam.aspect },
      target: view.controls.target.clone(),
      plan: { position: view.plan.position.clone(), zoom: view.plan.zoom, left: view.plan.left, right: view.plan.right, top: view.plan.top, bottom: view.plan.bottom },
      walker: view.view === 'walk' ? { x: view.walker.x, y: view.walker.y, z: view.walker.z, yaw: view.walker.yaw, pitch: view.walker.pitch } : null,
      scene: { position: view.scene.position.clone(), quaternion: view.scene.quaternion.clone(), scale: view.scene.scale.clone(), background: view.scene.background, fog: view.scene.fog },
      shown: view.scene.children.filter((c) => c.name === 'floor' || c.name === 'grid').map((c) => [c, c.visible]),
      dispose: Object.getOwnPropertyDescriptor(view, 'dispose'),
    };
    // Disposing the view ends the session first.
    const dispose = view.dispose;
    Object.defineProperty(view, 'dispose', {
      configurable: true,
      writable: true,
      value: () => {
        this.finish(true);
        this.session.end().catch(() => {});
        dispose.call(view);
      },
    });
    this.session.addEventListener('end', this.onEnd);
    this.clock.playing = this.saved.playing;
    view.pause();
    if (this.saved.mode !== 'orbit') view.setView('orbit');
    // Draw only inside XR frames: a selection or a resize between frames must not draw to the headset's framebuffer.
    view.renderWith((r, s, c) => {
      if (this.inFrame) r.render(s, c);
    });
    this.bounds.setFromObject(view.equipment);
    if (this.bounds.isEmpty()) this.bounds.set(new Vector3(-5, 0, -5), new Vector3(5, 2, 5));

    // A floor-level space where the device has one; else one at the head, lifted to eye height.
    let type: 'local-floor' | 'local' = 'local-floor';
    try {
      await this.session.requestReferenceSpace('local-floor');
    } catch {
      type = 'local';
      this.lift = view.walker.opts.eyeHeight;
    }
    if (this.done) return;
    renderer.xr.enabled = true;
    renderer.xr.setReferenceSpaceType(type);
    await renderer.xr.setSession(this.session);
    if (this.done) return;
    this.base = renderer.xr.getReferenceSpace();
    if (this.mode === 'ar') this.startHitTest();
    if (this.mode === 'ar') {
      view.scene.background = null;
      view.scene.fog = null;
    }
    this.buildUI();
    this.setRig({ x: 0, y: this.lift, z: 0, yaw: 0 });
    renderer.setAnimationLoop((time: number, frame?: XRFrame) => this.onFrame(time, frame));
    this.started = true;
    view.announce(this.cfg.strings.entered(this.mode));
  }

  /** Put everything back (once): the session ended, `exit` was called, or the view is being disposed. */
  private finish(disposing = false): void {
    if (this.done) return;
    this.done = true;
    const view = this.view;
    const saved = this.saved;
    this.session.removeEventListener('end', this.onEnd);
    active.delete(view);
    if (!saved) {
      this.endedResolve();
      return;
    }
    const renderer = view.renderer;
    renderer.setAnimationLoop(null);
    this.hitSource?.cancel();
    this.hitSource = null;
    this.hideRiderBody(false);
    for (const p of this.pointers) {
      p.group.removeEventListener('select', p.onSelect as never);
      p.group.removeEventListener('squeeze', p.onSqueeze as never);
      p.group.removeEventListener('connected', p.onConnect as never);
      p.group.removeEventListener('disconnected', p.onDisconnect as never);
      p.group.remove(p.ray);
      p.ray.geometry.dispose();
      (p.ray.material as LineBasicMaterial).dispose();
    }
    this.ui.removeFromParent();
    this.plate.removeFromParent();
    this.menu.dispose();
    this.info.dispose();
    for (const m of [this.reticle, this.blackout, this.plate]) {
      m.geometry.dispose();
      m.material.dispose();
    }
    const scene = view.scene;
    scene.position.copy(saved.scene.position);
    scene.quaternion.copy(saved.scene.quaternion);
    scene.scale.copy(saved.scene.scale);
    scene.background = saved.scene.background;
    scene.fog = saved.scene.fog;
    for (const [o, v] of saved.shown) o.visible = v;
    renderer.xr.setReferenceSpace(null as unknown as XRReferenceSpace);
    renderer.xr.enabled = saved.xrEnabled;
    if (saved.dispose) Object.defineProperty(view, 'dispose', saved.dispose);
    else delete (view as { dispose?: unknown }).dispose;
    if (!disposing && !this.I.disposed) {
      view.renderWith(saved.renderStep);
      // Back to the view it was in; then the cameras (and the walker) exactly where they were, which setView moves.
      view.controls.target.copy(saved.target);
      if (view.view !== saved.mode) view.setView(saved.mode);
      if (saved.walker) Object.assign(view.walker, saved.walker);
      const cam = view.perspective;
      const c = saved.camera;
      cam.position.copy(c.position);
      cam.quaternion.copy(c.quaternion);
      cam.up.copy(c.up);
      Object.assign(cam, { fov: c.fov, zoom: c.zoom, near: c.near, far: c.far, aspect: c.aspect });
      cam.updateProjectionMatrix();
      cam.updateMatrixWorld(true);
      const plan = view.plan;
      plan.position.copy(saved.plan.position);
      Object.assign(plan, { zoom: saved.plan.zoom, left: saved.plan.left, right: saved.plan.right, top: saved.plan.top, bottom: saved.plan.bottom });
      plan.updateProjectionMatrix();
      plan.updateMatrixWorld(true);
      view.controls.target.copy(saved.target);
      view.resize();
      if (this.clock.playing) view.play();
      view.announce(this.cfg.strings.left);
    }
    this.endedResolve();
  }

  // ------------------------------------------------------------ scene parts

  private buildUI(): void {
    const view = this.view;
    const ui = this.ui;
    ui.name = 'openflow3d-xr';
    ui.matrixAutoUpdate = false;
    ui.add(this.rigSpace, this.blackout, this.reticle);
    this.rigSpace.matrixAutoUpdate = false;
    this.rigSpace.add(this.anchor);
    this.anchor.add(this.menu.mesh, this.info.mesh);
    this.info.mesh.position.set(0, 0.25, 0);
    this.reticle.visible = false;
    this.blackout.visible = false;
    view.scene.add(ui);
    // The table under the model: the layout's footprint and a margin, in site metres.
    const size = this.bounds.getSize(new Vector3());
    const centre = this.bounds.getCenter(new Vector3());
    this.plate.scale.set(size.x + 2, 0.2, size.z + 2);
    this.plate.position.set(centre.x, -0.1, centre.z);
    this.plate.visible = false;
    view.scene.add(this.plate);
    for (let i = 0; i < 2; i++) {
      const group = view.renderer.xr.getController(i);
      const geo = new BufferGeometry();
      geo.setAttribute('position', new Float32BufferAttribute([0, 0, 0, 0, 0, -1], 3));
      const ray = new Line(geo, new LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.7 }));
      ray.visible = false;
      group.add(ray);
      ui.add(group);
      const p: Pointer = {
        group,
        ray,
        source: null,
        snap: new SnapTurn(),
        onSelect: () => this.onSelect(p),
        onSqueeze: () => this.showMenu(!this.menuShown),
        onConnect: (e) => {
          p.source = e.data;
          ray.visible = true;
        },
        onDisconnect: () => {
          p.source = null;
          ray.visible = false;
        },
      };
      group.addEventListener('select', p.onSelect as never);
      group.addEventListener('squeeze', p.onSqueeze as never);
      group.addEventListener('connected', p.onConnect as never);
      group.addEventListener('disconnected', p.onDisconnect as never);
      this.pointers.push(p);
    }
    this.applyTable();
  }

  private startHitTest(): void {
    const s = this.session as XRSession & { requestHitTestSource?: (o: { space: XRSpace }) => Promise<XRHitTestSource> | undefined };
    if (typeof s.requestHitTestSource !== 'function') return;
    s.requestReferenceSpace('viewer')
      .then((space) => s.requestHitTestSource!({ space }))
      .then((src) => {
        if (this.done) src?.cancel();
        else this.hitSource = src ?? null;
      })
      .catch(() => {
        // No hit testing here: the table stays in front of the viewer.
      });
  }

  /** Move the tracked space: the reference space WebXR draws from, and the group the menu hangs in. */
  private setRig(r: XRRig): void {
    this.rigValue = r;
    if (this.base) {
      const o = rigOffset(r);
      const Rigid = (globalThis as { XRRigidTransform?: new (p: object, q: object) => XRRigidTransform }).XRRigidTransform;
      if (!Rigid) throw new Error('enterXR: this browser has no XRRigidTransform (WebXR is incomplete here)');
      this.view.renderer.xr.setReferenceSpace(this.base.getOffsetReferenceSpace(new Rigid(o.position, o.orientation)));
    }
    this.rigSpace.matrix.compose(new Vector3(r.x, r.y, r.z), new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), r.yaw), new Vector3(1, 1, 1));
    this.rigSpace.matrixWorldNeedsUpdate = true;
  }

  /** The scene's transform for the table (or none at life size), and the UI's inverse of it. */
  private applyTable(): void {
    const scene = this.view.scene;
    const t = this.scaleValue === 'table' ? this.table : null;
    if (t) {
      scene.position.set(t.position.x, t.position.y, t.position.z);
      scene.quaternion.setFromAxisAngle(new Vector3(0, 1, 0), t.yaw);
      scene.scale.setScalar(t.scale);
    } else if (this.saved) {
      scene.position.copy(this.saved.scene.position);
      scene.quaternion.copy(this.saved.scene.quaternion);
      scene.scale.copy(this.saved.scene.scale);
    }
    scene.updateMatrix();
    this.ui.matrix.copy(scene.matrix).invert();
    this.ui.matrixWorldNeedsUpdate = true;
    // The site's own floor would cover the room round the table: the table plate stands in for it.
    for (const [o, v] of this.saved?.shown ?? []) o.visible = t ? false : v;
    this.plate.visible = !!t;
    this.reticle.visible = false;
  }

  /** Put the site on the table in front of the viewer (or at `at`). */
  private placeTable(at?: XRVec): void {
    const headScene = rigToScene(this.rigValue, this.head);
    const f = this.forwardScene();
    const front = tableInFront(headScene, f);
    // AR on a 'local' space: no floor is known (the rig stays at the head's start), so no clamp above it either.
    if (this.mode === 'ar' && this.lift > 0) front.at.y = headScene.y - TABLE_BELOW_EYES;
    this.table = tabletopFit(this.bounds, at ?? front.at, this.cfg.tableSize, front.yaw);
    this.applyTable();
  }

  /** Stand where the 3D view was looking, facing the way it looked. */
  private placeLife(): void {
    const target = this.saved?.target ?? new Vector3();
    const from = this.saved?.camera.position ?? new Vector3(target.x - 1, 0, target.z);
    const spot = this.freeSpot(target.x, target.z, REACH) ?? { x: target.x, z: target.z };
    let r = faceRig(this.rigValue, this.head, this.headForward, Math.atan2(target.z - from.z, target.x - from.x));
    r = teleportRig(r, this.head, spot, 0, this.lift);
    this.setRig(r);
  }

  /** The menu and the inspector come up in front of the head, a little below the eyes. */
  private placeAnchor(): void {
    const f = this.headForward;
    const len = Math.hypot(f.x, f.z) || 1;
    const x = this.head.x + (f.x / len) * 0.65;
    const z = this.head.z + (f.z / len) * 0.65;
    this.anchor.position.set(x, this.head.y - 0.28, z);
    this.anchor.rotation.set(0, Math.atan2(this.head.x - x, this.head.z - z), 0);
  }

  /** A comfort cut (fade, move, fade back), or the move at once. */
  private cut(action: () => void): void {
    if (!this.started) action();
    else this.fade.begin(this.now / 1000, action);
  }

  // ------------------------------------------------------------ frame

  private onFrame(time: number, frame?: XRFrame): void {
    if (this.done || this.I.disposed) return;
    this.now = time;
    const view = this.view;
    if (frame && this.base) {
      const pose = frame.getViewerPose(this.base);
      if (pose) {
        const p = pose.transform.position;
        this.head = { x: p.x, y: p.y, z: p.z };
        const f = forwardOf(pose.transform.orientation);
        if (Math.hypot(f.x, f.z) > 1e-3) this.headForward = f;
      }
    }
    if (!this.placed) {
      this.placed = true;
      if (this.mode === 'ar') this.setRig({ x: 0, y: 0, z: 0, yaw: 0 });
      if (this.scaleValue === 'table') {
        if (this.mode === 'vr') this.placeLife();
        this.lifeRig = { ...this.rigValue };
        this.placeTable();
      } else this.placeLife();
      if (this.menuShown) this.placeAnchor();
      this.clock.start(time, view.time);
    }
    // play() on the view (its keyboard, a page button) plays in XR instead of starting the view's own loop.
    if (view.playing) {
      view.pause();
      this.play();
    }
    this.readSticks(this.lastTime < 0 ? 0 : Math.min(0.1, Math.max(0, (time - this.lastTime) / 1000)));
    this.lastTime = time;
    if (this.riding) this.followRide();
    const black = this.fade.update(time / 1000);
    this.blackout.visible = black > 0;
    this.blackout.material.opacity = black;
    const hs = rigToScene(this.rigValue, this.head);
    this.blackout.position.set(hs.x, hs.y, hs.z);
    this.updateHitTest(frame);
    this.updatePointers();
    this.menu.mesh.visible = this.menuShown;
    if (this.menuShown) this.drawMenu();
    if (time - this.infoAt > 250 || this.infoAt < 0) {
      this.infoAt = time;
      const text = this.describePicked();
      this.info.mesh.visible = text !== null;
      if (text !== null) this.info.drawText(text, this.cfg.strings.hint);
    }
    // The simulation's clock, as the view's own loop runs it; seek() draws the frame (paused, the view draws on seek).
    const sim = view.sim;
    // A seek from the page since the last frame (back on a Timeline, or ahead): count on from there.
    if (this.shownTime >= 0 && Math.abs(view.time - this.shownTime) > sim.dt / 2) this.clock.start(time, view.time);
    const t = this.clock.target(time, sim, view.speed, this.I.maxStepsPerFrame);
    this.inFrame = true;
    try {
      view.seek(t);
    } finally {
      this.inFrame = false;
    }
    this.clock.settle(view.sim);
    this.shownTime = view.time;
  }

  private lastTime = -1;
  /** The simulation time the last XR frame showed (-1 before the first). */
  private shownTime = -1;

  /** Thumbsticks: snap turns, and smooth movement when it is on; `dt` real seconds since the last frame. */
  private readSticks(dt: number): void {
    for (const p of this.pointers) {
      const pad = p.source?.gamepad;
      if (!pad) continue;
      const ax = pad.axes.length >= 4 ? 2 : 0;
      const sx = pad.axes[ax] ?? 0;
      const sy = pad.axes[ax + 1] ?? 0;
      const turn = p.snap.update(sx);
      if (turn) this.turn(turn);
      if (this.cfg.smooth && p.source?.handedness === 'left' && Math.abs(sy) > 0.2 && this.scaleValue === 'life' && !this.riding) {
        const f = this.forwardScene();
        const len = Math.hypot(f.x, f.z) || 1;
        const step = -sy * SMOOTH_PACE * dt;
        const hs = rigToScene(this.rigValue, this.head);
        const nx = hs.x + (f.x / len) * step;
        const nz = hs.z + (f.z / len) * step;
        if (this.freeSpot(nx, nz, 0)) this.setRig({ ...this.rigValue, x: this.rigValue.x + nx - hs.x, z: this.rigValue.z + nz - hs.z });
      }
    }
  }

  /** The head's forward direction in the scene. */
  private forwardScene(): { x: number; z: number } {
    const a = rigToScene(this.rigValue, { x: 0, y: 0, z: 0 });
    const b = rigToScene(this.rigValue, { x: this.headForward.x, y: 0, z: this.headForward.z });
    return { x: b.x - a.x, z: b.z - a.z };
  }

  /** A free floor spot within `reach` of (x, z), or null (the walk view's collision world). */
  private freeSpot(x: number, z: number, reach: number): { x: number; z: number } | null {
    try {
      const w = this.view.walker;
      return reach > 0 ? w.nearestFree(x, z, reach, 0) : w.free(x, z, 0) ? { x, z } : null;
    } catch {
      return { x, z };
    }
  }

  private updateHitTest(frame?: XRFrame): void {
    this.hitPoint = null;
    if (!this.hitSource || !frame || !this.base) return;
    const hit = frame.getHitTestResults(this.hitSource)[0]?.getPose(this.base);
    if (!hit) return;
    const p = hit.transform.position;
    this.hitPoint = { x: p.x, y: p.y, z: p.z };
  }

  /** Each ray's length and the floor reticle, every frame. */
  private updatePointers(): void {
    this.reticle.visible = false;
    for (const p of this.pointers) {
      if (!p.source) continue;
      const hit = this.aim(p, false);
      p.ray.scale.z = hit.distance;
      if (hit.floor) {
        this.reticle.visible = true;
        this.reticle.scale.setScalar(1);
        this.reticle.position.set(hit.floor.x, hit.floor.y + 0.01, hit.floor.z);
        this.reticle.material.color.set(hit.ok ? 0x3ad27a : 0xd84a3a);
      }
    }
    if (this.mode === 'ar' && this.hitPoint && !this.reticle.visible) {
      const s = rigToScene(this.rigValue, this.hitPoint);
      this.reticle.visible = true;
      this.reticle.scale.setScalar(0.4);
      this.reticle.position.set(s.x, s.y + 0.005, s.z);
      this.reticle.material.color.set(0x3ad27a);
    }
  }

  /** What a pointer's ray meets: the menu, something in the site (when `pick`), the floor. */
  private aim(p: Pointer, pick: boolean): { distance: number; button?: number | null; panel?: boolean; site?: () => void; floor?: XRVec; ok?: boolean } {
    p.group.updateWorldMatrix(true, false);
    const rc = this.raycaster;
    rc.setFromXRController(p.group as never);
    rc.camera = this.view.perspective;
    rc.far = Infinity;
    if (this.menuShown) {
      this.anchor.updateWorldMatrix(true, true);
      const m = rc.intersectObject(this.menu.mesh, false)[0];
      if (m?.uv) return { distance: m.distance, button: menuButtonAt(m.uv.x, m.uv.y, menuButtons(this.menuState()).length) };
    }
    if (this.info.mesh.visible) {
      const m = rc.intersectObject(this.info.mesh, false)[0];
      if (m) return { distance: m.distance, panel: true };
    }
    if (pick) {
      const site = this.pickSite();
      if (site) return { distance: 1, site };
    }
    if (this.scaleValue === 'life') {
      const o = rc.ray.origin;
      const d = rc.ray.direction;
      const f = rayFloor(o, d, 0, REACH);
      if (f) return { distance: Math.hypot(f.x - o.x, f.y - o.y, f.z - o.z), floor: f, ok: !!this.freeSpot(f.x, f.z, 0) };
    }
    return { distance: 5 };
  }

  /** What the raycaster meets in the site, as the mouse picks: a load, then a person or vehicle, then equipment. */
  private pickSite(): (() => void) | null {
    const view = this.view;
    const rc = this.raycaster;
    view.scene.updateMatrixWorld();
    const load = view.loads.pick(rc);
    if (load !== null) return () => view.select(load);
    // People and vehicles, by their eye-to-feet line (as the mouse picks them on screen).
    const k = this.scaleValue === 'table' && this.table ? this.table.scale : 1;
    const toScene = (p: XRVec): XRVec => new Vector3(p.x, p.y, p.z).applyMatrix4(view.scene.matrixWorld);
    let best: { id: string; along: number } | null = null;
    for (const [id, { rider, node }] of this.I.riderIndex) {
      let n;
      try {
        n = view.sim.node(node);
      } catch {
        continue;
      }
      const e = rider.eye(n, this.scratch);
      if (!e) continue;
      const hit = raySegment(rc.ray.origin, rc.ray.direction, toScene(e), toScene({ x: e.x, y: 0, z: e.z }));
      if (hit.distance < 0.35 * k + 0.01 && (!best || hit.along < best.along)) best = { id, along: hit.along };
    }
    if (best) {
      const id = best.id;
      return () => view.selectRider(id);
    }
    for (const h of rc.intersectObject(view.equipment, true)) {
      let id = batchHitId(h.object, h.faceIndex, h.instanceId);
      for (let o: Object3D | null = h.object; !id && o; o = o.parent) id = (o.userData.nodeId as string | undefined) ?? null;
      if (id) {
        const node = id;
        return () => {
          view.select(null);
          this.I.setPicked({ kind: 'equipment', id: node, label: node });
          view.announce(view.strings.selected(node));
        };
      }
    }
    return null;
  }

  private onSelect(p: Pointer): void {
    if (this.done || this.fade.busy) return;
    const hit = this.aim(p, true);
    const view = this.view;
    if (hit.button !== undefined) {
      if (hit.button !== null) this.press(menuButtons(this.menuState())[hit.button]!.action);
      return;
    }
    if (hit.panel) return;
    if (hit.site) {
      hit.site();
      this.infoAt = -1;
      if (!this.menuShown) this.placeAnchor();
      const r = view.rider;
      const l = view.selected;
      if (r) view.announce(view.strings.selected(r.label));
      else if (l) view.announce(view.strings.selected(this.I.describe(l, view.sim).replace(/\n/g, ', ')));
      return;
    }
    if (hit.floor) {
      if (hit.ok) this.teleport(hit.floor);
      return;
    }
    if (this.mode === 'ar') {
      // Point at the room and press: the table goes where the reticle is (or in front of you, without hit testing).
      this.cut(() => this.placeTable(this.hitPoint ? rigToScene(this.rigValue, this.hitPoint) : undefined));
      return;
    }
    // Pointing at nothing clears, as a click on nothing does.
    view.select(null);
    this.I.setPicked(null);
    this.infoAt = -1;
  }

  // ------------------------------------------------------------ riding along

  /** What would be ridden now: "rider:<id>" or "load:<id>", or null. */
  private rideKeyNow(): string | null {
    const r = this.view.rider;
    if (r) return `rider:${r.id}`;
    const l = this.view.selected;
    return l ? `load:${l.id}` : null;
  }

  /** Where the eyes go when riding: a rider's own eye; 1.5 m behind a load, at a standing height above it. */
  private rideEye(): { x: number; y: number; z: number; heading: number } | null {
    const view = this.view;
    const r = view.rider;
    if (r) {
      const entry = this.I.riderIndex.get(r.id);
      if (!entry) return null;
      try {
        const e = entry.rider.eye(view.sim.node(entry.node), this.scratch);
        return e ? { x: e.x, y: e.y, z: e.z, heading: e.yaw } : null;
      } catch {
        return null;
      }
    }
    const l = view.selected;
    const p = l ? view.sim.poseOf(l, this.scratch) : null;
    if (!p) return null;
    return { x: p.x - Math.cos(p.yaw) * 1.5, y: Math.max(1.2, p.y + 0.8), z: p.z - Math.sin(p.yaw) * 1.5, heading: p.yaw };
  }

  private followRide(): void {
    const eye = this.rideKeyNow() === this.rideKey ? this.rideEye() : null;
    if (!eye) {
      this.stopRide(true);
      return;
    }
    if (this.fade.busy || !rideDue(this.cfg.motion, this.rideLast, eye, this.cfg.stepDistance, this.cfg.turns)) return;
    const first = this.rideLast === null;
    const move = () => {
      let r = this.rigValue;
      // Face the way the rider goes when getting on.
      if (first) r = faceRig(r, this.head, this.headForward, eye.heading);
      this.setRig(rideRig(r, this.head, eye, first ? null : (this.rideLast?.heading ?? null), this.cfg.turns));
      this.rideLast = eye;
    };
    this.rideLast = this.rideLast ?? eye;
    if (this.cfg.motion === 'smooth' && !first) move();
    else this.cut(move);
  }

  private stopRide(cut: boolean): void {
    this.riding = false;
    this.rideKey = null;
    this.rideLast = null;
    this.hideRiderBody(false);
    // Down to the floor, where you are.
    const down = () => {
      const at = rigToScene(this.rigValue, this.head);
      const spot = this.freeSpot(at.x, at.z, 5) ?? at;
      this.setRig(teleportRig(this.rigValue, this.head, spot, 0, this.lift));
    };
    if (cut) this.cut(down);
    else down();
  }

  /** A ridden person's or vehicle's body would fill the view: out of the XR cameras' layers while riding. */
  private hideRiderBody(hide: boolean): void {
    if (!hide) {
      this.hiddenBody?.traverse((o) => o.layers.set(0));
      this.hiddenBody = null;
      return;
    }
    const r = this.view.rider;
    const body = r ? this.I.riderIndex.get(r.id)?.rider.object : undefined;
    if (!body) return;
    body.traverse((o) => o.layers.set(3));
    this.hiddenBody = body;
  }

  // ------------------------------------------------------------ text

  private menuState() {
    return { playing: this.clock.playing, speed: this.view.speed, scale: this.scaleValue, canRide: this.rideKeyNow() !== null, riding: this.riding, ar: this.mode === 'ar' };
  }

  private drawMenu(): void {
    const s = this.cfg.strings;
    const buttons = menuButtons(this.menuState()).map((b) => ({ label: s.menu[b.action], enabled: b.enabled }));
    this.menu.drawMenu(s.title, s.status(this.clock.playing, this.view.speed, clockText(this.view.time)), buttons);
  }

  private describePicked(): string | null {
    const view = this.view;
    const sim = view.sim;
    const r = view.rider;
    if (r) return r.label;
    const l = view.selected;
    if (l) return this.I.describe(l, sim);
    const p = view.picked;
    if (p?.kind === 'equipment') {
      try {
        return this.I.describeNode(sim.node(p.id), sim) ?? p.label;
      } catch {
        return p.label;
      }
    }
    return null;
  }
}
