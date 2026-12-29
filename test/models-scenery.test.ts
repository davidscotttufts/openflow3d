// @vitest-environment jsdom
// The `scenery:<name>` model slot: a fixed model that is no piece of equipment (the hall, a mezzanine, a machine that
// is not simulated), drawn once at its own place in the world.
import { BoxGeometry, Box3, Group, Mesh, MeshStandardMaterial, type Object3D } from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkModelSlots, isKnownSlot } from '../src/assets/index.js';
import { Path, Simulation, Sink, vec3 } from '../src/core/index.js';
import { FlowView, modelLibrary } from '../src/three/index.js';

function stubRenderer() {
  const canvas = document.createElement('canvas');
  canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600, x: 0, y: 0, toJSON() {} }) as DOMRect;
  return { domElement: canvas, setPixelRatio() {}, setSize() {}, render: vi.fn(), dispose() {}, shadowMap: { enabled: false, type: 0 }, capabilities: { maxTextureSize: 16384 }, info: { render: { calls: 0, triangles: 0 } }, outputColorSpace: '', toneMapping: 0, toneMappingExposure: 1 };
}
const views: FlowView[] = [];
afterEach(() => {
  while (views.length) views.pop()!.dispose();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});
function view(sim: Simulation, models: ReturnType<typeof modelLibrary> | undefined) {
  const container = document.createElement('div');
  for (const [k, n] of [['clientWidth', 800], ['clientHeight', 600]] as const) Object.defineProperty(container, k, { value: n });
  document.body.append(container);
  const v = new FlowView({ container, source: sim, renderer: stubRenderer() as never, autoplay: false, ...(models && { models }) });
  views.push(v);
  return v;
}
const box = (x: number, y: number, z: number) => {
  const g = new Group();
  g.add(new Mesh(new BoxGeometry(x, y, z), new MeshStandardMaterial()));
  return g;
};
function plant() {
  const sim = new Simulation();
  const sink = new Sink(sim, { id: 'sink' });
  sim.track({ id: 't', path: Path.line(vec3(0, 0.8, 0), vec3(4, 0.8, 0)) }).connect(sink);
  return sim;
}
const named = (v: FlowView, name: string): Object3D[] => {
  const out: Object3D[] = [];
  v.scene.traverse((o) => o.name === name && out.push(o));
  return out;
};

describe('scenery model slot', () => {
  it('is a known slot: checkModelSlots has nothing to say about it', () => {
    expect(isKnownSlot('scenery:hall')).toBe(true);
    expect(isKnownSlot('scenery:')).toBe(false);
    expect(checkModelSlots(['scenery:hall', 'scenery:mezzanine'], ['t', 'sink'])).toEqual([]);
  });

  it('draws the model once at real size, at its offset and heading, and keeps it over setModels', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const lib = modelLibrary({ 'scenery:machine': { src: box(2, 1, 1), offset: [20, 0, -5], rotateY: 90 } });
    const v = view(plant(), lib);
    expect(warn).not.toHaveBeenCalled();
    const [o, ...more] = named(v, 'scenery:machine');
    expect(more).toEqual([]);
    const b = new Box3().setFromObject(o!);
    // 2 × 1 × 1 m turned a quarter: 1 m along x, 2 m along z, centred on (20, −5).
    expect(b.max.x - b.min.x).toBeCloseTo(1, 5);
    expect(b.max.z - b.min.z).toBeCloseTo(2, 5);
    expect((b.max.x + b.min.x) / 2).toBeCloseTo(20, 5);
    expect((b.max.z + b.min.z) / 2).toBeCloseTo(-5, 5);
    v.setModels(lib);
    expect(named(v, 'scenery:machine').length).toBe(1);
    v.setModels(null);
    expect(named(v, 'scenery:machine').length).toBe(0);
  });

  it('changes nothing without such a slot', () => {
    const v = view(plant(), undefined);
    const names: string[] = [];
    v.scene.traverse((o) => o.name.startsWith('scenery:') && names.push(o.name));
    expect(names).toEqual([]);
  });
});
