// A captured Gaussian splat of the real building as a backdrop in a FlowView:
// loaded, lined up with the layout, cropped, capped and drawn by the optional
// renderer package. The backdrop is never picked: it is not part of the
// view's equipment and its objects do not answer raycasts.
import { Color, Group, Quaternion, Vector3, type Object3D, type Scene } from 'three';
import { type SplatTransform, IDENTITY_TRANSFORM, checkTransform, transformMatrix } from './align.js';
import { type SplatData, type SplatFormat, SPLAT_FORMATS, SplatFileError, abortError, allocSplats, breathe, checkAborted, decodePly, decodeSplat, formatFromBytes, formatFromName, readPlyHeader, DEFAULT_MAX_FILE_SPLATS } from './data.js';
import { type SparkModule, type PackedSplatsLike, type SplatMeshLike, loadSpark } from './load.js';
import { type CropBox, type Selection, checkCaps, checkCrop, selectSplats } from './select.js';
import { type ReadAlignment, type SplatAlignment, readSplatAlignment } from './sidecar.js';
import type { FlowView } from '../three/view.js';

// The part of a FlowView a backdrop uses.
interface SplatViewLike {
  readonly scene: Scene;
  readonly renderer: unknown;
  readonly equipment?: Object3D;
  /** The view mode; 'plan' is the top-down view. */
  readonly view: string;
  readonly playing?: boolean;
  readonly time?: number;
  on(event: 'frame', fn: (v: never) => void): () => void;
  renderAt?(t: number): void;
}

/** How the backdrop shows in the top-down plan view. */
export type SplatPlanMode = 'hide' | 'fade' | 'show';

/** Where the backdrop's progress is. */
export interface SplatProgress {
  phase: 'renderer' | 'download' | 'decode' | 'select' | 'upload' | 'done';
  /** 0–1 over the whole load. */
  fraction: number;
  /** Bytes read so far (download), when known. */
  loaded?: number;
  /** Bytes in the file, when known. */
  total?: number;
}

export interface SplatBackdropOptions {
  /** The @sparkjsdev/spark module, if the page loaded it already; otherwise it is imported. */
  spark?: unknown;
  /** The file's format; default from `fileName` (or the URL), then from its first bytes. */
  format?: SplatFormat;
  /** The file's name, to tell the format by its extension when the source is bytes. */
  fileName?: string;
  /** How it lines up: an alignment file (as JSON text, an object, or what readSplatAlignment returned) or a bare transform. Default none (the splat's own coordinates). */
  alignment?: SplatAlignment | ReadAlignment | SplatTransform | string;
  /** Crop box in layout metres; overrides the alignment file's. null for none. */
  crop?: CropBox | null;
  /** 0–1; overrides the alignment file's. Default 1. */
  opacity?: number;
  /** Shown at the start. Default true. */
  visible?: boolean;
  /** In the plan view: 'fade' (default) draws it at `planOpacity`, 'hide' leaves it out, 'show' draws it as in 3D. */
  plan?: SplatPlanMode;
  /** Opacity in the plan view when `plan` is 'fade'. Default 0.35. */
  planOpacity?: number;
  /** Show at most this many splats (default 1,500,000); over it the least visible are dropped. */
  maxSplats?: number;
  /** Keep this fraction of the splats, 0 < decimate <= 1 (default 1): a quick way to a lighter backdrop. */
  decimate?: number;
  /** Let the renderer build its level-of-detail tree (fewer splats far away). Default false. */
  lod?: boolean;
  /** Refuse a file larger than this many bytes (default 512 MiB), before reading all of it where the size is known. */
  maxBytes?: number;
  /** Refuse a file holding more splats than this (default 20,000,000). */
  maxFileSplats?: number;
  /** Cancel loading; the promise then rejects with an error named "AbortError". */
  signal?: AbortSignal;
  onProgress?: (p: SplatProgress) => void;
  /** Options for fetch when the source is a URL (headers, credentials). */
  fetchInit?: RequestInit;
}

/** Counts from the last selection: in the file, inside the crop, drawn. */
export interface SplatBackdropStats {
  total: number;
  inCrop: number;
  shown: number;
  capped: boolean;
}

/** A splat backdrop in a view. */
export interface SplatBackdrop {
  /** The backdrop's root object (in the view's scene, not in its equipment). */
  readonly object: Group;
  /** The decoded splats, in the file's coordinates. */
  readonly splats: SplatData;
  readonly format: SplatFormat;
  readonly stats: SplatBackdropStats;
  /** The current alignment (with residuals when it has pairs). */
  readonly alignment: ReadAlignment;
  opacity: number;
  visible: boolean;
  plan: SplatPlanMode;
  /** Change the alignment (an alignment file or a transform); the crop box is applied again. */
  setAlignment(a: SplatAlignment | SplatTransform | string): Promise<SplatBackdropStats>;
  /** Change the crop box (null: none). */
  setCrop(crop: CropBox | null): Promise<SplatBackdropStats>;
  /** Change the caps. */
  setCaps(caps: { maxSplats?: number; decimate?: number }): Promise<SplatBackdropStats>;
  /** The alignment as a file to save (with the current crop and opacity). */
  toAlignmentFile(splat?: string): SplatAlignment;
  dispose(): void;
}

export const DEFAULT_MAX_BYTES = 512 * 1024 * 1024;

type Source = string | URL | ArrayBuffer | Uint8Array | Blob;

const MiB = (n: number) => `${(n / 1048576).toFixed(1)} MiB`;

async function readSource(src: Source, maxBytes: number, opts: SplatBackdropOptions, report: (p: SplatProgress) => void): Promise<{ bytes: Uint8Array; name?: string }> {
  if (src instanceof Uint8Array || src instanceof ArrayBuffer) {
    const bytes = src instanceof Uint8Array ? src : new Uint8Array(src);
    if (bytes.length > maxBytes) throw new SplatFileError(`splat: the file is ${MiB(bytes.length)}, more than maxBytes (${MiB(maxBytes)})`);
    return { bytes };
  }
  if (typeof Blob !== 'undefined' && src instanceof Blob) {
    if (src.size > maxBytes) throw new SplatFileError(`splat: the file is ${MiB(src.size)}, more than maxBytes (${MiB(maxBytes)})`);
    const name = (src as { name?: unknown }).name;
    return { bytes: new Uint8Array(await src.arrayBuffer()), ...(typeof name === 'string' ? { name } : {}) };
  }
  if (typeof src !== 'string' && !(src instanceof URL)) throw new TypeError('splat: the source must be a URL, an ArrayBuffer, a Uint8Array or a Blob (File)');
  const url = String(src);
  const res = await fetch(url, { ...opts.fetchInit, ...(opts.signal ? { signal: opts.signal } : {}) });
  if (!res.ok) throw new SplatFileError(`splat: fetching ${url} failed: HTTP ${res.status} ${res.statusText}`);
  const total = Number(res.headers.get('content-length')) || undefined;
  if (total !== undefined && total > maxBytes) {
    await res.body?.cancel().catch(() => undefined);
    throw new SplatFileError(`splat: ${url} is ${MiB(total)}, more than maxBytes (${MiB(maxBytes)})`);
  }
  const name = new URL(url, 'http://x/').pathname.split('/').pop();
  if (!res.body) return { bytes: new Uint8Array(await res.arrayBuffer()), ...(name ? { name } : {}) };
  const reader = res.body.getReader();
  const parts: Uint8Array[] = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    got += value.length;
    if (got > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new SplatFileError(`splat: ${url} is more than maxBytes (${MiB(maxBytes)})`);
    }
    parts.push(value);
    report({ phase: 'download', fraction: total ? 0.4 * (got / total) : 0, loaded: got, ...(total ? { total } : {}) });
    checkAborted(opts.signal);
  }
  const bytes = new Uint8Array(got);
  let o = 0;
  for (const p of parts) {
    bytes.set(p, o);
    o += p.length;
  }
  return { bytes, ...(name ? { name } : {}) };
}

/** Read the packed formats through the renderer package, into SplatData. */
async function decodeWithSpark(spark: SparkModule, bytes: Uint8Array, format: SplatFormat, name: string | undefined, maxFileSplats: number, signal?: AbortSignal): Promise<SplatData> {
  const packed = new spark.PackedSplats({ fileBytes: bytes, fileType: format, ...(name ? { fileName: name } : {}) });
  try {
    await packed.initialized;
    checkAborted(signal);
    const n = packed.numSplats;
    if (n > maxFileSplats) throw new SplatFileError(`splat .${format}: the file holds ${n.toLocaleString('en')} splats, more than maxFileSplats (${maxFileSplats.toLocaleString('en')})`);
    const d = allocSplats(n);
    const b = (v: number) => (v <= 0 ? 0 : v >= 1 ? 255 : Math.round(v * 255));
    packed.forEachSplat((i, c, s, q, opacity, col) => {
      d.positions[i * 3] = c.x;
      d.positions[i * 3 + 1] = c.y;
      d.positions[i * 3 + 2] = c.z;
      d.scales[i * 3] = s.x;
      d.scales[i * 3 + 1] = s.y;
      d.scales[i * 3 + 2] = s.z;
      d.rotations[i * 4] = q.x;
      d.rotations[i * 4 + 1] = q.y;
      d.rotations[i * 4 + 2] = q.z;
      d.rotations[i * 4 + 3] = q.w;
      d.colors[i * 4] = b(col.r);
      d.colors[i * 4 + 1] = b(col.g);
      d.colors[i * 4 + 2] = b(col.b);
      d.colors[i * 4 + 3] = b(opacity);
    });
    return d;
  } finally {
    packed.dispose();
  }
}

function toAlignment(a: SplatAlignment | SplatTransform | string | undefined): ReadAlignment {
  if (a === undefined) return readSplatAlignment({ version: 1, transform: IDENTITY_TRANSFORM });
  if (typeof a === 'object' && a && 'scale' in a && !('version' in a)) return readSplatAlignment({ version: 1, transform: checkTransform(a, 'alignment') });
  if (typeof a === 'object' && a && 'residuals' in a) {
    // What readSplatAlignment returned: the file plus its residuals, which are worked out again.
    const { residuals: _r, rms: _rms, max: _max, ...file } = a as ReadAlignment;
    return readSplatAlignment(file);
  }
  return readSplatAlignment(a);
}

// One SparkRenderer draws every splat mesh in a scene; shared by the backdrops of one view.
const renderers = new WeakMap<Scene, { obj: Object3D; users: number }>();

const noRaycast = (o: Object3D) => {
  o.raycast = () => {};
  (o as { raycastable?: boolean }).raycastable = false;
};

/**
 * Load a captured splat as a backdrop in a view: read it (a URL, bytes or a
 * File), decode it, line it up with the layout, crop and cap it, and add it
 * to the view's scene. Needs the optional package @sparkjsdev/spark (passed
 * as `spark` or imported) and a WebGL view.
 */
export async function loadSplatBackdrop(flowView: FlowView, source: Source, options: SplatBackdropOptions = {}): Promise<SplatBackdrop> {
  const view = flowView as unknown as SplatViewLike;
  if (!view || typeof view !== 'object' || !view.scene || typeof view.on !== 'function') throw new TypeError('loadSplatBackdrop: the first argument must be a FlowView');
  const o = options ?? {};
  if (typeof o !== 'object') throw new TypeError('loadSplatBackdrop: options must be an object');
  if (o.format !== undefined && !SPLAT_FORMATS.includes(o.format)) throw new RangeError(`loadSplatBackdrop: format must be one of ${SPLAT_FORMATS.join(', ')}, got ${JSON.stringify(o.format)}`);
  if (o.plan !== undefined && !['hide', 'fade', 'show'].includes(o.plan)) throw new RangeError(`loadSplatBackdrop: plan must be 'hide', 'fade' or 'show', got ${JSON.stringify(o.plan)}`);
  for (const k of ['opacity', 'planOpacity'] as const)
    if (o[k] !== undefined && !(typeof o[k] === 'number' && o[k]! >= 0 && o[k]! <= 1)) throw new RangeError(`loadSplatBackdrop: ${k} must be a number from 0 to 1, got ${JSON.stringify(o[k])}`);
  const maxBytes = o.maxBytes ?? DEFAULT_MAX_BYTES;
  if (!(Number.isFinite(maxBytes) && maxBytes > 0)) throw new RangeError(`loadSplatBackdrop: maxBytes must be a number above 0, got ${JSON.stringify(o.maxBytes)}`);
  const maxFileSplats = o.maxFileSplats ?? DEFAULT_MAX_FILE_SPLATS;
  if (!(Number.isInteger(maxFileSplats) && maxFileSplats > 0)) throw new RangeError(`loadSplatBackdrop: maxFileSplats must be a whole number above 0, got ${JSON.stringify(o.maxFileSplats)}`);
  let caps = checkCaps(o.maxSplats, o.decimate);
  let alignment = toAlignment(o.alignment);
  let crop: CropBox | null = o.crop === null ? null : o.crop !== undefined ? checkCrop(o.crop) : (alignment.crop ?? null);
  const renderer = view.renderer as { isWebGLRenderer?: boolean } | null;
  if (!renderer || renderer.isWebGLRenderer !== true) throw new TypeError('loadSplatBackdrop: splats need a view drawn with WebGL (a WebGLRenderer); the WebGPU renderer is not supported');

  let last = 0;
  const report = (p: SplatProgress) => {
    last = Math.max(last, p.fraction);
    o.onProgress?.({ ...p, fraction: last });
  };
  checkAborted(o.signal);
  report({ phase: 'renderer', fraction: 0 });
  const spark = await loadSpark(o.spark);
  checkAborted(o.signal);
  const { bytes, name: srcName } = await readSource(source, maxBytes, o, report);
  checkAborted(o.signal);
  const name = o.fileName ?? srcName;
  const format = o.format ?? formatFromName(name) ?? formatFromBytes(bytes);
  if (!format) throw new SplatFileError(`splat: cannot tell the file's format${name ? ` from "${name}"` : ''}; give fileName with its extension or the format option (${SPLAT_FORMATS.join(', ')})`);
  report({ phase: 'decode', fraction: 0.4 });
  const decodeOpts = { maxFileSplats, ...(o.signal ? { signal: o.signal } : {}), onProgress: (f: number) => report({ phase: 'decode', fraction: 0.4 + 0.3 * f }) };
  let splats: SplatData;
  if (format === 'splat') splats = await decodeSplat(bytes, decodeOpts);
  else if (format === 'ply' && !readPlyHeader(bytes).compressed) splats = await decodePly(bytes, decodeOpts);
  else splats = await decodeWithSpark(spark, bytes, format, name, maxFileSplats, o.signal);
  checkAborted(o.signal);

  const root = new Group();
  root.name = 'openflow3d-splat-backdrop';
  root.userData.openflow3d = { splatBackdrop: true, pickable: false };
  const aligned = new Group();
  aligned.name = 'openflow3d-splat-aligned';
  aligned.matrixAutoUpdate = false;
  root.add(aligned);
  noRaycast(root);
  noRaycast(aligned);

  let opacity = o.opacity ?? alignment.opacity ?? 1;
  let visible = o.visible ?? true;
  let plan: SplatPlanMode = o.plan ?? 'fade';
  const planOpacity = o.planOpacity ?? 0.35;
  let mesh: (SplatMeshLike & Object3D) | null = null;
  let packed: PackedSplatsLike | null = null;
  let stats: SplatBackdropStats = { total: splats.count, inCrop: 0, shown: 0, capped: false };
  let disposed = false;

  const repaint = () => {
    if (disposed) return;
    if (view.playing === false && typeof view.renderAt === 'function' && typeof view.time === 'number') view.renderAt(view.time);
  };
  const apply = () => {
    const inPlan = view.view === 'plan';
    const shown = visible && !(inPlan && plan === 'hide');
    root.visible = shown;
    if (mesh) {
      mesh.visible = shown;
      mesh.opacity = inPlan && plan === 'fade' ? opacity * planOpacity : opacity;
    }
  };
  const placeAligned = () => {
    aligned.matrix.fromArray(transformMatrix(alignment.transform));
    aligned.matrixWorldNeedsUpdate = true;
  };

  const build = async (sel: Selection, signal?: AbortSignal) => {
    const c = new Vector3(), s = new Vector3(), q = new Quaternion(), col = new Color();
    const idx = sel.indices;
    const nextPacked = new spark.PackedSplats({
      maxSplats: Math.max(1, idx.length),
      construct: (ps: PackedSplatsLike) => {
        for (let k = 0; k < idx.length; k++) {
          const i = idx[k]!;
          c.set(splats.positions[i * 3]!, splats.positions[i * 3 + 1]!, splats.positions[i * 3 + 2]!);
          s.set(splats.scales[i * 3]!, splats.scales[i * 3 + 1]!, splats.scales[i * 3 + 2]!);
          q.set(splats.rotations[i * 4]!, splats.rotations[i * 4 + 1]!, splats.rotations[i * 4 + 2]!, splats.rotations[i * 4 + 3]!);
          col.setRGB(splats.colors[i * 4]! / 255, splats.colors[i * 4 + 1]! / 255, splats.colors[i * 4 + 2]! / 255);
          ps.pushSplat(c, s, q, splats.colors[i * 4 + 3]! / 255, col);
        }
      },
    });
    await nextPacked.initialized;
    if (signal?.aborted || disposed) {
      nextPacked.dispose();
      throw abortError(signal);
    }
    const nextMesh = new spark.SplatMesh({ packedSplats: nextPacked, raycastable: false, ...(o.lod ? { lod: true } : {}) }) as SplatMeshLike & Object3D;
    nextMesh.name = 'openflow3d-splat-mesh';
    noRaycast(nextMesh);
    await nextMesh.initialized;
    if (mesh) {
      aligned.remove(mesh);
      mesh.dispose();
    }
    packed?.dispose();
    mesh = nextMesh;
    packed = nextPacked;
    aligned.add(nextMesh);
    stats = { total: sel.total, inCrop: sel.inCrop, shown: sel.kept, capped: sel.capped };
    apply();
  };

  const reselect = async (signal?: AbortSignal, progress?: (f: number) => void) => {
    const sel = await selectSplats(splats, { transform: alignment.transform, crop, ...caps, ...(signal ? { signal } : {}), ...(progress ? { onProgress: progress } : {}) });
    await build(sel, signal);
    repaint();
    return stats;
  };

  placeAligned();
  report({ phase: 'select', fraction: 0.7 });
  const sel = await selectSplats(splats, { transform: alignment.transform, crop, ...caps, ...(o.signal ? { signal: o.signal } : {}), onProgress: (f) => report({ phase: 'select', fraction: 0.7 + 0.15 * f }) });
  report({ phase: 'upload', fraction: 0.85 });
  await breathe();
  checkAborted(o.signal);

  // The shared renderer object for this scene.
  let shared = renderers.get(view.scene);
  if (!shared) {
    const obj = new spark.SparkRenderer({ renderer: view.renderer, onDirty: repaint }) as Object3D;
    obj.name = 'openflow3d-splat-renderer';
    noRaycast(obj);
    view.scene.add(obj);
    shared = { obj, users: 0 };
    renderers.set(view.scene, shared);
  }
  shared.users++;
  try {
    await build(sel, o.signal);
  } catch (e) {
    if (--shared.users === 0) {
      view.scene.remove(shared.obj);
      (shared.obj as { dispose?: () => void }).dispose?.();
      renderers.delete(view.scene);
    }
    throw e;
  }
  view.scene.add(root);
  const off = view.on('frame', apply as (v: never) => void);
  apply();
  report({ phase: 'done', fraction: 1 });
  repaint();

  const backdrop: SplatBackdrop = {
    object: root,
    splats,
    format,
    get stats() {
      return { ...stats };
    },
    get alignment() {
      return alignment;
    },
    get opacity() {
      return opacity;
    },
    set opacity(v: number) {
      if (!(typeof v === 'number' && v >= 0 && v <= 1)) throw new RangeError(`SplatBackdrop.opacity must be a number from 0 to 1, got ${JSON.stringify(v)}`);
      opacity = v;
      apply();
      repaint();
    },
    get visible() {
      return visible;
    },
    set visible(v: boolean) {
      if (typeof v !== 'boolean') throw new TypeError(`SplatBackdrop.visible must be true or false, got ${JSON.stringify(v)}`);
      visible = v;
      apply();
      repaint();
    },
    get plan() {
      return plan;
    },
    set plan(v: SplatPlanMode) {
      if (!['hide', 'fade', 'show'].includes(v)) throw new RangeError(`SplatBackdrop.plan must be 'hide', 'fade' or 'show', got ${JSON.stringify(v)}`);
      plan = v;
      apply();
      repaint();
    },
    async setAlignment(a) {
      alive();
      alignment = toAlignment(a);
      placeAligned();
      return reselect();
    },
    async setCrop(c) {
      alive();
      crop = c === null ? null : checkCrop(c);
      return reselect();
    },
    async setCaps(next) {
      alive();
      caps = checkCaps(next?.maxSplats ?? caps.maxSplats, next?.decimate ?? caps.decimate);
      return reselect();
    },
    toAlignmentFile(splat?: string): SplatAlignment {
      const { residuals: _r, rms: _rms, max: _max, crop: _c, opacity: _o, ...file } = alignment;
      return { ...file, ...(splat !== undefined ? { splat } : {}), ...(crop ? { crop } : {}), ...(opacity !== 1 ? { opacity } : {}) } as SplatAlignment;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      off();
      view.scene.remove(root);
      if (mesh) mesh.dispose();
      packed?.dispose();
      mesh = null;
      packed = null;
      const sh = renderers.get(view.scene);
      if (sh && --sh.users === 0) {
        view.scene.remove(sh.obj);
        (sh.obj as { dispose?: () => void }).dispose?.();
        renderers.delete(view.scene);
      }
    },
  };
  function alive() {
    if (disposed) throw new Error('SplatBackdrop: used after dispose()');
  }
  return backdrop;
}
