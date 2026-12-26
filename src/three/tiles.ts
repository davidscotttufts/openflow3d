// Whole-plant models in tiles: the tile manifest, its checks and JSON Schema
// (schema/tiles-v1.json), and which tiles to hold for a camera position. No
// three.js and no DOM: this runs in Node and is tested there. The part that
// loads and draws tiles is `imported.ts` (`openflow3d/three/imported`).

/** A box in layout metres (y up): lowest and highest x, y, z. */
export interface TileBounds {
  min: [number, number, number];
  max: [number, number, number];
}

/** One tile of a plant model: a GLB file and the box it fills. */
export interface TileEntry {
  /** Unique within the manifest. */
  id: string;
  /** The tile's .glb/.gltf, relative to the manifest's URL (or absolute). */
  url: string;
  /** The box the tile's meshes lie in, in layout metres. */
  bounds: TileBounds;
}

/** The tile manifest of a whole-plant model (schema/tiles-v1.json, docs/assets.md). */
export interface TileManifest {
  $schema?: string;
  version: 1;
  tiles: TileEntry[];
  /**
   * A low-detail stand-in for the whole plant: shown when the camera is farther than
   * `distance` metres from the plant's box, swapped back for tiles inside `near`
   * (default 0.85 × distance).
   */
  far?: { url: string; distance: number; near?: number };
  /** A tile is loaded when the camera comes within this many metres of its box. Default 60. */
  enter?: number;
  /** A loaded tile is let go when the camera is farther than this from its box (>= enter). Default 1.25 × enter. */
  exit?: number;
  /** The most tiles held at once (loaded and loading); the nearest win. Default 16. */
  maxTiles?: number;
  /** Nodes the plant model draws: their built-in shapes step aside once it shows. */
  covers?: string[];
  note?: string;
}

/** How close tiles come in and go out, and how many are held: from a manifest and overrides. */
export interface TileLimits {
  enter: number;
  exit: number;
  maxTiles: number;
}

/** A problem in a tile manifest: where (a JSON path) and what. */
export interface TileManifestIssue {
  path: string;
  message: string;
}

export const TILE_MANIFEST_SCHEMA = 'https://github.com/davidscotttufts/openflow3d/schema/tiles-v1.json';

/** The most tiles a manifest may list. */
export const MAX_MANIFEST_TILES = 100_000;

/** The most node ids a manifest's `covers` may list (internal). */
const MAX_COVERS = 100_000;

const KEYS = ['$schema', 'version', 'tiles', 'far', 'enter', 'exit', 'maxTiles', 'covers', 'note'];
const xyz = { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 } as const;

/** JSON Schema of the tile manifest (schema/tiles-v1.json). `checkTileManifest` checks the same and more (min not above max, unique ids, exit >= enter). */
export const tileManifestJsonSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: TILE_MANIFEST_SCHEMA,
  title: 'openflow3d tile manifest',
  description: 'A whole-plant model in tiles: a GLB per tile with the box it fills, an optional far model, and when tiles load and unload (docs/assets.md).',
  type: 'object',
  additionalProperties: false,
  required: ['version', 'tiles'],
  properties: {
    $schema: { type: 'string' },
    version: { const: 1 },
    tiles: {
      type: 'array',
      maxItems: MAX_MANIFEST_TILES,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'url', 'bounds'],
        properties: {
          id: { type: 'string', minLength: 1, maxLength: 200 },
          url: { type: 'string', minLength: 1, maxLength: 2000, description: 'Relative to the manifest, or absolute.' },
          bounds: {
            type: 'object',
            additionalProperties: false,
            required: ['min', 'max'],
            description: 'The box the tile lies in, layout metres (y up).',
            properties: { min: xyz, max: xyz },
          },
        },
      },
    },
    far: {
      type: 'object',
      additionalProperties: false,
      required: ['url', 'distance'],
      description: 'A low-detail stand-in shown beyond distance metres from the plant; tiles come back inside near.',
      properties: {
        url: { type: 'string', minLength: 1, maxLength: 2000 },
        distance: { type: 'number', exclusiveMinimum: 0 },
        near: { type: 'number', exclusiveMinimum: 0 },
      },
    },
    enter: { type: 'number', exclusiveMinimum: 0, description: 'Load a tile within this many metres of its box. Default 60.' },
    exit: { type: 'number', exclusiveMinimum: 0, description: 'Unload a tile beyond this many metres (>= enter). Default 1.25 × enter.' },
    maxTiles: { type: 'integer', minimum: 1, maximum: 10000, description: 'Tiles held at once. Default 16.' },
    covers: { type: 'array', maxItems: MAX_COVERS, items: { type: 'string', minLength: 1, maxLength: 200 }, description: 'Node ids the plant model draws.' },
    note: { type: 'string', maxLength: 2000 },
  },
} as const;

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isXyz = (v: unknown): v is [number, number, number] => Array.isArray(v) && v.length === 3 && v.every(num);

/** Every problem in a tile manifest, empty when it is fine. Checks the schema and more (min not above max, unique ids, exit >= enter, near below distance). */
export function checkTileManifest(m: unknown): TileManifestIssue[] {
  const out: TileManifestIssue[] = [];
  const bad = (path: string, message: string) => out.push({ path, message });
  if (!m || typeof m !== 'object' || Array.isArray(m)) return [{ path: '', message: 'a tile manifest must be an object' }];
  const o = m as Record<string, unknown>;
  for (const k of Object.keys(o)) if (!KEYS.includes(k)) bad(k, `unknown key (known: ${KEYS.join(', ')})`);
  if (o.version !== 1) bad('version', `must be 1, got ${JSON.stringify(o.version)}`);
  for (const k of ['$schema', 'note'] as const) if (o[k] !== undefined && typeof o[k] !== 'string') bad(k, 'must be a string');
  if (!Array.isArray(o.tiles)) bad('tiles', 'must be a list of tiles');
  else {
    if (o.tiles.length > MAX_MANIFEST_TILES) bad('tiles', `at most ${MAX_MANIFEST_TILES} tiles, got ${o.tiles.length}`);
    const ids = new Set<string>();
    o.tiles.forEach((t, i) => {
      const p = `tiles[${i}]`;
      if (!t || typeof t !== 'object' || Array.isArray(t)) return bad(p, 'must be an object with id, url and bounds');
      const e = t as Record<string, unknown>;
      for (const k of Object.keys(e)) if (!['id', 'url', 'bounds'].includes(k)) bad(`${p}.${k}`, 'unknown key (known: id, url, bounds)');
      if (typeof e.id !== 'string' || !e.id || e.id.length > 200) bad(`${p}.id`, 'must be a non-empty string (at most 200 characters)');
      else if (ids.has(e.id)) bad(`${p}.id`, `"${e.id}" is used twice`);
      else ids.add(e.id);
      if (typeof e.url !== 'string' || !e.url || e.url.length > 2000) bad(`${p}.url`, 'must be a non-empty string (at most 2000 characters)');
      const b = e.bounds as Record<string, unknown> | null;
      if (!b || typeof b !== 'object' || Array.isArray(b)) return bad(`${p}.bounds`, 'must be { min: [x, y, z], max: [x, y, z] }');
      for (const k of Object.keys(b)) if (k !== 'min' && k !== 'max') bad(`${p}.bounds.${k}`, 'unknown key (known: min, max)');
      if (!isXyz(b.min)) bad(`${p}.bounds.min`, 'must be [x, y, z] of finite numbers');
      if (!isXyz(b.max)) bad(`${p}.bounds.max`, 'must be [x, y, z] of finite numbers');
      if (isXyz(b.min) && isXyz(b.max) && b.min.some((v, k) => v > (b.max as number[])[k]!)) bad(`${p}.bounds`, 'min must not be above max on any axis');
    });
  }
  const pos = (k: string, v: unknown) => {
    if (v !== undefined && !(num(v) && v > 0)) bad(k, `must be a number > 0, got ${JSON.stringify(v)}`);
  };
  pos('enter', o.enter);
  pos('exit', o.exit);
  if (num(o.enter) && num(o.exit) && o.exit < o.enter) bad('exit', `must be >= enter (${o.enter}), got ${o.exit}`);
  if (o.maxTiles !== undefined && !(Number.isInteger(o.maxTiles) && (o.maxTiles as number) >= 1 && (o.maxTiles as number) <= 10000)) bad('maxTiles', `must be a whole number from 1 to 10000, got ${JSON.stringify(o.maxTiles)}`);
  if (o.far !== undefined) {
    const f = o.far as Record<string, unknown> | null;
    if (!f || typeof f !== 'object' || Array.isArray(f)) bad('far', 'must be { url, distance, near? }');
    else {
      for (const k of Object.keys(f)) if (!['url', 'distance', 'near'].includes(k)) bad(`far.${k}`, 'unknown key (known: url, distance, near)');
      if (typeof f.url !== 'string' || !f.url || f.url.length > 2000) bad('far.url', 'must be a non-empty string (at most 2000 characters)');
      pos('far.distance', f.distance);
      if (f.distance === undefined) bad('far.distance', 'is required');
      pos('far.near', f.near);
      if (num(f.near) && num(f.distance) && f.near > f.distance) bad('far.near', `must not be above far.distance (${f.distance}), got ${f.near}`);
    }
  }
  if (o.covers !== undefined && !(Array.isArray(o.covers) && o.covers.length <= MAX_COVERS && o.covers.every((c) => typeof c === 'string' && c.length > 0 && c.length <= 200)))
    bad('covers', `must be a list of node ids (at most ${MAX_COVERS}, each 1 to 200 characters)`);
  return out;
}

/** A checked copy of a tile manifest; throws a TypeError listing every problem. */
export function readTileManifest(m: unknown): TileManifest {
  const issues = checkTileManifest(m);
  if (issues.length) throw new TypeError(`tile manifest: ${issues.map((i) => (i.path ? `${i.path}: ${i.message}` : i.message)).join('; ')}`);
  return structuredClone(m) as TileManifest;
}

/** The manifest's limits with overrides; checks them (RangeError). */
export function tileLimits(m: Pick<TileManifest, 'enter' | 'exit' | 'maxTiles'> = {}, over: Partial<TileLimits> = {}): TileLimits {
  const enter = over.enter ?? m.enter ?? 60;
  const exit = over.exit ?? m.exit ?? enter * 1.25;
  const maxTiles = over.maxTiles ?? m.maxTiles ?? 16;
  if (!(num(enter) && enter > 0)) throw new RangeError(`tiles: enter must be a number > 0, got ${String(enter)}`);
  if (!(num(exit) && exit >= enter)) throw new RangeError(`tiles: exit must be a number >= enter (${enter}), got ${String(exit)}`);
  if (!(Number.isInteger(maxTiles) && maxTiles >= 1 && maxTiles <= 10000)) throw new RangeError(`tiles: maxTiles must be a whole number from 1 to 10000, got ${String(maxTiles)}`);
  return { enter, exit, maxTiles };
}

/** Distance in metres from a point to a box (0 inside it). */
export function distanceToBox(p: { x: number; y: number; z: number }, b: TileBounds): number {
  const dx = Math.max(b.min[0] - p.x, 0, p.x - b.max[0]);
  const dy = Math.max(b.min[1] - p.y, 0, p.y - b.max[1]);
  const dz = Math.max(b.min[2] - p.z, 0, p.z - b.max[2]);
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

/** The box around every tile, or null for none. */
export function tilesBounds(tiles: readonly { bounds: TileBounds }[]): TileBounds | null {
  if (!tiles.length) return null;
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (const t of tiles)
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k]!, t.bounds.min[k]!);
      max[k] = Math.max(max[k]!, t.bounds.max[k]!);
    }
  return { min, max };
}

/** Which tiles to hold for a camera position, and what changes. */
export interface TileSelection {
  /** Tiles to hold, nearest first (at most `maxTiles`). */
  wanted: string[];
  /** Of those, the ones not held yet: load them. */
  load: string[];
  /** Held tiles no longer wanted: unload them. */
  unload: string[];
}

/**
 * Which tiles to hold with the camera at `eye`, given those `held` now (loaded or loading).
 * A tile comes in within `enter` metres of its box and, once held, goes only beyond `exit`
 * (the gap between them stops tiles flickering in and out at one distance). At most
 * `maxTiles` are held: the nearest (ties in manifest order). Deterministic.
 */
export function selectTiles(tiles: readonly TileEntry[], eye: { x: number; y: number; z: number }, held: ReadonlySet<string>, limits: TileLimits): TileSelection {
  const near: { id: string; d: number; i: number }[] = [];
  tiles.forEach((t, i) => {
    const d = distanceToBox(eye, t.bounds);
    if (d <= (held.has(t.id) ? limits.exit : limits.enter)) near.push({ id: t.id, d, i });
  });
  near.sort((a, b) => a.d - b.d || a.i - b.i);
  const wanted = near.slice(0, limits.maxTiles).map((n) => n.id);
  const want = new Set(wanted);
  return { wanted, load: wanted.filter((id) => !held.has(id)), unload: [...held].filter((id) => !want.has(id)) };
}

/** Whether the far model shows at `distance` metres from the plant, given whether it showed before (hysteresis between `near` and `far.distance`). */
export function farShown(distance: number, before: boolean, far: { distance: number; near?: number }): boolean {
  const near = far.near ?? far.distance * 0.85;
  return before ? distance > near : distance > far.distance;
}
