// Bricks and libraries (openflow3d/library, schema/library-v1.json): a brick is
// a compose fragment with parameters, typed ports and model references; a
// library is a list of bricks. Types, names and limits only: no checks here.
import type { ConnectionSpec, FragmentSpec, InstanceSpec } from '../compose/spec.js';
import type { EquipmentConfidence } from '../scenario/equipment.js';
import type { Point } from '../scenario/spec.js';

/** The `format` of a library file. */
export const LIBRARY_FORMAT = 'openflow3d-library';

/** The library format version this code reads and writes. */
export const LIBRARY_VERSION = 1;

/** The kinds of port a brick can have. */
export const PORT_KINDS = ['flow-in', 'flow-out', 'mount', 'signal'] as const;

/** A kind of port: where loads come in or go out, where another brick is fixed, or a signal. */
export type PortKind = (typeof PORT_KINDS)[number];

/** The value types a brick parameter can have (1.0). `BRICK_PARAM_TYPES` adds `node`. */
export const PARAM_TYPES = ['number', 'integer', 'boolean', 'string'] as const;

/** A value type of a brick parameter (1.0). `BrickParamType` adds `node`. */
export type ParamType = (typeof PARAM_TYPES)[number];

/**
 * Every type a brick parameter can have: the value types and, since 1.4, `node`
 * (the id of a node of the site the brick is placed in). `PARAM_TYPES` and
 * `ParamType` keep their 1.0 lists until 2.0.
 */
export const BRICK_PARAM_TYPES = [...PARAM_TYPES, 'node'] as const;

/** Every type a brick parameter can have, `node` included. */
export type BrickParamType = (typeof BRICK_PARAM_TYPES)[number];

/** The functions a `bind` expression may call. */
export const BRICK_FUNCTIONS = ['min', 'max', 'abs', 'sqrt', 'floor', 'ceil'] as const;

/** The fields a library may have. */
export const LIBRARY_FIELDS = ['$schema', 'format', 'version', 'id', 'title', 'description', 'bricks'] as const;

/** The fields a brick may have (1.0). `BRICK_KEYS` has every field, those added since included. */
export const BRICK_FIELDS = ['$schema', 'id', 'version', 'title', 'description', 'category', 'tags', 'keywords', 'fragment', 'params', 'bind', 'ports', 'models', 'thumbnail', 'signature'] as const;

/** The fields one port may have. */
export const BRICK_PORT_FIELDS = ['id', 'kind', 'key', 'title', 'position', 'heading', 'tolerance', 'port', 'track'] as const;

/** The fields one parameter may have (1.0). `BRICK_PARAM_KEYS` has every field, those added since included. */
export const BRICK_PARAM_FIELDS = ['type', 'title', 'description', 'default', 'minimum', 'maximum', 'enum', 'maxLength'] as const;

/** Every field one parameter may have: `BRICK_PARAM_FIELDS` and, since 1.4, `optional` and `basis` (`BRICK_BASIS_FIELDS`). */
export const BRICK_PARAM_KEYS = [...BRICK_PARAM_FIELDS, 'optional', 'basis'] as const;

/** Every field a brick may have: `BRICK_FIELDS` and, since 1.4, `figures` (`BRICK_FIGURE_FIELDS`). */
export const BRICK_KEYS = [...BRICK_FIELDS, 'figures'] as const;

/** The fields a basis (where a figure comes from) may have. */
export const BRICK_BASIS_FIELDS = ['confidence', 'source', 'date', 'url', 'note'] as const;

/** The fields one of a brick's `figures` may have. */
export const BRICK_FIGURE_FIELDS = ['id', 'title', 'value', 'unit', 'basis'] as const;

/**
 * How good a figure is: an equipment record's `basis.confidence` words
 * (measured on site, from a data sheet, an estimate) and "model", read from
 * the 3D model, which is kept apart from "measured".
 */
export type BrickConfidence = EquipmentConfidence | 'model';

// Every word of BrickConfidence, and only those: a word added to EquipmentConfidence fails to compile here until it is listed.
const CONFIDENCE: { [K in BrickConfidence]: 0 } = { measured: 0, datasheet: 0, estimate: 0, model: 0 };

/** The words a basis's `confidence` may be. */
export const BRICK_CONFIDENCE = Object.keys(CONFIDENCE) as readonly BrickConfidence[];

/** The fields one model reference may have. */
export const BRICK_MODEL_FIELDS = ['path', 'url', 'slot', 'node', 'title'] as const;

/**
 * The most a library and a brick may hold, so a mistake or a hostile file is
 * an issue rather than a run out of memory. The JSON Schema has the same caps.
 */
export const LIBRARY_LIMITS = {
  /** Bricks in a library. */
  maxBricks: 2000,
  /** Nodes in a brick's fragment. */
  maxNodes: 1000,
  /** Characters of a brick's fragment, written as JSON. */
  maxFragmentChars: 1_000_000,
  /** Parameters of a brick. */
  maxParams: 64,
  /** Entries of a parameter's `enum`. */
  maxEnum: 100,
  /** Entries of a brick's `bind`. */
  maxBind: 256,
  /** Ports of a brick. */
  maxPorts: 64,
  /** Model references of a brick. */
  maxModels: 64,
  /** Tags of a brick. */
  maxTags: 32,
  /** Keywords of a brick. */
  maxKeywords: 64,
  /** Characters of an id (library, brick, port), a port key, a category, a tag, a keyword or a model slot. */
  maxId: 64,
  /** Characters of a version. */
  maxVersion: 32,
  /** Characters of a title. */
  maxTitle: 200,
  /** Characters of a description, and of any text of a fragment once its `${param}` are filled in. */
  maxText: 10_000,
  /** Characters of a text parameter's value, default or `enum` entry. */
  maxString: 1000,
  /** Characters of a `bind` expression. */
  maxExpr: 500,
  /** Characters of a `bind` pointer. */
  maxPointer: 500,
  /** Characters of a relative path. */
  maxPath: 1024,
  /** Characters of a URL. */
  maxUrl: 2048,
  /** The furthest a port may be from its brick's origin, metres. */
  maxExtent: 100_000,
  /** The widest tolerance of a port, metres. */
  maxDistance: 10,
} as const;

/**
 * A `node` parameter, typed for TypeScript: `BrickParam.type` says `ParamType`
 * until 2.0, so a brick written in TypeScript gets its node parameters from
 * here. In JSON, write `{ "type": "node" }`.
 */
export function nodeParam(options: { title?: string; description?: string; optional?: boolean } = {}): BrickParam {
  return { ...options, type: 'node' as BrickParamType as ParamType };
}

/**
 * True when `p` is a `node` parameter: `{ type: "node" }`, as `nodeParam`
 * makes it. `p.type === 'node'` does not compile while `BrickParam.type` says
 * `ParamType`; this does, for a parameter from a brick or from any JSON.
 * (A plain boolean, not a type guard: no type of 1.x says `type: "node"`.)
 */
export function isNodeParam(p: unknown): boolean {
  return !!p && typeof p === 'object' && (p as { type?: unknown }).type === 'node';
}

/** The most a brick's `figures` and a basis may hold. */
export const BRICK_BASIS_LIMITS = {
  /** Figures of a brick. */
  maxFigures: 64,
  /** Characters of a basis's `source`, and of its `note`. */
  maxSource: 200,
  /** Characters of a basis's `url`. */
  maxUrl: 500,
} as const;

/**
 * Where a figure comes from: how good it is, and what says so. `source` may
 * be left out only of an estimate. `url` is https and is never fetched.
 */
export interface BrickBasis {
  confidence: BrickConfidence;
  /** What the figure is taken from, like "data sheet DS-12, table 3". At most 200 characters; needed unless `confidence` is "estimate". */
  source?: string;
  /** When, `YYYY-MM-DD`. */
  date?: string;
  /** Where to read the source: an https URL, at most 500 characters, never fetched. */
  url?: string;
  /** Wording that must stay with the figure, like "a maximum". At most 200 characters. */
  note?: string;
}

/** A named figure of a brick (a speed, a cycle time, a capacity) with where it comes from. */
export interface BrickFigure {
  /** Letters, digits, `_` and `-`; different for each figure of the brick. */
  id: string;
  title: string;
  value: number | string;
  /** Like "m/s" or "totes/h". */
  unit?: string;
  basis: BrickBasis;
}

/** Where a brick's figures come from, as `brickProvenance` gives it. */
export interface BrickProvenance {
  id: string;
  version: string;
  /** The brick's named figures ([] for none). */
  figures: BrickFigure[];
  /** The basis of each parameter that has one, by name. */
  params: Record<string, BrickBasis>;
  /** The parameters without a basis. */
  unsourced: string[];
}

/** One parameter of a brick: a JSON Schema property, of the few kinds a brick may use. */
export interface BrickParam {
  /**
   * `node` is the id of a node of the site the brick is placed in, as
   * composing names it (`"pack:bench"`): where the brick sends its loads, or
   * where its orders are released. It has no default. (The type says `ParamType`
   * until 2.0; a library may also give `node`: see `BrickParamType`.)
   */
  type: ParamType;
  /** A short name to show beside the input. */
  title?: string;
  description?: string;
  /** The value when none is given. A parameter without one must be in `required`, or be `optional`. */
  default?: number | boolean | string;
  /**
   * `true`: the parameter may be left out, and then everything that needs its
   * value is left out of the brick too: the field a `bind` entry or a
   * `${name}` text would fill, or that entry of a list. It has no default
   * and is not in `required`.
   */
  optional?: boolean;
  /** The least a number may be. */
  minimum?: number;
  /** The most a number may be. */
  maximum?: number;
  /** The values it may take (numbers or text, of the parameter's type). */
  enum?: (number | string)[];
  /** The longest a text value may be (at most `LIBRARY_LIMITS.maxString`, which is also the default). */
  maxLength?: number;
  /** Where the parameter's numbers come from: its default, minimum, maximum and enum. */
  basis?: BrickBasis;
}

/** A brick's parameters: a JSON Schema of an object, in the subset docs/library.md lists. */
export interface BrickParams {
  type: 'object';
  properties: Record<string, BrickParam>;
  /** The parameters a value must be given for. */
  required?: string[];
  /** May be written, and only as `false`: a value for a parameter the brick does not have is always an error. */
  additionalProperties?: false;
}

/** One value of a brick put where a JSON pointer says: a parameter's value, or an expression of parameters. */
export interface BrickBinding {
  /**
   * An RFC 6901 JSON pointer into the brick, under `/fragment` or `/ports`:
   * `/fragment/nodes/0/path/segments/0/straight`. With `node` or `port` it
   * is a pointer inside that node or port instead: `/path/segments/0/straight`.
   */
  pointer: string;
  /**
   * The id of a node of the fragment: `pointer` then starts at that node
   * (`/speed`). A pointer that starts with `/fragment` is still the whole
   * pointer, and must lead into the node with this id.
   */
  node?: string;
  /** The id of a port of the brick: `pointer` then starts at that port (`/position/0`). A pointer that starts with `/ports` must lead into the port with this id. */
  port?: string;
  /** The parameter whose value goes there. Give this or `expr`. */
  param?: string;
  /** Arithmetic over number parameters whose result goes there: `length + 0.6`. Give this or `param`. */
  expr?: string;
}

/** How far a port may be off and still count as meeting. */
export interface PortTolerance {
  /** Metres. */
  distance: number;
  /** Degrees, 0 to 180. */
  angle: number;
}

/** One port of a brick: where it joins another brick. */
export interface BrickPort {
  /** The port's name in the brick: letters, digits, `_` and `-`. */
  id: string;
  kind: PortKind;
  /** What fits: two ports are compatible when their keys are the same and their kinds pair up. */
  key: string;
  /** A short name to show. */
  title?: string;
  /** Where the port is, [x, y, z] in metres in the brick's own frame. */
  position: Point;
  /** Degrees from +x toward +z. A flow port: the direction of travel. A mount or signal port: pointing out of the brick. */
  heading: number;
  tolerance: PortTolerance;
  /** A flow port: the port of the fragment's own `ports` it stands for. Give this or `track`. */
  port?: string;
  /** A flow port: the track of the fragment it stands for (its start for flow-in, its end for flow-out). Give this or `port`. */
  track?: string;
}

/** A 3D model a brick is drawn with: a reference, never the file's bytes. */
export interface BrickModel {
  /** The file, relative to the folder the library file is in. Give this or `url`. */
  path?: string;
  /** The file kept elsewhere: an http or https URL with no user name or password. Give this or `path`. */
  url?: string;
  /** The model slot it fills, as in a models.json (`load:tote`, `station`). */
  slot?: string;
  /** The node of the fragment it draws, by id. */
  node?: string;
  title?: string;
}

/** A picture of the brick for a catalogue: a reference, never the file's bytes. */
export interface BrickThumbnail {
  path?: string;
  url?: string;
}

/**
 * Where a brick came from, set by `openLibraryBundle` once the bundle's
 * signature is checked. `loadLibrary` drops any `signature` a plain file holds.
 */
export interface BrickSignature {
  /** The short name of the Ed25519 key that signed the bundle (16 hex digits). */
  keyId: string;
  /** SHA-256 of the brick's canonical JSON without `signature` (`brickDigest`). */
  sha256: string;
}

/** A brick: a compose fragment with parameters, ports and model references. */
export interface Brick {
  $schema?: string;
  /** Lower-case letters, digits and `-`. With `version`, it names the brick in a library. */
  id: string;
  /** `MAJOR.MINOR.PATCH`, with an optional `-suffix`. */
  version: string;
  title: string;
  description?: string;
  /** Where a catalogue files it, like "conveyor". */
  category?: string;
  tags?: string[];
  /** Words a catalogue search also matches. */
  keywords?: string[];
  /** The fragment, as `openflow3d/compose` reads it, before the parameters are put in. */
  fragment: FragmentSpec;
  params: BrickParams;
  /** Values put into the fragment and the ports by JSON pointer. */
  bind?: BrickBinding[];
  ports: BrickPort[];
  models: BrickModel[];
  thumbnail?: BrickThumbnail;
  signature?: BrickSignature;
  /** Named figures with where each comes from (at most 64). */
  figures?: BrickFigure[];
}

/** A library file: bricks, each written out or named by its file. */
export interface Library {
  $schema?: string;
  format: typeof LIBRARY_FORMAT;
  version: 1;
  /** Lower-case letters, digits and `-`. */
  id: string;
  title: string;
  description?: string;
  /** Each brick, or the relative path of its .json file (read through `loadLibrary`'s `read`). */
  bricks: (Brick | string)[];
}

/** A library with every brick read: what `loadLibrary` gives. */
export interface LoadedLibrary extends Library {
  bricks: Brick[];
}

/** One problem with a library or a brick, with the path to the field. */
export interface LibraryIssue {
  /** Where, like "bricks[2].ports[0].key". "$" is the file itself. */
  path: string;
  message: string;
}

/** The values of a brick's parameters, by name. */
export type BrickValues = Record<string, number | boolean | string>;

/** A node of the site that an instantiated brick names, through a `node` parameter. */
export interface BrickNodeRef {
  /** The parameter. */
  param: string;
  /** Its value: the node's id in the composed site, like `"pack:bench"`. */
  node: string;
  /** Where the brick names it, in its fragment: `nodes[0].load.dest`. */
  path: string;
}

/** A brick with its parameters filled in: a plain compose fragment and ports in numbers. */
export interface InstantiatedBrick {
  id: string;
  version: string;
  title: string;
  /** Every parameter's value: those given, and the defaults of the rest. */
  values: BrickValues;
  /** The fragment, ready for a site's `fragments`. Every flow port has an entry in its `ports`. */
  fragment: FragmentSpec;
  /** The name the fragment goes under in a site: the same brick, version and values always give the same name. */
  fragmentName: string;
  /** The ports. A flow port's `position` and `heading` are its track's own end, and `port` is set. */
  ports: BrickPort[];
  models: BrickModel[];
  /** The nodes of the site it names through `node` parameters (`instantiateBrick` always gives it, [] for none; optional so an object built by hand as in 1.3 still fits). `nodeRefIssues` and `composeBricks` check them against a site. */
  nodeRefs?: BrickNodeRef[];
  /** The brick's named figures, when it has any. */
  figures?: BrickFigure[];
  /** The basis of each parameter that has one, by name; absent when none has. */
  basis?: Record<string, BrickBasis>;
}

/** An instantiated brick with the id it has, or will have, in a site. */
export interface BrickInstance {
  /** The instance id: the prefix of its node ids in the composed scenario. Letters, digits, `_` and `-`. */
  instance: string;
  brick: InstantiatedBrick;
}

/** Where a brick's origin is, and how it is turned. */
export interface BrickTransform {
  /** [x, y, z] in metres. */
  at: Point;
  /** Degrees about the vertical axis, from +x toward +z; 0 up to 360. */
  rotate: number;
}

/** A brick placed in a site. Treat it as fixed: `nearestSnap` remembers where its ports are. */
export interface PlacedBrick extends BrickInstance, BrickTransform {
  /** The ports already joined to another brick: `nearestSnap` and `meetingPorts` leave them out. */
  taken?: readonly string[];
}

/** Two ports, one on each of two bricks. */
export interface PortPair {
  /** The id of a port of the first brick. */
  portA: string;
  /** The id of a port of the second brick. */
  portB: string;
}

/** What to add to a site to place a brick: `applyPlacement` adds it. */
export interface PlacementEdits {
  /** The fragment to have in the site's `fragments`, and its name. */
  fragment: { name: string; fragment: FragmentSpec };
  /** The entry for the site's `use`. */
  use: InstanceSpec;
  /** The entries for the site's `connect`. Empty for mount ports and for a brick placed on its own. */
  connect: ConnectionSpec[];
}

/** Where a brick goes, and the edits that put it there. */
export interface Placement {
  transform: BrickTransform;
  edits: PlacementEdits;
  /**
   * With `place`'s `meeting` option: every pair of ports the edits join or
   * that stand together, the pair asked for first. `a` is the instance id of
   * the placed brick, `portA` its port and `portB` the new brick's.
   */
  joined?: { a: string; portA: string; portB: string }[];
}

/** The nearest place a dragged brick would click into. */
export interface Snap {
  /** The placed brick it snaps to. */
  a: PlacedBrick;
  /** The port of `a`. */
  portA: string;
  /** The port of the dragged brick. */
  portB: string;
  /** Metres between the two ports before snapping. */
  distance: number;
  /** Where the dragged brick goes so the ports meet. */
  transform: BrickTransform;
}
