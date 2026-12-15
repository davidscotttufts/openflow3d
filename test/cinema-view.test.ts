// @vitest-environment jsdom
// openflow3d/cinema on a FlowView: every object, light and opacity in the scene is the same at
// the same t whichever way it was reached (so frames are), the capture contract draws exact
// times, reduced motion and ?still hold the camera, dragging gives it back, and dispose leaves
// the view as it was. Also the people rig, and the page `build --cinema` makes.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Bone, DirectionalLight, Group, InstancedMesh, type Material, Mesh, type Object3D, Scene, Vector3 } from 'three';
import { Simulation, Timeline, buildScenario } from '../src/core/index.js';
import { FlowView } from '../src/three/index.js';
import { type CinemaScript, Dollhouse, Rig, WallFader, applyCinemaScript, applyQuality, buildingShell, carryPose, makePerson, makeTruck } from '../src/cinema/index.js';
import { filmCentreScript, filmCentreSpec } from '../examples/cinema/film.js';

function stubRenderer() {
  const canvas = document.createElement('canvas');
  return {
    domElement: canvas,
    setPixelRatio() {},
    setSize() {},
    render() {},
    dispose() {},
    shadowMap: { enabled: true, type: 0 },
    capabilities: { maxTextureSize: 16384 },
    info: { render: { calls: 0, triangles: 0 } },
    outputColorSpace: '',
    toneMapping: 0,
    toneMappingExposure: 1,
  } as never;
}

const views: FlowView[] = [];
function filmed(script: Partial<CinemaScript> = {}, opts: { reducedMotion?: boolean; capture?: boolean } = {}) {
  const spec = filmCentreSpec();
  const container = document.createElement('div');
  document.body.append(container);
  const view = new FlowView({ container, source: new Timeline((sim) => buildScenario(sim, spec), { seed: spec.seed, dt: spec.dt }), renderer: stubRenderer(), autoplay: false } as never);
  views.push(view);
  const film = applyCinemaScript(view, { ...filmCentreScript(), ...script }, { scenario: spec, ...opts });
  return { view, film };
}
afterEach(() => {
  for (const v of views.splice(0)) v.dispose();
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

/** Everything that decides the picture: transforms, instances, opacities, lights, the camera, the fog. */
function picture(v: FlowView): string {
  const out: unknown[] = [];
  const r = (n: number) => Math.round(n * 1e6) / 1e6;
  v.scene.updateMatrixWorld(true);
  v.scene.traverseVisible((o) => {
    out.push(o.name, ...o.matrixWorld.elements.map(r));
    if (o instanceof InstancedMesh) {
      // Instances are drawn in any order: compare them as a set.
      const rows: string[] = [];
      for (let i = 0; i < o.count; i++) rows.push(Array.from(o.instanceMatrix.array.slice(i * 16, i * 16 + 16)).map(r).join());
      out.push(rows.sort());
    }
    const m = (o as Mesh).material as (Material & { opacity: number }) | undefined;
    if (m && !Array.isArray(m)) out.push(r(m.opacity), m.transparent);
    const l = o as DirectionalLight;
    if (l.isLight) out.push(l.color.getHex(), r(l.intensity));
  });
  out.push(v.perspective.matrixWorld.elements.map(r), v.perspective.fov);
  return JSON.stringify(out);
}

describe('a film on a FlowView', () => {
  it('draws the same picture at the same t, seeking forward, back or from a fresh view', () => {
    const a = filmed();
    const b = filmed();
    const at = [30, 64, 90, 118, 155, 205, 255, 280, 330];
    const forward = at.map((t) => (a.film.cinema.renderAt(t), picture(a.view)));
    [...at].reverse().forEach((t, i) => {
      b.film.cinema.renderAt(t);
      expect(picture(b.view) === forward[at.length - 1 - i], `t = ${t}`).toBe(true);
    });
  }, 60_000);

  it('drives each truck from the yard onto its door, with its load riding in the trailer when it leaves', () => {
    const { view, film } = filmed();
    const truck = () => film.trucks!.resolve('truck:out-1', view.time)!;
    film.cinema.renderAt(30);
    const far = truck();
    film.cinema.renderAt(100);
    const docked = truck();
    expect(docked.z).toBeLessThan(far.z);
    expect(Math.abs(docked.x - 3)).toBeLessThan(0.3);
    // Leaving: the pallets stay within the trailer's length of its middle.
    film.cinema.renderAt(320);
    const p = truck();
    expect(Math.hypot(p.x - docked.x, p.z - docked.z)).toBeGreaterThan(3);
    const dock = view.sim.node('out-1') as unknown as { loads: { id: number }[] };
    const ids = new Set(dock.loads.map((l) => l.id));
    expect(ids.size).toBe(4);
    let seen = 0;
    const v = new Vector3();
    for (const c of view.loads.object.children) {
      const mesh = c as InstancedMesh;
      if (!mesh.isInstancedMesh || !mesh.visible) continue;
      for (let i = 0; i < mesh.count; i++) {
        const id = view.loads.idOf(mesh, i);
        if (id === null || !ids.has(id)) continue;
        seen++;
        const e = mesh.instanceMatrix.array;
        v.set(e[i * 16 + 12]!, e[i * 16 + 13]!, e[i * 16 + 14]!);
        expect(Math.hypot(v.x - p.x, v.z - p.z)).toBeLessThan(9);
      }
    }
    expect(seen).toBeGreaterThanOrEqual(4);
  }, 30_000);

  it('keeps the two trucks of the demo apart in the yard', () => {
    const { film } = filmed();
    const spec = filmCentreSpec();
    const sim = new Simulation({ seed: spec.seed, dt: spec.dt });
    buildScenario(sim, spec);
    // Points along each rig, from the trailer's doors to the cab.
    const rig = (p: { x: number; z: number; yaw?: number }) => Array.from({ length: 20 }, (_, i) => [p.x + Math.cos(p.yaw!) * (i - 7), p.z + Math.sin(p.yaw!) * (i - 7)] as const);
    for (let t = 0; t < 375; t += 1) {
      sim.advanceTo(t, Infinity);
      const a = film.trucks!.targetIn(sim, 'truck:out-1');
      const b = film.trucks!.targetIn(sim, 'truck:out-2');
      if (!a || !b) continue;
      const near = Math.min(...rig(a).flatMap((p) => rig(b).map((q) => Math.hypot(p[0] - q[0], p[1] - q[1]))));
      expect(near, `at ${t} s`).toBeGreaterThan(6);
    }
  }, 30_000);

  it('window.render(t) draws exact times between simulation steps, and clamps to the duration', async () => {
    const { film, view } = filmed({}, { capture: true });
    const target: Record<string, unknown> = {};
    film.cinema.installRenderHook({ target, duration: 375 });
    const render = target.render as (t: number) => Promise<void>;
    await render(10.003);
    const a = film.cinema.pose!.position.x;
    await render(10.013);
    expect(film.cinema.pose!.position.x).not.toBe(a);
    await render(10.003);
    expect(film.cinema.pose!.position.x).toBe(a);
    await render(9999);
    expect(film.cinema.time).toBe(375);
    await expect(render(Number.NaN)).rejects.toThrow(/finite/);
    // No caption over captured frames.
    expect(view.renderer.domElement.parentElement!.querySelector('.of3d-caption')).toBeNull();
  });

  it('captions the shot in a status region, and with reduced motion holds each shot still', () => {
    const { film, view } = filmed({}, { reducedMotion: true });
    film.cinema.renderAt(150);
    const a = { ...film.cinema.pose! };
    film.cinema.renderAt(195);
    expect(film.cinema.pose).toEqual(a);
    const cap = view.renderer.domElement.parentElement!.querySelector('[role=status].of3d-caption')!;
    expect(cap.textContent).toContain('Picking');
  });

  it('gives the camera to a viewer who scrolls, and takes it back when asked', () => {
    const { film, view } = filmed();
    const yielded = vi.fn();
    film.cinema.onYield(yielded);
    view.renderer.domElement.dispatchEvent(new Event('wheel'));
    expect(yielded).toHaveBeenCalledOnce();
    expect(film.cinema.directing).toBe(false);
    expect(view.controls.enabled).toBe(true);
    film.cinema.directing = true;
    expect(view.controls.enabled).toBe(false);
  });

  it('dispose puts the view back', () => {
    const { film, view } = filmed();
    film.cinema.renderAt(120);
    const names = () => ['building', 'yard', 'cinema-sky', 'wrapper:wrapper'].filter((n) => view.scene.getObjectByName(n));
    expect(names()).toHaveLength(4);
    film.dispose();
    expect(names()).toEqual([]);
    expect(view.controls.enabled).toBe(true);
    expect((view.renderer as unknown as { toneMappingExposure: number }).toneMappingExposure).toBe(1);
    view.renderAt(130);
  });

  it('refuses an invalid script with the path to each problem', () => {
    expect(() => filmed({ trucks: ['nope'] })).toThrow(/trucks\[0\].*nope/);
  });
});

describe('cutaway', () => {
  it('lifts the roof first and the ground storey never, and closes exactly', () => {
    const b = buildingShell({ x0: 0, x1: 20, z0: 0, z1: 10, height: 12, storeys: 3 });
    const d = new Dollhouse(b.parts, { open: [[0, 0], [10, 1], [20, 0]], lift: 5 });
    d.update(2);
    expect(b.parts[0]!.position.y).toBe(0);
    expect(b.parts[3]!.position.y).toBeGreaterThan(b.parts[1]!.position.y);
    d.update(10);
    expect(b.parts.map((p) => p.position.y)).toEqual([0, 5, 10, 15]);
    d.update(20);
    expect(b.parts.map((p) => p.position.y)).toEqual([0, 0, 0, 0]);
  });

  it('fades the wall in the way and no other, by the amount at that time', () => {
    const b = buildingShell({ x0: 0, x1: 20, z0: 0, z1: 10, height: 6, openings: [{ wall: 'z1', at: 5 }] });
    const f = new WallFader(b.sides, { min: 0.1, amount: [[0, 0], [10, 1]] });
    const opacity = (n: string) => ((b.sides.find((s) => s.name === n)!.children[0] as Mesh).material as Material).opacity;
    const from = { x: 10, y: 3, z: 30 };
    const to = { x: 10, y: 1, z: 5 };
    f.update(from, to, 10);
    expect(opacity('side:z1')).toBeCloseTo(0.1, 5);
    expect(opacity('side:z0')).toBe(1);
    f.update(from, to, 0);
    expect(opacity('side:z1')).toBe(1);
  });
});

describe('quality on a scene', () => {
  it('sizes the sun shadows, capped by the GPU', () => {
    const scene = new Scene();
    const sun = new DirectionalLight();
    sun.name = 'sun';
    scene.add(sun);
    const ratio = vi.fn();
    const r = { setPixelRatio: ratio, shadowMap: { enabled: true }, capabilities: { maxTextureSize: 4096 } } as never;
    expect(applyQuality(r, scene, 'final', 1)).toEqual({ pixelRatio: 2, shadowMapSize: 4096 });
    expect(ratio).toHaveBeenCalledWith(2);
    applyQuality(r, scene, 'phone', 3);
    expect(sun.castShadow).toBe(false);
  });
});

describe('the truck model', () => {
  it('opens its doors and lift gate, and frees what it made', () => {
    const t = makeTruck({ length: 8, kind: 'box', liftGate: true } as never);
    t.setRearDoors(1);
    t.pose({ x: 1, z: 2, h: 0.5, phi: 0, steer: 0.1, s: 3, gear: 1 } as never, 0, 0);
    expect(t.group.position.x).toBeCloseTo(1, 6);
    t.dispose();
  });
});

describe('people', () => {
  /** A standing skeleton, front +X, with the figures' bone names. */
  function skeleton(): Group {
    const g = new Group();
    const bone = (name: string, parent: Object3D, x: number, y: number, z: number) => {
      const b = new Bone();
      b.name = name;
      b.position.set(x, y, z);
      parent.add(b);
      return b;
    };
    const pelvis = bone('pelvis', g, 0, 0.95, 0);
    const chest = bone('spine_03', bone('spine_02', bone('spine_01', pelvis, 0, 0.1, 0), 0, 0.13, 0), 0, 0.13, 0);
    bone('head', bone('neck_01', chest, 0, 0.2, 0), 0, 0.1, 0);
    for (const [s, k] of [['l', -1], ['r', 1]] as const) {
      bone(`hand_${s}`, bone(`lowerarm_${s}`, bone(`upperarm_${s}`, chest, 0, 0.12, k * 0.18), 0, -0.28, 0), 0, -0.26, 0);
      bone(`foot_${s}`, bone(`calf_${s}`, bone(`thigh_${s}`, pelvis, 0, -0.05, k * 0.1), 0.02, -0.43, 0), -0.02, -0.4, 0);
    }
    return g;
  }

  it('a walker is where the time says, turns without snapping, and a loop comes back', () => {
    const p = makePerson({ object: skeleton(), path: [{ x: 0, z: 0 }, { x: 5, z: 0 }, { x: 5, z: 5 }], speed: 1, loop: true });
    expect(p.at(5)).toMatchObject({ x: 5, z: 0 });
    expect(p.at(20).x).toBeCloseTo(0, 6);
    let last = p.at(0.1);
    for (let t = 0.12; t < 45; t += 0.02) {
      const now = p.at(t);
      const d = Math.atan2(Math.sin(now.yaw - last.yaw), Math.cos(now.yaw - last.yaw));
      expect(Math.abs(d), `turn at ${t.toFixed(2)}`).toBeLessThan(0.15);
      expect(Math.hypot(now.x - last.x, now.z - last.z)).toBeLessThan(0.03);
      last = now;
    }
  });

  it('puts the hands on the box, the same pose from any order', () => {
    const root = skeleton();
    const rig = new Rig(root);
    const pose = (y: number) => {
      rig.reset();
      rig.apply(carryPose({ centre: new Vector3(0.4, y, 0), width: 0.4, yaw: 0 }), 0);
      root.updateMatrixWorld(true);
      return ['l', 'r'].map((s) => root.getObjectByName(`hand_${s}`)!.getWorldPosition(new Vector3()).toArray().map((v) => Math.round(v * 1e6) / 1e6));
    };
    const a = pose(1.1);
    for (const [h, z] of [[a[0]!, -0.2], [a[1]!, 0.2]] as const) expect(Math.hypot(h[0]! - 0.4, h[1]! - 1.1, h[2]! - z)).toBeLessThan(0.05);
    expect(pose(0.7)).not.toEqual(a);
    expect(pose(1.1)).toEqual(a);
  });
});
