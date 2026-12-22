// Timed arm moves: synchronised point-to-point joint moves, straight-line tool
// moves, waits, and a pick-and-place cycle built from them. Each gives its time
// and a sampled trajectory of joint angles.
import { type ArmPose, type Vec3, angleBetween, norm, slerp, sub, toolDown } from './math.js';
import { type KinematicArm, KinematicsError, checkPose } from './arm.js';
import { Profile, type ProfileKind } from './profile.js';

/** Joint angles (radians) at a time (seconds from the start of the motion). */
export interface MotionSample {
  t: number;
  q: number[];
}

/** A named part of a motion: when it starts and how long it takes, in seconds. */
export interface MotionPhase {
  name: string;
  start: number;
  duration: number;
}

/** A timed arm motion: its length in seconds, its phases, joint samples (first at 0, last at `duration`) and the joint angles it ends at. */
export interface Motion {
  duration: number;
  phases: MotionPhase[];
  samples: MotionSample[];
  end: number[];
}

/** Options of `moveJoints` and `moveTo`. */
export interface JointMoveOptions {
  /** `trapezoid` (default) or `s-curve` (needs a jerk limit on every joint). */
  profile?: ProfileKind;
  /** Seconds between samples. Default 0.02. */
  dt?: number;
  /** The phase name. Default "move". */
  name?: string;
}

/** Options of `moveLinear`. */
export interface LinearMoveOptions {
  /** Top tool speed, m/s. Default 0.5. */
  speed?: number;
  /** Tool acceleration, m/s². Default 2. */
  acceleration?: number;
  /** Top turning speed of the tool, rad/s. Default π. */
  rotationSpeed?: number;
  /** Turning acceleration of the tool, rad/s². Default 4π. */
  rotationAcceleration?: number;
  /** Longest step between samples along the path, metres. Default 0.005. */
  step?: number;
  /** Longest time between samples, seconds. Default 0.02. */
  dt?: number;
  /** The phase name. Default "linear". */
  name?: string;
}

function positive(where: string, v: unknown, def: number): number {
  if (v === undefined) return def;
  if (!(typeof v === 'number' && Number.isFinite(v) && v > 0)) throw new KinematicsError(`${where} must be a number above 0, got ${JSON.stringify(v) ?? String(v)}`, 'invalid');
  return v;
}
function nonNegative(where: string, v: unknown, def: number): number {
  if (v === undefined) return def;
  if (!(typeof v === 'number' && Number.isFinite(v) && v >= 0)) throw new KinematicsError(`${where} must be a number, 0 or more, got ${JSON.stringify(v) ?? String(v)}`, 'invalid');
  return v;
}

/**
 * A synchronised point-to-point move from joint angles `from` to `to`: every
 * joint starts and stops together. Each joint's shortest move within its
 * limits is worked out; the slowest sets the time, and the others are
 * stretched to the same time by lowering their top speed (so none goes past
 * its limits).
 */
export function moveJoints(arm: KinematicArm, from: readonly number[], to: readonly number[], opts: JointMoveOptions = {}): Motion {
  arm.checkJoints(from, 'from');
  arm.checkJoints(to, 'to');
  const kind = opts.profile ?? 'trapezoid';
  if (kind !== 'trapezoid' && kind !== 's-curve') throw new KinematicsError(`moveJoints: profile must be "trapezoid" or "s-curve", got ${JSON.stringify(kind)}`, 'invalid');
  if (kind === 's-curve') arm.joints.forEach((j, i) => {
    if (j.jerk === undefined) throw new KinematicsError(`${arm.name}: an S-curve move needs a jerk limit on every joint; joints[${i}] has none`, 'invalid');
  });
  const dt = positive('moveJoints: dt', opts.dt, 0.02);
  const d = to.map((x, i) => x - from[i]!);
  const T = Math.max(...d.map((x, i) => Profile.minTime(kind, Math.abs(x), arm.joints[i]!)));
  const profiles = d.map((x, i) => Profile.make(kind, Math.abs(x), arm.joints[i]!, T));
  const at = (t: number) => (t >= T ? [...to] : from.map((x, i) => x + Math.sign(d[i]!) * profiles[i]!.at(t).p));
  const samples: MotionSample[] = [];
  const n = Math.max(1, Math.ceil(T / dt - 1e-9));
  for (let k = 0; k <= n; k++) {
    const t = k === n ? T : k * (T / n);
    samples.push({ t, q: at(t) });
  }
  if (T === 0) samples.length = 1;
  return { duration: T, phases: [{ name: opts.name ?? 'move', start: 0, duration: T }], samples, end: [...to] };
}

/** A point-to-point joint move from `from` to the joint angles nearest `from` that put the tool at `target`. */
export function moveTo(arm: KinematicArm, from: readonly number[], target: ArmPose, opts: JointMoveOptions = {}): Motion {
  arm.checkJoints(from, 'from');
  return moveJoints(arm, from, arm.inverse(target, { near: from }), opts);
}

/**
 * A straight-line tool move from where the joints `from` put the tool to
 * `target`: the position along a straight line and the direction turning
 * evenly, with a trapezoidal speed profile along the path. The path is
 * sampled every `step` metres (and every degree of turn) with inverse
 * kinematics at each sample, nearest the one before. The time is then
 * stretched until every joint's speed and acceleration, measured between the
 * samples, are within its limits. Throws a `KinematicsError` (`reason:
 * "path"`) when a point on the line is out of reach, or the line passes so
 * close to a singularity that a joint would jump.
 */
export function moveLinear(arm: KinematicArm, from: readonly number[], target: ArmPose, opts: LinearMoveOptions = {}): Motion {
  arm.checkJoints(from, 'from');
  const goal = checkPose('moveLinear: target', target);
  const v = positive('moveLinear: speed', opts.speed, 0.5);
  const a = positive('moveLinear: acceleration', opts.acceleration, 2);
  const w = positive('moveLinear: rotationSpeed', opts.rotationSpeed, Math.PI);
  const al = positive('moveLinear: rotationAcceleration', opts.rotationAcceleration, 4 * Math.PI);
  const step = positive('moveLinear: step', opts.step, 0.005);
  const dt = positive('moveLinear: dt', opts.dt, 0.02);
  const name = opts.name ?? 'linear';
  const start = arm.forward(from);
  const delta = sub(goal.position, start.position);
  const L = norm(delta);
  const th = angleBetween(start.rotation, goal.rotation);
  if (L < 1e-12 && th < 1e-12) return { duration: 0, phases: [{ name, start: 0, duration: 0 }], samples: [{ t: 0, q: [...from] }], end: [...from] };
  // One shape for position and turn: the path parameter s goes 0 → 1.
  const vs = Math.min(L > 0 ? v / L : Infinity, th > 0 ? w / th : Infinity);
  const as = Math.min(L > 0 ? a / L : Infinity, th > 0 ? al / th : Infinity);
  const prof = Profile.make('trapezoid', 1, { velocity: vs, acceleration: as });
  const T0 = prof.duration;
  const n = Math.max(4, Math.ceil(T0 / dt - 1e-9), Math.ceil(L / step - 1e-9), Math.ceil(th / (Math.PI / 180) - 1e-9));
  const h = T0 / n;
  const qs: number[][] = [[...from]];
  for (let k = 1; k <= n; k++) {
    const s = k === n ? 1 : prof.at(k * h).p;
    const pose: ArmPose = { position: [start.position[0] + delta[0] * s, start.position[1] + delta[1] * s, start.position[2] + delta[2] * s] as Vec3, rotation: k === n ? goal.rotation : slerp(start.rotation, goal.rotation, s) };
    const prev = qs[k - 1]!;
    const sol = arm.solutions(pose, { near: prev })[0];
    const where = `${Math.round(s * 100)}% of the way`;
    if (!sol) throw new KinematicsError(`${arm.name}: straight-line move "${name}" leaves the reach of the arm or its joint limits at ${where}, at [${pose.position.map((x) => Math.round(x * 1e4) / 1e4).join(', ')}]`, 'path');
    // The previous sample and this one are a few millimetres apart; a big joint change means a singularity or a change of arm configuration.
    for (let i = 0; i < 6; i++) {
      const jump = Math.abs(sol[i]! - prev[i]!);
      if (jump > 0.35) throw new KinematicsError(`${arm.name}: straight-line move "${name}" passes too close to a singularity at ${where}: joint ${i + 1} would turn ${Math.round((jump * 180) / Math.PI)}° in one step`, 'path');
    }
    qs.push(sol);
  }
  // Joint speeds and accelerations between samples; stretch time until all are within limits.
  let k2 = 1;
  for (let i = 0; i < 6; i++) {
    const J = arm.joints[i]!;
    for (let k = 0; k < n; k++) {
      const vel = Math.abs(qs[k + 1]![i]! - qs[k]![i]!) / h;
      k2 = Math.max(k2, (vel / J.velocity) ** 2);
      if (k > 0) {
        const acc = Math.abs(qs[k + 1]![i]! - 2 * qs[k]![i]! + qs[k - 1]![i]!) / (h * h);
        k2 = Math.max(k2, acc / J.acceleration);
      }
    }
  }
  const stretch = Math.sqrt(k2);
  const T = T0 * stretch;
  const samples = qs.map((q, k) => ({ t: k === n ? T : k * h * stretch, q }));
  return { duration: T, phases: [{ name, start: 0, duration: T }], samples, end: [...qs[n]!] };
}

/** Holding still at joint angles `q` for `seconds` (a grip or a release). */
export function dwell(q: readonly number[], seconds: number, name = 'wait'): Motion {
  const s = nonNegative(`dwell "${name}": seconds`, seconds, 0);
  const samples = s > 0 ? [{ t: 0, q: [...q] }, { t: s, q: [...q] }] : [{ t: 0, q: [...q] }];
  return { duration: s, phases: [{ name, start: 0, duration: s }], samples, end: [...q] };
}

/** Motions one after the other, as one motion. */
export function joinMotions(motions: readonly Motion[]): Motion {
  if (!motions.length) throw new KinematicsError('joinMotions: give at least one motion', 'invalid');
  const out: Motion = { duration: 0, phases: [], samples: [], end: [] };
  for (const m of motions) {
    const t0 = out.duration;
    for (const p of m.phases) out.phases.push({ name: p.name, start: t0 + p.start, duration: p.duration });
    for (const s of m.samples) {
      const last = out.samples.at(-1);
      if (last && Math.abs(last.t - (t0 + s.t)) < 1e-12) continue;
      out.samples.push({ t: t0 + s.t, q: [...s.q] });
    }
    out.duration = t0 + m.duration;
    out.end = [...m.end];
  }
  return out;
}

/** Joint angles of a motion at time `t`, straight between samples (clamped to the start and end). */
export function motionAt(motion: Motion, t: number): number[] {
  const s = motion.samples;
  if (!s.length) throw new KinematicsError('motionAt: the motion has no samples', 'invalid');
  if (!(t > s[0]!.t)) return [...s[0]!.q];
  if (t >= s.at(-1)!.t) return [...s.at(-1)!.q];
  let lo = 0;
  let hi = s.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (s[mid]!.t <= t) lo = mid;
    else hi = mid;
  }
  const a = s[lo]!;
  const b = s[hi]!;
  const u = (t - a.t) / (b.t - a.t);
  return a.q.map((x, i) => x + (b.q[i]! - x) * u);
}

/** A pick point or place point: a tool pose, or a position where the tool points straight down. */
export type ToolTarget = ArmPose | Vec3;

/** Options of `pickAndPlace`. */
export interface PickAndPlaceOptions {
  /** Joint angles at the start. */
  from: readonly number[];
  /** Where the tool grips, in the arm's base frame. */
  pick: ToolTarget;
  /** Where the tool lets go. */
  place: ToolTarget;
  /** Height above the pick and place points where the straight-line moves start and end, metres. Default 0.1. */
  approach?: number;
  /** Seconds to grip. Default 0.3. */
  gripTime?: number;
  /** Seconds to let go. Default 0.2. */
  releaseTime?: number;
  /** The shape of the joint moves. Default "trapezoid". */
  profile?: ProfileKind;
  /** The straight-line moves up and down. */
  linear?: Omit<LinearMoveOptions, 'name'>;
  /** Seconds between samples of the joint moves. Default 0.02. */
  dt?: number;
}

/** A tool target as a pose (a bare position points the tool straight down). */
export function targetPose(where: string, t: ToolTarget): ArmPose {
  if (Array.isArray(t)) {
    if (t.length !== 3 || !t.every((x) => typeof x === 'number' && Number.isFinite(x))) throw new KinematicsError(`${where} must be [x, y, z] in metres or a pose, got ${JSON.stringify(t)}`, 'invalid');
    return toolDown(t as Vec3);
  }
  return checkPose(where, t);
}

const raised = (p: ArmPose, h: number): ArmPose => ({ position: [p.position[0], p.position[1], p.position[2] + h], rotation: p.rotation });

/**
 * One pick-and-place cycle, in eight phases: `approach` (a joint move to above
 * the pick point), `descend` (straight down), `grip` (wait), `lift` (straight
 * up), `move` (a joint move to above the place point), `lower`, `release` and
 * `retract`. Its `duration` is the sum of the phases. The arm ends above the
 * place point.
 */
export function pickAndPlace(arm: KinematicArm, opts: PickAndPlaceOptions): Motion {
  if (!opts || typeof opts !== 'object') throw new KinematicsError('pickAndPlace: options must be an object with from, pick and place', 'invalid');
  arm.checkJoints(opts.from, 'pickAndPlace: from');
  const pick = targetPose('pickAndPlace: pick', opts.pick);
  const place = targetPose('pickAndPlace: place', opts.place);
  const h = nonNegative('pickAndPlace: approach', opts.approach, 0.1);
  const grip = nonNegative('pickAndPlace: gripTime', opts.gripTime, 0.3);
  const release = nonNegative('pickAndPlace: releaseTime', opts.releaseTime, 0.2);
  const ptp = { ...(opts.profile && { profile: opts.profile }), ...(opts.dt !== undefined && { dt: opts.dt }) };
  const lin = opts.linear ?? {};
  const parts: Motion[] = [];
  const next = (m: Motion) => (parts.push(m), m.end);
  let q = next(moveTo(arm, opts.from, raised(pick, h), { ...ptp, name: 'approach' }));
  q = next(moveLinear(arm, q, pick, { ...lin, name: 'descend' }));
  q = next(dwell(q, grip, 'grip'));
  q = next(moveLinear(arm, q, raised(pick, h), { ...lin, name: 'lift' }));
  q = next(moveTo(arm, q, raised(place, h), { ...ptp, name: 'move' }));
  q = next(moveLinear(arm, q, place, { ...lin, name: 'lower' }));
  q = next(dwell(q, release, 'release'));
  next(moveLinear(arm, q, raised(place, h), { ...lin, name: 'retract' }));
  return joinMotions(parts);
}
