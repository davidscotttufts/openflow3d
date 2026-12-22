// Lining a captured splat up with the layout: a similarity transform (one
// scale, a rotation and a translation) from three or more point pairs, solved
// in closed form (Horn's quaternion method with Umeyama's scale). No three.js.

/** A point as [x, y, z] in metres (or in the capture's own units on the splat side). */
export type SplatPoint = [number, number, number];

/** A point picked on the splat and the same point in the layout (y up, metres). */
export interface AlignmentPair {
  splat: SplatPoint;
  layout: SplatPoint;
  /** What the point is, for people ("column B3 foot"). */
  label?: string;
}

/**
 * Splat coordinates to layout coordinates: `layout = scale * rotate(splat) + translation`.
 * `rotation` is a unit quaternion [x, y, z, w].
 */
export interface SplatTransform {
  scale: number;
  rotation: [number, number, number, number];
  translation: SplatPoint;
}

/** A solved alignment and how well each pair fits it. */
export interface AlignmentSolution {
  transform: SplatTransform;
  /** Distance in metres, for each pair, between the moved splat point and its layout point. */
  residuals: number[];
  /** Root mean square of `residuals`, metres. */
  rms: number;
  /** Largest of `residuals`, metres. */
  max: number;
}

export interface SolveAlignmentOptions {
  /** Keep this scale instead of solving for it (1 for a capture already in metres). */
  fixedScale?: number;
}

/** The transform that changes nothing. */
export const IDENTITY_TRANSFORM: Readonly<SplatTransform> = Object.freeze({ scale: 1, rotation: [0, 0, 0, 1], translation: [0, 0, 0] }) as SplatTransform;

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function checkPoint(p: unknown, where: string): SplatPoint {
  if (!Array.isArray(p) || p.length !== 3 || !p.every(finite)) throw new TypeError(`${where} must be [x, y, z] with three finite numbers, got ${JSON.stringify(p)}`);
  return p as SplatPoint;
}

/** Check a list of pairs; throws a TypeError naming the bad one. */
export function checkPairs(pairs: unknown, where = 'pairs'): AlignmentPair[] {
  if (!Array.isArray(pairs)) throw new TypeError(`${where} must be an array of { splat: [x, y, z], layout: [x, y, z] }`);
  return pairs.map((p, i) => {
    if (!p || typeof p !== 'object') throw new TypeError(`${where}[${i}] must be { splat: [x, y, z], layout: [x, y, z] }`);
    const { splat, layout, label } = p as Record<string, unknown>;
    if (label !== undefined && typeof label !== 'string') throw new TypeError(`${where}[${i}].label must be text`);
    return { splat: checkPoint(splat, `${where}[${i}].splat`), layout: checkPoint(layout, `${where}[${i}].layout`), ...(label !== undefined ? { label: label as string } : {}) };
  });
}

/** Rotate `p` by the unit quaternion `q` = [x, y, z, w]. */
function rotate(q: readonly number[], p: readonly number[]): SplatPoint {
  const [qx, qy, qz, qw] = q as [number, number, number, number];
  const [px, py, pz] = p as [number, number, number];
  // t = 2 * cross(q.xyz, p); p' = p + w * t + cross(q.xyz, t)
  const tx = 2 * (qy * pz - qz * py);
  const ty = 2 * (qz * px - qx * pz);
  const tz = 2 * (qx * py - qy * px);
  return [px + qw * tx + (qy * tz - qz * ty), py + qw * ty + (qz * tx - qx * tz), pz + qw * tz + (qx * ty - qy * tx)];
}

/** Move a splat point into the layout. */
export function applyTransform(t: SplatTransform, p: readonly number[]): SplatPoint {
  const r = rotate(t.rotation, p);
  return [t.scale * r[0] + t.translation[0], t.scale * r[1] + t.translation[1], t.scale * r[2] + t.translation[2]];
}

/** Move a layout point back into the splat's own coordinates. */
export function invertTransform(t: SplatTransform): SplatTransform {
  const [x, y, z, w] = t.rotation;
  const inv: [number, number, number, number] = [-x, -y, -z, w];
  const r = rotate(inv, t.translation);
  const s = 1 / t.scale;
  return { scale: s, rotation: inv, translation: [-s * r[0], -s * r[1], -s * r[2]] };
}

/** The transform as a 4×4 matrix, column-major (what three.js `Matrix4.fromArray` takes). */
export function transformMatrix(t: SplatTransform): number[] {
  const [x, y, z, w] = t.rotation;
  const s = t.scale;
  const [tx, ty, tz] = t.translation;
  return [
    s * (1 - 2 * (y * y + z * z)), s * 2 * (x * y + z * w), s * 2 * (x * z - y * w), 0,
    s * 2 * (x * y - z * w), s * (1 - 2 * (x * x + z * z)), s * 2 * (y * z + x * w), 0,
    s * 2 * (x * z + y * w), s * 2 * (y * z - x * w), s * (1 - 2 * (x * x + y * y)), 0,
    tx, ty, tz, 1,
  ];
}

/** Check a transform; returns it with the quaternion made exactly unit length. */
export function checkTransform(t: unknown, where = 'transform'): SplatTransform {
  if (!t || typeof t !== 'object') throw new TypeError(`${where} must be { scale, rotation: [x, y, z, w], translation: [x, y, z] }`);
  const { scale, rotation, translation } = t as Record<string, unknown>;
  if (!finite(scale) || scale <= 0) throw new RangeError(`${where}.scale must be a number above 0, got ${JSON.stringify(scale)}`);
  if (!Array.isArray(rotation) || rotation.length !== 4 || !rotation.every(finite)) throw new TypeError(`${where}.rotation must be a quaternion [x, y, z, w], got ${JSON.stringify(rotation)}`);
  const n = Math.hypot(...(rotation as number[]));
  if (Math.abs(n - 1) > 1e-3) throw new RangeError(`${where}.rotation must be a unit quaternion (length 1), its length is ${n.toFixed(4)}`);
  const q = (rotation as number[]).map((v) => v / n) as [number, number, number, number];
  return { scale, rotation: q, translation: checkPoint(translation, `${where}.translation`) };
}

/** How far each pair is from lining up under `t`, in metres. */
export function alignmentResiduals(t: SplatTransform, pairs: readonly AlignmentPair[]): { residuals: number[]; rms: number; max: number } {
  const residuals = pairs.map((p) => {
    const m = applyTransform(t, p.splat);
    return Math.hypot(m[0] - p.layout[0], m[1] - p.layout[1], m[2] - p.layout[2]);
  });
  const rms = residuals.length ? Math.sqrt(residuals.reduce((a, r) => a + r * r, 0) / residuals.length) : 0;
  return { residuals, rms, max: residuals.length ? Math.max(...residuals) : 0 };
}

/** Eigenvalues and eigenvectors (columns of `v`) of a symmetric n×n matrix, by Jacobi rotations. */
export function symmetricEigen(a: number[][]): { values: number[]; vectors: number[][] } {
  const n = a.length;
  const m = a.map((r) => r.slice());
  const v: number[][] = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? 1 : 0)));
  for (let sweep = 0; sweep < 100; sweep++) {
    let off = 0;
    for (let p = 0; p < n; p++) for (let q = p + 1; q < n; q++) off += m[p]![q]! ** 2;
    if (off < 1e-30) break;
    for (let p = 0; p < n; p++)
      for (let q = p + 1; q < n; q++) {
        const apq = m[p]![q]!;
        if (Math.abs(apq) < 1e-300) continue;
        const theta = (m[q]![q]! - m[p]![p]!) / (2 * apq);
        const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
        const c = 1 / Math.sqrt(t * t + 1);
        const s = t * c;
        for (let k = 0; k < n; k++) {
          const mkp = m[k]![p]!;
          const mkq = m[k]![q]!;
          m[k]![p] = c * mkp - s * mkq;
          m[k]![q] = s * mkp + c * mkq;
        }
        for (let k = 0; k < n; k++) {
          const mpk = m[p]![k]!;
          const mqk = m[q]![k]!;
          m[p]![k] = c * mpk - s * mqk;
          m[q]![k] = s * mpk + c * mqk;
        }
        for (let k = 0; k < n; k++) {
          const vkp = v[k]![p]!;
          const vkq = v[k]![q]!;
          v[k]![p] = c * vkp - s * vkq;
          v[k]![q] = s * vkp + c * vkq;
        }
      }
  }
  return { values: m.map((r, i) => r[i]!), vectors: v };
}

// The spread of a point set along its two widest directions, as standard deviations.
function spread(points: SplatPoint[], c: SplatPoint): [number, number] {
  const cov = [0, 0, 0].map(() => [0, 0, 0]);
  for (const p of points) {
    const d = [p[0] - c[0], p[1] - c[1], p[2] - c[2]];
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) cov[i]![j]! += (d[i]! * d[j]!) / points.length;
  }
  const vals = symmetricEigen(cov).values.sort((a, b) => b - a);
  return [Math.sqrt(Math.max(0, vals[0]!)), Math.sqrt(Math.max(0, vals[1]!))];
}

/**
 * The similarity transform (scale, rotation, translation) that best moves the
 * splat points onto their layout points, in the least-squares sense
 * (Horn 1987 for the rotation, Umeyama 1991 for the scale), and the residual
 * of each pair in metres. Needs three or more pairs that are not in a line.
 */
export function solveAlignment(pairs: readonly AlignmentPair[], opts: SolveAlignmentOptions = {}): AlignmentSolution {
  const ps = checkPairs(pairs);
  if (ps.length < 3) throw new RangeError(`solveAlignment: needs at least 3 point pairs (not in a line), got ${ps.length}`);
  if (opts.fixedScale !== undefined && !(finite(opts.fixedScale) && opts.fixedScale > 0)) throw new RangeError(`solveAlignment: fixedScale must be a number above 0, got ${JSON.stringify(opts.fixedScale)}`);
  const n = ps.length;
  const ca: SplatPoint = [0, 0, 0];
  const cb: SplatPoint = [0, 0, 0];
  for (const p of ps)
    for (let i = 0; i < 3; i++) {
      ca[i]! += p.splat[i]! / n;
      cb[i]! += p.layout[i]! / n;
    }
  const sa = spread(ps.map((p) => p.splat), ca);
  const sb = spread(ps.map((p) => p.layout), cb);
  if (sa[0] === 0 || sa[1] < 1e-4 * sa[0]) throw new RangeError('solveAlignment: the splat points are all in one line (or one place); pick at least 3 points that make a triangle');
  if (sb[0] === 0 || sb[1] < 1e-4 * sb[0]) throw new RangeError('solveAlignment: the layout points are all in one line (or one place); pick at least 3 points that make a triangle');
  // Cross-covariance S = sum (a - ca)(b - cb)^T.
  const S = [0, 0, 0].map(() => [0, 0, 0]);
  let aa = 0;
  for (const p of ps) {
    const a = [p.splat[0] - ca[0], p.splat[1] - ca[1], p.splat[2] - ca[2]];
    const b = [p.layout[0] - cb[0], p.layout[1] - cb[1], p.layout[2] - cb[2]];
    aa += a[0]! ** 2 + a[1]! ** 2 + a[2]! ** 2;
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) S[i]![j]! += a[i]! * b[j]!;
  }
  const [[Sxx, Sxy, Sxz], [Syx, Syy, Syz], [Szx, Szy, Szz]] = S as [[number, number, number], [number, number, number], [number, number, number]];
  // Horn's symmetric 4×4 matrix; its top eigenvector is the rotation quaternion [w, x, y, z].
  const N = [
    [Sxx + Syy + Szz, Syz - Szy, Szx - Sxz, Sxy - Syx],
    [Syz - Szy, Sxx - Syy - Szz, Sxy + Syx, Szx + Sxz],
    [Szx - Sxz, Sxy + Syx, -Sxx + Syy - Szz, Syz + Szy],
    [Sxy - Syx, Szx + Sxz, Syz + Szy, -Sxx - Syy + Szz],
  ];
  const { values, vectors } = symmetricEigen(N);
  let best = 0;
  for (let i = 1; i < 4; i++) if (values[i]! > values[best]!) best = i;
  let [w, x, y, z] = [0, 1, 2, 3].map((r) => vectors[r]![best]!) as [number, number, number, number];
  const len = Math.hypot(w, x, y, z);
  [w, x, y, z] = [w / len, x / len, y / len, z / len];
  // One sign for the same rotation, so the same pairs always give the same numbers.
  if (w < 0 || (w === 0 && (x < 0 || (x === 0 && (y < 0 || (y === 0 && z < 0)))))) [w, x, y, z] = [-w, -x, -y, -z];
  const rotation: [number, number, number, number] = [x, y, z, w];
  let scale = opts.fixedScale;
  if (scale === undefined) {
    // Umeyama: s = sum b'·R a' / sum |a'|^2 (the largest eigenvalue is that sum).
    scale = values[best]! / aa;
    if (!(scale > 0)) throw new RangeError('solveAlignment: the points do not match (no positive scale fits them); check that each splat point is paired with the right layout point');
  }
  const r = rotate(rotation, ca);
  const transform: SplatTransform = { scale, rotation, translation: [cb[0] - scale * r[0], cb[1] - scale * r[1], cb[2] - scale * r[2]] };
  return { transform, ...alignmentResiduals(transform, ps) };
}
