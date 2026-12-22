// Camera geometry with no DOM and no three.js: where a camera is and which way
// it looks (its pose), its lens as pinhole intrinsics with optional
// distortion, and projecting points into its picture and pixels back out.
//
// Conventions (the same as openflow3d/synth's frame metadata): pixels have
// u to the right and v down from the top-left corner; a point at camera
// coordinates (x right, y down, z ahead) lands at u = fx·x/z + cx,
// v = fy·y/z + cy before distortion. From a field of view:
// fy = height / 2 / tan(fov / 2), fx = fy, cx = width / 2, cy = height / 2.
import type { Simulation } from '../core/simulation.js';
import { Fleet } from '../core/equipment/fleet.js';
import { StorageAisle } from '../core/equipment/storage.js';
import type { CameraPoint, CameraSpec, DistortionSpec } from './spec.js';

const DEG = Math.PI / 180;

/** Pinhole intrinsics, in pixels. */
export interface Intrinsics {
  fx: number;
  fy: number;
  cx: number;
  cy: number;
  width: number;
  height: number;
}

/** A camera's lens as used for drawing and projecting: intrinsics, distortion (or null) and the near distance. */
export interface CameraLens extends Intrinsics {
  distortion: DistortionSpec | null;
  near: number;
}

/** Where a camera is and which way it looks: position in metres, pan, tilt and roll in degrees (as in the cameras file). */
export interface CameraPose {
  position: CameraPoint;
  pan: number;
  tilt: number;
  roll: number;
}

/** A pose's unit axes in the world: right, up (in the picture) and forward (the line of sight). */
export interface CameraAxes {
  right: CameraPoint;
  up: CameraPoint;
  forward: CameraPoint;
}

/** Default lens: 60° vertical field of view on 1920 × 1080. */
export const DEFAULT_LENS = { fov: 60, width: 1920, height: 1080, near: 0.1 } as const;
/** Default coverage range of a camera, metres. */
export const DEFAULT_RANGE = 30;

/** Intrinsics of a pinhole camera from its vertical field of view (degrees) and picture size (synth's convention). */
export function intrinsicsFromFov(fov: number, width: number, height: number): Intrinsics {
  if (!(fov > 0 && fov < 180)) throw new RangeError(`intrinsicsFromFov: fov must be degrees above 0 and below 180, got ${fov}`);
  if (!(width > 0 && height > 0)) throw new RangeError(`intrinsicsFromFov: width and height must be above 0, got ${width} × ${height}`);
  const fy = height / 2 / Math.tan((fov * DEG) / 2);
  return { fx: fy, fy, cx: width / 2, cy: height / 2, width, height };
}

/** The vertical field of view in degrees that a pinhole with these intrinsics covers (from the principal point to both edges). */
export function verticalFov(k: Intrinsics): number {
  return (Math.atan(k.cy / k.fy) + Math.atan((k.height - k.cy) / k.fy)) / DEG;
}

/** A camera's lens, with defaults filled in; `zoom` multiplies the focal lengths (a PTZ camera's zoom). */
export function lensOf(cam: Pick<CameraSpec, 'lens'>, zoom = 1): CameraLens {
  const l = cam.lens ?? {};
  const width = l.width ?? DEFAULT_LENS.width;
  const height = l.height ?? DEFAULT_LENS.height;
  const k = l.fx !== undefined && l.fy !== undefined ? { fx: l.fx, fy: l.fy, cx: l.cx ?? width / 2, cy: l.cy ?? height / 2, width, height } : intrinsicsFromFov(l.fov ?? DEFAULT_LENS.fov, width, height);
  if (!(zoom > 0)) throw new RangeError(`lensOf: zoom must be above 0, got ${zoom}`);
  return { ...k, fx: k.fx * zoom, fy: k.fy * zoom, distortion: l.distortion ?? null, near: l.near ?? DEFAULT_LENS.near };
}

/** True when a camera is sensitive: its own flag, else true for security cameras. */
export function isSensitive(cam: Pick<CameraSpec, 'kind' | 'sensitive'>): boolean {
  return cam.sensitive ?? cam.kind === 'security';
}

/** A camera's name for people: its name, else its id. */
export const cameraName = (cam: Pick<CameraSpec, 'id' | 'name'>): string => cam.name ?? cam.id;

/** Pan and tilt (degrees) that look from `from` toward `to`. Straight up or down keeps pan 0. */
export function aimAt(from: CameraPoint, to: CameraPoint): { pan: number; tilt: number } {
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  const dz = to[2] - from[2];
  const flat = Math.hypot(dx, dz);
  return { pan: flat > 1e-12 ? Math.atan2(dz, dx) / DEG : 0, tilt: Math.atan2(dy, flat) / DEG };
}

/**
 * The world axes of a pose. Forward is the line of sight; right is level
 * before roll (so looking straight down, right follows the pan); roll turns
 * right and up clockwise as seen from behind.
 */
export function poseAxes(p: Pick<CameraPose, 'pan' | 'tilt' | 'roll'>): CameraAxes {
  const a = p.pan * DEG;
  const t = p.tilt * DEG;
  const r = p.roll * DEG;
  const forward: CameraPoint = [Math.cos(t) * Math.cos(a), Math.sin(t), Math.cos(t) * Math.sin(a)];
  const right0: CameraPoint = [-Math.sin(a), 0, Math.cos(a)];
  // up = right × forward
  const up0: CameraPoint = [right0[1] * forward[2] - right0[2] * forward[1], right0[2] * forward[0] - right0[0] * forward[2], right0[0] * forward[1] - right0[1] * forward[0]];
  const c = Math.cos(r);
  const s = Math.sin(r);
  const right: CameraPoint = [right0[0] * c - up0[0] * s, right0[1] * c - up0[1] * s, right0[2] * c - up0[2] * s];
  const up: CameraPoint = [up0[0] * c + right0[0] * s, up0[1] * c + right0[1] * s, up0[2] * c + right0[2] * s];
  return { right, up, forward };
}

/**
 * The pose a camera has in its file, for a fixed or PTZ camera (`ptz` gives
 * the PTZ head's current pan and tilt; default the file's). An attached
 * camera needs the simulation: use `cameraPose`.
 */
export function staticPose(cam: CameraSpec, ptz?: { pan?: number; tilt?: number }): CameraPose {
  if (cam.mount?.type === 'attached') throw new Error(`camera "${cam.id}": it is attached to "${cam.mount.to}", so its pose needs the simulation (cameraPose(cam, sim))`);
  if (!cam.position) throw new Error(`camera "${cam.id}": no position`);
  const aim = cam.target ? aimAt(cam.position, cam.target) : { pan: cam.pan ?? 0, tilt: cam.tilt ?? 0 };
  return { position: [...cam.position], pan: ptz?.pan ?? aim.pan, tilt: ptz?.tilt ?? aim.tilt, roll: cam.roll ?? 0 };
}

/** Where a piece of equipment is now: an origin and a heading in radians, or null if `ref` names nothing that has one. */
export function equipmentFrame(sim: Simulation, ref: string): { x: number; y: number; z: number; yaw: number } | null {
  const parts = ref.split('/');
  const node = findNode(sim, parts[0]!);
  if (!node) return null;
  if (parts.length === 1) {
    const f = (node as { frame?: { origin: { x: number; y: number; z: number }; yaw: number } }).frame;
    return f ? { x: f.origin.x, y: f.origin.y, z: f.origin.z, yaw: f.yaw } : null;
  }
  if (node instanceof Fleet && parts.length === 2) {
    const v = node.vehicles[Number(parts[1])];
    return v && /^\d+$/.test(parts[1]!) ? { x: v.pos.x, y: v.pos.y, z: v.pos.z, yaw: v.yaw } : null;
  }
  if (node instanceof StorageAisle && parts.length === 3 && /^\d+$/.test(parts[2]!)) {
    const i = Number(parts[2]);
    const f = node.frame;
    const at = (lx: number, ly: number, lz: number) => ({ x: f.origin.x + lx * Math.cos(f.yaw) - lz * Math.sin(f.yaw), y: f.origin.y + ly, z: f.origin.z + lx * Math.sin(f.yaw) + lz * Math.cos(f.yaw), yaw: f.yaw });
    if (parts[1] === 'lift') {
      const l = node.liftStates()[i];
      return l ? at(node.liftX, l.y, l.z) : null;
    }
    if (parts[1] === 'shuttle') {
      const x = node.shuttlePositions()[i];
      return x === undefined ? null : at(x, node.levelY(i), 0);
    }
  }
  return null;
}

function findNode(sim: Simulation, id: string): object | undefined {
  for (const n of sim.nodes) if (n.id === id) return n;
  return sim.failable(id) as object | undefined;
}

/**
 * A camera's pose now. Fixed and PTZ cameras: as in the file (or the PTZ
 * head's `ptz`). Attached cameras: their offset and pan carried by the
 * equipment's frame in `sim` at its current time.
 */
export function cameraPose(cam: CameraSpec, sim?: Simulation | null, ptz?: { pan?: number; tilt?: number }): CameraPose {
  if (cam.mount?.type !== 'attached') return staticPose(cam, ptz);
  if (!sim) throw new Error(`camera "${cam.id}": it is attached to "${cam.mount.to}", so its pose needs the simulation`);
  const f = equipmentFrame(sim, cam.mount.to);
  if (!f) throw new Error(`camera "${cam.id}": mount.to "${cam.mount.to}" is not equipment in this simulation (a node id, <fleet>/<vehicle>, <aisle>/lift/<n> or <aisle>/shuttle/<level>)`);
  const [ox, oy, oz] = cam.mount.offset ?? [0, 0, 0];
  const c = Math.cos(f.yaw);
  const s = Math.sin(f.yaw);
  return { position: [f.x + ox * c - oz * s, f.y + oy, f.z + ox * s + oz * c], pan: f.yaw / DEG + (ptz?.pan ?? cam.pan ?? 0), tilt: ptz?.tilt ?? cam.tilt ?? 0, roll: cam.roll ?? 0 };
}

// ------------------------------------------------------------ distortion

/** Normalised pinhole coordinates (x right, y down, at depth 1) to distorted ones. Brown: OpenCV's model; fisheye: see `projectCamera`. */
export function distort(x: number, y: number, d: DistortionSpec | null): [number, number] {
  if (!d) return [x, y];
  if (d.model === 'fisheye') {
    const r = Math.hypot(x, y);
    if (r < 1e-12) return [x, y];
    const th = Math.atan(r);
    const s = fisheyeTheta(th, d) / r;
    return [x * s, y * s];
  }
  const { k1 = 0, k2 = 0, k3 = 0, p1 = 0, p2 = 0 } = d;
  const r2 = x * x + y * y;
  const radial = 1 + r2 * (k1 + r2 * (k2 + r2 * k3));
  return [x * radial + 2 * p1 * x * y + p2 * (r2 + 2 * x * x), y * radial + p1 * (r2 + 2 * y * y) + 2 * p2 * x * y];
}

const fisheyeTheta = (th: number, d: { k1?: number; k2?: number; k3?: number; k4?: number }): number => {
  const t2 = th * th;
  return th * (1 + t2 * ((d.k1 ?? 0) + t2 * ((d.k2 ?? 0) + t2 * ((d.k3 ?? 0) + t2 * (d.k4 ?? 0)))));
};

/**
 * Undo `distort` for a pinhole-style point (iteratively, to about 1e-12).
 * For a fisheye, the direction it returns is (x, y, z) unnormalised with z
 * possibly 0 or negative for angles of 90° or more: use `pixelRay`.
 */
export function undistort(xd: number, yd: number, d: DistortionSpec | null): [number, number] {
  if (!d) return [xd, yd];
  if (d.model === 'fisheye') {
    const [dx, dy, dz] = fisheyeDirection(xd, yd, d);
    return [dx / dz, dy / dz];
  }
  let x = xd;
  let y = yd;
  for (let i = 0; i < 40; i++) {
    const [ex, ey] = distort(x, y, d);
    const rx = ex - xd;
    const ry = ey - yd;
    if (Math.abs(rx) + Math.abs(ry) < 1e-14) break;
    // Newton step with a numerical Jacobian (well behaved for real lenses).
    const h = 1e-7;
    const [ax, ay] = distort(x + h, y, d);
    const [bx, by] = distort(x, y + h, d);
    const j11 = (ax - ex) / h;
    const j21 = (ay - ey) / h;
    const j12 = (bx - ex) / h;
    const j22 = (by - ey) / h;
    const det = j11 * j22 - j12 * j21;
    if (Math.abs(det) < 1e-12) break;
    x -= (j22 * rx - j12 * ry) / det;
    y -= (-j21 * rx + j11 * ry) / det;
  }
  return [x, y];
}

function fisheyeDirection(xd: number, yd: number, d: Extract<DistortionSpec, { model: 'fisheye' }>): [number, number, number] {
  const td = Math.hypot(xd, yd);
  if (td < 1e-12) return [0, 0, 1];
  let th = td;
  for (let i = 0; i < 40; i++) {
    const f = fisheyeTheta(th, d) - td;
    const h = 1e-8;
    const df = (fisheyeTheta(th + h, d) - fisheyeTheta(th, d)) / h;
    if (Math.abs(df) < 1e-12) break;
    const step = f / df;
    th -= step;
    if (Math.abs(step) < 1e-14) break;
  }
  const s = Math.sin(th) / td;
  return [xd * s, yd * s, Math.cos(th)];
}

// ------------------------------------------------------------ projection

/** A world point in camera coordinates (x right, y down, z ahead), metres. */
export function toCamera(pose: CameraPose, p: CameraPoint, axes: CameraAxes = poseAxes(pose)): CameraPoint {
  const dx = p[0] - pose.position[0];
  const dy = p[1] - pose.position[1];
  const dz = p[2] - pose.position[2];
  const { right: r, up: u, forward: f } = axes;
  return [dx * r[0] + dy * r[1] + dz * r[2], -(dx * u[0] + dy * u[1] + dz * u[2]), dx * f[0] + dy * f[1] + dz * f[2]];
}

/**
 * Where a world point shows in the camera's picture: pixel (u, v) and its
 * depth along the line of sight, or null when it is behind a pinhole camera
 * (or nearer than `lens.near`). The pixel may be outside the picture: see
 * `inPicture`. A fisheye takes the angle from the axis (θ), so it also maps
 * points at 90° and beyond.
 */
export function projectCamera(pose: CameraPose, lens: CameraLens, p: CameraPoint, axes?: CameraAxes): { u: number; v: number; depth: number } | null {
  const [x, y, z] = toCamera(pose, p, axes);
  const d = lens.distortion;
  let xd: number;
  let yd: number;
  if (d?.model === 'fisheye') {
    const r = Math.hypot(x, y);
    if (Math.hypot(r, z) < lens.near) return null;
    if (r < 1e-12) {
      if (z <= 0) return null;
      xd = 0;
      yd = 0;
    } else {
      const td = fisheyeTheta(Math.atan2(r, z), d);
      xd = (x / r) * td;
      yd = (y / r) * td;
    }
  } else {
    if (!(z >= lens.near)) return null;
    [xd, yd] = distort(x / z, y / z, d);
  }
  return { u: lens.fx * xd + lens.cx, v: lens.fy * yd + lens.cy, depth: z };
}

/** True when pixel (u, v) is inside a picture of the lens's size. */
export const inPicture = (lens: Intrinsics, u: number, v: number): boolean => u >= 0 && u <= lens.width && v >= 0 && v <= lens.height;

/** The world direction (unit) of the ray through pixel (u, v). */
export function pixelRay(pose: CameraPose, lens: CameraLens, u: number, v: number, axes: CameraAxes = poseAxes(pose)): CameraPoint {
  const xd = (u - lens.cx) / lens.fx;
  const yd = (v - lens.cy) / lens.fy;
  const d = lens.distortion;
  const [x, y, z] = d?.model === 'fisheye' ? fisheyeDirection(xd, yd, d) : [...undistort(xd, yd, d), 1];
  const { right: r, up: up, forward: f } = axes;
  const w: CameraPoint = [x * r[0] - y * up[0] + z * f[0], x * r[1] - y * up[1] + z * f[1], x * r[2] - y * up[2] + z * f[2]];
  const n = Math.hypot(w[0], w[1], w[2]);
  return [w[0] / n, w[1] / n, w[2] / n];
}

/**
 * The view frustum's bounds on the image plane at depth 1 (tangents), for
 * drawing a pinhole picture: left and right (x), top and bottom (y, up
 * positive). With distortion, taken from the undistorted picture edges.
 * A fisheye wider than `maxDegrees` (default 150) is clipped to it.
 */
export function frustumTangents(lens: CameraLens, maxDegrees = 150): { left: number; right: number; top: number; bottom: number } {
  const lim = Math.tan((Math.min(maxDegrees, 170) * DEG) / 2);
  const clip = (v: number) => Math.max(-lim, Math.min(lim, v));
  const d = lens.distortion;
  if (!d) return { left: clip(-lens.cx / lens.fx), right: clip((lens.width - lens.cx) / lens.fx), top: clip(lens.cy / lens.fy), bottom: clip(-(lens.height - lens.cy) / lens.fy) };
  // Undistorted edges: the widest extent along each picture edge.
  let left = 0;
  let right = 0;
  let top = 0;
  let bottom = 0;
  const n = 16;
  const at = (u: number, v: number): [number, number] => {
    const xd = (u - lens.cx) / lens.fx;
    const yd = (v - lens.cy) / lens.fy;
    if (d.model === 'fisheye') {
      const [x, y, z] = fisheyeDirection(xd, yd, d);
      if (z <= 1e-6) return [x > 0 ? lim : x < 0 ? -lim : 0, y > 0 ? lim : y < 0 ? -lim : 0];
      return [x / z, y / z];
    }
    return undistort(xd, yd, d);
  };
  for (let i = 0; i <= n; i++) {
    const s = i / n;
    for (const [u, v] of [
      [0, s * lens.height],
      [lens.width, s * lens.height],
      [s * lens.width, 0],
      [s * lens.width, lens.height],
    ] as const) {
      const [x, y] = at(u, v);
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.max(top, -y);
      bottom = Math.min(bottom, -y);
    }
  }
  return { left: clip(left), right: clip(right), top: clip(top), bottom: clip(bottom) };
}
