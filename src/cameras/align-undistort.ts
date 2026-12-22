// Taking the lens distortion out of a camera's real picture, so that it lies
// exactly over the simulated picture (which is drawn as a pinhole camera):
// straight rack lines stay straight. The same sum is written twice: a WebGL
// fragment shader for the page, and a lookup map in plain TypeScript (the
// fallback without WebGL, and what the tests check). No three.js.
//
// The overlay covers the camera's picture as the Camera View draws it: the
// image-plane rectangle `frustumTangents(lens)` (left, right, top, bottom at
// depth 1). Each overlay pixel is a pinhole direction (x, y); the lens's
// distortion (Brown–Conrady or fisheye, as in the cameras file) takes it to
// the pixel of the real picture to sample: u = fx·xd + cx, v = fy·yd + cy.
import { type CameraLens, distort, frustumTangents } from './model.js';
import type { RgbaImage } from './align-lens.js';

type Tangents = { left: number; right: number; top: number; bottom: number };

/** The overlay pixel (x right, y down, in an `outW` × `outH` overlay) of a pinhole direction (x, y down at depth 1). */
export function overlayPixel(t: Tangents, outW: number, outH: number, x: number, yDown: number): [number, number] {
  return [((x - t.left) / (t.right - t.left)) * outW, ((t.top + yDown) / (t.top - t.bottom)) * outH];
}

/** The pinhole direction (x, y down at depth 1) of an overlay pixel position. */
export function overlayDirection(t: Tangents, outW: number, outH: number, px: number, py: number): [number, number] {
  return [t.left + (px / outW) * (t.right - t.left), -(t.top - (py / outH) * (t.top - t.bottom))];
}

/**
 * For each pixel of an `outW` × `outH` overlay, the position in the real
 * picture (`srcW` × `srcH` pixels, which may differ from the lens's own
 * size) to sample: pairs (u, v) in source pixels, NaN where the overlay
 * pixel falls outside the picture.
 */
export function undistortMap(lens: CameraLens, outW: number, outH: number, srcW = lens.width, srcH = lens.height): Float32Array {
  if (!(Number.isInteger(outW) && outW > 0 && Number.isInteger(outH) && outH > 0)) throw new RangeError(`undistortMap: outW and outH must be whole pixels above 0, got ${outW} × ${outH}`);
  const t = frustumTangents(lens);
  const sx = srcW / lens.width;
  const sy = srcH / lens.height;
  const map = new Float32Array(outW * outH * 2);
  for (let j = 0; j < outH; j++)
    for (let i = 0; i < outW; i++) {
      const [x, y] = overlayDirection(t, outW, outH, i + 0.5, j + 0.5);
      const [xd, yd] = distort(x, y, lens.distortion);
      const u = (lens.fx * xd + lens.cx) * sx;
      const v = (lens.fy * yd + lens.cy) * sy;
      const k = (j * outW + i) * 2;
      const inside = u >= 0 && v >= 0 && u <= srcW && v <= srcH;
      map[k] = inside ? u : NaN;
      map[k + 1] = inside ? v : NaN;
    }
  return map;
}

/** Sample a picture through a map from `undistortMap` (bilinear; transparent outside the picture). */
export function remapImage(src: RgbaImage, map: Float32Array, outW: number, outH: number, out: Uint8ClampedArray = new Uint8ClampedArray(outW * outH * 4)): Uint8ClampedArray {
  const { width: W, height: H, data } = src;
  for (let k = 0; k < outW * outH; k++) {
    const u = map[k * 2]! - 0.5;
    const v = map[k * 2 + 1]! - 0.5;
    const o = k * 4;
    if (Number.isNaN(u)) {
      out[o + 3] = 0;
      continue;
    }
    const x0 = Math.max(0, Math.min(W - 1, Math.floor(u)));
    const y0 = Math.max(0, Math.min(H - 1, Math.floor(v)));
    const x1 = Math.min(W - 1, x0 + 1);
    const y1 = Math.min(H - 1, y0 + 1);
    const fx = Math.max(0, Math.min(1, u - x0));
    const fy = Math.max(0, Math.min(1, v - y0));
    for (let c = 0; c < 4; c++) {
      const a = data[(y0 * W + x0) * 4 + c]!;
      const b = data[(y0 * W + x1) * 4 + c]!;
      const d = data[(y1 * W + x0) * 4 + c]!;
      const e = data[(y1 * W + x1) * 4 + c]!;
      out[o + c] = (a * (1 - fx) + b * fx) * (1 - fy) + (d * (1 - fx) + e * fx) * fy;
    }
  }
  return out;
}

/** The vertex shader of the overlay: one triangle over the whole canvas. */
export const UNDISTORT_VERTEX = `attribute vec2 a_pos;
varying vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}`;

/**
 * The fragment shader of the overlay: the same sum as `undistortMap`.
 * Uniforms: u_tan (left, right, top, bottom), u_k (fx, fy, cx, cy),
 * u_size (the lens's width and height), u_model (0 none, 1 Brown, 2
 * fisheye), u_d (Brown k1, k2, p1, p2, or fisheye k1 to k4) and u_k3.
 */
export const UNDISTORT_FRAGMENT = `precision highp float;
varying vec2 v_uv;
uniform sampler2D u_video;
uniform vec4 u_tan;
uniform vec4 u_k;
uniform vec2 u_size;
uniform int u_model;
uniform vec4 u_d;
uniform float u_k3;
void main() {
  float x = mix(u_tan.x, u_tan.y, v_uv.x);
  float y = -mix(u_tan.w, u_tan.z, v_uv.y);
  vec2 d = vec2(x, y);
  if (u_model == 1) {
    float r2 = x * x + y * y;
    float radial = 1.0 + r2 * (u_d.x + r2 * (u_d.y + r2 * u_k3));
    d = vec2(x * radial + 2.0 * u_d.z * x * y + u_d.w * (r2 + 2.0 * x * x), y * radial + u_d.z * (r2 + 2.0 * y * y) + 2.0 * u_d.w * x * y);
  } else if (u_model == 2) {
    float r = length(vec2(x, y));
    if (r > 1e-9) {
      float th = atan(r);
      float t2 = th * th;
      float td = th * (1.0 + t2 * (u_d.x + t2 * (u_d.y + t2 * (u_d.z + t2 * u_d.w))));
      d = vec2(x, y) * (td / r);
    }
  }
  vec2 p = vec2(u_k.x * d.x + u_k.z, u_k.y * d.y + u_k.w) / u_size;
  if (p.x < 0.0 || p.y < 0.0 || p.x > 1.0 || p.y > 1.0) { gl_FragColor = vec4(0.0); return; }
  gl_FragColor = texture2D(u_video, p);
}`;

/** The shader's uniform values for a lens. */
export function undistortUniforms(lens: CameraLens): { tan: [number, number, number, number]; k: [number, number, number, number]; size: [number, number]; model: number; d: [number, number, number, number]; k3: number } {
  const t = frustumTangents(lens);
  const d = lens.distortion;
  return {
    tan: [t.left, t.right, t.top, t.bottom],
    k: [lens.fx, lens.fy, lens.cx, lens.cy],
    size: [lens.width, lens.height],
    model: !d ? 0 : d.model === 'brown' ? 1 : 2,
    d: !d ? [0, 0, 0, 0] : d.model === 'brown' ? [d.k1 ?? 0, d.k2 ?? 0, d.p1 ?? 0, d.p2 ?? 0] : [d.k1 ?? 0, d.k2 ?? 0, d.k3 ?? 0, d.k4 ?? 0],
    k3: d?.model === 'brown' ? (d.k3 ?? 0) : 0,
  };
}

/** Something that draws a video frame into the overlay canvas, undistorted. */
export interface VideoPainter {
  /** Draw `image` (a frame of `width` × `height` pixels) through `lens`. */
  draw(image: CanvasImageSource, width: number, height: number, lens: CameraLens): void;
  /** Clear the canvas (nothing is drawn: never a stale frame). */
  clear(): void;
  dispose(): void;
}

/** A painter with WebGL (the shader above), or null when the canvas has no WebGL. */
export function webglPainter(canvas: HTMLCanvasElement): VideoPainter | null {
  let gl: WebGLRenderingContext | null = null;
  try {
    gl = canvas.getContext('webgl', { premultipliedAlpha: false, preserveDrawingBuffer: false }) as WebGLRenderingContext | null;
  } catch {
    gl = null;
  }
  if (!gl) return null;
  const g = gl;
  const shader = (type: number, src: string) => {
    const s = g.createShader(type)!;
    g.shaderSource(s, src);
    g.compileShader(s);
    if (!g.getShaderParameter(s, g.COMPILE_STATUS)) throw new Error(`openflow3d/cameras: the undistortion shader did not compile: ${g.getShaderInfoLog(s)}`);
    return s;
  };
  const prog = g.createProgram()!;
  g.attachShader(prog, shader(g.VERTEX_SHADER, UNDISTORT_VERTEX));
  g.attachShader(prog, shader(g.FRAGMENT_SHADER, UNDISTORT_FRAGMENT));
  g.linkProgram(prog);
  const buf = g.createBuffer();
  g.bindBuffer(g.ARRAY_BUFFER, buf);
  g.bufferData(g.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), g.STATIC_DRAW);
  const tex = g.createTexture();
  g.bindTexture(g.TEXTURE_2D, tex);
  for (const [k, v] of [[g.TEXTURE_MIN_FILTER, g.LINEAR], [g.TEXTURE_MAG_FILTER, g.LINEAR], [g.TEXTURE_WRAP_S, g.CLAMP_TO_EDGE], [g.TEXTURE_WRAP_T, g.CLAMP_TO_EDGE]] as const) g.texParameteri(g.TEXTURE_2D, k, v);
  const loc = (n: string) => g.getUniformLocation(prog, n);
  return {
    draw(image, _w, _h, lens) {
      g.viewport(0, 0, canvas.width, canvas.height);
      g.useProgram(prog);
      g.bindTexture(g.TEXTURE_2D, tex);
      g.texImage2D(g.TEXTURE_2D, 0, g.RGBA, g.RGBA, g.UNSIGNED_BYTE, image as TexImageSource);
      const u = undistortUniforms(lens);
      g.uniform4fv(loc('u_tan'), u.tan);
      g.uniform4fv(loc('u_k'), u.k);
      g.uniform2fv(loc('u_size'), u.size);
      g.uniform1i(loc('u_model'), u.model);
      g.uniform4fv(loc('u_d'), u.d);
      g.uniform1f(loc('u_k3'), u.k3);
      const a = g.getAttribLocation(prog, 'a_pos');
      g.bindBuffer(g.ARRAY_BUFFER, buf);
      g.enableVertexAttribArray(a);
      g.vertexAttribPointer(a, 2, g.FLOAT, false, 0, 0);
      g.clearColor(0, 0, 0, 0);
      g.clear(g.COLOR_BUFFER_BIT);
      g.drawArrays(g.TRIANGLES, 0, 3);
    },
    clear() {
      g.clearColor(0, 0, 0, 0);
      g.clear(g.COLOR_BUFFER_BIT);
    },
    dispose() {
      g.deleteTexture(tex);
      g.deleteBuffer(buf);
      g.deleteProgram(prog);
    },
  };
}

/** A painter in plain TypeScript (canvas 2D and `undistortMap`), for pages without WebGL; null without a 2D canvas. */
export function canvasPainter(canvas: HTMLCanvasElement): VideoPainter | null {
  let g: CanvasRenderingContext2D | null = null;
  try {
    g = canvas.getContext('2d');
  } catch {
    g = null;
  }
  if (!g) return null;
  const scratch = document.createElement('canvas');
  const sg = scratch.getContext('2d', { willReadFrequently: true } as CanvasRenderingContext2DSettings);
  if (!sg) return null;
  let key = '';
  let map: Float32Array | null = null;
  return {
    draw(image, w, h, lens) {
      // At most 640 pixels across for the CPU: the map is built once per lens and size.
      const s = Math.min(1, 640 / w);
      const sw = Math.max(1, Math.round(w * s));
      const sh = Math.max(1, Math.round(h * s));
      const ow = canvas.width;
      const oh = canvas.height;
      const k = `${sw}x${sh}:${ow}x${oh}:${JSON.stringify(lens)}`;
      if (k !== key) {
        map = undistortMap(lens, ow, oh, sw, sh);
        key = k;
        scratch.width = sw;
        scratch.height = sh;
      }
      sg.drawImage(image, 0, 0, sw, sh);
      const src = sg.getImageData(0, 0, sw, sh);
      const out = g!.createImageData(ow, oh);
      remapImage(src, map!, ow, oh, out.data);
      g!.putImageData(out, 0, 0);
    },
    clear() {
      g!.clearRect(0, 0, canvas.width, canvas.height);
    },
    dispose() {
      map = null;
    },
  };
}
