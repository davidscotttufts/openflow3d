// Building blocks for scenery: boxes and cylinders gathered by material and
// drawn as one instanced mesh each, so a whole yard is a few dozen draw calls.
import { BoxGeometry, type BufferGeometry, CylinderGeometry, Euler, Group, InstancedMesh, type Material, Matrix4, Mesh, MeshStandardMaterial, type Object3D, Quaternion, Vector3 } from 'three';

const v0 = new Vector3();
const v1 = new Vector3();
const q0 = new Quaternion();
const e0 = new Euler();

/** A matrix placing something at (x, y, z), turned by `h` (three.js rotation.y), scaled per axis. */
export function placed(x: number, y: number, z: number, h = 0, sx = 1, sy = 1, sz = 1): Matrix4 {
  return new Matrix4().compose(v0.set(x, y, z), q0.setFromEuler(e0.set(0, h, 0)), v1.set(sx, sy, sz));
}

/** Collects shapes by material, then builds them into one group. */
export class Kit {
  private readonly sets = new Map<string, { geo: BufferGeometry; mat: Material; at: Matrix4[]; cast: boolean; receive: boolean }>();
  private readonly geos: BufferGeometry[] = [];
  private ids = new Map<object, number>();
  /** Multiplied into every placement while set (to build a repeated thing in its own frame). */
  frame: Matrix4 | null = null;
  private readonly cube = this.own(new BoxGeometry(1, 1, 1));
  private readonly tube = this.own(new CylinderGeometry(0.5, 0.5, 1, 20));

  private own<T extends BufferGeometry>(g: T): T {
    this.geos.push(g);
    return g;
  }

  private id(o: object): number {
    let n = this.ids.get(o);
    if (n === undefined) this.ids.set(o, (n = this.ids.size));
    return n;
  }

  /** Any geometry at a matrix. The kit frees geometries it was given with `keep` false. */
  add(geo: BufferGeometry, mat: Material, at: Matrix4, o: { cast?: boolean; receive?: boolean } = {}): void {
    const cast = o.cast ?? true;
    const receive = o.receive ?? true;
    const key = `${this.id(geo)}|${this.id(mat)}|${cast}|${receive}`;
    let s = this.sets.get(key);
    if (!s) this.sets.set(key, (s = { geo, mat, at: [], cast, receive }));
    s.at.push(this.frame ? new Matrix4().multiplyMatrices(this.frame, at) : at);
  }

  /** A geometry the kit frees with itself. */
  geometry<T extends BufferGeometry>(g: T): T {
    return this.own(g);
  }

  /** A box between two corners. */
  box(mat: Material, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, o?: { cast?: boolean; receive?: boolean }): void {
    if (x1 - x0 < 1e-4 || y1 - y0 < 1e-4 || z1 - z0 < 1e-4) return;
    this.add(this.cube, mat, placed((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2, 0, x1 - x0, y1 - y0, z1 - z0), o);
  }

  /** A box of a size, standing on (x, y, z) and turned by `h`. */
  block(mat: Material, x: number, y: number, z: number, w: number, hgt: number, d: number, h = 0, o?: { cast?: boolean; receive?: boolean }): void {
    this.add(this.cube, mat, placed(x, y + hgt / 2, z, h, w, hgt, d), o);
  }

  /** An upright cylinder of a diameter, standing on (x, y, z). */
  post(mat: Material, x: number, y: number, z: number, diameter: number, hgt: number, o?: { cast?: boolean; receive?: boolean }): void {
    this.add(this.tube, mat, placed(x, y + hgt / 2, z, 0, diameter, hgt, diameter), o);
  }

  /** A round bar between two points. */
  bar(mat: Material, a: readonly [number, number, number], b: readonly [number, number, number], diameter: number, o?: { cast?: boolean; receive?: boolean }): void {
    const d = new Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    const len = d.length();
    if (len < 1e-4) return;
    const q = new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), d.normalize());
    this.add(this.tube, mat, new Matrix4().compose(new Vector3((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2), q, new Vector3(diameter, len, diameter)), o);
  }

  /** Everything added so far, as instanced meshes in `into` (a new group by default); the kit is then empty. */
  build(into: Object3D = new Group(), name = ''): Object3D {
    for (const s of this.sets.values()) {
      let m: Mesh;
      if (s.at.length === 1) {
        m = new Mesh(s.geo, s.mat);
        s.at[0]!.decompose(m.position, m.quaternion, m.scale);
      } else {
        const im = new InstancedMesh(s.geo, s.mat, s.at.length);
        s.at.forEach((x, i) => im.setMatrixAt(i, x));
        im.computeBoundingSphere();
        im.computeBoundingBox();
        m = im;
      }
      m.castShadow = s.cast;
      m.receiveShadow = s.receive;
      m.name = name;
      into.add(m);
    }
    this.sets.clear();
    return into;
  }

  dispose(): void {
    for (const g of this.geos) g.dispose();
  }
}

/** A plain painted material. */
export const paint = (color: number, roughness = 0.6, metalness = 0.1, more: ConstructorParameters<typeof MeshStandardMaterial>[0] = {}) => new MeshStandardMaterial({ color, roughness, metalness, ...more });

/** Free the materials and geometries under an object (not shared textures). */
export function freeTree(root: Object3D): void {
  root.traverse((o) => {
    const m = o as Mesh;
    if (!m.isMesh) return;
    m.geometry.dispose();
    for (const x of Array.isArray(m.material) ? m.material : [m.material]) x.dispose();
    (m as unknown as InstancedMesh).isInstancedMesh && (m as unknown as InstancedMesh).dispose();
  });
}
