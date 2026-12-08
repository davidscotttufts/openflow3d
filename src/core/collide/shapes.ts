/**
 * Exact overlap tests for placement and clearance checks: oriented boxes,
 * upright cylinders, points and segments. No dynamics, no allocation in the
 * hot paths, no randomness.
 *
 * Boxes and cylinders are placed by a `Placement`: the centre of their base,
 * a heading (yaw, from +x toward +z, as everywhere in openflow3d) and an
 * optional pitch (nose up, for inclines). Two shapes that only touch do not
 * overlap: every test allows `EPS` of contact.
 */

/** Contact allowed before two shapes count as overlapping, in metres. */
export const EPS = 1e-6;

/** A box: `length` along its heading, `width` across, `height` up. */
export interface BoxShape {
  kind: 'box';
  length: number;
  width: number;
  height: number;
}

/** An upright cylinder (a person, a post, a leg). Always vertical. */
export interface CylinderShape {
  kind: 'cylinder';
  radius: number;
  height: number;
}

export type Shape = BoxShape | CylinderShape;

/** Where a shape stands: the centre of its base, heading and pitch in radians. */
export interface Placement {
  x: number;
  y: number;
  z: number;
  yaw?: number;
  pitch?: number;
}

const dim = (what: string, k: string, v: number): number => {
  if (!(typeof v === 'number' && Number.isFinite(v) && v >= 0)) throw new RangeError(`${what}: ${k} must be a finite number ≥ 0, got ${v}`);
  return v;
};

/** A box shape, metres. Throws unless every size is a finite number ≥ 0. */
export const box = (length: number, width: number, height: number): BoxShape => ({ kind: 'box', length: dim('box', 'length', length), width: dim('box', 'width', width), height: dim('box', 'height', height) });
/** An upright cylinder shape, metres. Throws unless both sizes are finite numbers ≥ 0. */
export const cylinder = (radius: number, height: number): CylinderShape => ({ kind: 'cylinder', radius: dim('cylinder', 'radius', radius), height: dim('cylinder', 'height', height) });

/**
 * A box in world space: centre, three unit axes (u along the heading, v up,
 * w across) and half sizes along them.
 */
export interface Obb {
  c: [number, number, number];
  u: [number, number, number];
  v: [number, number, number];
  w: [number, number, number];
  h: [number, number, number];
}

export function newObb(): Obb {
  return { c: [0, 0, 0], u: [1, 0, 0], v: [0, 1, 0], w: [0, 0, 1], h: [0, 0, 0] };
}

/** The world-space box for `shape` at `at` (written into `out`). */
export function obbOf(shape: BoxShape, at: Placement, out: Obb = newObb()): Obb {
  const yaw = at.yaw ?? 0;
  const pitch = at.pitch ?? 0;
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  // Heading u (pitched up), up v (tilted back by the pitch), across w (level).
  out.u[0] = cy * cp;
  out.u[1] = sp;
  out.u[2] = sy * cp;
  out.v[0] = -cy * sp;
  out.v[1] = cp;
  out.v[2] = -sy * sp;
  out.w[0] = -sy;
  out.w[1] = 0;
  out.w[2] = cy;
  out.h[0] = shape.length / 2;
  out.h[1] = shape.height / 2;
  out.h[2] = shape.width / 2;
  out.c[0] = at.x + out.v[0] * out.h[1];
  out.c[1] = at.y + out.v[1] * out.h[1];
  out.c[2] = at.z + out.v[2] * out.h[1];
  return out;
}

/** World-space bounds of a shape: [minX, minY, minZ, maxX, maxY, maxZ]. */
export function boundsOf(shape: Shape, at: Placement, out: number[] = [0, 0, 0, 0, 0, 0], scratch: Obb = newObb()): number[] {
  if (shape.kind === 'cylinder') {
    out[0] = at.x - shape.radius;
    out[1] = at.y;
    out[2] = at.z - shape.radius;
    out[3] = at.x + shape.radius;
    out[4] = at.y + shape.height;
    out[5] = at.z + shape.radius;
    return out;
  }
  const b = obbOf(shape, at, scratch);
  for (let k = 0; k < 3; k++) {
    const e = Math.abs(b.u[k]!) * b.h[0] + Math.abs(b.v[k]!) * b.h[1] + Math.abs(b.w[k]!) * b.h[2];
    out[k] = b.c[k]! - e;
    out[k + 3] = b.c[k]! + e;
  }
  return out;
}

const axes = (b: Obb, i: number) => (i === 0 ? b.u : i === 1 ? b.v : b.w);

/**
 * Oriented box against oriented box, by the separating axis theorem: the 3
 * face axes of each box and the 9 cross products of their edges. True when
 * they overlap by more than `EPS` on every axis.
 */
export function obbOverlap(a: Obb, b: Obb): boolean {
  // R[i][j] = a.axis(i) · b.axis(j); t = b.c − a.c in a's frame.
  const R = _R;
  const AR = _AR;
  for (let i = 0; i < 3; i++) {
    const ai = axes(a, i);
    for (let j = 0; j < 3; j++) {
      const bj = axes(b, j);
      const r = ai[0] * bj[0] + ai[1] * bj[1] + ai[2] * bj[2];
      R[i * 3 + j] = r;
      // Nudge for near-parallel edges, whose cross products are near zero.
      AR[i * 3 + j] = Math.abs(r) + 1e-9;
    }
  }
  const dx = b.c[0] - a.c[0];
  const dy = b.c[1] - a.c[1];
  const dz = b.c[2] - a.c[2];
  const t0 = dx * a.u[0] + dy * a.u[1] + dz * a.u[2];
  const t1 = dx * a.v[0] + dy * a.v[1] + dz * a.v[2];
  const t2 = dx * a.w[0] + dy * a.w[1] + dz * a.w[2];
  const t = [t0, t1, t2];
  const ah = a.h;
  const bh = b.h;
  // a's face axes.
  for (let i = 0; i < 3; i++) {
    const ra = ah[i]!;
    const rb = bh[0] * AR[i * 3]! + bh[1] * AR[i * 3 + 1]! + bh[2] * AR[i * 3 + 2]!;
    if (Math.abs(t[i]!) >= ra + rb - EPS) return false;
  }
  // b's face axes.
  for (let j = 0; j < 3; j++) {
    const ra = ah[0] * AR[j]! + ah[1] * AR[3 + j]! + ah[2] * AR[6 + j]!;
    const rb = bh[j]!;
    const tj = t0 * R[j]! + t1 * R[3 + j]! + t2 * R[6 + j]!;
    if (Math.abs(tj) >= ra + rb - EPS) return false;
  }
  // Edge-edge axes a_i × b_j.
  for (let i = 0; i < 3; i++) {
    const i1 = (i + 1) % 3;
    const i2 = (i + 2) % 3;
    for (let j = 0; j < 3; j++) {
      const j1 = (j + 1) % 3;
      const j2 = (j + 2) % 3;
      const ra = ah[i1]! * AR[i2 * 3 + j]! + ah[i2]! * AR[i1 * 3 + j]!;
      const rb = bh[j1]! * AR[i * 3 + j2]! + bh[j2]! * AR[i * 3 + j1]!;
      // Parallel edges give no axis (their cross product vanishes): the face axes cover them.
      const r = R[i * 3 + j]!;
      const len = Math.sqrt(Math.max(0, 1 - r * r));
      if (len < 1e-6) continue;
      const d = t[i2]! * R[i1 * 3 + j]! - t[i1]! * R[i2 * 3 + j]!;
      if (Math.abs(d) >= ra + rb - EPS * len) return false;
    }
  }
  return true;
}
const _R = new Float64Array(9);
const _AR = new Float64Array(9);

/** The point of `b` closest to (x, y, z), written into `out`. */
export function closestOnObb(b: Obb, x: number, y: number, z: number, out: number[] = [0, 0, 0]): number[] {
  const dx = x - b.c[0];
  const dy = y - b.c[1];
  const dz = z - b.c[2];
  out[0] = b.c[0];
  out[1] = b.c[1];
  out[2] = b.c[2];
  for (let i = 0; i < 3; i++) {
    const a = axes(b, i);
    const h = b.h[i]!;
    const d = Math.max(-h, Math.min(h, dx * a[0] + dy * a[1] + dz * a[2]));
    out[0] += a[0] * d;
    out[1] += a[1] * d;
    out[2] += a[2] * d;
  }
  return out;
}

/** True when the point is inside the box (deeper than `EPS`). */
export function pointInObb(b: Obb, x: number, y: number, z: number): boolean {
  const dx = x - b.c[0];
  const dy = y - b.c[1];
  const dz = z - b.c[2];
  for (let i = 0; i < 3; i++) {
    const a = axes(b, i);
    if (Math.abs(dx * a[0] + dy * a[1] + dz * a[2]) >= b.h[i]! - EPS) return false;
  }
  return true;
}

/** True when the segment from p to q passes through the box (slab test). */
export function segmentHitsObb(b: Obb, px: number, py: number, pz: number, qx: number, qy: number, qz: number): boolean {
  let t0 = 0;
  let t1 = 1;
  const dx = px - b.c[0];
  const dy = py - b.c[1];
  const dz = pz - b.c[2];
  const ex = qx - px;
  const ey = qy - py;
  const ez = qz - pz;
  for (let i = 0; i < 3; i++) {
    const a = axes(b, i);
    const h = b.h[i]! - EPS;
    const o = dx * a[0] + dy * a[1] + dz * a[2];
    const d = ex * a[0] + ey * a[1] + ez * a[2];
    if (Math.abs(d) < 1e-12) {
      if (Math.abs(o) >= h) return false;
      continue;
    }
    let lo = (-h - o) / d;
    let hi = (h - o) / d;
    if (lo > hi) [lo, hi] = [hi, lo];
    if (lo > t0) t0 = lo;
    if (hi < t1) t1 = hi;
    if (t0 > t1) return false;
  }
  return true;
}

/**
 * An upright cylinder (base centre bx, by, bz) against a box, exactly, for
 * any yaw and pitch: the part of the box within the cylinder's height (a
 * convex solid) seen from above is a convex polygon, and they overlap when
 * that polygon comes within the radius of the axis. Both the height and the
 * radius must overlap by more than `EPS`.
 */
export function cylinderObbOverlap(b: Obb, bx: number, by: number, bz: number, radius: number, height: number): boolean {
  // Quick reject on height: the box's vertical extent.
  const ey = Math.abs(b.u[1]) * b.h[0] + Math.abs(b.v[1]) * b.h[1] + Math.abs(b.w[1]) * b.h[2];
  const lo = by + EPS;
  const hi = by + height - EPS;
  if (hi <= lo || b.c[1] - ey >= hi || b.c[1] + ey <= lo) return false;
  // Quick reject in plan: the box's horizontal extent against the circle's.
  const ex = Math.abs(b.u[0]) * b.h[0] + Math.abs(b.v[0]) * b.h[1] + Math.abs(b.w[0]) * b.h[2];
  const ez = Math.abs(b.u[2]) * b.h[0] + Math.abs(b.v[2]) * b.h[1] + Math.abs(b.w[2]) * b.h[2];
  if (Math.abs(b.c[0] - bx) >= ex + radius || Math.abs(b.c[2] - bz) >= ez + radius) return false;

  // Corners of the box: corner k has signs (±u, ±v, ±w) from bits 0, 1, 2 of k.
  const X = _cx;
  const Y = _cy;
  const Z = _cz;
  for (let k = 0; k < 8; k++) {
    const su = k & 1 ? b.h[0] : -b.h[0];
    const sv = k & 2 ? b.h[1] : -b.h[1];
    const sw = k & 4 ? b.h[2] : -b.h[2];
    X[k] = b.c[0] + b.u[0] * su + b.v[0] * sv + b.w[0] * sw;
    Y[k] = b.c[1] + b.u[1] * su + b.v[1] * sv + b.w[1] * sw;
    Z[k] = b.c[2] + b.u[2] * su + b.v[2] * sv + b.w[2] * sw;
  }
  // Vertices of the box clipped to the slab lo ≤ y ≤ hi, in plan (x, z):
  // corners inside the slab, and where edges cross its two planes.
  const P = _pts;
  let n = 0;
  for (let k = 0; k < 8; k++) {
    if (Y[k]! >= lo && Y[k]! <= hi) {
      P[2 * n] = X[k]!;
      P[2 * n + 1] = Z[k]!;
      n++;
    }
    for (let bit = 1; bit < 8; bit <<= 1) {
      if (k & bit) continue; // each edge once, from its lower corner
      const m = k | bit;
      const ya = Y[k]!;
      const yb = Y[m]!;
      if (ya === yb) continue;
      for (let q = 0; q < 2; q++) {
        const yp = q ? hi : lo;
        if ((ya < yp && yb > yp) || (ya > yp && yb < yp)) {
          const t = (yp - ya) / (yb - ya);
          P[2 * n] = X[k]! + (X[m]! - X[k]!) * t;
          P[2 * n + 1] = Z[k]! + (Z[m]! - Z[k]!) * t;
          n++;
        }
      }
    }
  }
  if (n === 0) return false;
  return circleMeetsHull(P, n, bx, bz, radius - EPS);
}
const _cx = new Float64Array(8);
const _cy = new Float64Array(8);
const _cz = new Float64Array(8);
const _pts = new Float64Array(2 * 40);
const _hull = new Float64Array(2 * 41);
const _ord = new Int32Array(40);

/**
 * True when the circle (cx, cz, r) and the convex hull of the n points in P
 * (x, z pairs) share a point deeper than nothing: the signed distance from the
 * centre to the hull (negative inside) is below r.
 */
function circleMeetsHull(P: Float64Array, n: number, cx: number, cz: number, r: number): boolean {
  // Sort indexes by x then z (insertion sort: n ≤ 40), then Andrew's monotone chain.
  const ord = _ord;
  for (let i = 0; i < n; i++) {
    let j = i;
    while (j > 0) {
      const a = ord[j - 1]!;
      if (P[2 * a]! < P[2 * i]! || (P[2 * a] === P[2 * i] && P[2 * a + 1]! <= P[2 * i + 1]!)) break;
      ord[j] = a;
      j--;
    }
    ord[j] = i;
  }
  const H = _hull;
  let h = 0;
  const cross = (o: number, ax: number, az: number) => (H[2 * (o - 1)]! - H[2 * (o - 2)]!) * (az - H[2 * (o - 2) + 1]!) - (H[2 * (o - 1) + 1]! - H[2 * (o - 2) + 1]!) * (ax - H[2 * (o - 2)]!);
  for (let pass = 0; pass < 2; pass++) {
    const start = h;
    for (let s = 0; s < n; s++) {
      const i = ord[pass ? n - 1 - s : s]!;
      const x = P[2 * i]!;
      const z = P[2 * i + 1]!;
      while (h - start >= 2 && cross(h, x, z) <= 1e-15) h--;
      H[2 * h] = x;
      H[2 * h + 1] = z;
      h++;
    }
    h--; // the last point of each chain is the first of the other
  }
  if (h < 1) h = 1;
  // Signed distance: max over edges of the outward distance when inside; else distance to the boundary.
  let inside = h >= 3;
  let best = Infinity;
  for (let i = 0; i < h; i++) {
    const ax = H[2 * i]!;
    const az = H[2 * i + 1]!;
    const j = (i + 1) % h;
    const bx = H[2 * j]!;
    const bz = H[2 * j + 1]!;
    const dx = bx - ax;
    const dz = bz - az;
    const len2 = dx * dx + dz * dz;
    const t = len2 > 0 ? Math.max(0, Math.min(1, ((cx - ax) * dx + (cz - az) * dz) / len2)) : 0;
    const d = Math.hypot(cx - (ax + t * dx), cz - (az + t * dz));
    if (d < best) best = d;
    // Counter-clockwise hull: the centre is inside when it is left of every edge.
    if (h >= 3 && dx * (cz - az) - dz * (cx - ax) <= 0) inside = false;
  }
  return inside ? -best < r : best < r;
}

/** Two upright cylinders. */
export function cylinderOverlap(ax: number, ay: number, az: number, ar: number, ah: number, bx: number, by: number, bz: number, br: number, bh: number): boolean {
  if (ay >= by + bh - EPS || by >= ay + ah - EPS) return false;
  const r = ar + br - EPS;
  return (ax - bx) ** 2 + (az - bz) ** 2 < r * r;
}

const _a = newObb();
const _b = newObb();

/** True when two placed shapes overlap. */
export function overlap(s1: Shape, p1: Placement, s2: Shape, p2: Placement): boolean {
  if (s1.kind === 'cylinder' && s2.kind === 'cylinder') return cylinderOverlap(p1.x, p1.y, p1.z, s1.radius, s1.height, p2.x, p2.y, p2.z, s2.radius, s2.height);
  if (s1.kind === 'cylinder') return cylinderObbOverlap(obbOf(s2 as BoxShape, p2, _b), p1.x, p1.y, p1.z, s1.radius, s1.height);
  if (s2.kind === 'cylinder') return cylinderObbOverlap(obbOf(s1, p1, _a), p2.x, p2.y, p2.z, s2.radius, s2.height);
  return obbOverlap(obbOf(s1, p1, _a), obbOf(s2, p2, _b));
}
