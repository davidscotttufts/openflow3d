// Plan outlines from triangle meshes: cut the mesh with a level plane and join
// the cut into closed loops. A wall cut at 1 m comes out as its true outline,
// in pieces either side of a door; a room comes out as its floor shape. Pure
// numbers, no IFC: tested on their own.

export type Pt = [number, number];

/** Twice the signed area (positive when counter-clockwise). */
function area2(p: readonly Pt[]): number {
  let a = 0;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) a += (p[j]![0] - p[i]![0]) * (p[j]![1] + p[i]![1]);
  return a;
}

/** The area of a simple polygon, m². */
export function polygonArea(p: readonly Pt[]): number {
  return Math.abs(area2(p)) / 2;
}

/** True when `q` is inside the polygon (even-odd rule). */
export function insidePolygon(q: Pt, p: readonly Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
    const [xi, yi] = p[i]!;
    const [xj, yj] = p[j]!;
    if (yi > q[1] !== yj > q[1] && q[0] < ((xj - xi) * (q[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** The convex hull, counter-clockwise, without repeated or collinear points. */
export function convexHull(points: readonly Pt[]): Pt[] {
  const p = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cross = (o: Pt, a: Pt, b: Pt) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (list: Pt[]) => {
    const out: Pt[] = [];
    for (const q of list) {
      while (out.length >= 2 && cross(out[out.length - 2]!, out[out.length - 1]!, q) <= 1e-12) out.pop();
      out.push(q);
    }
    out.pop();
    return out;
  };
  return [...half(p), ...half(p.slice().reverse())];
}

/** Drop points that add nothing: repeats, and points on a straight line between their neighbours (within `tol` metres). */
export function simplifyLoop(loop: readonly Pt[], tol = 1e-4): Pt[] {
  let p = loop.filter((q, i) => {
    const prev = loop[(i + loop.length - 1) % loop.length]!;
    return Math.hypot(q[0] - prev[0], q[1] - prev[1]) > tol;
  });
  let changed = true;
  while (changed && p.length > 3) {
    changed = false;
    for (let i = 0; i < p.length && p.length > 3; i++) {
      const a = p[(i + p.length - 1) % p.length]!;
      const b = p[i]!;
      const c = p[(i + 1) % p.length]!;
      const len = Math.hypot(c[0] - a[0], c[1] - a[1]);
      const off = len > 0 ? Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / len : 0;
      if (off <= tol) {
        p = [...p.slice(0, i), ...p.slice(i + 1)];
        changed = true;
        i--;
      }
    }
  }
  return p;
}

/**
 * Cut triangles with the level plane z = `h` and join the cut into closed
 * loops, counter-clockwise, simplified. `tris` holds x, y, z for each corner,
 * nine numbers a triangle. Holes (loops inside another loop) are left out.
 * Pieces that do not close (a mesh with gaps) are replaced by their convex
 * hull, and `open` counts them.
 */
export function sliceOutlines(tris: ArrayLike<number>, h: number): { loops: Pt[][]; open: number } {
  const segs: [Pt, Pt][] = [];
  for (let t = 0; t + 8 < tris.length; t += 9) {
    const pts: Pt[] = [];
    for (let e = 0; e < 3; e++) {
      const a = t + e * 3;
      const b = t + ((e + 1) % 3) * 3;
      const za = tris[a + 2]! - h;
      const zb = tris[b + 2]! - h;
      // A corner exactly on the plane counts as above it, so each crossing is found once.
      if (za >= 0 !== zb >= 0) {
        const s = za / (za - zb);
        pts.push([tris[a]! + s * (tris[b]! - tris[a]!), tris[a + 1]! + s * (tris[b + 1]! - tris[a + 1]!)]);
      }
    }
    if (pts.length === 2) segs.push([pts[0]!, pts[1]!]);
  }
  if (!segs.length) return { loops: [], open: 0 };
  // Join ends that meet (to a tenth of a millimetre).
  const key = (p: Pt) => `${Math.round(p[0] * 1e4)},${Math.round(p[1] * 1e4)}`;
  const at = new Map<string, number[]>();
  segs.forEach((s, i) => {
    for (const p of s) {
      const k = key(p);
      const list = at.get(k);
      if (list) list.push(i);
      else at.set(k, [i]);
    }
  });
  const used = new Uint8Array(segs.length);
  const loops: Pt[][] = [];
  const stray: Pt[] = [];
  let open = 0;
  for (let i = 0; i < segs.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    const chain: Pt[] = [segs[i]![0], segs[i]![1]];
    const startKey = key(chain[0]!);
    let closed = false;
    for (;;) {
      const endKey = key(chain[chain.length - 1]!);
      if (endKey === startKey && chain.length > 2) {
        chain.pop();
        closed = true;
        break;
      }
      const next = (at.get(endKey) ?? []).find((j) => !used[j]);
      if (next === undefined) break;
      used[next] = 1;
      const s = segs[next]!;
      chain.push(key(s[0]) === endKey ? s[1] : s[0]);
    }
    if (closed) loops.push(chain);
    else {
      open++;
      stray.push(...chain);
    }
  }
  if (stray.length >= 3) loops.push(convexHull(stray));
  const clean = loops
    .map((l) => simplifyLoop(l))
    .filter((l) => l.length >= 3 && polygonArea(l) > 1e-6)
    .map((l) => (area2(l) > 0 ? l : l.slice().reverse()));
  // Leave out holes: a loop whose first point is inside a larger loop.
  const outer = clean.filter((l, i) => !clean.some((o, j) => j !== i && polygonArea(o) > polygonArea(l) && insidePolygon(l[0]!, o)));
  return { loops: outer, open };
}

/** Round a plan point to the millimetre. */
export const mm = (v: number): number => Math.round(v * 1000) / 1000 + 0; // + 0: no -0 in the output
