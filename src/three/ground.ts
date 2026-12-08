// The floor plane and its grid, with openings where equipment goes below floor level (truck
// wells in front of docks). An equipment renderer asks for an opening by setting
// `object.userData.floorCut` to a convex polygon [[x, z], ...] in its own frame.
import { BufferGeometry, Float32BufferAttribute, GridHelper, LineBasicMaterial, LineSegments, Mesh, MeshStandardMaterial, type Object3D, Vector3 } from 'three';

type P = [number, number];

/** Openings asked for by objects under `root`, as convex polygons in world x, z. */
export function floorCuts(root: Object3D): P[][] {
  root.updateMatrixWorld(true);
  const cuts: P[][] = [];
  const v = new Vector3();
  root.traverse((o) => {
    const poly = o.userData.floorCut as P[] | undefined;
    if (!Array.isArray(poly) || poly.length < 3) return;
    cuts.push(poly.map(([x, z]) => {
      v.set(x, 0, z).applyMatrix4(o.matrixWorld);
      return [v.x, v.z] as P;
    }));
  });
  return mergeOverlapping(cuts);
}

/** A floor plane `span` wide centred on (cx, cz), with the openings left out. */
export function floorMesh(cx: number, cz: number, span: number, color: number, cuts: P[][]): Mesh {
  const h = span / 2;
  const x0 = cx - h;
  const x1 = cx + h;
  const z0 = cz - h;
  const z1 = cz + h;
  // Cut into slabs across x at every corner of an opening; in each slab every opening's
  // cross-section changes linearly, so the floor between them is a set of trapezoids.
  const xs = [...new Set([x0, x1, ...cuts.flat().map((p) => Math.min(x1, Math.max(x0, p[0])))])].sort((a, b) => a - b);
  const pos: number[] = [];
  const quad = (xa: number, za0: number, za1: number, xb: number, zb0: number, zb1: number) => {
    // Counter-clockwise seen from above (+y), so the face points up.
    pos.push(xa, 0, za0, xa, 0, za1, xb, 0, zb1, xa, 0, za0, xb, 0, zb1, xb, 0, zb0);
  };
  for (let k = 0; k + 1 < xs.length; k++) {
    const xa = xs[k]!;
    const xb = xs[k + 1]!;
    if (xb - xa < 1e-9) continue;
    const xm = (xa + xb) / 2;
    const spans = cuts
      .map((c) => [section(c, xa + 1e-7 * (xb - xa)), section(c, xb - 1e-7 * (xb - xa)), section(c, xm)] as const)
      .filter((s): s is readonly [[number, number], [number, number], [number, number]] => !!s[0] && !!s[1] && !!s[2])
      .sort((p, q) => p[2][0] - q[2][0]);
    let a: [number, number] = [z0, z0];
    for (const [sa, sb] of spans) {
      quad(xa, a[0], sa[0], xb, a[1], sb[0]);
      a = [sa[1], sb[1]];
    }
    quad(xa, a[0], z1, xb, a[1], z1);
  }
  const geo = new BufferGeometry();
  geo.setAttribute('position', new Float32BufferAttribute(pos, 3));
  geo.computeVertexNormals();
  const floor = new Mesh(geo, new MeshStandardMaterial({ color, roughness: 1 }));
  floor.position.y = -0.001;
  floor.receiveShadow = true;
  floor.name = 'floor';
  return floor;
}

/** The z extent [min, max] of a convex polygon at x, or null where it doesn't reach. */
function section(poly: P[], x: number): [number, number] | null {
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i]!;
    const q = poly[(i + 1) % poly.length]!;
    if ((p[0] - x) * (q[0] - x) > 0 || p[0] === q[0]) continue;
    const z = p[1] + ((x - p[0]) / (q[0] - p[0])) * (q[1] - p[1]);
    lo = Math.min(lo, z);
    hi = Math.max(hi, z);
  }
  return lo <= hi ? [lo, hi] : null;
}

/** A 1 m grid `size` wide centred on (cx, cz), its lines broken where they cross an opening. */
export function gridLines(cx: number, cz: number, size: number, color: number, cuts: P[][]): LineSegments {
  if (!cuts.length) {
    const g = new GridHelper(size, size, color, color);
    g.position.set(cx, 0, cz);
    return g;
  }
  const h = size / 2;
  const pos: number[] = [];
  for (let i = 0; i <= size; i++) {
    const k = -h + i;
    for (const [a, b] of [[[cx + k, cz - h], [cx + k, cz + h]], [[cx - h, cz + k], [cx + h, cz + k]]] as [P, P][]) {
      for (const [t0, t1] of outside(a, b, cuts)) {
        pos.push(a[0] + (b[0] - a[0]) * t0, 0, a[1] + (b[1] - a[1]) * t0, a[0] + (b[0] - a[0]) * t1, 0, a[1] + (b[1] - a[1]) * t1);
      }
    }
  }
  const geo = new BufferGeometry();
  geo.setAttribute('position', new Float32BufferAttribute(pos, 3));
  const lines = new LineSegments(geo, new LineBasicMaterial({ color }));
  lines.name = 'grid';
  return lines;
}

/** Parts [t0, t1] of the segment a→b outside every convex polygon. */
function outside(a: P, b: P, polys: P[][]): [number, number][] {
  let parts: [number, number][] = [[0, 1]];
  for (const poly of polys) {
    const ins = clip(a, b, poly);
    if (!ins) continue;
    const next: [number, number][] = [];
    for (const [s, e] of parts) {
      if (ins[1] <= s || ins[0] >= e) next.push([s, e]);
      else {
        if (ins[0] > s) next.push([s, ins[0]]);
        if (ins[1] < e) next.push([ins[1], e]);
      }
    }
    parts = next;
  }
  return parts;
}

/** Cyrus–Beck: the part [t0, t1] of a→b inside a convex polygon, or null. */
function clip(a: P, b: P, poly: P[]): [number, number] | null {
  const sign = area(poly) > 0 ? 1 : -1;
  let t0 = 0;
  let t1 = 1;
  const dx = b[0] - a[0];
  const dz = b[1] - a[1];
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i]!;
    const q = poly[(i + 1) % poly.length]!;
    // Inward normal of edge p→q.
    const nx = -(q[1] - p[1]) * sign;
    const nz = (q[0] - p[0]) * sign;
    const num = nx * (a[0] - p[0]) + nz * (a[1] - p[1]);
    const den = nx * dx + nz * dz;
    if (Math.abs(den) < 1e-12) {
      if (num < 0) return null;
      continue;
    }
    const t = -num / den;
    if (den > 0) t0 = Math.max(t0, t);
    else t1 = Math.min(t1, t);
    if (t0 >= t1) return null;
  }
  return [t0, t1];
}

function area(poly: P[]): number {
  let s = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i]!;
    const q = poly[(i + 1) % poly.length]!;
    s += p[0] * q[1] - q[0] * p[1];
  }
  return s / 2;
}

/** Openings that overlap (wells of neighbouring docks) become one: their convex hull. */
function mergeOverlapping(polys: P[][]): P[][] {
  const out = polys.map((p) => p.slice());
  for (let merged = true; merged; ) {
    merged = false;
    for (let i = 0; i < out.length && !merged; i++) {
      for (let j = i + 1; j < out.length && !merged; j++) {
        if (overlap(out[i]!, out[j]!)) {
          out[i] = hull([...out[i]!, ...out[j]!]);
          out.splice(j, 1);
          merged = true;
        }
      }
    }
  }
  return out;
}

/** Separating-axis test for two convex polygons (touching counts as overlapping). */
function overlap(a: P[], b: P[]): boolean {
  for (const poly of [a, b]) {
    for (let i = 0; i < poly.length; i++) {
      const p = poly[i]!;
      const q = poly[(i + 1) % poly.length]!;
      const nx = -(q[1] - p[1]);
      const nz = q[0] - p[0];
      const proj = (s: P[]) => s.map(([x, z]) => x * nx + z * nz);
      const pa = proj(a);
      const pb = proj(b);
      if (Math.max(...pa) < Math.min(...pb) - 1e-6 || Math.max(...pb) < Math.min(...pa) - 1e-6) return false;
    }
  }
  return true;
}

/** Convex hull (monotone chain), counter-clockwise. */
function hull(pts: P[]): P[] {
  const s = pts.slice().sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  const cross = (o: P, a: P, b: P) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: P[] = [];
  for (const p of s) {
    while (lower.length >= 2 && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, p) <= 1e-9) lower.pop();
    lower.push(p);
  }
  const upper: P[] = [];
  for (const p of s.reverse()) {
    while (upper.length >= 2 && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, p) <= 1e-9) upper.pop();
    upper.push(p);
  }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}
