// Rotations for joints: axis and angle to a quaternion, and what a rigid
// move does to a point. The vector arithmetic is src/kinematics/math.ts's.
import { add, cross, norm, scale, sub } from '../kinematics/math.js';
import type { RigQuat, RigVec3 } from './spec.js';

export { add, norm, scale, sub };

const RAD = Math.PI / 180;

/** The rotation of `degrees` about `axis` (any length but zero), right-handed. */
export function axisAngle(axis: RigVec3, degrees: number): RigQuat {
  const n = norm(axis);
  const h = (degrees * RAD) / 2;
  const s = Math.sin(h) / n;
  return [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(h)];
}

/** The rotation that does `b` first and `a` second. */
export function mulQuat(a: RigQuat, b: RigQuat): RigQuat {
  const [ax, ay, az, aw] = a;
  const [bx, by, bz, bw] = b;
  return [aw * bx + ax * bw + ay * bz - az * by, aw * by - ax * bz + ay * bw + az * bx, aw * bz + ax * by - ay * bx + az * bw, aw * bw - ax * bx - ay * by - az * bz];
}

/** `v` turned by the unit quaternion `q`. */
export function rotate(q: RigQuat, v: RigVec3): RigVec3 {
  const u: RigVec3 = [q[0], q[1], q[2]];
  const t = scale(cross(u, v), 2);
  return add(add(v, scale(t, q[3])), cross(u, t));
}

/** A rigid move: turn by `quaternion`, then shift by `translation`. */
export interface RigTransform {
  translation: RigVec3;
  quaternion: RigQuat;
}

/** The move that does `b` first and `a` second. */
export function composeTransforms(a: RigTransform, b: RigTransform): RigTransform {
  return { translation: add(a.translation, rotate(a.quaternion, b.translation)), quaternion: mulQuat(a.quaternion, b.quaternion) };
}

/** The move that changes nothing. */
export const identityTransform = (): RigTransform => ({ translation: [0, 0, 0], quaternion: [0, 0, 0, 1] });
