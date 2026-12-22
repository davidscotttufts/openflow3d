// Where a camera is, from four or more points clicked in its picture and the
// matching points in the model (the perspective-n-point problem), with the
// reprojection error in pixels. No DOM and no three.js.
//
// Method:
// 1. Each clicked pixel is taken back through the lens (intrinsics and
//    distortion) to a normalised direction x = X/Z, y = Y/Z.
// 2. Starting poses: the camera's pose from its file (always known, since
//    the cameras file has one); with 6 or more points not on one plane, the
//    direct linear transform (DLT: the 3 × 4 projection from a null vector,
//    then the nearest rotation); with 4 or more points on one plane (floor
//    marks), the plane's homography split into rotation and position.
// 3. Each start is refined by Gauss–Newton with Levenberg–Marquardt damping
//    on the six numbers of the pose (a rotation vector and the position),
//    minimising the pixel error through the full lens, distortion included.
//    The pose with the smallest error wins.
import { type Mat3, type Vec3, apply3, cross3, dot3, levenbergMarquardt, mul3, nearestRotation, nullVector, rodrigues, symmetricEigen, transpose3, unit3 } from './align-math.js';
import { type CameraAxes, type CameraLens, type CameraPose, poseAxes, projectCamera, undistort } from './model.js';
import type { CameraPoint } from './spec.js';

const DEG = Math.PI / 180;

/** A point clicked in the camera's picture, `image` [u, v] in the lens's pixels (as the camera delivers them, distorted), and the same point in the model, `world` [x, y, z] in metres. */
export interface AlignPoint {
  image: [number, number];
  world: CameraPoint;
}

/** The pose found by `solveCameraPose`, with how well it fits. */
export interface PoseSolution {
  pose: CameraPose;
  /** Root-mean-square reprojection error, pixels. */
  rms: number;
  /** Largest reprojection error, pixels. */
  max: number;
  /** Each point's reprojection error, pixels (in the order given). */
  errors: number[];
  /** Which start the winning pose was refined from. */
  method: 'file' | 'dlt' | 'plane';
}

/** World-to-camera rotation (rows: right, down, forward) of a pose. */
export function poseRotation(p: Pick<CameraPose, 'pan' | 'tilt' | 'roll'>): Mat3 {
  const { right, up, forward } = poseAxes(p);
  return [right[0], right[1], right[2], -up[0], -up[1], -up[2], forward[0], forward[1], forward[2]];
}

/** Pan, tilt and roll (degrees, as in the cameras file) of a world-to-camera rotation. */
export function rotationAngles(r: Mat3): { pan: number; tilt: number; roll: number } {
  const right: Vec3 = [r[0], r[1], r[2]];
  const f: Vec3 = [r[6], r[7], r[8]];
  const tilt = Math.asin(Math.max(-1, Math.min(1, f[1])));
  let pan: number;
  if (Math.hypot(f[0], f[2]) > 1e-9) pan = Math.atan2(f[2], f[0]);
  else pan = Math.atan2(-right[0], right[2]); // straight up or down: the pan that makes roll 0
  const right0: Vec3 = [-Math.sin(pan), 0, Math.cos(pan)];
  const up0 = cross3(right0, f);
  const roll = Math.atan2(-dot3(right, up0), dot3(right, right0));
  return { pan: pan / DEG, tilt: tilt / DEG, roll: roll / DEG };
}

const axesOf = (r: Mat3): CameraAxes => ({ right: [r[0], r[1], r[2]], up: [-r[3], -r[4], -r[5]], forward: [r[6], r[7], r[8]] });

/** Each point's reprojection error in pixels for a pose (Infinity where a point falls behind the camera). */
export function reprojectionErrors(points: readonly AlignPoint[], pose: CameraPose, lens: CameraLens): number[] {
  const axes = poseAxes(pose);
  return points.map((p) => {
    const q = projectCamera(pose, lens, p.world, axes);
    return q ? Math.hypot(q.u - p.image[0], q.v - p.image[1]) : Infinity;
  });
}

function checkPoints(points: unknown, what: string): AlignPoint[] {
  if (!Array.isArray(points)) throw new TypeError(`${what}: points must be a list of { image: [u, v], world: [x, y, z] }`);
  points.forEach((p, i) => {
    const ok = (a: unknown, n: number) => Array.isArray(a) && a.length === n && a.every((x) => typeof x === 'number' && Number.isFinite(x));
    if (!p || typeof p !== 'object') throw new TypeError(`${what}: points[${i}] must be { image: [u, v], world: [x, y, z] }`);
    if (!ok((p as AlignPoint).image, 2)) throw new TypeError(`${what}: points[${i}].image must be [u, v] in pixels`);
    if (!ok((p as AlignPoint).world, 3)) throw new TypeError(`${what}: points[${i}].world must be [x, y, z] in metres`);
  });
  return points as AlignPoint[];
}

/**
 * The camera's pose from four or more clicked point pairs (see the method at
 * the top of this file). `lens` is the camera's lens (from its spec or a
 * checkerboard), distortion included; `start` is a pose to start from,
 * usually the camera's pose in its file. Throws when there are fewer than 4
 * points, when they lie on one line, or when no pose puts them in front of
 * the camera.
 */
export function solveCameraPose(pointsIn: readonly AlignPoint[], lens: CameraLens, opts: { start?: CameraPose } = {}): PoseSolution {
  const W = 'solveCameraPose';
  const points = checkPoints(pointsIn, W);
  if (points.length < 4) throw new RangeError(`${W}: needs at least 4 point pairs, got ${points.length}`);
  if (!lens || !(lens.fx > 0 && lens.fy > 0)) throw new TypeError(`${W}: lens must be a camera lens (lensOf(camera))`);
  const n = points.length;
  // Normalised, undistorted image coordinates.
  const norm = points.map((p) => undistort((p.image[0] - lens.cx) / lens.fx, (p.image[1] - lens.cy) / lens.fy, lens.distortion));
  // The world points' spread: centroid and principal directions.
  const c: Vec3 = [0, 0, 0];
  for (const p of points) for (let k = 0; k < 3; k++) c[k]! += p.world[k]! / n;
  const cov = new Float64Array(9);
  for (const p of points) {
    const d = [p.world[0] - c[0], p.world[1] - c[1], p.world[2] - c[2]];
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) cov[i * 3 + j]! += (d[i]! * d[j]!) / n;
  }
  const spread = symmetricEigen(cov, 3);
  const big = spread.values[2]!;
  if (!(big > 1e-12)) throw new RangeError(`${W}: the model points are all in one place`);
  if (spread.values[1]! / big < 1e-6) throw new RangeError(`${W}: the model points lie on one line; pick points spread across the picture`);
  const planar = spread.values[0]! / big < 1e-4;
  const scale = Math.sqrt(big) || 1;

  const starts: { r: Mat3; c: Vec3; method: PoseSolution['method'] }[] = [];
  if (opts.start) starts.push({ r: poseRotation(opts.start), c: [...opts.start.position], method: 'file' });
  try {
    if (planar) starts.push({ ...fromPlane(points, norm, c, spread.vectors, scale), method: 'plane' });
    else if (n >= 6) starts.push({ ...fromDlt(points, norm, c, scale), method: 'dlt' });
  } catch {
    // A degenerate linear start: the file's pose (if any) still runs.
  }
  if (!starts.length) throw new RangeError(`${W}: with ${n} points not on one plane, give a start pose (the camera's pose in its file) or click at least 6 points`);

  let best: PoseSolution | null = null;
  for (const s of starts) {
    const sol = refine(points, lens, s.r, s.c, scale);
    if (sol && (!best || sol.rms < best.rms)) best = { ...sol, method: s.method };
  }
  if (!best || !Number.isFinite(best.rms)) throw new RangeError(`${W}: no pose puts every point in front of the camera; check that each image point matches its model point`);
  return best;
}

/** Refine a pose (rotation and position) by Levenberg–Marquardt on the pixel error. */
function refine(points: readonly AlignPoint[], lens: CameraLens, r0: Mat3, c0: Vec3, scale: number): Omit<PoseSolution, 'method'> | null {
  const unpack = (p: Float64Array): { r: Mat3; c: Vec3 } => ({ r: mul3(r0, rodrigues([p[0]!, p[1]!, p[2]!])), c: [p[3]!, p[4]!, p[5]!] });
  // The rotation increment is applied on the world side (R = R0 · exp(w)), which keeps the step sizes alike in every direction.
  const res = (p: Float64Array) => {
    const { r, c } = unpack(p);
    const axes = axesOf(r);
    const pose: CameraPose = { position: c, pan: 0, tilt: 0, roll: 0 };
    const out = new Float64Array(points.length * 2);
    points.forEach((pt, i) => {
      const q = projectCamera(pose, lens, pt.world, axes);
      out[2 * i] = q ? q.u - pt.image[0] : 1e4;
      out[2 * i + 1] = q ? q.v - pt.image[1] : 1e4;
    });
    return out;
  };
  const h = 1e-7 * Math.max(1, scale);
  const lm = levenbergMarquardt(res, [0, 0, 0, ...c0], [1e-7, 1e-7, 1e-7, h, h, h], 200);
  const { r, c } = unpack(lm.params);
  const rot = nearestRotation(r);
  const pose: CameraPose = { position: [c[0], c[1], c[2]], ...rotationAngles(rot) };
  const errors = reprojectionErrors(points, pose, lens);
  if (errors.some((e) => !Number.isFinite(e))) return null;
  return { pose, rms: Math.sqrt(errors.reduce((s, e) => s + e * e, 0) / errors.length), max: Math.max(...errors), errors };
}

/** DLT start: the 3 × 4 projection in normalised coordinates (world points centred and scaled), then its rotation and position. */
function fromDlt(points: readonly AlignPoint[], norm: readonly [number, number][], c: Vec3, s: number): { r: Mat3; c: Vec3 } {
  const rows: number[][] = [];
  points.forEach((p, i) => {
    const X = (p.world[0] - c[0]) / s;
    const Y = (p.world[1] - c[1]) / s;
    const Z = (p.world[2] - c[2]) / s;
    const [x, y] = norm[i]!;
    rows.push([X, Y, Z, 1, 0, 0, 0, 0, -x * X, -x * Y, -x * Z, -x]);
    rows.push([0, 0, 0, 0, X, Y, Z, 1, -y * X, -y * Y, -y * Z, -y]);
  });
  let P = nullVector(rows, 12);
  // Points in front: the centred cloud's centre (0, 0, 0, 1) must have positive depth.
  if (P[11]! < 0) P = P.map((x) => -x);
  const M: Mat3 = [P[0]!, P[1]!, P[2]!, P[4]!, P[5]!, P[6]!, P[8]!, P[9]!, P[10]!];
  const det = M[0] * (M[4] * M[8] - M[5] * M[7]) - M[1] * (M[3] * M[8] - M[5] * M[6]) + M[2] * (M[3] * M[7] - M[4] * M[6]);
  const lambda = Math.cbrt(det);
  if (!(Math.abs(lambda) > 1e-12)) throw new Error('degenerate');
  const r = nearestRotation(M.map((x) => x / lambda) as Mat3);
  // Camera coordinates of a world point: R (X - c) / s · s ... in metres: R X + t with t = p4 · s / λ − R c.
  const t4: Vec3 = [(P[3]! / lambda) * s, (P[7]! / lambda) * s, (P[11]! / lambda) * s];
  const rc = apply3(r, c);
  const t: Vec3 = [t4[0] - rc[0], t4[1] - rc[1], t4[2] - rc[2]];
  const rt = transpose3(r);
  const cc = apply3(rt, t);
  return { r, c: [-cc[0], -cc[1], -cc[2]] };
}

/** Plane start: the homography from the points' plane to the normalised picture, split into rotation and position. */
function fromPlane(points: readonly AlignPoint[], norm: readonly [number, number][], c: Vec3, axes: number[][], s: number): { r: Mat3; c: Vec3 } {
  const e1 = unit3(axes[2]!);
  const e2 = unit3(axes[1]!);
  const e3 = cross3(e1, e2);
  const rows: number[][] = [];
  points.forEach((p, i) => {
    const d = [p.world[0] - c[0], p.world[1] - c[1], p.world[2] - c[2]];
    const a = dot3(d, e1) / s;
    const b = dot3(d, e2) / s;
    const [x, y] = norm[i]!;
    rows.push([a, b, 1, 0, 0, 0, -x * a, -x * b, -x]);
    rows.push([0, 0, 0, a, b, 1, -y * a, -y * b, -y]);
  });
  let h = nullVector(rows, 9);
  if (h[8]! < 0) h = h.map((x) => -x); // the plane's centre in front
  const h1: Vec3 = [h[0]!, h[3]!, h[6]!];
  const h2: Vec3 = [h[1]!, h[4]!, h[7]!];
  const h3: Vec3 = [h[2]!, h[5]!, h[8]!];
  const lambda = 2 / (Math.hypot(...h1) + Math.hypot(...h2));
  const r1 = h1.map((x) => x * lambda) as Vec3;
  const r2 = h2.map((x) => x * lambda) as Vec3;
  const r3 = cross3(r1, r2);
  // Q = [r1 r2 r3] (columns) = R · [e1 e2 e3], so R = Q · [e1 e2 e3]ᵀ.
  const Q: Mat3 = [r1[0], r2[0], r3[0], r1[1], r2[1], r3[1], r1[2], r2[2], r3[2]];
  const E: Mat3 = [e1[0], e2[0], e3[0], e1[1], e2[1], e3[1], e1[2], e2[2], e3[2]];
  const r = nearestRotation(mul3(Q, transpose3(E)));
  // The centroid's camera coordinates are λ · h3 · s (a, b were divided by s).
  const camC: Vec3 = [h3[0] * lambda * s, h3[1] * lambda * s, h3[2] * lambda * s];
  const rc = apply3(r, c);
  const t: Vec3 = [camC[0] - rc[0], camC[1] - rc[1], camC[2] - rc[2]];
  const cc = apply3(transpose3(r), t);
  return { r, c: [-cc[0], -cc[1], -cc[2]] };
}
