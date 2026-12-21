// Check mode: the simulated equipment's outlines drawn over the camera's
// real picture, so a camera that has been knocked or has drifted is obvious.
// Outlines are the edges of the boxes that coverage uses (racks, beds,
// tables, the file's walls and boxes) plus the vehicles, projected through
// the camera's lens. No DOM and no three.js.
import type { Simulation } from '../core/simulation.js';
import { type Obb, box, obbOf } from '../core/collide/shapes.js';
import { Fleet } from '../core/equipment/fleet.js';
import { sceneOccluders } from './coverage.js';
import { type CameraLens, type CameraPose, poseAxes, projectCamera } from './model.js';
import type { CameraPoint, CamerasFile } from './spec.js';

/** A box to outline, with the id of what it belongs to. */
export interface OutlineBox {
  id: string;
  obb: Obb;
}

/** Size of a vehicle's outline box [length, width, height], metres (an assumption: a small mobile robot). */
export const VEHICLE_BOX: CameraPoint = [1.0, 0.7, 0.45];

/** The boxes check mode outlines now: the scene's occluders (see `sceneOccluders`) and every vehicle where it is. */
export function equipmentBoxes(sim: Simulation | null, file?: Pick<CamerasFile, 'occluders'> | null): OutlineBox[] {
  const out: OutlineBox[] = sceneOccluders(sim, file).map((o) => ({ id: o.id, obb: o.obb }));
  if (sim)
    for (const n of sim.nodes)
      if (n instanceof Fleet)
        for (const v of n.vehicles) out.push({ id: `${n.id}/${v.index}`, obb: obbOf(box(VEHICLE_BOX[0], VEHICLE_BOX[1], VEHICLE_BOX[2]), { x: v.pos.x, y: v.pos.y + VEHICLE_BOX[2] / 2, z: v.pos.z, yaw: v.yaw }) });
  return out;
}

/** The 8 corners of a box. */
export function boxCorners(b: Obb): CameraPoint[] {
  const out: CameraPoint[] = [];
  for (const sx of [-1, 1])
    for (const sy of [-1, 1])
      for (const sz of [-1, 1]) {
        const p: CameraPoint = [b.c[0], b.c[1], b.c[2]];
        for (let k = 0; k < 3; k++) p[k]! += sx * b.h[0] * b.u[k]! + sy * b.h[1] * b.v[k]! + sz * b.h[2] * b.w[k]!;
        out.push(p);
      }
  return out;
}

/** The corner pairs of a box's 12 edges (indices into `boxCorners`). */
export const BOX_EDGES: readonly [number, number][] = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];

/**
 * Each box's edges as lines of pixels in the camera's picture: through the
 * full lens (`distorted`, the real picture as delivered) or as a pinhole
 * (the overlay, after the distortion is taken out). Edges are cut into
 * `step`-metre pieces so curved (distorted) edges follow the lens; pieces
 * behind the camera are left out.
 */
export function projectOutlines(boxes: readonly OutlineBox[], pose: CameraPose, lens: CameraLens, opts: { distorted?: boolean; step?: number } = {}): { id: string; lines: [number, number][][] }[] {
  const axes = poseAxes(pose);
  const l = opts.distorted === false ? { ...lens, distortion: null } : lens;
  const step = opts.step ?? 0.25;
  return boxes.map((b) => {
    const c = boxCorners(b.obb);
    const lines: [number, number][][] = [];
    for (const [i, j] of BOX_EDGES) {
      const a = c[i]!;
      const e = c[j]!;
      const len = Math.hypot(e[0] - a[0], e[1] - a[1], e[2] - a[2]);
      const n = Math.max(1, Math.ceil(len / step));
      let run: [number, number][] = [];
      for (let k = 0; k <= n; k++) {
        const s = k / n;
        const q = projectCamera(pose, l, [a[0] + (e[0] - a[0]) * s, a[1] + (e[1] - a[1]) * s, a[2] + (e[2] - a[2]) * s], axes);
        if (q) run.push([q.u, q.v]);
        else if (run.length) {
          if (run.length > 1) lines.push(run);
          run = [];
        }
      }
      if (run.length > 1) lines.push(run);
    }
    return { id: b.id, lines };
  });
}

/**
 * The model point under a ray from `origin` along `dir` (unit): the nearest
 * hit on a box, else on the floor (y = 0), else null. For clicking model
 * points when lining a camera up.
 */
export function rayHit(origin: CameraPoint, dir: CameraPoint, boxes: readonly OutlineBox[]): CameraPoint | null {
  let best = Infinity;
  for (const { obb: b } of boxes) {
    let t0 = -Infinity;
    let t1 = Infinity;
    const d = [origin[0] - b.c[0], origin[1] - b.c[1], origin[2] - b.c[2]];
    let miss = false;
    for (const [axis, h] of [[b.u, b.h[0]], [b.v, b.h[1]], [b.w, b.h[2]]] as const) {
      const o = d[0]! * axis[0] + d[1]! * axis[1] + d[2]! * axis[2];
      const r = dir[0] * axis[0] + dir[1] * axis[1] + dir[2] * axis[2];
      if (Math.abs(r) < 1e-12) {
        if (Math.abs(o) > h) miss = true;
        continue;
      }
      const a = (-h - o) / r;
      const c = (h - o) / r;
      t0 = Math.max(t0, Math.min(a, c));
      t1 = Math.min(t1, Math.max(a, c));
    }
    if (miss || t0 > t1 || t1 < 0) continue;
    const t = t0 >= 0 ? t0 : t1;
    if (t < best) best = t;
  }
  if (dir[1] < -1e-9) {
    const t = -origin[1] / dir[1];
    if (t > 0 && t < best) best = t;
  }
  return Number.isFinite(best) ? [origin[0] + dir[0] * best, origin[1] + dir[1] * best, origin[2] + dir[2] * best] : null;
}
