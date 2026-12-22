// Reading an IFC file (IFC2x3 or IFC4) into a plan-level building skeleton and
// the pieces of a 3D backdrop. The STEP parsing and the solid geometry are
// web-ifc's (an optional package, loaded on demand); this file decides what
// each element is, where the plan is cut, which doors are dock doors, the
// units, the axes and the offset, and enforces the size and time caps.
import { assertKnownKeys } from '../core/keys.js';
import type { Layout } from '../scenario/layout.js';
import { buildBackdrop, type IfcBackdrop, type IfcBackdropOptions, type Piece, type SourceGeometry } from './backdrop.js';
import { webIfcApi, type WebIfcApi, type WebIfcModule, type WebIfcPlacedGeometry } from './load.js';
import { convexHull, insidePolygon, mm, polygonArea, sliceOutlines, type Pt } from './outline.js';

/** What an element is, for the plan and for the backdrop's colours and budget. */
export type IfcKind = 'wall' | 'column' | 'slab' | 'roof' | 'door' | 'window' | 'beam' | 'stair' | 'rack' | 'other';

/** Every kind, in a fixed order. */
export const IFC_KINDS: readonly IfcKind[] = ['wall', 'column', 'slab', 'roof', 'door', 'window', 'beam', 'stair', 'rack', 'other'];

/** A storey of the building. */
export interface BuildingStorey {
  /** The storey's IFC GlobalId. */
  id: string;
  name: string;
  /** Floor level, m, after the offset. */
  elevation: number;
}

/** Something in the plan that loads and vehicles cannot pass through. */
export interface BuildingObstacle {
  /** The element's IFC GlobalId: it stays the same when the model is exported again. */
  id: string;
  kind: 'wall' | 'column' | 'rack' | 'stair' | 'other';
  name?: string;
  /** Id of the storey it stands on. */
  storey?: string;
  /** Its outline in the plan, cut at `cut` m above its bottom: one or more closed polygons, counter-clockwise, [x, y] in m. A wall with a door in it comes out in pieces either side of the door. */
  outlines: [number, number][][];
  /** Lowest and highest point, m. */
  bottom: number;
  top: number;
}

/** A door, and whether it looks like a dock door for trucks. */
export interface BuildingDoor {
  id: string;
  name?: string;
  storey?: string;
  /** Centre of the door in the plan, [x, y] m. */
  at: [number, number];
  /** Unit vector along the wall, in the plan. */
  along: [number, number];
  /** Unit vector across the wall, pointing away from the building's rooms (or its middle, when there are no rooms). */
  outward: [number, number];
  /** Clear width and height, m: the IFC OverallWidth and OverallHeight when given, else the size of the door's shape. */
  width: number;
  height: number;
  /** Level of the bottom of the door, m. */
  sill: number;
  /** The door's or its type's operation (IFC OperationType, such as ROLLINGUP or SINGLE_SWING_LEFT), when given. */
  operation?: string;
  /** Name of the door's type, when it has one. */
  type?: string;
  /** True when it looks like a dock door; `dockBy` says why. */
  dock: boolean;
  dockBy?: 'name' | 'operation' | 'size';
}

/** A room or area (an IFC space), as a zone of the plan. */
export interface BuildingZone {
  id: string;
  /** The space's long name when it has one (such as "Storage"), else its name. */
  name: string;
  /** The space's short name or number when it also has a long name (such as "S1"). */
  number?: string;
  storey?: string;
  /** Floor outline, counter-clockwise, [x, y] m. */
  outline: [number, number][];
  /** Floor area of the outline, m². */
  area: number;
  /** Floor level, m. */
  floor: number;
  /** Height of the space, m. */
  height: number;
}

/** The building as plan-level data, in the coordinates of a `Layout` (x right, y up the drawing, metres). */
export interface BuildingPlan {
  /** Plan bounds of everything read, [x, y] m. */
  bounds: { min: [number, number]; max: [number, number] };
  storeys: BuildingStorey[];
  obstacles: BuildingObstacle[];
  doors: BuildingDoor[];
  zones: BuildingZone[];
}

/**
 * A `Layout` (no conveyors or stations: an IFC model of a building rarely
 * has them) with the building beside it. Give `{ conveyors, stations }` to
 * `layoutToScenario` once conveyors are drawn; the CLI's `import` takes the
 * whole file and leaves `building` aside.
 */
export interface IfcLayout extends Layout {
  building: BuildingPlan;
}

/** Where the model sits on the map, when the file says. Values as in the file, in metres. */
export interface IfcGeoreference {
  /** From an IFC4 map conversion: the map coordinates of the model's origin, the rotation of its x axis from the map's (degrees, counter-clockwise) and the scale. */
  eastings?: number;
  northings?: number;
  height?: number;
  rotation?: number;
  scale?: number;
  /** Name of the map's coordinate system. */
  crs?: string;
  /** From the site: latitude and longitude in decimal degrees, elevation in metres. */
  latitude?: number;
  longitude?: number;
  elevation?: number;
}

/** Progress of a read, for a progress bar. */
export interface IfcProgress {
  phase: 'open' | 'geometry' | 'plan' | 'backdrop';
  done: number;
  total: number;
}

/** A file read in pieces, so a large file is not held twice in memory (the command line reads one over a file handle). */
export interface IfcChunkReader {
  /** The file's size in bytes. */
  size: number;
  /** `length` bytes from `offset` (fewer at the end of the file). */
  read(offset: number, length: number): Uint8Array;
}

export type IfcSource = Uint8Array | ArrayBuffer | string | IfcChunkReader;

export interface IfcImportOptions {
  /** Build the 3D backdrop as well. Default true. */
  backdrop?: boolean;
  /** Options for the backdrop: triangle budget, instancing, kinds. */
  backdropOptions?: IfcBackdropOptions;
  /**
   * Where the plan's origin is, in the file's coordinates (IFC x, y, z in metres): `'keep'` uses the
   * file's origin; an [x, y, z] point is subtracted from every coordinate; `'auto'` (default) keeps
   * the origin unless the model is more than 10 km from it (a model placed in map coordinates), and
   * then moves the origin to the south-west corner of the model, rounded down to the metre. The
   * offset used is in the result.
   */
  origin?: 'auto' | 'keep' | [number, number, number];
  /** Height above an element's bottom where the plan is cut, m. Default 1 (under door heads, above skirtings). */
  cutHeight?: number;
  /** How dock doors are found. */
  dockDoors?: {
    /** A door whose name, type name, object type or tag matches is a dock door. Default /dock|loading|truck|lorry/i. */
    names?: RegExp;
    /** A rolling door at least this wide (m) is a dock door. Default 2. */
    rollingMinWidth?: number;
    /** Any door at least this wide and this high (m) is a dock door. Defaults 2.4 and 2.4. */
    minWidth?: number;
    minHeight?: number;
  };
  /** Furniture and other elements whose name or type matches are racks. Default /rack|shel(f|v)/i. */
  rackNames?: RegExp;
  /** Refuse a file larger than this, bytes. Default 300 MiB. */
  maxBytes?: number;
  /** Refuse a model with more elements with shapes than this. Default 200000. */
  maxElements?: number;
  /** Stop with an error when reading takes longer than this, s. Default 300. Opening the file is one step that cannot be stopped part way; the limit is checked after it and between elements. */
  maxSeconds?: number;
  /** Told how far the read has got. */
  onProgress?: (p: IfcProgress) => void;
  /** Told about what was left out or guessed. The same messages are in `warnings`. */
  onWarning?: (message: string) => void;
  /** The web-ifc module, already loaded (`import * as WebIFC from 'web-ifc'`). Needed in a page without a bundler; in Node it is imported for you. */
  webIfc?: WebIfcModule;
  /** Where web-ifc's .wasm files are, for a page (a URL folder ending in /). Node finds them itself. */
  wasmPath?: string;
}

/** What `importIfc` gives. */
export interface IfcImport {
  /** The plan: a `Layout` with the building beside it. */
  layout: IfcLayout;
  /** The 3D backdrop (unless `backdrop: false`). */
  backdrop?: IfcBackdrop;
  /** The file's schema: IFC2X3, IFC4 or IFC4X3. */
  schema: string;
  /** The file's length unit: its name and how many metres one is. */
  unit: { name: string; metres: number };
  /** What was subtracted from the file's coordinates (IFC x, y, z, m) to give the plan's. */
  offset: [number, number, number];
  georeference?: IfcGeoreference;
  /** Counts: elements with shapes, spaces, doors, triangles read. */
  counts: { elements: number; spaces: number; doors: number; triangles: number };
  warnings: string[];
}

const OPTION_KEYS = ['backdrop', 'backdropOptions', 'origin', 'cutHeight', 'dockDoors', 'rackNames', 'maxBytes', 'maxElements', 'maxSeconds', 'onProgress', 'onWarning', 'webIfc', 'wasmPath'];
const MIB = 1024 * 1024;

/** The default size and time limits. */
export const IFC_LIMITS = { maxBytes: 300 * MIB, maxElements: 200_000, maxSeconds: 300 } as const;

const KIND_OF_TYPE: Record<string, IfcKind> = {
  IFCWALL: 'wall',
  IFCWALLSTANDARDCASE: 'wall',
  IFCWALLELEMENTEDCASE: 'wall',
  IFCCURTAINWALL: 'wall',
  IFCCOLUMN: 'column',
  IFCCOLUMNSTANDARDCASE: 'column',
  IFCSLAB: 'slab',
  IFCSLABSTANDARDCASE: 'slab',
  IFCSLABELEMENTEDCASE: 'slab',
  IFCFOOTING: 'slab',
  IFCROOF: 'roof',
  IFCDOOR: 'door',
  IFCDOORSTANDARDCASE: 'door',
  IFCWINDOW: 'window',
  IFCWINDOWSTANDARDCASE: 'window',
  IFCBEAM: 'beam',
  IFCBEAMSTANDARDCASE: 'beam',
  IFCMEMBER: 'beam',
  IFCMEMBERSTANDARDCASE: 'beam',
  IFCPLATE: 'beam',
  IFCSTAIR: 'stair',
  IFCSTAIRFLIGHT: 'stair',
  IFCRAMP: 'stair',
  IFCRAMPFLIGHT: 'stair',
};
const RACK_TYPES = new Set(['IFCFURNISHINGELEMENT', 'IFCFURNITURE', 'IFCSYSTEMFURNITUREELEMENT', 'IFCBUILDINGELEMENTPROXY', 'IFCDISCRETEACCESSORY', 'IFCELEMENTASSEMBLY']);
const OBSTACLE_KINDS = new Set<IfcKind>(['wall', 'column', 'rack', 'stair', 'other']);

/** Numbers and text out of web-ifc's attribute objects. */
const text = (v: unknown): string | undefined => {
  const x = (v as { value?: unknown } | null | undefined)?.value;
  return typeof x === 'string' && x ? x : undefined;
};
const num = (v: unknown): number | undefined => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined;
  const o = v as { value?: unknown; _representationValue?: unknown } | null | undefined;
  const x = typeof o?.value === 'number' ? o.value : typeof o?._representationValue === 'number' ? o._representationValue : Number(o?.value);
  return Number.isFinite(x) ? (x as number) : undefined;
};
const ref = (v: unknown): number | undefined => {
  const x = (v as { value?: unknown } | null | undefined)?.value;
  return typeof x === 'number' ? x : undefined;
};
const refs = (v: unknown): number[] => (Array.isArray(v) ? v.map(ref).filter((x): x is number => x !== undefined) : []);

function checkOptions(opts: IfcImportOptions): void {
  if (!opts || typeof opts !== 'object' || Array.isArray(opts)) throw new TypeError('importIfc: options must be an object');
  assertKnownKeys(opts, OPTION_KEYS, 'importIfc');
  const pos = (k: 'maxBytes' | 'maxElements' | 'maxSeconds' | 'cutHeight', int = false) => {
    const v = opts[k];
    if (v !== undefined && !(typeof v === 'number' && Number.isFinite(v) && v > 0 && (!int || Number.isInteger(v)))) throw new RangeError(`importIfc: ${k} must be a ${int ? 'whole ' : ''}number > 0, not ${JSON.stringify(v)}`);
  };
  pos('maxBytes', true);
  pos('maxElements', true);
  pos('maxSeconds');
  pos('cutHeight');
  if (opts.backdrop !== undefined && typeof opts.backdrop !== 'boolean') throw new TypeError(`importIfc: backdrop must be true or false, not ${JSON.stringify(opts.backdrop)}`);
  const o = opts.origin;
  if (o !== undefined && o !== 'auto' && o !== 'keep' && !(Array.isArray(o) && o.length === 3 && o.every((x) => typeof x === 'number' && Number.isFinite(x))))
    throw new TypeError(`importIfc: origin must be 'auto', 'keep' or [x, y, z] in metres, not ${JSON.stringify(o)}`);
  if (opts.rackNames !== undefined && !(opts.rackNames instanceof RegExp)) throw new TypeError('importIfc: rackNames must be a regular expression');
  const d = opts.dockDoors;
  if (d !== undefined) {
    if (!d || typeof d !== 'object') throw new TypeError('importIfc: dockDoors must be an object { names, rollingMinWidth, minWidth, minHeight }');
    assertKnownKeys(d, ['names', 'rollingMinWidth', 'minWidth', 'minHeight'], 'importIfc: dockDoors');
    if (d.names !== undefined && !(d.names instanceof RegExp)) throw new TypeError('importIfc: dockDoors.names must be a regular expression');
    for (const k of ['rollingMinWidth', 'minWidth', 'minHeight'] as const) {
      const v = d[k];
      if (v !== undefined && !(typeof v === 'number' && Number.isFinite(v) && v >= 0)) throw new RangeError(`importIfc: dockDoors.${k} must be metres ≥ 0, not ${JSON.stringify(v)}`);
    }
  }
  for (const k of ['onProgress', 'onWarning'] as const) if (opts[k] !== undefined && typeof opts[k] !== 'function') throw new TypeError(`importIfc: ${k} must be a function`);
}

/** The file's bytes or a reader for them, with its size; refuses what is not an IFC STEP file before parsing. */
function sourceOf(src: IfcSource): { size: number; head: Uint8Array; bytes?: Uint8Array; reader?: IfcChunkReader } {
  let bytes: Uint8Array | undefined;
  let reader: IfcChunkReader | undefined;
  if (typeof src === 'string') bytes = new TextEncoder().encode(src);
  else if (src instanceof Uint8Array) bytes = src;
  else if (src instanceof ArrayBuffer) bytes = new Uint8Array(src);
  else if (src && typeof src === 'object' && typeof (src as IfcChunkReader).read === 'function' && Number.isInteger((src as IfcChunkReader).size) && (src as IfcChunkReader).size >= 0) reader = src as IfcChunkReader;
  else throw new TypeError('importIfc: give the file as text, a Uint8Array, an ArrayBuffer or a reader { size, read(offset, length) }');
  const size = bytes ? bytes.byteLength : reader!.size;
  const head = bytes ? bytes.subarray(0, 256) : reader!.read(0, Math.min(256, reader!.size));
  return { size, head, bytes, reader };
}

function checkHead(head: Uint8Array): void {
  let s = new TextDecoder('utf-8', { fatal: false }).decode(head);
  if (s.charCodeAt(0) === 0xfeff) s = s.slice(1);
  s = s.trimStart();
  if (s.startsWith('ISO-10303-21;')) return;
  if (head[0] === 0x50 && head[1] === 0x4b) throw new Error('importIfc: this is a zip file (an ifcZIP?). Unzip it and give the .ifc inside');
  if (s.startsWith('<')) throw new Error('importIfc: this looks like IFC-XML, which is not read. Export the model as IFC (STEP, .ifc) instead');
  if (!s.length) throw new Error('importIfc: the file is empty');
  throw new Error('importIfc: not an IFC file (an IFC file starts with "ISO-10303-21;")');
}

const PREFIX: Record<string, number> = { EXA: 1e18, PETA: 1e15, TERA: 1e12, GIGA: 1e9, MEGA: 1e6, KILO: 1e3, HECTO: 1e2, DECA: 1e1, DECI: 1e-1, CENTI: 1e-2, MILLI: 1e-3, MICRO: 1e-6, NANO: 1e-9 };
const UNIT_NAMES: Record<string, string> = { '1': 'metre', '0.001': 'millimetre', '0.01': 'centimetre', '0.1': 'decimetre', '1000': 'kilometre' };

/** The project's length unit: metres per file unit, and a name. */
function lengthUnit(api: WebIfcApi, model: number, typeCode: (name: string) => number, warn: (m: string) => void): { name: string; metres: number } {
  const projects = api.GetLineIDsWithType(model, typeCode('IFCPROJECT'));
  if (!projects.size()) {
    warn('the file has no IfcProject; its lengths are read as metres');
    return { name: 'metre', metres: 1 };
  }
  const project = api.GetLine(model, projects.get(0));
  const assignment = ref(project?.UnitsInContext);
  const units = assignment !== undefined ? refs(api.GetLine(model, assignment)?.Units) : [];
  const siScale = (line: { Prefix?: unknown; Name?: unknown }) => (PREFIX[String((line.Prefix as { value?: unknown } | null)?.value ?? '')] ?? 1);
  for (const id of units) {
    const u = api.GetLine(model, id);
    if (String(u?.UnitType?.value) !== 'LENGTHUNIT') continue;
    const type = api.GetNameFromTypeCode(api.GetLineType(model, id)).toUpperCase();
    if (type === 'IFCSIUNIT') {
      const metres = siScale(u);
      return { name: UNIT_NAMES[String(metres)] ?? `${metres} m`, metres };
    }
    if (type === 'IFCCONVERSIONBASEDUNIT') {
      const factorId = ref(u.ConversionFactor);
      const factor = factorId !== undefined ? api.GetLine(model, factorId) : undefined;
      const value = num(factor?.ValueComponent);
      const baseId = ref(factor?.UnitComponent);
      const base = baseId !== undefined ? api.GetLine(model, baseId) : undefined;
      if (value !== undefined && value > 0) {
        const metres = value * (base ? siScale(base) : 1);
        return { name: (text(u.Name) ?? 'unit').toLowerCase(), metres };
      }
    }
  }
  warn('the file names no length unit; its lengths are read as metres');
  return { name: 'metre', metres: 1 };
}

/** IFC compound plane angle (degrees, minutes, seconds, millionths) to decimal degrees. */
function compoundAngle(raw: unknown): number | undefined {
  const v = Array.isArray(raw) ? raw : (raw as { value?: unknown } | null | undefined)?.value;
  if (!Array.isArray(v) || !v.length) return undefined;
  const parts = v.map(num);
  if (parts.some((p) => p === undefined)) return undefined;
  const [d = 0, m = 0, s = 0, u = 0] = parts as number[];
  // The parts share the sign of the degrees (south and west are negative).
  return Math.round((d + m / 60 + s / 3600 + u / 3.6e9) * 1e9) / 1e9;
}

function georeferenceOf(api: WebIfcApi, model: number, code: (n: string) => number, metres: number): IfcGeoreference | undefined {
  const g: IfcGeoreference = {};
  let conv = { size: () => 0, get: (_: number) => 0 } as { size(): number; get(i: number): number };
  try {
    conv = api.GetLineIDsWithType(model, code('IFCMAPCONVERSION'));
  } catch {
    // IFC2x3 has no map conversion.
  }
  if (conv.size()) {
    const c = api.GetLine(model, conv.get(0));
    const crsId = ref(c.TargetCRS);
    const crs = crsId !== undefined ? api.GetLine(model, crsId) : undefined;
    // A map conversion's offsets are in the map's unit (MapUnit); without one, IFC says the project's length unit.
    const mapUnitId = ref(crs?.MapUnit);
    const mapUnit = mapUnitId !== undefined ? api.GetLine(model, mapUnitId) : undefined;
    const mapMetres = mapUnit && String(mapUnit.UnitType?.value) === 'LENGTHUNIT' ? (PREFIX[String(mapUnit.Prefix?.value ?? '')] ?? 1) : metres;
    g.eastings = (num(c.Eastings) ?? 0) * mapMetres;
    g.northings = (num(c.Northings) ?? 0) * mapMetres;
    g.height = (num(c.OrthogonalHeight) ?? 0) * mapMetres;
    const ax = num(c.XAxisAbscissa);
    const ay = num(c.XAxisOrdinate);
    g.rotation = ax !== undefined && ay !== undefined ? (Math.atan2(ay, ax) * 180) / Math.PI : 0;
    g.scale = num(c.Scale) ?? 1;
    if (text(crs?.Name)) g.crs = text(crs?.Name);
  }
  const sites = api.GetLineIDsWithType(model, code('IFCSITE'));
  if (sites.size()) {
    const s = api.GetLine(model, sites.get(0));
    const lat = compoundAngle(s?.RefLatitude);
    const lon = compoundAngle(s?.RefLongitude);
    const el = num(s?.RefElevation);
    if (lat !== undefined) g.latitude = lat;
    if (lon !== undefined) g.longitude = lon;
    if (el !== undefined) g.elevation = el * metres;
  }
  return Object.keys(g).length ? g : undefined;
}

/** An element with a shape, as streamed. */
interface Element {
  expressID: number;
  type: string;
  kind: IfcKind;
  pieces: Piece[];
  /** Bounds in web-ifc's world (y up, metres), before the offset. */
  min: [number, number, number];
  max: [number, number, number];
}

/** Read an element's attributes once. */
interface Info {
  id: string;
  name?: string;
  objectType?: string;
  tag?: string;
  line: Record<string, unknown>;
}

/**
 * Read an IFC file (IFC2x3 or IFC4, the STEP text form) into a plan-level
 * building skeleton (walls, columns and racks as obstacles, doors with dock
 * doors marked, spaces as named zones, storeys) in the coordinates of a
 * `Layout`, and a 3D backdrop of the building. Needs the optional package
 * web-ifc. Coordinates come out in metres: the plan's [x, y] are the file's x
 * and y (IFC is z up); the backdrop is y up like a FlowView, with the file's
 * y as −z, the same turn `layoutToScenario` makes.
 */
export async function importIfc(source: IfcSource, opts: IfcImportOptions = {}): Promise<IfcImport> {
  checkOptions(opts);
  const t0 = Date.now();
  const maxBytes = opts.maxBytes ?? IFC_LIMITS.maxBytes;
  const maxElements = opts.maxElements ?? IFC_LIMITS.maxElements;
  const maxSeconds = opts.maxSeconds ?? IFC_LIMITS.maxSeconds;
  const cut = opts.cutHeight ?? 1;
  const warnings: string[] = [];
  const warn = (m: string) => {
    warnings.push(m);
    opts.onWarning?.(m);
  };
  const progress = (phase: IfcProgress['phase'], done: number, total: number) => opts.onProgress?.({ phase, done, total });
  const src = sourceOf(source);
  const mb = (b: number) => `${(b / MIB).toFixed(1)} MiB`;
  if (src.size > maxBytes)
    throw new RangeError(`importIfc: the file is ${mb(src.size)}, over the limit of ${mb(maxBytes)} (maxBytes). Raise maxBytes if this machine has the memory (reading takes about 5 to 10 times the file's size), or export a smaller part of the model (one storey, or without furniture and services)`);
  checkHead(src.head);
  const overTime = (where: string) => {
    const s = (Date.now() - t0) / 1000;
    if (s > maxSeconds) throw new Error(`importIfc: stopped after ${s.toFixed(1)} s ${where}, over the limit of ${maxSeconds} s (maxSeconds). Raise maxSeconds, or export a smaller part of the model`);
  };

  const api = await webIfcApi(opts.webIfc, opts.wasmPath);
  progress('open', 0, src.size);
  const settings = { COORDINATE_TO_ORIGIN: false };
  let model: number;
  try {
    model = src.bytes
      ? api.OpenModel(src.bytes, settings)
      : api.OpenModelFromCallback((offset, length) => {
          const n = Math.max(0, Math.min(length, src.size - offset));
          return n ? src.reader!.read(offset, n) : new Uint8Array(0);
        }, settings);
  } catch (e) {
    throw new Error(`importIfc: the file could not be read as IFC (${(e as Error)?.message ?? e})`);
  }
  try {
    progress('open', src.size, src.size);
    overTime('opening the file');
    const schema = String(api.GetModelSchema(model) ?? '').toUpperCase();
    if (!/^IFC(2X3|4|4X3)/.test(schema)) throw new Error(`importIfc: the file's schema is ${schema || 'not given'}; IFC2X3 and IFC4 are read`);
    if (schema.startsWith('IFC4X3')) warn(`the file is ${schema}: read with the IFC4 rules (infrastructure elements are left out of the plan)`);
    const codes = new Map<string, number>();
    const code = (name: string) => {
      let c = codes.get(name);
      if (c === undefined) codes.set(name, (c = api.GetTypeCodeFromName(name)));
      return c;
    };
    const typeName = (id: number) => api.GetNameFromTypeCode(api.GetLineType(model, id)).toUpperCase();
    const ids = (name: string): number[] => {
      let v: { size(): number; get(i: number): number };
      try {
        v = api.GetLineIDsWithType(model, code(name));
      } catch {
        return [];
      }
      const out: number[] = [];
      for (let i = 0; i < v.size(); i++) out.push(v.get(i));
      return out.sort((a, b) => a - b);
    };
    const unit = lengthUnit(api, model, code, warn);
    const georeference = georeferenceOf(api, model, code, unit.metres);

    const infos = new Map<number, Info>();
    const info = (id: number): Info => {
      let i = infos.get(id);
      if (!i) {
        const line = (api.GetLine(model, id) ?? {}) as Record<string, unknown>;
        i = { id: text(line.GlobalId) ?? `#${id}`, name: text(line.Name), objectType: text(line.ObjectType), tag: text(line.Tag), line };
        infos.set(id, i);
      }
      return i;
    };

    // Which storey each element is on, and each door's type.
    const parent = new Map<number, number>();
    for (const r of ids('IFCRELCONTAINEDINSPATIALSTRUCTURE')) {
      const l = api.GetLine(model, r);
      const p = ref(l?.RelatingStructure);
      if (p !== undefined) for (const c of refs(l?.RelatedElements)) parent.set(c, p);
    }
    for (const r of ids('IFCRELAGGREGATES')) {
      const l = api.GetLine(model, r);
      const p = ref(l?.RelatingObject);
      if (p !== undefined) for (const c of refs(l?.RelatedObjects)) if (!parent.has(c)) parent.set(c, p);
    }
    const storeyIds = ids('IFCBUILDINGSTOREY');
    const storeySet = new Set(storeyIds);
    const storeyOf = (id: number): number | undefined => {
      let at: number | undefined = id;
      for (let depth = 0; at !== undefined && depth < 32; depth++) {
        if (storeySet.has(at)) return at;
        at = parent.get(at);
      }
      return undefined;
    };
    const typeOf = new Map<number, number>();
    for (const r of ids('IFCRELDEFINESBYTYPE')) {
      const l = api.GetLine(model, r);
      const t = ref(l?.RelatingType);
      if (t !== undefined) for (const c of refs(l?.RelatedObjects)) typeOf.set(c, t);
    }

    // Stream every element's shape. web-ifc gives one geometry id to a shape
    // whether or not openings were cut from it, so two walls of one type can
    // share an id with different meshes: a shape is reused only when its id
    // and its data are both the same.
    const geometries = new Map<string, SourceGeometry[]>();
    let nextGeometry = 0;
    const geometryOf = (gid: number): SourceGeometry => {
      const geo = api.GetGeometry(model, gid);
      try {
        const v = api.GetVertexArray(geo.GetVertexData(), geo.GetVertexDataSize());
        const ix = api.GetIndexArray(geo.GetIndexData(), geo.GetIndexDataSize());
        // FNV-1a over the data's bits.
        let h = 0x811c9dc5;
        const bits = new Uint32Array(v.buffer, v.byteOffset, v.length);
        for (let i = 0; i < bits.length; i++) h = Math.imul(h ^ bits[i]!, 0x01000193);
        for (let i = 0; i < ix.length; i++) h = Math.imul(h ^ ix[i]!, 0x01000193);
        const key = `${gid}|${v.length}|${ix.length}|${h >>> 0}`;
        const same = geometries.get(key);
        if (same) {
          // A hash can collide: compare the data.
          const hit = same.find((g) => g.indices.length === ix.length && g.indices.every((x, i) => x === ix[i]) && g.positions.every((x, i) => x === v[Math.floor(i / 3) * 6 + (i % 3)]));
          if (hit) return hit;
        }
        const n = v.length / 6;
        const positions = new Float32Array(n * 3);
        const normals = new Float32Array(n * 3);
        for (let i = 0; i < n; i++) {
          positions[i * 3] = v[i * 6]!;
          positions[i * 3 + 1] = v[i * 6 + 1]!;
          positions[i * 3 + 2] = v[i * 6 + 2]!;
          normals[i * 3] = v[i * 6 + 3]!;
          normals[i * 3 + 1] = v[i * 6 + 4]!;
          normals[i * 3 + 2] = v[i * 6 + 5]!;
        }
        const g: SourceGeometry = { id: nextGeometry++, positions, normals, indices: Uint32Array.from(ix) };
        if (same) same.push(g);
        else geometries.set(key, [g]);
        return g;
      } finally {
        geo.delete();
      }
    };
    const rackNames = opts.rackNames ?? /rack|shel(f|v)/i;
    const kindOf = (type: string, id: number): IfcKind => {
      const k = KIND_OF_TYPE[type];
      if (k) return k;
      if (RACK_TYPES.has(type)) {
        const i = info(id);
        const t = typeOf.get(id);
        const words = [i.name, i.objectType, t !== undefined ? info(t).name : undefined].filter(Boolean).join(' ');
        if (rackNames.test(words)) return 'rack';
      }
      return 'other';
    };
    const elementOf = (mesh: { expressID: number; geometries: { size(): number; get(i: number): WebIfcPlacedGeometry } }, type: string, kind: IfcKind): Element => {
      const pieces: Piece[] = [];
      const min: [number, number, number] = [Infinity, Infinity, Infinity];
      const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
      for (let k = 0; k < mesh.geometries.size(); k++) {
        const pg = mesh.geometries.get(k);
        const g = geometryOf(pg.geometryExpressID);
        if (!g.indices.length) continue;
        const m = Float64Array.from(pg.flatTransformation as ArrayLike<number>);
        const c = pg.color;
        pieces.push({ element: mesh.expressID, kind, geometry: g, matrix: m, color: pg.hasColor === false ? undefined : [c.x, c.y, c.z, c.w] });
        const p = g.positions;
        for (let i = 0; i < p.length; i += 3) {
          const x = p[i]!;
          const y = p[i + 1]!;
          const z = p[i + 2]!;
          for (let a = 0; a < 3; a++) {
            const w = m[a]! * x + m[4 + a]! * y + m[8 + a]! * z + m[12 + a]!;
            if (w < min[a]!) min[a] = w;
            if (w > max[a]!) max[a] = w;
          }
        }
      }
      return { expressID: mesh.expressID, type, kind, pieces, min, max };
    };

    const elements: Element[] = [];
    // How many elements there are (openings are cut from others, not drawn): checked before any shape is made.
    const count = (name: string) => {
      try {
        return api.GetLineIDsWithType(model, code(name), true).size();
      } catch {
        return 0;
      }
    };
    const total = Math.max(0, count('IFCELEMENT') - count('IFCFEATUREELEMENT'));
    const tooMany = (n: string) => new RangeError(`importIfc: the model has ${n} elements, over the limit of ${maxElements} (maxElements). Raise maxElements, or export a smaller part of the model`);
    if (total > maxElements) throw tooMany(String(total));
    let streamed = 0;
    api.StreamAllMeshes(model, (mesh) => {
      // web-ifc streams type by type; this counts across them.
      if (++streamed > maxElements) throw tooMany(`more than ${maxElements}`);
      overTime(`after ${streamed - 1} of about ${total} elements`);
      const type = typeName(mesh.expressID);
      const e = elementOf(mesh, type, kindOf(type, mesh.expressID));
      if (e.pieces.length) elements.push(e);
      if (streamed % 64 === 1) progress('geometry', streamed, Math.max(total, streamed));
    });
    progress('geometry', streamed, Math.max(total, streamed));
    elements.sort((a, b) => a.expressID - b.expressID);

    // Spaces are not streamed with the rest: ask for them one by one.
    const spaces: Element[] = [];
    for (const id of ids('IFCSPACE')) {
      overTime('reading the spaces');
      let mesh;
      try {
        mesh = api.GetFlatMesh(model, id);
      } catch {
        mesh = undefined;
      }
      const e = mesh ? elementOf(mesh, 'IFCSPACE', 'other') : undefined;
      if (e?.pieces.length) spaces.push(e);
      else warn(`space ${info(id).name ?? info(id).id} has no shape: left out of the zones`);
    }
    if (!elements.length && !spaces.length) throw new Error('importIfc: the file has no building elements or spaces with shapes');

    // The offset: web-ifc's world is y up with the file's y as −z, in metres.
    const lo: [number, number, number] = [Infinity, Infinity, Infinity];
    const hi: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    for (const e of elements.length ? elements : spaces)
      for (let a = 0; a < 3; a++) {
        lo[a] = Math.min(lo[a]!, e.min[a]!);
        hi[a] = Math.max(hi[a]!, e.max[a]!);
      }
    // In the file's axes: x, y (= −world z), z (= world y).
    const fileMin: [number, number, number] = [lo[0], -hi[2], lo[1]];
    const fileMax: [number, number, number] = [hi[0], -lo[2], hi[1]];
    let offset: [number, number, number] = [0, 0, 0];
    const origin = opts.origin ?? 'auto';
    if (Array.isArray(origin)) offset = [origin[0], origin[1], origin[2]];
    else if (origin === 'auto') {
      const far = Math.max(Math.abs(fileMin[0]), Math.abs(fileMax[0]), Math.abs(fileMin[1]), Math.abs(fileMax[1]));
      if (far > 10_000) {
        offset = [Math.floor(fileMin[0]), Math.floor(fileMin[1]), 0];
        warn(`the model is ${(far / 1000).toFixed(1)} km from the file's origin: moved by (${-offset[0]}, ${-offset[1]}) m so it starts near 0 (origin: 'keep' keeps the file's coordinates)`);
      }
    }
    // The world-space shift the backdrop uses.
    const shift: [number, number, number] = [-offset[0], -offset[2], offset[1]];

    // ---- The plan ----
    progress('plan', 0, elements.length + spaces.length);
    const planPts = (e: Element): { tris: Float64Array; bottom: number; top: number } => {
      let n = 0;
      for (const p of e.pieces) n += p.geometry.indices.length;
      const tris = new Float64Array(n * 3);
      let o = 0;
      for (const p of e.pieces) {
        const m = p.matrix;
        const pos = p.geometry.positions;
        for (const vi of p.geometry.indices) {
          const x = pos[vi * 3]!;
          const y = pos[vi * 3 + 1]!;
          const z = pos[vi * 3 + 2]!;
          const wx = m[0]! * x + m[4]! * y + m[8]! * z + m[12]!;
          const wy = m[1]! * x + m[5]! * y + m[9]! * z + m[13]!;
          const wz = m[2]! * x + m[6]! * y + m[10]! * z + m[14]!;
          tris[o++] = wx - offset[0];
          tris[o++] = -wz - offset[1];
          tris[o++] = wy - offset[2];
        }
      }
      return { tris, bottom: e.min[1] - offset[2], top: e.max[1] - offset[2] };
    };
    const outlinesOf = (e: Element, at?: number): { loops: Pt[][]; bottom: number; top: number } => {
      const { tris, bottom, top } = planPts(e);
      const h = at ?? bottom + Math.min(cut, (top - bottom) / 2);
      let { loops, open } = sliceOutlines(tris, h);
      if (open) warn(`${info(e.expressID).name ?? info(e.expressID).id}: its shape has gaps where the plan is cut; its outline is a convex hull`);
      if (!loops.length) {
        const pts: Pt[] = [];
        for (let i = 0; i < tris.length; i += 3) pts.push([tris[i]!, tris[i + 1]!]);
        const hull = convexHull(pts);
        loops = hull.length >= 3 ? [hull] : [];
      }
      return { loops: loops.map((l) => l.map((p) => [mm(p[0]), mm(p[1])] as [number, number])), bottom, top };
    };

    const storeys: BuildingStorey[] = storeyIds.map((id) => {
      const i = info(id);
      const elev = num(i.line.Elevation);
      return { id: i.id, name: i.name ?? i.id, elevation: mm((elev ?? 0) * unit.metres - offset[2]) };
    });
    const storeyById = new Map(storeyIds.map((id, k) => [id, storeys[k]!]));
    const floorOf = (e: Element): number => {
      const s = storeyOf(e.expressID);
      return s !== undefined ? storeyById.get(s)!.elevation : fileMin[2] - offset[2];
    };
    const storeyField = (e: Element) => {
      const s = storeyOf(e.expressID);
      return s !== undefined ? { storey: storeyById.get(s)!.id } : {};
    };

    const zones: BuildingZone[] = [];
    for (const s of spaces) {
      const i = info(s.expressID);
      const { loops, bottom, top } = outlinesOf(s);
      if (!loops.length) {
        warn(`space ${i.name ?? i.id}: no floor outline could be found; left out`);
        continue;
      }
      loops.sort((a, b) => polygonArea(b) - polygonArea(a));
      if (loops.length > 1) warn(`space ${i.name ?? i.id} has ${loops.length} separate floor parts: the largest is its outline`);
      const long = text(i.line.LongName);
      zones.push({
        id: i.id,
        name: long ?? i.name ?? i.id,
        ...(long && i.name ? { number: i.name } : {}),
        ...storeyField(s),
        outline: loops[0]!,
        area: Math.round(polygonArea(loops[0]!) * 100) / 100,
        floor: mm(bottom),
        height: mm(top - bottom),
      });
    }

    const obstacles: BuildingObstacle[] = [];
    const doorEls: Element[] = [];
    for (const e of elements) {
      if (e.kind === 'door') doorEls.push(e);
      if (!OBSTACLE_KINDS.has(e.kind)) continue;
      // Only what stands on the floor: not lights, ducts or anything hung from the roof.
      if (e.kind !== 'wall' && e.kind !== 'column' && e.min[1] - offset[2] > floorOf(e) + 0.5) continue;
      const { loops, bottom, top } = outlinesOf(e);
      if (!loops.length) continue;
      const i = info(e.expressID);
      obstacles.push({ id: i.id, kind: e.kind as BuildingObstacle['kind'], ...(i.name ? { name: i.name } : {}), ...storeyField(e), outlines: loops, bottom: mm(bottom), top: mm(top) });
    }

    // Plan bounds of everything read.
    const bounds = { min: [mm(fileMin[0] - offset[0]), mm(fileMin[1] - offset[1])] as [number, number], max: [mm(fileMax[0] - offset[0]), mm(fileMax[1] - offset[1])] as [number, number] };
    const middle: Pt = [(bounds.min[0] + bounds.max[0]) / 2, (bounds.min[1] + bounds.max[1]) / 2];

    const dock = opts.dockDoors ?? {};
    const dockNames = dock.names ?? /dock|loading|truck|lorry/i;
    const doors: BuildingDoor[] = [];
    for (const e of doorEls) {
      const i = info(e.expressID);
      const t = typeOf.get(e.expressID);
      const ti = t !== undefined ? info(t) : undefined;
      // The door's own axes from its first piece: local x runs along the wall.
      const m = e.pieces[0]!.matrix;
      const sx = Math.hypot(m[0]!, m[1]!, m[2]!) || 1;
      let along: Pt = [m[0]! / sx, -m[2]! / sx];
      const len = Math.hypot(along[0], along[1]);
      along = len > 1e-9 ? [along[0] / len, along[1] / len] : [1, 0];
      // Size of the shape along and up the door, as a fallback for missing attributes.
      const { tris, bottom, top } = planPts(e);
      let lo2 = Infinity;
      let hi2 = -Infinity;
      for (let k = 0; k < tris.length; k += 3) {
        const d = tris[k]! * along[0] + tris[k + 1]! * along[1];
        if (d < lo2) lo2 = d;
        if (d > hi2) hi2 = d;
      }
      const width = (num(i.line.OverallWidth) ?? 0) * unit.metres || hi2 - lo2;
      const height = (num(i.line.OverallHeight) ?? 0) * unit.metres || top - bottom;
      const at: Pt = [(e.min[0] + e.max[0]) / 2 - offset[0], -(e.min[2] + e.max[2]) / 2 - offset[1]];
      let outward: Pt = [-along[1], along[0]];
      const step = 1;
      const inZone = (q: Pt) => zones.some((z) => insidePolygon(q, z.outline));
      const plus = inZone([at[0] + outward[0] * step, at[1] + outward[1] * step]);
      const minus = inZone([at[0] - outward[0] * step, at[1] - outward[1] * step]);
      if (plus !== minus) {
        if (plus) outward = [-outward[0], -outward[1]];
      } else if ((at[0] - middle[0]) * outward[0] + (at[1] - middle[1]) * outward[1] < 0) outward = [-outward[0], -outward[1]];
      const operation = (i.line.OperationType as { value?: unknown } | null)?.value ?? (ti?.line.OperationType as { value?: unknown } | null)?.value;
      const op = typeof operation === 'string' && operation !== 'NOTDEFINED' ? operation : undefined;
      const words = [i.name, i.objectType, i.tag, ti?.name].filter(Boolean).join(' ');
      let dockBy: BuildingDoor['dockBy'];
      if (dockNames.test(words)) dockBy = 'name';
      else if (op === 'ROLLINGUP' && width >= (dock.rollingMinWidth ?? 2)) dockBy = 'operation';
      else if (width >= (dock.minWidth ?? 2.4) && height >= (dock.minHeight ?? 2.4)) dockBy = 'size';
      const r = (v: number) => Math.round(v * 1e6) / 1e6 + 0;
      doors.push({
        id: i.id,
        ...(i.name ? { name: i.name } : {}),
        ...storeyField(e),
        at: [mm(at[0]), mm(at[1])],
        along: [r(along[0]), r(along[1])],
        outward: [r(outward[0]), r(outward[1])],
        width: mm(width),
        height: mm(height),
        sill: mm(bottom),
        ...(op ? { operation: op } : {}),
        ...(ti?.name ? { type: ti.name } : {}),
        dock: dockBy !== undefined,
        ...(dockBy ? { dockBy } : {}),
      });
    }
    progress('plan', elements.length + spaces.length, elements.length + spaces.length);
    overTime('making the plan');

    let backdrop: IfcBackdrop | undefined;
    if (opts.backdrop !== false) {
      const pieces = elements.flatMap((e) => e.pieces);
      backdrop = buildBackdrop(pieces, shift, { ...opts.backdropOptions, onWarning: warn, onProgress: (done, total) => progress('backdrop', done, total) }, (el) => info(el).name ?? info(el).id);
    }
    let triangles = 0;
    for (const e of elements) for (const p of e.pieces) triangles += p.geometry.indices.length / 3;
    return {
      layout: { conveyors: [], stations: [], building: { bounds, storeys, obstacles, doors, zones } },
      ...(backdrop ? { backdrop } : {}),
      schema,
      unit,
      offset,
      ...(georeference ? { georeference } : {}),
      counts: { elements: elements.length, spaces: spaces.length, doors: doors.length, triangles },
      warnings,
    };
  } finally {
    try {
      api.CloseModel(model);
    } catch {
      // Already closed or never opened.
    }
  }
}
