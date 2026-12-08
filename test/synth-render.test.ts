// @vitest-environment jsdom
// renderIdPass with a stub renderer that rasterises the ID scene in software
// (jsdom has no WebGL): each load instance becomes a small square of its ID
// colour at its projected centre, so the labels, ids and state restoring can be
// checked without a GPU.
import { afterEach, describe, expect, it } from 'vitest';
import { Color, InstancedMesh, Matrix4, NoToneMapping, type Object3D, type Camera, type Scene, Vector3, ACESFilmicToneMapping } from 'three';
import { Path, Simulation, Sink, Source, Station, vec3 } from '../src/core/index.js';
import { FlowView } from '../src/three/index.js';
import { cocoDataset, idOf } from '../src/synth/labels.js';
import { renderIdPass } from '../src/synth/render.js';

function softRenderer() {
  const canvas = document.createElement('canvas');
  canvas.width = 160;
  canvas.height = 120;
  let target: unknown = null;
  const clear = new Color(0x123456);
  let alpha = 0.5;
  let last: { scene: Scene; camera: Camera } | null = null;
  const log: { target: unknown; override: unknown; ids: boolean }[] = [];
  const r = {
    domElement: canvas,
    setPixelRatio() {},
    setSize() {},
    dispose() {},
    shadowMap: { enabled: false, type: 0 },
    info: { render: { calls: 0, triangles: 0 } },
    outputColorSpace: '',
    toneMapping: ACESFilmicToneMapping as number,
    autoClear: true,
    log,
    getRenderTarget: () => target,
    setRenderTarget: (t: unknown) => void (target = t),
    getClearColor: (c: Color) => c.copy(clear),
    getClearAlpha: () => alpha,
    setClearColor: (c: Color | number, a = 1) => {
      clear.set(c);
      alpha = a;
    },
    clear() {},
    render(scene: Scene, camera: Camera) {
      let ids = false;
      scene.traverse((o: Object3D) => {
        if (o instanceof InstancedMesh && scene.children.length === 1 && scene.children[0] === o) ids = true;
      });
      log.push({ target, override: scene.overrideMaterial, ids });
      if (ids) last = { scene, camera };
    },
    readRenderTargetPixels(_t: unknown, _x: number, _y: number, w: number, h: number, out: Uint8Array) {
      out.fill(0);
      if (!last) return;
      const mesh = last.scene.children[0] as InstancedMesh;
      const m = new Matrix4();
      const p = new Vector3();
      const c = new Color();
      last.camera.updateMatrixWorld();
      for (let i = 0; i < mesh.count; i++) {
        mesh.getMatrixAt(i, m);
        p.setFromMatrixPosition(m).project(last.camera);
        if (Math.abs(p.x) > 1 || Math.abs(p.y) > 1 || p.z > 1) continue;
        mesh.getColorAt(i, c);
        const px = Math.floor(((p.x + 1) / 2) * w);
        const py = Math.floor(((p.y + 1) / 2) * h); // bottom-up rows, as WebGL reads them
        for (let dy = -1; dy <= 1; dy++)
          for (let dx = -1; dx <= 1; dx++) {
            const x = px + dx;
            const y = py + dy;
            if (x < 0 || y < 0 || x >= w || y >= h) continue;
            out.set([Math.round(c.r * 255), Math.round(c.g * 255), Math.round(c.b * 255), 255], (y * w + x) * 4);
          }
      }
    },
  };
  return r;
}

const views: FlowView[] = [];
afterEach(() => {
  for (const v of views.splice(0)) v.dispose();
  document.body.innerHTML = '';
});

describe('renderIdPass (software stub renderer)', () => {
  it('labels every visible load with its own id and kind, and restores the renderer and scene', () => {
    const sim = new Simulation({ seed: 3 });
    const sink = new Sink(sim, { id: 'sink' });
    const st = new Station(sim, { id: 'st', position: vec3(20, 0.8, 0), processTime: 60, output: sink });
    const t = sim.track({ id: 't', path: Path.line(vec3(0, 0.8, 0), vec3(20, 0.8, 0)), speed: 0.5 }).connect(st);
    new Source(sim, { id: 'in', output: t, interval: 6, make: () => ({ kind: 'tote' }) });
    sim.run(40);
    const container = document.createElement('div');
    document.body.append(container);
    const renderer = softRenderer();
    const v = new FlowView({ container, source: sim, renderer: renderer as never, autoplay: false });
    views.push(v);
    const all = [...sim.loads];
    const loads = all.length;
    expect(loads).toBeGreaterThan(2);
    const camera = v.camera as { aspect?: number };
    const aspect = camera.aspect;

    const out = renderIdPass(v, { width: 160, height: 120 });
    expect(out.width).toBe(160);
    expect(out.pixels.length).toBe(160 * 120 * 4);
    // Every load on the track is visible here, each once, with its own id and kind.
    expect(out.labels.length).toBe(loads);
    const ids = out.labels.map((l) => l.id);
    expect(new Set(ids).size).toBe(loads);
    expect(ids.sort()).toEqual(all.map((l) => l.id).sort());
    for (const l of out.labels) {
      expect(l.category).toBe('tote');
      expect(l.area).toBe(9);
      expect(l.bbox[2]).toBe(3);
    }
    // The ID colours in the image decode to the instance indices the labels were made from.
    const seen = new Set<number>();
    for (let i = 0; i < out.pixels.length; i += 4) {
      const id = idOf(out.pixels[i]!, out.pixels[i + 1]!, out.pixels[i + 2]!);
      if (id >= 0) seen.add(id);
    }
    expect(seen.size).toBe(loads);
    // The scene is drawn black first (it hides loads behind equipment), then the loads, into an offscreen target.
    const passes = renderer.log.slice(-2);
    expect(passes[0]!.ids).toBe(false);
    expect(passes[0]!.override).not.toBeNull();
    expect(passes[1]!.ids).toBe(true);
    expect(passes[0]!.target).not.toBeNull();
    // Everything the pass changed is put back.
    expect(renderer.getRenderTarget()).toBeNull();
    expect(renderer.toneMapping).toBe(ACESFilmicToneMapping);
    expect(renderer.toneMapping).not.toBe(NoToneMapping);
    expect(renderer.autoClear).toBe(true);
    expect(renderer.getClearAlpha()).toBe(0.5);
    expect(renderer.getClearColor(new Color()).getHex()).toBe(0x123456);
    expect(v.scene.overrideMaterial).toBeNull();
    expect(camera.aspect).toBe(aspect);
    // Same time and camera: same labels.
    expect(renderIdPass(v, { width: 160, height: 120 }).labels).toEqual(out.labels);
    // minArea drops small objects; the labels feed cocoDataset as they are.
    expect(renderIdPass(v, { width: 160, height: 120, minArea: 10 }).labels).toEqual([]);
    const coco = cocoDataset([{ file: 'f.png', width: 160, height: 120, objects: out.labels }]);
    expect(coco.annotations).toHaveLength(loads);
    expect(coco.categories).toEqual([{ id: 1, name: 'tote' }]);
  });

  it('cocoDataset refuses frames without objects, naming the frame', () => {
    expect(() => cocoDataset([{ file: 'a.png', width: 1, height: 1 } as never])).toThrow(/frames\[0\]\.objects must be a list/);
    expect(() => cocoDataset(null as never)).toThrow(/frames must be a list/);
  });
});
