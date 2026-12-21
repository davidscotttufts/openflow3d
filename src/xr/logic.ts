// The session logic of openflow3d/xr in plain TypeScript: no three.js, no DOM,
// no WebXR. Moving the viewer (teleport, snap turn, riding along), fitting the
// site onto a table, the comfort fade, the simulation clock in XR, ray maths
// and the in-world menu. src/xr/session.ts wires it to three.js and WebXR.

/** A point or direction in metres. */
export interface XRVec {
  x: number;
  y: number;
  z: number;
}

/**
 * Where the viewer's tracked space sits in the scene: the tracked space is
 * turned by `yaw` radians about the vertical (three.js sense: positive turns
 * left, seen from above) and then moved by (x, y, z). A point `p` of the
 * tracked space is at `yaw`-turned `p` + (x, y, z) in the scene.
 */
export interface XRRig {
  x: number;
  y: number;
  z: number;
  yaw: number;
}

/** A rigid transform as WebXR takes it (`XRRigidTransform`): a position and a unit quaternion. */
export interface RigidTransform {
  position: { x: number; y: number; z: number; w: number };
  orientation: { x: number; y: number; z: number; w: number };
}

const TAU = 2 * Math.PI;

/** An angle in (−π, π]. */
export function wrapAngle(a: number): number {
  a %= TAU;
  if (a > Math.PI) a -= TAU;
  if (a <= -Math.PI) a += TAU;
  return a;
}

/** Turn (x, z) by `yaw` about the vertical, three.js sense (positive: +x towards −z). */
function turn(x: number, z: number, yaw: number): { x: number; z: number } {
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  return { x: c * x + s * z, z: -s * x + c * z };
}

/** A point of the tracked space, in the scene. */
export function rigToScene(rig: XRRig, p: XRVec): XRVec {
  const t = turn(p.x, p.z, rig.yaw);
  return { x: t.x + rig.x, y: p.y + rig.y, z: t.z + rig.z };
}

/** A point of the scene, in the tracked space. */
export function sceneToRig(rig: XRRig, p: XRVec): XRVec {
  const t = turn(p.x - rig.x, p.z - rig.z, -rig.yaw);
  return { x: t.x, y: p.y - rig.y, z: t.z };
}

/**
 * The origin offset to pass to `getOffsetReferenceSpace` for `rig`: WebXR
 * gives poses in the offset space as inverse(offset) × pose, so the offset is
 * the inverse of the rig's transform.
 */
export function rigOffset(rig: XRRig): RigidTransform {
  const back = turn(-rig.x, -rig.z, -rig.yaw);
  const h = -rig.yaw / 2;
  return { position: { x: back.x, y: -rig.y, z: back.z, w: 1 }, orientation: { x: 0, y: Math.sin(h), z: 0, w: Math.cos(h) } };
}

/**
 * The rig that puts the viewer's head (at `head` in the tracked space) above
 * the scene point (x, z), with the feet at `floor`: a teleport. The heading
 * stays as it is. `lift` is the height the tracked space's floor is below its
 * origin (0 for a 'local-floor' space; the eye height for a 'local' one, whose
 * origin is at the head).
 */
export function teleportRig(rig: XRRig, head: XRVec, to: { x: number; z: number }, floor = 0, lift = 0): XRRig {
  const t = turn(head.x, head.z, rig.yaw);
  return { x: to.x - t.x, y: floor + lift, z: to.z - t.z, yaw: rig.yaw };
}

/** The rig turned by `angle` radians (positive: left) about the viewer's head, so the head stays where it is. */
export function turnRig(rig: XRRig, head: XRVec, angle: number): XRRig {
  const at = rigToScene(rig, head);
  const yaw = wrapAngle(rig.yaw + angle);
  const t = turn(head.x, head.z, yaw);
  return { x: at.x - t.x, y: rig.y, z: at.z - t.z, yaw };
}

/**
 * The heading of a viewer looking along `forward` (a direction in the scene),
 * in the simulation's sense: 0 faces +x, π/2 faces +z (as `Walker.yaw` and
 * load poses).
 */
export function headingOf(forward: { x: number; z: number }): number {
  return Math.atan2(forward.z, forward.x);
}

/** The forward direction (−z turned by the quaternion `q`), flattened onto the floor: (x, z), not normalised. */
export function forwardOf(q: { x: number; y: number; z: number; w: number }): { x: number; z: number } {
  // −z through q: −(2(xz + wy), 2(yz − wx), 1 − 2(x² + y²)).
  return { x: -2 * (q.x * q.z + q.w * q.y), z: -(1 - 2 * (q.x * q.x + q.y * q.y)) };
}

/**
 * The rig turned about the head so that a viewer looking along `forward` (in
 * the tracked space) faces the simulation heading `heading` in the scene.
 */
export function faceRig(rig: XRRig, head: XRVec, forward: { x: number; z: number }, heading: number): XRRig {
  // In the scene, the viewer faces headingOf(turned forward); turning the rig by +a turns that heading by −a.
  const f = turn(forward.x, forward.z, rig.yaw);
  if (Math.hypot(f.x, f.z) < 1e-9) return rig;
  return turnRig(rig, head, wrapAngle(headingOf(f) - heading));
}

// ------------------------------------------------------------ rays

/** Where a ray from `origin` along `dir` meets the level y = `floor`, at most `reach` metres away, or null (pointing up or level). */
export function rayFloor(origin: XRVec, dir: XRVec, floor = 0, reach = 50): XRVec | null {
  if (!(dir.y < -1e-6)) return null;
  const t = (floor - origin.y) / dir.y;
  const len = Math.hypot(dir.x, dir.y, dir.z);
  if (t < 0 || t * len > reach) return null;
  return { x: origin.x + dir.x * t, y: floor, z: origin.z + dir.z * t };
}

/**
 * Distance from the segment a–b to a ray from `origin` along the unit `dir`,
 * and how far along the ray the closest point is. For picking a person or a
 * vehicle (eye to feet) with a controller's ray.
 */
export function raySegment(origin: XRVec, dir: XRVec, a: XRVec, b: XRVec): { distance: number; along: number } {
  // Closest points of two lines (the ray clamped to t ≥ 0, the segment to 0..1), by a few clamped projections.
  const sub = (p: XRVec, q: XRVec) => ({ x: p.x - q.x, y: p.y - q.y, z: p.z - q.z });
  const dot = (p: XRVec, q: XRVec) => p.x * q.x + p.y * q.y + p.z * q.z;
  const e = sub(b, a);
  const w = sub(origin, a);
  const ee = dot(e, e);
  const de = dot(dir, e);
  const dd = dot(dir, dir) || 1;
  let s = 0;
  let t = 0;
  const denom = dd * ee - de * de;
  if (ee < 1e-12) {
    t = Math.max(0, -dot(w, dir) / dd);
  } else {
    s = denom > 1e-12 ? Math.min(1, Math.max(0, (dd * dot(w, e) - de * dot(w, dir)) / denom)) : 0;
    t = Math.max(0, (de * s - dot(w, dir)) / dd);
    s = Math.min(1, Math.max(0, (dot(w, e) + t * de) / ee));
  }
  const p = { x: origin.x + dir.x * t, y: origin.y + dir.y * t, z: origin.z + dir.z * t };
  const q = { x: a.x + e.x * s, y: a.y + e.y * s, z: a.z + e.z * s };
  return { distance: Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z), along: t };
}

// ------------------------------------------------------------ table

/** The site on a table: scene point p is drawn at `position` + `yaw`-turned (`scale` × p). */
export interface TablePlacement {
  scale: number;
  position: XRVec;
  yaw: number;
}

/**
 * Fit a site whose equipment spans `bounds` (metres) into a square `size`
 * metres across, its floor centre at `at` (a table top), turned by `yaw`.
 */
export function tabletopFit(bounds: { min: XRVec; max: XRVec }, at: XRVec, size: number, yaw = 0): TablePlacement {
  const span = Math.max(bounds.max.x - bounds.min.x, bounds.max.z - bounds.min.z, 1);
  const scale = size / span;
  const cx = (bounds.min.x + bounds.max.x) / 2;
  const cz = (bounds.min.z + bounds.max.z) / 2;
  const t = turn(cx * scale, cz * scale, yaw);
  return { scale, position: { x: at.x - t.x, y: at.y, z: at.z - t.z }, yaw };
}

/** A point of the site, on the table. */
export function tableToScene(p: TablePlacement, site: XRVec): XRVec {
  const t = turn(site.x * p.scale, site.z * p.scale, p.yaw);
  return { x: t.x + p.position.x, y: site.y * p.scale + p.position.y, z: t.z + p.position.z };
}

/** A point on the table, in the site. */
export function sceneToTable(p: TablePlacement, at: XRVec): XRVec {
  const t = turn(at.x - p.position.x, at.z - p.position.z, -p.yaw);
  return { x: t.x / p.scale, y: (at.y - p.position.y) / p.scale, z: t.z / p.scale };
}

/** Where a table goes when nothing better is known: `ahead` metres in front of the head, `below` metres under the eyes, facing the viewer. */
export function tableInFront(head: XRVec, forward: { x: number; z: number }, ahead = 0.9, below = 0.55): { at: XRVec; yaw: number } {
  const len = Math.hypot(forward.x, forward.z);
  const f = len > 1e-6 ? { x: forward.x / len, z: forward.z / len } : { x: 0, z: -1 };
  // Turned so the site's +z side (the front of an aisle in most layouts) faces the viewer.
  const yaw = Math.atan2(-f.x, -f.z);
  return { at: { x: head.x + f.x * ahead, y: Math.max(0.3, head.y - below), z: head.z + f.z * ahead }, yaw };
}

// ------------------------------------------------------------ snap turn

/**
 * Snap turning from a thumbstick: one turn each time the stick is pushed past
 * `press` to the side, and none again until it comes back inside `release`.
 */
export class SnapTurn {
  private armed = true;

  constructor(
    readonly press = 0.7,
    readonly release = 0.3,
  ) {}

  /** The stick's sideways value (−1 left … 1 right): −1 for a turn to the left, 1 to the right, else 0. */
  update(x: number): -1 | 0 | 1 {
    if (!Number.isFinite(x)) x = 0;
    if (Math.abs(x) < this.release) this.armed = true;
    if (!this.armed || Math.abs(x) < this.press) return 0;
    this.armed = false;
    return x < 0 ? -1 : 1;
  }
}

// ------------------------------------------------------------ comfort fade

/**
 * A comfort cut: fade to black over `duration` seconds, do the move at black,
 * fade back in. With duration 0 (reduced motion) the move happens at once.
 * Times are seconds of real time.
 */
export class ComfortFade {
  private start = -1;
  private action: (() => void) | null = null;

  constructor(public duration: number) {}

  /** True while fading. */
  get busy(): boolean {
    return this.start >= 0;
  }

  /** Start a cut at `now`; `action` runs once, at black. A cut already under way does its move first. */
  begin(now: number, action: () => void): void {
    this.flush();
    if (!(this.duration > 0)) {
      action();
      return;
    }
    this.start = now;
    this.action = action;
  }

  /** Run a waiting move now (the session is ending). */
  flush(): void {
    const a = this.action;
    this.action = null;
    this.start = -1;
    a?.();
  }

  /** The black's opacity at `now` (0 to 1); runs the move when the fade-out is done. */
  update(now: number): number {
    if (this.start < 0) return 0;
    // A hair's allowance, so a frame landing on the half-way time (as floats round) counts as there.
    const k = (now - this.start) / this.duration + 1e-9;
    if (k >= 1 && this.action) {
      const a = this.action;
      this.action = null;
      a();
    }
    if (k >= 2) {
      this.start = -1;
      return 0;
    }
    return k < 1 ? Math.max(0, k) : Math.min(1, 2 - k);
  }
}

// ------------------------------------------------------------ clock

/**
 * The simulation's clock in XR: the same rule as `FlowView`'s own frame loop.
 * Each frame, real time (at most 0.1 s of it) times the speed is added to the
 * wanted time; the simulation catches up by at most `maxSteps` steps a frame,
 * and drops a backlog it can't. The picture at a time is `renderAt(time)`'s.
 */
export class XRClock {
  playing = false;
  private wanted = 0;
  private last = -1;

  /** Start (or keep) counting from `now` (ms, the XR frame time) with the simulation at `simTime`. */
  start(now: number, simTime: number): void {
    this.last = now;
    this.wanted = simTime;
  }

  /** The time to show at XR frame time `now` (ms). */
  target(now: number, sim: { time: number; dt: number }, speed: number, maxSteps: number): number {
    const realDt = this.last < 0 ? 0 : Math.min(0.1, Math.max(0, (now - this.last) / 1000));
    this.last = now;
    if (!this.playing) {
      this.wanted = sim.time;
      return sim.time;
    }
    if (this.wanted < sim.time - sim.dt) this.wanted = sim.time;
    this.wanted += realDt * speed;
    return Math.min(this.wanted, sim.time + maxSteps * sim.dt);
  }

  /** After the frame's seek: a simulation that could not keep up drops its backlog. */
  settle(sim: { time: number; dt: number }): void {
    if (sim.time + sim.dt < this.wanted) this.wanted = sim.time;
  }
}

/** The speeds the view's + and − keys step through; the menu uses the same. */
export const XR_SPEEDS: readonly number[] = [1, 2, 5, 10, 20, 50, 100, 200, 500];

/** The next speed up (dir 1) or down (−1) from `v`: never slower on up, never faster on down. */
export function nextSpeed(v: number, dir: 1 | -1): number {
  return dir > 0 ? (XR_SPEEDS.find((x) => x > v) ?? Math.max(v, 500)) : ([...XR_SPEEDS].reverse().find((x) => x < v) ?? Math.min(v, 1));
}

// ------------------------------------------------------------ riding along

/** How riding along moves the viewer: 'steps' jumps (with a fade) every `stepDistance` metres; 'smooth' follows every frame. */
export type RideMotion = 'steps' | 'smooth';

/**
 * Whether a ride-along should move the viewer this frame: always in 'smooth';
 * in 'steps' only when the rider is `stepDistance` metres or more from where
 * the viewer was last put (or has turned by more than 45° with `turns`).
 */
export function rideDue(motion: RideMotion, from: { x: number; y: number; z: number; heading: number } | null, to: { x: number; y: number; z: number; heading: number }, stepDistance: number, turns: boolean): boolean {
  if (!from || motion === 'smooth') return true;
  if (Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z) >= stepDistance) return true;
  return turns && Math.abs(wrapAngle(to.heading - from.heading)) > Math.PI / 4;
}

/**
 * The rig for riding along: the head at `eye` (a scene point). With `turns`,
 * the viewer also turns with the rider (the change of heading since `last`).
 */
export function rideRig(rig: XRRig, head: XRVec, eye: { x: number; y: number; z: number; heading: number }, lastHeading: number | null, turns: boolean): XRRig {
  let r = rig;
  if (turns && lastHeading !== null) r = turnRig(r, head, -wrapAngle(eye.heading - lastHeading));
  const t = turn(head.x, head.z, r.yaw);
  return { x: eye.x - t.x, y: eye.y - head.y, z: eye.z - t.z, yaw: r.yaw };
}

// ------------------------------------------------------------ menu

/** What a menu button does. */
export type XRMenuAction = 'play' | 'pause' | 'slower' | 'faster' | 'turnLeft' | 'turnRight' | 'lifeSize' | 'tabletop' | 'ride' | 'stopRide' | 'exit';

/** The state the menu shows. */
export interface XRMenuState {
  playing: boolean;
  speed: number;
  scale: 'life' | 'table';
  /** Something is selected that can be ridden along with. */
  canRide: boolean;
  riding: boolean;
  /** An AR session: the site is always on the table. */
  ar: boolean;
}

/** One button: its action and whether it does anything now. */
export interface XRMenuButton {
  action: XRMenuAction;
  enabled: boolean;
}

/** Columns of the menu's button grid. */
export const MENU_COLUMNS = 2;

/** The menu's buttons, in reading order (two columns). */
export function menuButtons(s: XRMenuState): XRMenuButton[] {
  const life = s.scale === 'life';
  return [
    { action: s.playing ? 'pause' : 'play', enabled: true },
    { action: s.riding ? 'stopRide' : 'ride', enabled: s.riding || (s.canRide && life) },
    { action: 'slower', enabled: s.speed > XR_SPEEDS[0]! },
    { action: 'faster', enabled: s.speed < XR_SPEEDS[XR_SPEEDS.length - 1]! },
    { action: 'turnLeft', enabled: life },
    { action: 'turnRight', enabled: life },
    { action: life ? 'tabletop' : 'lifeSize', enabled: !s.ar },
    { action: 'exit', enabled: true },
  ];
}

/**
 * The button under a point of the menu panel, in panel coordinates from 0 to
 * 1 (u left to right, v bottom to top), or null. The top `header` fraction of
 * the panel is its title and status line.
 */
export function menuButtonAt(u: number, v: number, count: number, header = 0.22): number | null {
  if (!(u >= 0 && u <= 1 && v >= 0 && v <= 1 - header)) return null;
  const rows = Math.ceil(count / MENU_COLUMNS);
  const row = Math.min(rows - 1, Math.floor(((1 - header - v) / (1 - header)) * rows));
  const col = Math.min(MENU_COLUMNS - 1, Math.floor(u * MENU_COLUMNS));
  const i = row * MENU_COLUMNS + col;
  return i < count ? i : null;
}

/** The panel rectangle (fractions, top-left origin, as a canvas draws) of button `i`. */
export function menuButtonRect(i: number, count: number, header = 0.22): { x: number; y: number; w: number; h: number } {
  const rows = Math.ceil(count / MENU_COLUMNS);
  const h = (1 - header) / rows;
  const w = 1 / MENU_COLUMNS;
  return { x: (i % MENU_COLUMNS) * w, y: header + Math.floor(i / MENU_COLUMNS) * h, w, h };
}
