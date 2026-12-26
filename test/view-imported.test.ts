// @vitest-environment jsdom
// Nodes drawn by an imported model (FlowView.setNodeDrawing, drawnByModel) and
// openflow3d/three/imported: covers, merging by material, whole-plant tiles and
// the far model. Every model here is invented: boxes made in the test.
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BoxGeometry, DataTexture, Group, Mesh, MeshStandardMaterial, type Object3D, Raycaster, Vector3 } from 'three';
import { boxMesh, writeGlb } from '../src/assets/index.js';
import { Path, Simulation, Sink, Source, Station, buildScenario, vec3 } from '../src/core/index.js';
import { FlowView } from '../src/three/index.js';
import { type TileManifest, importModel, importModels, importedNodeAt, loadPlantTiles, mergeByMaterial } from '../src/three/imported.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;

function stubRenderer() {
  const canvas = document.createElement('canvas');
  canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600, x: 0, y: 0, toJSON() {} }) as DOMRect;
  return {
    domElement: canvas,
    setPixelRatio() {},
    setSize() {},
    render: vi.fn(),
    dispose() {},
    shadowMap: { enabled: false, type: 0 },
    capabilities: { maxTextureSize: 16384 },
    info: { render: { calls: 0, triangles: 0 } },
    outputColorSpace: '',
    toneMapping: 0,
    toneMappingExposure: 1,
  };
}

const views: FlowView[] = [];
afterEach(() => {
  while (views.length) views.pop()!.dispose();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

function view(sim: Simulation, opts: Loose = {}) {
  const container = document.createElement('div');
  for (const [k, n] of [['clientWidth', 800], ['clientHeight', 600]] as const) Object.defineProperty(container, k, { value: n });
  document.body.append(container);
  const v = new FlowView({ container, source: sim, renderer: stubRenderer() as never, autoplay: false, ...opts });
  views.push(v);
  return v;
}

/** A belt, a station and a sink. */
function line() {
  const sim = new Simulation({ seed: 1 });
  const sink = new Sink(sim, { id: 'sink' });
  const st = new Station(sim, { id: 'st', position: vec3(10, 0.8, 0), processTime: 8, output: sink } as Loose);
  const t = sim.track({ id: 't', path: Path.line(vec3(0, 0.8, 0), vec3(10, 0.8, 0)) }).connect(st);
  new Source(sim, { id: 'in', output: t, interval: () => 2 });
  return sim;
}

function example(name: string) {
  const spec = JSON.parse(readFileSync(`${process.cwd()}/examples/scenarios/${name}.json`, 'utf8'));
  const sim = new Simulation({ seed: 1, dt: spec.dt });
  buildScenario(sim, spec);
  return sim;
}

/** Meshes that would be drawn: visible, under visible parents. */
function drawn(root: Object3D): Mesh[] {
  const out: Mesh[] = [];
  root.traverseVisible((o) => {
    if ((o as Mesh).isMesh) out.push(o as Mesh);
  });
  return out;
}

/** The scene graph as text: what is drawn, where, with what (no uuids). */
function signature(root: Object3D): string {
  const lines: string[] = [];
  const walk = (o: Object3D, depth: number) => {
    const m = o as Mesh;
    const geo = m.geometry ? `${m.geometry.type}:${m.geometry.attributes.position?.count ?? 0}:${m.geometry.index?.count ?? 0}` : '';
    const mat = m.material ? (Array.isArray(m.material) ? m.material : [m.material]).map((x) => `${x.type}#${(x as MeshStandardMaterial).color?.getHexString?.() ?? ''}`).join('+') : '';
    const at = o.matrixWorld.elements.map((e) => e.toFixed(3)).join(',');
    lines.push(`${' '.repeat(depth)}${o.type}|${o.name}|${o.visible ? 1 : 0}|${geo}|${mat}|${at}`);
    for (const c of o.children) walk(c, depth + 1);
  };
  root.updateMatrixWorld(true);
  walk(root, 0);
  return lines.join('\n');
}

/** FNV-1a, for a short fingerprint of a long signature. */
function fnv(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(16);
}

/** The built-in shapes of one node: its visual's meshes. */
function meshesOfNode(v: FlowView, id: string): Mesh[] {
  const out: Mesh[] = [];
  v.equipment.traverse((o) => {
    if (o.userData.nodeId === id && !(o.parent && o.parent.userData.nodeId === id)) o.traverse((x) => (x as Mesh).isMesh && out.push(x as Mesh));
  });
  return out;
}

const isDrawn = (o: Object3D) => {
  for (let p: Object3D | null = o; p; p = p.parent) if (!p.visible) return false;
  return true;
};

describe('defaults', () => {
  it('leave the scene graph and what is drawn as before (goods-to-person, batched and not)', () => {
    for (const batch of [false, true]) {
      const a = view(example('goods-to-person'), { batch });
      const b = view(example('goods-to-person'), { batch, drawnByModel: [] });
      expect(signature(b.scene)).toBe(signature(a.scene));
      expect(drawn(b.scene).length).toBe(drawn(a.scene).length);
      // Fingerprints taken on origin/main before this change: the same scene graph, mesh for mesh.
      expect({ batch, sig: fnv(signature(a.scene)), drawn: drawn(a.scene).length }).toEqual(BEFORE[batch ? 1 : 0]);
    }
  });

  it('leave setModels as it was: nothing aside, same scene', () => {
    const a = view(line());
    const before = signature(a.equipment);
    a.setModels(null);
    expect(signature(a.equipment)).toBe(before);
    expect(a.equipment.getObjectByName('drawn-by-model')).toBeUndefined();
  });
});

const BEFORE = [
  { batch: false, sig: 'acc9b19', drawn: 105 },
  { batch: true, sig: '56ec3ffe', drawn: 16 },
];

describe('setNodeDrawing', () => {
  it("puts exactly that node's built-in meshes aside and brings them back", () => {
    const v = view(line(), { batch: false });
    const all = drawn(v.equipment);
    const belt = meshesOfNode(v, 't');
    const station = meshesOfNode(v, 'st');
    expect(belt.length).toBeGreaterThan(0);
    expect(v.nodeDrawing('t')).toBe('built-in');
    v.setNodeDrawing('t', 'imported');
    expect(v.nodeDrawing('t')).toBe('imported');
    expect(belt.every((m) => !isDrawn(m))).toBe(true);
    expect(station.every(isDrawn)).toBe(true);
    expect(drawn(v.equipment).length).toBe(all.length - belt.filter((m) => all.includes(m)).length);
    v.setNodeDrawing(['t'], 'hidden');
    expect(v.nodeDrawing('t')).toBe('hidden');
    v.setNodeDrawing('t', 'built-in');
    expect(belt.every((m) => m.parent && isDrawn(m))).toBe(true);
    expect(drawn(v.equipment).length).toBe(all.length);
  });

  it('keeps loads moving, picking and the heat map for a node put aside', () => {
    const v = view(line(), { batch: false });
    v.setNodeDrawing('t', 'hidden');
    v.seek(30);
    expect(v.sim.node<Loose>('t').loads.length).toBeGreaterThan(0);
    expect(drawn(v.loads.object).length).toBeGreaterThan(0);
    // The heat map still colours it.
    v.setHeat('congestion');
    expect(v.scene.getObjectByName('heat')!.visible).toBe(true);
    // A ray down onto the belt still names it.
    const ray = new Raycaster(new Vector3(5, 10, 0), new Vector3(0, -1, 0));
    const ids = ray.intersectObject(v.equipment, true).map((h) => importedNodeAt(h));
    expect(ids).toContain('t');
  });

  it('works batched: the node is taken out of the merged meshes and put back', () => {
    const v = view(line(), { batch: true });
    const count = () => {
      let n = 0;
      for (const m of drawn(v.equipment)) {
        const b = m.userData.batch as { ids: string[] } | undefined;
        if (b?.ids.includes('t') || m.userData.nodeId === 't' || (m.parent && m.parent.userData.nodeId === 't')) n++;
      }
      return n;
    };
    expect(count()).toBeGreaterThan(0);
    const before = signature(v.equipment);
    v.setNodeDrawing('t', 'imported');
    expect(count()).toBe(0);
    v.setNodeDrawing('t', 'built-in');
    expect(count()).toBeGreaterThan(0);
    expect(signature(v.equipment).replace(/\n *Group\|drawn-by-model\|0\|\|\|[^\n]*/, '')).toBe(before);
  });

  it('starts with nodes aside from drawnByModel (ids or a test), framed as if drawn', () => {
    const plain = view(line());
    const a = view(line(), { drawnByModel: ['t'] });
    const b = view(line(), { drawnByModel: (n: { id: string }) => n.id === 'st' });
    expect(a.nodeDrawing('t')).toBe('imported');
    expect(a.nodeDrawing('st')).toBe('built-in');
    expect(b.nodeDrawing('st')).toBe('imported');
    expect(meshesOfNode(a, 't').every((m) => !isDrawn(m))).toBe(true);
    expect(a.perspective.position.distanceTo(plain.perspective.position)).toBeLessThan(1e-9);
  });

  it('checks its arguments', () => {
    const v = view(line());
    expect(() => v.setNodeDrawing('nope', 'hidden')).toThrow(/nope/);
    expect(() => v.setNodeDrawing('t', 'gone' as never)).toThrow(/built-in,imported,hidden/);
    expect(() => view(line(), { drawnByModel: 't' })).toThrow(/drawnByModel/);
  });

  it('an unknown id among several changes nothing (round 17)', () => {
    const v = view(line());
    expect(() => v.setNodeDrawing(['t', 'nope'], 'hidden')).toThrow(/nope/);
    expect(v.nodeDrawing('t')).toBe('built-in');
    expect(meshesOfNode(v, 't').every(isDrawn)).toBe(true);
  });
});

/** An invented GLB: one box per node, the mesh named after the node. */
function glb(boxes: [string, [number, number, number], [number, number, number], [number, number, number]?][]): ArrayBuffer {
  const bytes = writeGlb(boxes.map(([name, min, max, color]) => boxMesh(name, min, max, color ? { color } : {})));
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}
const byName = (o: Object3D) => (['t', 'st', 'in'].includes(o.name) ? o.name : null);

describe('importModel covers', () => {
  it('puts covered nodes aside when the model loads, and back when it is disposed', async () => {
    const v = view(line(), { batch: false });
    const m = importModel(v, { src: glb([['t', [0, 0, -0.5], [10, 1, 0.5]]]), covers: ['t'], nodeOf: byName });
    expect(v.nodeDrawing('t')).toBe('built-in');
    await m.ready;
    expect(m.status).toBe('ready');
    expect(v.nodeDrawing('t')).toBe('imported');
    expect([...m.nodes]).toEqual(['t']);
    // The view picks the imported box as the node.
    const ray = new Raycaster(new Vector3(5, 10, 0), new Vector3(0, -1, 0));
    const hit = ray.intersectObject(m.root, true)[0]!;
    expect(m.nodeAt(hit)).toBe('t');
    m.dispose();
    expect(v.nodeDrawing('t')).toBe('built-in');
  });

  it('brings covered nodes back when the model fails to load, also ones aside from the start', async () => {
    const v = view(line(), { drawnByModel: ['t', 'st'] });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const onError = vi.fn();
    const m = importModel(v, { src: new ArrayBuffer(12), covers: ['t', 'st', 'ghost'], onError });
    await m.ready;
    expect(m.status).toBe('failed');
    expect(m.error?.message).toMatch(/failed to load/);
    expect(onError).toHaveBeenCalledOnce();
    expect(v.nodeDrawing('t')).toBe('built-in');
    expect(v.nodeDrawing('st')).toBe('built-in');
    expect(warn.mock.calls.map((c) => String(c[0])).join('\n')).toMatch(/"ghost"/);
  });

  it('keeps a node aside while another live model still covers it', async () => {
    const v = view(line());
    const [a, b] = importModels(v, [
      { src: glb([['t', [0, 0, 0], [1, 1, 1]]]), covers: ['t'] },
      { src: glb([['t', [0, 0, 0], [1, 1, 1]]]), covers: ['t', 'st'] },
    ]);
    await Promise.all([a!.ready, b!.ready]);
    a!.dispose();
    expect(v.nodeDrawing('t')).toBe('imported');
    b!.dispose();
    expect(v.nodeDrawing('t')).toBe('built-in');
    expect(v.nodeDrawing('st')).toBe('built-in');
  });

  it('leaves a three.js object given as src yours: placed as a copy, its geometry not freed', async () => {
    const v = view(line());
    const geo = new BoxGeometry();
    const free = vi.spyOn(geo, 'dispose');
    const src = new Group().add(new Mesh(geo, new MeshStandardMaterial()));
    src.children[0]!.userData.nodeId = 'st';
    const m = importModel(v, { src, offset: [10, 0, 0], covers: ['st'] });
    await m.ready;
    expect(m.meshesOf('st')).toHaveLength(1);
    expect(m.meshesOf('st')[0]).not.toBe(src.children[0]);
    m.dispose();
    expect(free).not.toHaveBeenCalled();
  });
});

describe('mergeByMaterial', () => {
  it('merges meshes by material and still names the node of each triangle', () => {
    const red = new MeshStandardMaterial({ color: 0xff0000 });
    const blue = new MeshStandardMaterial({ color: 0x0000ff });
    const root = new Group();
    root.position.set(100, 0, 0);
    const boxes: [string, number, MeshStandardMaterial][] = [['a', 0, red], ['b', 3, red], ['c', 6, blue], ['d', 9, blue]];
    for (const [id, x, mat] of boxes) {
      const m = new Mesh(new BoxGeometry(1, 1, 1), mat);
      m.position.set(x, 0.5, 0);
      m.userData.nodeId = id;
      root.add(m);
    }
    const res = mergeByMaterial(root);
    expect(res.batches).toBe(2);
    expect(res.merged).toBe(4);
    expect(drawn(root)).toHaveLength(2);
    root.updateMatrixWorld(true);
    // Each box is still where it was (root's own move included), and a hit on it names its node.
    for (const [id, x] of boxes) {
      const hit = new Raycaster(new Vector3(100 + x, 10, 0), new Vector3(0, -1, 0)).intersectObject(root, true)[0]!;
      expect(hit.point.y).toBeCloseTo(1, 6);
      expect(importedNodeAt(hit)).toBe(id);
    }
  });

  it('merged models are picked by the view as their nodes', async () => {
    const v = view(line(), { batch: false });
    const red = new MeshStandardMaterial({ color: 0xff0000 });
    const src = new Group();
    for (const [id, x0, x1] of [['t', 0, 10], ['st', 9.5, 10.5]] as const) {
      const box = new Mesh(new BoxGeometry(x1 - x0, 1, 1), red);
      box.position.set((x0 + x1) / 2, 2.5, 0);
      box.name = id;
      src.add(box);
    }
    const m = importModel(v, { src, nodeOf: byName, merge: true, covers: ['t', 'st'] });
    await m.ready;
    expect(m.merged?.batches).toBe(1);
    expect(m.meshesOf('t')).toHaveLength(1);
    expect(m.meshesOf('t')[0]).toBe(m.meshesOf('st')[0]);
    const pickNode = (x: number) => {
      const r = new Raycaster(new Vector3(x, 10, 0), new Vector3(0, -1, 0));
      (v as Loose).raycaster = r;
      return (v as Loose).pickNode();
    };
    expect(pickNode(3)).toBe('t');
    expect(pickNode(10.2)).toBe('st');
  });
});

describe('loadPlantTiles', () => {
  /** A 4 × 1 row of 50 m tiles along x, each an invented GLB box. */
  const manifest = (extra: Partial<TileManifest> = {}): TileManifest => ({
    version: 1,
    tiles: [0, 1, 2, 3].map((i) => ({ id: `t${i}`, url: `tile-${i}.glb`, bounds: { min: [i * 50, 0, 0], max: [i * 50 + 50, 10, 50] } })),
    enter: 20,
    exit: 40,
    maxTiles: 2,
    ...extra,
  });

  /** Tiles from a fake loader: a box per tile with a texture, with every dispose counted. */
  function fakeFiles() {
    const freed = { geometry: 0, material: 0, texture: 0 };
    const asked: string[] = [];
    const load = async (url: string) => {
      asked.push(url);
      if (url.includes('broken')) throw new Error('404');
      const i = Number(/(\d+)/.exec(url)?.[1] ?? 0);
      const geo = new BoxGeometry(50, 10, 50);
      const map = new DataTexture(new Uint8Array(4), 1, 1);
      const mat = new MeshStandardMaterial({ map });
      geo.addEventListener('dispose', () => freed.geometry++);
      mat.addEventListener('dispose', () => freed.material++);
      map.addEventListener('dispose', () => freed.texture++);
      const mesh = new Mesh(geo, mat);
      mesh.position.set(url.includes('far') ? 100 : i * 50 + 25, 5, 25);
      mesh.userData.nodeId = 't';
      return new Group().add(mesh);
    };
    return { freed, asked, load };
  }
  const settle = () => new Promise((r) => setTimeout(r, 0));
  /** Put the view's camera at (x, y, z), looking down a little, and let the tiles follow. */
  const at = (v: FlowView, plant: { update(): boolean }, x: number, y: number, z: number) => {
    v.setCamera({ x, y, z }, { x: x + 0.01, y: y - 1, z });
    plant.update();
  };

  it('loads the tiles near the camera, at most maxTiles, and lets far ones go', async () => {
    const v = view(line());
    const f = fakeFiles();
    const plant = loadPlantTiles(v, manifest(), { load: f.load, baseUrl: 'https://example.test/plant/tiles.json', covers: ['t'] });
    await plant.ready;
    at(v, plant, 60, 5, 25); // inside t1, 10 m from t0, 40 from t2
    await settle();
    expect(plant.loaded.sort()).toEqual(['t0', 't1']);
    expect(f.asked.sort()).toEqual(['https://example.test/plant/tile-0.glb', 'https://example.test/plant/tile-1.glb']);
    expect(v.nodeDrawing('t')).toBe('imported');
    // Move into t3: t0 and t1 go (beyond exit), t2 (10 m away) and t3 come.
    at(v, plant, 160, 5, 25);
    await settle();
    expect(plant.loaded.sort()).toEqual(['t2', 't3']);
    expect(f.freed.geometry).toBe(2);
    expect(f.freed.texture).toBe(2);
    plant.dispose();
    expect(f.freed).toEqual({ geometry: 4, material: 4, texture: 4 });
    expect(v.nodeDrawing('t')).toBe('built-in');
    expect(plant.root.parent).toBeNull();
  });

  it('shows the far model from afar, and swaps it for tiles once they have arrived', async () => {
    const v = view(line());
    const f = fakeFiles();
    const plant = loadPlantTiles(v, manifest({ far: { url: 'far.glb', distance: 300, near: 200 } }), { load: f.load });
    await plant.ready;
    at(v, plant, 100, 400, 25);
    expect(plant.farVisible).toBe(true);
    expect(plant.loaded).toEqual([]);
    // Between near and distance: still far (hysteresis).
    at(v, plant, 100, 250, 25);
    expect(plant.farVisible).toBe(true);
    at(v, plant, 100, 15, 25);
    expect(plant.loading.length).toBeGreaterThan(0);
    expect(plant.farVisible).toBe(true); // until the tiles arrive
    await settle();
    expect(plant.loaded.length).toBeGreaterThan(0);
    expect(plant.farVisible).toBe(false);
    // Beyond enter but within exit: the tiles stay, the far model stays away.
    at(v, plant, 100, 35, 25);
    expect(plant.loaded.length).toBe(2);
    expect(plant.farVisible).toBe(false);
    // Out of reach of every tile but not yet far: the far model stands in rather than nothing.
    at(v, plant, 100, 250, 25);
    expect(plant.loaded).toEqual([]);
    expect(plant.farVisible).toBe(true);
    plant.dispose();
  });

  it('reports a broken tile and does not ask for it again until the camera has left', async () => {
    const v = view(line());
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const f = fakeFiles();
    const m = manifest();
    m.tiles[0]!.url = 'broken.glb';
    const plant = loadPlantTiles(v, m, { load: f.load });
    await plant.ready;
    at(v, plant, 10, 5, 25);
    await settle();
    expect([...plant.failed.keys()]).toEqual(['t0']);
    at(v, plant, 10, 5, 25);
    await settle();
    expect(f.asked.filter((u) => u === 'broken.glb')).toHaveLength(1);
    at(v, plant, 1000, 5, 25);
    expect(plant.failed.size).toBe(0);
    plant.dispose();
  });

  it('refuses a bad manifest and brings covered nodes back', async () => {
    const v = view(line(), { drawnByModel: ['t'] });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const plant = loadPlantTiles(v, { version: 2, tiles: [] } as never, { covers: ['t'] });
    await plant.ready;
    expect(plant.error?.message).toMatch(/version: must be 1/);
    expect(v.nodeDrawing('t')).toBe('built-in');
  });

  it('with no far model, zoomed out past every tile, covered nodes get their built-in shapes back, and step aside again (round 17)', async () => {
    const v = view(line());
    const f = fakeFiles();
    const plant = loadPlantTiles(v, manifest(), { load: f.load, covers: ['t'] });
    await plant.ready;
    at(v, plant, 60, 5, 25);
    await settle();
    expect(v.nodeDrawing('t')).toBe('imported');
    at(v, plant, 100, 500, 25); // beyond exit of every tile
    expect(plant.loaded).toEqual([]);
    expect(v.nodeDrawing('t')).toBe('built-in');
    expect(meshesOfNode(v, 't').some(isDrawn)).toBe(true);
    at(v, plant, 60, 5, 25);
    expect(v.nodeDrawing('t')).toBe('built-in'); // until a tile arrives
    await settle();
    expect(v.nodeDrawing('t')).toBe('imported');
    plant.dispose();
    expect(v.nodeDrawing('t')).toBe('built-in');
  });

  it('when the far model failed, tiles stay the drawing and covered nodes come back once none is near (round 17)', async () => {
    const v = view(line());
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const f = fakeFiles();
    const plant = loadPlantTiles(v, manifest({ far: { url: 'broken-far.glb', distance: 300 } }), { load: f.load, covers: ['t'] });
    await plant.ready;
    expect(plant.error?.message).toMatch(/far model/);
    at(v, plant, 60, 5, 25);
    await settle();
    expect(plant.loaded.length).toBe(2);
    expect(v.nodeDrawing('t')).toBe('imported');
    at(v, plant, 100, 1000, 25);
    expect(v.nodeDrawing('t')).toBe('built-in');
    plant.dispose();
  });

  it('chooses tiles again only when the camera has moved or a tile came or went; queued tiles still load (round 17)', async () => {
    const v = view(line());
    const f = fakeFiles();
    const plant = loadPlantTiles(v, manifest({ maxTiles: 4, enter: 200, exit: 250 }), { load: f.load, concurrency: 1 });
    await plant.ready;
    at(v, plant, 60, 5, 25);
    // One at a time: each arrival lets the next start, with the camera still.
    for (let i = 0; i < 6; i++) {
      await settle();
      plant.update();
    }
    expect(plant.loaded.length).toBe(4);
    let passes = 0;
    const m = plant.manifest!;
    m.tiles = new Proxy(m.tiles, { get: (t, k, r) => (k === 'filter' && passes++, Reflect.get(t, k, r)) });
    expect(plant.update()).toBe(false);
    expect(plant.update()).toBe(false);
    expect(passes).toBe(0); // the camera is still: no pass over the tiles
    at(v, plant, 61, 5, 25);
    expect(passes).toBe(1);
    plant.dispose();
  });

  it('follows the view: its frames load tiles near the camera', async () => {
    const v = view(line());
    const f = fakeFiles();
    const plant = loadPlantTiles(v, manifest(), { load: f.load });
    await plant.ready;
    v.setCamera({ x: 160, y: 5, z: 25 }, { x: 170, y: 5, z: 25 });
    v.seek(1);
    await settle();
    expect(plant.loaded.sort()).toEqual(['t2', 't3']);
    plant.dispose();
  });
});
