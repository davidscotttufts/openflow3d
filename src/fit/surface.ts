/**
 * An index over a triangle mesh for casting: a grid over the floor plan (x and
 * z) with each cell's triangles. A cast straight down looks at one cell; any
 * other ray walks the cells it crosses.
 */
import { meshBounds } from './mesh.js';
import { FIT_LIMITS, type FitBounds, type FitMesh, type FitVec3, finite, numberOption } from './spec.js';

/** Options for `buildSurfaceIndex`. */
export interface SurfaceIndexOptions {
  /** Cell size in metres. Default: chosen from the mesh, about one triangle per cell. */
  cell?: number;
}

/** Where a ray met the mesh. */
export interface RayHit {
  /** Distance along the ray, in the ray direction's own length units (metres for a unit direction). */
  distance: number;
  point: FitVec3;
  /** The triangle's number in the mesh. */
  triangle: number;
}

const EDGE = 1e-9;

/** A triangle mesh with a grid over it. Make one with `buildSurfaceIndex`; it is read only. */
export class SurfaceIndex {
  /** @internal */
  constructor(
    readonly mesh: FitMesh,
    /** The box around the mesh. */
    readonly bounds: FitBounds,
    /** Cell size, metres. */
    readonly cell: number,
    /** Cells along x and along z. */
    readonly nx: number,
    readonly nz: number,
    private readonly start: Uint32Array,
    private readonly items: Uint32Array,
  ) {}

  /** Triangles in the mesh. */
  get triangles(): number {
    return this.mesh.indices.length / 3;
  }

  /**
   * The height of the highest surface straight under (or over) the point
   * x, z, or null where there is none. `below` and `above` bound the answer:
   * only surfaces with above ≤ y ≤ below count, so `below` set under a roof or
   * a mezzanine skips it. Only surfaces that face up count: the underside of
   * a slab is not a place to rest on (see `underside`).
   */
  down(x: number, z: number, below = Infinity, above = -Infinity): number | null {
    return this.cast('SurfaceIndex.down', x, z, below, above, 1);
  }

  /**
   * The same for surfaces that face down: the height of the highest one, or
   * null. Where `down` finds nothing and this does, the model has only an
   * underside there, or its triangles are wound the wrong way round.
   */
  underside(x: number, z: number, below = Infinity, above = -Infinity): number | null {
    return this.cast('SurfaceIndex.underside', x, z, below, above, -1);
  }

  private cast(where: string, x: number, z: number, below: number, above: number, facing: 1 | -1): number | null {
    finite(where, 'x', x);
    finite(where, 'z', z);
    const { bounds, cell, nx, nz, start, items } = this;
    const cx = Math.floor((x - bounds.min[0]) / cell);
    const cz = Math.floor((z - bounds.min[2]) / cell);
    if (cx < 0 || cz < 0 || cx > nx || cz > nz) return null;
    // A point on the far edge of the box belongs to the last cell.
    const c = Math.min(cz, nz - 1) * nx + Math.min(cx, nx - 1);
    const p = this.mesh.positions;
    const idx = this.mesh.indices;
    const both = this.mesh.twoSided;
    let best = -Infinity;
    for (let k = start[c]!; k < start[c + 1]!; k++) {
      const t = items[k]! * 3;
      const a = idx[t]! * 3;
      const b = idx[t + 1]! * 3;
      const d = idx[t + 2]! * 3;
      const ax = p[a]!;
      const az = p[a + 2]!;
      const e1x = p[b]! - ax;
      const e1z = p[b + 2]! - az;
      const e2x = p[d]! - ax;
      const e2z = p[d + 2]! - az;
      const det = e1x * e2z - e1z * e2x;
      // A triangle that stands upright has no area in the plan: nothing rests on it.
      if (det > -1e-14 && det < 1e-14) continue;
      // Seen from above, a triangle that faces up has a negative determinant here (x to the right, z towards the viewer).
      if (det * facing > 0 && !both?.[items[k]!]) continue;
      const px = x - ax;
      const pz = z - az;
      const u = (px * e2z - pz * e2x) / det;
      const v = (e1x * pz - e1z * px) / det;
      if (u < -EDGE || v < -EDGE || u + v > 1 + EDGE) continue;
      const y = p[a + 1]! + u * (p[b + 1]! - p[a + 1]!) + v * (p[d + 1]! - p[a + 1]!);
      if (y > best && y <= below && y >= above) best = y;
    }
    return best === -Infinity ? null : best;
  }

  /**
   * The first place a ray meets the mesh within `maxDistance`, or null. Both
   * faces of a triangle count. `direction` need not be a unit vector;
   * distances are then in its lengths.
   */
  ray(origin: FitVec3, direction: FitVec3, maxDistance = Infinity): RayHit | null {
    for (let k = 0; k < 3; k++) {
      finite('SurfaceIndex.ray', 'origin', origin?.[k]);
      finite('SurfaceIndex.ray', 'direction', direction?.[k]);
    }
    if (typeof maxDistance !== 'number' || Number.isNaN(maxDistance) || maxDistance < 0) throw new RangeError('SurfaceIndex.ray: maxDistance must be a number, 0 or more');
    const [ox, oy, oz] = origin;
    const [dx, dy, dz] = direction;
    if (dx === 0 && dy === 0 && dz === 0) throw new RangeError('SurfaceIndex.ray: direction must not be [0, 0, 0]');
    const { bounds, cell, nx, nz, start, items } = this;
    // Clip the ray to the box in the plan.
    let t0 = 0;
    let t1 = maxDistance;
    for (const [o, d, lo, hi] of [[ox, dx, bounds.min[0], bounds.min[0] + nx * cell], [oz, dz, bounds.min[2], bounds.min[2] + nz * cell]] as const) {
      if (d === 0) {
        if (o < lo || o > hi) return null;
        continue;
      }
      const a = (lo - o) / d;
      const b = (hi - o) / d;
      t0 = Math.max(t0, Math.min(a, b));
      t1 = Math.min(t1, Math.max(a, b));
    }
    if (t0 > t1) return null;
    const p = this.mesh.positions;
    const idx = this.mesh.indices;
    const clampCell = (v: number, n: number) => Math.min(n - 1, Math.max(0, Math.floor(v)));
    let cx = clampCell((ox + dx * t0 - bounds.min[0]) / cell, nx);
    let cz = clampCell((oz + dz * t0 - bounds.min[2]) / cell, nz);
    const stepX = dx > 0 ? 1 : -1;
    const stepZ = dz > 0 ? 1 : -1;
    const edge = (c: number, step: number, o: number, d: number, min: number) => (d === 0 ? Infinity : (min + (c + (step > 0 ? 1 : 0)) * cell - o) / d);
    let nextX = edge(cx, stepX, ox, dx, bounds.min[0]);
    let nextZ = edge(cz, stepZ, oz, dz, bounds.min[2]);
    let best = t1;
    let found = -1;
    for (;;) {
      const c = cz * nx + cx;
      for (let k = start[c]!; k < start[c + 1]!; k++) {
        const tri = items[k]!;
        const t = tri * 3;
        const a = idx[t]! * 3;
        const b = idx[t + 1]! * 3;
        const d = idx[t + 2]! * 3;
        // Möller and Trumbore.
        const e1x = p[b]! - p[a]!;
        const e1y = p[b + 1]! - p[a + 1]!;
        const e1z = p[b + 2]! - p[a + 2]!;
        const e2x = p[d]! - p[a]!;
        const e2y = p[d + 1]! - p[a + 1]!;
        const e2z = p[d + 2]! - p[a + 2]!;
        const hx = dy * e2z - dz * e2y;
        const hy = dz * e2x - dx * e2z;
        const hz = dx * e2y - dy * e2x;
        const det = e1x * hx + e1y * hy + e1z * hz;
        if (det > -1e-14 && det < 1e-14) continue;
        const sx = ox - p[a]!;
        const sy = oy - p[a + 1]!;
        const sz = oz - p[a + 2]!;
        const u = (sx * hx + sy * hy + sz * hz) / det;
        if (u < -EDGE || u > 1 + EDGE) continue;
        const qx = sy * e1z - sz * e1y;
        const qy = sz * e1x - sx * e1z;
        const qz = sx * e1y - sy * e1x;
        const v = (dx * qx + dy * qy + dz * qz) / det;
        if (v < -EDGE || u + v > 1 + EDGE) continue;
        const dist = (e2x * qx + e2y * qy + e2z * qz) / det;
        if (dist >= 0 && dist <= best) {
          best = dist;
          found = tri;
        }
      }
      // The next cell, unless the nearest hit so far is before it.
      const next = Math.min(nextX, nextZ);
      if (next > best || next === Infinity) break;
      if (nextX <= nextZ) {
        cx += stepX;
        if (cx < 0 || cx >= nx) break;
        nextX = edge(cx, stepX, ox, dx, bounds.min[0]);
      } else {
        cz += stepZ;
        if (cz < 0 || cz >= nz) break;
        nextZ = edge(cz, stepZ, oz, dz, bounds.min[2]);
      }
    }
    return found < 0 ? null : { distance: best, point: [ox + dx * best, oy + dy * best, oz + dz * best], triangle: found };
  }
}

/**
 * Build the index for a mesh. Linear in the number of triangles; the mesh is
 * kept, not copied, so do not change it afterwards. A mesh without triangles
 * gives an index on which every cast misses.
 */
export function buildSurfaceIndex(mesh: FitMesh, opts: SurfaceIndexOptions = {}): SurfaceIndex {
  if (!mesh || !(mesh.positions instanceof Float32Array) || !(mesh.indices instanceof Uint32Array)) throw new TypeError('buildSurfaceIndex: mesh must be a FitMesh (fitMesh, meshFromGlb and meshFromParts make one)');
  const n = mesh.indices.length / 3;
  if (mesh.twoSided !== undefined && !(mesh.twoSided instanceof Uint8Array && mesh.twoSided.length === n)) throw new TypeError('buildSurfaceIndex: mesh.twoSided must hold one number per triangle');
  if (n > FIT_LIMITS.maxTriangles) throw new RangeError(`buildSurfaceIndex: ${n} triangles; at most ${FIT_LIMITS.maxTriangles}`);
  const bounds = meshBounds(mesh) ?? { min: [0, 0, 0], max: [0, 0, 0] };
  const w = bounds.max[0] - bounds.min[0];
  const d = bounds.max[2] - bounds.min[2];
  const smallest = Math.max(w, d, 1e-6) / 4096;
  let cell = numberOption('buildSurfaceIndex', 'cell', opts.cell, 0, 1e-6, 1e6);
  const given = cell > 0;
  if (!given) cell = Math.max(Math.sqrt((Math.max(w, 1e-6) * Math.max(d, 1e-6)) / Math.max(n, 1)), smallest);
  const p = mesh.positions;
  const idx = mesh.indices;
  for (;;) {
    const nx = Math.max(1, Math.ceil(w / cell));
    const nz = Math.max(1, Math.ceil(d / cell));
    if (nx * nz > FIT_LIMITS.maxCells) {
      if (given) throw new RangeError(`buildSurfaceIndex: cell ${cell} m gives ${nx} × ${nz} cells; at most ${FIT_LIMITS.maxCells}`);
      cell *= 2;
      continue;
    }
    const counts = new Uint32Array(nx * nz + 1);
    const span = new Int32Array(n * 4);
    let total = 0;
    for (let t = 0; t < n; t++) {
      const a = idx[t * 3]! * 3;
      const b = idx[t * 3 + 1]! * 3;
      const c = idx[t * 3 + 2]! * 3;
      const x0 = Math.min(nx - 1, Math.max(0, Math.floor((Math.min(p[a]!, p[b]!, p[c]!) - bounds.min[0]) / cell)));
      const x1 = Math.min(nx - 1, Math.max(0, Math.floor((Math.max(p[a]!, p[b]!, p[c]!) - bounds.min[0]) / cell)));
      const z0 = Math.min(nz - 1, Math.max(0, Math.floor((Math.min(p[a + 2]!, p[b + 2]!, p[c + 2]!) - bounds.min[2]) / cell)));
      const z1 = Math.min(nz - 1, Math.max(0, Math.floor((Math.max(p[a + 2]!, p[b + 2]!, p[c + 2]!) - bounds.min[2]) / cell)));
      span[t * 4] = x0;
      span[t * 4 + 1] = x1;
      span[t * 4 + 2] = z0;
      span[t * 4 + 3] = z1;
      total += (x1 - x0 + 1) * (z1 - z0 + 1);
      if (total > 0xfff00000) break;
    }
    // A few large triangles (a floor) over many small cells: use larger cells instead of a long list.
    if (!given && total > 8 * n + 4096 && nx * nz > 1) {
      cell *= 2;
      continue;
    }
    if (total > 0xfff00000) throw new RangeError(`buildSurfaceIndex: cell ${cell} m is too small for this mesh; give a larger one`);
    for (let t = 0; t < n; t++) for (let z = span[t * 4 + 2]!; z <= span[t * 4 + 3]!; z++) for (let x = span[t * 4]!; x <= span[t * 4 + 1]!; x++) counts[z * nx + x + 1]!++;
    for (let i = 0; i < nx * nz; i++) counts[i + 1]! += counts[i]!;
    const items = new Uint32Array(total);
    const fill = counts.slice(0, nx * nz);
    for (let t = 0; t < n; t++) for (let z = span[t * 4 + 2]!; z <= span[t * 4 + 3]!; z++) for (let x = span[t * 4]!; x <= span[t * 4 + 1]!; x++) items[fill[z * nx + x]!++] = t;
    return new SurfaceIndex(mesh, bounds, cell, nx, nz, counts, items);
  }
}
