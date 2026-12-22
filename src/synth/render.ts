import { BoxGeometry, Color, InstancedMesh, LinearSRGBColorSpace, Matrix4, MeshBasicMaterial, NoToneMapping, Scene, WebGLRenderTarget } from 'three';
import type { Load } from '../core/load.js';
import { pose } from '../core/math.js';
import { writeMatrix } from '../three/loads.js';
import type { FlowView } from '../three/view.js';
import { type LabelledFrame, type MaskRegion, idColour, regionsFromIds } from './labels.js';

export interface IdPassOptions {
  /** Image size in pixels. Default: the view's canvas size. */
  width?: number;
  height?: number;
  /** Drop objects with fewer visible pixels. Default 4. */
  minArea?: number;
  /** Category of each load. Default: its kind. */
  category?: (load: Load) => string;
}

const black = new MeshBasicMaterial({ color: 0x000000, toneMapped: false });
const idMaterial = new MeshBasicMaterial({ toneMapped: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -4 });
const unit = new BoxGeometry(1, 1, 1).translate(0, 0.5, 0);

/**
 * Render the view's current frame as an ID image: everything in the scene is
 * drawn black (so equipment hides what is behind it), then every load as a box
 * in its own colour. Returns the visible loads with pixel masks and boxes, ready
 * for `cocoDataset`. Same scenario, seed, time and camera: same labels.
 */
export function renderIdPass(view: FlowView, opts: IdPassOptions = {}): { labels: LabelledFrame['objects']; width: number; height: number; pixels: Uint8Array } {
  const { labels, width, height, pixels } = idPass(view, opts);
  return { labels, width, height, pixels };
}

/**
 * The ID pass with what renderIdPass leaves out: the raw regions (keyed by
 * instance index, the id the pixels encode) and the loads in instance order.
 * @internal shared with renderSynthFrame.
 */
export function idPass(view: FlowView, opts: IdPassOptions = {}): { labels: LabelledFrame['objects']; width: number; height: number; pixels: Uint8Array; regions: MaskRegion[]; loads: Load[] } {
  const renderer = view.renderer;
  if (typeof renderer.readRenderTargetPixels !== 'function')
    throw new Error("renderIdPass needs a WebGL view: three's WebGPU renderer can't read the pixels back in one go. Use new FlowView, or createFlowView with backend 'webgl'");
  const canvas = renderer.domElement;
  const width = opts.width ?? canvas.width;
  const height = opts.height ?? canvas.height;
  const sim = view.sim;
  const loads: Load[] = [];
  const p = pose();
  const m = new Matrix4();
  for (const l of sim.loads) if (sim.poseOf(l, p)) loads.push(l);
  const mesh = new InstancedMesh(unit, idMaterial, Math.max(1, loads.length));
  mesh.count = loads.length;
  const c = new Color();
  loads.forEach((l, i) => {
    sim.poseOf(l, p);
    mesh.setMatrixAt(i, writeMatrix(l, p, m));
    const [r, g, b] = idColour(i);
    mesh.setColorAt(i, c.setRGB(r / 255, g / 255, b / 255, LinearSRGBColorSpace));
  });
  mesh.frustumCulled = false;
  const idScene = new Scene();
  idScene.add(mesh);
  const target = new WebGLRenderTarget(width, height);
  const before = { target: renderer.getRenderTarget(), clear: renderer.getClearColor(new Color()), alpha: renderer.getClearAlpha(), autoClear: renderer.autoClear, tone: renderer.toneMapping, override: view.scene.overrideMaterial, bg: view.scene.background, fog: view.scene.fog };
  const camera = view.camera;
  const aspect = 'aspect' in camera ? camera.aspect : null;
  try {
    if (aspect !== null && 'aspect' in camera) {
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
    }
    renderer.setRenderTarget(target);
    renderer.toneMapping = NoToneMapping;
    renderer.setClearColor(0x000000, 1);
    renderer.autoClear = false;
    renderer.clear(true, true, true);
    view.scene.overrideMaterial = black;
    view.scene.background = null;
    view.scene.fog = null;
    renderer.render(view.scene, camera);
    view.scene.overrideMaterial = null;
    renderer.render(idScene, camera);
    const pixels = new Uint8Array(width * height * 4);
    renderer.readRenderTargetPixels(target, 0, 0, width, height, pixels);
    const regions: MaskRegion[] = regionsFromIds(pixels, width, height, { bottomUp: true, minArea: opts.minArea ?? 4 });
    const category = opts.category ?? ((l: Load) => l.kind);
    return {
      width,
      height,
      pixels,
      regions,
      loads,
      labels: regions.map((r) => {
        const l = loads[r.id]!;
        return { ...r, id: l.id, category: category(l), extra: { load: l.id, kind: l.kind, dest: l.dest } };
      }),
    };
  } finally {
    view.scene.overrideMaterial = before.override;
    view.scene.background = before.bg;
    view.scene.fog = before.fog;
    renderer.setRenderTarget(before.target);
    renderer.setClearColor(before.clear, before.alpha);
    renderer.autoClear = before.autoClear;
    renderer.toneMapping = before.tone;
    if (aspect !== null && 'aspect' in camera) {
      camera.aspect = aspect;
      camera.updateProjectionMatrix();
    }
    target.dispose();
    mesh.dispose();
  }
}
