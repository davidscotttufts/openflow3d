import type { Pose, Vec3 } from '../core/math.js';

/**
 * Pure pose math behind `loadMotion` (no three.js, no simulation): eases and
 * chord headings, so the drawing rules can be tested on their own.
 */

/** 0 → 0, 1 → 1, flat at both ends (clamped outside 0..1). */
export function smoothstep(u: number): number {
  const v = u <= 0 ? 0 : u >= 1 ? 1 : u;
  return v * v * (3 - 2 * v);
}

/** An angle in radians brought into (-π, π]. */
export function wrapAngle(a: number): number {
  const t = Math.PI * 2;
  const r = a - t * Math.floor((a + Math.PI) / t);
  return r === -Math.PI ? Math.PI : r;
}

/** The point `d` metres from `p` along its heading (back for a negative `d`). */
export function along(p: Pose, d: number, out: Vec3): Vec3 {
  const c = Math.cos(p.pitch);
  out.x = p.x + d * Math.cos(p.yaw) * c;
  out.y = p.y + d * Math.sin(p.pitch);
  out.z = p.z + d * Math.sin(p.yaw) * c;
  return out;
}

/**
 * Point `out`'s heading (yaw, pitch) from `back` to `front`, as a load resting
 * on both points would lie. Leaves `out` as it is when the points meet.
 */
export function chordHeading(back: Vec3, front: Vec3, out: Pose): Pose {
  const dx = front.x - back.x;
  const dy = front.y - back.y;
  const dz = front.z - back.z;
  const h = Math.hypot(dx, dz);
  if (h + Math.abs(dy) > 1e-9) {
    out.yaw = Math.atan2(dz, dx);
    out.pitch = Math.atan2(dy, h);
  }
  return out;
}

/**
 * Ease from one pose into a moving one: `to` plus what `from` differed from
 * `start` (the moving pose where the ease began), fading out with
 * `smoothstep(u)`. At u = 0 it is `from`, at u ≥ 1 it is `to`. Headings take
 * the short way round. Writes `out` (which may be `to`).
 */
export function easeFrom(from: Pose, start: Pose, to: Pose, u: number, out: Pose): Pose {
  const k = 1 - smoothstep(u);
  out.x = to.x + (from.x - start.x) * k;
  out.y = to.y + (from.y - start.y) * k;
  out.z = to.z + (from.z - start.z) * k;
  out.yaw = to.yaw + wrapAngle(from.yaw - start.yaw) * k;
  out.pitch = to.pitch + (from.pitch - start.pitch) * k;
  return out;
}
