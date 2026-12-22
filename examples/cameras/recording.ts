// The demo "real camera": a recording of the twin itself, as one of the
// example site's cameras would see it, made honestly with the library's own
// lens maths. No video in the tests or examples comes from a real site.
//
// Each pixel's ray (pixelRay, through the "real" lens with its distortion)
// is traced against the equipment's boxes (the same boxes check mode
// outlines) and the floor; the hit is coloured flat by what it hit, shaded
// by the face's direction, and a little noise is added. The "real" camera
// sits slightly off its place in the cameras file (`POSE_ERROR`), so the
// alignment tools have something to fix. Nothing here is from a real site.
import type { Simulation } from '../../src/core/simulation.js';
import { equipmentBoxes, type OutlineBox } from '../../src/cameras/align-check.js';
import { type CameraLens, type CameraPose, lensOf, pixelRay, poseAxes, staticPose } from '../../src/cameras/model.js';
import type { CameraSpec, CamerasFile, LensSpec } from '../../src/cameras/spec.js';
import { cameraSiteCameras } from './site.js';

/** The camera the recording is made from (the example site's AMR loop camera). */
export const RECORDED_CAMERA = 'trk-loop';

/** Its lens, as from the camera's data sheet: 640 × 360 with barrel distortion (invented figures). */
export const RECORDED_LENS: LensSpec = { fx: 262, fy: 260, cx: 322, cy: 178, width: 640, height: 360, distortion: { model: 'brown', k1: -0.22, k2: 0.05, p1: 0.001, p2: -0.0008 } };

/** How far the "real" camera is from its place in the file: metres and degrees (invented, like a camera mounted a little off its drawing). */
export const POSE_ERROR = { position: [0.25, -0.15, 0.2] as [number, number, number], pan: 1.5, tilt: -1.0, roll: 0.8 };

/** The example site's cameras file, with the recorded camera's data-sheet lens (and, if given, its stream). */
export function recordedCamerasFile(stream?: string): CamerasFile {
  const f = cameraSiteCameras();
  const cam = f.list.find((c) => c.id === RECORDED_CAMERA)!;
  cam.lens = JSON.parse(JSON.stringify(RECORDED_LENS)) as LensSpec;
  if (stream) cam.stream = stream;
  return f;
}

/** Where the camera really is: its pose in the file plus `POSE_ERROR`. */
export function truePose(spec: CameraSpec): CameraPose {
  const p = staticPose(spec);
  return { position: [p.position[0] + POSE_ERROR.position[0], p.position[1] + POSE_ERROR.position[1], p.position[2] + POSE_ERROR.position[2]], pan: p.pan + POSE_ERROR.pan, tilt: p.tilt + POSE_ERROR.tilt, roll: p.roll + POSE_ERROR.roll };
}

const PALETTE = [0xd9822b, 0x3f88c5, 0x6aa84f, 0xc0504d, 0x8e7cc3, 0xe0b000, 0x2fa39a, 0xb85c9e, 0x4a6fd6, 0xa0522d, 0x1b998b, 0xe9724c];

/** The flat colour the box at `index` in the list is drawn in. Every colour is strongly coloured, so grey is always floor, floor mark or background. */
export const boxColour = (index: number): number => PALETTE[index % PALETTE.length]!;

/** The floor's grey, and the white floor marks: 0.4 m squares every 4 m. */
export const FLOOR = 0x8a9096;
export const MARK = 0xf2f2f2;
export const MARK_SIZE = 0.4;
export const MARK_EVERY = 4;
/** Beyond the floor. */
export const SKY = 0x2a3038;

function hitBox(o: readonly number[], d: readonly number[], b: OutlineBox['obb']): { t: number; n: number[] } | null {
  let t0 = -Infinity;
  let t1 = Infinity;
  let n0: number[] = [0, 1, 0];
  const rel = [o[0]! - b.c[0], o[1]! - b.c[1], o[2]! - b.c[2]];
  const axes = [b.u, b.v, b.w];
  for (let k = 0; k < 3; k++) {
    const a = axes[k]!;
    const h = b.h[k]!;
    const p = rel[0]! * a[0] + rel[1]! * a[1] + rel[2]! * a[2];
    const r = d[0]! * a[0] + d[1]! * a[1] + d[2]! * a[2];
    if (Math.abs(r) < 1e-12) {
      if (Math.abs(p) > h) return null;
      continue;
    }
    let ta = (-h - p) / r;
    let tb = (h - p) / r;
    let sign = -1;
    if (ta > tb) {
      [ta, tb] = [tb, ta];
      sign = 1;
    }
    if (ta > t0) {
      t0 = ta;
      n0 = [a[0] * sign, a[1] * sign, a[2] * sign];
    }
    t1 = Math.min(t1, tb);
    if (t0 > t1) return null;
  }
  return t0 > 0 ? { t: t0, n: n0 } : null;
}

/** A small deterministic random number source for the noise. */
function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
}

/**
 * One frame of the recording: what a camera at `pose` with `lens` sees of
 * the twin now, `width` × `height` RGBA pixels (the lens's picture scaled to
 * that size). `noise` is the ± range added to each channel (default 6).
 */
export function renderCameraFrame(sim: Simulation | null, file: CamerasFile | null, pose: CameraPose, lens: CameraLens, width: number, height: number, opts: { noise?: number; seed?: number } = {}): Uint8ClampedArray {
  const boxes = equipmentBoxes(sim, file);
  const out = new Uint8ClampedArray(width * height * 4);
  const axes = poseAxes(pose);
  const sx = lens.width / width;
  const sy = lens.height / height;
  const noise = opts.noise ?? 6;
  const rand = rng(opts.seed ?? 1);
  const o = pose.position;
  const light = [0.35, 0.85, 0.4];
  for (let j = 0; j < height; j++)
    for (let i = 0; i < width; i++) {
      const d = pixelRay(pose, lens, (i + 0.5) * sx, (j + 0.5) * sy, axes);
      let best = Infinity;
      let col = SKY;
      let shade = 1;
      boxes.forEach((b, k) => {
        const h = hitBox(o, d, b.obb);
        if (h && h.t < best) {
          best = h.t;
          col = boxColour(k);
          shade = 0.72 + 0.28 * Math.max(0, h.n[0]! * light[0]! + h.n[1]! * light[1]! + h.n[2]! * light[2]!);
        }
      });
      if (d[1] < -1e-9) {
        const t = -o[1] / d[1];
        if (t < best && t < 80) {
          best = t;
          shade = 1;
          const x = o[0] + d[0] * t;
          const z = o[2] + d[2] * t;
          const mx = Math.abs(x - Math.round(x / MARK_EVERY) * MARK_EVERY);
          const mz = Math.abs(z - Math.round(z / MARK_EVERY) * MARK_EVERY);
          col = mx <= MARK_SIZE / 2 && mz <= MARK_SIZE / 2 ? MARK : FLOOR;
        }
      }
      const p = (j * width + i) * 4;
      for (let c = 0; c < 3; c++) out[p + c] = ((col >> (16 - 8 * c)) & 255) * shade + (rand() * 2 - 1) * noise;
      out[p + 3] = 255;
    }
  return out;
}

/** The recorded camera's spec in a file, its "real" pose and lens. */
export function recordedCamera(file: CamerasFile = recordedCamerasFile()): { spec: CameraSpec; pose: CameraPose; lens: CameraLens } {
  const spec = file.list.find((c) => c.id === RECORDED_CAMERA)!;
  return { spec, pose: truePose(spec), lens: lensOf(spec) };
}

/** Floor marks (their corners, on the floor) the recorded camera sees: easy points to click when lining it up. */
export function floorMarkCorners(xs: readonly number[], zs: readonly number[]): [number, number, number][] {
  const h = MARK_SIZE / 2;
  const out: [number, number, number][] = [];
  for (const x of xs) for (const z of zs) for (const [dx, dz] of [[-h, -h], [h, -h], [h, h], [-h, h]] as const) out.push([x + dx, 0, z + dz]);
  return out;
}
