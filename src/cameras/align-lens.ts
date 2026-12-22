// A camera's lens measured once with a printed checkerboard: find the
// board's corners in a few pictures (click the four outer corners; the rest
// are predicted and then snapped to the exact corner), then solve the
// intrinsics and distortion. No DOM and no three.js.
//
// Corner snapping: a checkerboard corner is a saddle point of the picture's
// brightness. Around it, every pixel's brightness gradient is at right
// angles to the line from the corner to that pixel, so the corner p solves
// Σ g gᵀ (q − p) = 0 over a small window of pixels q with gradients g. This
// is solved again from the new p until it moves less than 0.01 px (the
// method OpenCV's cornerSubPix uses).
//
// Lens solving (Zhang's method): each picture of the flat board gives a
// homography; two equations per picture on the image of the absolute conic
// give the focal lengths and principal point in closed form (no skew); then
// Levenberg–Marquardt refines the intrinsics, the distortion (Brown–Conrady
// k1, k2, p1, p2 and optionally k3, or fisheye k1 to k4) and every
// picture's board pose together, on the pixel error of every corner.
import { type Mat3, type Vec3, apply3, cross3, levenbergMarquardt, mul3, nearestRotation, nullVector, rodrigues } from './align-math.js';
import { distort } from './model.js';
import type { DistortionSpec, LensSpec } from './spec.js';

/** A picture as RGBA bytes (an ImageData, or the same shape). */
export interface RgbaImage {
  data: ArrayLike<number>;
  width: number;
  height: number;
}

/** The checkerboard: inner corners across (`cols`) and down (`rows`), and the side of a square in metres. */
export interface Checkerboard {
  cols: number;
  rows: number;
  square: number;
}

const grey = (img: RgbaImage): Float32Array => {
  const g = new Float32Array(img.width * img.height);
  for (let i = 0; i < g.length; i++) g[i] = 0.299 * img.data[i * 4]! + 0.587 * img.data[i * 4 + 1]! + 0.114 * img.data[i * 4 + 2]!;
  return g;
};

/** The homography (row-major 3 × 3) taking each `from` point to its `to` point (4 or more pairs, with Hartley normalisation). */
export function homography(from: readonly [number, number][], to: readonly [number, number][]): Mat3 {
  if (from.length !== to.length || from.length < 4) throw new RangeError(`homography: needs 4 or more matching points, got ${from.length} and ${to.length}`);
  const normaliser = (pts: readonly [number, number][]): Mat3 => {
    const n = pts.length;
    const mx = pts.reduce((s, p) => s + p[0], 0) / n;
    const my = pts.reduce((s, p) => s + p[1], 0) / n;
    const d = pts.reduce((s, p) => s + Math.hypot(p[0] - mx, p[1] - my), 0) / n || 1;
    const k = Math.SQRT2 / d;
    return [k, 0, -k * mx, 0, k, -k * my, 0, 0, 1];
  };
  const A = normaliser(from);
  const B = normaliser(to);
  const rows: number[][] = [];
  for (let i = 0; i < from.length; i++) {
    const [x, y] = apply3(A, [from[i]![0], from[i]![1], 1]);
    const [u, v] = apply3(B, [to[i]![0], to[i]![1], 1]);
    rows.push([x, y, 1, 0, 0, 0, -u * x, -u * y, -u]);
    rows.push([0, 0, 0, x, y, 1, -v * x, -v * y, -v]);
  }
  const h = nullVector(rows, 9) as Mat3;
  // H = B⁻¹ · Hn · A
  const bi = invert3(B);
  const H = mul3(mul3(bi, h), A);
  const s = H[8] || 1;
  return H.map((x) => x / s) as Mat3;
}

function invert3(m: Mat3): Mat3 {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h;
  const B = -(d * i - f * g);
  const C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (Math.abs(det) < 1e-300) throw new RangeError('singular matrix');
  return [A / det, -(b * i - c * h) / det, (b * f - c * e) / det, B / det, (a * i - c * g) / det, -(a * f - c * d) / det, C / det, -(a * h - b * g) / det, (a * e - b * d) / det];
}

const applyH = (H: Mat3, x: number, y: number): [number, number] => {
  const [u, v, w] = apply3(H, [x, y, 1]);
  return [u / w, v / w];
};

/**
 * Snap a guess to the nearest checkerboard corner (saddle point) within
 * `window` pixels (see the method at the top of this file). Returns the
 * corner and how far it moved, or null when the window holds no corner
 * (flat brightness, or the picture's edge).
 */
export function snapCorner(img: RgbaImage, guess: [number, number], window = 5, g: Float32Array = grey(img)): { corner: [number, number]; moved: number } | null {
  const { width: W, height: H } = img;
  let [px, py] = guess;
  const sigma = window / 2;
  for (let it = 0; it < 30; it++) {
    let a = 0;
    let b = 0;
    let c = 0;
    let bx = 0;
    let by = 0;
    // Pixel (x, y) covers [x, x + 1): its centre is at x + 0.5, as in the lens's pixel convention.
    const cx = Math.round(px - 0.5);
    const cy = Math.round(py - 0.5);
    for (let dy = -window; dy <= window; dy++)
      for (let dx = -window; dx <= window; dx++) {
        const x = cx + dx;
        const y = cy + dy;
        if (x < 1 || y < 1 || x >= W - 1 || y >= H - 1) continue;
        const gx = (g[y * W + x + 1]! - g[y * W + x - 1]!) / 2;
        const gy = (g[(y + 1) * W + x]! - g[(y - 1) * W + x]!) / 2;
        const wgt = Math.exp(-(dx * dx + dy * dy) / (2 * sigma * sigma));
        const gxx = gx * gx * wgt;
        const gxy = gx * gy * wgt;
        const gyy = gy * gy * wgt;
        a += gxx;
        b += gxy;
        c += gyy;
        bx += gxx * (x + 0.5) + gxy * (y + 0.5);
        by += gxy * (x + 0.5) + gyy * (y + 0.5);
      }
    const det = a * c - b * b;
    if (!(det > 1e-9 * (a + c) * (a + c)) || a + c < 1e-6) return null;
    const nx = (c * bx - b * by) / det;
    const ny = (a * by - b * bx) / det;
    const step = Math.hypot(nx - px, ny - py);
    px = nx;
    py = ny;
    if (step < 0.01) break;
  }
  const moved = Math.hypot(px - guess[0], py - guess[1]);
  if (!(moved <= window * 1.5) || px < 0 || py < 0 || px > W || py > H) return null;
  return { corner: [px, py], moved };
}

/**
 * Every inner corner of a checkerboard in a picture, from four clicks on its
 * outermost inner corners, in order: first row first column, first row last
 * column, last row last column, last row first column. The others are
 * predicted by the homography of the four and snapped (`snapCorner`).
 * Corners come back row by row. Throws, naming the corner, when one can't
 * be found (blur, glare, or a click on the wrong corner).
 */
export function checkerboardCorners(img: RgbaImage, outer: readonly [number, number][], board: Pick<Checkerboard, 'cols' | 'rows'>, opts: { window?: number } = {}): [number, number][] {
  const W = 'checkerboardCorners';
  if (!img || !(img.width > 2 && img.height > 2) || !img.data || img.data.length < img.width * img.height * 4) throw new TypeError(`${W}: img must be RGBA pixels { data, width, height }`);
  if (!Array.isArray(outer) || outer.length !== 4) throw new RangeError(`${W}: outer must be the 4 clicked outer corners`);
  if (!(Number.isInteger(board?.cols) && board.cols >= 2 && Number.isInteger(board.rows) && board.rows >= 2)) throw new RangeError(`${W}: board.cols and board.rows must be whole numbers of inner corners, 2 or more`);
  const window = opts.window ?? Math.max(3, Math.round(Math.min(img.width, img.height) / 80));
  const g = grey(img);
  const snapped = outer.map((p, i) => {
    const s = snapCorner(img, p, window, g);
    if (!s) throw new RangeError(`${W}: no corner near click ${i + 1} (${p.map((x: number) => x.toFixed(1)).join(', ')})`);
    return s.corner;
  });
  const { cols, rows } = board;
  const H = homography([[0, 0], [cols - 1, 0], [cols - 1, rows - 1], [0, rows - 1]], snapped);
  const out: [number, number][] = [];
  for (let j = 0; j < rows; j++)
    for (let i = 0; i < cols; i++) {
      const guess = applyH(H, i, j);
      const s = snapCorner(img, guess, window, g);
      if (!s) throw new RangeError(`${W}: corner (${i}, ${j}) not found near (${guess.map((x) => x.toFixed(1)).join(', ')})`);
      out.push(s.corner);
    }
  return out;
}

/** What `calibrateLens` found. */
export interface LensCalibration {
  /** The lens for the cameras file: fx, fy, cx, cy, width, height and distortion. */
  lens: Required<Pick<LensSpec, 'fx' | 'fy' | 'cx' | 'cy' | 'width' | 'height'>> & { distortion: DistortionSpec };
  /** Root-mean-square corner error over all pictures, pixels. */
  rms: number;
  /** Each picture's root-mean-square corner error, pixels. */
  perView: number[];
}

/**
 * Solve a camera's lens from pictures of a checkerboard (three or more, at
 * different angles; see the method at the top of this file). `views[i]` is
 * the board's inner corners in picture i, row by row (from
 * `checkerboardCorners` or clicked). `width` and `height` are the picture's
 * size in pixels.
 */
export function calibrateLens(views: readonly (readonly [number, number][])[], board: Checkerboard, opts: { width: number; height: number; model?: 'brown' | 'fisheye'; k3?: boolean }): LensCalibration {
  const W = 'calibrateLens';
  if (!(Number.isInteger(board?.cols) && board.cols >= 2 && Number.isInteger(board.rows) && board.rows >= 2 && board.square > 0)) throw new RangeError(`${W}: board must be { cols, rows, square } (inner corners, and a square's side in metres)`);
  if (!opts || !(Number.isInteger(opts.width) && opts.width > 0 && Number.isInteger(opts.height) && opts.height > 0)) throw new RangeError(`${W}: width and height must be the picture's size in whole pixels`);
  const model = opts.model ?? 'brown';
  if (model !== 'brown' && model !== 'fisheye') throw new RangeError(`${W}: model must be "brown" or "fisheye"`);
  if (!Array.isArray(views) || views.length < 3) throw new RangeError(`${W}: needs pictures of the board from 3 or more angles, got ${Array.isArray(views) ? views.length : 0}`);
  const count = board.cols * board.rows;
  views.forEach((v, i) => {
    if (!Array.isArray(v) || v.length !== count) throw new RangeError(`${W}: views[${i}] must have ${count} corners (${board.cols} × ${board.rows}), got ${Array.isArray(v) ? v.length : 0}`);
  });
  const obj: [number, number][] = [];
  for (let j = 0; j < board.rows; j++) for (let i = 0; i < board.cols; i++) obj.push([i * board.square, j * board.square]);

  // Closed form: homographies, then B = K⁻ᵀK⁻¹ from v12·b = 0, (v11 − v22)·b = 0 and no skew.
  const Hs = views.map((v) => homography(obj, v as [number, number][]));
  const vij = (H: Mat3, i: number, j: number) => [H[i]! * H[j]!, H[i]! * H[3 + j]! + H[3 + i]! * H[j]!, H[3 + i]! * H[3 + j]!, H[6 + i]! * H[j]! + H[i]! * H[6 + j]!, H[6 + i]! * H[3 + j]! + H[3 + i]! * H[6 + j]!, H[6 + i]! * H[6 + j]!];
  const rows: number[][] = [];
  for (const H of Hs) {
    rows.push(vij(H, 0, 1));
    const a = vij(H, 0, 0);
    const b = vij(H, 1, 1);
    rows.push(a.map((x, k) => x - b[k]!));
  }
  rows.push([0, 1e3, 0, 0, 0, 0]);
  let b = nullVector(rows, 6);
  if (b[0]! < 0) b = b.map((x) => -x);
  const [B11, B12, B22, B13, B23, B33] = b as [number, number, number, number, number, number];
  const v0 = (B12 * B13 - B11 * B23) / (B11 * B22 - B12 * B12);
  const lam = B33 - (B13 * B13 + v0 * (B12 * B13 - B11 * B23)) / B11;
  let fx = Math.sqrt(lam / B11);
  let fy = Math.sqrt((lam * B11) / (B11 * B22 - B12 * B12));
  let cx = -(B13 * fx * fx) / lam;
  let cy = v0;
  if (![fx, fy, cx, cy].every(Number.isFinite) || !(fx > 0 && fy > 0)) {
    // Too few angles for the closed form: start from a 60° lens in the middle.
    fy = fx = opts.height / 2 / Math.tan(Math.PI / 6);
    cx = opts.width / 2;
    cy = opts.height / 2;
  }
  const K: Mat3 = [fx, 0, cx, 0, fy, cy, 0, 0, 1];
  const Ki = invert3(K);
  const poses = Hs.map((H) => {
    const h1 = apply3(Ki, [H[0], H[3], H[6]]);
    const h2 = apply3(Ki, [H[1], H[4], H[7]]);
    const h3 = apply3(Ki, [H[2], H[5], H[8]]);
    let l = 1 / Math.hypot(...h1);
    if (h3[2] * l < 0) l = -l; // the board in front of the camera
    const r1 = h1.map((x) => x * l) as Vec3;
    const r2 = h2.map((x) => x * l) as Vec3;
    const r3 = cross3(r1, r2);
    const R = nearestRotation([r1[0], r2[0], r3[0], r1[1], r2[1], r3[1], r1[2], r2[2], r3[2]]);
    return { R, t: h3.map((x) => x * l) as Vec3 };
  });

  // Refine everything together.
  const nd = model === 'fisheye' ? 4 : opts.k3 ? 5 : 4;
  const lensOfP = (p: Float64Array): { fx: number; fy: number; cx: number; cy: number; d: DistortionSpec } => ({
    fx: p[0]!,
    fy: p[1]!,
    cx: p[2]!,
    cy: p[3]!,
    d: model === 'fisheye' ? { model, k1: p[4]!, k2: p[5]!, k3: p[6]!, k4: p[7]! } : { model, k1: p[4]!, k2: p[5]!, p1: p[6]!, p2: p[7]!, ...(nd === 5 ? { k3: p[8]! } : {}) },
  });
  const base = 4 + nd;
  const project = (p: Float64Array, v: number, out: Float64Array | null): number[] => {
    const L = lensOfP(p);
    const R = mul3(rodrigues([p[base + v * 6]!, p[base + v * 6 + 1]!, p[base + v * 6 + 2]!]), poses[v]!.R);
    const t = [p[base + v * 6 + 3]!, p[base + v * 6 + 4]!, p[base + v * 6 + 5]!];
    const errs: number[] = [];
    obj.forEach(([X, Y], k) => {
      const x = R[0] * X + R[1] * Y + t[0]!;
      const y = R[3] * X + R[4] * Y + t[1]!;
      const z = R[6] * X + R[7] * Y + t[2]!;
      let du = 1e4;
      let dv = 1e4;
      if (z > 1e-9) {
        const [xd, yd] = distort(x / z, y / z, L.d);
        const c = views[v]![k]!;
        du = L.fx * xd + L.cx - c[0];
        dv = L.fy * yd + L.cy - c[1];
      }
      if (out) {
        out[k * 2] = du;
        out[k * 2 + 1] = dv;
      }
      errs.push(Math.hypot(du, dv));
    });
    return errs;
  };
  const start = new Float64Array(base + 6 * views.length);
  start.set([fx, fy, cx, cy]);
  poses.forEach((ps, v) => start.set([0, 0, 0, ...ps.t], base + v * 6));
  const steps = new Float64Array(start.length).fill(1e-7);
  steps.set([fx * 1e-6, fy * 1e-6, 1e-4, 1e-4]);
  const res = (p: Float64Array) => {
    const out = new Float64Array(views.length * count * 2);
    for (let v = 0; v < views.length; v++) project(p, v, out.subarray(v * count * 2, (v + 1) * count * 2));
    return out;
  };
  const lm = levenbergMarquardt(res, start, steps, 200);
  const L = lensOfP(lm.params);
  const perView = views.map((_, v) => {
    const e = project(lm.params, v, null);
    return Math.sqrt(e.reduce((s, x) => s + x * x, 0) / e.length);
  });
  const rms = Math.sqrt(perView.reduce((s, x) => s + x * x, 0) / perView.length);
  if (!Number.isFinite(rms) || !(L.fx > 0 && L.fy > 0)) throw new RangeError(`${W}: the pictures don't fit one lens; check that the corners are in the same order in every picture`);
  return { lens: { fx: L.fx, fy: L.fy, cx: L.cx, cy: L.cy, width: opts.width, height: opts.height, distortion: L.d }, rms, perView };
}
