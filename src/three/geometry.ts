import { BoxGeometry, BufferGeometry, Float32BufferAttribute, Matrix4, Object3D, Quaternion, Vector3 } from 'three';
import type { Path } from '../core/path.js';

/**
 * Sweep a closed 2D cross-section along a path. The profile's u axis points to
 * the left of travel, v points up; it is placed at each path point.
 */
export function sweep(path: Path, profile: readonly [number, number][]): BufferGeometry {
  const pts = path.points;
  const n = pts.length;
  const m = profile.length;
  const pos: number[] = [];
  for (let i = 0; i < n; i++) {
    const p = pts[i]!;
    // Average heading of the segments either side, so corners stay mitred.
    const a = pts[Math.max(0, i - 1)]!;
    const b = pts[Math.min(n - 1, i + 1)]!;
    const h = Math.atan2(b.z - a.z, b.x - a.x);
    const lx = Math.sin(h);
    const lz = -Math.cos(h);
    for (const [u, v] of profile) pos.push(p.x + lx * u, p.y + v, p.z + lz * u);
  }
  const idx: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    for (let j = 0; j < m; j++) {
      const j2 = (j + 1) % m;
      const a = i * m + j;
      const b = i * m + j2;
      const c = (i + 1) * m + j;
      const d = (i + 1) * m + j2;
      idx.push(a, c, b, b, c, d);
    }
  }
  // End caps (fan; profiles are convex or nearly so).
  for (const [ring, flip] of [
    [0, true],
    [n - 1, false],
  ] as const) {
    const base = ring * m;
    for (let j = 1; j < m - 1; j++) {
      if (flip) idx.push(base, base + j + 1, base + j);
      else idx.push(base, base + j, base + j + 1);
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  const ng = g.toNonIndexed();
  ng.computeVertexNormals();
  g.dispose();
  return ng;
}

/** A rectangle cross-section: `width` wide, from `bottom` to `top` (v), centred on u = offset. */
export function rectProfile(width: number, bottom: number, top: number, offset = 0): [number, number][] {
  const w = width / 2;
  return [
    [offset - w, bottom],
    [offset + w, bottom],
    [offset + w, top],
    [offset - w, top],
  ];
}

/** Unit box with its base at y = 0, for scaling into posts, beams and loads. */
export function unitBox(baseAtZero = true): BoxGeometry {
  const g = new BoxGeometry(1, 1, 1);
  if (baseAtZero) g.translate(0, 0.5, 0);
  return g;
}

const _m = new Matrix4();
const _q = new Quaternion();
const _p = new Vector3();
const _s = new Vector3();
const _o = new Object3D();

/** Matrix for an axis-aligned box from (x0,y0,z0) to (x1,y1,z1), for a unit box with base at 0. */
export function boxMatrix(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): Matrix4 {
  _p.set((x0 + x1) / 2, Math.min(y0, y1), (z0 + z1) / 2);
  _s.set(Math.abs(x1 - x0) || 1e-3, Math.abs(y1 - y0) || 1e-3, Math.abs(z1 - z0) || 1e-3);
  return _m.compose(_p, _q.identity(), _s).clone();
}

/** Set an Object3D's rotation from openflow3d yaw (from +x toward +z) and pitch. */
export function applyYawPitch(obj: Object3D, yaw: number, pitch = 0): void {
  obj.rotation.set(0, -yaw, pitch, 'YZX');
}

export const _tmp = { m: _m, q: _q, p: _p, s: _s, o: _o };
