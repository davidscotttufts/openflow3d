/**
 * Surfaces of a model that look like conveyors: long, narrow, level-ish
 * strips at conveyor height. A guess from shape alone: a walkway, a shelf or
 * a long bench looks the same. Every find carries a confidence and its
 * reasons; read docs/fit.md before relying on it.
 */
import { type Polyline, polyline, polylineAt } from './polyline.js';
import { FIT_LIMITS, type FitVec3, numberOption } from './spec.js';
import type { SurfaceIndex } from './surface.js';

/** Options for `conveyorLikeSurfaces`. */
export interface ConveyorLikeOptions {
  /** Raster cell, metres. Default 0.1. */
  cell?: number;
  /** The floor's height, metres. Default: the lowest point of the model. */
  floor?: number;
  /** Lowest and highest surface above the floor that counts, metres. Default [0.3, 3]. */
  heights?: [number, number];
  /** Shortest strip, metres. Default 2. */
  minLength?: number;
  /** Narrowest and widest strip, metres. Default [0.25, 1.6]. */
  widths?: [number, number];
  /** Largest height difference between neighbouring cells of one surface, metres. Default 0.03 (a slope of about 17° at the default cell). */
  rise?: number;
  /** A surface this near a known track (in the plan) belongs to it, metres. Default 0.75. */
  clear?: number;
}

/** A surface that looks like a conveyor. */
export interface ConveyorLikeSurface {
  /** The middle of the surface. */
  centre: FitVec3;
  /** Estimated length and width, metres (to about one cell). */
  length: number;
  width: number;
  /** Lowest and highest height of the surface, metres. */
  heights: [number, number];
  /** Its long direction in the plan, [x, z]; for a bent strip, the overall one. */
  direction: [number, number];
  /** True when it is not one straight strip (a bend, a branch): length and width are then rougher estimates. */
  bent: boolean;
  /** Its area in the plan, m². */
  area: number;
  /**
   * How conveyor-like it looks, 0 to 1. A rank from shape alone, not a
   * probability, and never above 0.8.
   */
  confidence: number;
  /** What the confidence rests on, in words. */
  reasons: string[];
}

/** What `conveyorLikeSurfaces` found. */
export interface ConveyorLikeResult {
  surfaces: ConveyorLikeSurface[];
  /** True when the list was cut at `FIT_LIMITS.maxFindings`. */
  truncated: boolean;
}

/**
 * Surfaces of the model that look like conveyors and are not near any of the
 * `known` paths (a scenario's tracks). The largest come first.
 *
 * This is a guess from shape: a strip at least `minLength` long, between the
 * `widths`, at least three times as long as wide, at a height above the floor
 * within `heights`, with no step between neighbouring cells. It cannot tell a
 * belt from a walkway, a shelf or a bench, and it misses a conveyor under
 * another surface (it sees the highest surface within the heights).
 */
export function conveyorLikeSurfaces(index: SurfaceIndex, known: readonly (readonly FitVec3[])[] = [], opts: ConveyorLikeOptions = {}): ConveyorLikeResult {
  if (!Array.isArray(known)) throw new TypeError('conveyorLikeSurfaces: known must be a list of paths, each a list of [x, y, z]');
  if (known.length > FIT_LIMITS.maxItems) throw new RangeError(`conveyorLikeSurfaces: ${known.length} known paths; at most ${FIT_LIMITS.maxItems}`);
  return conveyorLike(index, known.map((k, i) => polyline(`conveyorLikeSurfaces: known[${i}]`, k)), opts);
}

/** @internal The same with paths already measured. */
export function conveyorLike(index: SurfaceIndex, known: readonly Polyline[], opts: ConveyorLikeOptions): ConveyorLikeResult {
  const where = 'conveyorLikeSurfaces';
  if (!opts || typeof opts !== 'object') throw new TypeError(`${where}: options must be an object`);
  const cell = numberOption(where, 'cell', opts.cell, 0.1, 1e-3, 100);
  const floor = numberOption(where, 'floor', opts.floor, index.bounds.min[1], -1e6, 1e6);
  const pair = (name: 'heights' | 'widths', d: [number, number]): [number, number] => {
    const v = opts[name];
    if (v === undefined) return d;
    if (!Array.isArray(v) || v.length !== 2) throw new TypeError(`${where}: ${name} must be [lowest, highest]`);
    const lo = numberOption(where, `${name}[0]`, v[0], d[0], 0, 1e6);
    return [lo, numberOption(where, `${name}[1]`, v[1], d[1], lo, 1e6)];
  };
  const [hLo, hHi] = pair('heights', [0.3, 3]);
  const [wLo, wHi] = pair('widths', [0.25, 1.6]);
  const minLength = numberOption(where, 'minLength', opts.minLength, 2, 0, 1e6);
  const rise = numberOption(where, 'rise', opts.rise, 0.03, 0, 1e6);
  const clear = numberOption(where, 'clear', opts.clear, 0.75, 0, 1e6);

  const x0 = index.bounds.min[0];
  const z0 = index.bounds.min[2];
  const nx = Math.max(1, Math.ceil((index.bounds.max[0] - x0) / cell));
  const nz = Math.max(1, Math.ceil((index.bounds.max[2] - z0) / cell));
  if (nx * nz > FIT_LIMITS.maxCells) throw new RangeError(`${where}: cell ${cell} m gives ${nx} × ${nz} cells; at most ${FIT_LIMITS.maxCells}. Use a larger cell`);

  // Cells that belong to a known track.
  const taken = new Uint8Array(nx * nz);
  const r = Math.ceil(clear / cell);
  for (const line of known) {
    const n = Math.max(1, Math.ceil(line.length / (cell / 2)));
    let seg = 0;
    for (let i = 0; i <= n; i++) {
      const at = polylineAt(line, (line.length * i) / n, seg);
      seg = at.segment;
      const cx = Math.floor((at.point[0] - x0) / cell);
      const cz = Math.floor((at.point[2] - z0) / cell);
      for (let dz = -r; dz <= r; dz++) {
        const z = cz + dz;
        if (z < 0 || z >= nz) continue;
        for (let dx = -r; dx <= r; dx++) {
          const x = cx + dx;
          if (x >= 0 && x < nx && dx * dx + dz * dz <= r * r) taken[z * nx + x] = 1;
        }
      }
    }
  }

  // The highest surface in the height band per cell, from nine casts on a cross, unevenly spaced, so a gap between rollers does not empty a cell.
  const y = new Float32Array(nx * nz).fill(NaN);
  const gappy = new Uint8Array(nx * nz);
  const lo = floor + hLo;
  const hi = floor + hHi;
  const casts: [number, number][] = [[0, 0]];
  for (const k of [0.19, 0.41]) casts.push([k * cell, 0], [-k * cell, 0], [0, k * cell], [0, -k * cell]);
  for (let iz = 0; iz < nz; iz++) {
    for (let ix = 0; ix < nx; ix++) {
      const c = iz * nx + ix;
      if (taken[c]) continue;
      const px = x0 + (ix + 0.5) * cell;
      const pz = z0 + (iz + 0.5) * cell;
      let best = -Infinity;
      let least = Infinity;
      let hits = 0;
      for (const [ox, oz] of casts) {
        const h = index.down(px + ox, pz + oz, hi, lo);
        if (h === null) continue;
        hits++;
        if (h > best) best = h;
        if (h < least) least = h;
      }
      if (hits) {
        y[c] = best;
        if (hits < casts.length || best - least > 0.005) gappy[c] = 1;
      }
    }
  }

  // Connected cells without a step between them.
  const seen = new Uint8Array(nx * nz);
  const surfaces: ConveyorLikeSurface[] = [];
  const stack: number[] = [];
  const cells: number[] = [];
  for (let c0 = 0; c0 < nx * nz; c0++) {
    if (seen[c0] || Number.isNaN(y[c0]!)) continue;
    seen[c0] = 1;
    stack.length = 0;
    cells.length = 0;
    stack.push(c0);
    let edges = 0;
    while (stack.length) {
      const c = stack.pop()!;
      cells.push(c);
      const ix = c % nx;
      const iz = (c - ix) / nx;
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const x = ix + dx;
        const z = iz + dz;
        const n = z * nx + x;
        if (x < 0 || z < 0 || x >= nx || z >= nz || Number.isNaN(y[n]!) || Math.abs(y[n]! - y[c]!) > rise) {
          edges++;
          continue;
        }
        if (!seen[n]) {
          seen[n] = 1;
          stack.push(n);
        }
      }
    }
    const area = cells.length * cell * cell;
    if (area < minLength * wLo) continue;
    // The long direction: the main axis of the cells.
    let mx = 0;
    let mz = 0;
    let yLo = Infinity;
    let yHi = -Infinity;
    let gaps = 0;
    for (const c of cells) {
      mx += c % nx;
      mz += Math.floor(c / nx);
      if (y[c]! < yLo) yLo = y[c]!;
      if (y[c]! > yHi) yHi = y[c]!;
      gaps += gappy[c]!;
    }
    mx /= cells.length;
    mz /= cells.length;
    let sxx = 0;
    let szz = 0;
    let sxz = 0;
    for (const c of cells) {
      const dx = (c % nx) - mx;
      const dz = Math.floor(c / nx) - mz;
      sxx += dx * dx;
      szz += dz * dz;
      sxz += dx * dz;
    }
    const angle = 0.5 * Math.atan2(2 * sxz, sxx - szz);
    const ux = Math.cos(angle);
    const uz = Math.sin(angle);
    let aLo = Infinity;
    let aHi = -Infinity;
    let bLo = Infinity;
    let bHi = -Infinity;
    for (const c of cells) {
      const dx = (c % nx) - mx;
      const dz = Math.floor(c / nx) - mz;
      const a = dx * ux + dz * uz;
      const b = dz * ux - dx * uz;
      if (a < aLo) aLo = a;
      if (a > aHi) aHi = a;
      if (b < bLo) bLo = b;
      if (b > bHi) bHi = b;
    }
    // A box around a slanted strip is up to one cell longer and wider than the strip.
    let length = (aHi - aLo + 1) * cell;
    let width = (bHi - bLo + 1) * cell;
    const slant = Math.abs(ux * uz) > 0.05;
    if (slant) width = Math.max(cell, width - cell);
    // A straight strip fills its box; a bent one does not, and is measured by area and outline instead.
    const bent = area < 0.7 * length * width || width > wHi;
    if (bent) {
      const p = edges * cell;
      const w = (p - Math.sqrt(Math.max(0, p * p - 16 * area))) / 4;
      if (!(w > 0)) continue;
      width = w;
      length = area / w;
    }
    if (length < minLength || width < wLo || width > wHi || length < 3 * width) continue;
    const reasons = [`a strip ${length.toFixed(1)} m long and ${width.toFixed(2)} m wide, ${(yLo - floor).toFixed(2)} m to ${(yHi - floor).toFixed(2)} m above the floor`];
    let confidence = 0.5;
    if (width >= 0.4 && width <= 1.0) {
      confidence += 0.1;
      reasons.push('a usual conveyor width');
    }
    if (gaps > 0.3 * cells.length) {
      confidence += 0.2;
      reasons.push('gaps across it, as between rollers');
    } else reasons.push('a closed surface: a belt, or a shelf, bench or walkway');
    if (bent) {
      confidence -= 0.15;
      reasons.push('not one straight strip: length and width are estimated from its area and outline');
    }
    if (width > 1.2) {
      confidence -= 0.1;
      reasons.push('wide for a conveyor');
    }
    const [cx, cz] = [x0 + (mx + 0.5) * cell, z0 + (mz + 0.5) * cell];
    surfaces.push({ centre: [cx, (yLo + yHi) / 2, cz], length, width, heights: [yLo, yHi], direction: [ux, uz], bent, area, confidence: Math.min(0.8, Math.max(0.05, Math.round(confidence * 100) / 100)), reasons });
  }
  surfaces.sort((a, b) => b.area - a.area || a.centre[0] - b.centre[0] || a.centre[2] - b.centre[2]);
  const truncated = surfaces.length > FIT_LIMITS.maxFindings;
  if (truncated) surfaces.length = FIT_LIMITS.maxFindings;
  return { surfaces, truncated };
}
