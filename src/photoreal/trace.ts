// The scene the path tracer sees: a copy of the source scene's visible meshes
// in world space, with physically based materials. The path tracer reads
// plain meshes only, so instanced meshes are baked (one mesh per colour) and
// skinned meshes (people) are posed into plain geometry. The source scene is
// never changed. Kept between film frames: meshes that did not change are
// reused, so only what moved is rebuilt.
import {
  Box3,
  BufferAttribute,
  BufferGeometry,
  Color,
  type InstancedMesh,
  type Material,
  Matrix3,
  Matrix4,
  Mesh,
  type Object3D,
  Scene,
  type SkinnedMesh,
  Vector3,
} from 'three';
import { SURFACE_KINDS, type SurfaceKind, type SurfaceSpec, checkSurfaces, classifySurface, keptMaterial, physicalMaterial, surfaceSpec } from './surfaces.js';

/** What went into the traced scene. */
export interface TraceStats {
  /** Meshes traced (after baking). */
  meshes: number;
  /** Instanced meshes baked into plain ones, and their instances. */
  instanced: number;
  instances: number;
  /** Skinned meshes (people) posed into plain geometry. */
  skinned: number;
  /** Meshes left out (overlays, lines, `include`). */
  skipped: number;
  /** Traced meshes of each surface kind. */
  kinds: Partial<Record<SurfaceKind, number>>;
}

export interface TraceOptions {
  materials?: 'physical' | 'keep';
  surfaces?: Partial<Record<SurfaceKind, Partial<SurfaceSpec>>>;
  classify?: (mesh: unknown, material: unknown) => SurfaceKind | null | undefined;
  include?: (object: unknown) => boolean;
  /** The view's theme (its colours say what a material is). */
  theme?: Readonly<Record<string, unknown>>;
}

interface MeshFlags {
  isMesh?: boolean;
  isInstancedMesh?: boolean;
  isSkinnedMesh?: boolean;
}

/**
 * Whether an object is traced by default: a mesh, not an overlay. Left out:
 * the heat map, the selection and hover markers (basic materials drawn over
 * everything), anything tagged `userData.photoreal = false`.
 */
export function tracedByDefault(object: Object3D): boolean {
  const o = object as Object3D & MeshFlags & { material?: Material | Material[] };
  if (!o.isMesh) return false;
  for (let p: Object3D | null = object; p; p = p.parent) {
    if (p.userData?.photoreal === false) return false;
    if (p.name === 'heat') return false;
  }
  const mats = Array.isArray(o.material) ? o.material : o.material ? [o.material] : [];
  if (mats.some((m) => (m as Material & { isMeshBasicMaterial?: boolean }).isMeshBasicMaterial && m.depthTest === false)) return false;
  return true;
}

const _m = new Matrix4();
const _n = new Matrix3();
const _v = new Vector3();
const _c = new Color();

/** One geometry with every instance's matrix applied: positions, normals, uvs and the index. */
export function bakeInstances(geometry: BufferGeometry, matrices: readonly Matrix4[]): BufferGeometry {
  const pos = geometry.getAttribute('position');
  const nor = geometry.getAttribute('normal');
  const uv = geometry.getAttribute('uv');
  const index = geometry.getIndex();
  const n = pos.count;
  const k = matrices.length;
  const P = new Float32Array(n * k * 3);
  const N = nor ? new Float32Array(n * k * 3) : null;
  const U = uv ? new Float32Array(n * k * 2) : null;
  for (let j = 0; j < k; j++) {
    const m = matrices[j]!;
    _n.getNormalMatrix(m);
    for (let i = 0; i < n; i++) {
      const o = (j * n + i) * 3;
      _v.fromBufferAttribute(pos, i).applyMatrix4(m);
      P[o] = _v.x;
      P[o + 1] = _v.y;
      P[o + 2] = _v.z;
      if (N && nor) {
        _v.fromBufferAttribute(nor, i).applyMatrix3(_n).normalize();
        N[o] = _v.x;
        N[o + 1] = _v.y;
        N[o + 2] = _v.z;
      }
      if (U && uv) {
        U[(j * n + i) * 2] = uv.getX(i);
        U[(j * n + i) * 2 + 1] = uv.getY(i);
      }
    }
  }
  const out = new BufferGeometry();
  out.setAttribute('position', new BufferAttribute(P, 3));
  if (N) out.setAttribute('normal', new BufferAttribute(N, 3));
  else out.computeVertexNormals();
  if (U) out.setAttribute('uv', new BufferAttribute(U, 2));
  if (index) {
    const c = index.count;
    const total = c * k;
    const I = n * k > 65535 ? new Uint32Array(total) : new Uint16Array(total);
    for (let j = 0; j < k; j++) for (let i = 0; i < c; i++) I[j * c + i] = index.getX(i) + j * n;
    out.setIndex(new BufferAttribute(I, 1));
  }
  return out;
}

/** A skinned mesh's geometry as it is posed now (skin and morphs applied), in the mesh's own space. */
export function poseSkinned(mesh: SkinnedMesh): BufferGeometry {
  const g = mesh.geometry;
  const pos = g.getAttribute('position');
  const P = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    mesh.getVertexPosition(i, _v);
    P[i * 3] = _v.x;
    P[i * 3 + 1] = _v.y;
    P[i * 3 + 2] = _v.z;
  }
  const out = new BufferGeometry();
  out.setAttribute('position', new BufferAttribute(P, 3));
  const uv = g.getAttribute('uv');
  if (uv) out.setAttribute('uv', uv);
  if (g.index) out.setIndex(g.index);
  for (const grp of g.groups) out.addGroup(grp.start, grp.count, grp.materialIndex);
  out.computeVertexNormals();
  return out;
}

interface Baked {
  key: string;
  parts: { geometry: BufferGeometry; color: number | null }[];
}

/** The traced copy of a scene; `update` it from the source before each frame. */
export class TracingScene {
  readonly scene = new Scene();
  /** Bounds of the traced meshes, without the floor and yard (where lights go). */
  readonly bounds = new Box3();
  private readonly proxies = new Map<string, Mesh>();
  private readonly owned = new Set<BufferGeometry>();
  private readonly mats = new Map<string, Material>();
  private readonly baked = new Map<string, Baked>();
  private readonly specs = new Map<SurfaceKind, SurfaceSpec>();

  constructor(private readonly opts: TraceOptions = {}) {
    checkSurfaces(opts.surfaces);
    this.scene.name = 'photoreal';
    this.scene.matrixWorldAutoUpdate = true;
  }

  private spec(kind: SurfaceKind): SurfaceSpec {
    let s = this.specs.get(kind);
    if (!s) this.specs.set(kind, (s = surfaceSpec(kind, this.opts.surfaces)));
    return s;
  }

  private kindOf(mesh: Object3D, material: Material): SurfaceKind {
    const own = this.opts.classify?.(mesh, material);
    if (own !== undefined && own !== null) {
      if (!SURFACE_KINDS.includes(own)) throw new RangeError(`photoreal: classify returned ${JSON.stringify(own)}, which is not a surface kind`);
      return own;
    }
    return classifySurface(mesh, material, this.opts.theme);
  }

  /** The traced material for a source material, made once (per colour for instanced meshes). */
  material(mesh: Object3D, source: Material, color: number | null = null): { material: Material; kind: SurfaceKind } {
    const keep = this.opts.materials === 'keep';
    const kind = keep ? 'generic' : this.kindOf(mesh, source);
    const key = `${source.uuid}|${keep ? 'keep' : kind}|${color ?? ''}`;
    let m = this.mats.get(key);
    if (!m) {
      if (keep) m = color === null ? keptMaterial(source) : physicalMaterial('generic', source, { color: _c.setHex(color).clone() });
      else m = physicalMaterial(kind, source, { spec: this.spec(kind), ...(color === null ? {} : { color: new Color(color) }) });
      this.mats.set(key, m);
    }
    return { material: m, kind };
  }

  /** Copy the source's visible meshes (as they are now) into the traced scene. */
  update(root: Object3D): TraceStats {
    root.updateMatrixWorld(true);
    const stats: TraceStats = { meshes: 0, instanced: 0, instances: 0, skinned: 0, skipped: 0, kinds: {} };
    const seen = new Set<string>();
    const seenInstanced = new Set<string>();
    const include = this.opts.include;
    this.bounds.makeEmpty();
    const count = (kind: SurfaceKind) => (stats.kinds[kind] = (stats.kinds[kind] ?? 0) + 1);
    const place = (key: string, src: Object3D, geometry: BufferGeometry, material: Material | Material[], kind: SurfaceKind, part = 0) => {
      seen.add(key);
      let p = this.proxies.get(key);
      if (!p) {
        p = new Mesh(geometry, material);
        // The path tracer orders meshes by uuid (so materials, the BVH and its
        // noise follow it): a uuid from the source mesh (its id, made in the
        // order the scene was built) and the part of it, not a random one or
        // the order copied, keeps that order the same on every render, and a
        // film frame the same as a still at its time.
        (p as { uuid: string }).uuid = `photoreal-mesh-${String(src.id).padStart(10, '0')}-${String(part).padStart(4, '0')}`;
        p.matrixAutoUpdate = false;
        this.proxies.set(key, p);
        this.scene.add(p);
      }
      p.geometry = geometry;
      p.material = material;
      p.matrix.copy(src.matrixWorld);
      p.matrixWorld.copy(src.matrixWorld);
      stats.meshes++;
      count(kind);
      if (kind !== 'concrete' && kind !== 'asphalt') {
        if (!geometry.boundingBox) geometry.computeBoundingBox();
        this.bounds.union(_box.copy(geometry.boundingBox!).applyMatrix4(src.matrixWorld));
      }
    };
    root.traverseVisible((o) => {
      const f = o as Object3D & MeshFlags;
      if (!f.isMesh) return;
      if (include ? !include(o) : !tracedByDefault(o)) {
        stats.skipped++;
        return;
      }
      const mesh = o as Mesh;
      if (f.isInstancedMesh) {
        seenInstanced.add(mesh.uuid);
        return this.instanced(mesh as unknown as InstancedMesh, stats, place);
      }
      const srcMats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      const mapped = srcMats.map((m) => this.material(mesh, m));
      const material = Array.isArray(mesh.material) ? mapped.map((x) => x.material) : mapped[0]!.material;
      const kind = mapped[0]!.kind;
      if (f.isSkinnedMesh) {
        stats.skinned++;
        const old = this.proxies.get(mesh.uuid);
        if (old && this.owned.has(old.geometry)) (old.geometry.dispose(), this.owned.delete(old.geometry));
        const g = poseSkinned(mesh as SkinnedMesh);
        this.owned.add(g);
        place(mesh.uuid, mesh, g, material, kind);
        return;
      }
      place(mesh.uuid, mesh, mesh.geometry, material, kind);
    });
    for (const [key, p] of this.proxies) {
      if (seen.has(key)) continue;
      p.removeFromParent();
      if (this.owned.has(p.geometry) && ![...this.baked.values()].some((b) => b.parts.some((x) => x.geometry === p.geometry))) (p.geometry.dispose(), this.owned.delete(p.geometry));
      this.proxies.delete(key);
    }
    for (const [uuid, b] of this.baked) {
      if (seenInstanced.has(uuid)) continue;
      for (const part of b.parts) (part.geometry.dispose(), this.owned.delete(part.geometry));
      this.baked.delete(uuid);
    }
    return stats;
  }

  private instanced(mesh: InstancedMesh, stats: TraceStats, place: (key: string, src: Object3D, g: BufferGeometry, m: Material | Material[], kind: SurfaceKind, part: number) => void): void {
    const n = mesh.count;
    if (n <= 0) return;
    stats.instanced++;
    stats.instances += n;
    const colors = mesh.instanceColor;
    const key = `${mesh.geometry.uuid}|${mesh.instanceMatrix.version}|${n}|${colors?.version ?? -1}`;
    let b = this.baked.get(mesh.uuid);
    if (!b || b.key !== key) {
      if (b) for (const part of b.parts) (part.geometry.dispose(), this.owned.delete(part.geometry));
      const groups = new Map<number | null, Matrix4[]>();
      for (let i = 0; i < n; i++) {
        mesh.getMatrixAt(i, _m);
        const c = colors ? (mesh.getColorAt(i, _c), _c.getHex()) : null;
        let list = groups.get(c);
        if (!list) groups.set(c, (list = []));
        list.push(_m.clone());
      }
      b = { key, parts: [] };
      for (const [color, matrices] of groups) {
        const geometry = bakeInstances(mesh.geometry, matrices);
        this.owned.add(geometry);
        b.parts.push({ geometry, color });
      }
      this.baked.set(mesh.uuid, b);
    }
    const source = Array.isArray(mesh.material) ? mesh.material[0]! : mesh.material;
    b.parts.forEach((part, i) => {
      // An instance colour multiplies the material's colour, as three draws it.
      const color = part.color === null ? null : _c.setHex(part.color).multiply((source as Material & { color?: Color }).color ?? _white).getHex();
      const { material, kind } = this.material(mesh, source, color);
      place(`${mesh.uuid}#${i}`, mesh, part.geometry, material, kind, i);
    });
  }

  /** Free the baked geometry and the materials made for tracing (the source scene's are untouched). */
  dispose(): void {
    for (const g of this.owned) g.dispose();
    this.owned.clear();
    for (const m of this.mats.values()) if ((m.name ?? '').startsWith('photoreal:')) m.dispose();
    this.mats.clear();
    this.baked.clear();
    for (const p of this.proxies.values()) p.removeFromParent();
    this.proxies.clear();
  }
}

const _box = new Box3();
const _white = new Color(1, 1, 1);
