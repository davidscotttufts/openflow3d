// Imported models in a FlowView (`openflow3d/three/imported`): a model that
// covers nodes (their built-in shapes step aside while it shows, and come back
// if it fails), whole-plant models in tiles with a far stand-in, and merging
// static meshes by material. Opt-in: no page script imports this file.
import { type BufferGeometry, type Intersection, type Material, type Mesh, Group, Object3D, type Texture } from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { glbProblem } from '../assets/glb-check.js';
import { type BatchOrigin, batchHitId, batchStatic } from './batch.js';
import { type ModelSpec, fitModel } from './models.js';
import type { FlowView } from './view.js';
import { type TileBounds, type TileEntry, type TileLimits, type TileManifest, distanceToBox, farShown, readTileManifest, selectTiles, tileLimits, tilesBounds } from './tiles.js';

export {
  type TileBounds,
  type TileEntry,
  type TileManifest,
  type TileLimits,
  type TileManifestIssue,
  type TileSelection,
  TILE_MANIFEST_SCHEMA,
  MAX_MANIFEST_TILES,
  tileManifestJsonSchema,
  checkTileManifest,
  readTileManifest,
  tileLimits,
  distanceToBox,
  tilesBounds,
  selectTiles,
  farShown,
} from './tiles.js';

/** Which node a part of an imported model stands for, or null/undefined for none. */
export type NodeOf = (object: Object3D) => string | null | undefined;

/** Where an imported model goes: the same options as a model slot's (metres, +y up). */
export type ImportedPlacement = Pick<ModelSpec, 'scale' | 'rotateY' | 'up' | 'rotation' | 'offset'>;

/** Loading options shared by imported models and plant tiles. */
export interface ImportedLoadOptions {
  /** Your own configured GLTFLoader. */
  loader?: GLTFLoader;
  /** Decode meshopt-compressed files (as `loadModels`). Default true; ignored with `loader`. */
  meshopt?: boolean;
  /**
   * Which node each part stands for. Default: the nearest `userData.nodeId` string up the
   * tree, which is where glTF `extras: { "nodeId": "..." }` lands. Parts with a node are
   * picked as that node (tooltip, `pick` event) like its built-in shapes.
   */
  nodeOf?: NodeOf;
  /** Merge static meshes that share a material into one geometry per material (see `mergeByMaterial`). Default false. */
  merge?: boolean | { cell?: number };
  /** Called when something fails to load (it is also logged). */
  onError?: (error: Error) => void;
}

/** An imported model for `importModel`. */
export interface ImportedModelSpec extends ImportedPlacement, ImportedLoadOptions {
  /** A URL of a .glb/.gltf file, its bytes, or a ready three.js object (used as a copy; its geometry stays yours). */
  src: string | ArrayBuffer | Object3D;
  /**
   * Nodes this model draws: their built-in shapes step aside when it has loaded, and
   * come back if it fails to load or is disposed (unless another imported model covers them).
   */
  covers?: readonly string[];
}

/** What `mergeByMaterial` did. */
export interface MergeResult {
  /** The merged meshes (one per material, per cell); each carries its node ids for picking. */
  group: Group;
  /** Meshes merged away. */
  merged: number;
  /** Draw calls after merging. */
  batches: number;
}

/** The default `nodeOf`: the nearest `userData.nodeId` string from the object up. */
export const nodeIdOf: NodeOf = (object) => {
  for (let o: Object3D | null = object; o; o = o.parent) if (typeof o.userData.nodeId === 'string' && o.userData.nodeId) return o.userData.nodeId;
  return null;
};

/** The node a ray hit on an imported model (merged or not) stands for, or null. */
export function importedNodeAt(hit: Pick<Intersection, 'object' | 'faceIndex' | 'instanceId'>): string | null {
  const merged = batchHitId(hit.object, hit.faceIndex, hit.instanceId);
  if (merged) return merged;
  return nodeIdOf(hit.object) ?? null;
}

/**
 * Merge the static meshes under `root` that share a material into one geometry per
 * material (per `cell`-metre square; default one cell for everything), in place. Each
 * merged mesh remembers which triangles came from which node (`nodeOf`, default
 * `userData.nodeId`), so picking still finds the node (`importedNodeAt`, and the view's
 * own picking when the model is under `view.equipment`). Transparent, skinned, morphing
 * and multi-material meshes, and meshes with children, are left as they are. Merged
 * copies keep position, normal, uv, uv1 and colour. `keep(geometry)` true keeps a source
 * geometry undisposed (yours).
 */
export function mergeByMaterial(root: Object3D, opts: { nodeOf?: NodeOf; cell?: number; keep?: (g: BufferGeometry) => boolean } = {}): MergeResult {
  const nodeOf = opts.nodeOf ?? nodeIdOf;
  const cell = opts.cell ?? Infinity;
  if (!(cell > 0)) throw new RangeError(`mergeByMaterial: cell must be a number of metres > 0, got ${String(cell)}`);
  // Work in root's own frame (as if root stood at the origin), so the merged meshes can sit under it.
  root.matrixWorld.identity();
  for (const c of root.children) c.updateMatrixWorld(true);
  const leaves: { id: string; object: Object3D; static: boolean }[] = [];
  root.traverse((o) => {
    if ((o as Mesh).isMesh && !o.children.length) leaves.push({ id: nodeOf(o) ?? '', object: o, static: true });
  });
  const res = batchStatic(leaves, { cell, keep: opts.keep });
  root.updateMatrixWorld(true);
  res.group.name = 'merged-by-material';
  root.add(res.group);
  return res;
}

/** A loaded model's GPU objects, freed once. `own` false: only geometries made here (merged) are freed. */
function freeTree(root: Object3D, own: boolean, made: WeakSet<object>): void {
  const seen = new Set<object>();
  const free = (x: { dispose(): void } | null | undefined) => {
    if (!x || seen.has(x)) return;
    seen.add(x);
    x.dispose();
  };
  root.traverse((o) => {
    const m = o as Mesh;
    if (m.geometry && (own || made.has(m.geometry))) free(m.geometry);
    if (!own) return;
    const mats: Material[] = Array.isArray(m.material) ? m.material : m.material ? [m.material] : [];
    for (const mat of mats) {
      for (const v of Object.values(mat)) if (v && (v as Texture).isTexture) free(v as Texture);
      free(mat);
    }
    if ((m as { isInstancedMesh?: boolean }).isInstancedMesh) (m as unknown as { dispose(): void }).dispose();
  });
}

async function makeLoader(opts: ImportedLoadOptions): Promise<GLTFLoader> {
  if (opts.loader) return opts.loader;
  const loader = new GLTFLoader();
  if (opts.meshopt ?? true) {
    const { MeshoptDecoder } = await import('three/examples/jsm/libs/meshopt_decoder.module.js');
    loader.setMeshoptDecoder(MeshoptDecoder);
  }
  return loader;
}

async function readObject(src: string | ArrayBuffer | Object3D, loader: () => Promise<GLTFLoader>): Promise<Object3D> {
  if (src instanceof Object3D) return src.clone(true);
  if (typeof src === 'string') return (await (await loader()).loadAsync(src)).scene;
  if (!(src instanceof ArrayBuffer)) throw new TypeError(`importModel: src must be a URL, an ArrayBuffer or an Object3D, got ${src === null ? 'null' : typeof src}`);
  const bad = glbProblem(new Uint8Array(src));
  if (bad) throw new Error(bad);
  return (await (await loader()).parseAsync(src, '')).scene;
}

/** Tag every mesh with its node (`userData.nodeId`) so the view picks it as that node; the ids found. */
function tagNodes(root: Object3D, nodeOf: NodeOf): Set<string> {
  const ids = new Set<string>();
  root.traverse((o) => {
    if (!(o as Mesh).isMesh) return;
    const id = nodeOf(o);
    if (typeof id === 'string' && id) {
      o.userData.nodeId = id;
      ids.add(id);
    }
  });
  return ids;
}

/** Meshes under `root` that draw node `id` (merged meshes included). */
function meshesFor(root: Object3D, id: string): Mesh[] {
  const out: Mesh[] = [];
  root.traverse((o) => {
    if (!(o as Mesh).isMesh) return;
    const b = o.userData.batch as BatchOrigin | undefined;
    if (b ? b.ids.includes(id) : o.userData.nodeId === id) out.push(o as Mesh);
  });
  return out;
}

// ------------------------------------------------------------ covers

/** How many live imported models cover each node, per view. */
const claims = new WeakMap<FlowView, Map<string, number>>();

const viewLive = (view: FlowView): boolean => !(view as unknown as { disposed?: boolean }).disposed;

/** The ids that are nodes of the view's simulation; the rest are warned about once. */
function knownNodes(view: FlowView, ids: readonly string[], who: string): string[] {
  const ok: string[] = [];
  const unknown: string[] = [];
  for (const id of ids) {
    try {
      view.sim.node(id);
      ok.push(id);
    } catch {
      unknown.push(id);
    }
  }
  if (unknown.length) console.warn(`openflow3d: ${who} covers ${unknown.map((u) => `"${u}"`).join(', ')}, not nodes of the view's simulation; ignored`);
  return ok;
}

function claim(view: FlowView, ids: readonly string[]): void {
  if (!ids.length || !viewLive(view)) return;
  let m = claims.get(view);
  if (!m) claims.set(view, (m = new Map()));
  for (const id of ids) m.set(id, (m.get(id) ?? 0) + 1);
  view.setNodeDrawing(ids.filter((id) => view.nodeDrawing(id) === 'built-in'), 'imported');
}

/** Give up a claim (`held`), and bring back built-in shapes for nodes no live model covers any more. */
function release(view: FlowView, ids: readonly string[], held: boolean): void {
  if (!ids.length || !viewLive(view)) return;
  const m = claims.get(view);
  const back: string[] = [];
  for (const id of ids) {
    const n = (m?.get(id) ?? 0) - (held ? 1 : 0);
    if (n > 0) m!.set(id, n);
    else {
      m?.delete(id);
      if (view.nodeDrawing(id) === 'imported') back.push(id);
    }
  }
  if (back.length) view.setNodeDrawing(back, 'built-in');
}

/** Draw again if the view is paused (a model that arrives later would otherwise wait for the next frame). */
function redraw(view: FlowView): void {
  if (viewLive(view) && !view.playing) view.renderAt(view.time);
}

const fail = (opts: ImportedLoadOptions, what: string, e: unknown): Error => {
  const err = e instanceof Error ? e : new Error(String(e));
  const named = new Error(`${what}: ${err.message}`, { cause: err });
  console.warn(`openflow3d: ${named.message}`);
  opts.onError?.(named);
  return named;
};

const describeSrc = (src: ImportedModelSpec['src']): string => (typeof src === 'string' ? src : src instanceof ArrayBuffer ? `${src.byteLength} bytes` : src?.name ? `object "${src.name}"` : 'object');

// ------------------------------------------------------------ one imported model

/** An imported model in a view (from `importModel`). */
export class ImportedModel {
  /** Holds the model, under `view.equipment` (so the view picks its parts as their nodes). */
  readonly root = new Group();
  /** 'loading', then 'ready' or 'failed'. */
  status: 'loading' | 'ready' | 'failed' | 'disposed' = 'loading';
  /** Why it failed, when it did. */
  error: Error | null = null;
  /** Node ids found in the model's parts (`nodeOf`). */
  readonly nodes = new Set<string>();
  /** Settles when the model has loaded or failed (it never rejects: see `status` and `error`). */
  readonly ready: Promise<void>;
  /** The nodes it covers that the view has. */
  readonly covers: readonly string[];
  /** Meshes merged away when `merge` was on. */
  merged: MergeResult | null = null;
  private claimed = false;
  private readonly own: boolean;
  private readonly made = new WeakSet<object>();

  constructor(
    readonly view: FlowView,
    spec: ImportedModelSpec,
  ) {
    if (!spec || typeof spec !== 'object') throw new TypeError('importModel: spec must be an object with src');
    if (spec.covers !== undefined && !(Array.isArray(spec.covers) && spec.covers.every((c) => typeof c === 'string'))) throw new TypeError('importModel: covers must be a list of node ids');
    const { src, covers: _c, loader: _l, meshopt: _m, nodeOf: _n, merge: _g, onError: _e, ...placement } = spec;
    // Check the placement now: a bad option is the caller's mistake, not a load failure.
    fitModel(new Object3D(), { src: new Object3D(), ...placement }, 'none');
    this.own = !(src instanceof Object3D);
    this.covers = knownNodes(view, spec.covers ?? [], `imported model (${describeSrc(src)})`);
    this.root.name = 'imported';
    view.equipment.add(this.root);
    this.ready = this.load(spec, placement);
  }

  private async load(spec: ImportedModelSpec, placement: ImportedPlacement): Promise<void> {
    let raw: Object3D;
    try {
      raw = await readObject(spec.src, () => makeLoader(spec));
    } catch (e) {
      if (this.status === 'disposed') return;
      this.status = 'failed';
      this.error = fail(spec, `imported model (${describeSrc(spec.src)}) failed to load`, e);
      release(this.view, this.covers, false);
      redraw(this.view);
      return;
    }
    if (this.status === 'disposed') {
      if (this.own) freeTree(raw, true, this.made);
      return;
    }
    const fitted = fitModel(raw, { src: raw, ...placement }, 'none');
    for (const id of tagNodes(fitted, spec.nodeOf ?? nodeIdOf)) this.nodes.add(id);
    this.root.add(fitted);
    if (spec.merge) {
      const own = this.own;
      this.merged = mergeByMaterial(this.root, { cell: typeof spec.merge === 'object' ? spec.merge.cell : undefined, keep: () => !own });
      this.merged.group.traverse((o) => {
        const m = o as Mesh;
        if (m.isMesh && !(m as { isInstancedMesh?: boolean }).isInstancedMesh) this.made.add(m.geometry);
      });
    }
    this.status = 'ready';
    this.claimed = true;
    claim(this.view, this.covers);
    redraw(this.view);
  }

  /** The node a ray hit on this model stands for, or null. */
  nodeAt(hit: Pick<Intersection, 'object' | 'faceIndex' | 'instanceId'>): string | null {
    return importedNodeAt(hit);
  }

  /** The meshes that draw node `id` (merged meshes hold several nodes). */
  meshesOf(id: string): Mesh[] {
    return meshesFor(this.root, id);
  }

  /** Remove the model, free what it loaded, and bring back covered nodes' built-in shapes (unless another model covers them). */
  dispose(): void {
    if (this.status === 'disposed') return;
    const was = this.status;
    this.status = 'disposed';
    this.root.removeFromParent();
    freeTree(this.root, this.own, this.made);
    if (was !== 'failed') release(this.view, this.covers, this.claimed);
    redraw(this.view);
  }
}

/**
 * Add an imported model to a view. Nodes in `covers` have their built-in shapes put aside
 * (`view.setNodeDrawing(ids, 'imported')`) once it has loaded, and brought back if it fails
 * or is disposed. Pass the same ids as the view's `drawnByModel` to have them aside from the
 * first frame instead (a failure still brings them back).
 *
 * ```ts
 * const hall = importModel(view, { src: '/models/hall.glb', covers: ['in1', 'c1', 'c2'], merge: true });
 * await hall.ready;
 * ```
 */
export function importModel(view: FlowView, spec: ImportedModelSpec): ImportedModel {
  return new ImportedModel(view, spec);
}

/** Several imported models at once (`models[i].covers` each). */
export function importModels(view: FlowView, specs: readonly ImportedModelSpec[]): ImportedModel[] {
  if (!Array.isArray(specs)) throw new TypeError('importModels: specs must be a list of imported models');
  return specs.map((s) => new ImportedModel(view, s));
}

// ------------------------------------------------------------ whole-plant tiles

/** Options for `loadPlantTiles`. */
export interface PlantTilesOptions extends ImportedLoadOptions {
  /** Base for relative tile and far-model URLs. Default the manifest's URL, when it was given as one. */
  baseUrl?: string;
  /** Override the manifest's `enter`, `exit` and `maxTiles`. */
  limits?: Partial<TileLimits>;
  /** More nodes the plant model draws (with the manifest's `covers`). */
  covers?: readonly string[];
  /** Tiles loading at once. Default 2. */
  concurrency?: number;
  /** Load one file (tile or far model) yourself, e.g. from a cache; default the GLTFLoader. */
  load?: (url: string, signal: AbortSignal) => Promise<Object3D>;
  /** Called when tiles come or go, or the far model shows or hides. */
  onChange?: (tiles: PlantTiles) => void;
}

interface HeldTile {
  entry: TileEntry;
  object: Object3D | null;
  abort: AbortController;
}

/**
 * A whole-plant model in tiles (from `loadPlantTiles`): tiles near the camera are loaded
 * and far ones let go, at most `maxTiles` at once, and a far model stands in for the whole
 * plant from a distance. Follows the camera every frame and when it moves while paused.
 */
export class PlantTiles {
  /** Holds the far model and the tiles, under `view.equipment`. */
  readonly root = new Group();
  /** Settles when the manifest (and the far model, if any) have loaded or failed. */
  readonly ready: Promise<void>;
  manifest: TileManifest | null = null;
  limits: TileLimits | null = null;
  /** The manifest's or the far model's failure, if any. */
  error: Error | null = null;
  /** Tiles that failed to load, by id (tried again once the camera has gone beyond `exit` and come back). */
  readonly failed = new Map<string, Error>();
  /** The nodes it covers that the view has. */
  covers: readonly string[] = [];
  private readonly held = new Map<string, HeldTile>();
  /** The box around every tile (the manifest does not change). */
  private box: TileBounds | null = null;
  /** Where the tiles were last chosen for, and whether they must be chosen again though the camera has not moved (a tile came, failed or waits its turn). */
  private chosenAt: { x: number; y: number; z: number } | null = null;
  private dirty = true;
  private far: Object3D | null = null;
  private farMode = false;
  private farFailed = false;
  private claimed = false;
  private disposed = false;
  private readonly offs: (() => void)[] = [];
  private readonly made = new WeakSet<object>();
  private readonly loadFile: (url: string, signal: AbortSignal) => Promise<Object3D>;
  private base: string | undefined;

  constructor(
    readonly view: FlowView,
    manifest: TileManifest | string,
    private readonly opts: PlantTilesOptions = {},
  ) {
    if (opts.concurrency !== undefined && !(Number.isInteger(opts.concurrency) && opts.concurrency >= 1)) throw new RangeError(`loadPlantTiles: concurrency must be a whole number >= 1, got ${String(opts.concurrency)}`);
    if (opts.limits) tileLimits({}, opts.limits);
    this.root.name = 'plant-tiles';
    view.equipment.add(this.root);
    let gl: Promise<GLTFLoader> | null = null;
    this.loadFile = opts.load ?? (async (url) => (await (await (gl ??= makeLoader(opts))).loadAsync(url)).scene);
    this.base = opts.baseUrl ?? (typeof manifest === 'string' ? manifest : undefined);
    this.ready = this.start(manifest);
  }

  private url(u: string): string {
    if (!this.base) return u;
    try {
      return new URL(u, new URL(this.base, globalThis.location?.href ?? 'http://localhost/')).href;
    } catch {
      return u;
    }
  }

  private async start(src: TileManifest | string): Promise<void> {
    try {
      const raw: unknown = typeof src === 'string' ? await (await fetch(src)).json() : src;
      this.manifest = readTileManifest(raw);
      this.limits = tileLimits(this.manifest, this.opts.limits);
    } catch (e) {
      this.error = fail(this.opts, `plant tiles (${typeof src === 'string' ? src : 'manifest'})`, e);
      release(this.view, knownNodes(this.view, this.opts.covers ?? [], 'plant tiles'), false);
      return;
    }
    if (this.disposed) return;
    this.covers = knownNodes(this.view, [...new Set([...(this.manifest.covers ?? []), ...(this.opts.covers ?? [])])], 'plant tiles');
    const view = this.view;
    this.offs.push(view.on('frame', () => this.update()));
    const onMove = () => {
      if (this.update()) redraw(view);
    };
    view.controls.addEventListener('change', onMove);
    this.offs.push(() => view.controls.removeEventListener('change', onMove));
    const far = this.manifest.far;
    if (far) {
      try {
        const o = await this.loadFile(this.url(far.url), new AbortController().signal);
        if (this.disposed) return freeTree(o, true, this.made);
        o.name = 'far-model';
        this.far = o;
        this.root.add(o);
        this.show();
      } catch (e) {
        this.farFailed = true;
        this.dirty = true;
        this.error = fail(this.opts, `plant tiles: far model (${far.url}) failed to load`, e);
        if (!this.claimed) release(view, this.covers, false);
      }
    }
    this.update();
  }

  /** The camera's eye for distances: the plan view (which zooms without moving) as a 3D camera seeing the same span. */
  private eye(): { x: number; y: number; z: number } {
    const cam = this.view.camera;
    const p = cam.position;
    const o = cam as { isOrthographicCamera?: boolean; top: number; bottom: number; zoom: number };
    return o.isOrthographicCamera ? { x: p.x, y: ((o.top - o.bottom) / o.zoom) * 1.207, z: p.z } : { x: p.x, y: p.y, z: p.z };
  }

  /**
   * Choose tiles for the camera now (or for `eye`); true when something came, went or switched.
   * Called every frame and when the controls move the camera; call it yourself after moving the
   * camera of a paused view some other way.
   */
  update(eye: { x: number; y: number; z: number } = this.eye()): boolean {
    const m = this.manifest;
    const lim = this.limits;
    if (!m || !lim || this.disposed) return false;
    // Choosing again costs a pass over every tile: only when the camera has moved a little, or something came or went.
    const last = this.chosenAt;
    if (!this.dirty && last && Math.hypot(eye.x - last.x, eye.y - last.y, eye.z - last.z) < Math.min(0.25, lim.enter / 100)) return false;
    this.chosenAt = { x: eye.x, y: eye.y, z: eye.z };
    this.dirty = false;
    const box = (this.box ??= tilesBounds(m.tiles));
    const before = this.farMode;
    // With no far model to show (it failed), tiles stay the plant's only drawing.
    this.farMode = !!m.far && !this.farFailed && !!box && farShown(distanceToBox(eye, box), this.farMode, m.far);
    // Failed tiles are tried again once the camera has gone beyond exit.
    for (const id of [...this.failed.keys()]) {
      const t = m.tiles.find((x) => x.id === id);
      if (!t || distanceToBox(eye, t.bounds) > lim.exit) this.failed.delete(id);
    }
    const tiles = this.farMode ? [] : m.tiles.filter((t) => !this.failed.has(t.id));
    const sel = selectTiles(tiles, eye, new Set(this.held.keys()), lim);
    let changed = before !== this.farMode;
    for (const id of sel.unload) {
      this.drop(id);
      changed = true;
    }
    const max = this.opts.concurrency ?? 2;
    let loading = [...this.held.values()].filter((h) => !h.object).length;
    for (const id of sel.load) {
      if (loading >= max) {
        this.dirty = true; // the rest wait their turn: choose again next frame
        break;
      }
      this.fetchTile(m.tiles.find((t) => t.id === id)!);
      loading++;
    }
    // No redraw here: the view draws right after its frame event.
    if (changed) this.show(false);
    return changed;
  }

  private fetchTile(entry: TileEntry): void {
    const h: HeldTile = { entry, object: null, abort: new AbortController() };
    this.held.set(entry.id, h);
    this.loadFile(this.url(entry.url), h.abort.signal).then(
      (o) => {
        if (this.disposed || this.held.get(entry.id) !== h) return freeTree(o, true, this.made);
        this.dirty = true;
        o.name = `tile:${entry.id}`;
        tagNodes(o, this.opts.nodeOf ?? nodeIdOf);
        if (this.opts.merge) {
          const r = mergeByMaterial(o, { cell: typeof this.opts.merge === 'object' ? this.opts.merge.cell : undefined });
          r.group.traverse((x) => {
            const mm = x as Mesh;
            if (mm.isMesh && !(mm as { isInstancedMesh?: boolean }).isInstancedMesh) this.made.add(mm.geometry);
          });
        }
        h.object = o;
        this.root.add(o);
        this.show();
      },
      (e) => {
        if (this.disposed || this.held.get(entry.id) !== h) return;
        this.dirty = true;
        this.held.delete(entry.id);
        this.failed.set(entry.id, fail(this.opts, `plant tiles: tile "${entry.id}" (${entry.url}) failed to load`, e));
        this.show();
      },
    );
  }

  private drop(id: string): void {
    const h = this.held.get(id);
    if (!h) return;
    this.held.delete(id);
    h.abort.abort();
    if (h.object) {
      h.object.removeFromParent();
      freeTree(h.object, true, this.made);
    }
  }

  /**
   * Show the far model or the tiles; the far model stays until the wanted tiles near the camera have arrived.
   * Covered nodes are the plant's while something of it shows (or tiles are on their way to replace what did);
   * when nothing would draw them (no tile near, no far model), their built-in shapes come back.
   */
  private show(draw = true): void {
    const held = [...this.held.values()];
    if (this.far) {
      const arrived = held.some((h) => h.object) && held.every((h) => h.object);
      this.far.visible = this.farMode || !arrived;
    }
    for (const h of held) if (h.object) h.object.visible = !this.farMode;
    const shows = !!this.far?.visible || held.some((h) => h.object);
    const want = shows || (this.claimed && held.length > 0);
    if (want !== this.claimed) {
      this.claimed = want;
      if (want) claim(this.view, this.covers);
      else release(this.view, this.covers, true);
    }
    this.opts.onChange?.(this);
    if (draw) redraw(this.view);
  }

  /** Ids of the tiles loaded now. */
  get loaded(): string[] {
    return [...this.held.values()].filter((h) => h.object).map((h) => h.entry.id);
  }

  /** Ids of the tiles loading now. */
  get loading(): string[] {
    return [...this.held.values()].filter((h) => !h.object).map((h) => h.entry.id);
  }

  /** Whether the far model shows now. */
  get farVisible(): boolean {
    return !!this.far?.visible;
  }

  /** The node a ray hit on a tile or the far model stands for, or null. */
  nodeAt(hit: Pick<Intersection, 'object' | 'faceIndex' | 'instanceId'>): string | null {
    return importedNodeAt(hit);
  }

  /** The meshes of the loaded tiles that draw node `id`. */
  meshesOf(id: string): Mesh[] {
    return meshesFor(this.root, id);
  }

  /** Stop following the camera, free every tile and the far model, and bring covered nodes' built-in shapes back. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const off of this.offs.splice(0)) off();
    for (const id of [...this.held.keys()]) this.drop(id);
    if (this.far) freeTree(this.far, true, this.made);
    this.far = null;
    this.root.removeFromParent();
    release(this.view, this.covers, this.claimed);
    redraw(this.view);
  }
}

/**
 * Show a whole-plant model in tiles: a manifest (or its URL, schema/tiles-v1.json) lists a
 * GLB per tile with its box. Tiles within `enter` metres of the camera are loaded, and let
 * go beyond `exit`; at most `maxTiles` are held, the nearest first. With `far`, a low-detail
 * model stands in for the plant beyond `far.distance`. Nodes in `covers` step aside once
 * something of the plant shows.
 *
 * ```ts
 * const plant = loadPlantTiles(view, '/plant/tiles.json', { merge: true });
 * await plant.ready;
 * ```
 */
export function loadPlantTiles(view: FlowView, manifest: TileManifest | string, opts: PlantTilesOptions = {}): PlantTiles {
  return new PlantTiles(view, manifest, opts);
}
