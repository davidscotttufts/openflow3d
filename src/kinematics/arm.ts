// A six-axis arm: its geometry (a spherical-wrist description or standard
// Denavit–Hartenberg links), joint limits and tool. Forward kinematics, and
// inverse kinematics: closed-form for spherical-wrist arms (every solution),
// damped least squares for other arms. Angles in radians, lengths in metres.
import { Rng } from '../core/rng.js';
import { type ArmPose, IDENTITY, type Mat3, type Vec3, apply, compose, cross, invert, mul, norm, rotX, rotY, rotZ, rotationError, sub, transpose } from './math.js';

/** Limits of one joint. Angles in radians, times in seconds. */
export interface JointLimits {
  /** Lowest angle, radians. */
  min: number;
  /** Highest angle, radians. */
  max: number;
  /** Highest speed, rad/s. */
  velocity: number;
  /** Highest acceleration (and deceleration), rad/s². */
  acceleration: number;
  /** Highest jerk, rad/s³. Only S-curve moves use it. */
  jerk?: number;
}

/**
 * An arm whose last three axes cross in one point (a spherical wrist) and
 * whose first three are an ortho-parallel chain, the layout of most six-axis
 * industrial arms. Lengths in metres, measured with every joint at 0, when the
 * arm points straight up:
 * - `c1`: height of the shoulder axis (joint 2) above the base;
 * - `a1`: forward offset of the shoulder from the joint-1 axis;
 * - `b`: sideways offset of the arm from the joint-1 axis (usually 0);
 * - `c2`: upper arm, shoulder to elbow (joint 3);
 * - `c3`: forearm, elbow to the wrist centre, along the forearm;
 * - `a2`: offset of the wrist centre across the forearm;
 * - `c4`: wrist centre to the flange.
 */
export interface SphericalWristGeometry {
  kind: 'spherical-wrist';
  a1: number;
  a2: number;
  b: number;
  c1: number;
  c2: number;
  c3: number;
  c4: number;
  /** Added to each joint angle before the geometry is applied, radians, so a joint's 0 can be where the maker puts it. Default all 0. */
  offsets?: number[];
}

/** One standard Denavit–Hartenberg link: `Rz(θ + offset) · Tz(d) · Tx(a) · Rx(alpha)`. */
export interface DhLink {
  /** Link length along the new x, metres. */
  a: number;
  /** Link twist about the new x, radians. */
  alpha: number;
  /** Offset along the joint's z, metres. */
  d: number;
  /** Added to the joint angle, radians. Default 0. */
  offset?: number;
}

/** An arm given by six standard Denavit–Hartenberg links. Its inverse kinematics is numerical (damped least squares). */
export interface DhGeometry {
  kind: 'dh';
  links: DhLink[];
}

export type ArmGeometry = SphericalWristGeometry | DhGeometry;

export interface KinematicArmOptions {
  /** A name for messages and files. */
  name?: string;
  geometry: ArmGeometry;
  /** Six joints, base to wrist. */
  joints: JointLimits[];
  /** The tool's point and direction in the flange frame (tool z is the approach direction). Default: the flange itself. */
  tool?: { position?: Vec3; rotation?: Mat3 };
  /** Joint angles of the arm's home (rest) pose, radians. Default all 0, or the middle of the limits where 0 is outside them. */
  home?: number[];
}

/** Why a kinematics call failed. */
export type KinematicsReason = 'out-of-reach' | 'joint-limits' | 'no-convergence' | 'path' | 'invalid';

/** A kinematics error: `reason` says why (out of reach, outside the joint limits, no convergence, a path that can't be followed, a bad input). */
export class KinematicsError extends Error {
  constructor(
    message: string,
    readonly reason: KinematicsReason,
  ) {
    super(message);
    this.name = 'KinematicsError';
  }
}

const TAU = Math.PI * 2;
const LIMIT_TOL = 1e-9;
const fmt = (x: number) => (Number.isFinite(x) ? String(Math.round(x * 1e6) / 1e6) : String(x));
const fmtP = (p: Vec3) => `[${p.map((x) => fmt(x)).join(', ')}]`;

function checkNumber(where: string, v: unknown, rule: 'finite' | 'positive' | 'non-negative', unit: string): number {
  const ok = typeof v === 'number' && Number.isFinite(v) && (rule === 'finite' || (rule === 'positive' ? v > 0 : v >= 0));
  if (!ok) throw new KinematicsError(`${where} must be ${rule === 'finite' ? 'a finite number' : rule === 'positive' ? 'a number above 0' : 'a number, 0 or more'} (${unit}), got ${typeof v === 'number' ? String(v) : JSON.stringify(v) ?? String(v)}`, 'invalid');
  return v as number;
}

function checkVec(where: string, v: unknown): Vec3 {
  if (!Array.isArray(v) || v.length !== 3) throw new KinematicsError(`${where} must be [x, y, z] in metres, got ${JSON.stringify(v) ?? String(v)}`, 'invalid');
  return v.map((x, i) => checkNumber(`${where}[${i}]`, x, 'finite', 'm')) as Vec3;
}

function checkRotation(where: string, r: unknown): Mat3 {
  if (!Array.isArray(r) || r.length !== 9 || !r.every((x) => typeof x === 'number' && Number.isFinite(x))) throw new KinematicsError(`${where} must be a rotation matrix of 9 finite numbers (row-major), got ${JSON.stringify(r) ?? String(r)}`, 'invalid');
  const m = r as Mat3;
  const p = mul(m, transpose(m));
  for (let i = 0; i < 9; i++) if (Math.abs(p[i]! - IDENTITY[i]!) > 1e-6) throw new KinematicsError(`${where} is not a rotation: its rows are not unit length and at right angles`, 'invalid');
  const det = m[0] * (m[4] * m[8] - m[5] * m[7]) - m[1] * (m[3] * m[8] - m[5] * m[6]) + m[2] * (m[3] * m[7] - m[4] * m[6]);
  if (det < 0) throw new KinematicsError(`${where} is a reflection, not a rotation (determinant ${fmt(det)})`, 'invalid');
  return [...m] as Mat3;
}

/** Check a pose given to the arm; names the problem. */
export function checkPose(where: string, p: unknown): ArmPose {
  if (!p || typeof p !== 'object') throw new KinematicsError(`${where} must be a pose { position: [x, y, z], rotation: [9 numbers] }, got ${JSON.stringify(p) ?? String(p)}`, 'invalid');
  const o = p as Partial<ArmPose>;
  return { position: checkVec(`${where}.position`, o.position), rotation: checkRotation(`${where}.rotation`, o.rotation) };
}

/** Options of `inverse` and `solutions`. */
export interface InverseOptions {
  /** The current joint angles: the solution nearest them is chosen (and, for a wrist or shoulder singularity, they fill in the free angle). Default all 0, or the middle of the limits where 0 is outside them. */
  near?: readonly number[];
}

/**
 * A six-axis arm with joint limits and a tool. Build one in code, or load an
 * arm file with `loadArm`.
 */
export class KinematicArm {
  readonly name: string;
  readonly geometry: ArmGeometry;
  readonly joints: readonly Readonly<JointLimits>[];
  /** The tool in the flange frame. */
  readonly tool: ArmPose;
  /** Joint angles of the home pose, radians. */
  readonly home: readonly number[];
  private readonly toolInv: ArmPose;

  constructor(opts: KinematicArmOptions) {
    if (!opts || typeof opts !== 'object') throw new KinematicsError(`KinematicArm: options must be an object with geometry and joints, got ${String(opts)}`, 'invalid');
    const who = `KinematicArm${opts.name ? ` "${opts.name}"` : ''}`;
    if (opts.name !== undefined && typeof opts.name !== 'string') throw new KinematicsError(`${who}: name must be a string`, 'invalid');
    this.name = opts.name ?? 'arm';
    const g = opts.geometry as unknown as ({ kind?: unknown; offsets?: unknown; links?: unknown } & Record<string, unknown>) | undefined;
    if (!g || typeof g !== 'object') throw new KinematicsError(`${who}: geometry is missing; give { kind: "spherical-wrist", ... } or { kind: "dh", links: [...] }`, 'invalid');
    if (g.kind === 'spherical-wrist') {
      const sw = { kind: 'spherical-wrist' as const, a1: 0, a2: 0, b: 0, c1: 0, c2: 0, c3: 0, c4: 0 } as SphericalWristGeometry;
      for (const k of ['a1', 'a2', 'b', 'c1', 'c3', 'c4'] as const) sw[k] = checkNumber(`${who}: geometry.${k}`, g[k], 'finite', 'm');
      sw.c2 = checkNumber(`${who}: geometry.c2`, g.c2, 'positive', 'm');
      if (Math.hypot(sw.a2, sw.c3) === 0) throw new KinematicsError(`${who}: geometry.c3 and geometry.a2 are both 0, so the forearm has no length`, 'invalid');
      if (g.offsets !== undefined) {
        if (!Array.isArray(g.offsets) || g.offsets.length !== 6) throw new KinematicsError(`${who}: geometry.offsets must be 6 angles in radians, got ${JSON.stringify(g.offsets)}`, 'invalid');
        sw.offsets = g.offsets.map((x, i) => checkNumber(`${who}: geometry.offsets[${i}]`, x, 'finite', 'rad'));
      }
      this.geometry = sw;
    } else if (g.kind === 'dh') {
      if (!Array.isArray(g.links) || g.links.length !== 6) throw new KinematicsError(`${who}: geometry.links must be 6 Denavit–Hartenberg links, got ${Array.isArray(g.links) ? `${g.links.length}` : JSON.stringify(g.links)}`, 'invalid');
      this.geometry = {
        kind: 'dh',
        links: g.links.map((l, i) => {
          if (!l || typeof l !== 'object') throw new KinematicsError(`${who}: geometry.links[${i}] must be { a, alpha, d }`, 'invalid');
          return {
            a: checkNumber(`${who}: geometry.links[${i}].a`, l.a, 'finite', 'm'),
            alpha: checkNumber(`${who}: geometry.links[${i}].alpha`, l.alpha, 'finite', 'rad'),
            d: checkNumber(`${who}: geometry.links[${i}].d`, l.d, 'finite', 'm'),
            offset: l.offset === undefined ? 0 : checkNumber(`${who}: geometry.links[${i}].offset`, l.offset, 'finite', 'rad'),
          };
        }),
      };
    } else throw new KinematicsError(`${who}: geometry.kind must be "spherical-wrist" or "dh", got ${JSON.stringify(g.kind)}`, 'invalid');
    if (!Array.isArray(opts.joints) || opts.joints.length !== 6) throw new KinematicsError(`${who}: joints must list 6 joints with their limits, got ${Array.isArray(opts.joints) ? opts.joints.length : JSON.stringify(opts.joints)}`, 'invalid');
    this.joints = opts.joints.map((j, i) => {
      const w = `${who}: joints[${i}]`;
      if (!j || typeof j !== 'object') throw new KinematicsError(`${w} must be { min, max, velocity, acceleration }`, 'invalid');
      const min = checkNumber(`${w}.min`, j.min, 'finite', 'rad');
      const max = checkNumber(`${w}.max`, j.max, 'finite', 'rad');
      if (!(max > min)) throw new KinematicsError(`${w}: max (${fmt(max)}) must be above min (${fmt(min)})`, 'invalid');
      const out: JointLimits = { min, max, velocity: checkNumber(`${w}.velocity`, j.velocity, 'positive', 'rad/s'), acceleration: checkNumber(`${w}.acceleration`, j.acceleration, 'positive', 'rad/s²') };
      if (j.jerk !== undefined) out.jerk = checkNumber(`${w}.jerk`, j.jerk, 'positive', 'rad/s³');
      return Object.freeze(out);
    });
    const t = opts.tool ?? {};
    if (typeof t !== 'object') throw new KinematicsError(`${who}: tool must be { position?, rotation? }`, 'invalid');
    this.tool = { position: t.position === undefined ? [0, 0, 0] : checkVec(`${who}: tool.position`, t.position), rotation: t.rotation === undefined ? [...IDENTITY] : checkRotation(`${who}: tool.rotation`, t.rotation) };
    this.toolInv = invert(this.tool);
    if (opts.home !== undefined) {
      this.checkJoints(opts.home, 'home');
      this.home = Object.freeze([...opts.home]);
    } else this.home = Object.freeze(this.rest);
  }

  /** The joint angles used when nothing nearer is given: 0, or the middle of a joint's range where 0 is outside it. */
  get rest(): number[] {
    return this.joints.map((j) => (j.min <= 0 && j.max >= 0 ? 0 : (j.min + j.max) / 2));
  }

  /** Throws a `KinematicsError` naming the joint unless `q` is 6 finite angles inside the limits. */
  checkJoints(q: readonly number[], what = 'joint angles'): void {
    if (!Array.isArray(q) || q.length !== 6) throw new KinematicsError(`${this.name}: ${what} must be 6 angles in radians, got ${JSON.stringify(q) ?? String(q)}`, 'invalid');
    q.forEach((x, i) => checkNumber(`${this.name}: ${what}[${i}]`, x, 'finite', 'rad'));
    for (let i = 0; i < 6; i++) {
      const j = this.joints[i]!;
      if (q[i]! < j.min - LIMIT_TOL || q[i]! > j.max + LIMIT_TOL) throw new KinematicsError(`${this.name}: ${what}: joint ${i + 1} at ${fmt(q[i]!)} rad is outside its limits [${fmt(j.min)}, ${fmt(j.max)}]`, 'joint-limits');
    }
  }

  /** True when every joint angle is inside its limits. */
  withinLimits(q: readonly number[]): boolean {
    return q.length === 6 && q.every((x, i) => x >= this.joints[i]!.min - LIMIT_TOL && x <= this.joints[i]!.max + LIMIT_TOL);
  }

  /** The flange pose for joint angles `q` (no tool). */
  flange(q: readonly number[]): ArmPose {
    return this.chain(q).at(-1)!;
  }

  /** The tool pose for joint angles `q` (forward kinematics). */
  forward(q: readonly number[]): ArmPose {
    if (!Array.isArray(q) || q.length !== 6 || !q.every((x) => typeof x === 'number' && Number.isFinite(x))) throw new KinematicsError(`${this.name}: forward needs 6 finite joint angles in radians, got ${JSON.stringify(q) ?? String(q)}`, 'invalid');
    return compose(this.flange(q), this.tool);
  }

  /**
   * Points along the arm for drawing it, base first: the base, the joints in
   * turn, the flange and the tool point.
   */
  points(q: readonly number[]): Vec3[] {
    const frames = this.chain(q, true);
    const out = frames.map((f) => f.position);
    out.push(this.forward(q).position);
    return out;
  }

  /** Frames along the chain; the last is the flange. With `drawing`, extra frames where a link has an elbow. */
  private chain(q: readonly number[], drawing = false): ArmPose[] {
    const g = this.geometry;
    if (g.kind === 'dh') {
      const frames: ArmPose[] = [{ position: [0, 0, 0], rotation: [...IDENTITY] }];
      let f = frames[0]!;
      g.links.forEach((l, i) => {
        const th = q[i]! + (l.offset ?? 0);
        const rz = rotZ(th);
        if (drawing && l.d !== 0) frames.push({ position: [f.position[0] + f.rotation[2] * l.d, f.position[1] + f.rotation[5] * l.d, f.position[2] + f.rotation[8] * l.d], rotation: f.rotation });
        f = compose(f, { position: [l.a * Math.cos(th), l.a * Math.sin(th), l.d], rotation: mul(rz, rotX(l.alpha)) });
        frames.push(f);
      });
      return frames;
    }
    const th = this.theta(q);
    const k = Math.hypot(g.a2, g.c3);
    const psi3 = Math.atan2(g.a2, g.c3);
    const r1 = rotZ(th[0]!);
    const inPlane = (x: number, z: number): Vec3 => apply(r1, [x, g.b, z]);
    const s2 = Math.sin(th[1]!);
    const c2 = Math.cos(th[1]!);
    const e23 = th[1]! + th[2]!;
    const shoulder = inPlane(g.a1, g.c1);
    const elbow = inPlane(g.a1 + g.c2 * s2, g.c1 + g.c2 * c2);
    const wrist = inPlane(g.a1 + g.c2 * s2 + k * Math.sin(e23 + psi3), g.c1 + g.c2 * c2 + k * Math.cos(e23 + psi3));
    const r0c = mul(r1, rotY(e23));
    const rce = mul(rotZ(th[3]!), mul(rotY(th[4]!), rotZ(th[5]!)));
    const r0e = mul(r0c, rce);
    const flange: ArmPose = { position: [wrist[0] + g.c4 * r0e[2], wrist[1] + g.c4 * r0e[5], wrist[2] + g.c4 * r0e[8]], rotation: r0e };
    const pts: ArmPose[] = [{ position: [0, 0, 0], rotation: [...IDENTITY] }];
    if (drawing) {
      pts.push({ position: [0, 0, g.c1], rotation: r1 }, { position: shoulder, rotation: r1 }, { position: elbow, rotation: r1 });
      // The forearm's bend (where a2 sits), then the wrist centre.
      if (g.a2 !== 0) pts.push({ position: inPlane(g.a1 + g.c2 * s2 + g.a2 * Math.cos(e23), g.c1 + g.c2 * c2 - g.a2 * Math.sin(e23)), rotation: r0c });
      pts.push({ position: wrist, rotation: r0c });
    }
    pts.push(flange);
    return pts;
  }

  private theta(q: readonly number[]): number[] {
    const g = this.geometry;
    const off = g.kind === 'spherical-wrist' ? g.offsets : undefined;
    return q.map((x, i) => x + (off?.[i] ?? 0));
  }

  /**
   * Every set of joint angles inside the limits that puts the tool at
   * `target`, nearest `near` first (nearest: the move its slowest joint makes
   * soonest, ties by the smallest sum of squared joint changes). For a
   * spherical-wrist arm this is every closed-form solution (up to 8, more where
   * a joint can turn a full turn and still be inside its limits). For a
   * Denavit–Hartenberg arm it is the solutions found by damped least squares
   * from `near` and from 24 fixed starting points, so it may miss some.
   * Returns an empty list when the target is out of reach or every solution is
   * outside the limits; `inverse` says which.
   */
  solutions(target: ArmPose, opts: InverseOptions = {}): number[][] {
    return this.solve(target, opts, true).solutions;
  }

  /**
   * The joint angles inside the limits that put the tool at `target`, nearest
   * `near` (see `solutions`). Throws a `KinematicsError` that says whether the
   * target is out of reach or only outside the joint limits.
   */
  inverse(target: ArmPose, opts: InverseOptions = {}): number[] {
    const r = this.solve(target, opts, false);
    const best = r.solutions[0];
    if (best) return best;
    const p = target.position;
    if (r.anyGeometric) throw new KinematicsError(`${this.name}: tool pose at ${fmtP(p)} can be reached only with a joint outside its limits${r.limitNote ? ` (${r.limitNote})` : ''}`, 'joint-limits');
    if (this.geometry.kind === 'dh') throw new KinematicsError(`${this.name}: tool pose at ${fmtP(p)} not reached: the numerical solver did not converge from any starting point (it may be out of reach)`, 'no-convergence');
    throw new KinematicsError(`${this.name}: tool pose at ${fmtP(p)} is out of reach (${r.reachNote})`, 'out-of-reach');
  }

  private solve(target: ArmPose, opts: InverseOptions, all: boolean): { solutions: number[][]; anyGeometric: boolean; limitNote?: string; reachNote?: string } {
    const t = checkPose(`${this.name}: target`, target);
    const near = opts.near === undefined ? this.rest : [...opts.near];
    if (near.length !== 6 || !near.every((x) => typeof x === 'number' && Number.isFinite(x))) throw new KinematicsError(`${this.name}: near must be 6 finite joint angles in radians, got ${JSON.stringify(opts.near)}`, 'invalid');
    const flange = compose(t, this.toolInv);
    let raw: number[][];
    let reachNote: string | undefined;
    if (this.geometry.kind === 'spherical-wrist') {
      const r = this.closedForm(flange, near);
      raw = r.solutions;
      reachNote = r.note;
    } else raw = this.numerical(flange, near, all);
    // Each joint at every whole-turn variant inside its limits.
    const out: number[][] = [];
    const seen = new Set<string>();
    let limitNote: string | undefined;
    for (const s of raw) {
      const options = s.map((x, i) => {
        const j = this.joints[i]!;
        const lo = Math.ceil((j.min - LIMIT_TOL - x) / TAU);
        const hi = Math.floor((j.max + LIMIT_TOL - x) / TAU);
        const list: number[] = [];
        for (let k = lo; k <= hi; k++) list.push(Math.min(j.max, Math.max(j.min, x + k * TAU)));
        if (!list.length && !limitNote) limitNote = `joint ${i + 1} would be at ${fmt(x)} rad, limits [${fmt(j.min)}, ${fmt(j.max)}]`;
        return list;
      });
      if (options.some((o) => !o.length)) continue;
      let combos: number[][] = [[]];
      for (const o of options) combos = combos.flatMap((c) => o.map((x) => [...c, x]));
      for (const c of combos) {
        const key = c.map((x) => Math.round(x * 1e7)).join(',');
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(c);
      }
    }
    out.sort((a, b) => this.nearness(a, near) - this.nearness(b, near) || sq(a, near) - sq(b, near));
    return { solutions: out, anyGeometric: raw.length > 0, ...(limitNote && { limitNote }), ...(reachNote && { reachNote }) };
  }

  /** Seconds the slowest joint needs at full speed to go from `b` to `a` (ignores acceleration): how near two poses are. */
  nearness(a: readonly number[], b: readonly number[]): number {
    let m = 0;
    for (let i = 0; i < 6; i++) m = Math.max(m, Math.abs(a[i]! - b[i]!) / this.joints[i]!.velocity);
    return m;
  }

  /** Closed-form solutions for a spherical-wrist arm (joint angles, not yet wrapped into limits). */
  private closedForm(flange: ArmPose, near: readonly number[]): { solutions: number[][]; note?: string } {
    const g = this.geometry as SphericalWristGeometry;
    const off = g.offsets ?? [0, 0, 0, 0, 0, 0];
    const nearTh = near.map((x, i) => x + off[i]!);
    const R = flange.rotation;
    // Wrist centre.
    const c: Vec3 = [flange.position[0] - g.c4 * R[2], flange.position[1] - g.c4 * R[5], flange.position[2] - g.c4 * R[8]];
    const r2 = c[0] * c[0] + c[1] * c[1];
    const n2 = r2 - g.b * g.b;
    if (n2 < -1e-12) return { solutions: [], note: `the wrist centre is ${fmt(Math.sqrt(r2))} m from the joint-1 axis, closer than the sideways offset b = ${fmt(g.b)} m` };
    const n = Math.sqrt(Math.max(0, n2));
    const phi = Math.atan2(c[1], c[0]);
    const tb = Math.atan2(g.b, n);
    // On the joint-1 axis (and no sideways offset) joint 1 is free: keep the current angle.
    const firsts: [number, number][] = r2 < 1e-20 && Math.abs(g.b) < 1e-12 ? [[nearTh[0]!, 0], [nearTh[0]! - Math.PI, 0]] : [[phi - tb, n], [phi + tb - Math.PI, -n]];
    const k = Math.hypot(g.a2, g.c3);
    const psi3 = Math.atan2(g.a2, g.c3);
    const zp = c[2] - g.c1;
    const out: number[][] = [];
    let worst = 0;
    for (const [t1, cx1] of firsts) {
      const xp = cx1 - g.a1;
      const d2 = xp * xp + zp * zp;
      let cb = (d2 - g.c2 * g.c2 - k * k) / (2 * g.c2 * k);
      if (Math.abs(cb) > 1 + 1e-9) {
        worst = Math.max(worst, Math.abs(cb));
        continue;
      }
      cb = Math.max(-1, Math.min(1, cb));
      const b0 = Math.acos(cb);
      for (const beta of b0 === 0 ? [0] : [b0, -b0]) {
        const t2 = Math.atan2(xp, zp) - Math.atan2(k * Math.sin(beta), g.c2 + k * Math.cos(beta));
        const t3 = beta - psi3;
        const r0c = mul(rotZ(t1), rotY(t2 + t3));
        const rce = mul(transpose(r0c), R);
        const c5 = Math.max(-1, Math.min(1, rce[8]));
        const s5 = Math.sqrt(Math.max(0, 1 - c5 * c5));
        const wrists: number[][] = [];
        if (s5 > 1e-10) {
          const t5 = Math.atan2(s5, c5);
          const t4 = Math.atan2(rce[5], rce[2]);
          const t6 = Math.atan2(rce[7], -rce[6]);
          wrists.push([t4, t5, t6], [t4 + Math.PI, -t5, t6 + Math.PI]);
        } else if (c5 > 0) {
          // Wrist straight: only joint 4 + joint 6 is set; keep joint 4 where it is.
          const t4 = nearTh[3]!;
          wrists.push([t4, 0, Math.atan2(rce[3], rce[0]) - t4]);
        } else {
          const t4 = nearTh[3]!;
          wrists.push([t4, Math.PI, t4 - Math.atan2(-rce[3], -rce[0])]);
        }
        for (const [t4, t5, t6] of wrists) {
          const th = [t1, t2, t3, t4!, t5!, t6!];
          // Each angle in (−π, π] before the whole-turn variants are added, as user joint angles.
          out.push(th.map((x, i) => wrapPi(x) - off[i]!));
        }
      }
    }
    if (!out.length) return { solutions: [], note: `the wrist centre ${fmtP(c)} is ${worst > 1 ? 'beyond the reach of the upper arm and forearm' : 'out of reach'}` };
    return { solutions: out };
  }

  /** Damped least squares from `near`, then from fixed starting points; joint angles kept in their limits. */
  private numerical(flange: ArmPose, near: readonly number[], all: boolean): number[][] {
    const starts: number[][] = [near.map((x, i) => Math.min(this.joints[i]!.max, Math.max(this.joints[i]!.min, x)))];
    const rng = new Rng(20261221);
    for (let s = 0; s < 24; s++) starts.push(this.joints.map((j) => j.min + rng.next() * (j.max - j.min)));
    const found: number[][] = [];
    for (const s of starts) {
      const q = this.dls(flange, s);
      if (!q) continue;
      found.push(q);
      if (!all) break;
    }
    return found;
  }

  private dls(target: ArmPose, start: readonly number[]): number[] | null {
    const q = [...start];
    for (let it = 0; it < 300; it++) {
      const frames = this.chain(q);
      const f = frames.at(-1)!;
      const ep = sub(target.position, f.position);
      const er = rotationError(f.rotation, target.rotation);
      const err = norm(ep) + norm(er);
      if (norm(ep) < 1e-11 && norm(er) < 1e-11) return q;
      // Geometric Jacobian: column i is [z × (p − o), z] of the frame before joint i.
      const J: number[][] = Array.from({ length: 6 }, () => new Array(6).fill(0));
      for (let i = 0; i < 6; i++) {
        const fr = frames[i]!;
        const z: Vec3 = [fr.rotation[2], fr.rotation[5], fr.rotation[8]];
        const v = cross(z, sub(f.position, fr.position));
        for (let r = 0; r < 3; r++) {
          J[r]![i] = v[r]!;
          J[r + 3]![i] = z[r]!;
        }
      }
      const lambda = err > 1e-3 ? 0.05 : 1e-6;
      // dq = Jᵀ (J Jᵀ + λ² I)⁻¹ e
      const A: number[][] = Array.from({ length: 6 }, (_, r) => Array.from({ length: 6 }, (_, c) => J[r]!.reduce((s, x, k) => s + x * J[c]![k]!, 0) + (r === c ? lambda * lambda : 0)));
      const y = solve6(A, [...ep, ...er]);
      if (!y) return null;
      let maxStep = 0;
      const dq = q.map((_, i) => {
        let s = 0;
        for (let r = 0; r < 6; r++) s += J[r]![i]! * y[r]!;
        maxStep = Math.max(maxStep, Math.abs(s));
        return s;
      });
      const k = maxStep > 0.3 ? 0.3 / maxStep : 1;
      for (let i = 0; i < 6; i++) q[i] = Math.min(this.joints[i]!.max, Math.max(this.joints[i]!.min, q[i]! + k * dq[i]!));
    }
    return null;
  }
}

const sq = (a: readonly number[], b: readonly number[]) => a.reduce((s, x, i) => s + (x - b[i]!) ** 2, 0);

function wrapPi(x: number): number {
  let y = x % TAU;
  if (y <= -Math.PI) y += TAU;
  else if (y > Math.PI) y -= TAU;
  return y;
}

/** Solves A x = b (6×6) by Gaussian elimination with partial pivoting; null when singular. */
function solve6(A: number[][], b: number[]): number[] | null {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]!]);
  for (let col = 0; col < n; col++) {
    let p = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(M[r]![col]!) > Math.abs(M[p]![col]!)) p = r;
    if (Math.abs(M[p]![col]!) < 1e-300) return null;
    [M[col], M[p]] = [M[p]!, M[col]!];
    for (let r = col + 1; r < n; r++) {
      const f = M[r]![col]! / M[col]![col]!;
      for (let c = col; c <= n; c++) M[r]![c]! -= f * M[col]![c]!;
    }
  }
  const x = new Array(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = M[r]![n]!;
    for (let c = r + 1; c < n; c++) s -= M[r]![c]! * x[c]!;
    x[r] = s / M[r]![r]!;
  }
  return x;
}
