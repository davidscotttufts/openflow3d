// Instanced boxes and shadow flags, shared by the handling renderers
// (./handling.ts) and the live-vehicle renderer (./live.ts). Its own module so
// neither imports the other: handling builds handlingRenderers from live's
// renderer at load time, and a cycle between them left a hole in that list.
import { type BufferGeometry, Euler, InstancedMesh, type Material, Matrix4, type Object3D, Quaternion, Vector3 } from 'three';
import { unitBox } from './geometry.js';

const _p = new Vector3();
const _q = new Quaternion();
const _s = new Vector3();
const _e = new Euler();

/** Matrix for a unit box (base at 0) of size sx × sy × sz, centred on (x, z), base at y, turned by `yaw`. */
export function orientedBox(x: number, y: number, z: number, yaw: number, sx: number, sy: number, sz: number, out = new Matrix4()): Matrix4 {
  _p.set(x, y, z);
  _q.setFromEuler(_e.set(0, -yaw, 0));
  _s.set(sx || 1e-3, sy || 1e-3, sz || 1e-3);
  return out.compose(_p, _q, _s);
}

export function shadow<T extends Object3D>(o: T, cast = true, receive = true): T {
  o.traverse((c) => {
    c.castShadow = cast;
    c.receiveShadow = receive;
  });
  return o;
}

export function instanced(matrices: Matrix4[], material: Material, geometry: BufferGeometry = unitBox()): InstancedMesh {
  const mesh = new InstancedMesh(geometry, material, Math.max(1, matrices.length));
  matrices.forEach((m, i) => mesh.setMatrixAt(i, m));
  mesh.count = matrices.length;
  mesh.instanceMatrix.needsUpdate = true;
  mesh.computeBoundingSphere();
  return mesh;
}

/** A moving set of boxes, re-placed every frame. */
export class Movers {
  readonly mesh: InstancedMesh;
  private readonly m = new Matrix4();
  constructor(count: number, material: Material, name: string) {
    this.mesh = new InstancedMesh(unitBox(), material, Math.max(1, count));
    this.mesh.count = count;
    this.mesh.frustumCulled = false;
    this.mesh.name = name;
  }
  set(i: number, x: number, y: number, z: number, yaw: number, sx: number, sy: number, sz: number): void {
    this.mesh.setMatrixAt(i, orientedBox(x, y, z, yaw, sx, sy, sz, this.m));
  }
  done(count = this.mesh.count): void {
    this.mesh.count = count;
    this.mesh.instanceMatrix.needsUpdate = true;
  }
}
