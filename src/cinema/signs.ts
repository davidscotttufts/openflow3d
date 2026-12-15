// Painted signs and generated pictures for scenery: dock numbers, aisle signs,
// cartons and roller doors. Text needs a canvas; without one (no browser) a
// sign is a plain panel.
import { CanvasTexture, DataTexture, LinearFilter, LinearMipmapLinearFilter, MeshStandardMaterial, RepeatWrapping, SRGBColorSpace, type Texture } from 'three';
import { hash01 } from './math.js';

const css = (c: number) => `#${c.toString(16).padStart(6, '0')}`;

/** A sign's material: `text` in `ink` on `back`, `aspect` wide to high. */
export function signMaterial(text: string, ink: number, back: number, aspect = 1, glow = 0): MeshStandardMaterial {
  const mat = new MeshStandardMaterial({ color: back, roughness: 0.6 });
  if (typeof document === 'undefined') return mat;
  const c = document.createElement('canvas');
  c.height = 128;
  c.width = Math.round(128 * aspect);
  let g: CanvasRenderingContext2D | null = null;
  try {
    g = c.getContext('2d');
  } catch {
    // No canvas here (a test's DOM): keep the plain panel.
  }
  if (!g) return mat;
  g.fillStyle = css(back);
  g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = css(ink);
  g.font = '700 92px "Helvetica Neue", Arial, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(text, c.width / 2, 70, c.width - 16);
  const t = new CanvasTexture(c);
  t.colorSpace = SRGBColorSpace;
  t.anisotropy = 8;
  mat.color.set(0xffffff);
  mat.map = t;
  if (glow) {
    mat.emissiveMap = t;
    mat.emissive.set(0xffffff);
    mat.emissiveIntensity = glow;
  }
  return mat;
}

const made = new Map<string, DataTexture>();
function picture(key: string, w: number, h: number, at: (u: number, v: number, x: number, y: number) => [number, number, number], smooth = true): DataTexture {
  const had = made.get(key);
  if (had) return had;
  const px = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const c = at((x + 0.5) / w, (y + 0.5) / h, x, y);
      const i = (y * w + x) * 4;
      for (let k = 0; k < 3; k++) px[i + k] = Math.max(0, Math.min(255, Math.round(c[k]! * 255)));
      px[i + 3] = 255;
    }
  const t = new DataTexture(px, w, h);
  t.colorSpace = SRGBColorSpace;
  t.wrapS = t.wrapT = RepeatWrapping;
  t.magFilter = LinearFilter;
  t.minFilter = smooth ? LinearMipmapLinearFilter : LinearFilter;
  t.generateMipmaps = smooth;
  t.anisotropy = 4;
  t.needsUpdate = true;
  made.set(key, t);
  return t;
}

/** A face of stacked cartons, `across` by `up`: seams, tape and a label here and there. */
export function cartonsTexture(across: number, up: number, seed = 1): Texture {
  return picture(`cartons:${across}:${up}:${seed}`, 256, 256, (u, v, x, y) => {
    const cu = u * across;
    const cv = v * up;
    const i = Math.floor(cu);
    const k = Math.floor(cv);
    const fu = cu - i;
    const fv = cv - k;
    const tone = 0.9 + hash01(seed, i, k) * 0.16 + (hash01(seed, x, y, 9) - 0.5) * 0.03;
    const edge = Math.min(fu, 1 - fu) * (256 / across) < 1.6 || Math.min(fv, 1 - fv) * (256 / up) < 1.6;
    let c: [number, number, number] = [0.71 * tone, 0.54 * tone, 0.36 * tone];
    if (Math.abs(fu - 0.5) < 0.045) c = [0.78 * tone, 0.66 * tone, 0.47 * tone];
    if (hash01(seed, i, k, 4) > 0.35 && fu > 0.6 && fu < 0.88 && fv > 0.3 && fv < 0.62) c = (Math.floor(fu * 90) % 3 === 0 && fv < 0.42 ? [0.2, 0.2, 0.2] : [0.93, 0.93, 0.91]) as [number, number, number];
    if (edge) c = [c[0] * 0.45, c[1] * 0.42, c[2] * 0.38];
    return c;
  });
}

/** A sectional dock door: panels, a row of windows and faint dirt at the foot (white, to be tinted). */
export function doorTexture(): Texture {
  return picture('door', 128, 256, (u, v) => {
    const p = v * 6;
    const f = p - Math.floor(p);
    const k = Math.floor(p);
    let c = 0.93 - (v < 0.12 ? (0.12 - v) * 1.4 : 0) + (f < 0.06 ? -0.28 : f > 0.94 ? 0.05 : 0) - (Math.abs(((f * 4) % 1) - 0.5) < 0.06 ? 0.05 : 0);
    if (k === 3 && f > 0.25 && f < 0.75) for (const m of [0.2, 0.5, 0.8]) if (Math.abs(u - m) < 0.1) c = 0.16;
    return [c, c, c];
  });
}

/** A curtain wall: glass panes in slim frames, some lit from inside. `nx` by `ny` panes. */
export function glazingTexture(nx: number, ny: number): Texture {
  return picture(`glass:${nx}:${ny}`, 256, 128, (u, v) => {
    const i = Math.floor(u * nx);
    const k = Math.floor(v * ny);
    const fu = u * nx - i;
    const fv = v * ny - k;
    if (Math.min(fu, 1 - fu) * (256 / nx) < 1.5 || Math.min(fv, 1 - fv) * (128 / ny) < 1.5) return [0.62, 0.64, 0.66];
    const lit = hash01(17, i, k) > 0.62 ? 0.34 : 0;
    return [0.1 + lit * 1.1 + fv * 0.05, 0.14 + lit * 0.92 + fv * 0.07, 0.18 + lit * 0.62 + fv * 0.09];
  });
}

/** Diagonal yellow and black stripes. */
export function hazardTexture(): Texture {
  return picture('hazard', 64, 64, (u, v) => ((((u + v) * 2) % 1) < 0.5 ? [0.95, 0.74, 0.08] : [0.08, 0.08, 0.09]));
}

/** A sprig of leaves on nothing (alpha 0 between them), grey-green, to be tinted. */
export function leafTexture(): Texture {
  const key = 'leaves';
  const had = made.get(key);
  if (had) return had;
  const N = 128;
  const px = new Uint8Array(N * N * 4);
  const leaves = Array.from({ length: 34 }, (_, i) => {
    const a = hash01(91, i, 1) * Math.PI * 2;
    const r = Math.sqrt(hash01(91, i, 2)) * 0.4;
    return { x: 0.5 + Math.cos(a) * r, y: 0.5 + Math.sin(a) * r, t: a + (hash01(91, i, 3) - 0.5) * 1.8, l: 0.075 + hash01(91, i, 4) * 0.05, c: 0.62 + hash01(91, i, 5) * 0.38 };
  });
  for (let y = 0; y < N; y++)
    for (let x = 0; x < N; x++) {
      const i = (y * N + x) * 4;
      let c = 0.7;
      let on = 0;
      for (const l of leaves) {
        const dx = (x + 0.5) / N - l.x;
        const dy = (y + 0.5) / N - l.y;
        const u = (dx * Math.cos(l.t) + dy * Math.sin(l.t)) / l.l;
        const v = (-dx * Math.sin(l.t) + dy * Math.cos(l.t)) / (l.l * 0.46);
        const d = u * u + v * v;
        if (d < 1) {
          on = 1;
          c = l.c * (0.86 + 0.14 * Math.min(1, Math.abs(v) * 2.5));
        }
      }
      px[i] = px[i + 1] = px[i + 2] = Math.round(c * 255);
      px[i + 3] = on * 255;
    }
  const t = new DataTexture(px, N, N);
  t.colorSpace = SRGBColorSpace;
  t.magFilter = LinearFilter;
  t.minFilter = LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.needsUpdate = true;
  made.set(key, t);
  return t;
}
