// @vitest-environment jsdom
// FlowView.setNodeTint: colour named nodes on their own, with heat maps, rebuilds and batching.
import { afterEach, describe, expect, it } from 'vitest';
import { BoxGeometry, Color, type Material, Mesh, MeshBasicMaterial, MeshStandardMaterial, type Object3D } from 'three';
import { Path, Simulation, Sink, Source, Station, vec3 } from '../src/core/index.js';
import { FlowView, HEAT_NONE, modelLibrary } from '../src/three/index.js';

function stubRenderer() {
  const canvas = document.createElement('canvas');
  return {
    domElement: canvas,
    setPixelRatio() {},
    setSize() {},
    render() {},
    dispose() {},
    shadowMap: { enabled: false, type: 0 },
    capabilities: { maxTextureSize: 16384 },
    info: { render: { calls: 0, triangles: 0 } },
    outputColorSpace: '',
    toneMapping: 0,
  } as never;
}

/** Two belts into a station. */
function line() {
  const sim = new Simulation({ seed: 3 });
  const sink = new Sink(sim, { id: 'sink' });
  const st = new Station(sim, { id: 'st', position: vec3(10, 0.8, 0), processTime: 3, output: sink });
  const b = sim.track({ id: 'b', path: Path.line(vec3(5, 0.8, 0), vec3(10, 0.8, 0)) }).connect(st);
  const a = sim.track({ id: 'a', path: Path.line(vec3(0, 0.8, 0), vec3(5, 0.8, 0)) }).connect(b);
  new Source(sim, { id: 'in', output: a, interval: () => 2 });
  return sim;
}

const views: FlowView[] = [];
function view(opts: Partial<ConstructorParameters<typeof FlowView>[0]> = {}) {
  const container = document.createElement('div');
  document.body.append(container);
  const v = new FlowView({ container, source: line(), renderer: stubRenderer(), autoplay: false, ...opts });
  views.push(v);
  return v;
}
afterEach(() => {
  for (const v of views.splice(0)) v.dispose();
  document.body.innerHTML = '';
});

/** The coloured materials of node `id`'s own shapes. */
function colours(v: FlowView, id: string): string[] {
  const out: string[] = [];
  let root: Object3D | undefined;
  v.equipment.traverse((o) => {
    if (o.userData.nodeId === id) root ??= o;
  });
  root?.traverse((o) => {
    for (const m of [(o as Mesh).material ?? []].flat() as Material[]) if ((m as MeshBasicMaterial).color) out.push((m as MeshBasicMaterial).color.getHexString());
  });
  return out;
}
const heatPatch = (v: FlowView, id: string) => {
  let out: MeshBasicMaterial | undefined;
  v.scene.traverse((o) => {
    if (o.userData.heatKey === id) out = (o as Mesh).material as MeshBasicMaterial;
  });
  return out!;
};
const red = new Color(0xdd3333).getHexString();

describe('FlowView.setNodeTint', () => {
  it('colours one node or a list, says which, and puts the materials back on null', () => {
    const v = view();
    const before = colours(v, 'a');
    expect(before.length).toBeGreaterThan(0);
    const own = new Set<Material>();
    v.equipment.traverse((o) => [(o as Mesh).material ?? []].flat().forEach((m) => own.add(m as Material)));
    v.setNodeTint('a', '#dd3333');
    expect(new Set(colours(v, 'a'))).toEqual(new Set([red]));
    expect(colours(v, 'b')).not.toContain(red);
    expect(v.nodeTint('a')).toBe('#dd3333');
    expect(v.nodeTint('b')).toBeNull();
    v.setNodeTint(['a', 'b', 'st'], 0x3366cc);
    for (const id of ['a', 'b', 'st']) expect(v.nodeTint(id)).toBe('#3366cc');
    // CSS names and functions too.
    v.setNodeTint('st', 'rgb(221, 51, 51)');
    expect(v.nodeTint('st')).toBe('#dd3333');
    v.setNodeTint('st', 'Gold');
    expect(v.nodeTint('st')).toBe('#ffd700');
    // The shared materials were copied, never changed.
    v.setNodeTint(['a', 'b', 'st'], null);
    expect(colours(v, 'a')).toEqual(before);
    const after = new Set<Material>();
    v.equipment.traverse((o) => [(o as Mesh).material ?? []].flat().forEach((m) => after.add(m as Material)));
    expect(after).toEqual(own);
    expect(v.nodeTint('a')).toBeNull();
  });

  it('refuses an unknown id or a bad colour, and then changes nothing', () => {
    const v = view();
    expect(() => v.setNodeTint(['a', 'nope'], 'red')).toThrow(/nope/);
    expect(v.nodeTint('a')).toBeNull();
    for (const bad of ['notacolour', '', -1, 0x1000000, 1.5, NaN, {}, undefined, true])
      expect(() => v.setNodeTint('a', bad as never), String(bad)).toThrow(/FlowView.setNodeTint: colour must be/);
    expect(v.nodeTint('a')).toBeNull();
    v.dispose();
    expect(() => v.setNodeTint('a', 'red')).toThrow(/disposed/);
  });

  it('shows over the heat map on its own node, and heat comes back when it goes', () => {
    const v = view();
    v.setHeat('congestion');
    expect(heatPatch(v, 'a').color.getHex()).toBe(new Color(HEAT_NONE).getHex());
    v.setNodeTint('a', '#dd3333');
    expect(heatPatch(v, 'a').color.getHexString()).toBe(red);
    expect(heatPatch(v, 'b').color.getHex()).toBe(new Color(HEAT_NONE).getHex());
    // Tinted before the heat map is shown, too.
    v.setHeat(null);
    v.setNodeTint('b', '#dd3333');
    v.setHeat('congestion');
    expect(heatPatch(v, 'b').color.getHexString()).toBe(red);
    v.setNodeTint(['a', 'b'], null);
    expect(heatPatch(v, 'a').color.getHex()).toBe(new Color(HEAT_NONE).getHex());
    expect(heatPatch(v, 'b').color.getHex()).toBe(new Color(HEAT_NONE).getHex());
  });

  it('stays through setModels and node drawing changes, also when batched, and leaves the library alone', () => {
    for (const batch of [false, true]) {
      const v = view({ batch });
      v.setNodeTint('a', '#dd3333');
      expect(new Set(colours(v, 'a')), `batch ${batch}`).toEqual(new Set([red]));
      const material = new MeshStandardMaterial({ color: 0x00ff00 });
      let freed = 0;
      material.addEventListener('dispose', () => freed++);
      const lib = modelLibrary({ 'node:a': { src: new Mesh(new BoxGeometry(1, 1, 1), material) } });
      v.setModels(lib);
      expect(new Set(colours(v, 'a'))).toEqual(new Set([red]));
      v.setNodeDrawing('b', 'hidden');
      v.setNodeDrawing('b', 'built-in');
      expect(new Set(colours(v, 'a'))).toEqual(new Set([red]));
      v.setNodeTint('a', null);
      // Batched again: its meshes are merged with the others'.
      if (!batch) expect(colours(v, 'a')).toContain('00ff00');
      expect(material.color.getHex()).toBe(0x00ff00);
      v.setModels(null);
      expect(freed).toBe(0);
      v.setNodeTint('b', 'red');
      expect(new Set(colours(v, 'b'))).toEqual(new Set([new Color('red').getHexString()]));
    }
  });
});
