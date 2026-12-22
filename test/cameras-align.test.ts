// openflow3d/cameras, lining up (stage E), in Node: the pose from clicked
// point pairs (PnP), the lens from a checkerboard, distortion taken out for
// the overlay, the outline check on the recorded twin video, "sync on this
// event", and the alignment saved in the cameras file.
import { describe, expect, it } from 'vitest';
import { Simulation } from '../src/core/index.js';
import { Fleet } from '../src/core/equipment/fleet.js';
import { buildScenario } from '../src/scenario/build.js';
import {
  type AlignPoint,
  type CameraLens,
  type CameraPose,
  UNDISTORT_FRAGMENT,
  applyAlignment,
  boxCorners,
  calibrateLens,
  camerasJsonSchema,
  checkerboardCorners,
  delayFromEvent,
  distort,
  equipmentBoxes,
  frameSimTime,
  frustumTangents,
  lensOf,
  overlayPixel,
  parseStream,
  poseAxes,
  poseRotation,
  projectCamera,
  projectOutlines,
  rayHit,
  remapImage,
  reprojectionErrors,
  rotationAngles,
  solveCameraPose,
  staticPose,
  undistort,
  undistortMap,
  undistortUniforms,
  validateCameras,
} from '../src/cameras/index.js';
import { cameraSiteScenario } from '../examples/cameras/site.js';
import { pacer } from './helpers/yielding.js';
import { RECORDED_CAMERA, floorMarkCorners, recordedCamera, recordedCamerasFile, renderCameraFrame } from '../examples/cameras/recording.js';

/** A deterministic random source. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/** Normal noise (Box–Muller). */
const gauss = (r: () => number) => Math.sqrt(-2 * Math.log(r() || 1e-12)) * Math.cos(2 * Math.PI * r());

const angleDiff = (a: number, b: number) => Math.abs(((((a - b + 180) % 360) + 360) % 360) - 180);

function site() {
  const sim = new Simulation({ seed: 7 });
  buildScenario(sim, cameraSiteScenario());
  const file = recordedCamerasFile();
  return { sim, file, ...recordedCamera(file) };
}

/** Points "clicked" in the picture: the true projection plus normal noise of `sigma` pixels. */
function clicks(world: readonly [number, number, number][], pose: CameraPose, lens: CameraLens, sigma: number, seed = 1): AlignPoint[] {
  const r = rng(seed);
  const out: AlignPoint[] = [];
  for (const w of world) {
    const q = projectCamera(pose, lens, w);
    if (!q || q.u < 4 || q.v < 4 || q.u > lens.width - 4 || q.v > lens.height - 4) continue;
    out.push({ image: [q.u + sigma * gauss(r), q.v + sigma * gauss(r)], world: w });
  }
  return out;
}

function expectPose(got: CameraPose, want: CameraPose, metres: number, degrees: number) {
  const d = Math.hypot(got.position[0] - want.position[0], got.position[1] - want.position[1], got.position[2] - want.position[2]);
  expect(d).toBeLessThan(metres);
  expect(angleDiff(got.pan, want.pan)).toBeLessThan(degrees);
  expect(Math.abs(got.tilt - want.tilt)).toBeLessThan(degrees);
  expect(angleDiff(got.roll, want.roll)).toBeLessThan(degrees);
}

describe('pose from clicked points (PnP)', () => {
  it('pan, tilt and roll survive the trip to a rotation and back, looking straight down too', () => {
    for (const p of [{ pan: 37, tilt: -22, roll: 11 }, { pan: -150, tilt: 60, roll: -170 }, { pan: 80, tilt: -90, roll: 0 }, { pan: 0, tilt: 89.9, roll: 3 }]) {
      const back = rotationAngles(poseRotation(p));
      const a = poseAxes(p);
      const b = poseAxes(back);
      for (const k of ['right', 'up', 'forward'] as const) for (let i = 0; i < 3; i++) expect(b[k][i]!).toBeCloseTo(a[k][i]!, 9);
    }
  });

  it('recovers the recorded camera from noisy clicks on floor marks, from its file pose and without it', () => {
    const { spec, pose, lens } = site();
    const marks = floorMarkCorners([-8, -4, 0, 4, 8, 12], [-4, 0, 4, 8]);
    const pts = clicks(marks, pose, lens, 0.5, 3);
    expect(pts.length).toBeGreaterThan(40);
    const fromFile = solveCameraPose(pts, lens, { start: staticPose(spec) });
    expectPose(fromFile.pose, pose, 0.03, 0.15);
    // The error shown is the clicks' own noise, not more.
    expect(fromFile.rms).toBeGreaterThan(0.3);
    expect(fromFile.rms).toBeLessThan(0.8);
    expect(fromFile.errors).toEqual(reprojectionErrors(pts, fromFile.pose, lens));
    // Refined to the least pixel error: any small move of the camera makes it worse.
    const rmsOf = (p: CameraPose) => Math.sqrt(reprojectionErrors(pts, p, lens).reduce((s, e) => s + e * e, 0) / pts.length);
    const at = rmsOf(fromFile.pose);
    for (let k = 0; k < 6; k++)
      for (const d of [-1, 1]) {
        const p: CameraPose = { position: [...fromFile.pose.position], pan: fromFile.pose.pan, tilt: fromFile.pose.tilt, roll: fromFile.pose.roll };
        if (k < 3) p.position[k]! += d * 0.002;
        else if (k === 3) p.pan += d * 0.01;
        else if (k === 4) p.tilt += d * 0.01;
        else p.roll += d * 0.01;
        expect(rmsOf(p)).toBeGreaterThan(at);
      }
    const alone = solveCameraPose(pts, lens);
    expect(alone.method).toBe('plane');
    expectPose(alone.pose, pose, 0.03, 0.15);
  });

  it('works from only 4 points on the floor', () => {
    const { spec, pose, lens } = site();
    const pts = clicks([[-4, 0, 0], [8, 0, 0], [8, 0, 8], [-4, 0, 8]], pose, lens, 0.3, 5);
    expect(pts).toHaveLength(4);
    expectPose(solveCameraPose(pts, lens, { start: staticPose(spec) }).pose, pose, 0.12, 0.6);
    expectPose(solveCameraPose(pts, lens).pose, pose, 0.12, 0.6);
  });

  it('uses the DLT for 6 or more points off one plane, with no start pose', () => {
    const lens = lensOf({ lens: { fx: 900, fy: 905, cx: 655, cy: 350, width: 1280, height: 720, distortion: { model: 'brown', k1: -0.12, k2: 0.03 } } });
    const pose: CameraPose = { position: [3, 4.2, -6], pan: 70, tilt: -25, roll: 4 };
    const r = rng(9);
    const world: [number, number, number][] = [];
    for (let i = 0; i < 12; i++) world.push([1 + r() * 6, r() * 3, 1 + r() * 8]);
    const pts = clicks(world, pose, lens, 0.4, 11);
    expect(pts.length).toBeGreaterThanOrEqual(8);
    const sol = solveCameraPose(pts, lens);
    expect(sol.method).toBe('dlt');
    expectPose(sol.pose, pose, 0.03, 0.2);
    // A fisheye lens too.
    const fish = lensOf({ lens: { fx: 330, fy: 330, cx: 640, cy: 360, width: 1280, height: 720, distortion: { model: 'fisheye', k1: 0.03, k2: -0.01 } } });
    const fp = clicks(world, pose, fish, 0.4, 12);
    expectPose(solveCameraPose(fp, fish).pose, pose, 0.05, 0.3);
  });

  it('says what is wrong with too few, lined-up or bad points', () => {
    const { lens } = site();
    const p = (u: number, v: number, x: number, z: number): AlignPoint => ({ image: [u, v], world: [x, 0, z] });
    expect(() => solveCameraPose([p(1, 1, 0, 0), p(2, 2, 1, 0), p(3, 3, 2, 1)], lens)).toThrow(/at least 4 point pairs, got 3/);
    expect(() => solveCameraPose([p(1, 1, 0, 0), p(2, 2, 1, 0), p(3, 3, 2, 0), p(4, 4, 3, 0)], lens)).toThrow(/lie on one line/);
    expect(() => solveCameraPose([{ image: [1, 2], world: [0, 0] }] as never, lens)).toThrow(/points\[0\]\.world must be \[x, y, z\]/);
    expect(() => solveCameraPose('x' as never, lens)).toThrow(/must be a list/);
    const off: AlignPoint[] = [p(1, 1, 0, 0), p(2, 2, 1, 0), p(3, 3, 0, 1), p(4, 4, 0, 2), { image: [5, 5], world: [1, 1, 1] }];
    expect(() => solveCameraPose(off, lens)).toThrow(/give a start pose|in front/);
  });
});

/** The overlay size for a lens at `w` pixels across. */
const overlaySize = (lens: CameraLens, w: number) => {
  const t = frustumTangents(lens);
  return { t, w, h: Math.round((w * (t.top - t.bottom)) / (t.right - t.left)) };
};

describe('distortion taken out for the overlay', () => {
  const lenses: [string, CameraLens][] = [
    ['brown', recordedCamera().lens],
    ['fisheye', lensOf({ lens: { fx: 300, fy: 300, cx: 322, cy: 236, width: 640, height: 480, distortion: { model: 'fisheye', k1: 0.04, k2: -0.012, k3: 0.002 } } })],
  ];
  for (const [name, lens] of lenses)
    it(`${name}: every overlay pixel samples the right picture pixel, within 0.5 px both ways`, () => {
      const { t, w, h } = overlaySize(lens, 640);
      const map = undistortMap(lens, w, h);
      let worst = 0;
      let inside = 0;
      for (let j = 0; j < h; j += 7)
        for (let i = 0; i < w; i += 7) {
          const u = map[(j * w + i) * 2]!;
          const v = map[(j * w + i) * 2 + 1]!;
          if (Number.isNaN(u)) continue;
          inside++;
          // Back through the lens: the picture pixel's pinhole direction lands on the same overlay pixel.
          const [x, y] = undistort((u - lens.cx) / lens.fx, (v - lens.cy) / lens.fy, lens.distortion);
          const [px, py] = overlayPixel(t, w, h, x, y);
          worst = Math.max(worst, Math.hypot(px - (i + 0.5), py - (j + 0.5)));
        }
      expect(inside).toBeGreaterThan(2000);
      expect(worst).toBeLessThan(0.5);
      // And a picture: dots drawn where the lens puts them come out where a pinhole would.
      const src = new Uint8ClampedArray(lens.width * lens.height * 4);
      const dots: [number, number][] = [];
      for (let k = 0; k < 25; k++) {
        const x = (((k % 5) - 2) / 2.6) * Math.min(t.right, -t.left) * 0.8;
        const y = ((Math.floor(k / 5) - 2) / 2.6) * Math.min(t.top, -t.bottom) * 0.8;
        const [xd, yd] = distort(x, y, lens.distortion);
        const u = lens.fx * xd + lens.cx;
        const v = lens.fy * yd + lens.cy;
        if (u < 12 || v < 12 || u > lens.width - 12 || v > lens.height - 12) continue;
        for (let dy = -3; dy <= 3; dy++)
          for (let dx = -3; dx <= 3; dx++) {
            const cx = Math.round(u - 0.5) + dx;
            const cy = Math.round(v - 0.5) + dy;
            const a = Math.max(0, 1 - Math.hypot(cx + 0.5 - u, cy + 0.5 - v) / 2.5);
            const o = (cy * lens.width + cx) * 4;
            src[o] = Math.max(src[o]!, 255 * a);
            src[o + 3] = 255;
          }
        dots.push(overlayPixel(t, w, h, x, y));
      }
      expect(dots.length).toBeGreaterThanOrEqual(15);
      const out = remapImage({ data: src, width: lens.width, height: lens.height }, map, w, h);
      for (const [px, py] of dots) {
        let sw = 0;
        let sx = 0;
        let sy = 0;
        for (let j = Math.floor(py) - 8; j <= Math.floor(py) + 8; j++)
          for (let i = Math.floor(px) - 8; i <= Math.floor(px) + 8; i++) {
            const a = out[(j * w + i) * 4]!;
            sw += a;
            sx += a * (i + 0.5);
            sy += a * (j + 0.5);
          }
        expect(sw).toBeGreaterThan(0);
        expect(Math.hypot(sx / sw - px, sy / sw - py)).toBeLessThan(0.5);
      }
    });

  it('the shader is given the same lens, and has the same sum', () => {
    const lens = recordedCamera().lens;
    const u = undistortUniforms(lens);
    expect(u.model).toBe(1);
    expect(u.k).toEqual([lens.fx, lens.fy, lens.cx, lens.cy]);
    expect(u.d).toEqual([-0.22, 0.05, 0.001, -0.0008]);
    const t = frustumTangents(lens);
    expect(u.tan).toEqual([t.left, t.right, t.top, t.bottom]);
    // The shader's Brown and fisheye lines are the ones distort() uses.
    expect(UNDISTORT_FRAGMENT).toContain('x * radial + 2.0 * u_d.z * x * y + u_d.w * (r2 + 2.0 * x * x)');
    expect(UNDISTORT_FRAGMENT).toContain('th * (1.0 + t2 * (u_d.x + t2 * (u_d.y + t2 * (u_d.z + t2 * u_d.w))))');
    expect(undistortUniforms(lensOf({ lens: { fov: 50 } })).model).toBe(0);
    expect(() => undistortMap(lens, 0, 10)).toThrow(/whole pixels above 0/);
  });
});

/** Convex hull (monotone chain). */
function hull(pts: [number, number][]): [number, number][] {
  const p = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o: number[], a: number[], b: number[]) => (a[0]! - o[0]!) * (b[1]! - o[1]!) - (a[1]! - o[1]!) * (b[0]! - o[0]!);
  const lower: [number, number][] = [];
  for (const q of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, q) <= 0) lower.pop();
    lower.push(q);
  }
  const upper: [number, number][] = [];
  for (const q of p.reverse()) {
    while (upper.length >= 2 && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, q) <= 0) upper.pop();
    upper.push(q);
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}
const inHull = (h: [number, number][], x: number, y: number) => {
  for (let i = 0; i < h.length; i++) {
    const a = h[i]!;
    const b = h[(i + 1) % h.length]!;
    if ((b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]) < 0) return false;
  }
  return true;
};

/**
 * How far the simulated equipment's outline is from the equipment in the
 * (undistorted) video: for each edge pixel of the equipment seen in the
 * video, the distance in overlay pixels to the nearest edge of the boxes'
 * silhouettes projected with `pose`.
 */
function outlineError(frame: Uint8ClampedArray, lens: CameraLens, boxes: ReturnType<typeof equipmentBoxes>, pose: CameraPose) {
  const { t, w, h } = overlaySize(lens, 640);
  const map = undistortMap(lens, w, h);
  const img = remapImage({ data: frame, width: lens.width, height: lens.height }, map, w, h);
  // Seen: equipment is strongly coloured; the floor, its marks and the background are grey.
  const seen = new Uint8Array(w * h);
  const valid = new Uint8Array(w * h);
  for (let k = 0; k < w * h; k++) {
    valid[k] = img[k * 4 + 3]! > 200 ? 1 : 0;
    const r = img[k * 4]!;
    const g = img[k * 4 + 1]!;
    const b = img[k * 4 + 2]!;
    seen[k] = valid[k] && Math.max(r, g, b) - Math.min(r, g, b) >= 32 ? 1 : 0;
  }
  // Predicted: the union of each box's silhouette (the hull of its projected corners, pinhole).
  const pred = new Uint8Array(w * h);
  const axes = poseAxes(pose);
  const pin = { ...lens, distortion: null };
  for (const b of boxes) {
    const pts: [number, number][] = [];
    let behind = false;
    for (const c of boxCorners(b.obb)) {
      const q = projectCamera(pose, pin, c, axes);
      if (!q) behind = true;
      else pts.push(overlayPixel(t, w, h, (q.u - lens.cx) / lens.fx, (q.v - lens.cy) / lens.fy));
    }
    if (behind) continue;
    const hl = hull(pts);
    const x0 = Math.max(0, Math.floor(Math.min(...hl.map((p) => p[0]))));
    const x1 = Math.min(w - 1, Math.ceil(Math.max(...hl.map((p) => p[0]))));
    const y0 = Math.max(0, Math.floor(Math.min(...hl.map((p) => p[1]))));
    const y1 = Math.min(h - 1, Math.ceil(Math.max(...hl.map((p) => p[1]))));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if (inHull(hl, x + 0.5, y + 0.5)) pred[y * w + x] = 1;
  }
  const edges = (m: Uint8Array) => {
    const out: [number, number][] = [];
    for (let y = 3; y < h - 3; y++)
      for (let x = 3; x < w - 3; x++) {
        const k = y * w + x;
        let ok = true;
        for (let dy = -3; dy <= 3 && ok; dy++) for (let dx = -3; dx <= 3 && ok; dx++) if (!valid[k + dy * w + dx]) ok = false;
        if (!ok) continue;
        if (m[k] && (!m[k - 1] || !m[k + 1] || !m[k - w] || !m[k + w])) out.push([x, y]);
      }
    return out;
  };
  const seenEdges = edges(seen);
  const predEdges = edges(pred);
  // Nearest predicted edge for each seen edge pixel (a coarse grid keeps it quick).
  const cell = 8;
  const grid = new Map<number, [number, number][]>();
  for (const p of predEdges) {
    const key = Math.floor(p[0] / cell) * 10000 + Math.floor(p[1] / cell);
    (grid.get(key) ?? grid.set(key, []).get(key)!).push(p);
  }
  const d = seenEdges.map(([x, y]) => {
    let best = 40;
    const gx = Math.floor(x / cell);
    const gy = Math.floor(y / cell);
    for (let a = -5; a <= 5; a++) for (let b = -5; b <= 5; b++) for (const p of grid.get((gx + a) * 10000 + gy + b) ?? []) best = Math.min(best, Math.hypot(p[0] - x, p[1] - y));
    return best;
  });
  d.sort((a, b) => a - b);
  return { count: d.length, mean: d.reduce((s, x) => s + x, 0) / d.length, median: d[d.length >> 1]!, p90: d[Math.floor(d.length * 0.9)]! };
}

describe('the recorded twin video', () => {
  it('after lining up from clicked floor marks, the outlines sit on the equipment within a few pixels', () => {
    const { sim, file, spec, pose, lens } = site();
    const frame = renderCameraFrame(sim, file, pose, lens, lens.width, lens.height, { noise: 6, seed: 2 });
    const boxes = equipmentBoxes(sim, file);
    const nominal = staticPose(spec);
    const pts = clicks(floorMarkCorners([-8, -4, 0, 4, 8, 12], [-4, 0, 4, 8]), pose, lens, 0.7, 4).filter((_, i) => i % 3 === 0);
    expect(pts.length).toBeGreaterThanOrEqual(12);
    const aligned = solveCameraPose(pts, lens, { start: nominal });
    const before = outlineError(frame, lens, boxes, nominal);
    const after = outlineError(frame, lens, boxes, aligned.pose);
    // The same measure with the camera's true pose: the floor set by edge pixels and blending.
    const truth = outlineError(frame, lens, boxes, pose);
    expect(after.count).toBeGreaterThan(1500);
    expect(after.median).toBeLessThanOrEqual(1);
    expect(after.p90).toBeLessThan(3);
    expect(Math.abs(after.mean - truth.mean)).toBeLessThan(0.25);
    // The file's pose (off by 25 cm and a degree or so, like a real mount) is clearly off: the check shows it.
    expect(before.median).toBeGreaterThan(4);
    expect(before.mean).toBeGreaterThan(3 * after.mean);
    // The outlines check mode draws are the same boxes' edges.
    const lines = projectOutlines(boxes, aligned.pose, lens, { distorted: true });
    expect(lines).toHaveLength(boxes.length);
    expect(lines.some((l) => l.lines.length > 0)).toBe(true);
  });

  it('"sync on this event": the delay found from an AMR passing a line, picked in the video and in the twin', async () => {
    const pace = pacer(); // seconds of rendering and pixel work: let the worker answer between pieces
    const { sim, file, spec, lens } = site();
    const pose = recordedCamera(file).pose;
    const fleet = [...sim.nodes].find((n) => n instanceof Fleet) as Fleet;
    // The recording: 320 × 180 frames every 0.1 s of the twin, each stamped with when the camera delivered it (0.4 s late).
    const epoch = Date.parse('2026-12-01T08:00:00Z');
    const trueDelay = 0.4;
    const frames: { data: Uint8ClampedArray; wall: number }[] = [];
    let crossed: number | null = null;
    let prevZ = fleet.vehicles[0]!.pos.z;
    for (let k = 0; k < 110; k++) {
      const t = k * 0.1;
      sim.advanceTo(t);
      const z = fleet.vehicles[0]!.pos.z;
      if (crossed === null && prevZ < 4 && z >= 4) crossed = t - (0.1 * (z - 4)) / (z - prevZ || 1);
      prevZ = z;
      if (k >= 40) frames.push({ data: renderCameraFrame(sim, file, pose, lens, 320, 180, { noise: 4, seed: k }), wall: epoch + (t + trueDelay) * 1000 });
      await pace();
    }
    expect(crossed).not.toBeNull();
    // In the video: the moving AMR is what differs from the clip's per-pixel median; pick the frame where it is nearest the line z = 4 (x = -10).
    const n = 320 * 180;
    const median = new Uint8ClampedArray(n * 4);
    for (let p = 0; p < n * 4; p++) {
      if (p % (320 * 4) === 0) await pace();
      const v = frames.map((f) => f.data[p]!).sort((a, b) => a - b);
      median[p] = v[v.length >> 1]!;
    }
    const aligned = solveCameraPose(clicks(floorMarkCorners([-8, -4, 0, 4, 8], [0, 4, 8]), pose, lens, 0.7, 8), lens, { start: staticPose(spec) }).pose;
    const mark = projectCamera(aligned, lens, [-10, 0.225, 4])!;
    let best = { d: Infinity, wall: 0 };
    for (const f of frames) {
      await pace();
      let c = 0;
      let sx = 0;
      let sy = 0;
      for (let p = 0; p < n; p++) {
        const diff = Math.abs(f.data[p * 4]! - median[p * 4]!) + Math.abs(f.data[p * 4 + 1]! - median[p * 4 + 1]!) + Math.abs(f.data[p * 4 + 2]! - median[p * 4 + 2]!);
        if (diff > 60) {
          c++;
          sx += (p % 320) + 0.5;
          sy += Math.floor(p / 320) + 0.5;
        }
      }
      if (c < 6) continue;
      const d = Math.hypot((sx / c) * 2 - mark.u, (sy / c) * 2 - mark.v);
      if (d < best.d) best = { d, wall: f.wall };
    }
    expect(best.d).toBeLessThan(12);
    const delay = delayFromEvent(best.wall, crossed!, epoch);
    expect(Math.abs(delay - trueDelay)).toBeLessThan(0.15);
    // With that delay, the frame shows the twin's moment.
    expect(Math.abs(frameSimTime(best.wall, epoch, delay) - crossed!)).toBeLessThan(1e-9);
    expect(() => delayFromEvent(Number.NaN, 1, 0)).toThrow(/must be numbers/);
  }, 60_000);
});

describe('the lens from a checkerboard', () => {
  it('finds the corners from four clicks and solves the lens and its distortion', () => {
    const W = 480;
    const H = 360;
    const truth = lensOf({ lens: { fx: 400, fy: 404, cx: 246, cy: 176, width: W, height: H, distortion: { model: 'brown', k1: -0.21, k2: 0.06, p1: 0.0006, p2: -0.0005 } } });
    const board = { cols: 8, rows: 5, square: 0.03 };
    // Each pixel's undistorted direction, once (2 × 2 samples a pixel).
    const S = 2;
    const dirs = new Float64Array(W * H * S * S * 2);
    for (let j = 0; j < H * S; j++)
      for (let i = 0; i < W * S; i++) {
        const [x, y] = undistort(((i + 0.5) / S - truth.cx) / truth.fx, ((j + 0.5) / S - truth.cy) / truth.fy, truth.distortion);
        dirs[(j * W * S + i) * 2] = x;
        dirs[(j * W * S + i) * 2 + 1] = y;
      }
    const views: [number, number][][] = [];
    // Seven pictures: the board turned different ways, and moved round the picture so its corners are covered too.
    const poses = [
      { rx: 0.25, ry: -0.3, rz: 0.05, at: [0, 0, 0.45] },
      { rx: -0.35, ry: 0.2, rz: -0.1, at: [-0.12, -0.085, 0.46] },
      { rx: 0.1, ry: 0.45, rz: 0.2, at: [0.12, -0.085, 0.48] },
      { rx: -0.4, ry: -0.35, rz: -0.15, at: [0.12, 0.085, 0.47] },
      { rx: 0.3, ry: 0.15, rz: 0.4, at: [-0.12, 0.085, 0.44] },
      { rx: 0.05, ry: -0.4, rz: -0.3, at: [-0.13, 0, 0.45] },
      { rx: -0.2, ry: 0.35, rz: 0.1, at: [0.13, 0, 0.46] },
    ].map((p) => {
      const R = rot(p.rx, p.ry, p.rz);
      const c = [0.105, 0.06];
      return { ...p, t: [p.at[0]! - (R[0]! * c[0]! + R[1]! * c[1]!), p.at[1]! - (R[3]! * c[0]! + R[4]! * c[1]!), p.at[2]! - (R[6]! * c[0]! + R[7]! * c[1]!)] };
    });
    for (const ps of poses) {
      const R = rot(ps.rx, ps.ry, ps.rz);
      const t = ps.t;
      // Render: each sample's ray meets the board's plane (z = 0 in the board's frame).
      const img = new Uint8ClampedArray(W * H * 4);
      const Rt = [R[0], R[3], R[6], R[1], R[4], R[7], R[2], R[5], R[8]] as number[];
      const o = [-(Rt[0]! * t[0]! + Rt[1]! * t[1]! + Rt[2]! * t[2]!), -(Rt[3]! * t[0]! + Rt[4]! * t[1]! + Rt[5]! * t[2]!), -(Rt[6]! * t[0]! + Rt[7]! * t[1]! + Rt[8]! * t[2]!)];
      for (let j = 0; j < H; j++)
        for (let i = 0; i < W; i++) {
          let sum = 0;
          for (let b = 0; b < S; b++)
            for (let a = 0; a < S; a++) {
              const k = ((j * S + b) * W * S + i * S + a) * 2;
              const d = [dirs[k]!, dirs[k + 1]!, 1];
              const db = [Rt[0]! * d[0]! + Rt[1]! * d[1]! + Rt[2]!, Rt[3]! * d[0]! + Rt[4]! * d[1]! + Rt[5]!, Rt[6]! * d[0]! + Rt[7]! * d[1]! + Rt[8]!];
              const s = -o[2]! / db[2]!;
              const X = o[0]! + db[0]! * s;
              const Y = o[1]! + db[1]! * s;
              const q = board.square;
              const onBoard = X > -q && Y > -q && X < board.cols * q && Y < board.rows * q;
              sum += !onBoard ? 150 : (Math.floor(X / q) + Math.floor(Y / q)) % 2 === 0 ? 30 : 225;
            }
          const p = (j * W + i) * 4;
          img[p] = img[p + 1] = img[p + 2] = sum / (S * S);
          img[p + 3] = 255;
        }
      // The true corners, to check against, and four clicks near the outer ones (off by a pixel or so).
      const trueCorners: [number, number][] = [];
      for (let r = 0; r < board.rows; r++)
        for (let c = 0; c < board.cols; c++) {
          const X = c * board.square;
          const Y = r * board.square;
          const pc = [R[0]! * X + R[1]! * Y + t[0]!, R[3]! * X + R[4]! * Y + t[1]!, R[6]! * X + R[7]! * Y + t[2]!];
          const [xd, yd] = distort(pc[0]! / pc[2]!, pc[1]! / pc[2]!, truth.distortion);
          trueCorners.push([truth.fx * xd + truth.cx, truth.fy * yd + truth.cy]);
        }
      const last = board.cols * board.rows - 1;
      const outer: [number, number][] = [trueCorners[0]!, trueCorners[board.cols - 1]!, trueCorners[last]!, trueCorners[last - board.cols + 1]!].map(([u, v], i) => [u + [1.2, -0.9, 0.7, -1.1][i]!, v + [-0.8, 1.0, 1.1, -0.6][i]!]);
      const found = checkerboardCorners({ data: img, width: W, height: H }, outer, board);
      const err = found.map((p, i) => Math.hypot(p[0] - trueCorners[i]![0], p[1] - trueCorners[i]![1]));
      expect(Math.max(...err)).toBeLessThan(0.5);
      expect(err.reduce((a, b) => a + b, 0) / err.length).toBeLessThan(0.15);
      views.push(found);
    }
    const cal = calibrateLens(views, board, { width: W, height: H });
    expect(cal.rms).toBeLessThan(0.2);
    expect(Math.abs(cal.lens.fx - truth.fx) / truth.fx).toBeLessThan(0.01);
    expect(Math.abs(cal.lens.fy - truth.fy) / truth.fy).toBeLessThan(0.01);
    expect(Math.abs(cal.lens.cx - truth.cx)).toBeLessThan(3);
    expect(Math.abs(cal.lens.cy - truth.cy)).toBeLessThan(3);
    const d = cal.lens.distortion as { k1: number; k2: number };
    expect(Math.abs(d.k1 - -0.21)).toBeLessThan(0.03);
    // What matters: the solved lens puts pixels where the true one does, across the picture, up to
    // a constant shift (the same as a hair's turn of the camera, which lining up absorbs).
    const got = lensOf({ lens: cal.lens });
    const diffs: [number, number][] = [];
    for (let j = 0; j <= 4; j++)
      for (let i = 0; i <= 4; i++) {
        const x = ((i - 2) / 2) * 0.5;
        const y = ((j - 2) / 2) * 0.36;
        const a = distort(x, y, truth.distortion);
        const b = distort(x, y, got.distortion);
        diffs.push([truth.fx * a[0] + truth.cx - (got.fx * b[0] + got.cx), truth.fy * a[1] + truth.cy - (got.fy * b[1] + got.cy)]);
      }
    const mx = diffs.reduce((s, d) => s + d[0], 0) / diffs.length;
    const my = diffs.reduce((s, d) => s + d[1], 0) / diffs.length;
    expect(Math.max(...diffs.map((d) => Math.hypot(d[0] - mx, d[1] - my)))).toBeLessThan(0.6);
    expect(() => calibrateLens(views.slice(0, 2), board, { width: W, height: H })).toThrow(/3 or more angles, got 2/);
    expect(() => calibrateLens(views, board, { width: W, height: H, model: 'x' as never })).toThrow(/model must be/);
    expect(() => checkerboardCorners({ data: new Uint8ClampedArray(W * H * 4), width: W, height: H }, [[10, 10], [20, 10], [20, 20], [10, 20]], board)).toThrow(/no corner near click 1/);
  }, 60000);
});

function rot(rx: number, ry: number, rz: number): number[] {
  const [a, b, c] = [Math.cos(rx), Math.cos(ry), Math.cos(rz)];
  const [d, e, f] = [Math.sin(rx), Math.sin(ry), Math.sin(rz)];
  // Rz · Ry · Rx
  return [c * b, c * e * d - f * a, c * e * a + f * d, f * b, f * e * d + c * a, f * e * a - c * d, -e, b * d, b * a];
}

describe('alignment in the cameras file', () => {
  it('saves the solved pose, points, error and delay; the file validates and matches the schema', () => {
    const { sim, file, spec, pose, lens } = site();
    void sim;
    const pts = clicks(floorMarkCorners([0, 4, 8], [0, 4, 8]), pose, lens, 0.5, 6);
    const sol = solveCameraPose(pts, lens, { start: staticPose(spec) });
    const next = applyAlignment(file, RECORDED_CAMERA, { pose: { ...sol, points: pts }, delay: 0.35, at: '2026-12-21T10:00:00Z' });
    const cam = next.list.find((c) => c.id === RECORDED_CAMERA)!;
    expect(cam.target).toBeUndefined();
    expect(cam.alignment).toEqual({ points: pts, error: Math.round(sol.rms * 1000) / 1000, lens: 'spec', delay: 0.35, at: '2026-12-21T10:00:00Z' });
    expectPose(staticPose(cam), pose, 0.08, 0.3);
    // The original is untouched, and the saved file loads back to the same pose.
    expect(file.list.find((c) => c.id === RECORDED_CAMERA)!.alignment).toBeUndefined();
    const loaded = JSON.parse(JSON.stringify(next));
    expect(validateCameras(loaded, cameraSiteScenario())).toEqual([]);
    expect(staticPose(loaded.list.find((c: { id: string }) => c.id === RECORDED_CAMERA))).toEqual(staticPose(cam));
    // The schema knows the new fields.
    const camSchema = (camerasJsonSchema as { properties: { list: { items: { properties: Record<string, { properties?: Record<string, unknown> }> } } } }).properties.list.items.properties;
    expect(Object.keys(camSchema.alignment!.properties!)).toEqual(['points', 'error', 'lens', 'delay', 'at']);
    // A lens from a checkerboard.
    const withLens = applyAlignment(file, RECORDED_CAMERA, { lens: { lens: { fx: 250, fy: 251, cx: 320, cy: 180, width: 640, height: 360, distortion: { model: 'brown', k1: -0.2 } }, rms: 0.1, perView: [0.1] } });
    expect(withLens.list.find((c) => c.id === RECORDED_CAMERA)!.lens).toEqual({ fx: 250, fy: 251, cx: 320, cy: 180, width: 640, height: 360, distortion: { model: 'brown', k1: -0.2 } });
    expect(withLens.list.find((c) => c.id === RECORDED_CAMERA)!.alignment!.lens).toBe('checkerboard');
  });

  it('refuses what it cannot save, and the validator checks the new fields', () => {
    const { file } = site();
    expect(() => applyAlignment(file, 'amr0-front', { pose: { pose: { position: [0, 1, 0], pan: 0, tilt: 0, roll: 0 }, rms: 1, max: 1, errors: [], method: 'file', points: [] } })).toThrow(/attached to "amr\/0"/);
    expect(() => applyAlignment(file, 'nope', { delay: 1 })).toThrow(/no camera "nope"/);
    expect(() => applyAlignment(file, RECORDED_CAMERA, { delay: Number.NaN })).toThrow(/delay must be seconds/);
    expect(() => applyAlignment(file, RECORDED_CAMERA, { wobble: 1 } as never)).toThrow(/unknown field "wobble"/);
    const bad = recordedCamerasFile();
    const cam = bad.list.find((c) => c.id === RECORDED_CAMERA)!;
    cam.alignment = { points: [{ image: [1, 'x'], world: [0, 0] }], error: -1, lens: 'guess', delay: 1e9, at: 'yesterday' } as never;
    const msgs = validateCameras(bad, null).map((i) => `${i.path}: ${i.message}`);
    expect(msgs).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/alignment\.points\[0\]\.image: must be \[u, v\]/),
        expect.stringMatching(/alignment\.points\[0\]\.world: must be \[x, y, z\]/),
        expect.stringMatching(/alignment\.error: must be pixels/),
        expect.stringMatching(/alignment\.lens: must be "spec" or "checkerboard"/),
        expect.stringMatching(/alignment\.delay: must be seconds/),
        expect.stringMatching(/alignment\.at: must be an ISO 8601/),
      ]),
    );
  });

  it('a stream reference names its kind, and never carries a password or token', () => {
    expect(parseStream('whep:https://gw.example.test/cam/7/whep')).toEqual({ kind: 'whep', url: 'https://gw.example.test/cam/7/whep' });
    expect(parseStream('MJPEG:/cam.mjpg')).toEqual({ kind: 'mjpeg', url: '/cam.mjpg' });
    expect(parseStream('dock-cam-3')).toEqual({ id: 'dock-cam-3' });
    const f = recordedCamerasFile();
    const cam = f.list.find((c) => c.id === RECORDED_CAMERA)!;
    const check = (stream: string) => {
      cam.stream = stream;
      return validateCameras(f, null).map((i) => i.message);
    };
    expect(check('whep:https://gw.example.test/cam/7/whep')).toEqual([]);
    expect(check('cam-7')).toEqual([]);
    expect(check('whep:https://user:secret@gw.example.test/whep')[0]).toMatch(/user name or password/);
    expect(check('hls:https://gw.example.test/a.m3u8?token=abc')[0]).toMatch(/secret \("token"/);
    expect(check('rtsp://admin:admin@10.0.0.9/stream')[0]).toMatch(/user name or password/);
    expect(check('mjpeg:https://gw.example.test/x?Signature=1&a=2')[0]).toMatch(/secret/);
    expect(check('whep:')[0]).toMatch(/"whep:" must be followed/);
  });

  it('model points from a ray: the nearest box, else the floor', () => {
    const { sim, file } = site();
    const boxes = equipmentBoxes(sim, file);
    const floor = rayHit([30, 5, 30], [0, -1, 0], boxes);
    expect(floor).toEqual([30, 0, 30]);
    // Straight down onto an aisle's rack: its top, not the floor.
    const hit = rayHit([5, 20, -4], [0, -1, 0], boxes)!;
    expect(hit[1]).toBeGreaterThan(1);
    expect(rayHit([0, 5, 0], [0, 1, 0], [])).toBeNull();
  });
});
