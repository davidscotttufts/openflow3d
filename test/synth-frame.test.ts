// @vitest-environment jsdom
// renderSynthFrame with a stub renderer that ray-casts the scene in software
// (jsdom has no WebGL): the colour picture is shaded from the scene's lights,
// the ID pass draws the load boxes where nothing in the scene is nearer, and the
// depth pass writes each pixel's planar depth packed as the depth shader packs
// it. So masks, depth, visibility, randomisation and determinism can be checked
// without a GPU. The shader itself only runs in a browser.
import { afterEach, describe, expect, it } from 'vitest';
import { BoxGeometry, Color, type Camera, DirectionalLight, InstancedMesh, type Light, type Material, Mesh, MeshStandardMaterial, type Object3D, Quaternion, Raycaster, type Scene, Vector2, Vector3 } from 'three';
import { Path, Simulation, Sink, Source, Station, vec3 } from '../src/core/index.js';
import { FlowView } from '../src/three/index.js';
import { maskFromRle, packDepthMm, rleArea } from '../src/synth/encode.js';
import { cocoDataset, idOf, regionsFromIds } from '../src/synth/labels.js';
import { renderIdPass } from '../src/synth/render.js';
import { compressCoco, renderSynthFrame, synthFrameFiles, synthFrameFilesAsync } from '../src/synth/frame.js';
import type { RandomiseSpec } from '../src/synth/randomise.js';

const W = 64;
const H = 48;

type Pass = { scene: Scene; camera: Camera; override: Material | null };

function rayRenderer() {
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  let target: unknown = null;
  const clear = new Color(0x123456);
  let alpha = 0.5;
  const passes = new Map<unknown, Pass[]>();
  const ray = new Raycaster();
  const visible = (o: Object3D | null): boolean => !o || (o.visible && visible(o.parent));
  const meshes = (scene: Scene) => {
    const out: Mesh[] = [];
    scene.traverse((o) => void ((o as Mesh).isMesh && visible(o) && out.push(o as Mesh)));
    return out;
  };
  const hit = (p: Pass, list: Mesh[], ndc: Vector2) => {
    ray.setFromCamera(ndc, p.camera);
    return ray.intersectObjects(list, false)[0] ?? null;
  };
  /** Shade a list of passes into RGBA, bottom row first (WebGL's order). */
  const shade = (list: Pass[] | undefined, out: Uint8Array, w: number, h: number) => {
    out.fill(0);
    if (!list?.length) return;
    const depth = list.some((p) => p.override?.name === 'openflow3d-depth');
    const idPass = list.length >= 2 && list[list.length - 1]!.scene.children.length === 1 && list[list.length - 1]!.scene.children[0] instanceof InstancedMesh;
    const main = list[0]!;
    const mainMeshes = meshes(main.scene);
    const idMeshes = idPass ? meshes(list[list.length - 1]!.scene) : [];
    const lights: Light[] = [];
    main.scene.traverse((o) => void ((o as Light).isLight && visible(o) && lights.push(o as Light)));
    main.camera.updateMatrixWorld();
    const ndc = new Vector2();
    const c = new Color();
    const n = new Vector3();
    const l = new Vector3();
    for (let py = 0; py < h; py++)
      for (let px = 0; px < w; px++) {
        ndc.set(((px + 0.5) / w) * 2 - 1, ((py + 0.5) / h) * 2 - 1);
        const o = (py * w + px) * 4;
        const a = hit(main, mainMeshes, ndc);
        if (depth) {
          if (a) out.set(packDepthMm(-a.point.clone().applyMatrix4(main.camera.matrixWorldInverse).z), o);
        } else if (idPass) {
          const b = hit(list[list.length - 1]!, idMeshes, ndc);
          if (b && (!a || b.distance <= a.distance + 0.02)) {
            (b.object as InstancedMesh).getColorAt(b.instanceId!, c);
            out.set([Math.round(c.r * 255), Math.round(c.g * 255), Math.round(c.b * 255), 255], o);
          }
        } else if (a) {
          const mm = (a.object as Mesh).material;
          const m = (Array.isArray(mm) ? mm[0] : mm) as MeshStandardMaterial;
          n.copy(a.face!.normal).transformDirection(a.object.matrixWorld);
          let light = 0.15;
          const tint = new Color(0, 0, 0);
          for (const L of lights) {
            const k = L instanceof DirectionalLight ? Math.max(0, n.dot(l.copy(L.getWorldPosition(new Vector3())).sub(L.target.getWorldPosition(new Vector3())).normalize())) : 0.3;
            tint.add(L.color.clone().multiplyScalar(L.intensity * k));
            light += 0;
          }
          c.copy(m.color ?? new Color(1, 1, 1)).multiply(tint.addScalar(light));
          out.set([Math.min(255, Math.round(c.r * 128)), Math.min(255, Math.round(c.g * 128)), Math.min(255, Math.round(c.b * 128)), 255], o);
        }
      }
  };
  const gl = { RGBA: 6408, UNSIGNED_BYTE: 5121, readPixels: (_x: number, _y: number, w: number, h: number, _f: number, _t: number, out: Uint8Array) => shade(passes.get(canvas), out, w, h) };
  return {
    domElement: canvas,
    setPixelRatio() {},
    setSize() {},
    dispose() {},
    shadowMap: { enabled: false, type: 0 },
    info: { render: { calls: 0, triangles: 0 } },
    outputColorSpace: '',
    toneMapping: 4,
    autoClear: true,
    getContext: () => gl,
    getRenderTarget: () => target,
    setRenderTarget: (t: unknown) => void (target = t),
    getClearColor: (c: Color) => c.copy(clear),
    getClearAlpha: () => alpha,
    setClearColor: (c: Color | number, a = 1) => {
      clear.set(c);
      alpha = a;
    },
    clear() {
      passes.set(target ?? canvas, []);
    },
    render(scene: Scene, camera: Camera) {
      const key = target ?? canvas;
      if (!target && this.autoClear) passes.set(key, []);
      if (!passes.has(key)) passes.set(key, []);
      // As three does before drawing: world matrices of the scene and camera.
      scene.updateMatrixWorld();
      if (!camera.parent) camera.updateMatrixWorld();
      passes.get(key)!.push({ scene, camera, override: scene.overrideMaterial });
    },
    readRenderTargetPixels(t: unknown, _x: number, _y: number, w: number, h: number, out: Uint8Array) {
      shade(passes.get(t), out, w, h);
    },
  };
}

const views: FlowView[] = [];
afterEach(() => {
  for (const v of views.splice(0)) v.dispose();
  document.body.innerHTML = '';
});

function makeView() {
  const sim = new Simulation({ seed: 3 });
  const sink = new Sink(sim, { id: 'sink' });
  const st = new Station(sim, { id: 'st', position: vec3(20, 0.8, 0), processTime: 60, output: sink });
  const t = sim.track({ id: 't', path: Path.line(vec3(0, 0.8, 0), vec3(20, 0.8, 0)), speed: 0.5 }).connect(st);
  new Source(sim, { id: 'in', output: t, interval: 6, make: () => ({ kind: 'tote' }) });
  const container = document.createElement('div');
  document.body.append(container);
  const renderer = rayRenderer();
  const view = new FlowView({ container, source: sim, renderer: renderer as never, autoplay: false });
  views.push(view);
  return { sim, view, renderer };
}

const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => v === b[i]);
const at = (x: number, y: number, z: number) => ({ min: { x, y, z }, max: { x, y, z } });
const overTrack: RandomiseSpec = { camera: { volume: { min: { x: 8, y: 4, z: 6 }, max: { x: 12, y: 6, z: 8 } }, target: { min: { x: 9, y: 0.8, z: -0.5 }, max: { x: 11, y: 1, z: 0.5 } }, roll: 4, fov: [40, 55] } };
const full: RandomiseSpec = {
  ...overTrack,
  lights: { count: [1, 3], existing: [0.6, 1.4] },
  materials: { loads: {}, equipment: {} },
  distractors: { count: [1, 3], volume: { min: { x: 2, y: 0, z: 2 }, max: { x: 18, y: 0.5, z: 3 } }, size: [0.3, 0.6] },
};

describe('renderSynthFrame (ray-cast stub renderer)', () => {
  it('instance masks are exactly the ID-pass pixels, boxes and areas match them, the semantic mask is their union', () => {
    const { view } = makeView();
    view.renderAt(40);
    view.setCamera({ x: 10, y: 5, z: 7 }, { x: 10, y: 0.8, z: 0 });
    const f = renderSynthFrame(view, { time: 40 });
    expect(f.width).toBe(W);
    expect(f.objects.length).toBeGreaterThan(2);
    // The same camera and time through the plain ID pass.
    const ids = renderIdPass(view, { width: W, height: H });
    const regions = regionsFromIds(ids.pixels, W, H, { bottomUp: true, minArea: 4 });
    expect(regions.map((r) => r.area)).toEqual(ids.labels.map((l) => l.area));
    const byLoad = new Map(ids.labels.map((l, i) => [l.id, regions[i]!.id]));
    const classes = f.metadata.semantic.classes;
    expect(classes).toEqual(['background', 'tote']);
    const union = new Uint8Array(W * H);
    for (const [k, o] of f.metadata.objects.entries()) {
      const instance = byLoad.get(o.id)!;
      const mask = maskFromRle(o.segmentation);
      for (let y = 0; y < H; y++)
        for (let x = 0; x < W; x++) {
          const p = ((H - 1 - y) * W + x) * 4;
          expect(mask[y * W + x]).toBe(idOf(ids.pixels[p]!, ids.pixels[p + 1]!, ids.pixels[p + 2]!) === instance ? 1 : 0);
        }
      expect(rleArea(o.segmentation)).toBe(o.area);
      const xs: number[] = [];
      const ys: number[] = [];
      mask.forEach((v, i) => v && (xs.push(i % W), ys.push(Math.floor(i / W)), (union[i] = 1)));
      expect(o.bbox).toEqual([Math.min(...xs), Math.min(...ys), Math.max(...xs) - Math.min(...xs) + 1, Math.max(...ys) - Math.min(...ys) + 1]);
      expect(f.objects[k]!.rle.counts.reduce((a, n, i) => a + (i % 2 ? n : 0), 0)).toBe(o.area);
    }
    expect([...f.semantic]).toEqual([...union]);
    // The objects feed cocoDataset; compressCoco gives the same masks as strings, with visibility as an attribute.
    const coco = compressCoco(cocoDataset([{ file: 'f.png', width: W, height: H, objects: f.objects }]));
    expect(coco.annotations.map((a) => a.segmentation)).toEqual(f.metadata.objects.map((o) => o.segmentation));
    expect(coco.annotations[0]!.attributes).toMatchObject({ visibility: f.objects[0]!.visibility, kind: 'tote' });
  });

  it('depth is the planar distance to a box at a known place, in metres and in the 16-bit image', () => {
    const { view } = makeView();
    // A 2 m cube far from the track, its front face 9 m in front of the camera.
    const cube = new Mesh(new BoxGeometry(2, 2, 2), new MeshStandardMaterial());
    cube.position.set(-40, 1, 0);
    view.scene.add(cube);
    const f = renderSynthFrame(view, { time: 10, params: { seed: 1, frame: 0, camera: { position: [-40, 1, 10], target: [-40, 1, 0], roll: 0, fov: 30 } } });
    const at = (x: number, y: number) => f.depth[y * W + x]!;
    // Centre and off-centre pixels on the face: the same planar depth (not the slant distance).
    for (const [x, y] of [[32, 24], [26, 20], [38, 28]] as const) {
      expect(at(x, y)).toBeCloseTo(9, 2);
      expect(Math.abs(f.depth16[y * W + x]! * f.metadata.depth.scale - 9)).toBeLessThanOrEqual(0.001);
    }
    // Below the cube, the floor (1 m under the camera) at its own planar depth; above the horizon nothing, which reads 0.
    expect(Math.abs(at(1, 40) - 1 / ((1 - (40.5 / H) * 2) * -Math.tan((15 * Math.PI) / 180)))).toBeLessThan(0.02);
    expect(at(1, 20)).toBe(0);
    expect(f.depth16[20 * W + 1]).toBe(0);
    expect(f.metadata.depth).toMatchObject({ encoding: 'png16', unit: 'm', scale: 0.001, nothing: 0, clipped: 0 });
    expect(f.metadata.camera.intrinsics!.fy).toBeCloseTo(H / 2 / Math.tan((15 * Math.PI) / 180), 4);
    // The face spans 2 m at 9 m: about 2 / 9 × fy pixels across.
    const across = [...Array(W).keys()].filter((x) => Math.abs(at(x, 24) - 9) < 0.01).length;
    expect(Math.abs(across - (2 / 9) * f.metadata.camera.intrinsics!.fy)).toBeLessThanOrEqual(1.5);
    // A coarser scale for long halls.
    const g = renderSynthFrame(view, { time: 10, depthScale: 0.01, params: { seed: 1, frame: 0, camera: { position: [-40, 1, 10], target: [-40, 1, 0], roll: 0, fov: 30 } } });
    expect(g.depth16[24 * W + 32]).toBe(900);
  });

  it('same seed and frame: byte-identical files; another seed: a different frame; metadata makes it again', () => {
    const { view } = makeView();
    const a = synthFrameFiles(renderSynthFrame(view, { time: 40, seed: 5, frame: 2, randomise: full }));
    const b = synthFrameFiles(renderSynthFrame(view, { time: 40, seed: 5, frame: 2, randomise: full }));
    expect(Object.keys(a)).toEqual(['frame-000002.png', 'frame-000002.semantic.png', 'frame-000002.depth.png', 'frame-000002.json']);
    for (const k of Object.keys(a)) expect(same(b[k]!, a[k]!)).toBe(true);
    const meta = JSON.parse(new TextDecoder().decode(a['frame-000002.json']));
    expect(meta.randomisation.lights.added.length).toBeGreaterThanOrEqual(1);
    expect(meta.randomisation.materials.loads.length).toBeGreaterThan(0);
    expect(meta.randomisation.materials.equipment.length).toBeGreaterThan(0);
    expect(meta.randomisation.distractors.length).toBeGreaterThanOrEqual(1);
    // The camera looks from its position at its target, rolled by its roll (checked from the written quaternion).
    const { position, target, roll } = meta.randomisation.camera;
    const q = new Quaternion(...meta.camera.quaternion);
    const forward = new Vector3(0, 0, -1).applyQuaternion(q);
    const wanted = new Vector3(...target).sub(new Vector3(...position)).normalize();
    expect(forward.distanceTo(wanted)).toBeLessThan(1e-9);
    const right = new Vector3(1, 0, 0).applyQuaternion(q);
    expect(Math.abs(roll)).toBeGreaterThan(0.01);
    expect(right.y).toBeCloseTo(Math.sin((roll * Math.PI) / 180) * Math.sqrt(1 - wanted.y ** 2), 9);
    expect(meta.camera.fov).toBe(meta.randomisation.camera.fov);
    expect(meta.files).toEqual({ rgb: 'frame-000002.png', semantic: 'frame-000002.semantic.png', depth: 'frame-000002.depth.png' });
    // From the written metadata alone: the same frame.
    const again = synthFrameFiles(renderSynthFrame(view, { time: meta.time, params: meta.randomisation }));
    for (const k of Object.keys(a)) expect(same(again[k]!, a[k]!)).toBe(true);
    // Another seed: other values, another picture.
    const c = synthFrameFiles(renderSynthFrame(view, { time: 40, seed: 6, frame: 2, randomise: full }));
    expect(same(c['frame-000002.png']!, a['frame-000002.png']!)).toBe(false);
    expect(same(c['frame-000002.json']!, a['frame-000002.json']!)).toBe(false);
  });

  it('synthFrameFilesAsync: the same files with a compressor that answers with a promise', async () => {
    const { view } = makeView();
    const frame = renderSynthFrame(view, { time: 40, seed: 5, frame: 2, randomise: full });
    const zlib = (await import('node:zlib')) as typeof import('node:zlib');
    const sync = (d: Uint8Array) => new Uint8Array(zlib.deflateSync(d, { level: 9 }));
    const a = synthFrameFiles(frame);
    const b = await synthFrameFilesAsync(frame, { deflate: async (d) => sync(d) });
    expect(Object.keys(b)).toEqual(Object.keys(a));
    for (const k of Object.keys(a)) expect(same(b[k]!, a[k]!), k).toBe(true);
    expect(() => synthFrameFiles(frame, { deflate: (async (d: Uint8Array) => sync(d)) as never })).toThrow(/use encodePngAsync/);
    await expect(synthFrameFilesAsync(frame, { nope: 1 } as never)).rejects.toThrow(/synthFrameFilesAsync/);
  });

  it('puts the view back as it was: camera, lights, materials, scene', () => {
    const { view } = makeView();
    view.renderAt(40);
    view.setCamera({ x: 3, y: 9, z: 9 }, { x: 5, y: 0, z: 0 });
    const cam = view.camera;
    const before = { p: cam.position.clone(), q: cam.quaternion.clone(), fov: (cam as { fov?: number }).fov, children: view.scene.children.length };
    const lights: [Light, number][] = [];
    view.scene.traverse((o) => void ((o as Light).isLight && lights.push([o as Light, (o as Light).intensity])));
    const mats: [MeshStandardMaterial, number, number][] = [];
    for (const root of [view.loads.object, view.equipment])
      root.traverse((o) => {
        const m = (o as Mesh).material as MeshStandardMaterial | undefined;
        if ((o as Mesh).isMesh && m?.color) mats.push([m, m.color.getHex(), m.roughness]);
      });
    expect(mats.length).toBeGreaterThan(0);
    renderSynthFrame(view, { time: 40, seed: 3, randomise: full });
    expect(cam.position.equals(before.p)).toBe(true);
    expect(cam.quaternion.equals(before.q)).toBe(true);
    expect((cam as { fov?: number }).fov).toBe(before.fov);
    expect(view.scene.children.length).toBe(before.children);
    for (const [l, i] of lights) expect(l.intensity).toBe(i);
    for (const [m, hex, r] of mats) {
      expect(m.color.getHex()).toBe(hex);
      expect(m.roughness).toBe(r);
    }
    expect(view.scene.overrideMaterial).toBeNull();
  });

  it('visibility: hidden parts lower it, minVisibility drops those objects and lists them', () => {
    const { view } = makeView();
    // A low wall in front of the left half of the track hides the lower part of those loads.
    const wall = new Mesh(new BoxGeometry(11, 1.2, 0.1), new MeshStandardMaterial());
    wall.position.set(4.5, 0.6, 0.9);
    view.scene.add(wall);
    const params = { seed: 1, frame: 0, camera: { position: [8, 2.4, 5] as [number, number, number], target: [8, 0.9, 0] as [number, number, number], roll: 0, fov: 60 } };
    const all = renderSynthFrame(view, { time: 40, params });
    const vis = all.objects.map((o) => o.visibility);
    expect(vis.some((v) => v < 0.9)).toBe(true);
    // An object in plain view: its visible pixels are all the pixels its box covers.
    expect(vis.some((v) => v === 1)).toBe(true);
    for (const v of vis) expect(v).toBeGreaterThan(0);
    for (const v of vis) expect(v).toBeLessThanOrEqual(1);
    const kept = renderSynthFrame(view, { time: 40, params, minVisibility: 0.9 });
    expect(kept.objects.map((o) => o.id)).toEqual(all.objects.filter((o) => o.visibility >= 0.9).map((o) => o.id));
    expect(kept.metadata.filters.dropped.map((d) => d.id)).toEqual(all.objects.filter((o) => o.visibility < 0.9).map((o) => o.id));
    expect(kept.metadata.filters.minVisibility).toBe(0.9);
    // Dropped objects are not in the semantic mask either.
    const keptPixels = kept.objects.reduce((a, o) => a + o.area, 0);
    expect([...kept.semantic].filter((v) => v > 0).length).toBe(keptPixels);
  });

  it('refuses bad options, naming them', () => {
    const { view } = makeView();
    expect(() => renderSynthFrame(view, { minVisibility: 2 })).toThrow(/minVisibility must be a fraction from 0 to 1/);
    expect(() => renderSynthFrame(view, { seeds: 1 } as never)).toThrow(/unknown option "seeds" \(did you mean "seed"\?\)/);
    expect(() => renderSynthFrame(view, { randomise: {}, params: { seed: 1, frame: 0 } })).toThrow(/not both/);
    expect(() => renderSynthFrame(view, { depthScale: 0 })).toThrow(/depthScale must be metres per step/);
    expect(() => renderSynthFrame(view, { time: 40, randomise: overTrack, classes: ['case'] })).toThrow(/category "tote" is not in classes/);
    expect(() => renderSynthFrame(view, { time: 40, params: { seed: 1, frame: 0, materials: { loads: [], equipment: [{ hue: 0, saturation: 0, lightness: 0, roughness: 0 }] } } })).toThrow(/materials\.equipment has 1 entries but the view has \d+/);
    expect(() => renderSynthFrame(view, { randomise: { camera: { volume: at(0, 1, 0), target: at(0, 1, 0) } } })).toThrow(/same point/);
  });
});
