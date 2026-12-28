/**
 * Fit tools: what they work on and their limits. Plain numbers and triangles;
 * no three.js, no DOM. Metres, +Y up, like the rest of the library.
 */

/** A point or a vector: x, y, z in metres. */
export type FitVec3 = [number, number, number];

/**
 * Triangles: `positions` holds x, y, z per vertex; `indices` three vertex
 * numbers per triangle, counter-clockwise seen from its front.
 */
export interface FitMesh {
  positions: Float32Array;
  indices: Uint32Array;
  /** 1 for each triangle that counts from both sides (a double-sided material). Left out when none does. */
  twoSided?: Uint8Array;
}

/** A box around a mesh. */
export interface FitBounds {
  min: FitVec3;
  max: FitVec3;
}

/** What a scenario has at a place: the things the model is checked against. */
export const FIT_ITEM_KINDS = ['track', 'station', 'storage'] as const;
export type FitItemKind = (typeof FIT_ITEM_KINDS)[number];

/**
 * One thing of the simulated layout: a track with the points of its path, or
 * a station or storage position as one point. Heights are where loads rest.
 */
export interface FitItem {
  /** The scenario node's id. */
  id: string;
  kind: FitItemKind;
  /** A track's path as points (two or more); one point for a station or storage position. */
  points: FitVec3[];
}

/** Sizes the fit tools refuse to go past, so a mistake fails with a message instead of filling memory. */
export const FIT_LIMITS = {
  /** Triangles in one mesh. */
  maxTriangles: 20_000_000,
  /** Cells of an index or of a raster. */
  maxCells: 16_000_000,
  /** Samples along one path. */
  maxSamples: 1_000_000,
  /** Points of one path. */
  maxPoints: 100_000,
  /** Items in one gap report. */
  maxItems: 100_000,
  /** Entries of one list in a report (places, stretches, surfaces). The report says when it stopped. */
  maxFindings: 100_000,
  /** Characters of an id. */
  maxId: 200,
} as const;

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** A number option in a range, or a thrown error that names it. `fallback` when it is not given. */
export function numberOption(where: string, name: string, v: unknown, fallback: number, min: number, max: number): number {
  if (v === undefined) return fallback;
  if (!isNum(v)) throw new TypeError(`${where}: ${name} must be a finite number`);
  if (v < min || v > max) throw new RangeError(`${where}: ${name} must be from ${min} to ${max}, got ${v}`);
  return v;
}

/** A point as three finite numbers, or a thrown error that names it. */
export function pointOf(where: string, name: string, v: unknown): FitVec3 {
  if (!Array.isArray(v) || v.length !== 3 || !v.every(isNum)) throw new TypeError(`${where}: ${name} must be [x, y, z] of finite numbers`);
  return v as FitVec3;
}

/** A coordinate that must be a finite number: a non-finite one throws a RangeError. */
export function finite(where: string, name: string, v: unknown): number {
  if (!isNum(v)) throw new RangeError(`${where}: ${name} must be a finite number`);
  return v;
}
