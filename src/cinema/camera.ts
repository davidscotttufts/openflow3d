// Camera paths: keyframed shots in simulation time. Every camera pose is a pure
// function of the time t (and of where the followed things are at t), so the
// same t always gives the same picture, seeking forward or back. Nothing here
// is damped by frame time: a "follow" shot smooths its target by averaging the
// target's pose over a window of simulation time, not by easing frame to frame.
import { type Ease, EASES, type Keyed, type Vec3, dist3, ease, keyedAt, lerp, lerp3, splineSegment } from './math.js';
import { PHYSICAL_FIELDS, type PhysicalCamera, focalLengthFor, physicalAt, physicalIssues, physicalWarnings, sensorArea, verticalFov } from './physical.js';

/** A point in world metres, as in scenario JSON: [x, y, z] (+Y up). */
export type Point3 = readonly [number, number, number];

/**
 * Where a shot looks or moves: a fixed point, or the name of something that
 * moves, resolved at each time by the path's resolver: `"load:<id>"` and
 * `"node:<id>"` with `attachCinema`, or any name your own resolver knows
 * (`"truck"`, `"agv-1"`).
 */
export type Aim = Point3 | string;

/** The pose of something a shot follows: position, and heading `yaw` (radians; forward is (cos yaw, 0, sin yaw)). */
export interface TargetPose {
  x: number;
  y: number;
  z: number;
  yaw?: number;
}

/** Finds a named target's pose at time t, or null when it is not there (then the shot's `fallback` is used). */
export type TargetResolver = (name: string, t: number) => TargetPose | null;

/** How a shot begins: a hard cut (default), or a blend from the previous shot over `blend` seconds. */
export type Transition = 'cut' | { blend: number; ease?: Ease; /** Lift the camera this many metres at the middle of the blend (a fly-over). Default 0. */ arc?: number };

/**
 * What every shot has. A shot may also describe its camera physically (`focalLength`, `sensor`, `fStop`, `focus`,
 * `shutterAngle`, `roll`: see `PhysicalCamera`); without those fields it is drawn as it always was.
 */
interface ShotBase extends PhysicalCamera {
  /** Simulation time (seconds) the shot starts. Shots must be in time order. */
  start: number;
  /** Simulation time the shot ends. After it, the shot holds its last pose until the next one starts. */
  end: number;
  /** How the shot's own move is timed over [start, end]. Default 'smooth'. */
  ease?: Ease;
  transition?: Transition;
  /** Vertical field of view in degrees: a number, or [time, degrees] keys (absolute times). Default: the view's own. Not used when the shot has a `focalLength`. */
  fov?: Keyed;
  /** A short title for the shot (a tour stop's name), for captions. */
  title?: string;
  /** A sentence about what the shot shows, for captions and screen readers. */
  caption?: string;
  /** Where to aim when a named target can't be found. Default [0, 0, 0]. */
  fallback?: Point3;
}

/** A camera that moves through keyframes: positions and look-at points on smooth splines. */
export interface KeysShot extends ShotBase {
  kind: 'keys';
  /** At least one key; `at` is seconds from the shot's start, increasing. */
  keys: { at: number; position: Point3; target: Aim }[];
}
/** A camera that circles a point (or a moving target) at a radius and height. */
export interface OrbitShot extends ShotBase {
  kind: 'orbit';
  around: Aim;
  radius: number;
  /** Camera height above the point. */
  height: number;
  /** Azimuth at the start and end, degrees (0 = +X, 90 = +Z). */
  from: number;
  to: number;
  /** Raise the look-at point this far above `around`. Default 0. */
  lookUp?: number;
}
/** A straight camera move (a dolly or truck) from one point to another, looking at a point or target. */
export interface DollyShot extends ShotBase {
  kind: 'dolly';
  from: Point3;
  to: Point3;
  target: Aim;
}
/** A camera that rises or falls (a crane or jib) at a fixed azimuth and distance from what it looks at. */
export interface CraneShot extends ShotBase {
  kind: 'crane';
  target: Aim;
  /** Horizontal distance from the target. */
  distance: number;
  /** Azimuth, degrees (0 = +X, 90 = +Z). */
  azimuth: number;
  /** Camera height above the target at the start and end. */
  fromHeight: number;
  toHeight: number;
}
/**
 * A camera that follows a moving target from its pose at each time: `back`
 * metres behind, `up` above, `side` to its right, looking `ahead` metres in
 * front of it. `smooth` seconds of the target's past are averaged, which
 * steadies the camera like damping does, but as a pure function of time.
 */
export interface FollowShot extends ShotBase {
  kind: 'follow';
  target: string;
  back?: number;
  up?: number;
  side?: number;
  ahead?: number;
  /** Seconds of the target's past to average over (0 = locked on). Default 1.5. */
  smooth?: number;
  /** Keep the camera's own azimuth (degrees) instead of following the target's heading. */
  azimuth?: number;
}
/** A still camera. */
export interface HoldShot extends ShotBase {
  kind: 'hold';
  position: Point3;
  target: Aim;
}

/** One shot of a camera path. */
export type Shot = KeysShot | OrbitShot | DollyShot | CraneShot | FollowShot | HoldShot;

/** Every shot kind. */
export const SHOT_KINDS = ['keys', 'orbit', 'dolly', 'crane', 'follow', 'hold'] as const;

/** A camera pose: where the camera is, the point it looks at and (when set by the shot) its field of view. */
export interface CameraPose {
  position: Vec3;
  target: Vec3;
  /** Degrees; undefined to keep the view's own. With a `focalLength`, the vertical field of view of that lens on the shot's sensor. */
  fov?: number;
  /** Index of the shot in force (−1 with no shots). */
  shot: number;
  /** Focal length, mm, when the shot gives one. */
  focalLength?: number;
  /** The shot's sensor, `[width, height]` in mm, when the shot gives a focal length. */
  sensor?: readonly [number, number];
  /** The f-stop, when the shot gives one. */
  fStop?: number;
  /** Focus distance from the camera, m, when the shot gives a `focus` (a distance, or the distance to the point or target it names). */
  focus?: number;
  /** Shutter angle, degrees, when the shot gives one. */
  shutterAngle?: number;
  /** Roll about the viewing direction, degrees (clockwise seen from behind the camera), when a shot gives one. */
  roll?: number;
}

export interface CameraPathOptions {
  /** Resolves named targets (see `Aim`). Without one, names resolve to the shot's `fallback`. */
  resolve?: TargetResolver;
}

/** Options for one evaluation of a path. */
export interface CameraAtOptions {
  /**
   * Reduced motion: each shot is a still at its opening framing and every
   * transition is a cut. For `prefers-reduced-motion` and `?still`.
   */
  reduced?: boolean;
  /**
   * The picture's width / height. A shot with a `focalLength` then gets the
   * field of view of the part of its sensor such a picture uses (see
   * `sensorArea`). Without it, the sensor's own shape is used.
   */
  aspect?: number;
}

const DEG = Math.PI / 180;
const p3 = (p: Point3): Vec3 => ({ x: p[0], y: p[1], z: p[2] });

/**
 * A camera path: shots in simulation time. `at(t)` gives the camera pose at
 * time t. The pose depends only on t and on where the named targets are at t
 * (and, for `follow`, shortly before), so drawing the same t twice, or
 * seeking back to it, gives the same pose.
 *
 * ```ts
 * const path = new CameraPath([
 *   { kind: 'orbit', start: 0, end: 20, around: [30, 0, 10], radius: 40, height: 18, from: 200, to: 250 },
 *   { kind: 'follow', start: 20, end: 60, target: 'truck', back: 14, up: 5, transition: { blend: 3 } },
 * ], { resolve: (name, t) => (name === 'truck' ? truckPose(t) : null) });
 * const { position, target } = path.at(42);
 * ```
 */
export class CameraPath {
  readonly shots: readonly Shot[];
  private resolver: TargetResolver | null;

  constructor(shots: readonly Shot[], opts: CameraPathOptions = {}) {
    const issues = shotIssues(shots, 'shots');
    if (issues.length) throw new RangeError(`CameraPath: ${issues.map((i) => `${i.path}: ${i.message}`).join('; ')}`);
    this.shots = shots.map((s) => ({ ...s }));
    this.resolver = opts.resolve ?? null;
  }

  /** Set (or clear) the resolver for named targets. */
  setResolver(fn: TargetResolver | null): void {
    this.resolver = fn;
  }

  /** Time the first shot starts and the last one ends. */
  get start(): number {
    return this.shots[0]?.start ?? 0;
  }
  get end(): number {
    return this.shots.at(-1)?.end ?? 0;
  }

  /** Index of the shot in force at time t: the last one that has started (the first before any has). −1 with no shots. */
  shotIndex(t: number): number {
    const s = this.shots;
    if (!s.length) return -1;
    let i = 0;
    while (i + 1 < s.length && s[i + 1]!.start <= t) i++;
    return i;
  }

  /** The shot in force at time t, or null with no shots. */
  shotAt(t: number): Shot | null {
    const i = this.shotIndex(t);
    return i < 0 ? null : this.shots[i]!;
  }

  /** Times of the hard cuts: shots that start with a cut, after the first. */
  cuts(): number[] {
    return this.shots.slice(1).filter((s) => (s.transition ?? 'cut') === 'cut').map((s) => s.start);
  }

  /** The camera pose at time t (seconds). */
  at(t: number, opts: CameraAtOptions = {}): CameraPose {
    if (!Number.isFinite(t)) throw new RangeError(`CameraPath.at: t must be a finite number of seconds, got ${String(t)}`);
    const i = this.shotIndex(t);
    if (i < 0) return { position: { x: 20, y: 20, z: 20 }, target: { x: 0, y: 0, z: 0 }, shot: -1 };
    const pose = opts.reduced ? this.poseOf(this.shots[i]!, this.shots[i]!.start, opts.aspect) : this.blended(i, t, opts.aspect);
    return { ...pose, shot: i };
  }

  /** Shot i's pose at time t, with its blend from the shot before it. */
  private blended(i: number, t: number, aspect?: number): Omit<CameraPose, 'shot'> {
    const shot = this.shots[i]!;
    const own = this.poseOf(shot, t, aspect);
    const tr = shot.transition ?? 'cut';
    if (i === 0 || tr === 'cut' || tr.blend <= 0 || t >= shot.start + tr.blend) return own;
    // From what the previous shot shows at this time (its end pose once it has ended): with its own
    // blend, which goes on if this shot starts before that is over.
    const prev = this.blended(i - 1, t, aspect);
    const u = ease(tr.ease ?? 'smooth', (t - shot.start) / tr.blend);
    const position = lerp3(prev.position, own.position, u);
    position.y += (tr.arc ?? 0) * Math.sin(Math.PI * u);
    const fov = own.fov !== undefined && prev.fov !== undefined ? lerp(prev.fov, own.fov, u) : own.fov;
    const pose: Omit<CameraPose, 'shot'> = { position, target: lerp3(prev.target, own.target, u), ...(fov !== undefined ? { fov } : {}) };
    return isPhysical(prev) || isPhysical(own) ? blendPhysical(pose, prev, own, u, aspect) : pose;
  }

  /**
   * The caption in force at time t: the current shot's title and caption, if
   * it has either. During a blend the words change halfway, with the picture.
   */
  captionAt(t: number): { title?: string; caption?: string } | null {
    const i = this.shotIndex(t);
    const now = i < 0 ? null : this.shots[i]!;
    const blend = now && typeof now.transition === 'object' ? now.transition.blend : 0;
    const s = now && i > 0 && t - now.start < blend / 2 ? this.shots[i - 1]! : now;
    return s && (s.title || s.caption) ? { ...(s.title ? { title: s.title } : {}), ...(s.caption ? { caption: s.caption } : {}) } : null;
  }

  private aim(a: Aim, t: number, shot: Shot): Vec3 {
    if (typeof a !== 'string') return p3(a);
    const p = this.target(a, t, shot);
    return { x: p.x, y: p.y, z: p.z };
  }

  private target(name: string, t: number, shot: Shot): TargetPose {
    const p = this.resolver?.(name, t) ?? null;
    if (p && Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z)) return p;
    const f = shot.fallback ?? [0, 0, 0];
    return { x: f[0], y: f[1], z: f[2] };
  }

  /** A shot's own pose at time t (clamped to the shot: before it starts, its first pose; after it ends, its last). */
  private poseOf(shot: Shot, t: number, aspect?: number): Omit<CameraPose, 'shot'> {
    const len = shot.end - shot.start;
    const tc = Math.min(shot.end, Math.max(shot.start, t));
    const u = len > 0 ? ease(shot.ease ?? 'smooth', (tc - shot.start) / len) : 1;
    const physical = physicalAt(shot, tc);
    // A focal length wins over `fov`: the vertical field of view of that lens on the part of the sensor the picture uses.
    const fov = physical?.focalLength !== undefined ? verticalFov(physical.focalLength, physical.sensor, aspect) : shot.fov === undefined ? undefined : keyedAt(shot.fov, tc);
    const out = (position: Vec3, target: Vec3): Omit<CameraPose, 'shot'> => {
      const pose: Omit<CameraPose, 'shot'> = { position, target, ...(fov !== undefined ? { fov } : {}) };
      if (!physical) return pose;
      // A focus on a point or a named target: its distance from the camera at this time.
      const focus = physical.focus ?? (shot.focus !== undefined ? dist3(position, this.aim(shot.focus as Aim, tc, shot)) : undefined);
      return { ...pose, ...physical, ...(focus !== undefined ? { focus } : {}) };
    };
    switch (shot.kind) {
      case 'hold':
        return out(p3(shot.position), this.aim(shot.target, tc, shot));
      case 'dolly':
        return out(lerp3(p3(shot.from), p3(shot.to), u), this.aim(shot.target, tc, shot));
      case 'orbit': {
        const c = this.aim(shot.around, tc, shot);
        const a = lerp(shot.from, shot.to, u) * DEG;
        return out({ x: c.x + Math.cos(a) * shot.radius, y: c.y + shot.height, z: c.z + Math.sin(a) * shot.radius }, { x: c.x, y: c.y + (shot.lookUp ?? 0), z: c.z });
      }
      case 'crane': {
        const c = this.aim(shot.target, tc, shot);
        const a = shot.azimuth * DEG;
        return out({ x: c.x + Math.cos(a) * shot.distance, y: c.y + lerp(shot.fromHeight, shot.toHeight, u), z: c.z + Math.sin(a) * shot.distance }, c);
      }
      case 'keys': {
        // Time along the keys: the shot's eased time mapped onto the keys' own times.
        const keys = shot.keys;
        const last = keys.at(-1)!.at;
        const local = keys[0]!.at + u * (last - keys[0]!.at);
        if (keys.length === 1) return out(p3(keys[0]!.position), this.aim(keys[0]!.target, tc, shot));
        let k = 0;
        while (k < keys.length - 2 && keys[k + 1]!.at <= local) k++;
        // Position and target along splines through every key, at the share of the keys' time span reached.
        const seg = keys[k + 1]!.at - keys[k]!.at;
        const f = seg > 0 ? (local - keys[k]!.at) / seg : 1;
        const along = (k + f) / (keys.length - 1);
        const pos = splineByKey(keys.map((x) => p3(x.position)), along);
        const tgts = keys.map((x) => this.aim(x.target, tc, shot));
        return out(pos, splineByKey(tgts, along));
      }
      case 'follow': {
        const back = shot.back ?? 12;
        const up = shot.up ?? 5;
        const side = shot.side ?? 0;
        const ahead = shot.ahead ?? 4;
        const w = Math.max(0, shot.smooth ?? 1.5);
        const p = this.smoothed(shot.target, tc, w, shot);
        const yaw = shot.azimuth !== undefined ? shot.azimuth * DEG + Math.PI : p.yaw;
        const fx = Math.cos(yaw);
        const fz = Math.sin(yaw);
        // Right of forward (fx, fz) with +Y up is (−fz, fx).
        const position = { x: p.x - fx * back - fz * side, y: p.y + up, z: p.z - fz * back + fx * side };
        return out(position, { x: p.x + fx * ahead, y: p.y + 1, z: p.z + fz * ahead });
      }
    }
  }

  /**
   * A target's pose averaged over [t − w, t] with triangular weights (the most
   * recent counts most): smooth like a damped follow, but a pure function of t.
   * The heading is a weighted circular mean.
   */
  private smoothed(name: string, t: number, w: number, shot: Shot): TargetPose & { yaw: number } {
    const now = this.target(name, t, shot);
    if (w <= 0) return { ...now, yaw: now.yaw ?? 0 };
    const N = 40;
    let x = 0;
    let y = 0;
    let z = 0;
    let c = 0;
    let s = 0;
    let wsum = 0;
    let prev: TargetPose | null = null;
    for (let i = 0; i < N; i++) {
      const ti = t - (w * i) / (N - 1);
      const p = this.target(name, ti, shot);
      const k = N - i;
      x += p.x * k;
      y += p.y * k;
      z += p.z * k;
      // No heading given: the direction of travel between samples.
      let yaw = p.yaw;
      if (yaw === undefined) yaw = prev && dist3(prev, p) > 1e-6 ? Math.atan2(prev.z - p.z, prev.x - p.x) : 0;
      c += Math.cos(yaw) * k;
      s += Math.sin(yaw) * k;
      wsum += k;
      prev = p;
    }
    return { x: x / wsum, y: y / wsum, z: z / wsum, yaw: Math.atan2(s, c) };
  }
}

const isPhysical = (p: Omit<CameraPose, 'shot'>) => p.focalLength !== undefined || p.fStop !== undefined || p.focus !== undefined || p.shutterAngle !== undefined || p.roll !== undefined;

/**
 * The physical camera of a blend from `prev` to `own`, the share `u` of the
 * way: numbers both shots give move from one to the other, a number only the
 * new shot gives is the new shot's, and a roll only one of them gives moves
 * from or to level. The focal length is then the one that gives the blended
 * field of view on the new shot's sensor, so the two always agree.
 */
function blendPhysical(pose: Omit<CameraPose, 'shot'>, prev: Omit<CameraPose, 'shot'>, own: Omit<CameraPose, 'shot'>, u: number, aspect?: number): Omit<CameraPose, 'shot'> {
  const mix = (a: number | undefined, b: number | undefined) => (b === undefined ? undefined : a === undefined ? b : lerp(a, b, u));
  const out: Omit<CameraPose, 'shot'> = { ...pose };
  if (own.focalLength !== undefined && own.sensor) {
    out.sensor = own.sensor;
    out.focalLength = pose.fov !== undefined && prev.fov !== undefined ? focalLengthFor(pose.fov, sensorArea(own.sensor, aspect)[1]) : own.focalLength;
  }
  for (const k of ['fStop', 'focus', 'shutterAngle'] as const) {
    const v = mix(prev[k], own[k]);
    if (v !== undefined) out[k] = v;
  }
  if (prev.roll !== undefined || own.roll !== undefined) out.roll = lerp(prev.roll ?? 0, own.roll ?? 0, u);
  return out;
}

/** A spline point at the share `along` (0..1) of the key count, so each key is reached at its own time. */
function splineByKey(pts: Vec3[], along: number): Vec3 {
  const s = Math.min(pts.length - 1, Math.max(0, along * (pts.length - 1)));
  const k = Math.min(pts.length - 2, Math.floor(s));
  return splineSegment(pts, k, s - k);
}

// ------------------------------------------------------------------ tours

/** A point of interest for `tour`. */
export interface PointOfInterest {
  /** What to look at: a point, or a named target. */
  at: Aim;
  /** Distance from it. Default 30. */
  distance?: number;
  /** Azimuth to look from, degrees (0 = +X, 90 = +Z). Default: each stop a little round from the last. */
  azimuth?: number;
  /** Elevation of the camera above the horizon, degrees. Default 28. */
  elevation?: number;
  /** Seconds at this stop, the move into it included. Default: the tour's `stop`. */
  stop?: number;
  title?: string;
  caption?: string;
}

export interface TourOptions {
  /** Simulation time the tour starts. Default 0. */
  start?: number;
  /** Seconds per stop, the move into it included. Default 8. */
  stop?: number;
  /** Seconds of each move between stops. Default 2.5. */
  move?: number;
  /** Degrees each stop's camera drifts round its subject while there (a slow orbit). Default 10. */
  drift?: number;
  /** Lift the camera this many metres at the middle of each move. Default 6. */
  arc?: number;
  /** Go round the stops this many times. Default 1. */
  loops?: number;
}

/**
 * A guided tour: one slow orbit shot per point of interest, each flown into
 * from the last over `move` seconds. Like a hand-held tour, but every frame is
 * a function of time, so a captured tour cuts at the same frames on every run.
 */
export function tour(pois: readonly PointOfInterest[], opts: TourOptions = {}): Shot[] {
  if (!Array.isArray(pois) || !pois.length) throw new RangeError('tour: give at least one point of interest');
  const stop = opts.stop ?? 8;
  const move = Math.min(opts.move ?? 2.5, stop * 0.9);
  const drift = opts.drift ?? 10;
  const loops = Math.max(1, Math.floor(opts.loops ?? 1));
  for (const [k, v] of Object.entries({ start: opts.start ?? 0, stop, move, drift, arc: opts.arc ?? 6 }))
    if (!Number.isFinite(v)) throw new RangeError(`tour: ${k} must be a finite number, got ${String(v)}`);
  if (stop <= 0) throw new RangeError(`tour: stop must be > 0 seconds, got ${stop}`);
  const shots: Shot[] = [];
  let t = opts.start ?? 0;
  for (let loop = 0; loop < loops; loop++)
    pois.forEach((p, i) => {
      const n = loop * pois.length + i;
      const len = p.stop ?? stop;
      const d = p.distance ?? 30;
      const el = (p.elevation ?? 28) * DEG;
      const az = p.azimuth ?? 35 + n * 47;
      const shot: OrbitShot = {
        kind: 'orbit',
        start: t,
        end: t + len,
        around: p.at,
        radius: d * Math.cos(el),
        height: d * Math.sin(el),
        from: az - drift / 2,
        to: az + drift / 2,
        ease: 'linear',
        lookUp: 0.5,
        ...(n > 0 ? { transition: { blend: move, ease: 'in-out' as const, arc: opts.arc ?? 6 } } : {}),
        ...(p.title ? { title: p.title } : {}),
        ...(p.caption ? { caption: p.caption } : {}),
      };
      shots.push(shot);
      t += len;
    });
  return shots;
}

// ------------------------------------------------------------------ checks

/** A problem in a list of shots, with the path to the field. */
export interface ShotIssue {
  path: string;
  message: string;
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isPoint = (v: unknown): v is Point3 => Array.isArray(v) && v.length === 3 && v.every(isNum);
const isAim = (v: unknown) => isPoint(v) || (typeof v === 'string' && v.length > 0);

const SHOT_FIELDS: Record<Shot['kind'], string[]> = {
  keys: ['keys'],
  orbit: ['around', 'radius', 'height', 'from', 'to', 'lookUp'],
  dolly: ['from', 'to', 'target'],
  crane: ['target', 'distance', 'azimuth', 'fromHeight', 'toHeight'],
  follow: ['target', 'back', 'up', 'side', 'ahead', 'smooth', 'azimuth'],
  hold: ['position', 'target'],
};
const COMMON = ['kind', 'start', 'end', 'ease', 'transition', 'fov', 'title', 'caption', 'fallback', ...PHYSICAL_FIELDS];

/** Every problem in a list of shots (empty when it is valid). Errors only: see `shotWarnings` for what works but is probably not meant. */
export function shotIssues(shots: unknown, base = 'shots'): ShotIssue[] {
  const out: ShotIssue[] = [];
  const err = (path: string, message: string) => out.push({ path, message });
  if (!Array.isArray(shots)) {
    err(base, 'must be a list of shots');
    return out;
  }
  let lastStart = -Infinity;
  shots.forEach((s: unknown, i: number) => {
    const p = `${base}[${i}]`;
    if (!s || typeof s !== 'object' || Array.isArray(s)) return err(p, 'must be an object');
    const o = s as Record<string, unknown>;
    if (!SHOT_KINDS.includes(o.kind as Shot['kind'])) return err(`${p}.kind`, `must be one of ${SHOT_KINDS.join(', ')}, got ${JSON.stringify(o.kind)}`);
    const kind = o.kind as Shot['kind'];
    for (const k of Object.keys(o)) if (!COMMON.includes(k) && !SHOT_FIELDS[kind].includes(k)) err(`${p}.${k}`, `unknown field for a ${kind} shot (expected ${[...COMMON, ...SHOT_FIELDS[kind]].join(', ')})`);
    if (!isNum(o.start)) err(`${p}.start`, 'must be a finite number of seconds');
    if (!isNum(o.end)) err(`${p}.end`, 'must be a finite number of seconds');
    if (isNum(o.start) && isNum(o.end) && o.end < o.start) err(`${p}.end`, `must be at or after start (${o.start}), got ${o.end}`);
    if (isNum(o.start)) {
      if (o.start < lastStart) err(`${p}.start`, `shots must be in time order: starts at ${o.start}, before the shot before it (${lastStart})`);
      lastStart = o.start;
    }
    if (o.ease !== undefined && !EASES.includes(o.ease as Ease)) err(`${p}.ease`, `must be one of ${EASES.join(', ')}`);
    if (o.transition !== undefined && o.transition !== 'cut') {
      const tr = o.transition as Record<string, unknown>;
      if (!tr || typeof tr !== 'object' || !isNum(tr.blend) || tr.blend < 0) err(`${p}.transition`, 'must be "cut" or { blend: seconds ≥ 0, ease?, arc? }');
      else {
        for (const k of Object.keys(tr)) if (!['blend', 'ease', 'arc'].includes(k)) err(`${p}.transition.${k}`, 'unknown field (expected blend, ease, arc)');
        if (tr.ease !== undefined && !EASES.includes(tr.ease as Ease)) err(`${p}.transition.ease`, `must be one of ${EASES.join(', ')}`);
        if (tr.arc !== undefined && !isNum(tr.arc)) err(`${p}.transition.arc`, 'must be a finite number of metres');
      }
    }
    if (o.fov !== undefined) {
      const okNum = (v: unknown) => isNum(v) && v > 1 && v < 179;
      const ok = okNum(o.fov) || (Array.isArray(o.fov) && o.fov.length > 0 && o.fov.every((k) => Array.isArray(k) && k.length === 2 && isNum(k[0]) && okNum(k[1])));
      if (!ok) err(`${p}.fov`, 'must be degrees between 1 and 179, or [time, degrees] pairs');
    }
    for (const k of ['title', 'caption'] as const) if (o[k] !== undefined && typeof o[k] !== 'string') err(`${p}.${k}`, 'must be text');
    if (o.fallback !== undefined && !isPoint(o.fallback)) err(`${p}.fallback`, 'must be a point [x, y, z]');
    out.push(...physicalIssues(o, p));
    const num = (k: string, min = -Infinity, optional = false) => {
      if (o[k] === undefined && optional) return;
      if (!isNum(o[k]) || (o[k] as number) < min) err(`${p}.${k}`, `must be a finite number${min > -Infinity ? ` ≥ ${min}` : ''}`);
    };
    const aim = (k: string) => {
      if (!isAim(o[k])) err(`${p}.${k}`, 'must be a point [x, y, z] or the name of a target');
    };
    const point = (k: string) => {
      if (!isPoint(o[k])) err(`${p}.${k}`, 'must be a point [x, y, z]');
    };
    switch (kind) {
      case 'keys': {
        const keys = o.keys;
        if (!Array.isArray(keys) || !keys.length) {
          err(`${p}.keys`, 'must be a list of at least one key');
          break;
        }
        let last = -Infinity;
        keys.forEach((k: unknown, j: number) => {
          const kp = `${p}.keys[${j}]`;
          const ko = (k ?? {}) as Record<string, unknown>;
          if (!k || typeof k !== 'object') return err(kp, 'must be { at, position, target }');
          for (const f of Object.keys(ko)) if (!['at', 'position', 'target'].includes(f)) err(`${kp}.${f}`, 'unknown field (expected at, position, target)');
          if (!isNum(ko.at)) err(`${kp}.at`, 'must be a finite number of seconds from the shot start');
          else if (ko.at < last) err(`${kp}.at`, 'keys must be in time order');
          else last = ko.at;
          if (!isPoint(ko.position)) err(`${kp}.position`, 'must be a point [x, y, z]');
          if (!isAim(ko.target)) err(`${kp}.target`, 'must be a point [x, y, z] or the name of a target');
        });
        break;
      }
      case 'orbit':
        aim('around');
        num('radius', 0);
        num('height');
        num('from');
        num('to');
        num('lookUp', -Infinity, true);
        break;
      case 'dolly':
        point('from');
        point('to');
        aim('target');
        break;
      case 'crane':
        aim('target');
        num('distance', 0);
        num('azimuth');
        num('fromHeight');
        num('toHeight');
        break;
      case 'follow':
        if (typeof o.target !== 'string' || !o.target) err(`${p}.target`, 'must be the name of a target');
        for (const k of ['back', 'up', 'side', 'ahead', 'azimuth']) num(k, -Infinity, true);
        num('smooth', 0, true);
        break;
      case 'hold':
        point('position');
        aim('target');
        break;
    }
  });
  return out;
}

/**
 * What works in a list of shots but is probably not meant, with paths: a
 * `fov` beside a `focalLength` (the focal length wins), a `sensor` without a
 * `focalLength`. Not problems: `shotIssues` does not list them, and the shots
 * are valid with them.
 */
export function shotWarnings(shots: unknown, base = 'shots'): ShotIssue[] {
  if (!Array.isArray(shots)) return [];
  return shots.flatMap((s: unknown, i: number) => (s && typeof s === 'object' && !Array.isArray(s) ? physicalWarnings(s as Record<string, unknown>, `${base}[${i}]`) : []));
}
