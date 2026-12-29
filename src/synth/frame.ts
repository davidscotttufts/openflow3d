// One synthetic training frame from a FlowView: the picture, instance masks,
// a semantic class mask, a depth image, visibility of every object, and the
// randomised lights, materials, camera and distractors, all recorded in
// metadata so the frame can be made again exactly.

import {
  BoxGeometry,
  type BufferGeometry,
  Color,
  CylinderGeometry,
  DirectionalLight,
  Group,
  type Light,
  type Material,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  type Object3D,
  type PerspectiveCamera,
  NoToneMapping,
  ShaderMaterial,
  SphereGeometry,
  SRGBColorSpace,
  Vector3,
  WebGLRenderTarget,
} from 'three';
import { assertKnownKeys } from '../core/keys.js';
import type { Load } from '../core/load.js';
import { pose } from '../core/math.js';
import { writeMatrix } from '../three/loads.js';
import type { FlowView } from '../three/view.js';
import { type AsyncDeflate, type CocoRle, type PngImage, depthFromPacked, encodePng, encodePngAsync, quantiseDepth, rleCompress, silhouettePixels } from './encode.js';
import type { CocoDataset, LabelledFrame, MaskRegion } from './labels.js';
import { type FrameParams, type RandomiseSpec, checkRandomiseSpec, randomiseFrame } from './randomise.js';
import { idPass } from './render.js';

// ------------------------------------------------------------------ randomisation on a view

type Jittered = Material & { color: Color; roughness?: number };

/** The load and equipment materials of a view that have a colour, in scene order (each once). */
function viewMaterials(view: FlowView): { loads: Jittered[]; equipment: Jittered[] } {
  const seen = new Set<Material>();
  const collect = (root: Object3D) => {
    const out: Jittered[] = [];
    root.traverse((o) => {
      const mat = (o as Mesh).isMesh ? (o as Mesh).material : null;
      for (const m of Array.isArray(mat) ? mat : mat ? [mat] : []) {
        if (seen.has(m) || !((m as Jittered).color instanceof Color)) continue;
        seen.add(m);
        out.push(m as Jittered);
      }
    });
    return out;
  };
  return { loads: collect(view.loads.object), equipment: collect(view.equipment) };
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/**
 * Set a frame's randomised values on a view: add its lights and scale the
 * scene's own, jitter the load and equipment materials, place the camera and
 * add the distractor objects. Returns a function that puts everything back.
 * The view is not redrawn; renderSynthFrame does that.
 */
export function applyRandomisation(view: FlowView, params: FrameParams): () => void {
  if (!view || typeof view !== 'object' || !view.scene) throw new Error('applyRandomisation: view must be a FlowView');
  if (!params || typeof params !== 'object') throw new Error('applyRandomisation: params must be the randomisation of a frame (randomiseFrame or a frame metadata randomisation)');
  assertKnownKeys(params, ['seed', 'frame', 'lights', 'materials', 'camera', 'distractors'], 'applyRandomisation', 'field');
  const undo: (() => void)[] = [];
  const restore = () => {
    for (const u of undo.splice(0).reverse()) u();
  };
  try {
    if (params.lights) {
      const own: Light[] = [];
      view.scene.traverse((o) => {
        if ((o as Light).isLight) own.push(o as Light);
      });
      for (const l of own) {
        const was = l.intensity;
        l.intensity = was * params.lights.existingScale;
        undo.push(() => void (l.intensity = was));
      }
      const group = new Group();
      group.name = 'synth-lights';
      for (const a of params.lights.added) {
        const light = new DirectionalLight(new Color().setRGB(a.colour[0], a.colour[1], a.colour[2], SRGBColorSpace), a.intensity);
        light.position.set(a.direction[0] * 100, a.direction[1] * 100, a.direction[2] * 100);
        group.add(light);
      }
      view.scene.add(group);
      group.updateMatrixWorld(true);
      undo.push(() => {
        view.scene.remove(group);
        for (const l of group.children) (l as DirectionalLight).dispose();
      });
    }
    if (params.materials) {
      const mats = viewMaterials(view);
      for (const k of ['loads', 'equipment'] as const) {
        const jit = params.materials[k];
        if (!jit.length) continue;
        if (jit.length !== mats[k].length) throw new Error(`applyRandomisation: materials.${k} has ${jit.length} entries but the view has ${mats[k].length} ${k} materials (a different scene or time)`);
        mats[k].forEach((m, i) => {
          const j = jit[i]!;
          const colour = m.color.clone();
          const rough = m.roughness;
          const hsl = { h: 0, s: 0, l: 0 };
          m.color.getHSL(hsl);
          m.color.setHSL((((hsl.h + j.hue / 360) % 1) + 1) % 1, clamp01(hsl.s + j.saturation), clamp01(hsl.l + j.lightness));
          if (typeof rough === 'number') m.roughness = clamp01(rough + j.roughness);
          undo.push(() => {
            m.color.copy(colour);
            if (typeof rough === 'number') m.roughness = rough;
          });
        });
      }
    }
    if (params.camera) {
      const c = params.camera;
      const cam = view.camera;
      if (c.fov !== null && !(cam as PerspectiveCamera).isPerspectiveCamera) throw new Error('applyRandomisation: a field of view needs the perspective camera (the view is in plan view)');
      const was = { p: cam.position.clone(), q: cam.quaternion.clone(), up: cam.up.clone(), fov: (cam as PerspectiveCamera).fov };
      cam.position.set(...c.position);
      cam.up.set(0, 1, 0);
      cam.lookAt(c.target[0], c.target[1], c.target[2]);
      cam.rotateZ((c.roll * Math.PI) / 180);
      if (c.fov !== null) (cam as PerspectiveCamera).fov = c.fov;
      cam.updateProjectionMatrix();
      cam.updateMatrixWorld(true);
      undo.push(() => {
        cam.position.copy(was.p);
        cam.quaternion.copy(was.q);
        cam.up.copy(was.up);
        if (was.fov !== undefined) (cam as PerspectiveCamera).fov = was.fov;
        cam.updateProjectionMatrix();
        cam.updateMatrixWorld(true);
      });
    }
    if (params.distractors?.length) {
      const group = new Group();
      group.name = 'synth-distractors';
      const geos: BufferGeometry[] = [];
      for (const d of params.distractors) {
        const geo = d.shape === 'box' ? new BoxGeometry(1, 1, 1) : d.shape === 'cylinder' ? new CylinderGeometry(0.5, 0.5, 1, 24) : new SphereGeometry(0.5, 24, 16);
        geos.push(geo);
        const mesh = new Mesh(geo, new MeshStandardMaterial({ color: new Color().setRGB(d.colour[0], d.colour[1], d.colour[2], SRGBColorSpace), roughness: d.roughness }));
        mesh.position.set(...d.position);
        mesh.scale.set(...d.size);
        mesh.rotation.y = (d.yaw * Math.PI) / 180;
        mesh.name = `distractor-${d.shape}`;
        group.add(mesh);
      }
      view.scene.add(group);
      group.updateMatrixWorld(true);
      undo.push(() => {
        view.scene.remove(group);
        for (const g of geos) g.dispose();
        for (const m of group.children) ((m as Mesh).material as Material).dispose();
      });
    }
  } catch (e) {
    restore();
    throw e;
  }
  return restore;
}

// ------------------------------------------------------------------ depth pass

const depthMaterial = new ShaderMaterial({
  name: 'openflow3d-depth',
  vertexShader: /* glsl */ `
#include <common>
#include <batching_pars_vertex>
#include <morphtarget_pars_vertex>
#include <skinning_pars_vertex>
#include <logdepthbuf_pars_vertex>
#include <clipping_planes_pars_vertex>
varying float vViewZ;
void main() {
  #include <batching_vertex>
  #include <skinbase_vertex>
  #include <morphinstance_vertex>
  #include <begin_vertex>
  #include <morphtarget_vertex>
  #include <skinning_vertex>
  #include <project_vertex>
  #include <logdepthbuf_vertex>
  #include <clipping_planes_vertex>
  vViewZ = -mvPosition.z;
}`,
  // Whole millimetres of planar depth in red, green, blue (most significant
  // first); the same sums as packDepthMm in encode.ts.
  fragmentShader: /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>
#include <clipping_planes_pars_fragment>
varying float vViewZ;
void main() {
  #include <clipping_planes_fragment>
  #include <logdepthbuf_fragment>
  float mm = clamp(floor(vViewZ * 1000.0 + 0.5), 1.0, 16777215.0);
  float r = floor(mm / 65536.0);
  float g = floor((mm - r * 65536.0) / 256.0);
  float b = mm - r * 65536.0 - g * 256.0;
  gl_FragColor = vec4(r, g, b, 255.0) / 255.0;
}`,
});

/** Planar depth (along the line of sight) of every pixel in metres, top row first; 0 where nothing was drawn. */
function depthPass(view: FlowView, width: number, height: number): Float32Array {
  const renderer = view.renderer;
  const target = new WebGLRenderTarget(width, height);
  const before = { target: renderer.getRenderTarget(), clear: renderer.getClearColor(new Color()), alpha: renderer.getClearAlpha(), autoClear: renderer.autoClear, tone: renderer.toneMapping, override: view.scene.overrideMaterial, bg: view.scene.background, fog: view.scene.fog };
  try {
    renderer.setRenderTarget(target);
    renderer.toneMapping = NoToneMapping;
    renderer.setClearColor(0x000000, 1);
    renderer.autoClear = false;
    renderer.clear(true, true, true);
    view.scene.overrideMaterial = depthMaterial;
    view.scene.background = null;
    view.scene.fog = null;
    renderer.render(view.scene, view.camera);
    const pixels = new Uint8Array(width * height * 4);
    renderer.readRenderTargetPixels(target, 0, 0, width, height, pixels);
    return depthFromPacked(pixels, width, height, true);
  } finally {
    view.scene.overrideMaterial = before.override;
    view.scene.background = before.bg;
    view.scene.fog = before.fog;
    renderer.setRenderTarget(before.target);
    renderer.setClearColor(before.clear, before.alpha);
    renderer.autoClear = before.autoClear;
    renderer.toneMapping = before.tone;
    target.dispose();
  }
}

// ------------------------------------------------------------------ the frame

export interface SynthFrameOptions {
  /** Simulation time to draw (seconds); the view seeks there with renderAt. Default: the view's time. */
  time?: number;
  /** Seed of the randomisation. Default 1. */
  seed?: number;
  /** Frame number: with the seed, it picks this frame's random values. Default 0. */
  frame?: number;
  /** What to randomise. Default: nothing (the view as it is). */
  randomise?: RandomiseSpec;
  /** Exact values to use instead of drawing them (a frame's `metadata.randomisation`), to make that frame again. */
  params?: FrameParams;
  /** Drop objects with fewer visible pixels. Default 4 (as renderIdPass). */
  minArea?: number;
  /** Drop objects with less than this fraction of themselves visible (0 to 1). Default 0 (keep all). */
  minVisibility?: number;
  /** Category of each load. Default: its kind. */
  category?: (load: Load) => string;
  /** Class names for the semantic mask, numbered from 1 in this order. Default: this frame's categories in name order. */
  classes?: string[];
  /** Metres per step of the 16-bit depth image. Default 0.001 (millimetres, up to 65.535 m). */
  depthScale?: number;
  /** Read the colour picture back. Default true. */
  rgb?: boolean;
}

/** A labelled object of a synthetic frame. `extra` carries load, kind, dest, visibility and inFrame into COCO attributes. */
export type SynthObject = LabelledFrame['objects'][number] & {
  /** Fraction of the object's pixels in the image that are not hidden (0 to 1). */
  visibility: number;
  /** Fraction of the object's projected area inside the image (1 unless it is cut by the image edge). */
  inFrame: number;
};

/** Everything written beside a frame, as plain JSON. */
export interface SynthFrameMetadata {
  format: 'openflow3d-synth-frame';
  version: 1;
  seed: number;
  frame: number;
  time: number;
  width: number;
  height: number;
  camera: {
    projection: 'perspective' | 'orthographic';
    position: [number, number, number];
    quaternion: [number, number, number, number];
    fov: number | null;
    near: number;
    far: number;
    /** Pinhole intrinsics in pixels (perspective only): u = fx·x/z + cx, v = fy·y/z + cy with y down. */
    intrinsics: { fx: number; fy: number; cx: number; cy: number } | null;
  };
  randomisation: FrameParams;
  depth: { encoding: 'png16'; kind: 'planar'; unit: 'm'; scale: number; nothing: 0; max: number; clipped: number };
  semantic: { classes: string[]; bitDepth: 8 | 16 };
  filters: { minArea: number; minVisibility: number; dropped: { id: number; area: number; visibility: number }[] };
  objects: { id: number; category: string; area: number; bbox: [number, number, number, number]; visibility: number; inFrame: number; segmentation: CocoRle & { counts: string } }[];
}

export interface SynthFrame {
  width: number;
  height: number;
  /** The picture, RGBA, top row first (null with rgb: false). */
  rgb: Uint8Array | null;
  /** Class of every pixel (0 = background, then `classes` from 1), top row first. */
  semantic: Uint8Array | Uint16Array;
  /** Planar depth in metres, top row first; 0 where nothing was drawn. */
  depth: Float32Array;
  /** The same depth as 16-bit samples (× metadata.depth.scale metres). */
  depth16: Uint16Array;
  /** Visible objects after the filters, ready for cocoDataset. */
  objects: SynthObject[];
  metadata: SynthFrameMetadata;
}

const r6 = (v: number) => Math.round(v * 1e6) / 1e6;

/**
 * Render one synthetic training frame: seek to `time`, set the frame's
 * randomised values, draw the picture, an ID pass (instance masks) and a depth
 * pass, work out how much of each object is visible, then put the view back.
 * The frame is the size of the view's canvas. Same scenario, time, seed, frame
 * and canvas size: the same frame, metadata included.
 */
export function renderSynthFrame(view: FlowView, opts: SynthFrameOptions = {}): SynthFrame {
  if (!opts || typeof opts !== 'object') throw new Error('renderSynthFrame: options must be an object');
  assertKnownKeys(opts, ['time', 'seed', 'frame', 'randomise', 'params', 'minArea', 'minVisibility', 'category', 'classes', 'depthScale', 'rgb'], 'renderSynthFrame');
  const renderer = view?.renderer;
  if (!renderer || typeof renderer.readRenderTargetPixels !== 'function')
    throw new Error("renderSynthFrame needs a WebGL view: three's WebGPU renderer can't read the pixels back in one go. Use new FlowView, or createFlowView with backend 'webgl'");
  if (opts.time !== undefined && !(typeof opts.time === 'number' && Number.isFinite(opts.time) && opts.time >= 0)) throw new Error(`renderSynthFrame: time must be seconds, 0 or more, got ${String(opts.time)}`);
  if (opts.seed !== undefined && !Number.isSafeInteger(opts.seed)) throw new Error(`renderSynthFrame: seed must be a whole number, got ${String(opts.seed)}`);
  if (opts.frame !== undefined && !(Number.isInteger(opts.frame) && opts.frame >= 0 && opts.frame < 2 ** 32)) throw new Error(`renderSynthFrame: frame must be a whole number, 0 or more, got ${String(opts.frame)}`);
  if (opts.params !== undefined && opts.randomise !== undefined) throw new Error('renderSynthFrame: give randomise (to draw values) or params (to reuse them), not both');
  if (opts.randomise !== undefined) checkRandomiseSpec(opts.randomise);
  if (opts.minArea !== undefined && !(typeof opts.minArea === 'number' && opts.minArea >= 0 && Number.isFinite(opts.minArea))) throw new Error(`renderSynthFrame: minArea must be a number of pixels, 0 or more, got ${String(opts.minArea)}`);
  if (opts.minVisibility !== undefined && !(typeof opts.minVisibility === 'number' && opts.minVisibility >= 0 && opts.minVisibility <= 1)) throw new Error(`renderSynthFrame: minVisibility must be a fraction from 0 to 1, got ${String(opts.minVisibility)}`);
  if (opts.category !== undefined && typeof opts.category !== 'function') throw new Error('renderSynthFrame: category must be a function from a load to a name');
  if (opts.classes !== undefined && (!Array.isArray(opts.classes) || !opts.classes.every((c) => typeof c === 'string' && c) || new Set(opts.classes).size !== opts.classes.length || opts.classes.length > 65534))
    throw new Error('renderSynthFrame: classes must be a list of different, non-empty names');
  if (opts.depthScale !== undefined && !(typeof opts.depthScale === 'number' && Number.isFinite(opts.depthScale) && opts.depthScale > 0)) throw new Error(`renderSynthFrame: depthScale must be metres per step, a number > 0, got ${String(opts.depthScale)}`);
  if (opts.rgb !== undefined && typeof opts.rgb !== 'boolean') throw new Error(`renderSynthFrame: rgb must be true or false, got ${String(opts.rgb)}`);

  const seed = opts.params?.seed ?? opts.seed ?? 1;
  const frameNo = opts.params?.frame ?? opts.frame ?? 0;
  const minArea = opts.minArea ?? 4;
  const minVisibility = opts.minVisibility ?? 0;
  const depthScale = opts.depthScale ?? 0.001;
  view.renderAt(opts.time ?? view.time);
  const time = view.time;
  const canvas = renderer.domElement;
  const width = canvas.width;
  const height = canvas.height;
  if (!(width > 0 && height > 0)) throw new Error(`renderSynthFrame: the canvas is ${width} × ${height} pixels; give it a size first`);

  const mats = viewMaterials(view);
  const params = opts.params ?? randomiseFrame(opts.randomise ?? {}, seed, frameNo, { loads: mats.loads.length, equipment: mats.equipment.length });
  const camera = view.camera;
  const persp = (camera as PerspectiveCamera).isPerspectiveCamera ? (camera as PerspectiveCamera) : null;
  const aspect = persp ? persp.aspect : null;
  const restore = applyRandomisation(view, params);
  try {
    if (persp) {
      persp.aspect = width / height;
      persp.updateProjectionMatrix();
    }
    camera.updateMatrixWorld(true);

    // 1. The picture, on the canvas (as the view draws it), read back.
    let rgb: Uint8Array | null = null;
    if (opts.rgb !== false) {
      renderer.setRenderTarget(null);
      renderer.render(view.scene, camera);
      const gl = renderer.getContext();
      const raw = new Uint8Array(width * height * 4);
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, raw);
      rgb = new Uint8Array(raw.length);
      for (let y = 0; y < height; y++) rgb.set(raw.subarray((height - 1 - y) * width * 4, (height - y) * width * 4), y * width * 4);
    }

    // 2. Instance masks from the ID pass, 3. depth.
    const ids = idPass(view, { width, height, minArea, ...(opts.category ? { category: opts.category } : {}) });
    const depth = depthPass(view, width, height);

    // 4. Visibility: visible pixels over the pixels the load's box would cover with nothing in front.
    const sim = view.sim;
    const p = pose();
    const m = new Matrix4();
    const v = new Vector3();
    const near = camera.near;
    const kept: SynthObject[] = [];
    const keptIndex: number[] = [];
    const dropped: SynthFrameMetadata['filters']['dropped'] = [];
    ids.regions.forEach((r: MaskRegion, i) => {
      const load = ids.loads[r.id]!;
      const label = ids.labels[i]!;
      sim.poseOf(load, p);
      writeMatrix(load, p, m);
      const viewPts: Vector3[] = [];
      for (const x of [-0.5, 0.5]) for (const y of [0, 1]) for (const z of [-0.5, 0.5]) viewPts.push(new Vector3(x, y, z).applyMatrix4(m).applyMatrix4(camera.matrixWorldInverse));
      const front = (q: Vector3) => q.z <= -near;
      const pts: Vector3[] = viewPts.filter(front);
      // Edges that cross the near plane add the crossing point (the visible part of the box).
      for (let a = 0; a < 8; a++)
        for (const bit of [1, 2, 4]) {
          const b = a ^ bit;
          if (b < a) continue;
          const A = viewPts[a]!;
          const B = viewPts[b]!;
          if (front(A) !== front(B)) pts.push(A.clone().lerp(B, (-near - A.z) / (B.z - A.z)));
        }
      const px = pts.map((q) => {
        v.copy(q).applyMatrix4(camera.projectionMatrix);
        return [((v.x + 1) / 2) * width, ((1 - v.y) / 2) * height] as const;
      });
      const s = silhouettePixels(px, width, height);
      const visibility = r6(s.inImage > 0 ? Math.min(1, r.area / s.inImage) : 1);
      const inFrame = r6(s.total > 0 ? Math.min(1, s.inImage / s.total) : 1);
      if (visibility < minVisibility) {
        dropped.push({ id: label.id, area: r.area, visibility });
        return;
      }
      kept.push({ ...label, visibility, inFrame, extra: { ...label.extra, visibility, inFrame } });
      keptIndex.push(r.id);
    });

    // 5. Semantic classes of the kept objects.
    const classes = opts.classes ?? [...new Set(kept.map((o) => o.category))].sort();
    const classOf = new Map<number, number>();
    kept.forEach((o, i) => {
      const c = classes.indexOf(o.category);
      if (c < 0) throw new Error(`renderSynthFrame: category "${o.category}" is not in classes (${classes.join(', ')})`);
      classOf.set(keptIndex[i]!, c + 1);
    });
    const semantic = classes.length < 255 ? new Uint8Array(width * height) : new Uint16Array(width * height);
    for (let y = 0; y < height; y++) {
      const row = height - 1 - y;
      for (let x = 0; x < width; x++) {
        const q = (row * width + x) * 4;
        const id = ((ids.pixels[q]! << 16) | (ids.pixels[q + 1]! << 8) | ids.pixels[q + 2]!) - 1;
        const c = id >= 0 ? classOf.get(id) : undefined;
        if (c) semantic[y * width + x] = c;
      }
    }
    const { data: depth16, clipped } = quantiseDepth(depth, depthScale);

    const fov = persp ? persp.fov : null;
    const fy = persp ? r6(height / 2 / Math.tan((persp.fov * Math.PI) / 360) / (persp.zoom || 1)) : 0;
    const metadata: SynthFrameMetadata = {
      format: 'openflow3d-synth-frame',
      version: 1,
      seed,
      frame: frameNo,
      time,
      width,
      height,
      camera: {
        projection: persp ? 'perspective' : 'orthographic',
        position: [camera.position.x, camera.position.y, camera.position.z],
        quaternion: [camera.quaternion.x, camera.quaternion.y, camera.quaternion.z, camera.quaternion.w],
        fov,
        near: camera.near,
        far: camera.far,
        intrinsics: persp ? { fx: fy, fy, cx: width / 2, cy: height / 2 } : null,
      },
      randomisation: params,
      depth: { encoding: 'png16', kind: 'planar', unit: 'm', scale: depthScale, nothing: 0, max: r6(65535 * depthScale), clipped },
      semantic: { classes: ['background', ...classes], bitDepth: semantic instanceof Uint8Array ? 8 : 16 },
      filters: { minArea, minVisibility, dropped },
      objects: kept.map((o) => ({ id: o.id, category: o.category, area: o.area, bbox: o.bbox, visibility: o.visibility, inFrame: o.inFrame, segmentation: { size: o.rle.size, counts: rleCompress(o.rle.counts) } })),
    };
    return { width, height, rgb, semantic, depth, depth16, objects: kept, metadata };
  } finally {
    restore();
    if (persp && aspect !== null) {
      persp.aspect = aspect;
      persp.updateProjectionMatrix();
    }
  }
}

/** The images of a frame and the metadata file, by name, before encoding. */
function frameImages(frame: SynthFrame, opts: { name?: string; deflate?: unknown }, who: string): { images: [string, PngImage][]; json: [string, Uint8Array] } {
  if (!frame || typeof frame !== 'object' || !frame.metadata || !(frame.depth16 instanceof Uint16Array)) throw new Error(`${who}: frame must be what renderSynthFrame returned`);
  if (!opts || typeof opts !== 'object') throw new Error(`${who}: options must be an object { name, deflate }`);
  assertKnownKeys(opts, ['name', 'deflate'], who);
  if (opts.deflate !== undefined && typeof opts.deflate !== 'function') throw new Error(`${who}: deflate must be a function from bytes to zlib-compressed bytes`);
  const name = opts.name ?? `frame-${String(frame.metadata.frame).padStart(6, '0')}`;
  if (typeof name !== 'string' || !/^[\w.-]+$/.test(name)) throw new Error(`${who}: name must be letters, digits, '.', '_' or '-' (it becomes file names), got ${JSON.stringify(name)}`);
  const { width, height } = frame;
  const images: [string, PngImage][] = [];
  const names = { rgb: frame.rgb ? `${name}.png` : null, semantic: `${name}.semantic.png`, depth: `${name}.depth.png` };
  if (frame.rgb) {
    const rgb = new Uint8Array(width * height * 3);
    for (let i = 0, j = 0; i < rgb.length; i += 3, j += 4) rgb.set(frame.rgb.subarray(j, j + 3), i);
    images.push([names.rgb!, { width, height, channels: 3, bitDepth: 8, data: rgb }]);
  }
  images.push([names.semantic, frame.semantic instanceof Uint8Array ? { width, height, channels: 1, bitDepth: 8, data: frame.semantic } : { width, height, channels: 1, bitDepth: 16, data: frame.semantic }]);
  images.push([names.depth, { width, height, channels: 1, bitDepth: 16, data: frame.depth16 }]);
  return { images, json: [`${name}.json`, new TextEncoder().encode(`${JSON.stringify({ ...frame.metadata, files: names }, null, 1)}\n`)] };
}

/**
 * The files of a frame, by name: `<name>.png` (the picture, RGB), `<name>.semantic.png`
 * (8- or 16-bit classes), `<name>.depth.png` (16-bit, × depth.scale metres) and
 * `<name>.json` (the metadata, with these file names). Same frame, same bytes.
 * For a compressor that works asynchronously, `synthFrameFilesAsync`.
 */
export function synthFrameFiles(frame: SynthFrame, opts: { name?: string; deflate?: (data: Uint8Array) => Uint8Array } = {}): Record<string, Uint8Array> {
  const { images, json } = frameImages(frame, opts, 'synthFrameFiles');
  const png = opts.deflate ? { deflate: opts.deflate } : {};
  const files: Record<string, Uint8Array> = {};
  for (const [n, img] of images) files[n] = encodePng(img, png);
  files[json[0]] = json[1];
  return files;
}

/**
 * `synthFrameFiles` with `encodePngAsync`: `deflate` may return a promise, and
 * without it the platform's `CompressionStream('deflate')` is used where there
 * is one (a browser), else Node's zlib. The same files, by the same names.
 */
export async function synthFrameFilesAsync(frame: SynthFrame, opts: { name?: string; deflate?: AsyncDeflate } = {}): Promise<Record<string, Uint8Array>> {
  const { images, json } = frameImages(frame, opts, 'synthFrameFilesAsync');
  const png = opts.deflate ? { deflate: opts.deflate } : {};
  const files: Record<string, Uint8Array> = {};
  for (const [n, img] of images) files[n] = await encodePngAsync(img, png);
  files[json[0]] = json[1];
  return files;
}

/** A COCO dataset whose masks are in COCO's compressed RLE (strings), as pycocotools reads and writes them. */
export interface CompressedCocoDataset extends Omit<CocoDataset, 'annotations'> {
  annotations: (Omit<CocoDataset['annotations'][number], 'segmentation'> & { segmentation: CocoRle & { counts: string } })[];
}

/** The same dataset with every mask in COCO's compressed RLE. */
export function compressCoco(dataset: CocoDataset): CompressedCocoDataset {
  if (!dataset || typeof dataset !== 'object' || !Array.isArray(dataset.annotations)) throw new Error('compressCoco: expected a COCO dataset (cocoDataset(...))');
  return {
    ...dataset,
    annotations: dataset.annotations.map((a, i) => {
      if (!a?.segmentation || !Array.isArray(a.segmentation.counts)) throw new Error(`compressCoco: annotations[${i}].segmentation must be an uncompressed RLE { size, counts: [...] }`);
      return { ...a, segmentation: { size: a.segmentation.size, counts: rleCompress(a.segmentation.counts) } };
    }),
  };
}
