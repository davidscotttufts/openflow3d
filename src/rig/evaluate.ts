// A rig at one moment: every joint's value and its part's move. A pure
// function of the rig, the time and the signals; nothing is remembered.
import { driverValue, pathLength, pathPoint, type RigSignals } from './driver.js';
import { type RigTransform, axisAngle, composeTransforms, identityTransform, norm, rotate, scale, sub } from './math.js';
import { partPath } from './parts.js';
import type { Rig, RigJoint, RigJointType, RigQuat, RigVec3 } from './spec.js';

/** What `evaluateRig` is given. */
export interface EvaluateRigOptions {
  /** The time in seconds, for keyframed drivers. Default 0. It must be finite. */
  t?: number;
  /** Named numbers for signal drivers. */
  signals?: RigSignals;
  /**
   * Values by joint id, used in place of that joint's driver: a slider in an
   * editor, or a timeline's value for the joint. Limits still apply.
   */
  values?: RigSignals;
}

/** One joint at one moment. */
export interface RigJointPose {
  id: string;
  /** The part, as a list of names. */
  part: string[];
  /** The joint it rides on. */
  parent?: string;
  type: RigJointType;
  /** The joint's value, inside its limits: metres or degrees. */
  value: number;
  /** What the driver asked for, before the limits. Equal to `value` unless the joint was clamped. */
  wanted: number;
  /**
   * How this joint alone moves its part from where the model has it, in the
   * coordinates of the part's parent node: turn by `quaternion`, then shift
   * by `translation`. Use it when the model nests the parts as the rig does.
   */
  translation: RigVec3;
  quaternion: RigQuat;
  /**
   * The same with the move of every joint it rides on: use it when the
   * model's parts are siblings (a flat export), so nothing carries a part
   * along with its parent.
   */
  total: RigTransform;
}

/** A rig at one moment. */
export interface RigPose {
  t: number;
  /** Every joint, a parent always before the joints that ride on it; otherwise in the file's order. */
  joints: RigJointPose[];
  /** Signals a driver names that were not given (or were not finite numbers), sorted. Their joints are at rest. */
  missing: string[];
}

const clampTo = (v: number, min: number | undefined, max: number | undefined) => (min !== undefined && v < min ? min : max !== undefined && v > max ? max : v);

function ownTransform(j: RigJoint, value: number, rest: number): RigTransform {
  const delta = value - rest;
  if (j.type === 'fixed' || delta === 0) return identityTransform();
  if (j.type === 'prismatic') {
    if (j.driver?.type === 'path') return { translation: sub(pathPoint(j.driver.points, value), pathPoint(j.driver.points, rest)), quaternion: [0, 0, 0, 1] };
    const axis = j.axis!;
    return { translation: scale(axis, delta / norm(axis)), quaternion: [0, 0, 0, 1] };
  }
  const quaternion = axisAngle(j.axis!, delta);
  const origin = j.origin ?? [0, 0, 0];
  return { translation: sub(origin, rotate(quaternion, origin)), quaternion };
}

/**
 * A rig at one moment: each joint's value from its driver (or from `values`),
 * kept inside its limits, and the move of its part, a parent before the
 * joints that ride on it.
 *
 * It is a pure function: the same rig, time and signals give the same pose,
 * in any order of calls, and the order of the joints in the file does not
 * change any joint's result. A joint with no driver, or whose signal is not
 * given, is at its rest value. `t` must be a finite number (a RangeError
 * otherwise). The rig is not checked here: run `validateRig` first.
 */
export function evaluateRig(rig: Pick<Rig, 'joints'>, options: EvaluateRigOptions = {}): RigPose {
  const t = options.t ?? 0;
  if (typeof t !== 'number' || !Number.isFinite(t)) throw new RangeError(`evaluateRig: t must be a finite number of seconds, got ${String(t)}`);
  const byId = new Map<string, RigJoint>();
  for (const j of rig.joints) byId.set(j.id, j);
  const done = new Map<string, RigJointPose>();
  const open = new Set<string>();
  const joints: RigJointPose[] = [];
  const missing = new Set<string>();

  const pose = (j: RigJoint): RigJointPose => {
    const made = done.get(j.id);
    if (made) return made;
    if (open.has(j.id)) throw new Error(`evaluateRig: joint "${j.id}" rides on itself through its parents (validateRig reports this)`);
    open.add(j.id);
    let above: RigJointPose | undefined;
    if (j.parent !== undefined) {
      const p = byId.get(j.parent);
      if (!p) throw new Error(`evaluateRig: joint "${j.id}" has an unknown parent "${j.parent}" (validateRig reports this)`);
      above = pose(p);
    }
    const rest = j.type === 'fixed' ? 0 : (j.rest ?? 0);
    let wanted = rest;
    if (j.type !== 'fixed') {
      const given = options.values ? driverValue({ type: 'signal', signal: j.id }, t, options.values).value : undefined;
      if (given !== undefined) wanted = given;
      else if (j.driver) {
        const d = driverValue(j.driver, t, options.signals);
        if (d.missing !== undefined) missing.add(d.missing);
        if (d.value !== undefined) wanted = d.value;
      }
    }
    let value = j.type === 'continuous' ? wanted : clampTo(wanted, j.limits?.min, j.limits?.max);
    if (j.type === 'prismatic' && j.driver?.type === 'path') value = clampTo(value, 0, pathLength(j.driver.points));
    const own = ownTransform(j, value, rest);
    const out: RigJointPose = {
      id: j.id,
      part: partPath(j.part),
      ...(j.parent !== undefined ? { parent: j.parent } : {}),
      type: j.type,
      value,
      wanted,
      translation: own.translation,
      quaternion: own.quaternion,
      total: above ? composeTransforms(above.total, own) : { translation: [...own.translation], quaternion: [...own.quaternion] },
    };
    open.delete(j.id);
    done.set(j.id, out);
    joints.push(out);
    return out;
  };
  for (const j of rig.joints) pose(j);
  return { t, joints, missing: [...missing].sort() };
}

/** A joint a pose kept inside its limits. */
export interface RigClamp {
  id: string;
  /** What the driver asked for. */
  wanted: number;
  /** What the joint was given. */
  value: number;
  /** Which end stopped it. */
  limit: 'min' | 'max';
}

/** The joints of a pose that were stopped by a limit, in the pose's order. Empty when every joint got what its driver asked for. */
export function clampedJoints(pose: Pick<RigPose, 'joints'>): RigClamp[] {
  return pose.joints.filter((j) => j.wanted !== j.value).map((j) => ({ id: j.id, wanted: j.wanted, value: j.value, limit: j.wanted < j.value ? ('min' as const) : ('max' as const) }));
}

/** The values of a pose by joint id. */
export function jointValues(pose: Pick<RigPose, 'joints'>): Record<string, number> {
  const out: Record<string, number> = Object.create(null) as Record<string, number>;
  for (const j of pose.joints) out[j.id] = j.value;
  return out;
}
