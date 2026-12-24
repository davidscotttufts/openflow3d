import { AnimationClip, Box3, BoxGeometry, NumberKeyframeTrack, Group, type InstancedMesh, Matrix4, Mesh, MeshStandardMaterial, PerspectiveCamera, Raycaster, Vector2, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { boxMesh, inspectGltf, writeGlb } from '../src/assets/index.js';
import { Path, Simulation, Sink, Station, StorageAisle, vec3 } from '../src/core/index.js';
import { LoadLayer, ModelAnimator, defaultRenderers, defaultTheme, loadModels, materialCache, modelLibrary } from '../src/three/index.js';

/** A tote-like model in centimetres: a base and two walls, 60 × 32 × 40 cm. */
function toteGlb(): ArrayBuffer {
  const bytes = writeGlb([
    boxMesh('base', [-30, 0, -20], [30, 3, 20], { color: [0.2, 0.4, 0.8] }),
    boxMesh('wallA', [-30, 0, -20], [30, 32, -18], { color: [0.2, 0.4, 0.8] }),
    boxMesh('wallB', [-30, 0, 18], [30, 32, 20], { color: [0.9, 0.5, 0.1] }),
  ]);
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

/** A box that slides 1 m along x over 2 s. */
function sliderGlb(): ArrayBuffer {
  const bytes = writeGlb([boxMesh('slider', [0, 0, 0], [0.2, 0.2, 0.2])], [{ name: 'slide', channels: [{ mesh: 0, path: 'translation', times: [0, 2], values: [0, 0, 0, 1, 0, 0] }] }]);
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function line(sim: Simulation, kind = 'tote') {
  const sink = new Sink(sim, { id: 'sink' });
  const t = sim.track({ id: 't', path: Path.line(vec3(0, 0, 0), vec3(20, 0, 0)) }).connect(sink);
  const loads = [0, 1, 2].map(() => sim.createLoad({ kind }));
  for (const l of loads) {
    t.accept(l);
    sim.run(1.2);
  }
  return loads;
}

describe('assets', () => {
  it('writeGlb output is read back by the inspector', () => {
    const r = inspectGltf(new Uint8Array(toteGlb()));
    expect(r.meshes.length).toBe(3);
    expect(r.triangles).toBe(36);
    expect(r.vertices).toBe(72);
    expect(r.size).toEqual([60, 32, 40]);
    expect(r.advice.join(' ')).not.toMatch(/centimetres/);
    const a = inspectGltf(new Uint8Array(sliderGlb()));
    expect(a.animations).toEqual([{ name: 'slide', channels: 1, duration: 2 }]);
  });
});

describe('model slots', () => {
  it('loads a GLB and fits it to a unit box for loads', async () => {
    const lib = await loadModels({ load: toteGlb() });
    const m = lib.forLoad('anything')!;
    expect(m.parts.length).toBe(3);
    expect(m.size.x).toBeCloseTo(1);
    expect(m.size.y).toBeCloseTo(1);
    expect(m.size.z).toBeCloseTo(1);
    const box = new Box3().setFromObject(m.root);
    expect(box.min.y).toBeCloseTo(0);
    expect(box.min.x).toBeCloseTo(-0.5);
  });

  it('picks a load\'s variant slot when it has one, else its kind\'s', async () => {
    const lib = await loadModels({ 'load:tote': toteGlb(), 'load:tote:empty': toteGlb() });
    expect(lib.forLoadOf({ kind: 'tote', data: { model: 'empty' } })).toBe(lib.forLoadOf({ kind: 'tote', data: { model: 'empty' } }));
    expect(lib.forLoadOf({ kind: 'tote', data: { model: 'empty' } })).not.toBe(lib.forLoad('tote'));
    expect(lib.forLoadOf({ kind: 'tote', data: { model: 'nosuch' } })).toBe(lib.forLoad('tote'));
    expect(lib.forLoadOf({ kind: 'tote', data: {} })).toBe(lib.forLoad('tote'));
  });

  it('keeps real size with fit none, after scale and rotation', async () => {
    const lib = await loadModels({ operator: { src: toteGlb(), scale: 0.01, rotateY: 90 } });
    const m = lib.get('operator')!;
    expect(m.size.x).toBeCloseTo(0.4); // turned: width now along x
    expect(m.size.z).toBeCloseTo(0.6);
    expect(m.size.y).toBeCloseTo(0.32);
  });

  it('LoadLayer draws loads with a kind model as instanced parts, and picks them', async () => {
    const sim = new Simulation();
    const loads = line(sim);
    const lib = await loadModels({ 'load:tote': toteGlb() });
    const layer = new LoadLayer(defaultTheme, 2, lib); // small: forces growth
    layer.sync(sim);
    expect(layer.count).toBe(3);
    const modelMeshes = layer.object.children.filter((c) => c.name.startsWith('loads:model'));
    expect(modelMeshes.length).toBe(3);
    expect(modelMeshes.every((m) => (m as unknown as { count: number }).count === 3)).toBe(true);
    expect(layer.mesh.count).toBe(0); // nothing drawn as a box

    const target = sim.poseOf(loads[1]!)!;
    const cam = new PerspectiveCamera(30, 1, 0.1, 100);
    cam.position.set(target.x, 10, target.z);
    cam.lookAt(target.x, 0, target.z);
    cam.updateMatrixWorld();
    const ray = new Raycaster();
    ray.setFromCamera(new Vector2(0, 0), cam);
    expect(layer.pick(ray)).toBe(loads[1]!.id);
  });

  it('switches to the far version by distance from the camera', async () => {
    const sim = new Simulation();
    line(sim);
    const lib = await loadModels({ load: { src: toteGlb(), lod: [{ distance: 50, src: null }] } });
    const layer = new LoadLayer(defaultTheme, 8, lib);
    const cam = new PerspectiveCamera();
    cam.position.set(5, 5, 5);
    cam.updateMatrixWorld();
    layer.sync(sim, cam);
    expect(layer.mesh.count).toBe(0);
    cam.position.set(500, 5, 5);
    cam.updateMatrixWorld();
    layer.sync(sim, cam);
    expect(layer.mesh.count).toBe(3); // far away: plain boxes
  });

  it('animations follow simulation time, not the wall clock', async () => {
    const lib = await loadModels({ 'node:st': { src: sliderGlb(), animation: { drive: (_n, s, d) => s.time % d } } });
    const sim = new Simulation();
    const st = new Station(sim, { id: 'st', position: vec3(0, 0, 0), processTime: 1 });
    const v = defaultRenderers.map((r) => r(st, { theme: defaultTheme, material: materialCache(), models: lib })).find(Boolean)!;
    expect(v.object.name).toBe('model:st');
    const slider = v.object.getObjectByName('slider')!;
    sim.run(0.5);
    v.update!(st, sim);
    const a = slider.position.x;
    sim.run(1.0); // t = 1.5
    v.update!(st, sim);
    expect(a).toBeCloseTo(0.25, 2);
    expect(slider.position.x).toBeCloseTo(0.75, 2);
  });

  it('station, operator and aisle part slots replace the built-in shapes', () => {
    const figure = new Group();
    figure.add(new Mesh(new BoxGeometry(0.5, 1.8, 0.3), new MeshStandardMaterial()));
    const shuttle = new Group();
    shuttle.add(new Mesh(new BoxGeometry(1, 0.2, 0.8), new MeshStandardMaterial()), new Mesh(new BoxGeometry(0.2, 0.1, 0.1), new MeshStandardMaterial()));
    const lib = modelLibrary({ operator: { src: figure }, 'aisle.shuttle': { src: shuttle } });
    expect(lib.get('aisle.shuttle')!.size.x).toBeCloseTo(1); // unit fit by default

    const sim = new Simulation();
    const st = new Station(sim, { id: 'st', position: vec3(0, 0.8, 0), processTime: 1 });
    const aisle = new StorageAisle(sim, { id: 'a', position: vec3(5, 0, 0), levels: 3, bays: 4 });
    const ctx = { theme: defaultTheme, material: materialCache(), models: lib };
    const sv = defaultRenderers.map((r) => r(st, ctx)).find(Boolean)!;
    const sz = new Box3().setFromObject(sv.object).getSize(new Vector3());
    expect(sz.y).toBeCloseTo(1.8, 1); // the operator model is the tallest thing
    const av = defaultRenderers.map((r) => r(aisle, ctx)).find(Boolean)!;
    const parts = av.object.getObjectByName('aisle:a:shuttles')!;
    expect(parts.children.length).toBe(2); // one InstancedMesh per model part
    av.update!(aisle, sim);
    expect(lib.owns((parts.children[0] as Mesh).geometry)).toBe(true);
  });

  it('varied models: each placement picks a variant and is dressed by its key, the same every time', () => {
    const man = new Group();
    man.add(new Mesh(new BoxGeometry(0.5, 1.8, 0.3), new MeshStandardMaterial()));
    const woman = new Group();
    woman.add(new Mesh(new BoxGeometry(0.45, 1.6, 0.3), new MeshStandardMaterial()));
    const lib = modelLibrary({
      operator: { src: man, variants: [woman], variant: (k) => k % 2, vary: (o, k) => o.scale.setScalar(k > 9 ? 1.1 : 1) },
    });
    const op = lib.get('operator')!;
    const h = (k: number) => new Box3().setFromObject(op.copyFor(k).object).getSize(new Vector3()).y;
    expect(h(0)).toBeCloseTo(1.8);
    expect(h(1)).toBeCloseTo(1.6);
    expect(h(11)).toBeCloseTo(1.76);
    expect(op.copyFor(1).model).toBe(op.variants[0]);
    expect(lib.owns((op.variants[0]!.parts[0]!).geometry)).toBe(true);
    // Stations show different people: the station's id is the key.
    const sim = new Simulation();
    const ctx = { theme: defaultTheme, material: materialCache(), models: lib };
    const heights = ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => {
      const st = new Station(sim, { id, position: vec3(0, 0.8, 0), processTime: 1 });
      return new Box3().setFromObject(defaultRenderers.map((r) => r(st, ctx)).find(Boolean)!.object).getSize(new Vector3()).y.toFixed(2);
    });
    expect(new Set(heights).size).toBeGreaterThan(1);
  });

  it('an operator with no load in front stands at ease (idle clip), and works when a load arrives', () => {
    const man = new Group();
    const arm = new Mesh(new BoxGeometry(0.2, 0.6, 0.2), new MeshStandardMaterial());
    arm.name = 'arm';
    man.add(new Mesh(new BoxGeometry(0.5, 1.8, 0.3), new MeshStandardMaterial()), arm);
    // The arm hangs at y = 0 in the idle clip and reaches out at y = 1 in the work clip.
    man.animations = [
      new AnimationClip('Idle', 1, [new NumberKeyframeTrack('arm.position[y]', [0, 1], [0, 0])]),
      new AnimationClip('Work', 1, [new NumberKeyframeTrack('arm.position[y]', [0, 1], [1, 1])]),
    ];
    const lib = modelLibrary({ operator: { src: man, animation: { clip: 'Work', states: { idle: 'Idle', working: 'Work' } } } });
    const sim = new Simulation();
    const st = new Station(sim, { id: 'st', position: vec3(0, 0.8, 0), processTime: 100 });
    const ctx = { theme: defaultTheme, material: materialCache(), models: lib };
    const v = defaultRenderers.map((r) => r(st, ctx)).find(Boolean)!;
    const armY = () => v.object.getObjectByName('arm')!.position.y;
    v.update!(st, sim);
    expect(armY()).toBeCloseTo(0); // nothing to pick: arms down
    st.accept(sim.createLoad({ kind: 'tote' }));
    sim.run(1);
    v.update!(st, sim);
    expect(armY()).toBeCloseTo(1); // a tote in front: working
  });

  it('conveyor roller and support slots replace the plain rollers and legs', () => {
    const roller = new Group();
    roller.add(new Mesh(new BoxGeometry(0.05, 0.05, 0.4).translate(0, -0.025, 0), new MeshStandardMaterial()));
    const frame = new Group();
    for (const z of [-0.25, 0.25]) frame.add(new Mesh(new BoxGeometry(0.06, 1, 0.06).translate(0, 0.5, z), new MeshStandardMaterial()));
    const lib = modelLibrary({ 'track.roller': { src: roller }, 'track.support': { src: frame } });
    const sim = new Simulation();
    const t = sim.track({ id: 't', path: Path.line(vec3(0, 0.8, 0), vec3(6, 0.8, 0)), style: 'roller' });
    const ctx = { theme: defaultTheme, material: materialCache(), models: lib };
    const v = defaultRenderers.map((r) => r(t, ctx)).find(Boolean)!;
    const rollers = v.object.getObjectByName('track:t:rollers')!;
    const n = (rollers.children[0] as InstancedMesh).count;
    expect(n).toBe(40); // one every 0.15 m over 6 m
    expect(lib.owns((rollers.children[0] as Mesh).geometry)).toBe(true);
    const rb = new Box3().setFromObject(rollers);
    expect(rb.max.y - rb.min.y).toBeCloseTo(0.05, 3); // real height kept
    expect(rb.max.z - rb.min.z).toBeCloseTo(0.54, 3); // stretched across the 0.56 m bed
    const supports = v.object.getObjectByName('track:t:supports')!;
    expect(supports.children.length).toBe(2); // two legs in the model
    expect((supports.children[0] as InstancedMesh).count).toBe(5); // every 1.5 m, both ends
    const box = new Box3().setFromObject(supports);
    expect(box.min.y).toBeCloseTo(0, 2);
    expect(box.max.y).toBeCloseTo(0.8 - 0.14, 2); // up to under the bed
    // On an incline the rollers lie in the slope.
    const up = sim.track({ id: 'up', path: Path.line(vec3(0, 0.8, 3), vec3(4, 2.8, 3)), style: 'roller' });
    const uv = defaultRenderers.map((r) => r(up, ctx)).find(Boolean)!;
    const im = uv.object.getObjectByName('track:up:rollers')!.children[0] as InstancedMesh;
    const m = new Matrix4();
    im.getMatrixAt(0, m);
    const ax = new Vector3(1, 0, 0).transformDirection(m);
    expect(ax.y / ax.x).toBeCloseTo(0.5, 3);
    // Without the slots: plain boxes, and no support group.
    const plain = defaultRenderers.map((r) => r(t, { theme: defaultTheme, material: materialCache() })).find(Boolean)!;
    expect(plain.object.getObjectByName('track:t:supports')).toBeUndefined();
  });
});
