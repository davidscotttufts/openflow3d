import { PerspectiveCamera, Raycaster, Vector2, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { Path, Simulation, Sink, Station, StorageAisle, pose, vec3 } from '../src/core/index.js';
import { HeatLayer, LoadLayer, defaultRenderers, defaultTheme, materialCache, sweep, rectProfile, writeMatrix } from '../src/three/index.js';
import { Matrix4 } from 'three';

describe('three renderer (no WebGL needed)', () => {
  it('sweep builds a closed tube with the right number of triangles', () => {
    const path = Path.from(vec3()).straight(2).arc(1, 90).build();
    const g = sweep(path, rectProfile(0.5, -0.1, 0));
    const n = path.points.length;
    // 4 sides × (n-1) segments × 2 triangles + 2 caps × 2 triangles, 3 vertices each.
    expect(g.getAttribute('position').count).toBe((4 * (n - 1) * 2 + 4) * 3);
    g.computeBoundingBox();
    expect(g.boundingBox!.max.y).toBeCloseTo(0);
    expect(g.boundingBox!.min.y).toBeCloseTo(-0.1);
  });

  it('writeMatrix places a load base on the surface, length along heading', () => {
    const sim = new Simulation();
    const load = sim.createLoad({ length: 0.6, width: 0.4, height: 0.3 });
    const p = pose();
    p.x = 1;
    p.y = 0.8;
    p.z = 2;
    p.yaw = Math.PI / 2; // heading +z
    const m = writeMatrix(load, p, new Matrix4());
    // The unit box's +x end (0.5, 0.5, 0) should land 0.3 m along +z, half the height up.
    const v = new Vector3(0.5, 0.5, 0).applyMatrix4(m);
    expect(v.x).toBeCloseTo(1);
    expect(v.y).toBeCloseTo(0.8 + 0.15);
    expect(v.z).toBeCloseTo(2 + 0.3 * 0.96);
  });

  it('LoadLayer draws every placed load and picks the one under a ray', () => {
    const sim = new Simulation();
    const sink = new Sink(sim, { id: 'sink' });
    const t = sim.track({ id: 't', path: Path.line(vec3(0, 0, 0), vec3(10, 0, 0)) }).connect(sink);
    const loads = [0, 1, 2].map(() => sim.createLoad());
    for (const l of loads) {
      t.accept(l);
      sim.run(1.2);
    }
    const layer = new LoadLayer(defaultTheme, 2); // forces a grow
    const old = layer.sync(sim);
    expect(old).not.toBeNull();
    expect(layer.count).toBe(3);

    // Look straight down at the first load (furthest along).
    const target = sim.poseOf(loads[0]!)!;
    const cam = new PerspectiveCamera(30, 1, 0.1, 100);
    cam.position.set(target.x, 10, target.z);
    cam.lookAt(target.x, 0, target.z);
    cam.updateMatrixWorld();
    const ray = new Raycaster();
    ray.setFromCamera(new Vector2(0, 0), cam);
    expect(layer.pick(ray)).toBe(loads[0]!.id);
    ray.setFromCamera(new Vector2(0.99, 0.99), cam);
    expect(layer.pick(ray)).toBeNull();
  });

  it('builds visuals for each built-in equipment type', () => {
    const sim = new Simulation();
    const st = new Station(sim, { id: 'st', position: vec3(0, 0.8, 0), processTime: 1 });
    const aisle = new StorageAisle(sim, { id: 'a', position: vec3(5, 0, 0), levels: 3, bays: 4 });
    const tr = sim.track({ id: 't', path: Path.line(vec3(0, 0.8, 0), vec3(3, 0.8, 0)) });
    const ctx = { theme: defaultTheme, material: materialCache() };
    for (const node of [st, aisle, tr]) {
      const v = defaultRenderers.map((r) => r(node, ctx)).find(Boolean);
      expect(v, node.id).toBeTruthy();
    }
    const aisleVisual = defaultRenderers.map((r) => r(aisle, ctx)).find(Boolean)!;
    expect(aisleVisual.update).toBeTypeOf('function');
    aisleVisual.update!(aisle, sim);
    ctx.material.dispose();
  });

  it('HeatLayer gives callout anchors above a part', () => {
    const sim = new Simulation();
    new Station(sim, { id: 'st', position: vec3(4, 0, 2), processTime: 5 });
    const layer = new HeatLayer(sim.nodes);
    const a = layer.anchor('st')!;
    expect(a.x).toBeCloseTo(4);
    expect(a.z).toBeCloseTo(2);
    expect(a.y).toBeGreaterThan(0.5);
    expect(layer.anchor('nothing')).toBeNull();
  });
});
