// Animated OpenUSD export: a stage whose loads, vehicles, shuttles and lifts
// move with time samples, one per frame, taken from the same code the 3D view
// draws with (Timeline.seek, Simulation.forEachLoad, the equipment renderers'
// update), so frame k shows exactly what the view shows at start + k / fps.
import { BufferGeometry, Color, Euler, InstancedMesh, Matrix4, Mesh, type Material, type Object3D, Quaternion, Vector3 } from 'three';
import { assertKnownKeys } from '../core/keys.js';
import type { FlowNode } from '../core/load.js';
import type { Simulation } from '../core/simulation.js';
import { recordStates } from '../core/state-recorder.js';
import type { ResourceState, StateSegment } from '../core/states.js';
import { Timeline } from '../core/timeline.js';
import { SCENARIO_LIMITS } from '../scenario/limits.js';
import { scenarioTimeline } from '../scenario/build.js';
import { type BuildContext, type EquipmentRenderer, type EquipmentVisual, defaultRenderers, materialCache } from '../three/equipment.js';
import { toteGeometry } from '../three/loads.js';
import { floorCheck } from '../three/obstacles.js';
import { type Theme, defaultTheme } from '../three/theme.js';
import { nodeAnchor } from './tags.js';
import { packUSDZ } from './zip.js';

/** What an animated export can hold. */
export type UsdKind = 'layout' | 'loads' | 'equipment';
/** Every kind, in the order they are written. */
export const USD_KINDS: readonly UsdKind[] = ['layout', 'loads', 'equipment'];

export interface AnimatedUsdOptions {
  /** Frames (time samples) a second of simulation time, also the stage's timeCodesPerSecond: 1 to 240. Default 30. */
  fps?: number;
  /** First frame, in simulation seconds: 0 or more. Default 0. */
  start?: number;
  /** Last frame at or before this time, in simulation seconds: more than `start`. Default `start` + 60. */
  end?: number;
  /**
   * What to write. `layout`: the equipment that doesn't move (conveyors, racks, stations), once, without time samples.
   * `loads`: every load, one prim each. `equipment`: the moving parts of equipment (vehicles, aisle shuttles, lifts,
   * sorter trays, trucks). Default all three.
   */
  include?: readonly UsdKind[];
  /**
   * Colour vehicles, aisle shuttles and lifts by what they are doing (busy, travel, blocked, idle, off, down) with a
   * `primvars:displayColor` time sample on each frame it changes. Default false: their own colour.
   */
  states?: boolean;
  /** Decimal places of every number written (0 to 12), or `'full'` for exact round-trip values. Default 6 (a micrometre). */
  precision?: number | 'full';
  /** Refuse (RangeError) once the file would be larger than this many bytes. Default 256 MiB. */
  maxBytes?: number;
  /** The run's seed, when the source is a scenario (default: the scenario's own). */
  seed?: number;
  /** The equipment renderers, as `FlowView`'s `renderers` option. Default: the built-in ones. */
  renderers?: readonly EquipmentRenderer[];
  /** Colours, as `FlowView`'s `theme`. Default: the light theme. */
  theme?: Theme;
  /**
   * Write the scenario into the stage, so `importUsd` (`openflow3d/usd/import`) can rebuild it: each node's
   * prim carries its type, its place in the node list and its spec as JSON (`openflow3d:type`,
   * `openflow3d:order`, `openflow3d:spec`), nodes with nothing to draw get a `Scope` under `/World/Logic`, and
   * the rest of the scenario is in `customLayerData.openflow3dScenario`. The source must be a scenario or a Timeline
   * from `scenarioTimeline`, or from `operationsTimeline` (`openflow3d/operations`), whose operations file goes
   * into `customLayerData.openflow3dOperations` beside it, so `importUsd` gives both back. Default false:
   * the stage holds shapes and node ids, not the model's figures.
   */
  scenario?: boolean;
}

/** An animated stage and what is in it. */
export interface AnimatedUsd {
  /** The stage as USDA text (`#usda 1.0`). */
  usda: string;
  /** Its size in bytes (UTF-8). */
  bytes: number;
  /** Frames written: time codes 0 to `frames - 1`. */
  frames: number;
  fps: number;
  /** Simulation time of frame 0 and of the last frame, in seconds. */
  start: number;
  end: number;
  /** Loads written (each was in the system on at least one frame). */
  loads: number;
  /** Moving parts of equipment written with time samples. */
  moving: number;
  /** Parts written once, without time samples. */
  still: number;
  /** Shared shapes (prototypes) the parts and loads reference. */
  prototypes: number;
}

/** What `estimateAnimatedUSD` gives: the size the file would have, without writing it. */
export interface AnimatedUsdEstimate {
  /** About how many bytes the `.usda` would be (an over-estimate, by about 6% to 15% in tests, most for short or small stages; the `.usdz` is a few hundred bytes more). */
  bytes: number;
  frames: number;
  loads: number;
  moving: number;
  still: number;
  /** True when `bytes` is over `maxBytes`, so the export would be refused. */
  overLimit: boolean;
  maxBytes: number;
}

/** A source: a scenario (plain JSON, as for `scenarioTimeline`) or a `Timeline`. */
export type AnimatedUsdSource = Timeline<unknown> | object;

/** State colours (linear RGB from the Gantt chart's light palette). */
const STATE_HEX: Record<ResourceState, number> = {
  busy: 0x257de0,
  blocked: 0xf47230,
  travel: 0x00b894,
  starved: 0xf2a600,
  off: 0xee7fac,
  idle: 0x6a4ce2,
  down: 0xec4647,
};

const DEFAULT_MAX_BYTES = 256 * 1024 * 1024;
const MAX_FRAMES = 1_000_000;
const OPTION_KEYS = ['fps', 'start', 'end', 'include', 'states', 'precision', 'maxBytes', 'seed', 'renderers', 'theme', 'scenario'];
/** Rough bytes of a prim's text besides its samples, for the running size count. */
const PRIM_OVERHEAD = 640;

interface Settings {
  fps: number;
  start: number;
  frames: number;
  kinds: Set<UsdKind>;
  states: boolean;
  fmt: (n: number) => string;
  maxBytes: number;
  renderers: readonly EquipmentRenderer[];
  theme: Theme;
  seed: number | undefined;
  scenario: boolean;
}

function settings(where: string, opts: AnimatedUsdOptions): Settings {
  if (opts === null || typeof opts !== 'object' || Array.isArray(opts)) throw new TypeError(`${where}: options must be an object`);
  assertKnownKeys(opts, OPTION_KEYS, where);
  const fps = opts.fps ?? 30;
  if (typeof fps !== 'number' || !Number.isFinite(fps) || fps < 1 || fps > 240) throw new RangeError(`${where}: fps must be a number from 1 to 240, got ${String(opts.fps)}`);
  const start = opts.start ?? 0;
  if (typeof start !== 'number' || !Number.isFinite(start) || start < 0 || start > SCENARIO_LIMITS.maxDuration)
    throw new RangeError(`${where}: start must be a time in seconds from 0 to ${SCENARIO_LIMITS.maxDuration}, got ${String(opts.start)}`);
  const end = opts.end ?? start + 60;
  if (typeof end !== 'number' || !Number.isFinite(end) || end <= start || end > SCENARIO_LIMITS.maxDuration)
    throw new RangeError(`${where}: end must be a time in seconds after start (${start}) and at most ${SCENARIO_LIMITS.maxDuration}, got ${String(opts.end)}`);
  // The frames at start + k / fps up to end (a hair of rounding allowed, so 0..10 s at 30 fps is 301 frames).
  const frames = Math.floor((end - start) * fps + 1e-9) + 1;
  if (frames > MAX_FRAMES) throw new RangeError(`${where}: ${frames} frames (${end - start} s at ${fps} fps) are more than ${MAX_FRAMES}; lower fps or shorten the range`);
  const include = opts.include ?? USD_KINDS;
  if (!Array.isArray(include) || !include.length || !include.every((k) => USD_KINDS.includes(k as UsdKind)))
    throw new TypeError(`${where}: include must be a non-empty list of ${USD_KINDS.map((k) => `"${k}"`).join(', ')}, got ${JSON.stringify(include)}`);
  const states = opts.states ?? false;
  if (typeof states !== 'boolean') throw new TypeError(`${where}: states must be true or false, got ${String(opts.states)}`);
  const precision = opts.precision ?? 6;
  if (precision !== 'full' && !(typeof precision === 'number' && Number.isInteger(precision) && precision >= 0 && precision <= 12))
    throw new RangeError(`${where}: precision must be a whole number of decimal places from 0 to 12, or 'full', got ${String(opts.precision)}`);
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;
  if (typeof maxBytes !== 'number' || !(maxBytes > 0)) throw new RangeError(`${where}: maxBytes must be a number of bytes > 0, got ${String(opts.maxBytes)}`);
  const renderers = opts.renderers ?? defaultRenderers;
  if (!Array.isArray(renderers) || !renderers.every((r) => typeof r === 'function')) throw new TypeError(`${where}: renderers must be a list of equipment renderer functions`);
  const theme = opts.theme ?? defaultTheme;
  if (!theme || typeof theme !== 'object' || typeof theme.load !== 'number') throw new TypeError(`${where}: theme must be a Theme (such as defaultTheme or darkTheme)`);
  if (opts.seed !== undefined && !(Number.isInteger(opts.seed) && opts.seed >= 0 && opts.seed <= SCENARIO_LIMITS.maxSeed))
    throw new RangeError(`${where}: seed must be a whole number from 0 to ${SCENARIO_LIMITS.maxSeed}, got ${String(opts.seed)}`);
  const scenario = opts.scenario ?? false;
  if (typeof scenario !== 'boolean') throw new TypeError(`${where}: scenario must be true or false, got ${String(opts.scenario)}`);
  return { fps, start, frames, kinds: new Set(include), states, fmt: formatter(precision), maxBytes, renderers, theme, seed: opts.seed, scenario };
}

/** A number as USDA text with the precision asked for; never "-0". */
function formatter(precision: number | 'full'): (n: number) => string {
  if (precision === 'full') return (n) => (n === 0 ? '0' : String(n));
  return (n) => {
    let s = n.toFixed(precision);
    if (s.includes('.') && !s.includes('e')) s = s.replace(/0+$/, '').replace(/\.$/, '');
    return s === '-0' ? '0' : s;
  };
}

class TooBig extends Error {}

/** Running size of what has been written, checked against the limit. */
class Budget {
  bytes = 0;
  frame = 0;
  /** Bytes before the first frame (the layout and shapes). */
  fixed = 0;
  constructor(
    readonly max: number,
    readonly strict: boolean,
  ) {}
  add(n: number): void {
    this.bytes += n;
    // The count is within a few percent: stop only when clearly over (the finished text is measured exactly).
    if (this.strict && this.bytes > this.max * 1.1) throw new TooBig();
  }
}

/**
 * One attribute's samples, keeping only what USD needs to give every frame's
 * value back: the first sample, the last, and both ends of every change.
 * Between two equal samples, linear interpolation gives that value again.
 */
class Track {
  readonly out: string[] = [];
  /** Samples written (kept or only counted). */
  n = 0;
  private prev: string | null = null;
  private prevK = -1;
  private prevWritten = false;
  private lastWritten: string | null = null;
  constructor(
    private readonly budget: Budget,
    private readonly keep: boolean,
  ) {}
  private write(k: number, v: string): void {
    const line = `${k}: ${v}`;
    this.budget.add(line.length + 18);
    this.n++;
    this.lastWritten = v;
    if (this.keep) this.out.push(line);
  }
  push(k: number, v: string): void {
    if (this.prev === null) {
      this.write(k, v);
      this.prevWritten = true;
    } else if (v !== this.prev) {
      if (!this.prevWritten) this.write(this.prevK, this.prev);
      this.write(k, v);
      this.prevWritten = true;
    } else this.prevWritten = false;
    this.prev = v;
    this.prevK = k;
  }
  finish(): void {
    // USD holds the last sample's value after it: a run of equal values at the end needs no closing sample.
    if (this.prev !== null && !this.prevWritten && this.prev !== this.lastWritten) {
      this.write(this.prevK, this.prev);
      this.prevWritten = true;
    }
  }
  /** The one value, when there was only ever one. */
  get constant(): string | null {
    return this.out.length === 1 ? this.out[0]!.slice(this.out[0]!.indexOf(': ') + 2) : null;
  }
}

/** Visibility changes: "invisible" before a prim first appears and after it leaves. */
class Shown {
  readonly out: string[] = [];
  private cur: boolean | null = null;
  constructor(private readonly budget: Budget) {}
  set(k: number, visible: boolean): void {
    if (this.cur === null) {
      // First seen at frame k: hidden from frame 0 until then. Frame 0 always gets a sample, as USD
      // holds the first sample's value before it (a prim shown from the start and hidden later needs it).
      this.cur = k === 0 && visible;
      this.add(0, this.cur);
    }
    if (visible !== this.cur) this.add(k, visible);
    this.cur = visible;
  }
  private add(k: number, v: boolean): void {
    const line = `${k}: "${v ? 'inherited' : 'invisible'}"`;
    this.budget.add(line.length + 18);
    this.out.push(line);
  }
  /** The samples to write: none for a prim shown on every frame. */
  get lines(): string[] {
    return this.out.length === 1 && this.out[0]!.endsWith('"inherited"') ? [] : this.out;
  }
}

interface Part {
  name: string;
  proto: number;
  t: Track;
  q: Track;
  s: Track;
  c: Track;
  vis: Shown;
  /** Seen visible on at least one frame. */
  seen: boolean;
  /** A vehicle, shuttle or lift: written with the moving equipment even if it stood still all along. */
  mover: boolean;
  /** A resource key ("amr/vehicle/2") whose state colours it, with `states`. */
  resource: string | null;
}

interface NodeParts {
  id: string;
  prim: string;
  visual: EquipmentVisual;
  parts: Map<string, Part>;
  /** Mesh → its number in this visual, in the order first seen. */
  meshNo: Map<Object3D, number>;
  names: Map<string, number>;
}

interface LoadPrim {
  id: number;
  kind: string;
  t: Track;
  q: Track;
  s: Track;
  c: Track;
  vis: Shown;
}

const _m = new Matrix4();
const _im = new Matrix4();
const _p = new Vector3();
const _q = new Quaternion();
const _s = new Vector3();
const _e = new Euler(0, 0, 0, 'YZX');
const _c = new Color();
const _ic = new Color();

/** A USD identifier from any text: letters, digits and _, not starting with a digit. */
function ident(s: string): string {
  const x = s.replace(/[^A-Za-z0-9_]/g, '_');
  return /^[A-Za-z_]/.test(x) ? x : `_${x}`;
}

/** A USDA string literal. */
function str(s: string): string {
  return `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/[\u0000-\u001f]/g, ' ')}"`;
}

/** Text (JSON) as a USDA string literal that reads back exactly: quotes, backslashes and control characters escaped. */
function json(s: string): string {
  return `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t').replace(/[\u0000-\u001f]/g, (c) => `\\x${c.charCodeAt(0).toString(16).padStart(2, '0')}`)}"`;
}

/** Make `name` unique among `used` by adding _2, _3, … */
function unique(used: Map<string, number>, name: string): string {
  const n = used.get(name) ?? 0;
  used.set(name, n + 1);
  return n ? `${name}_${n + 1}` : name;
}

/** The colour a mesh shows (its material's, times its instance colour), linear RGB. */
function colorOf(mesh: Mesh, i: number, out: Color): Color {
  const mat = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as (Material & { color?: Color }) | undefined;
  out.set(mat?.color ?? 0xcccccc);
  if (mesh instanceof InstancedMesh && mesh.instanceColor && i >= 0) out.multiply(mesh.getColorAt(i, _ic));
  return out;
}

/** Resource key of instance `i` of a mesh in the built-in shapes, for state colours, or null. */
function resourceOf(mesh: Object3D, i: number): string | null {
  const own = /^fleet:(.+):bodies$/.exec(mesh.name);
  if (own) return `${own[1]}/vehicle/${i}`;
  for (let o: Object3D | null = mesh.parent; o; o = o.parent) {
    const a = /^aisle:(.+):(shuttles|lifts)$/.exec(o.name);
    if (a) return `${a[1]}/${a[2] === 'shuttles' ? 'shuttle' : 'lift'}/${i}`;
    if (o.name === 'carriage') {
      const l = /^lift:(.+)$/.exec(o.parent?.name ?? '');
      if (l) return l[1]!;
    }
  }
  return null;
}

/** Shared shapes, each written once as a prototype and referenced by every part that uses it. */
class Prototypes {
  readonly texts: string[] = [];
  private readonly byGeometry = new Map<BufferGeometry, number>();
  private readonly byText = new Map<string, number>();
  constructor(
    private readonly fmt: (n: number) => string,
    private readonly budget: Budget,
  ) {}
  of(g: BufferGeometry): number {
    const known = this.byGeometry.get(g);
    if (known !== undefined) return known;
    const body = meshText(g, this.fmt);
    let i = this.byText.get(body);
    if (i === undefined) {
      i = this.texts.length;
      const text = `    def Xform "shape${i}"\n    {\n        def Mesh "mesh"\n        {\n${body}        }\n    }\n`;
      this.budget.add(text.length);
      this.texts.push(text);
      this.byText.set(body, i);
    }
    this.byGeometry.set(g, i);
    return i;
  }
}

/** A geometry's triangles as the body of a USD Mesh prim. */
function meshText(g: BufferGeometry, fmt: (n: number) => string): string {
  const pos = g.getAttribute('position');
  const pts: string[] = [];
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < pos.count; i++) {
    const v = [pos.getX(i), pos.getY(i), pos.getZ(i)];
    if (!v.every(Number.isFinite)) throw new RangeError(`exportAnimatedUSD: a shape has a non-finite vertex (index ${i}); USD files can't hold NaN or infinite points`);
    for (let a = 0; a < 3; a++) {
      lo[a] = Math.min(lo[a]!, v[a]!);
      hi[a] = Math.max(hi[a]!, v[a]!);
    }
    pts.push(`(${v.map(fmt).join(', ')})`);
  }
  const idx: number[] = [];
  const index = g.getIndex();
  if (index) for (let i = 0; i + 2 < index.count; i += 3) idx.push(index.getX(i), index.getX(i + 1), index.getX(i + 2));
  else for (let i = 0; i + 2 < pos.count; i += 3) idx.push(i, i + 1, i + 2);
  const pad = '            ';
  return (
    `${pad}float3[] extent = [(${lo.map(fmt).join(', ')}), (${hi.map(fmt).join(', ')})]\n` +
    `${pad}int[] faceVertexCounts = [${idx.length ? Array(idx.length / 3).fill(3).join(', ') : ''}]\n` +
    `${pad}int[] faceVertexIndices = [${idx.join(', ')}]\n` +
    `${pad}point3f[] points = [${pts.join(', ')}]\n` +
    `${pad}uniform token subdivisionScheme = "none"\n`
  );
}

function hasPoints(g: BufferGeometry | undefined): g is BufferGeometry {
  const pos = g?.getAttribute?.('position');
  return !!pos && pos.count >= 3;
}

interface Run {
  s: Settings;
  budget: Budget;
  keep: boolean;
  protos: Prototypes;
  still: NodeParts[];
  moving: NodeParts[];
  loads: Map<number, LoadPrim>;
  loadProto: number;
  times: number[];
  stateLog: StateSegment[] | null;
  /** The scenario's nodes and the rest of it, when it is written into the stage (`scenario: true`). */
  /** Each node's type, position and place in the list (a scenario source), and its spec as JSON with `scenario: true`. */
  info: Map<string, { order: number; type: string; at?: [number, number, number]; json?: string }> | null;
  /** The scenario without its nodes, as JSON (`scenario: true`). */
  rest: string | null;
  /** The operations file of an `operationsTimeline`, as JSON (`scenario: true`). */
  ops?: string;
}

/** Sample one visual on frame k: every mesh, and every instance of an instanced mesh, in world space. */
function sampleVisual(np: NodeParts, k: number, run: Run): void {
  const { s, budget, keep } = run;
  const fmt = s.fmt;
  const visit = (o: Object3D, shown: boolean) => {
    const vis = shown && o.visible;
    if (o instanceof Mesh && hasPoints(o.geometry)) {
      let no = np.meshNo.get(o);
      if (no === undefined) np.meshNo.set(o, (no = np.meshNo.size));
      const inst = o instanceof InstancedMesh;
      const n = inst ? o.instanceMatrix.count : 1;
      for (let i = 0; i < n; i++) {
        const key = inst ? `${no}:${i}` : `${no}`;
        let part = np.parts.get(key);
        let m: Matrix4 = o.matrixWorld;
        let visible = vis && (!inst || i < o.count);
        if (inst) {
          o.getMatrixAt(i, _im);
          m = _m.multiplyMatrices(o.matrixWorld, _im);
        }
        // A part scaled to nothing (a hidden instance) is not drawn.
        if (visible && Math.abs(m.determinant()) < 1e-15) visible = false;
        if (!part) {
          // Not drawn and never seen: wait until it is.
          if (!visible) continue;
          const res = resourceOf(o, i);
          const base = `${ident(o.name.split(':').pop() || (inst ? 'part' : 'mesh'))}_${no}`;
          part = {
            name: unique(np.names, inst ? `${base}_${i}` : base),
            proto: run.protos.of(o.geometry),
            t: new Track(budget, keep),
            q: new Track(budget, keep),
            s: new Track(budget, keep),
            c: new Track(budget, keep),
            vis: new Shown(budget),
            seen: false,
            mover: res !== null,
            resource: s.states && s.kinds.has('equipment') ? res : null,
          };
          budget.add(PRIM_OVERHEAD);
          np.parts.set(key, part);
        }
        part.vis.set(k, visible);
        if (!visible) continue;
        part.seen = true;
        if (!m.elements.every(Number.isFinite)) throw new RangeError(`exportAnimatedUSD: part "${part.name}" of "${np.id}" has a non-finite placement at frame ${k}`);
        m.decompose(_p, _q, _s);
        part.t.push(k, `(${fmt(_p.x)}, ${fmt(_p.y)}, ${fmt(_p.z)})`);
        part.q.push(k, `(${fmt(_q.w)}, ${fmt(_q.x)}, ${fmt(_q.y)}, ${fmt(_q.z)})`);
        part.s.push(k, `(${fmt(_s.x)}, ${fmt(_s.y)}, ${fmt(_s.z)})`);
        if (!part.resource) {
          colorOf(o, inst ? i : -1, _c);
          part.c.push(k, `[(${fmt(_c.r)}, ${fmt(_c.g)}, ${fmt(_c.b)})]`);
        }
      }
    }
    for (const ch of o.children) visit(ch, vis);
  };
  visit(np.visual.object, true);
}

/** Sample every load in the system on frame k, placed as the view's LoadLayer places it (writeMatrix). */
function sampleLoads(sim: Simulation, k: number, run: Run, present: Set<number>): Set<number> {
  const { s, budget, keep } = run;
  const fmt = s.fmt;
  const now = new Set<number>();
  sim.forEachLoad((load, pose) => {
    let lp = run.loads.get(load.id);
    if (!lp) {
      lp = { id: load.id, kind: load.kind, t: new Track(budget, keep), q: new Track(budget, keep), s: new Track(budget, keep), c: new Track(budget, keep), vis: new Shown(budget) };
      budget.add(PRIM_OVERHEAD);
      run.loads.set(load.id, lp);
    }
    if (![pose.x, pose.y, pose.z, pose.yaw, pose.pitch].every(Number.isFinite)) throw new RangeError(`exportAnimatedUSD: load ${load.id} has a non-finite pose at frame ${k} (t = ${sim.time} s)`);
    now.add(load.id);
    lp.vis.set(k, true);
    _e.set(0, -pose.yaw, pose.pitch, 'YZX');
    _q.setFromEuler(_e);
    lp.t.push(k, `(${fmt(pose.x)}, ${fmt(pose.y)}, ${fmt(pose.z)})`);
    lp.q.push(k, `(${fmt(_q.w)}, ${fmt(_q.x)}, ${fmt(_q.y)}, ${fmt(_q.z)})`);
    lp.s.push(k, `(${fmt(load.length * 0.96)}, ${fmt(load.height)}, ${fmt(load.width)})`);
    _c.set(load.color ?? s.theme.load);
    lp.c.push(k, `[(${fmt(_c.r)}, ${fmt(_c.g)}, ${fmt(_c.b)})]`);
  });
  // Loads that have left (or are between holders) since the last frame.
  for (const id of present) if (!now.has(id)) run.loads.get(id)!.vis.set(k, false);
  return now;
}

/** The timeline to sample, and how to put it back. */
function timelineOf(where: string, source: AnimatedUsdSource, s: Settings): Timeline<unknown> {
  if (source instanceof Timeline) {
    if (s.seed !== undefined) throw new TypeError(`${where}: seed only applies to a scenario; a Timeline has its own`);
    return source;
  }
  if (!source || typeof source !== 'object' || Array.isArray(source)) throw new TypeError(`${where}: the source must be a scenario (JSON object) or a Timeline`);
  return scenarioTimeline(source, s.seed !== undefined ? { seed: s.seed } : {}) as Timeline<unknown>;
}

function sample(where: string, source: AnimatedUsdSource, opts: AnimatedUsdOptions, keep: boolean): Run {
  const s = settings(where, opts);
  const tl = timelineOf(where, source, s);
  const budget = new Budget(s.maxBytes, keep);
  const run: Run = { s, budget, keep, protos: new Prototypes(s.fmt, budget), still: [], moving: [], loads: new Map(), loadProto: -1, times: [], stateLog: null, info: null, rest: null };
  // The scenario: the source, or the one a Timeline from scenarioTimeline was built from (checked there either way).
  type Spec = { nodes: (Record<string, unknown> & { id: string; type: string })[] };
  const ctx = source instanceof Timeline ? (tl.context as { spec?: unknown; operations?: unknown } | undefined) : undefined;
  const spec = source instanceof Timeline ? (ctx && typeof ctx === 'object' && ctx.spec && Array.isArray((ctx.spec as Spec).nodes) ? (ctx.spec as Spec) : null) : (source as Spec);
  if (!spec && s.scenario) throw new TypeError(`${where}: scenario: true needs the scenario: give the scenario itself, or a Timeline from scenarioTimeline`);
  if (spec) {
    const { nodes, ...rest } = spec;
    run.info = new Map(nodes.map((n, order) => [n.id, { order, type: n.type, at: nodeAnchor(n), ...(s.scenario ? { json: JSON.stringify(n) } : {}) }]));
    for (const n of run.info.values()) budget.add((n.json?.length ?? 0) * 1.1 + 160);
    if (s.scenario) {
      run.rest = JSON.stringify(rest);
      budget.add(run.rest.length * 1.1 + 64);
      if (ctx?.operations && typeof ctx.operations === 'object') budget.add((run.ops = JSON.stringify(ctx.operations)).length * 1.1 + 64);
    }
  }
  const wantParts = s.kinds.has('layout') || s.kinds.has('equipment');
  // State colours come from a resource-state recorder that has watched since time 0.
  let rec: ReturnType<typeof recordStates> | null = null;
  const hook = (sim: Simulation) => {
    rec = recordStates(sim);
  };
  if (s.states && s.kinds.has('equipment')) {
    tl.onBuild(hook);
    if (tl.time > 0 || !rec) tl.reset();
  }
  try {
    if (s.kinds.has('loads')) run.loadProto = run.protos.of(toteGeometry());
    if (wantParts) {
      const sim = tl.sim;
      const ctx: BuildContext = { theme: s.theme, material: materialCache(), blocked: floorCheck(sim), ceiling: undefined };
      const used = new Map<string, number>();
      for (const node of sim.nodes) {
        for (const r of s.renderers) {
          const v = r(node, ctx);
          if (!v) continue;
          v.object.updateMatrixWorld(true);
          const np: NodeParts = { id: node.id, prim: unique(used, ident(node.id)), visual: v, parts: new Map(), meshNo: new Map(), names: new Map() };
          if (v.update) run.moving.push(np);
          else if (s.kinds.has('layout')) {
            sampleVisual(np, 0, run);
            run.still.push(np);
          }
          break;
        }
      }
    }
    let present = new Set<number>();
    budget.fixed = budget.bytes;
    for (let k = 0; k < s.frames; k++) {
      budget.frame = k;
      const sim = tl.seek(s.start + k / s.fps);
      run.times.push(sim.time);
      for (const np of run.moving) {
        let node: FlowNode;
        try {
          node = sim.node(np.id);
        } catch {
          continue;
        }
        np.visual.update!(node, sim);
        np.visual.object.updateMatrixWorld(true);
        sampleVisual(np, k, run);
      }
      if (s.kinds.has('loads')) present = sampleLoads(sim, k, run, present);
    }
    if (rec) {
      const log = (rec as ReturnType<typeof recordStates>).log();
      run.stateLog = log.segments;
      if (log.dropped) tl.sim.warn(`exportAnimatedUSD: the state log dropped its oldest ${log.dropped} segments; state colours before ${log.segments[0]?.from ?? 0} s are idle`);
    }
  } catch (e) {
    if (e instanceof TooBig) {
      const done = budget.frame + 1;
      // A projection only once a tenth of the frames are in: the first frames hold every prim's start.
      const about = done >= s.frames / 10 ? `, and the whole file would be about ${mb(budget.fixed + ((budget.bytes - budget.fixed) / done) * s.frames)}` : '';
      throw new RangeError(
        `${where}: the file would be larger than maxBytes (${mb(s.maxBytes)}): it passed that at frame ${budget.frame} of ${s.frames}${about}. ` +
          'Lower fps, shorten start..end, leave kinds out with include, use a lower precision, or raise maxBytes (estimateAnimatedUSD gives the size without the limit)',
      );
    }
    throw e;
  } finally {
    if (s.states && s.kinds.has('equipment')) tl.offBuild(hook);
  }
  for (const np of [...run.still, ...run.moving]) for (const p of np.parts.values()) for (const t of [p.t, p.q, p.s, p.c]) t.finish();
  for (const lp of run.loads.values()) for (const t of [lp.t, lp.q, lp.s, lp.c]) t.finish();
  if (run.stateLog) stateColours(run);
  return run;
}

/** Fill state-coloured parts' colour tracks from the recorded state segments, frame by frame. */
function stateColours(run: Run): void {
  const byResource = new Map<string, StateSegment[]>();
  for (const seg of run.stateLog!) {
    let l = byResource.get(seg.resource);
    if (!l) byResource.set(seg.resource, (l = []));
    l.push(seg);
  }
  const fmt = run.s.fmt;
  const text = Object.fromEntries(
    Object.entries(STATE_HEX).map(([k, hex]) => {
      _c.setHex(hex);
      return [k, `[(${fmt(_c.r)}, ${fmt(_c.g)}, ${fmt(_c.b)})]`];
    }),
  ) as Record<ResourceState, string>;
  for (const np of run.moving)
    for (const p of np.parts.values()) {
      if (!p.resource) continue;
      const segs = byResource.get(p.resource) ?? [];
      let j = 0;
      for (let k = 0; k < run.times.length; k++) {
        const t = run.times[k]!;
        // The last segment that has started by t.
        while (j + 1 < segs.length && segs[j + 1]!.from <= t + 1e-9) j++;
        const st: ResourceState = segs[j] && segs[j]!.from <= t + 1e-9 ? segs[j]!.state : 'idle';
        p.c.push(k, text[st]);
      }
      p.c.finish();
    }
}

const mb = (b: number) => `${(b / 1024 / 1024).toFixed(1)} MiB`;

/** A part is still when it never changed and was always shown. */
const isStill = (p: { t: Track; q: Track; s: Track; c: Track; vis: Shown }) => p.t.constant !== null && p.q.constant !== null && p.s.constant !== null && p.c.constant !== null && !p.vis.lines.length;

const OPS = '        uniform token[] xformOpOrder = ["xformOp:translate", "xformOp:orient", "xformOp:scale"]\n';

function samples(type: string, name: string, t: Track | string[]): string {
  return `        ${type} ${name}.timeSamples = {\n${(Array.isArray(t) ? t : t.out).map((l) => `            ${l},\n`).join('')}        }\n`;
}

function primText(name: string, proto: number, body: string): string {
  return `    def Xform ${str(name)} (\n        instanceable = true\n        prepend references = </Prototypes/shape${proto}>\n    )\n    {\n${body}    }\n`;
}

const COLOR_DECL = '        color3f[] primvars:displayColor (\n            interpolation = "constant"\n        )\n';

/** A part or load: still (plain values) or moving (time samples). */
function partBody(p: { t: Track; q: Track; s: Track; c: Track; vis: Shown }, still: boolean, extra: string): string {
  if (still)
    return (
      `        double3 xformOp:translate = ${p.t.constant}\n        quatd xformOp:orient = ${p.q.constant}\n        double3 xformOp:scale = ${p.s.constant}\n${OPS}` +
      `        color3f[] primvars:displayColor = ${p.c.constant} (\n            interpolation = "constant"\n        )\n${extra}`
    );
  return (
    samples('double3', 'xformOp:translate', p.t) +
    samples('quatd', 'xformOp:orient', p.q) +
    samples('double3', 'xformOp:scale', p.s) +
    OPS +
    (p.vis.lines.length ? samples('token', 'visibility', p.vis.lines) : '') +
    COLOR_DECL +
    samples('color3f[]', 'primvars:displayColor', p.c) +
    extra
  );
}

/** Indent a block of prim text one level more. */
const indent = (s: string, by = '    ') => s.replace(/^(?=.)/gm, by);

function group(name: string, children: string[]): string {
  return `    def Xform ${str(name)}\n    {\n${children.map((c) => indent(c)).join('\n')}    }\n`;
}

function stageText(run: Run): { parts: string[]; loads: number; moving: number; still: number } {
  const { s } = run;
  const layout: string[] = [];
  const equipment: string[] = [];
  let moving = 0;
  let still = 0;
  const node = (np: NodeParts, kind: 'layout' | 'equipment'): string | null => {
    const kids: string[] = [];
    for (const p of np.parts.values()) {
      if (!p.seen) continue;
      const fixed = !p.mover && isStill(p);
      if ((fixed ? 'layout' : 'equipment') !== kind) continue;
      if (!s.kinds.has(kind)) continue;
      const extra = p.resource ? `        custom string openflow3d:resource = ${str(p.resource)}\n` : '';
      kids.push(primText(p.name, p.proto, partBody(p, fixed, extra)));
      if (fixed) still++;
      else moving++;
    }
    if (!kids.length) return null;
    return `    def Xform ${str(np.prim)}\n    {\n        custom string openflow3d:node = ${str(np.id)}\n${carried(np.id)}\n${kids.map((c) => indent(c)).join('\n')}    }\n`;
  };
  // A node's prims carry its type and position (a scenario source); with scenario: true its first prim also
  // carries its place in the node list and its spec.
  const tagged = new Set<string>();
  const carried = (id: string): string => {
    const c = run.info?.get(id);
    if (!c) return '';
    const fmt = s.fmt;
    let out = `        custom string openflow3d:type = ${str(c.type)}\n`;
    if (c.at) out += `        custom double3 openflow3d:position = (${c.at.map(fmt).join(', ')})\n`;
    if (tagged.has(id) || c.json === undefined) return out;
    tagged.add(id);
    return `${out}        custom int openflow3d:order = ${c.order}\n        custom string openflow3d:spec = ${json(c.json)}\n`;
  };
  for (const np of [...run.still, ...run.moving]) {
    const l = node(np, 'layout');
    if (l) layout.push(l);
  }
  for (const np of run.moving) {
    const e = node(np, 'equipment');
    if (e) equipment.push(e);
  }
  // Nodes with nothing drawn (sources, sinks, crews' logic) still belong to the scenario.
  const logic: string[] = [];
  if (s.scenario && run.info) {
    const used = new Map<string, number>();
    for (const id of run.info.keys()) {
      if (tagged.has(id)) continue;
      logic.push(`    def Scope ${str(unique(used, ident(id)))}\n    {\n        custom string openflow3d:node = ${str(id)}\n${carried(id)}    }\n`);
    }
  }
  const loads: string[] = [];
  for (const lp of [...run.loads.values()].sort((a, b) => a.id - b.id)) {
    const extra = `        custom int openflow3d:id = ${lp.id}\n        custom string openflow3d:kind = ${str(lp.kind)}\n`;
    loads.push(primText(`load_${lp.id}`, run.loadProto, partBody(lp, false, extra)));
  }
  const last = run.times.length - 1;
  const fps = String(s.fps);
  const head =
    '#usda 1.0\n(\n' +
    '    customLayerData = {\n' +
    '        string generator = "openflow3d animated export"\n' +
    `        double simulationStart = ${run.times[0]}\n` +
    `        double simulationEnd = ${run.times[last]}\n` +
    (run.rest !== null ? `        string openflow3dScenario = ${json(run.rest)}\n` : '') +
    (run.ops ? `        string openflow3dOperations = ${json(run.ops)}\n` : '') +
    '    }\n' +
    '    defaultPrim = "World"\n' +
    `    doc = "Simulation time of time code k: simulationStart + k / timeCodesPerSecond seconds"\n` +
    `    endTimeCode = ${last}\n` +
    `    framesPerSecond = ${fps}\n` +
    '    metersPerUnit = 1\n' +
    '    startTimeCode = 0\n' +
    `    timeCodesPerSecond = ${fps}\n` +
    '    upAxis = "Y"\n' +
    ')\n\n';
  const world: string[] = [];
  if (layout.length) world.push(group('Layout', layout));
  if (equipment.length) world.push(group('Equipment', equipment));
  if (loads.length) world.push(group('Loads', loads));
  if (logic.length) world.push(`    def Scope "Logic"\n    {\n${logic.map((c) => indent(c)).join('\n')}    }\n`);
  const parts = [
    head,
    'def Xform "World" (\n    kind = "assembly"\n)\n{\n',
    world.join('\n'),
    '}\n\n',
    '# Shapes shared by reference: not drawn themselves (a class).\n',
    'class "Prototypes"\n{\n',
    run.protos.texts.join('\n'),
    '}\n',
  ];
  return { parts, loads: loads.length, moving, still };
}

/**
 * The simulation as an animated OpenUSD stage (USDA text): the layout once,
 * and every load and moving part of equipment (vehicles, aisle shuttles,
 * lifts, sorter trays) as a prim whose `xformOp:translate`, `xformOp:orient`
 * and `xformOp:scale` have a time sample for every frame it changes on. A load
 * is `invisible` before it enters and after it leaves. Frame k (time code k)
 * is simulation time `start + k / fps`, taken from the same code the 3D view
 * draws with, so it matches `view.renderAt(start + k / fps)`.
 *
 * Parts and loads reference shared shapes (instanceable references to
 * prototypes), so a shape's points are written once however many use it; the
 * colour of each is its own constant `primvars:displayColor`.
 *
 * ```ts
 * const { usda, bytes } = exportAnimatedUSD(scenario, { start: 600, end: 660, fps: 30 });
 * ```
 *
 * The source is a scenario (built with `scenarioTimeline`) or a `Timeline`,
 * which is left at the last frame. Throws a RangeError, before writing
 * everything, when the file would pass `maxBytes`.
 */
export function exportAnimatedUSD(source: AnimatedUsdSource, opts: AnimatedUsdOptions = {}): AnimatedUsd {
  const run = sample('exportAnimatedUSD', source, opts, true);
  const st = stageText(run);
  const usda = st.parts.join('');
  const bytes = new TextEncoder().encode(usda).length;
  if (bytes > run.s.maxBytes)
    throw new RangeError(`exportAnimatedUSD: the file would be ${mb(bytes)}, larger than maxBytes (${mb(run.s.maxBytes)}). Lower fps, shorten start..end, leave kinds out with include, use a lower precision, or raise maxBytes`);
  return {
    usda,
    bytes,
    frames: run.times.length,
    fps: run.s.fps,
    start: run.times[0]!,
    end: run.times[run.times.length - 1]!,
    loads: st.loads,
    moving: st.moving,
    still: st.still,
    prototypes: run.protos.texts.length,
  };
}

/**
 * The same stage packed as a USDZ file (a zip with the stage stored
 * uncompressed and 64-byte aligned): `scene.usda` is its only file.
 */
export function exportAnimatedUSDZ(source: AnimatedUsdSource, opts: AnimatedUsdOptions = {}): Uint8Array {
  return packUSDZ([['scene.usda', exportAnimatedUSD(source, opts).usda]]);
}

/**
 * About how large `exportAnimatedUSD` would make the file, and whether it
 * would be refused, without keeping the text: it runs the same frames, so it
 * takes as long, but needs little memory.
 */
export function estimateAnimatedUSD(source: AnimatedUsdSource, opts: AnimatedUsdOptions = {}): AnimatedUsdEstimate {
  const run = sample('estimateAnimatedUSD', source, opts, false);
  let loads = run.loads.size;
  let moving = 0;
  let still = 0;
  for (const np of [...run.still, ...run.moving])
    for (const p of np.parts.values()) {
      if (!p.seen) continue;
      // Without the samples kept, a part counts as moving when it had more than one per attribute.
      const one = (t: Track) => t.n <= 1;
      if (np.visual.update && (p.mover || !(one(p.t) && one(p.q) && one(p.s) && one(p.c) && !p.vis.lines.length))) moving++;
      else still++;
    }
  if (!run.s.kinds.has('loads')) loads = 0;
  const bytes = Math.round(run.budget.bytes + 1200);
  return { bytes, frames: run.times.length, loads, moving, still, overLimit: bytes > run.s.maxBytes, maxBytes: run.s.maxBytes };
}
