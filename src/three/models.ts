import {
  type AnimationClip,
  type AnimationAction,
  AnimationMixer,
  Box3,
  BufferAttribute,
  BufferGeometry,
  Euler,
  type Material,
  Matrix4,
  Mesh,
  Object3D,
  Quaternion,
  type Texture,
  Vector3,
  type WebGLRenderer,
} from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { checkModelSlots } from '../assets/slots.js';
import { checkModelOptions, isModelSource } from '../assets/spec.js';
import { glbProblem } from '../assets/glb-check.js';
import type { FlowNode } from '../core/load.js';
import type { Simulation } from '../core/simulation.js';

/** A model: a URL to a .glb/.gltf file, the file's bytes, or a ready three.js object. */
export type ModelSource = string | ArrayBuffer | Object3D;

/**
 * How a model is fitted to what it stands for.
 * - 'unit': scaled to a 1 × 1 × 1 box with its base at y = 0, centred in x and z.
 *   The renderer then stretches it to the load's or part's size. The default for
 *   loads, shuttles and lift carriages.
 * - 'none': used at its own size in metres (after `scale`). The default for
 *   whole equipment, stations and operators.
 */
export type ModelFit = 'unit' | 'none';

/** Seconds into a clip to show, as a function of the simulation (deterministic: no wall clock). */
export type AnimationDrive = (node: FlowNode, sim: Simulation, clipDuration: number) => number;

export interface ModelSpec {
  src: ModelSource;
  fit?: ModelFit;
  /** Uniform scale, or per axis, applied before fitting (per axis: after `up` and `rotation`, so y is height). */
  scale?: number | [number, number, number];
  /** Turn about y, in degrees. Models should face +x (length along x) and stand on y = 0. */
  rotateY?: number;
  /**
   * The file's up axis. 'z' turns a Z-up model (most CAD, SketchUp, Unreal and IFC
   * exports) upright: file (x, y, z) becomes (x, z, -y). Default 'y' (glTF's own).
   */
  up?: 'y' | 'z';
  /**
   * A full turn in degrees, [x, y, z]: about x, then y, then z (fixed axes, like Blender's
   * "XYZ Euler"). Applied after `up` and before `scale` and `rotateY`.
   */
  rotation?: [number, number, number];
  /** Shift after fitting, in metres (or unit-box units with fit 'unit'). */
  offset?: [number, number, number];
  /**
   * Multiply the model's colours by the load colour. Default true; turn off for textured models,
   * which otherwise look washed out or off-colour. Only load slots (`load`, `load:<kind>`) are
   * tinted: `node:<id>`, `vehicle:<kind>` and the fixed slots always draw the model's own colours,
   * whatever this says.
   */
  tint?: boolean;
  /**
   * Simpler versions for far away: used beyond `distance` metres from the camera.
   * Only load slots (`load`, `load:<kind>`) switch; on other slots it is ignored, with a warning.
   */
  lod?: { distance: number; src: ModelSource | null }[];
  /**
   * Animation to play, driven by simulation time. `states` picks a clip by what a person is
   * doing (crew members: 'walking', 'working', 'idle', ...); others play `clip`.
   */
  animation?: { clip?: string; drive?: AnimationDrive; states?: Record<string, string> };
  /** Other versions of the model (people of another build, say), fitted like `src`; same clip names. */
  variants?: ModelSource[];
  /** Which version a placement shows: 0 is `src`, 1 the first of `variants`. `key` is stable per placement. */
  variant?: (key: number) => number;
  /** Vary each placed copy (skin, height, clothes). Copies share materials: replace one to change it. */
  vary?: (copy: Object3D, key: number) => void;
}

/**
 * Model slots: which model replaces which built-in shape.
 * - `load`: every load; `load:<kind>`: loads of one kind (wins over `load`)
 * - `node:<id>`: the whole visual of one node, placed at its frame
 * - `station`: every station's table and operator; `operator`: the operator only
 * - `aisle.shuttle`, `aisle.lift`: the moving parts of storage aisles
 * - `lift.vertical`: a vertical lift's mast (not the carriage), placed at its foot in its frame
 * - `track.roller`: what repeats every 0.15 m along a roller conveyor, at its real size:
 *   axis along z, centred, the top of the rollers at y = 0 (the running surface);
 *   stretched in z only, to the bed's width
 * - `track.support`: each conveyor support, both legs in one model (across along z,
 *   stretched from the floor to under the bed); replaces the pair of plain legs
 * - `scenery:<name>`: a fixed model that is not equipment (the hall, a mezzanine, a machine
 *   that is not simulated), drawn once at real size at its own place: `offset` is where it
 *   stands in the world, in metres, and `rotateY` its heading
 */
export type ModelSlots = Record<string, ModelSpec | ModelSource>;

/** One mesh of a model, flattened for instancing. */
export interface ModelPart {
  geometry: BufferGeometry;
  material: Material;
  /** The part's place inside the fitted model. */
  matrix: Matrix4;
}

/** A model, loaded and fitted, ready to place or instance. */
export class PreparedModel {
  /** Flattened meshes, for instanced drawing (loads, shuttles, lifts). */
  readonly parts: ModelPart[] = [];
  readonly size = new Vector3();
  readonly far: { distance: number; model: PreparedModel | null }[] = [];
  /** The spec's `variants`, prepared. */
  readonly variants: PreparedModel[] = [];

  constructor(
    /** The fitted model; clone it with `instantiate()` to place it. */
    readonly root: Object3D,
    readonly spec: ModelSpec,
    readonly animations: AnimationClip[],
  ) {
    root.updateMatrixWorld(true);
    new Box3().setFromObject(root).getSize(this.size);
    root.traverse((o) => {
      const m = o as Mesh;
      if (!m.isMesh) return;
      const matrix = m.matrixWorld.clone();
      if (!Array.isArray(m.material)) {
        this.parts.push({ geometry: m.geometry, material: m.material, matrix });
        return;
      }
      // A multi-material mesh: one part per geometry group, each drawing only its own
      // triangles (drawing the whole geometry once per material would double it).
      const groups = m.geometry.groups.length ? m.geometry.groups : [{ start: 0, count: Infinity, materialIndex: 0 }];
      for (const g of groups) {
        const material = m.material[g.materialIndex ?? 0];
        if (material) this.parts.push({ geometry: groupGeometry(m.geometry, g.start, g.count), material, matrix: matrix.clone() });
      }
    });
  }

  get tint(): boolean {
    return this.spec.tint ?? true;
  }

  /** A copy to place in a scene (skinned meshes get their own skeleton). Geometry and materials are shared. */
  instantiate(): Object3D {
    const c = this.animations.length ? cloneSkinned(this.root) : this.root.clone(true);
    c.userData.ownsResources = false;
    return c;
  }

  /**
   * The copy for one placement (`key`: a person, a station): the version `spec.variant`
   * picks, varied by `spec.vary`, with the model it came from (for its clips).
   */
  copyFor(key: number): { object: Object3D; model: PreparedModel } {
    const i = this.spec.variant?.(key) ?? 0;
    const model = (i > 0 && this.variants[i - 1]) || this;
    const object = model.instantiate();
    this.spec.vary?.(object, key);
    return { object, model };
  }

  /** The model to draw at a distance from the camera (this one, a simpler one, or null for the built-in box). */
  atDistance(d: number): PreparedModel | null {
    let m: PreparedModel | null = this;
    for (const f of this.far) if (d >= f.distance) m = f.model;
    return m;
  }
}

/** The triangles of one geometry group as a geometry of its own (attributes shared). */
function groupGeometry(src: BufferGeometry, start: number, count: number): BufferGeometry {
  const g = new BufferGeometry();
  for (const [name, attr] of Object.entries(src.attributes)) g.setAttribute(name, attr);
  const index = src.index;
  if (index) {
    const end = Math.min(index.count, start + count);
    g.setIndex(new BufferAttribute(index.array.slice(start, end), 1));
  } else g.setDrawRange(start, count);
  g.boundingBox = src.boundingBox;
  g.boundingSphere = src.boundingSphere;
  return g;
}

export { MODEL_SLOTS, MODEL_SLOT_PREFIXES, isKnownSlot, checkModelSlots, type ModelSlotIssue } from '../assets/slots.js';

/** Throws a TypeError naming the slot (or caller) and every bad option. */
function assertSpec(spec: unknown, where: string, checkSrc: boolean): void {
  const bad = checkModelOptions(spec, { checkSrc });
  if (bad.length) throw new TypeError(`${where}: ${bad.join('; ')}`);
}

function checkSlot(slot: string): void {
  for (const i of checkModelSlots([slot])) console.warn(`openflow3d: ${i.message}`);
}

/** Only loads switch level of detail; say so rather than ignore `lod` on any other slot. */
function checkLod(slot: string, spec: ModelSpec): void {
  if (!spec.lod?.length || slot === 'load' || slot.startsWith('load:')) return;
  console.warn(`openflow3d: slot "${slot}" has lod set, but only load slots ("load", "load:<kind>") switch level of detail; this slot always shows its full model`);
}

function describeSource(src: ModelSource): string {
  if (typeof src === 'string') return src;
  if (src instanceof ArrayBuffer) return `${src.byteLength} bytes`;
  return src.name ? `object "${src.name}"` : 'object';
}

/**
 * Drives a placed model's animation from simulation time, so the same time
 * always shows the same pose (needed for seeking and video rendering).
 */
export class ModelAnimator {
  private readonly mixer: AnimationMixer;
  private readonly drive: AnimationDrive;
  private action: AnimationAction;
  private duration: number;

  constructor(object: Object3D, private readonly model: PreparedModel) {
    const want = model.spec.animation?.clip;
    const clip = (want ? model.animations.find((c) => c.name === want) : model.animations[0]) ?? null;
    if (!clip) throw new Error(`Model has no animation${want ? ` named "${want}"` : ''}`);
    this.mixer = new AnimationMixer(object);
    this.action = this.mixer.clipAction(clip);
    this.action.play();
    this.duration = clip.duration || 1;
    this.drive = model.spec.animation?.drive ?? defaultDrive;
  }

  update(node: FlowNode, sim: Simulation): void {
    // A person with nothing in front of them stands at ease (the `idle` clip) instead of
    // holding the first frame of the work clip.
    const states = this.model.spec.animation?.states;
    if (states?.idle && !hasWork(node)) return this.poseState('idle', sim.time);
    if (states?.working) return this.poseState('working', this.drive(node, sim, this.duration));
    this.pose(this.drive(node, sim, this.duration));
  }

  /**
   * Show the clip for a state (`spec.animation.states`; the default clip if it has none)
   * at `t` seconds, looping.
   */
  poseState(state: string, t: number): void {
    const name = this.model.spec.animation?.states?.[state];
    const clip = name ? this.model.animations.find((c) => c.name === name) : undefined;
    if (clip && clip !== this.action.getClip()) {
      this.action.stop();
      this.action = this.mixer.clipAction(clip);
      this.action.play();
      this.duration = clip.duration || 1;
    }
    this.pose(((t % this.duration) + this.duration) % this.duration);
  }

  private pose(t: number): void {
    this.action.time = Math.max(0, Math.min(this.duration, t));
    this.mixer.update(0);
  }
}

/** A placed copy of a model (`key`: which placement, for varied models); registers its animator if animated. */
export function place(model: PreparedModel, animators: ModelAnimator[], key = 0): Object3D {
  const { object, model: m } = model.copyFor(key);
  if (model.spec.animation && m.animations.length) animators.push(new ModelAnimator(object, m));
  return object;
}

/** A stable number for a string (an id), to vary placed models. */
export function keyOf(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** True while a node has a load to work on: a station's occupancy, or a port's loads. */
function hasWork(node: FlowNode): boolean {
  const n = node as { occupancy?: number; loads?: unknown[] };
  if (n.occupancy !== undefined) return n.occupancy > 0;
  if (Array.isArray(n.loads)) return n.loads.length > 0;
  return true;
}

/** Default animation drive: loop while the node is busy (stations: while processing), else hold the first frame. */
export const defaultDrive: AnimationDrive = (node, sim, d) => {
  const busy = (node as { busy?: { busyTime(t: number): number; isBusy?: boolean } }).busy;
  const occupancy = (node as { occupancy?: number }).occupancy;
  if (occupancy !== undefined && occupancy === 0) return 0;
  if (busy && occupancy === undefined) return busy.busyTime(sim.time) % d;
  return sim.time % d;
};

/** Options for loading model files. */
export interface ModelLoaderOptions {
  /**
   * Your own configured GLTFLoader, if you need more control: every file is read with it, and
   * nothing is set on it (`meshopt`, `dracoDecoderPath` and `ktx2` are then ignored). This is how
   * a host supplies its own Draco and KTX2 decoders (see docs/assets.md, "Draco and KTX2").
   */
  loader?: GLTFLoader;
  /**
   * Decode meshopt-compressed geometry (EXT_meshopt_compression). Default true;
   * the decoder is inline (no network) and only starts when this is on. It uses
   * WebAssembly, so pages with a strict content security policy need
   * 'wasm-unsafe-eval', or turn this off and use uncompressed files.
   */
  meshopt?: boolean;
  /** Folder with the Draco decoder files, to load Draco-compressed geometry. */
  dracoDecoderPath?: string;
  /** Folder with the Basis transcoder files and a renderer, to load KTX2 textures. */
  ktx2?: { transcoderPath: string; renderer: WebGLRenderer };
}

function normalise(spec: ModelSpec | ModelSource): ModelSpec {
  return typeof spec === 'string' || spec instanceof ArrayBuffer || spec instanceof Object3D ? { src: spec } : spec;
}

const UNIT_SLOTS = new Set(['aisle.shuttle', 'aisle.lift', 'track.support']);

/** The default fit for a slot. */
export function defaultFit(slot: string): ModelFit {
  return slot === 'load' || slot.startsWith('load:') || UNIT_SLOTS.has(slot) ? 'unit' : 'none';
}

/** Fit a raw model into a new root, per the spec. */
export function fitModel(raw: Object3D, spec: ModelSpec, fit: ModelFit): Object3D {
  assertSpec(spec, 'fitModel', false);
  if (fit !== 'unit' && fit !== 'none') throw new TypeError(`fitModel: fit must be "unit" or "none", got ${String(fit)}`);
  const inner = new Object3D();
  if (spec.up === 'z' || spec.rotation) {
    // Turn first, so scale (per axis) and rotateY act on the upright model.
    const turn = new Object3D();
    const deg = Math.PI / 180;
    const r = spec.rotation ?? [0, 0, 0];
    turn.quaternion.setFromEuler(new Euler(r[0] * deg, r[1] * deg, r[2] * deg, 'ZYX'));
    if (spec.up === 'z') turn.quaternion.multiply(new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), -Math.PI / 2));
    turn.add(raw);
    inner.add(turn);
  } else inner.add(raw);
  const s = spec.scale ?? 1;
  if (typeof s === 'number') inner.scale.setScalar(s);
  else inner.scale.set(s[0], s[1], s[2]);
  inner.rotation.y = ((spec.rotateY ?? 0) * Math.PI) / 180;
  inner.updateMatrixWorld(true);
  const root = new Object3D();
  root.add(inner);
  if (fit === 'unit') {
    const box = new Box3().setFromObject(inner);
    const size = box.getSize(new Vector3());
    const c = box.getCenter(new Vector3());
    const k = new Vector3(1 / (size.x || 1), 1 / (size.y || 1), 1 / (size.z || 1));
    // Move base-centre to the origin, then scale to a unit box.
    const wrap = new Object3D();
    root.remove(inner);
    wrap.add(inner);
    inner.position.sub(new Vector3(c.x, box.min.y, c.z));
    wrap.scale.copy(k);
    root.add(wrap);
  }
  const o = spec.offset;
  if (o) root.position.set(o[0], o[1], o[2]);
  const holder = new Object3D();
  holder.add(root);
  holder.updateMatrixWorld(true);
  return holder;
}

/** Models by slot, loaded and fitted. Pass it to FlowView (`models`). */
export class ModelLibrary {
  private readonly bySlot = new Map<string, PreparedModel>();

  set(slot: string, model: PreparedModel): void {
    this.owned = null;
    this.bySlot.set(slot, model);
  }

  get(slot: string): PreparedModel | undefined {
    return this.bySlot.get(slot);
  }

  has(slot: string): boolean {
    return this.bySlot.has(slot);
  }

  get slots(): string[] {
    return [...this.bySlot.keys()];
  }

  /** The model for a load of a kind: `load:<kind>`, else `load`. */
  forLoad(kind: string): PreparedModel | undefined {
    return this.bySlot.get(`load:${kind}`) ?? this.bySlot.get('load');
  }

  /**
   * The model for one load: `load:<kind>:<variant>` when it names a variant in `data.model` (an empty tote and a full
   * one, say) and that slot exists, else `forLoad(kind)`.
   */
  forLoadOf(load: { kind: string; data?: Record<string, unknown> }): PreparedModel | undefined {
    const v = load.data?.model;
    return (typeof v === 'string' ? this.bySlot.get(`load:${load.kind}:${v}`) : undefined) ?? this.forLoad(load.kind);
  }

  /** True if a geometry, material or texture belongs to one of the models (views must not free it). */
  owns(resource: unknown): boolean {
    if (!this.owned) {
      this.owned = new Set();
      const all = new Set<PreparedModel>();
      for (const m of this.bySlot.values()) for (const x of [m, ...m.variants, ...m.far.map((f) => f.model)]) if (x) all.add(x);
      for (const m of all)
        for (const p of m.parts) {
          this.owned.add(p.geometry);
          this.owned.add(p.material);
          for (const v of Object.values(p.material)) if (v && (v as Texture).isTexture) this.owned.add(v);
        }
    }
    return this.owned.has(resource);
  }
  private owned: Set<unknown> | null = null;

  /** Free geometries, materials and textures of every model. Only when no view uses them any more. */
  dispose(): void {
    const seen = new Set<unknown>();
    const free = (x: { dispose(): void } | null | undefined) => {
      if (!x || seen.has(x)) return;
      seen.add(x);
      x.dispose();
    };
    const all = new Set<PreparedModel>();
    for (const m of this.bySlot.values()) for (const x of [m, ...m.variants, ...m.far.map((f) => f.model)]) if (x) all.add(x);
    for (const m of all)
      for (const p of m.parts) {
        free(p.geometry);
        for (const v of Object.values(p.material)) if (v && (v as Texture).isTexture) free(v as Texture);
        free(p.material);
      }
    this.bySlot.clear();
  }
}

/**
 * Load and fit models for slots. Files are fetched once even when several slots use them.
 *
 * ```ts
 * const models = await loadModels({ load: '/models/tote.glb', operator: { src: '/models/picker.glb', animation: {} } });
 * new FlowView({ container, source, models });
 * ```
 */
export async function loadModels(slots: ModelSlots, opts: ModelLoaderOptions = {}): Promise<ModelLibrary> {
  const loader = opts.loader ?? new GLTFLoader();
  if (!opts.loader) {
    if (opts.meshopt ?? true) {
      const { MeshoptDecoder } = await import('three/examples/jsm/libs/meshopt_decoder.module.js');
      loader.setMeshoptDecoder(MeshoptDecoder);
    }
    // Loaded only when asked for: these modules need decoder files and do work at import time.
    if (opts.dracoDecoderPath) {
      const { DRACOLoader } = await import('three/examples/jsm/loaders/DRACOLoader.js');
      loader.setDRACOLoader(new DRACOLoader().setDecoderPath(opts.dracoDecoderPath));
    }
    if (opts.ktx2) {
      const k = opts.ktx2;
      if (typeof k.transcoderPath !== 'string' || !k.renderer || typeof k.renderer !== 'object')
        throw new TypeError('loadModels: ktx2 needs { transcoderPath: string, renderer: the WebGLRenderer the models are drawn with }');
      const { KTX2Loader } = await import('three/examples/jsm/loaders/KTX2Loader.js');
      loader.setKTX2Loader(new KTX2Loader().setTranscoderPath(opts.ktx2.transcoderPath).detectSupport(opts.ktx2.renderer));
    }
  }
  const files = new Map<ModelSource, Promise<{ scene: Object3D; animations: AnimationClip[] }>>();
  // The parser's own errors for a damaged file ("Unterminated string in JSON", "offset is out of bounds") don't say so.
  const corrupt = (e: unknown): never => {
    if (e instanceof SyntaxError || e instanceof RangeError)
      throw new Error(`not a valid glTF/GLB file (truncated or corrupt?): ${e.message}`, { cause: e });
    throw e;
  };
  const read = (src: ModelSource) => {
    let p = files.get(src);
    if (!p) {
      if (src instanceof Object3D) p = Promise.resolve({ scene: src, animations: (src.animations ?? []) as AnimationClip[] });
      else if (typeof src === 'string') p = loader.loadAsync(src).then((g) => ({ scene: g.scene, animations: g.animations }), corrupt);
      else {
        const bad = glbProblem(new Uint8Array(src));
        p = bad ? Promise.reject(new Error(bad)) : loader.parseAsync(src, '').then((g) => ({ scene: g.scene, animations: g.animations }), corrupt);
      }
      files.set(src, p);
    }
    return p;
  };
  const prepare = async (spec: ModelSpec, fit: ModelFit, src: ModelSource): Promise<PreparedModel> => {
    const raw = await read(src);
    // Each slot fits its own copy: the same file can be fitted differently.
    const copy = raw.animations.length ? cloneSkinned(raw.scene) : raw.scene.clone(true);
    return new PreparedModel(fitModel(copy, spec, fit), spec, raw.animations);
  };

  if (!slots || typeof slots !== 'object' || Array.isArray(slots)) throw new TypeError('loadModels: slots must be an object of slot: model');
  // Check every slot's options before loading anything.
  for (const [slot, given] of Object.entries(slots)) assertSpec(isModelSource(given) ? { src: given } : given, `model slot "${slot}"`, true);
  const lib = new ModelLibrary();
  await Promise.all(
    Object.entries(slots).map(async ([slot, given]) => {
      checkSlot(slot);
      const spec = normalise(given);
      checkLod(slot, spec);
      const fit = spec.fit ?? defaultFit(slot);
      // Name the slot and file in errors: a bare loader error doesn't say which of many failed.
      const named = async (src: ModelSource, as: ModelSpec = spec): Promise<PreparedModel> => {
        try {
          return await prepare(as, fit, src);
        } catch (e) {
          throw new Error(`slot "${slot}" (${describeSource(src)}): ${e instanceof Error ? e.message : String(e)}`, { cause: e });
        }
      };
      const model = await named(spec.src);
      checkClips(slot, model);
      for (const f of [...(spec.lod ?? [])].sort((a, b) => a.distance - b.distance)) {
        model.far.push({ distance: f.distance, model: f.src === null ? null : await named(f.src, { ...spec, lod: undefined }) });
      }
      for (const v of spec.variants ?? []) model.variants.push(await named(v));
      lib.set(slot, model);
    }),
  );
  return lib;
}

/** The clips `animation` names must be in the model: a missing one throws; a model with no clips at all warns (it stays still). */
function checkClips(slot: string, m: PreparedModel): void {
  const a = m.spec.animation;
  if (!a) return;
  const names = m.animations.map((c) => c.name);
  if (!names.length) return console.warn(`openflow3d: slot "${slot}" has animation set, but its model has no clips; it stays still`);
  const miss = (c: string | undefined) => c !== undefined && !names.includes(c) && `slot "${slot}": animation clip "${c}" is not in the model (its clips: ${names.join(', ')})`;
  const bad = miss(a.clip);
  if (bad) throw new Error(bad);
  // A state without its clip shows the default clip.
  for (const c of Object.values(a.states ?? {})) if (miss(c)) console.warn(`openflow3d: ${miss(c)}`);
}

/** Wrap ready three.js objects as a library without any loading (synchronous). */
export function modelLibrary(slots: Record<string, ModelSpec & { src: Object3D }>): ModelLibrary {
  const lib = new ModelLibrary();
  for (const [slot, spec] of Object.entries(slots)) {
    assertSpec(spec, `modelLibrary slot "${slot}"`, false);
    if (!(spec.src instanceof Object3D)) throw new TypeError(`modelLibrary slot "${slot}": src must be a three.js Object3D (use loadModels for files), got ${typeof spec.src}`);
    checkSlot(slot);
    checkLod(slot, spec);
    const fit = spec.fit ?? defaultFit(slot);
    const model = new PreparedModel(fitModel(spec.src.clone(true), spec, fit), spec, (spec.src.animations ?? []) as AnimationClip[]);
    checkClips(slot, model);
    for (const f of [...(spec.lod ?? [])].sort((a, b) => a.distance - b.distance)) {
      if (f.src !== null && !(f.src instanceof Object3D)) throw new Error('modelLibrary: LOD sources must be Object3D or null');
      model.far.push({ distance: f.distance, model: f.src === null ? null : new PreparedModel(fitModel(f.src.clone(true), spec, fit), spec, []) });
    }
    for (const v of spec.variants ?? []) {
      if (!(v instanceof Object3D)) throw new Error('modelLibrary: variants must be Object3D');
      model.variants.push(new PreparedModel(fitModel(cloneSkinned(v), spec, fit), spec, (v.animations ?? []) as AnimationClip[]));
    }
    lib.set(slot, model);
  }
  return lib;
}
