// Reading an OpenUSD layout (USDA text, or a USDZ package with a USDA root
// layer) into a layout skeleton beside a Layout: the scenario nodes the stage
// carries (prims tagged with openflow3d metadata, as exportAnimatedUSD writes
// them), the static meshes as a 3D backdrop, and walls, columns and racks as
// plan obstacles. Composition is the part a layout needs: sublayers,
// references, payloads, inherits, specializes and variant selections, followed
// only inside the file or package the caller passed (and the extra layers the
// caller passes by name). No dependency, no file or network access.
import { assertKnownKeys } from '../../core/keys.js';
import { placeNode } from '../../compose/transform.js';
import type { BuildingObstacle, BuildingPlan } from '../../ifc/read.js';
import type { IfcBackdrop, IfcBackdropMesh } from '../../ifc/backdrop.js';
import { convexHull, mm, polygonArea, type Pt } from '../../ifc/outline.js';
import { buildPath } from '../../scenario/build-path.js';
import type { Layout } from '../../scenario/layout.js';
import type { NodeSpec, PathSpec, ScenarioSpec } from '../../scenario/spec.js';
import { validateScenario } from '../../scenario/validate.js';
import type { OperationsSpec } from '../../operations/spec.js';
import { validateOperations } from '../../operations/validate.js';
import { nodeAnchor } from '../tags.js';
import { readPackage, safeName, type PackageFile } from './unzip.js';
import { parseUsda, UNSAFE_KEYS, UsdAsset, UsdaSyntaxError, UsdPathValue, UsdWord, type UsdaLayer, type UsdaPrimSpec, type UsdaProperty, type UsdMeta, type UsdValue } from './usda.js';

/** What a backdrop mesh is, guessed from its prim's name and its parents' (`wall`, `column`, `rack` …): the same kinds, colours and budget rules as the IFC backdrop. */
export type UsdBackdropKind = IfcBackdropMesh['kind'];

/** The static meshes of the stage in 3D: the same shape as `importIfc`'s backdrop, so `backdropGlb` and `backdropObject` from `openflow3d/ifc` draw it. Metres, y up (as in a FlowView). */
export type UsdBackdrop = IfcBackdrop;

/** Something read with its prim path: a problem with the stage, or with what it holds. */
export interface UsdProblem {
  /** The prim's path (`/World/Layout/belt`), or `/` for the stage itself, or `scenario:<path>` for the rebuilt scenario (`operations:<path>` for its operations file). */
  path: string;
  message: string;
  /** `error`: something was left out or could not be read; `warning`: read, with a guess. */
  severity: 'error' | 'warning';
}

/** A composition arc (reference, payload, sublayer, inherit, specialize) and whether it was followed. */
export interface UsdReference {
  /** The prim that holds it (`/` for a sublayer). */
  prim: string;
  kind: 'reference' | 'payload' | 'subLayer' | 'inherit' | 'specialize';
  /** The asset path (`@parts.usda@`), when it names another layer. */
  asset?: string;
  /** The prim path it targets, when it names one. */
  target?: string;
  followed: boolean;
  /** Why it was not followed. */
  why?: string;
}

/** A scenario node found in the stage: a prim tagged `openflow3d:node`. */
export interface UsdNode {
  id: string;
  /** The node's type (`track`, `station` …), from `openflow3d:type`, when the stage says. */
  type?: string;
  /** Every prim that carries this id (a node with moving parts has one under Layout and one under Equipment). */
  prims: string[];
  /** Where it stands in the scenario's world (x, y up, z; metres): the spec's position (or home, path start or first waypoint), moved with its prim; else its `openflow3d:position`, moved with its prim; else the bottom centre of its geometry. */
  position?: [number, number, number];
  /** `position` in plan coordinates, [x, y] = [x, −z] (as a Layout). */
  plan?: [number, number];
  /** Where `position` came from: the node's spec carried in the stage, its `openflow3d:position` tag, its geometry, or nowhere. */
  from: 'spec' | 'position' | 'geometry' | 'none';
}

/** The plan read from the stage: a `Layout` (conveyors and stations from the scenario nodes it carries) with the building and the nodes beside it. */
export interface UsdLayout extends Layout {
  /** Walls, columns, racks and stairs among the static meshes as plan obstacles (outlines are their footprints' convex hulls), in the shape `importIfc` gives; doors, zones and storeys are not read from USD. */
  building: BuildingPlan;
  nodes: UsdNode[];
}

export interface UsdStageInfo {
  format: 'usda' | 'usdz';
  /** The version after `#usda`. */
  version: string;
  upAxis: 'Y' | 'Z';
  /** As authored, or USD's fallback 0.01 (centimetres) when the stage does not say. */
  metersPerUnit: number;
  defaultPrim?: string;
  /** `customLayerData.generator`, when given. */
  generator?: string;
  /** The layers read: the root layer first. */
  layers: string[];
}

/** What `importUsd` gives. */
export interface UsdImport {
  layout: UsdLayout;
  /** The scenario, when the stage carries one (exported with `exportAnimatedUSD(…, { scenario: true })`): every node's spec, moved with its prim. Check `problems` for its validation issues. */
  scenario?: ScenarioSpec;
  /**
   * The operations file the stage carries beside its scenario (exported from an `operationsTimeline` with
   * `scenario: true`), checked against the scenario: its problems are in `problems` with paths `operations:<path>`.
   */
  operations?: OperationsSpec;
  /** The static meshes (unless `backdrop: false`). */
  backdrop?: UsdBackdrop;
  stage: UsdStageInfo;
  references: UsdReference[];
  problems: UsdProblem[];
  counts: {
    /** Composed prims visited. */
    prims: number;
    /** Meshes in the backdrop (copies of a shape counted), and triangles drawn. */
    meshes: number;
    triangles: number;
    /** Loads (prims tagged `openflow3d:id`) left out. */
    loads: number;
    /** Animated meshes (time samples on their points, transform or visibility) left out of the backdrop. */
    animated: number;
  };
}

export type UsdSource = string | Uint8Array | ArrayBuffer;

export interface UsdImportOptions {
  /** Build the backdrop. Default true. */
  backdrop?: boolean;
  /** Most triangles in the backdrop, each copy of a shape counted; meshes past it are left out with a problem. Default 1000000. */
  maxTriangles?: number;
  /** Keep a shape referenced many times as one mesh placed many times. Default true. */
  instancing?: boolean;
  /**
   * Other layers that references, payloads and sublayers may name, by asset path as written
   * (`'parts.usda'`, `'./parts.usda'`): USDA text or bytes. Nothing else is opened: a layer that is
   * neither here nor in the USDZ package is reported and not followed.
   */
  layers?: Record<string, string | Uint8Array>;
  /** Refuse a file (or a layer) larger than this, bytes. Default 256 MiB. */
  maxBytes?: number;
  /** Most nesting of prims, values and composition arcs. Default 64. */
  maxDepth?: number;
  /** Most prims, both as written and after composition. Default 500000. */
  maxPrims?: number;
  /** Most layers read (the root, sublayers and referenced layers). Default 64. */
  maxLayers?: number;
  /** Told about each problem as it is found (also in `problems`). */
  onWarning?: (message: string) => void;
  /**
   * Put static meshes of no known kind (kind `other`: a machine, a mezzanine, anything not named
   * as a wall, column, rack or stair) on the plan as obstacles of kind `other`, like `importIfc`
   * does. Default false: they stay in the backdrop only, and a warning says how many there are.
   * Meshes of scenario nodes are never obstacles.
   */
  otherObstacles?: boolean;
}

/** The default limits. */
export const USD_IMPORT_LIMITS = { maxBytes: 256 * 1024 * 1024, maxDepth: 64, maxPrims: 500_000, maxLayers: 64, maxTriangles: 1_000_000, maxFiles: 10_000 } as const;

/** Why a file could not be read at all. */
export class UsdImportError extends Error {
  constructor(
    message: string,
    /** `format`: not USD; `usdc`: binary crate, convert it first; `version`: a USDA version that is not 1.x; `syntax`; `limit`; `package`: a damaged USDZ. */
    readonly code: 'format' | 'usdc' | 'version' | 'syntax' | 'limit' | 'package',
  ) {
    super(message);
    this.name = 'UsdImportError';
  }
}

const OPTION_KEYS = ['backdrop', 'maxTriangles', 'instancing', 'layers', 'maxBytes', 'maxDepth', 'maxPrims', 'maxLayers', 'onWarning', 'otherObstacles'];
const USDC_HELP =
  'it is a binary USD file (USDC crate), which is not read. Convert it to text with usdcat from the OpenUSD tools: `usdcat in.usdc -o out.usda` (for a .usdz with a binary layer: `usdcat --flatten in.usdz -o out.usda`), then import the .usda';
const GENERATOR = 'openflow3d animated export';

// ---------------------------------------------------------------- matrices
// Column-major 4 × 4, as three.js stores them: m[col * 4 + row].
type M4 = Float64Array;
const ident = (): M4 => {
  const m = new Float64Array(16);
  m[0] = m[5] = m[10] = m[15] = 1;
  return m;
};
function mul(a: M4, b: M4): M4 {
  const o = new Float64Array(16);
  for (let c = 0; c < 4; c++)
    for (let r = 0; r < 4; r++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += a[k * 4 + r]! * b[c * 4 + k]!;
      o[c * 4 + r] = s;
    }
  return o;
}
const translate = (x: number, y: number, z: number): M4 => {
  const m = ident();
  m[12] = x;
  m[13] = y;
  m[14] = z;
  return m;
};
const scaling = (x: number, y: number, z: number): M4 => {
  const m = ident();
  m[0] = x;
  m[5] = y;
  m[10] = z;
  return m;
};
function rot(axis: 'X' | 'Y' | 'Z', deg: number): M4 {
  const r = (deg * Math.PI) / 180;
  const c = Math.cos(r);
  const s = Math.sin(r);
  const m = ident();
  if (axis === 'X') {
    m[5] = c;
    m[6] = s;
    m[9] = -s;
    m[10] = c;
  } else if (axis === 'Y') {
    m[0] = c;
    m[2] = -s;
    m[8] = s;
    m[10] = c;
  } else {
    m[0] = c;
    m[1] = s;
    m[4] = -s;
    m[5] = c;
  }
  return m;
}
/** A rotation from a quaternion written as USD writes it: (real, i, j, k). */
function quat(w: number, x: number, y: number, z: number): M4 {
  const n = Math.hypot(w, x, y, z) || 1;
  w /= n;
  x /= n;
  y /= n;
  z /= n;
  const m = ident();
  m[0] = 1 - 2 * (y * y + z * z);
  m[1] = 2 * (x * y + w * z);
  m[2] = 2 * (x * z - w * y);
  m[4] = 2 * (x * y - w * z);
  m[5] = 1 - 2 * (x * x + z * z);
  m[6] = 2 * (y * z + w * x);
  m[8] = 2 * (x * z + w * y);
  m[9] = 2 * (y * z - w * x);
  m[10] = 1 - 2 * (x * x + y * y);
  return m;
}
function invert(m: M4): M4 | null {
  const [a00, a01, a02, a03, a10, a11, a12, a13, a20, a21, a22, a23, a30, a31, a32, a33] = m as unknown as number[];
  const b00 = a00! * a11! - a01! * a10!;
  const b01 = a00! * a12! - a02! * a10!;
  const b02 = a00! * a13! - a03! * a10!;
  const b03 = a01! * a12! - a02! * a11!;
  const b04 = a01! * a13! - a03! * a11!;
  const b05 = a02! * a13! - a03! * a12!;
  const b06 = a20! * a31! - a21! * a30!;
  const b07 = a20! * a32! - a22! * a30!;
  const b08 = a20! * a33! - a23! * a30!;
  const b09 = a21! * a32! - a22! * a31!;
  const b10 = a21! * a33! - a23! * a31!;
  const b11 = a22! * a33! - a23! * a32!;
  const det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (!det || !Number.isFinite(det)) return null;
  const d = 1 / det;
  return Float64Array.from([
    (a11! * b11 - a12! * b10 + a13! * b09) * d,
    (a02! * b10 - a01! * b11 - a03! * b09) * d,
    (a31! * b05 - a32! * b04 + a33! * b03) * d,
    (a22! * b04 - a21! * b05 - a23! * b03) * d,
    (a12! * b08 - a10! * b11 - a13! * b07) * d,
    (a00! * b11 - a02! * b08 + a03! * b07) * d,
    (a32! * b02 - a30! * b05 - a33! * b01) * d,
    (a20! * b05 - a22! * b02 + a23! * b01) * d,
    (a10! * b10 - a11! * b08 + a13! * b06) * d,
    (a01! * b08 - a00! * b10 - a03! * b06) * d,
    (a30! * b04 - a31! * b02 + a33! * b00) * d,
    (a21! * b02 - a20! * b04 - a23! * b00) * d,
    (a11! * b07 - a10! * b09 - a12! * b06) * d,
    (a00! * b09 - a01! * b07 + a02! * b06) * d,
    (a31! * b01 - a30! * b03 - a32! * b00) * d,
    (a20! * b03 - a21! * b01 + a22! * b00) * d,
  ]);
}
const apply = (m: M4, x: number, y: number, z: number): [number, number, number] => [
  m[0]! * x + m[4]! * y + m[8]! * z + m[12]!,
  m[1]! * x + m[5]! * y + m[9]! * z + m[13]!,
  m[2]! * x + m[6]! * y + m[10]! * z + m[14]!,
];

// ---------------------------------------------------------------- values
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
/** A tuple of n finite numbers, or null. */
function tuple(v: UsdValue | undefined, n: number): number[] | null {
  return Array.isArray(v) && v.length === n && v.every(isNum) ? (v as number[]) : null;
}
const token = (v: UsdValue | undefined): string | undefined => (typeof v === 'string' ? v : v instanceof UsdWord ? v.word : undefined);

// ---------------------------------------------------------------- layers and composition
interface Layer {
  name: string;
  parsed: UsdaLayer;
  /** Every prim spec by path (variants not included: they are reached through their prim). */
  index: Map<string, UsdaPrimSpec>;
  /** This layer and its sublayers, strongest first: where its internal references resolve. */
  stack: Layer[];
}
interface Spec {
  prim: UsdaPrimSpec;
  layer: Layer;
}
interface CPrim {
  path: string;
  name: string;
  type: string;
  specifier: 'def' | 'over' | 'class';
  specs: Spec[];
  children: CPrim[];
}

/** An attribute's value as composed: the strongest opinion. `animated` when it has more than one distinct time sample. */
interface Attr {
  value: UsdValue | undefined;
  animated: boolean;
  prop: UsdaProperty;
}

function indexLayer(prims: UsdaPrimSpec[], out: Map<string, UsdaPrimSpec>): void {
  for (const p of prims) {
    if (!out.has(p.path)) out.set(p.path, p);
    indexLayer(p.children, out);
  }
}

/**
 * Read an OpenUSD layout: a USDA text layer, or a USDZ package whose root
 * layer is USDA. Gives a `Layout` skeleton (conveyors and stations from the
 * scenario nodes the stage carries) with plan obstacles and the nodes beside
 * it, the scenario itself when the stage carries one, the static meshes as a
 * backdrop, and every problem with its prim path. Binary layers (USDC) are
 * refused with the command that converts them.
 *
 * ```ts
 * const r = importUsd(readFileSync('hall.usda', 'utf8'));
 * r.layout.nodes;      // scenario nodes found by their openflow3d:node tag
 * r.problems;          // { path: '/World/…', message, severity }
 * ```
 */
export function importUsd(source: UsdSource, opts: UsdImportOptions = {}): UsdImport {
  checkOptions(opts);
  const limits = {
    maxBytes: opts.maxBytes ?? USD_IMPORT_LIMITS.maxBytes,
    maxDepth: opts.maxDepth ?? USD_IMPORT_LIMITS.maxDepth,
    maxPrims: opts.maxPrims ?? USD_IMPORT_LIMITS.maxPrims,
    maxLayers: opts.maxLayers ?? USD_IMPORT_LIMITS.maxLayers,
    maxTriangles: opts.maxTriangles ?? USD_IMPORT_LIMITS.maxTriangles,
  };
  const problems: UsdProblem[] = [];
  const problem = (path: string, message: string, severity: UsdProblem['severity'] = 'warning') => {
    problems.push({ path, message, severity });
    opts.onWarning?.(`${path}: ${message}`);
  };
  const references: UsdReference[] = [];

  // ---- the bytes: USDA text, a USDZ package, or a refusal
  let bytes: Uint8Array | null = null;
  let text: string | null = null;
  if (typeof source === 'string') text = source;
  else if (source instanceof Uint8Array) bytes = source;
  else if (source instanceof ArrayBuffer) bytes = new Uint8Array(source);
  else throw new TypeError('importUsd: give the file as text, a Uint8Array or an ArrayBuffer');
  const size = bytes ? bytes.byteLength : text!.length;
  if (size > limits.maxBytes) throw new UsdImportError(`importUsd: the file is ${mib(size)}, larger than maxBytes (${mib(limits.maxBytes)})`, 'limit');
  let format: 'usda' | 'usdz' = 'usda';
  let pkg: PackageFile[] | null = null;
  let rootName = 'root.usda';
  if (bytes) {
    if (startsWith(bytes, 'PXR-USDC')) throw new UsdImportError(`importUsd: ${USDC_HELP}`, 'usdc');
    if (bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 3 && bytes[3] === 4) {
      format = 'usdz';
      try {
        pkg = readPackage(bytes, USD_IMPORT_LIMITS.maxFiles);
      } catch (e) {
        throw new UsdImportError(`importUsd: ${(e as Error).message}`, 'package');
      }
      const first = pkg[0];
      if (!first) throw new UsdImportError('importUsd: the USDZ package is empty', 'package');
      rootName = first.name;
      if (first.unreadable) throw new UsdImportError(`importUsd: the package's root layer ${first.name} is ${first.unreadable}`, 'package');
      if (/\.usdc$/i.test(first.name) || startsWith(first.data!, 'PXR-USDC')) throw new UsdImportError(`importUsd: the package's root layer ${first.name}: ${USDC_HELP}`, 'usdc');
      if (!/\.usda?$/i.test(first.name)) throw new UsdImportError(`importUsd: the package's first file, ${first.name}, is not a USD layer (a USDZ package starts with its root layer)`, 'package');
      text = decode(first.data!);
    } else text = decode(bytes);
  }
  let t = text!;
  if (t.charCodeAt(0) === 0xfeff) t = t.slice(1);
  if (!t.startsWith('#usda')) {
    const s = t.trimStart();
    if (!s.length) throw new UsdImportError('importUsd: the file is empty', 'format');
    if (s.startsWith('ISO-10303-21;')) throw new UsdImportError('importUsd: this is an IFC (STEP) file: read it with importIfc from openflow3d/ifc', 'format');
    throw new UsdImportError('importUsd: not a USDA layer (a USDA file starts with "#usda 1.0"; a USDZ package is a zip; a USDC file starts with "PXR-USDC")', 'format');
  }

  // ---- layers
  let primsWritten = 0;
  const layers = new Map<string, Layer>();
  const parse = (name: string, src: string): Layer => {
    let parsed: UsdaLayer;
    try {
      parsed = parseUsda(src, { maxDepth: limits.maxDepth, maxPrims: limits.maxPrims - primsWritten, maxValues: Math.max(1, Math.floor(limits.maxBytes / 2)) });
    } catch (e) {
      if (e instanceof UsdaSyntaxError) {
        const limit = /\((maxDepth|maxPrims|maxValues)\)$/.test(e.message);
        throw new UsdImportError(`importUsd: ${name}: ${e.message}`, limit ? 'limit' : 'syntax');
      }
      throw e;
    }
    const major = Number(parsed.version.split('.')[0]);
    if (major !== 1) throw new UsdImportError(`importUsd: ${name} is USDA version ${parsed.version}; version 1.x is read`, 'version');
    primsWritten += parsed.primCount;
    const index = new Map<string, UsdaPrimSpec>();
    indexLayer(parsed.prims, index);
    const layer: Layer = { name, parsed, index, stack: [] };
    layers.set(name, layer);
    return layer;
  };

  /** The text of another layer named from `from`: inside the package, or one the caller passed. Null (with why) when it is not followed. */
  const resolve = (asset: string, from: Layer): { name: string; text: string } | { why: string } => {
    if (/^[a-z][a-z0-9+.-]*:/i.test(asset) && !/^[A-Za-z]:[\\/]/.test(asset)) return { why: 'a URL or resolver path; nothing is fetched' };
    if (asset.startsWith('/') || /^[A-Za-z]:/.test(asset) || asset.includes('\\')) {
      if (opts.layers && Object.hasOwn(opts.layers, asset)) return fromCaller(asset);
      return { why: 'an absolute path outside the file; pass it in layers to read it' };
    }
    const dir = from.name.includes('/') ? from.name.slice(0, from.name.lastIndexOf('/') + 1) : '';
    const joined = normalise(from === root || !pkg ? asset : dir + asset);
    if (pkg && joined) {
      const f = pkg.find((x) => x.name === joined);
      if (f) {
        if (f.unreadable) return { why: `${f.name} in the package is ${f.unreadable}` };
        if (/\.usdc$/i.test(f.name) || startsWith(f.data!, 'PXR-USDC')) return { why: `${f.name} is a binary layer (USDC); convert the package with usdcat --flatten` };
        if (!/\.usda?$/i.test(f.name)) return { why: `${f.name} is not a USD layer` };
        return { name: f.name, text: decode(f.data!) };
      }
    }
    if (opts.layers) {
      for (const k of [asset, joined ?? '']) if (k && Object.hasOwn(opts.layers, k)) return fromCaller(k);
    }
    return { why: pkg ? 'not in the package or in layers' : 'not passed in layers; no other file is opened' };
  };
  const fromCaller = (k: string): { name: string; text: string } | { why: string } => {
    const v = opts.layers![k]!;
    const n = typeof v === 'string' ? v.length : v.byteLength;
    if (n > limits.maxBytes) return { why: `larger than maxBytes (${mib(limits.maxBytes)})` };
    if (typeof v !== 'string' && startsWith(v, 'PXR-USDC')) return { why: 'a binary layer (USDC); convert it with usdcat' };
    return { name: `layers:${k}`, text: typeof v === 'string' ? v : decode(v) };
  };
  /** A layer by asset path, read once; null when not followed (the reason recorded). */
  const open = (asset: string, from: Layer, rec: UsdReference): Layer | null => {
    const r = resolve(asset, from);
    if ('why' in r) {
      rec.why = r.why;
      return null;
    }
    const known = layers.get(r.name);
    if (known) return known;
    if (layers.size >= limits.maxLayers) {
      rec.why = `more than ${limits.maxLayers} layers (maxLayers)`;
      return null;
    }
    const l = parse(r.name, r.text);
    l.stack = stackOf(l, 0, new Set([r.name]));
    return l;
  };
  const stackOf = (l: Layer, depth: number, seen: Set<string>): Layer[] => {
    const out = [l];
    const subs = l.parsed.meta.values.get('subLayers');
    if (subs === undefined) return out;
    const list = Array.isArray(subs) ? subs : [subs];
    for (const s of list) {
      if (!(s instanceof UsdAsset)) continue;
      const rec: UsdReference = { prim: '/', kind: 'subLayer', asset: s.asset, followed: false };
      references.push(rec);
      if (depth >= limits.maxDepth) {
        rec.why = `sublayers nested more than ${limits.maxDepth} deep`;
        continue;
      }
      const sub = open(s.asset, l, rec);
      if (!sub) continue;
      if (seen.has(sub.name)) {
        rec.why = 'a cycle of sublayers';
        continue;
      }
      rec.followed = true;
      out.push(...stackOf(sub, depth + 1, new Set([...seen, sub.name])));
    }
    return out;
  };

  const root = parse(rootName, t);
  root.stack = stackOf(root, 0, new Set([root.name]));
  for (const r of references) if (!r.followed) problem('/', `sublayer @${r.asset}@ not read: ${r.why}`);

  // ---- stage metadata (the root layer's)
  const lm = root.parsed.meta.values;
  const up = token(lm.get('upAxis'));
  let upAxis: 'Y' | 'Z' = 'Y';
  if (up === 'Z') upAxis = 'Z';
  else if (up !== undefined && up !== 'Y') problem('/', `upAxis "${up}" is not Y or Z; read as Y`);
  let metersPerUnit = 0.01;
  const mpu = lm.get('metersPerUnit');
  if (mpu === undefined) problem('/', "the stage doesn't set metersPerUnit: read in centimetres, USD's default (0.01 m); set metersPerUnit = 1 for metres");
  else if (isNum(mpu) && mpu > 0) metersPerUnit = mpu;
  else problem('/', `metersPerUnit must be a number > 0, not ${String(mpu)}; read in centimetres`, 'error');
  const defaultPrim = token(lm.get('defaultPrim'));
  const cld = lm.get('customLayerData');
  const generator = cld instanceof Map ? token(cld.get('generator')) : undefined;
  // Stage units and axes to a FlowView's world: metres, y up. Z-up: (x, y, z) → (x, z, −y), so the plan stays the plan.
  let stageToWorld = scaling(metersPerUnit, metersPerUnit, metersPerUnit);
  if (upAxis === 'Z') stageToWorld = mul(stageToWorld, rot('X', -90));

  // ---- composition
  let composed = 0;
  /** The specs at `path` in a layer stack, strongest first. */
  const specsAt = (stack: Layer[], path: string): Spec[] => {
    const out: Spec[] = [];
    for (const l of stack) {
      const p = l.index.get(path);
      if (p) out.push({ prim: p, layer: l });
    }
    return out;
  };
  const defaultPrimOf = (l: Layer): string | undefined => {
    const d = token(l.parsed.meta.values.get('defaultPrim'));
    return d ? `/${d}` : l.parsed.prims.find((p) => p.specifier === 'def')?.path;
  };
  const arcTargets = (s: Spec, key: string, kind: UsdReference['kind'], primPath: string, depth: number, chain: Set<string>): Spec[] => {
    const v = s.prim.meta.values.get(key);
    if (v === undefined || v === null) return [];
    const op = s.prim.meta.ops.get(key);
    const list = Array.isArray(v) ? v : [v];
    if (op === 'delete' || op === 'reorder') {
      if (list.length) problem(primPath, `"${op} ${key}" is not applied`);
      return [];
    }
    const out: Spec[] = [];
    for (const item of list) {
      let target: string | undefined;
      let layer: Layer | null = s.layer;
      const rec: UsdReference = { prim: primPath, kind, followed: false };
      if (item instanceof UsdPathValue) {
        target = item.path;
        rec.target = target;
      } else if (item instanceof UsdAsset) {
        rec.asset = item.asset;
        if (item.prim) rec.target = item.prim;
        if (item.asset === '') layer = s.layer;
        else layer = open(item.asset, s.layer, rec);
        if (layer) target = item.prim ?? defaultPrimOf(layer);
      } else {
        rec.why = `not a path or asset (${typeof item})`;
      }
      references.push(rec);
      if (!layer || target === undefined) {
        if (!rec.why) rec.why = 'the layer has no default prim; name the prim in the reference';
        problem(primPath, `${kind} ${rec.asset !== undefined ? `@${rec.asset}@` : ''}${rec.target ? `<${rec.target}>` : ''} not followed: ${rec.why}`);
        continue;
      }
      if (!target.startsWith('/') || target.includes('.')) {
        rec.why = 'only absolute prim paths are followed';
        problem(primPath, `${kind} <${target}> not followed: ${rec.why}`);
        continue;
      }
      const key2 = `${layer.name}\u0000${target}`;
      if (chain.has(key2)) {
        rec.why = 'a cycle of composition arcs';
        problem(primPath, `${kind} <${target}> not followed: ${rec.why}`, 'error');
        continue;
      }
      if (depth >= limits.maxDepth) {
        rec.why = `composition arcs nested more than ${limits.maxDepth} deep (maxDepth)`;
        problem(primPath, `${kind} <${target}> not followed: ${rec.why}`, 'error');
        continue;
      }
      const found = specsAt(layer.stack, target);
      if (!found.length) {
        rec.why = `no prim ${target} in ${layer.name}`;
        problem(primPath, `${kind} <${target}> not followed: ${rec.why}`, 'error');
        continue;
      }
      rec.followed = true;
      const next = new Set(chain).add(key2);
      out.push(...expand(found, primPath, depth + 1, next));
    }
    return out;
  };
  /** The specs with every arc's targets after them, in USD's strength order (local, inherits, variants, references, payloads, specializes). */
  const expand = (local: Spec[], primPath: string, depth: number, chain: Set<string>): Spec[] => {
    const out = [...local];
    for (const s of local) out.push(...arcTargets(s, 'inherits', 'inherit', primPath, depth, chain));
    // Variant selections: the strongest opinion for each set.
    const chosen = new Map<string, string>();
    for (const s of local) {
      const v = s.prim.meta.values.get('variants');
      if (v instanceof Map) for (const [k, x] of v) if (!chosen.has(k) && typeof x === 'string') chosen.set(k, x);
    }
    for (const s of local)
      for (const vs of s.prim.variantSets) {
        const pick = chosen.get(vs.name);
        const body = pick !== undefined ? vs.variants.get(pick) : undefined;
        if (body) out.push(...expand([{ prim: body, layer: s.layer }], primPath, depth + 1, chain));
        else if (pick !== undefined) problem(primPath, `variant set "${vs.name}" has no variant "${pick}"`);
      }
    for (const s of local) out.push(...arcTargets(s, 'references', 'reference', primPath, depth, chain));
    for (const s of local) out.push(...arcTargets(s, 'payload', 'payload', primPath, depth, chain));
    for (const s of local) out.push(...arcTargets(s, 'specializes', 'specialize', primPath, depth, chain));
    return out;
  };
  const compose = (path: string, local: Spec[], depth: number): CPrim => {
    if (++composed > limits.maxPrims) throw new UsdImportError(`importUsd: more than ${limits.maxPrims} prims after composition (maxPrims) at ${path}`, 'limit');
    if (depth > limits.maxDepth) throw new UsdImportError(`importUsd: prims nested more than ${limits.maxDepth} deep (maxDepth) at ${path}`, 'limit');
    const specs = expand(local, path, 0, new Set(local.map((s) => `${s.layer.name}\u0000${s.prim.path}`)));
    const specifier = specs.some((s) => s.prim.specifier === 'def') ? 'def' : specs.some((s) => s.prim.specifier === 'class') ? 'class' : 'over';
    const type = specs.find((s) => s.prim.type)?.prim.type ?? '';
    const names: string[] = [];
    const byName = new Map<string, Spec[]>();
    for (const s of specs)
      for (const ch of s.prim.children) {
        let l = byName.get(ch.name);
        if (!l) {
          byName.set(ch.name, (l = []));
          names.push(ch.name);
        }
        l.push({ prim: ch, layer: s.layer });
      }
    const name = path.slice(path.lastIndexOf('/') + 1);
    return { path, name, type, specifier, specs, children: names.map((n) => compose(`${path}/${n}`, byName.get(n)!, depth + 1)) };
  };
  const rootNames: string[] = [];
  const rootSpecs = new Map<string, Spec[]>();
  for (const l of root.stack)
    for (const p of l.parsed.prims) {
      let s = rootSpecs.get(p.name);
      if (!s) {
        rootSpecs.set(p.name, (s = []));
        rootNames.push(p.name);
      }
      s.push({ prim: p, layer: l });
    }
  const tops = rootNames.map((n) => compose(`/${n}`, rootSpecs.get(n)!, 1));

  // ---- reading composed prims
  const attr = (c: CPrim, name: string): Attr | undefined => {
    for (const s of c.specs) {
      const p = s.prim.properties.get(name);
      if (!p) continue;
      if (p.samples && p.samples.length) {
        const distinct = new Set(p.samples.map(([, v]) => JSON.stringify(v, replacer)));
        if (distinct.size > 1) return { value: p.samples[0]![1], animated: true, prop: p };
        return { value: p.samples[0]![1], animated: false, prop: p };
      }
      if (p.value !== undefined) return { value: p.value, animated: false, prop: p };
    }
    return undefined;
  };
  const metaOf = (c: CPrim, key: string): UsdValue | undefined => {
    for (const s of c.specs) if (s.prim.meta.values.has(key)) return s.prim.meta.values.get(key);
    return undefined;
  };
  const customData = (c: CPrim, key: string): UsdValue | undefined => {
    for (const s of c.specs) {
      const d = s.prim.meta.values.get('customData');
      if (d instanceof Map && d.has(key)) return d.get(key);
    }
    return undefined;
  };
  const tag = (c: CPrim, key: string): UsdValue | undefined => attr(c, `openflow3d:${key}`)?.value ?? customData(c, `openflow3d:${key}`);

  /** The prim's own transform from its xformOpOrder; `reset` when it starts with !resetXformStack!. */
  const localXform = (c: CPrim): { m: M4 | null; reset: boolean; animated: boolean } => {
    const order = attr(c, 'xformOpOrder');
    if (!order) {
      if (c.specs.some((s) => [...s.prim.properties.keys()].some((k) => k.startsWith('xformOp:')))) problem(c.path, 'has xformOp attributes but no xformOpOrder, so (as in USD) they are not applied');
      return { m: null, reset: false, animated: false };
    }
    const list = Array.isArray(order.value) ? order.value.map(token) : [];
    let m = ident();
    let reset = false;
    let animated = order.animated;
    list.forEach((raw, i) => {
      if (raw === undefined) return;
      if (raw === '!resetXformStack!') {
        if (i === 0) reset = true;
        else problem(c.path, '!resetXformStack! must come first in xformOpOrder; ignored');
        return;
      }
      const inv = raw.startsWith('!invert!');
      const name = inv ? raw.slice('!invert!'.length) : raw;
      const a = attr(c, name);
      if (!a || a.value === undefined || a.value === null) {
        problem(c.path, `xformOpOrder names ${name}, which has no value; it is left out`, 'error');
        return;
      }
      if (a.animated) animated = true;
      const opType = /^xformOp:([A-Za-z]+)/.exec(name)?.[1];
      let op: M4 | null = null;
      const v = a.value;
      switch (opType) {
        case 'translate': {
          const p = tuple(v, 3);
          if (p) op = translate(p[0]!, p[1]!, p[2]!);
          break;
        }
        case 'scale': {
          const p = tuple(v, 3);
          if (p) op = scaling(p[0]!, p[1]!, p[2]!);
          break;
        }
        case 'rotateX':
        case 'rotateY':
        case 'rotateZ':
          if (isNum(v)) op = rot(opType.slice(-1) as 'X', v);
          break;
        case 'rotateXYZ':
        case 'rotateXZY':
        case 'rotateYXZ':
        case 'rotateYZX':
        case 'rotateZXY':
        case 'rotateZYX': {
          const p = tuple(v, 3);
          if (p) {
            // rotateABC turns about A first, then B, then C: M = R_C · R_B · R_A.
            const axes = opType.slice(6).split('') as ('X' | 'Y' | 'Z')[];
            const angle = { X: p[0]!, Y: p[1]!, Z: p[2]! };
            op = mul(rot(axes[2]!, angle[axes[2]!]), mul(rot(axes[1]!, angle[axes[1]!]), rot(axes[0]!, angle[axes[0]!])));
          }
          break;
        }
        case 'orient': {
          const q = tuple(v, 4);
          if (q) op = quat(q[0]!, q[1]!, q[2]!, q[3]!);
          break;
        }
        case 'transform': {
          // A matrix4d in USD's row-vector form: its rows, read in order, are this column-major array.
          if (Array.isArray(v) && v.length === 4 && v.every((r) => tuple(r, 4))) op = Float64Array.from((v as number[][]).flat());
          break;
        }
      }
      if (!op) {
        problem(c.path, `${name} (${a.prop.type}) is not an xformOp that is read, or its value has the wrong shape; it is left out`, 'error');
        return;
      }
      if (inv) {
        const iop = invert(op);
        if (!iop) {
          problem(c.path, `!invert!${name} cannot be inverted (a zero scale); left out`, 'error');
          return;
        }
        op = iop;
      }
      // Ops apply in xformOpOrder from the last to the first: local = op0 · op1 · … · opN.
      m = mul(m, op);
    });
    return { m, reset, animated };
  };

  // ---- walking the stage
  interface Shape {
    positions: Float32Array;
    normals: Float32Array;
    indices: Uint32Array;
    triangles: number;
    /** Positions per triangle corner, in the shape's frame, for footprints. */
    corners: Float32Array;
  }
  interface MeshItem {
    path: string;
    kind: UsdBackdropKind;
    color: [number, number, number];
    opacity: number;
    world: M4;
    shape: Shape;
    key: object;
    animated: boolean;
    node: NodeAcc | null;
  }
  interface NodeAcc {
    id: string;
    type?: string;
    prims: string[];
    spec?: Record<string, unknown>;
    specPrim?: string;
    specWorld?: M4;
    worlds: [string, M4][];
    order?: number;
    /** `openflow3d:position`, already in the world. */
    at?: [number, number, number];
    lo: [number, number, number];
    hi: [number, number, number];
  }
  const shapes = new WeakMap<object, Shape>();
  const items: MeshItem[] = [];
  const nodes = new Map<string, NodeAcc>();
  let loads = 0;
  let animatedLeftOut = 0;

  const kindOf = (path: string): UsdBackdropKind => {
    const p = path.toLowerCase();
    const last = p.split('/').reverse();
    for (const seg of last) {
      if (/wall/.test(seg)) return 'wall';
      if (/column|pillar/.test(seg)) return 'column';
      if (/rack|shel(f|v)/.test(seg)) return 'rack';
      if (/door|gate/.test(seg)) return 'door';
      if (/window|glazing/.test(seg)) return 'window';
      if (/roof/.test(seg)) return 'roof';
      if (/slab|floor/.test(seg)) return 'slab';
      if (/beam|girder|truss/.test(seg)) return 'beam';
      if (/stair|ramp/.test(seg)) return 'stair';
    }
    return 'other';
  };

  const meshShape = (c: CPrim): { shape: Shape; key: object; animated: boolean } | null => {
    if (c.type === 'Mesh') {
      const pts = attr(c, 'points');
      const counts = attr(c, 'faceVertexCounts');
      const idx = attr(c, 'faceVertexIndices');
      if (!pts || !counts || !idx) {
        problem(c.path, 'a Mesh without points, faceVertexCounts or faceVertexIndices: left out', 'error');
        return null;
      }
      const animated = pts.animated || counts.animated || idx.animated;
      const known = shapes.get(pts.prop);
      if (known) return { shape: known, key: pts.prop, animated };
      const P = Array.isArray(pts.value) ? pts.value : [];
      const C = Array.isArray(counts.value) ? counts.value : [];
      const I = Array.isArray(idx.value) ? idx.value : [];
      const flat = new Float64Array(P.length * 3);
      for (let i = 0; i < P.length; i++) {
        const p = tuple(P[i], 3);
        if (!p) {
          problem(c.path, `point ${i} is not three finite numbers: mesh left out`, 'error');
          return null;
        }
        flat.set(p, i * 3);
      }
      let sum = 0;
      for (const n of C) {
        if (!(Number.isInteger(n) && (n as number) >= 0)) {
          problem(c.path, 'faceVertexCounts holds something other than whole numbers ≥ 0: mesh left out', 'error');
          return null;
        }
        sum += n as number;
      }
      if (sum !== I.length) {
        problem(c.path, `faceVertexCounts add up to ${sum} but there are ${I.length} faceVertexIndices: mesh left out`, 'error');
        return null;
      }
      for (const v of I)
        if (!(Number.isInteger(v) && (v as number) >= 0 && (v as number) < P.length)) {
          problem(c.path, `faceVertexIndices has ${String(v)}, outside the ${P.length} points: mesh left out`, 'error');
          return null;
        }
      if (attr(c, 'holeIndices')?.value && (attr(c, 'holeIndices')!.value as UsdValue[]).length) problem(c.path, 'holeIndices are not applied: the holes are drawn filled');
      const left = token(attr(c, 'orientation')?.value) === 'leftHanded';
      const tris: number[] = [];
      let o = 0;
      for (const n of C as number[]) {
        for (let k = 1; k + 1 < n; k++) {
          const a = I[o] as number;
          const b = I[o + k] as number;
          const d = I[o + k + 1] as number;
          if (left) tris.push(a, d, b);
          else tris.push(a, b, d);
        }
        o += n;
      }
      const shape = shapeFrom(flat, tris);
      shapes.set(pts.prop, shape);
      return { shape, key: pts.prop, animated };
    }
    if (c.type === 'Cube' || c.type === 'Sphere' || c.type === 'Cylinder' || c.type === 'Cone' || c.type === 'Capsule') {
      const num = (k: string, d: number) => {
        const v = attr(c, k)?.value;
        return isNum(v) ? v : d;
      };
      const axis = token(attr(c, 'axis')?.value) ?? 'Z';
      let half: [number, number, number];
      if (c.type === 'Cube') {
        const s = num('size', 2) / 2;
        half = [s, s, s];
      } else if (c.type === 'Sphere') {
        const r = num('radius', 1);
        half = [r, r, r];
      } else {
        const r = num('radius', c.type === 'Capsule' ? 0.5 : 1);
        const h = num('height', c.type === 'Capsule' ? 1 : 2) / 2 + (c.type === 'Capsule' ? r : 0);
        half = axis === 'X' ? [h, r, r] : axis === 'Y' ? [r, h, r] : [r, r, h];
        problem(c.path, `a ${c.type} is drawn as its bounding box`);
      }
      if (c.type === 'Sphere') problem(c.path, 'a Sphere is drawn as its bounding box');
      const key = c.specs.find((s) => s.prim.type === c.type)!.prim;
      const known = shapes.get(key);
      if (known) return { shape: known, key, animated: false };
      const shape = boxShape(half);
      shapes.set(key, shape);
      return { shape, key, animated: false };
    }
    return null;
  };

  /** Constant primvars are inherited down the namespace: a part's colour may be on its Xform, above the mesh. */
  interface Inherited {
    dc?: Attr;
    op?: Attr;
  }
  const colourOf = (c: CPrim, up: Inherited): { color: [number, number, number]; opacity: number; animated: boolean } => {
    const dc = attr(c, 'primvars:displayColor') ?? up.dc;
    const op = attr(c, 'primvars:displayOpacity') ?? up.op;
    let color: [number, number, number] = [0.76, 0.76, 0.74];
    const v = dc?.value;
    const first = Array.isArray(v) ? (tuple(v, 3) ? v : v[0]) : undefined;
    const t3 = tuple(first as UsdValue, 3);
    if (t3) color = [clamp01(t3[0]!), clamp01(t3[1]!), clamp01(t3[2]!)];
    const ov = op?.value;
    const o = isNum(ov) ? ov : Array.isArray(ov) && isNum(ov[0]) ? (ov[0] as number) : 1;
    return { color, opacity: clamp01(o), animated: !!dc?.animated || !!op?.animated };
  };

  let visited = 0;
  const walk = (c: CPrim, parent: M4, animated: boolean, node: NodeAcc | null, up: Inherited) => {
    visited++;
    if (c.specifier !== 'def') return;
    if (metaOf(c, 'active') === false) return;
    const vis = attr(c, 'visibility');
    if (vis && !vis.animated && token(vis.value) === 'invisible') return;
    if (token(attr(c, 'purpose')?.value) === 'guide') return;
    if (c.type === 'PointInstancer') {
      problem(c.path, 'a PointInstancer is not read: its copies are left out (make them instanceable references, or flatten them in a USD tool)');
      return;
    }
    if (tag(c, 'id') !== undefined && tag(c, 'node') === undefined) {
      loads++;
      return;
    }
    const x = localXform(c);
    const world = x.m ? mul(x.reset ? stageToWorld : parent, x.m) : x.reset ? stageToWorld : parent;
    const anim = animated || x.animated || !!vis?.animated;
    const nodeId = tag(c, 'node');
    let here = node;
    if (nodeId !== undefined) {
      if (typeof nodeId !== 'string' || !nodeId) problem(c.path, 'openflow3d:node must be a non-empty string; the prim is read as plain geometry', 'error');
      else {
        if (node) problem(c.path, `a node prim inside node "${node.id}"'s prim; read as node "${nodeId}"`);
        let acc = nodes.get(nodeId);
        if (!acc) nodes.set(nodeId, (acc = { id: nodeId, prims: [], worlds: [], lo: [Infinity, Infinity, Infinity], hi: [-Infinity, -Infinity, -Infinity] }));
        acc.prims.push(c.path);
        acc.worlds.push([c.path, world]);
        const type = tag(c, 'type');
        if (type !== undefined) {
          if (typeof type !== 'string') problem(c.path, 'openflow3d:type must be a string', 'error');
          else if (acc.type !== undefined && acc.type !== type) problem(c.path, `openflow3d:type "${type}" differs from "${acc.type}" on ${acc.prims[0]}; the first is kept`, 'error');
          else acc.type = type;
        }
        const order = tag(c, 'order');
        if (order !== undefined && acc.order === undefined) {
          if (Number.isInteger(order) && (order as number) >= 0) acc.order = order as number;
          else problem(c.path, 'openflow3d:order must be a whole number ≥ 0', 'error');
        }
        const at = tag(c, 'position');
        if (at !== undefined && acc.at === undefined) {
          const p = tuple(at, 3);
          if (p) acc.at = apply(world, p[0]!, p[1]!, p[2]!).map(mm9) as [number, number, number];
          else problem(c.path, 'openflow3d:position must be three finite numbers', 'error');
        }
        const spec = tag(c, 'spec');
        if (spec !== undefined) {
          if (acc.spec) problem(c.path, `node "${nodeId}" carries openflow3d:spec on more than one prim; the one on ${acc.specPrim} is kept`);
          else {
            const s = nodeSpec(spec, nodeId, c.path, problem);
            if (s) {
              acc.spec = s;
              acc.specPrim = c.path;
              acc.specWorld = world;
              if (acc.type === undefined && typeof s.type === 'string') acc.type = s.type;
            }
          }
        }
        here = acc;
      }
    }
    const m = meshShape(c);
    if (m) {
      const col = colourOf(c, up);
      items.push({ path: c.path, kind: kindOf(c.path), color: col.color, opacity: col.opacity, world, shape: m.shape, key: m.key, animated: anim || m.animated || col.animated, node: here });
    }
    const below: Inherited = { dc: attr(c, 'primvars:displayColor') ?? up.dc, op: attr(c, 'primvars:displayOpacity') ?? up.op };
    for (const ch of c.children) walk(ch, world, anim, here, below);
  };
  for (const top of tops) {
    if (top.specifier === 'class') continue;
    if (top.specifier === 'over') {
      problem(top.path, 'an over with no def anywhere: nothing to draw');
      continue;
    }
    walk(top, stageToWorld, false, null, {});
  }

  // ---- nodes: positions, and the spec moved with its prim
  for (const n of nodes.values()) {
    for (const it of items) if (it.node === n) grow(n, it);
  }
  const usdNodes: UsdNode[] = [];
  const specs: { order: number; seq: number; spec: Record<string, unknown> }[] = [];
  let seq = 0;
  for (const n of nodes.values()) {
    const out: UsdNode = { id: n.id, prims: n.prims, from: 'none' };
    if (n.type !== undefined) out.type = n.type;
    if (n.spec) {
      const w = n.specWorld!;
      for (const [p, m] of n.worlds) if (p !== n.specPrim && !near(m, w)) problem(p, `moved differently from ${n.specPrim}, which carries node "${n.id}"'s spec; the spec follows ${n.specPrim}`);
      if (!near(w, ident())) {
        const pl = placementOf(w);
        if (!pl.rigid) problem(n.specPrim!, `node "${n.id}" is tilted or scaled in the stage; only its move on the floor and its turn about the vertical are applied`);
        placeNode(n.spec, { at: pl.at, rotate: pl.rotate });
      }
      const pos = nodeAnchor(n.spec);
      if (pos) {
        out.position = pos;
        out.plan = [mm9(pos[0]), mm9(-pos[2])];
        out.from = 'spec';
      }
      specs.push({ order: n.order ?? Number.MAX_SAFE_INTEGER, seq: seq++, spec: n.spec });
    } else if (n.at) {
      out.position = n.at;
      out.plan = [n.at[0], mm9(-n.at[2])];
      out.from = 'position';
    } else if (Number.isFinite(n.lo[0])) {
      const p: [number, number, number] = [mm9((n.lo[0] + n.hi[0]) / 2), mm9(n.lo[1]), mm9((n.lo[2] + n.hi[2]) / 2)];
      out.position = p;
      out.plan = [p[0], mm9(-p[2])];
      out.from = 'geometry';
    }
    usdNodes.push(out);
  }

  // ---- the scenario, when the stage carries one
  let scenario: ScenarioSpec | undefined;
  const carried = cld instanceof Map ? cld.get('openflow3dScenario') : undefined;
  if (carried !== undefined) {
    const base = typeof carried === 'string' ? safeJson(carried, '/', 'customLayerData.openflow3dScenario', problem) : null;
    if (typeof carried !== 'string') problem('/', 'customLayerData.openflow3dScenario must be a string of JSON', 'error');
    if (base && (typeof base !== 'object' || Array.isArray(base))) problem('/', 'customLayerData.openflow3dScenario must be a JSON object', 'error');
    else if (base) {
      // A workstation's sides (`<id>.source`, `<id>.order`) are drawn as their own prims but made by the workstation's spec.
      const madeBy = (id: string) => {
        const m = /^(.+)\.(source|order)$/.exec(id);
        return !!m && (nodes.get(m[1]!)?.spec as { type?: unknown } | undefined)?.type === 'workstation';
      };
      const missing = usdNodes.filter((n) => !nodes.get(n.id)!.spec && !madeBy(n.id)).map((n) => n.id);
      if (missing.length) problem('/', `${missing.length} node prim${missing.length === 1 ? '' : 's'} without openflow3d:spec (${missing.slice(0, 5).join(', ')}${missing.length > 5 ? ', …' : ''}): not in the scenario`, 'error');
      specs.sort((a, b) => a.order - b.order || a.seq - b.seq);
      const { nodes: _ignored, ...rest } = base as Record<string, unknown>;
      scenario = { ...rest, nodes: specs.map((s) => s.spec) } as unknown as ScenarioSpec;
      for (const i of validateScenario(scenario)) problem(`scenario:${i.path}`, i.message, 'error');
    }
  }
  let operations: OperationsSpec | undefined;
  const ops = cld instanceof Map ? cld.get('openflow3dOperations') : undefined;
  if (ops !== undefined) {
    const o = typeof ops === 'string' ? safeJson(ops, '/', 'customLayerData.openflow3dOperations', problem) : null;
    if (typeof ops !== 'string') problem('/', 'customLayerData.openflow3dOperations must be a string of JSON', 'error');
    else if (o !== null && (typeof o !== 'object' || Array.isArray(o))) problem('/', 'customLayerData.openflow3dOperations must be a JSON object', 'error');
    else if (o !== null && !scenario) problem('/', 'customLayerData.openflow3dOperations without the scenario it is for (openflow3dScenario): left out', 'warning');
    else if (o !== null) {
      operations = o as OperationsSpec;
      for (const i of validateOperations(o, scenario)) if (!i.path.startsWith('scenario')) problem(`operations:${i.path}`, i.message, 'error');
    }
  }

  // ---- the backdrop: static meshes, not loads, not geometry the scenario redraws
  const keep = items.filter((it) => {
    if (it.node?.spec) return false;
    if (it.animated) {
      animatedLeftOut++;
      return false;
    }
    return true;
  });
  if (animatedLeftOut) problem('/', `${animatedLeftOut} animated mesh${animatedLeftOut === 1 ? '' : 'es'} (time samples on points, transforms or visibility) left out of the backdrop`);
  const backdropWanted = opts.backdrop ?? true;
  let triangles = 0;
  let dropped = 0;
  const instancing = opts.instancing ?? true;
  const kept: MeshItem[] = [];
  for (const it of keep) {
    if (triangles + it.shape.triangles > limits.maxTriangles) {
      dropped++;
      continue;
    }
    triangles += it.shape.triangles;
    kept.push(it);
  }
  if (dropped) problem('/', `${dropped} mesh${dropped === 1 ? '' : 'es'} left out of the backdrop: over maxTriangles (${limits.maxTriangles})`, 'error');
  let backdrop: UsdBackdrop | undefined;
  if (backdropWanted) backdrop = buildBackdrop(kept, instancing, triangles, dropped);

  // ---- the plan: obstacles from walls, columns, racks and stairs (and other shapes, when asked)
  const obstacles: BuildingObstacle[] = [];
  const others = opts.otherObstacles === true;
  let otherShapes = 0;
  const lo2: [number, number] = [Infinity, Infinity];
  const hi2: [number, number] = [-Infinity, -Infinity];
  for (const it of kept) {
    const pts: Pt[] = [];
    let bottom = Infinity;
    let top = -Infinity;
    const c = it.shape.corners;
    for (let i = 0; i < c.length; i += 3) {
      const [x, y, z] = apply(it.world, c[i]!, c[i + 1]!, c[i + 2]!);
      pts.push([x, -z]);
      bottom = Math.min(bottom, y);
      top = Math.max(top, y);
      lo2[0] = Math.min(lo2[0], x);
      lo2[1] = Math.min(lo2[1], -z);
      hi2[0] = Math.max(hi2[0], x);
      hi2[1] = Math.max(hi2[1], -z);
    }
    if (it.kind === 'other' && !it.node) {
      if (!others) {
        otherShapes++;
        continue;
      }
    } else if (!(it.kind === 'wall' || it.kind === 'column' || it.kind === 'rack' || it.kind === 'stair')) continue;
    const hull = convexHull(pts).map(([x, y]) => [mm(x), mm(y)] as [number, number]);
    if (hull.length < 3 || polygonArea(hull) <= 0) continue;
    obstacles.push({ id: it.path, kind: it.kind, name: it.path.slice(it.path.lastIndexOf('/') + 1), outlines: [hull], bottom: mm(bottom), top: mm(top) });
  }
  if (otherShapes) problem('/', `${otherShapes} static mesh${otherShapes === 1 ? '' : 'es'} of no known kind (not named as a wall, column, rack or stair) in the backdrop but not on the plan; set otherObstacles: true to outline ${otherShapes === 1 ? 'it' : 'them'} as obstacles of kind "other"`);
  const building: BuildingPlan = {
    bounds: Number.isFinite(lo2[0]) ? { min: [mm(lo2[0]), mm(lo2[1])], max: [mm(hi2[0]), mm(hi2[1])] } : { min: [0, 0], max: [0, 0] },
    storeys: [],
    obstacles,
    doors: [],
    zones: [],
  };

  // ---- the Layout: conveyors and stations from the scenario's nodes
  const conveyors: Layout['conveyors'] = [];
  const stations: Layout['stations'] = [];
  for (const s of specs) {
    const n = s.spec as unknown as NodeSpec;
    if (n.type === 'track') {
      try {
        const pts = buildPath(n.path as PathSpec).points.map((p) => [mm9(p.x), mm9(-p.z)] as [number, number]);
        conveyors.push({ id: n.id, points: pts, ...(isNum(n.speed) ? { speed: n.speed } : {}) });
      } catch (e) {
        problem(nodes.get(n.id)?.specPrim ?? '/', `node "${n.id}": its path can't be drawn (${(e as Error).message})`, 'error');
      }
    } else if (n.type === 'station' && Array.isArray(n.position)) {
      stations.push({ id: n.id, at: [mm9(n.position[0]), mm9(-n.position[2])], ...(isNum(n.yaw) ? { yaw: n.yaw } : {}), ...(isNum(n.processTime) ? { processTime: n.processTime } : {}) });
    }
  }

  return {
    layout: { conveyors, stations, building, nodes: usdNodes },
    ...(scenario ? { scenario } : {}),
    ...(operations ? { operations } : {}),
    ...(backdrop ? { backdrop } : {}),
    stage: { format, version: root.parsed.version, upAxis, metersPerUnit, ...(defaultPrim ? { defaultPrim } : {}), ...(generator ? { generator } : {}), layers: [...layers.keys()] },
    references,
    problems,
    counts: { prims: visited, meshes: backdrop ? backdrop.meshes.reduce((t, m) => t + (m.instances ? m.instances.length / 16 : 1), 0) : kept.length, triangles, loads, animated: animatedLeftOut },
  };
}

// ---------------------------------------------------------------- helpers
function checkOptions(opts: UsdImportOptions): void {
  if (!opts || typeof opts !== 'object' || Array.isArray(opts)) throw new TypeError('importUsd: options must be an object');
  assertKnownKeys(opts, OPTION_KEYS, 'importUsd');
  for (const k of ['maxBytes', 'maxDepth', 'maxPrims', 'maxLayers', 'maxTriangles'] as const) {
    const v = opts[k];
    if (v !== undefined && !(Number.isInteger(v) && v > 0)) throw new RangeError(`importUsd: ${k} must be a whole number > 0, not ${JSON.stringify(v)}`);
  }
  for (const k of ['backdrop', 'instancing'] as const) if (opts[k] !== undefined && typeof opts[k] !== 'boolean') throw new TypeError(`importUsd: ${k} must be true or false`);
  if (opts.onWarning !== undefined && typeof opts.onWarning !== 'function') throw new TypeError('importUsd: onWarning must be a function');
  if (opts.layers !== undefined) {
    if (!opts.layers || typeof opts.layers !== 'object' || Array.isArray(opts.layers)) throw new TypeError('importUsd: layers must be an object { "asset path": text or bytes }');
    for (const [k, v] of Object.entries(opts.layers)) {
      if (UNSAFE_KEYS.has(k)) throw new TypeError(`importUsd: layers: the key "${k}" is not allowed`);
      if (typeof v !== 'string' && !(v instanceof Uint8Array)) throw new TypeError(`importUsd: layers["${k}"] must be USDA text or a Uint8Array`);
    }
  }
}

const mib = (b: number) => `${(b / 1024 / 1024).toFixed(1)} MiB`;
const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const mm9 = (v: number) => Math.round(v * 1e9) / 1e9 + 0;
const decode = (b: Uint8Array) => new TextDecoder('utf-8', { fatal: false }).decode(b);
function startsWith(b: Uint8Array, s: string): boolean {
  if (b.length < s.length) return false;
  for (let i = 0; i < s.length; i++) if (b[i] !== s.charCodeAt(i)) return false;
  return true;
}
/** `a/./b/../c` → `a/c`; null when it would leave the package. */
function normalise(p: string): string | null {
  const out: string[] = [];
  for (const seg of p.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') {
      if (!out.length) return null;
      out.pop();
    } else out.push(seg);
  }
  const s = out.join('/');
  return safeName(s) ? s : null;
}
const replacer = (_k: string, v: unknown) => (v instanceof Map ? [...v] : v);

/** JSON from the stage, refusing "__proto__" keys anywhere (as the scenario validator does). */
function safeJson(text: string, path: string, what: string, problem: (p: string, m: string, s?: UsdProblem['severity']) => void): unknown {
  if (text.length > 16 * 1024 * 1024) {
    problem(path, `${what} is larger than 16 MiB; not read`, 'error');
    return null;
  }
  try {
    return JSON.parse(text, (k, v) => {
      if (k === '__proto__') throw new Error('the key "__proto__" is not allowed');
      return v;
    });
  } catch (e) {
    problem(path, `${what} is not valid JSON: ${(e as Error).message}`, 'error');
    return null;
  }
}

function nodeSpec(v: UsdValue, id: string, path: string, problem: (p: string, m: string, s?: UsdProblem['severity']) => void): Record<string, unknown> | null {
  if (typeof v !== 'string') {
    problem(path, 'openflow3d:spec must be a string of JSON', 'error');
    return null;
  }
  const s = safeJson(v, path, 'openflow3d:spec', problem);
  if (!s) return null;
  if (typeof s !== 'object' || Array.isArray(s)) {
    problem(path, 'openflow3d:spec must be a JSON object (a scenario node)', 'error');
    return null;
  }
  const o = s as Record<string, unknown>;
  if (o.id !== id) {
    problem(path, `openflow3d:spec has id ${JSON.stringify(o.id)} but the prim's openflow3d:node is "${id}"; the prim's id is used`, 'error');
    o.id = id;
  }
  return o;
}

const near = (a: M4, b: M4, eps = 1e-9) => a.every((v, i) => Math.abs(v - b[i]!) <= eps * Math.max(1, Math.abs(v), Math.abs(b[i]!)));

/** The floor move and turn of a world matrix, in compose's terms (turn `rotate` degrees from +x toward +z, then shift by `at`), and whether that is all it does. */
function placementOf(m: M4): { at: [number, number, number]; rotate: number; rigid: boolean } {
  const rotate = (Math.atan2(m[2]!, m[0]!) * 180) / Math.PI;
  const eps = 1e-6;
  const rigid =
    Math.abs(m[1]!) < eps &&
    Math.abs(m[4]!) < eps &&
    Math.abs(m[5]! - 1) < eps &&
    Math.abs(m[6]!) < eps &&
    Math.abs(m[9]!) < eps &&
    Math.abs(Math.hypot(m[0]!, m[2]!) - 1) < eps &&
    Math.abs(Math.hypot(m[8]!, m[10]!) - 1) < eps &&
    Math.abs(m[0]! * m[10]! - m[2]! * m[8]! - 1) < eps;
  const r = Math.round(rotate * 1e9) / 1e9 + 0;
  return { at: [m[12]!, m[13]!, m[14]!].map((v) => Math.round(v * 1e9) / 1e9 + 0) as [number, number, number], rotate: r, rigid };
}

function grow(n: { lo: number[]; hi: number[] }, it: { world: M4; shape: { corners: Float32Array } }): void {
  const c = it.shape.corners;
  for (let i = 0; i < c.length; i += 3) {
    const p = apply(it.world, c[i]!, c[i + 1]!, c[i + 2]!);
    for (let a = 0; a < 3; a++) {
      n.lo[a] = Math.min(n.lo[a]!, p[a]!);
      n.hi[a] = Math.max(n.hi[a]!, p[a]!);
    }
  }
}

/** Unwelded triangles with flat normals (shared corners would smooth a box's edges). */
function shapeFrom(points: Float64Array, tris: number[]): { positions: Float32Array; normals: Float32Array; indices: Uint32Array; triangles: number; corners: Float32Array } {
  const n = tris.length / 3;
  const positions = new Float32Array(n * 9);
  const normals = new Float32Array(n * 9);
  const indices = new Uint32Array(n * 3);
  for (let t = 0; t < n; t++) {
    const a = tris[t * 3]! * 3;
    const b = tris[t * 3 + 1]! * 3;
    const c = tris[t * 3 + 2]! * 3;
    const ax = points[a]!, ay = points[a + 1]!, az = points[a + 2]!;
    const bx = points[b]!, by = points[b + 1]!, bz = points[b + 2]!;
    const cx = points[c]!, cy = points[c + 1]!, cz = points[c + 2]!;
    let nx = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
    let ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
    let nz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l;
    ny /= l;
    nz /= l;
    positions.set([ax, ay, az, bx, by, bz, cx, cy, cz], t * 9);
    normals.set([nx, ny, nz, nx, ny, nz, nx, ny, nz], t * 9);
    indices.set([t * 3, t * 3 + 1, t * 3 + 2], t * 3);
  }
  // Footprints and bounds need each point once: the distinct points used.
  const used = new Set(tris);
  const corners = new Float32Array(used.size * 3);
  let k = 0;
  for (const i of used) corners.set([points[i * 3]!, points[i * 3 + 1]!, points[i * 3 + 2]!], k++ * 3);
  return { positions, normals, indices, triangles: n, corners };
}

function boxShape([hx, hy, hz]: [number, number, number]) {
  const p = new Float64Array([-hx, -hy, -hz, hx, -hy, -hz, hx, hy, -hz, -hx, hy, -hz, -hx, -hy, hz, hx, -hy, hz, hx, hy, hz, -hx, hy, hz]);
  // Counter-clockwise seen from outside.
  const t = [0, 3, 2, 0, 2, 1, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 3, 7, 6, 3, 6, 2, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5];
  return shapeFrom(p, t);
}

const KIND_ORDER: UsdBackdropKind[] = ['wall', 'column', 'slab', 'roof', 'door', 'window', 'beam', 'stair', 'rack', 'other'];

/** Merge meshes by kind and colour into world space; keep a shape placed more than once as one mesh with its copies' matrices. */
function buildBackdrop(
  items: { path: string; kind: UsdBackdropKind; color: [number, number, number]; opacity: number; world: M4; shape: { positions: Float32Array; normals: Float32Array; indices: Uint32Array; triangles: number }; key: object }[],
  instancing: boolean,
  triangles: number,
  dropped: number,
): UsdBackdrop {
  const lo: [number, number, number] = [Infinity, Infinity, Infinity];
  const hi: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  const groups = new Map<object, Map<string, typeof items>>();
  const merged = new Map<string, typeof items>();
  const colourKey = (it: (typeof items)[number]) => `${it.kind}|${it.color.map((v) => v.toFixed(4)).join(',')}|${it.opacity.toFixed(4)}`;
  for (const it of items) {
    if (instancing) {
      let g = groups.get(it.key);
      if (!g) groups.set(it.key, (g = new Map()));
      const k = colourKey(it);
      const l = g.get(k);
      if (l) l.push(it);
      else g.set(k, [it]);
    } else {
      const k = colourKey(it);
      const l = merged.get(k);
      if (l) l.push(it);
      else merged.set(k, [it]);
    }
  }
  const meshes: IfcBackdropMesh[] = [];
  let shapeNo = 0;
  for (const g of groups.values())
    for (const [k, list] of g) {
      if (list.length === 1) {
        const l = merged.get(k);
        if (l) l.push(list[0]!);
        else merged.set(k, [list[0]!]);
        continue;
      }
      const first = list[0]!;
      const instances = new Float64Array(list.length * 16);
      list.forEach((it, i) => instances.set(it.world, i * 16));
      for (const it of list) bound(it.world, it.shape.positions, lo, hi);
      meshes.push({ name: `shape${shapeNo++} (${first.path})`, kind: first.kind, color: first.color, opacity: first.opacity, positions: first.shape.positions, normals: first.shape.normals, indices: first.shape.indices, instances });
    }
  for (const list of merged.values()) {
    const n = list.reduce((t, it) => t + it.shape.positions.length, 0);
    const positions = new Float32Array(n);
    const normals = new Float32Array(n);
    const indices = new Uint32Array(n / 3);
    let o = 0;
    for (const it of list) {
      const p = it.shape.positions;
      const nn = it.shape.normals;
      const w = it.world;
      // Normals by the inverse transpose (for non-uniform scales).
      const inv = invert(w);
      for (let i = 0; i < p.length; i += 3) {
        const q = apply(w, p[i]!, p[i + 1]!, p[i + 2]!);
        positions.set(q, o + i);
        for (let a = 0; a < 3; a++) {
          lo[a] = Math.min(lo[a]!, q[a]!);
          hi[a] = Math.max(hi[a]!, q[a]!);
        }
        let nx = nn[i]!, ny = nn[i + 1]!, nz = nn[i + 2]!;
        if (inv) {
          const tx = inv[0]! * nx + inv[1]! * ny + inv[2]! * nz;
          const ty = inv[4]! * nx + inv[5]! * ny + inv[6]! * nz;
          const tz = inv[8]! * nx + inv[9]! * ny + inv[10]! * nz;
          const l = Math.hypot(tx, ty, tz) || 1;
          nx = tx / l;
          ny = ty / l;
          nz = tz / l;
        }
        normals.set([nx, ny, nz], o + i);
      }
      o += p.length;
    }
    for (let i = 0; i < indices.length; i++) indices[i] = i;
    const f = list[0]!;
    meshes.push({ name: `${f.kind} ${meshes.length + 1}`, kind: f.kind, color: f.color, opacity: f.opacity, positions, normals, indices });
  }
  meshes.sort((a, b) => +!!a.instances - +!!b.instances || KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const empty = !Number.isFinite(lo[0]);
  return { meshes, triangles, sourceTriangles: triangles, boxed: 0, dropped, bounds: empty ? { min: [0, 0, 0], max: [0, 0, 0] } : { min: lo.map(mm9) as [number, number, number], max: hi.map(mm9) as [number, number, number] } };
}

function bound(m: M4, p: Float32Array, lo: number[], hi: number[]): void {
  for (let i = 0; i < p.length; i += 3) {
    const q = apply(m, p[i]!, p[i + 1]!, p[i + 2]!);
    for (let a = 0; a < 3; a++) {
      lo[a] = Math.min(lo[a]!, q[a]!);
      hi[a] = Math.max(hi[a]!, q[a]!);
    }
  }
}
