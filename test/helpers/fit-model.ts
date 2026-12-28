// An invented conveyor line for the fit tools' tests: boxes only (boxMesh),
// with known heights, guides, gaps between rollers, a stretch with no
// rollers, and repeatable noise. Nothing here comes from a real plant.
import { type GlbMesh, boxMesh } from '../../src/assets/index.js';

/** A repeatable random number source (mulberry32), so a noisy model is the same on every run. */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A normal deviate from a uniform source. */
export function gauss(rand: () => number): number {
  return Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(2 * Math.PI * rand());
}

/** The roller line's dimensions, metres. */
export const LINE = {
  /** Rollers are square bars standing on an edge: their top is a ridge this far above their axis. */
  ridge: 0.025 * Math.SQRT2,
  pitch: 0.1,
  /** Clear width between the guides. */
  width: 0.64,
  guide: 0.02,
  guideHeight: 0.1,
} as const;

/** The height loads rest at, at x along the invented line: level, a ramp, level. */
export function lineHeight(x: number): number {
  if (x <= 4) return 0.8;
  if (x >= 8) return 1.4;
  return 0.8 + ((x - 4) / 4) * 0.6;
}

export interface LineOptions {
  /** Where the line starts and its centre line in z. Default 0 and 0. */
  x0?: number;
  z?: number;
  /** Length along x. Default 12. */
  length?: number;
  /** A stretch (x from, x to) with no rollers. */
  hole?: [number, number];
  /** Leave the guides out. */
  noGuides?: boolean;
  /** Height at x (relative to x0). Default `lineHeight`. */
  height?: (x: number) => number;
  name?: string;
}

/**
 * A roller conveyor along +x: rollers every 0.1 m as square bars on edge
 * (29 mm gaps between them), a guide on each side, and a frame under it.
 * Loads rest on the rollers' ridges, at `height(x)`.
 */
export function rollerLine(o: LineOptions = {}): GlbMesh[] {
  const { x0 = 0, z = 0, length = 12, hole, noGuides = false, height = lineHeight, name = 'line' } = o;
  const parts: GlbMesh[] = [];
  const h = 0.025;
  const n = Math.round(length / LINE.pitch);
  for (let i = 0; i < n; i++) {
    const x = (i + 0.5) * LINE.pitch;
    if (hole && x > hole[0] && x < hole[1]) continue;
    // A bar turned 45° about its own axis (z): its top is an edge.
    parts.push(boxMesh(`${name}-roller-${i}`, [-h, -h, -0.3], [h, h, 0.3], { translation: [x0 + x, height(x) - LINE.ridge, z], rotation: [0, 0, Math.sin(Math.PI / 8), Math.cos(Math.PI / 8)] }));
  }
  // Guides and frame in one-metre pieces that follow the height.
  for (let x = 0; x < length; x += 1) {
    const a = height(x);
    const b = height(Math.min(length, x + 1));
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    for (const side of [-1, 1]) {
      const inner = side * (LINE.width / 2);
      const outer = side * (LINE.width / 2 + LINE.guide);
      if (!noGuides) parts.push(boxMesh(`${name}-guide-${x}-${side}`, [x0 + x, lo - 0.1, z + Math.min(inner, outer)], [x0 + x + 1, hi + LINE.guideHeight, z + Math.max(inner, outer)]));
    }
    if (hole && x + 0.45 < hole[1] && x + 0.55 > hole[0]) continue;
    parts.push(boxMesh(`${name}-frame-${x}`, [x0 + x + 0.45, 0, z - 0.3], [x0 + x + 0.55, lo - 0.12, z + 0.3]));
  }
  return parts;
}

/** A floor slab from y = -0.1 to 0. */
export function floor(min: [number, number], max: [number, number]): GlbMesh {
  return boxMesh('floor', [min[0], -0.1, min[1]], [max[0], 0, max[1]]);
}

/**
 * The same parts with every corner moved by normal noise of `sigma` metres
 * (repeatable). The vertices of one corner move together, so faces stay
 * joined, as in a scan that was meshed once.
 */
export function noisy(parts: readonly GlbMesh[], sigma: number, seed = 7): GlbMesh[] {
  if (sigma === 0) return [...parts];
  const rand = seeded(seed);
  return parts.map((p) => {
    const moved = new Map<string, [number, number, number]>();
    const positions = new Float32Array(p.positions.length);
    for (let i = 0; i < positions.length; i += 3) {
      const key = `${p.positions[i]},${p.positions[i + 1]},${p.positions[i + 2]}`;
      let d = moved.get(key);
      if (!d) moved.set(key, (d = [gauss(rand) * sigma, gauss(rand) * sigma, gauss(rand) * sigma]));
      for (let k = 0; k < 3; k++) positions[i + k] = p.positions[i + k]! + d[k]!;
    }
    return { ...p, positions };
  });
}
