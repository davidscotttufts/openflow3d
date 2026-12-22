// Small dense linear algebra for lining up cameras, in plain TypeScript (no
// packages): a symmetric eigen solver (cyclic Jacobi), a linear solve
// (Gaussian elimination with partial pivoting), rotations from axis-angle
// vectors, and a Levenberg–Marquardt least-squares loop with a numerical
// Jacobian. The problems here are tiny (at most a few dozen unknowns), so
// clarity wins over speed.

/** A 3 × 3 matrix, row-major. */
export type Mat3 = [number, number, number, number, number, number, number, number, number];
export type Vec3 = [number, number, number];

/**
 * Eigenvalues and eigenvectors of a symmetric n × n matrix (row-major), by
 * cyclic Jacobi rotations. Values come back in ascending order; `vectors[k]`
 * is the unit eigenvector of `values[k]`.
 */
export function symmetricEigen(a: ArrayLike<number>, n: number): { values: number[]; vectors: number[][] } {
  const m = Float64Array.from(a as ArrayLike<number>);
  const v = new Float64Array(n * n);
  for (let i = 0; i < n; i++) v[i * n + i] = 1;
  for (let sweep = 0; sweep < 100; sweep++) {
    let off = 0;
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) off += m[i * n + j]! ** 2;
    if (off < 1e-30) break;
    for (let p = 0; p < n; p++)
      for (let q = p + 1; q < n; q++) {
        const apq = m[p * n + q]!;
        if (Math.abs(apq) < 1e-300) continue;
        const app = m[p * n + p]!;
        const aqq = m[q * n + q]!;
        const theta = (aqq - app) / (2 * apq);
        const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
        const c = 1 / Math.sqrt(t * t + 1);
        const s = t * c;
        for (let k = 0; k < n; k++) {
          const akp = m[k * n + p]!;
          const akq = m[k * n + q]!;
          m[k * n + p] = c * akp - s * akq;
          m[k * n + q] = s * akp + c * akq;
        }
        for (let k = 0; k < n; k++) {
          const apk = m[p * n + k]!;
          const aqk = m[q * n + k]!;
          m[p * n + k] = c * apk - s * aqk;
          m[q * n + k] = s * apk + c * aqk;
        }
        for (let k = 0; k < n; k++) {
          const vkp = v[k * n + p]!;
          const vkq = v[k * n + q]!;
          v[k * n + p] = c * vkp - s * vkq;
          v[k * n + q] = s * vkp + c * vkq;
        }
      }
  }
  const order = [...Array(n).keys()].sort((i, j) => m[i * n + i]! - m[j * n + j]!);
  return { values: order.map((i) => m[i * n + i]!), vectors: order.map((i) => [...Array(n).keys()].map((k) => v[k * n + i]!)) };
}

/** The unit vector x that minimises |A x| for the m × n matrix A (row-major): the eigenvector of AᵀA with the smallest eigenvalue. */
export function nullVector(rows: readonly number[][], n: number): number[] {
  const ata = new Float64Array(n * n);
  for (const r of rows) for (let i = 0; i < n; i++) for (let j = i; j < n; j++) ata[i * n + j]! += r[i]! * r[j]!;
  for (let i = 0; i < n; i++) for (let j = 0; j < i; j++) ata[i * n + j] = ata[j * n + i]!;
  return symmetricEigen(ata, n).vectors[0]!;
}

/** Solve A x = b (A n × n, row-major) by Gaussian elimination with partial pivoting; null when A is singular. */
export function solveLinear(a: ArrayLike<number>, b: ArrayLike<number>, n: number): Float64Array | null {
  const m = Float64Array.from(a as ArrayLike<number>);
  const x = Float64Array.from(b as ArrayLike<number>);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(m[r * n + c]!) > Math.abs(m[p * n + c]!)) p = r;
    if (Math.abs(m[p * n + c]!) < 1e-300) return null;
    if (p !== c) {
      for (let k = 0; k < n; k++) [m[c * n + k], m[p * n + k]] = [m[p * n + k]!, m[c * n + k]!];
      [x[c], x[p]] = [x[p]!, x[c]!];
    }
    for (let r = c + 1; r < n; r++) {
      const f = m[r * n + c]! / m[c * n + c]!;
      if (f === 0) continue;
      for (let k = c; k < n; k++) m[r * n + k]! -= f * m[c * n + k]!;
      x[r]! -= f * x[c]!;
    }
  }
  for (let r = n - 1; r >= 0; r--) {
    let s = x[r]!;
    for (let k = r + 1; k < n; k++) s -= m[r * n + k]! * x[k]!;
    x[r] = s / m[r * n + r]!;
  }
  return x;
}

export const dot3 = (a: ArrayLike<number>, b: ArrayLike<number>): number => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
export const cross3 = (a: ArrayLike<number>, b: ArrayLike<number>): Vec3 => [a[1]! * b[2]! - a[2]! * b[1]!, a[2]! * b[0]! - a[0]! * b[2]!, a[0]! * b[1]! - a[1]! * b[0]!];
export const norm3 = (a: ArrayLike<number>): number => Math.hypot(a[0]!, a[1]!, a[2]!);
export const unit3 = (a: ArrayLike<number>): Vec3 => {
  const n = norm3(a) || 1;
  return [a[0]! / n, a[1]! / n, a[2]! / n];
};

export function mul3(a: Mat3, b: Mat3): Mat3 {
  const o = new Array(9).fill(0) as Mat3;
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) o[i * 3 + j] = a[i * 3]! * b[j]! + a[i * 3 + 1]! * b[3 + j]! + a[i * 3 + 2]! * b[6 + j]!;
  return o;
}
export const transpose3 = (a: Mat3): Mat3 => [a[0], a[3], a[6], a[1], a[4], a[7], a[2], a[5], a[8]];
export const det3 = (a: Mat3): number => a[0] * (a[4] * a[8] - a[5] * a[7]) - a[1] * (a[3] * a[8] - a[5] * a[6]) + a[2] * (a[3] * a[7] - a[4] * a[6]);
export const apply3 = (a: Mat3, v: ArrayLike<number>): Vec3 => [a[0] * v[0]! + a[1] * v[1]! + a[2] * v[2]!, a[3] * v[0]! + a[4] * v[1]! + a[5] * v[2]!, a[6] * v[0]! + a[7] * v[1]! + a[8] * v[2]!];

/** The rotation of an axis-angle vector (Rodrigues' formula). */
export function rodrigues(w: ArrayLike<number>): Mat3 {
  const th = norm3(w);
  if (th < 1e-15) return [1, -w[2]!, w[1]!, w[2]!, 1, -w[0]!, -w[1]!, w[0]!, 1];
  const [x, y, z] = [w[0]! / th, w[1]! / th, w[2]! / th];
  const c = Math.cos(th);
  const s = Math.sin(th);
  const C = 1 - c;
  return [c + x * x * C, x * y * C - z * s, x * z * C + y * s, y * x * C + z * s, c + y * y * C, y * z * C - x * s, z * x * C - y * s, z * y * C + x * s, c + z * z * C];
}

/** The nearest rotation to a 3 × 3 matrix (orthonormal, determinant +1), from the eigenvectors of MᵀM. */
export function nearestRotation(m: Mat3): Mat3 {
  // M = U S Vᵀ, R = U Vᵀ = M V S⁻¹ Vᵀ: V and S² from MᵀM.
  const mtm = mul3(transpose3(m), m);
  const { values, vectors } = symmetricEigen(mtm, 3);
  const inv: Mat3 = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (let k = 0; k < 3; k++) {
    const s = Math.sqrt(Math.max(values[k]!, 1e-300));
    const e = vectors[k]!;
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) inv[i * 3 + j]! += (e[i]! * e[j]!) / s;
  }
  let r = mul3(m, inv);
  if (det3(r) < 0) {
    // A reflection: flip the axis of the smallest singular value.
    const e = vectors[0]!;
    const s = Math.sqrt(Math.max(values[0]!, 1e-300));
    const fix: Mat3 = [0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) fix[i * 3 + j] = -2 * e[i]! * e[j]! / s;
    r = mul3(m, inv.map((x, i) => x + fix[i]!) as Mat3);
  }
  return r;
}

/** Options and result of `levenbergMarquardt`. */
export interface LmResult {
  params: Float64Array;
  /** Sum of squared residuals at the end. */
  cost: number;
  iterations: number;
}

/**
 * Minimise the sum of squares of `residuals(p)` from `start` by
 * Levenberg–Marquardt with a central-difference Jacobian. `step[i]` is the
 * difference step for parameter i. Stops when the cost stops falling.
 */
export function levenbergMarquardt(residuals: (p: Float64Array) => Float64Array, start: ArrayLike<number>, step: ArrayLike<number>, maxIterations = 100): LmResult {
  const n = start.length;
  let p = Float64Array.from(start as ArrayLike<number>);
  let r = residuals(p);
  let cost = sumSq(r);
  let lambda = 1e-3;
  let it = 0;
  for (; it < maxIterations; it++) {
    const m = r.length;
    const J = new Float64Array(m * n);
    for (let j = 0; j < n; j++) {
      const h = step[j]!;
      const a = Float64Array.from(p);
      const b = Float64Array.from(p);
      a[j]! += h;
      b[j]! -= h;
      const ra = residuals(a);
      const rb = residuals(b);
      for (let i = 0; i < m; i++) J[i * n + j] = (ra[i]! - rb[i]!) / (2 * h);
    }
    const jtj = new Float64Array(n * n);
    const jtr = new Float64Array(n);
    for (let i = 0; i < m; i++) {
      const ri = r[i]!;
      for (let a = 0; a < n; a++) {
        const ja = J[i * n + a]!;
        if (ja === 0) continue;
        jtr[a]! += ja * ri;
        for (let b = a; b < n; b++) jtj[a * n + b]! += ja * J[i * n + b]!;
      }
    }
    for (let a = 0; a < n; a++) for (let b = 0; b < a; b++) jtj[a * n + b] = jtj[b * n + a]!;
    let improved = false;
    for (let tries = 0; tries < 12; tries++) {
      const A = Float64Array.from(jtj);
      for (let a = 0; a < n; a++) A[a * n + a]! += lambda * (jtj[a * n + a]! || 1);
      const d = solveLinear(A, jtr.map((x) => -x), n);
      if (!d) {
        lambda *= 10;
        continue;
      }
      const q = p.map((x, i) => x + d[i]!);
      const rq = residuals(q);
      const cq = sumSq(rq);
      if (Number.isFinite(cq) && cq < cost) {
        const gain = cost - cq;
        p = q;
        r = rq;
        cost = cq;
        lambda = Math.max(lambda / 3, 1e-12);
        improved = true;
        if (gain < 1e-14 * (1 + cost)) return { params: p, cost, iterations: it + 1 };
        break;
      }
      lambda *= 8;
    }
    if (!improved) break;
  }
  return { params: p, cost, iterations: it };
}

const sumSq = (r: ArrayLike<number>): number => {
  let s = 0;
  for (let i = 0; i < r.length; i++) s += r[i]! * r[i]!;
  return s;
};
