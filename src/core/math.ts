/**
 * Coordinate system: y is up, the floor is the x-z plane, units are metres.
 * `yaw` is the heading in radians, measured from +x toward +z.
 * `pitch` is the climb angle in radians (positive = going up).
 */
export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface Pose {
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
}

export const vec3 = (x = 0, y = 0, z = 0): Vec3 => ({ x, y, z });

export const pose = (): Pose => ({ x: 0, y: 0, z: 0, yaw: 0, pitch: 0 });

export const DEG = Math.PI / 180;

export function setPose(out: Pose, x: number, y: number, z: number, yaw = 0, pitch = 0): Pose {
  out.x = x;
  out.y = y;
  out.z = z;
  out.yaw = yaw;
  out.pitch = pitch;
  return out;
}

/** A rigid placement in the world: an origin and a heading. Used to place equipment. */
export interface Frame {
  origin: Vec3;
  yaw: number;
}

/** Transform a point given in a frame's local coordinates into world coordinates. */
export function toWorld(frame: Frame, lx: number, ly: number, lz: number, out: Pose, localYaw = 0): Pose {
  const c = Math.cos(frame.yaw);
  const s = Math.sin(frame.yaw);
  out.x = frame.origin.x + lx * c - lz * s;
  out.y = frame.origin.y + ly;
  out.z = frame.origin.z + lx * s + lz * c;
  out.yaw = frame.yaw + localYaw;
  out.pitch = 0;
  return out;
}

export function distance(a: Vec3, b: Vec3): number {
  return Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
}
