// Small 3D helpers for the arm: 3×3 rotations (row-major, 9 numbers), poses,
// roll-pitch-yaw angles and quaternions. No DOM, no three.js.

/** A point or vector in metres, `[x, y, z]`. */
export type Vec3 = [number, number, number];

/** A rotation matrix, row-major: `[r00, r01, r02, r10, r11, r12, r20, r21, r22]`. Its columns are the axes of the rotated frame. */
export type Mat3 = [number, number, number, number, number, number, number, number, number];

/** Where a frame is and which way it points: a position in metres and a rotation matrix. */
export interface ArmPose {
  position: Vec3;
  rotation: Mat3;
}

export const IDENTITY: Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];

export function mul(a: Mat3, b: Mat3): Mat3 {
  const r = new Array(9) as Mat3;
  for (let i = 0; i < 3; i++)
    for (let j = 0; j < 3; j++) r[i * 3 + j] = a[i * 3]! * b[j]! + a[i * 3 + 1]! * b[3 + j]! + a[i * 3 + 2]! * b[6 + j]!;
  return r;
}

export function transpose(a: Mat3): Mat3 {
  return [a[0], a[3], a[6], a[1], a[4], a[7], a[2], a[5], a[8]];
}

export function apply(a: Mat3, v: Vec3): Vec3 {
  return [a[0] * v[0] + a[1] * v[1] + a[2] * v[2], a[3] * v[0] + a[4] * v[1] + a[5] * v[2], a[6] * v[0] + a[7] * v[1] + a[8] * v[2]];
}

export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
export const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const norm = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);

export function rotX(t: number): Mat3 {
  const c = Math.cos(t);
  const s = Math.sin(t);
  return [1, 0, 0, 0, c, -s, 0, s, c];
}
export function rotY(t: number): Mat3 {
  const c = Math.cos(t);
  const s = Math.sin(t);
  return [c, 0, s, 0, 1, 0, -s, 0, c];
}
export function rotZ(t: number): Mat3 {
  const c = Math.cos(t);
  const s = Math.sin(t);
  return [c, -s, 0, s, c, 0, 0, 0, 1];
}

/** Pose `a` followed by pose `b` given in `a`'s frame. */
export function compose(a: ArmPose, b: ArmPose): ArmPose {
  return { position: add(a.position, apply(a.rotation, b.position)), rotation: mul(a.rotation, b.rotation) };
}

/** The inverse of a pose. */
export function invert(a: ArmPose): ArmPose {
  const rt = transpose(a.rotation);
  return { position: scale(apply(rt, a.position), -1), rotation: rt };
}

/**
 * A rotation from roll, pitch and yaw in radians, about the fixed X, Y and Z
 * axes in that order: `Rz(yaw) · Ry(pitch) · Rx(roll)`.
 */
export function rotationFromRpy(roll: number, pitch: number, yaw: number): Mat3 {
  return mul(rotZ(yaw), mul(rotY(pitch), rotX(roll)));
}

/** Roll, pitch and yaw in radians of a rotation (the inverse of `rotationFromRpy`); pitch is in [−π/2, π/2]. */
export function rpyOf(r: Mat3): Vec3 {
  const sp = Math.max(-1, Math.min(1, -r[6]));
  const pitch = Math.asin(sp);
  if (Math.abs(sp) > 1 - 1e-12) {
    // Gimbal lock: only roll ± yaw is defined; give it all to yaw.
    return [0, pitch, Math.atan2(-r[1], r[4])];
  }
  return [Math.atan2(r[7], r[8]), pitch, Math.atan2(r[3], r[0])];
}

/** A unit quaternion `[w, x, y, z]` for a rotation, with w ≥ 0. */
export function quaternionOf(r: Mat3): [number, number, number, number] {
  const [m00, m01, m02, m10, m11, m12, m20, m21, m22] = r;
  const tr = m00 + m11 + m22;
  let w: number;
  let x: number;
  let y: number;
  let z: number;
  if (tr > 0) {
    const s = Math.sqrt(tr + 1) * 2;
    w = s / 4;
    x = (m21 - m12) / s;
    y = (m02 - m20) / s;
    z = (m10 - m01) / s;
  } else if (m00 > m11 && m00 > m22) {
    const s = Math.sqrt(1 + m00 - m11 - m22) * 2;
    w = (m21 - m12) / s;
    x = s / 4;
    y = (m01 + m10) / s;
    z = (m02 + m20) / s;
  } else if (m11 > m22) {
    const s = Math.sqrt(1 + m11 - m00 - m22) * 2;
    w = (m02 - m20) / s;
    x = (m01 + m10) / s;
    y = s / 4;
    z = (m12 + m21) / s;
  } else {
    const s = Math.sqrt(1 + m22 - m00 - m11) * 2;
    w = (m10 - m01) / s;
    x = (m02 + m20) / s;
    y = (m12 + m21) / s;
    z = s / 4;
  }
  const n = Math.hypot(w, x, y, z);
  const k = w < 0 ? -1 / n : 1 / n;
  return [w * k, x * k, y * k, z * k];
}

/** The rotation of a unit quaternion `[w, x, y, z]`. */
export function rotationOfQuaternion([w, x, y, z]: readonly [number, number, number, number]): Mat3 {
  return [
    1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y),
    2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x),
    2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y),
  ];
}

/** The angle in radians of the rotation that takes `a` to `b` (0 to π). */
export function angleBetween(a: Mat3, b: Mat3): number {
  const r = mul(transpose(a), b);
  return Math.acos(Math.max(-1, Math.min(1, (r[0] + r[4] + r[8] - 1) / 2)));
}

/** Rotation part of the way from `a` to `b` (u from 0 to 1), along the shortest arc. */
export function slerp(a: Mat3, b: Mat3, u: number): Mat3 {
  const qa = quaternionOf(a);
  let qb = quaternionOf(b);
  let d = qa[0] * qb[0] + qa[1] * qb[1] + qa[2] * qb[2] + qa[3] * qb[3];
  if (d < 0) {
    qb = [-qb[0], -qb[1], -qb[2], -qb[3]];
    d = -d;
  }
  if (d > 1 - 1e-12) return u < 0.5 ? a : b;
  const th = Math.acos(Math.min(1, d));
  const s = Math.sin(th);
  const ka = Math.sin((1 - u) * th) / s;
  const kb = Math.sin(u * th) / s;
  return rotationOfQuaternion([ka * qa[0] + kb * qb[0], ka * qa[1] + kb * qb[1], ka * qa[2] + kb * qb[2], ka * qa[3] + kb * qb[3]]);
}

/** Rotation error as a vector (axis × angle) that turns `from` into `to`, in the base frame. */
export function rotationError(from: Mat3, to: Mat3): Vec3 {
  const r = mul(to, transpose(from));
  const c = Math.max(-1, Math.min(1, (r[0] + r[4] + r[8] - 1) / 2));
  const th = Math.acos(c);
  const v: Vec3 = [r[7] - r[5], r[2] - r[6], r[3] - r[1]];
  if (th < 1e-9) return scale(v, 0.5);
  if (Math.PI - th < 1e-6) {
    // Near a half turn: take the axis from the diagonal.
    const xx = Math.sqrt(Math.max(0, (r[0] + 1) / 2));
    const yy = Math.sqrt(Math.max(0, (r[4] + 1) / 2));
    const zz = Math.sqrt(Math.max(0, (r[8] + 1) / 2));
    let axis: Vec3 = xx >= yy && xx >= zz ? [xx, (r[1] + r[3]) / (4 * xx), (r[2] + r[6]) / (4 * xx)] : yy >= zz ? [(r[1] + r[3]) / (4 * yy), yy, (r[5] + r[7]) / (4 * yy)] : [(r[2] + r[6]) / (4 * zz), (r[5] + r[7]) / (4 * zz), zz];
    axis = scale(axis, 1 / norm(axis));
    return scale(axis, th);
  }
  return scale(v, th / (2 * Math.sin(th)));
}

/** The tool pointing straight down (its z axis along base −z) at `position`, turned `yaw` radians about the vertical. */
export function toolDown(position: Vec3, yaw = 0): ArmPose {
  return { position: [position[0], position[1], position[2]], rotation: mul(rotZ(yaw), rotX(Math.PI)) };
}
