import { type Obb, type Placement, type Shape, boundsOf, cylinderObbOverlap, cylinderOverlap, newObb, obbOf, obbOverlap } from './shapes.js';

interface Body {
  id: string;
  /** Insertion order: results are always sorted by it, so they never depend on hashing. */
  order: number;
  shape: Shape;
  at: Required<Placement>;
  obb: Obb | null;
  bounds: number[];
  cells: string[];
  tag: string | undefined;
}

export interface CollisionWorldOptions {
  /** Broadphase grid cell size in metres (on the floor plane). Default 2. */
  cell?: number;
}

/**
 * Static shapes in a uniform floor grid (the broadphase) with exact tests
 * behind it, for placement and clearance checks: "would a load here hit
 * anything?", "which things overlap?". Deterministic: results come back in
 * the order bodies were added. No dynamics.
 */
export class CollisionWorld {
  private readonly cell: number;
  private readonly bodies = new Map<string, Body>();
  private readonly grid = new Map<string, Body[]>();
  private next = 0;
  private readonly scratch = newObb();
  private readonly box6 = [0, 0, 0, 0, 0, 0];

  constructor(opts: CollisionWorldOptions = {}) {
    this.cell = opts.cell ?? 2;
    if (!(Number.isFinite(this.cell) && this.cell > 0)) throw new RangeError(`CollisionWorld: cell must be a positive number of metres, got ${opts.cell}`);
  }

  get size(): number {
    return this.bodies.size;
  }

  /** Add a body, or move one: adding an id already in the world replaces that body. `tag` groups bodies, e.g. "belt" or "operator", for filtering. */
  add(id: string, shape: Shape, at: Placement, tag?: string): this {
    checkPlaced(`CollisionWorld.add("${id}")`, shape, at);
    this.remove(id);
    const full = { x: at.x, y: at.y, z: at.z, yaw: at.yaw ?? 0, pitch: at.pitch ?? 0 };
    const bounds = boundsOf(shape, full);
    const body: Body = { id, order: this.next++, shape, at: full, obb: shape.kind === 'box' ? obbOf(shape, full) : null, bounds, cells: [], tag };
    for (const k of this.cellsOf(bounds)) {
      body.cells.push(k);
      let list = this.grid.get(k);
      if (!list) this.grid.set(k, (list = []));
      list.push(body);
    }
    this.bodies.set(id, body);
    return this;
  }

  remove(id: string): boolean {
    const b = this.bodies.get(id);
    if (!b) return false;
    for (const k of b.cells) {
      const list = this.grid.get(k);
      if (!list) continue;
      const i = list.indexOf(b);
      if (i >= 0) list.splice(i, 1);
      if (!list.length) this.grid.delete(k);
    }
    this.bodies.delete(id);
    return true;
  }

  has(id: string): boolean {
    return this.bodies.has(id);
  }

  /**
   * Ids of the bodies that `shape` at `at` would overlap, in insertion order.
   * `skip` leaves bodies out (by id, or by a test on id and tag).
   */
  overlaps(shape: Shape, at: Placement, skip?: string | ((id: string, tag: string | undefined) => boolean)): string[] {
    checkPlaced('CollisionWorld.overlaps', shape, at);
    const bounds = boundsOf(shape, at, this.box6, this.scratch);
    const obb = shape.kind === 'box' ? obbOf(shape, at, newObb()) : null;
    const hits: Body[] = [];
    const seen = new Set<Body>();
    for (const k of this.cellsOf(bounds)) {
      const list = this.grid.get(k);
      if (!list) continue;
      for (const b of list) {
        if (seen.has(b)) continue;
        seen.add(b);
        if (typeof skip === 'string' ? b.id === skip : skip?.(b.id, b.tag)) continue;
        if (!boundsMeet(bounds, b.bounds)) continue;
        if (this.exact(shape, at, obb, b)) hits.push(b);
      }
    }
    return hits.sort((a, b) => a.order - b.order).map((b) => b.id);
  }

  /** True when `shape` at `at` would overlap anything (see `overlaps`). */
  blocked(shape: Shape, at: Placement, skip?: string | ((id: string, tag: string | undefined) => boolean)): boolean {
    return this.overlaps(shape, at, skip).length > 0;
  }

  /** Every overlapping pair of bodies, as [earlier id, later id], sorted. */
  pairs(filter?: (a: string, b: string) => boolean): [string, string][] {
    const out: [Body, Body][] = [];
    const done = new Set<string>();
    for (const list of this.grid.values()) {
      for (let i = 0; i < list.length; i++) {
        for (let j = i + 1; j < list.length; j++) {
          let a = list[i] as Body;
          let b = list[j] as Body;
          if (a.order > b.order) [a, b] = [b, a];
          const key = `${a.order}:${b.order}`;
          if (done.has(key)) continue;
          done.add(key);
          if (filter && !filter(a.id, b.id)) continue;
          if (!boundsMeet(a.bounds, b.bounds)) continue;
          if (this.exact(a.shape, a.at, a.obb, b)) out.push([a, b]);
        }
      }
    }
    out.sort((p, q) => p[0].order - q[0].order || p[1].order - q[1].order);
    return out.map(([a, b]) => [a.id, b.id]);
  }

  private exact(shape: Shape, at: Placement, obb: Obb | null, b: Body): boolean {
    if (shape.kind === 'cylinder') {
      if (b.shape.kind === 'cylinder') return cylinderOverlap(at.x, at.y, at.z, shape.radius, shape.height, b.at.x, b.at.y, b.at.z, b.shape.radius, b.shape.height);
      return cylinderObbOverlap(b.obb as Obb, at.x, at.y, at.z, shape.radius, shape.height);
    }
    if (b.shape.kind === 'cylinder') return cylinderObbOverlap(obb as Obb, b.at.x, b.at.y, b.at.z, b.shape.radius, b.shape.height);
    return obbOverlap(obb as Obb, b.obb as Obb);
  }

  private cellsOf(bounds: number[]): string[] {
    const c = this.cell;
    const out: string[] = [];
    const i0 = Math.floor(bounds[0]! / c);
    const i1 = Math.floor(bounds[3]! / c);
    const j0 = Math.floor(bounds[2]! / c);
    const j1 = Math.floor(bounds[5]! / c);
    const n = (i1 - i0 + 1) * (j1 - j0 + 1);
    if (n > MAX_CELLS)
      throw new RangeError(
        `CollisionWorld: a body ${(bounds[3]! - bounds[0]!).toFixed(0)} × ${(bounds[5]! - bounds[2]!).toFixed(0)} m covers ${n} grid cells of ${c} m (most ${MAX_CELLS}); use a bigger cell (CollisionWorldOptions.cell) or split it`,
      );
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) out.push(`${i},${j}`);
    return out;
  }
}

/** Most broadphase cells one body or query may cover (a 2 km square at the default 2 m cell). */
const MAX_CELLS = 1_000_000;

function boundsMeet(a: number[], b: number[]): boolean {
  return a[0]! < b[3]! && b[0]! < a[3]! && a[1]! < b[4]! && b[1]! < a[4]! && a[2]! < b[5]! && b[2]! < a[5]!;
}

/** Throw if a placement or a shape's size isn't finite (a NaN would match no cell, or every test). */
function checkPlaced(what: string, shape: Shape, at: Placement): void {
  if (!at || typeof at !== 'object') throw new TypeError(`${what}: placement must be { x, y, z, yaw?, pitch? }, got ${String(at)}`);
  if (!shape || (shape.kind !== 'box' && shape.kind !== 'cylinder')) throw new TypeError(`${what}: shape must be a box() or cylinder()`);
  for (const k of ['x', 'y', 'z', 'yaw', 'pitch'] as const) {
    const v = at[k];
    // x, y and z are required: a body without them would never be found.
    if (v === undefined && (k === 'yaw' || k === 'pitch')) continue;
    if (!(typeof v === 'number' && Number.isFinite(v))) throw new RangeError(`${what}: placement ${k} must be a finite number, got ${v}`);
  }
  const dims = shape.kind === 'box' ? ([['length', shape.length], ['width', shape.width], ['height', shape.height]] as const) : ([['radius', shape.radius], ['height', shape.height]] as const);
  for (const [k, v] of dims) if (!(Number.isFinite(v) && v >= 0)) throw new RangeError(`${what}: ${shape.kind} ${k} must be a finite number ≥ 0, got ${v}`);
}
