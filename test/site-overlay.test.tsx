// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import type { InstancedMesh, Material, Mesh } from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { inspect, operationsTimeline, plannedPath, positionOf } from '../src/operations/index.js';
import { SiteOverlay } from '../src/operations/react/index.js';
import { follow, pickAreaRenderer, seeThrough, taskLabels, zoneNames, zonesOf } from '../src/operations/three.js';
import { FlowView } from '../src/three/index.js';
import { breathe } from './helpers/yielding.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
const views: FlowView[] = [];
afterEach(async () => {
  cleanup();
  for (const v of views.splice(0)) v.dispose();
  await breathe();
});

const site: Loose = {
  version: 1,
  dt: 0.25,
  nodes: [
    { type: 'crew', id: 'people', home: [-3, 0, 0], size: 1, speed: 1 },
    { type: 'fleet', id: 'cars', vehicles: 1, speed: 1, waypoints: { a: [0, 0, 30], m: [10, 0, 30], b: [10, 0, 40] }, lanes: [['a', 'm'], ['m', 'b']], pickups: [{ id: 'p', at: 'a' }], dropoffs: [{ id: 'd', at: 'b', output: 'out' }] },
    { type: 'source', id: 'in', interval: 1000, output: 'p' },
    { type: 'sink', id: 'out' },
    { type: 'dock', id: 'door', position: [0, 0, 50], mode: 'inbound', interval: 5000, output: 'out' },
  ],
};
const ops: Loose = {
  operations: 1,
  docks: { door: { appointments: [{ id: 'T1', at: 60, loads: 5, leaveBy: 3000 }] } },
  pickAreas: [{ id: 'racks', position: [0, 0, 0], aisles: 2, bays: 6, crew: 'people', setupTime: 5 }],
  orders: [{ area: 'racks', list: [{ at: 0, skus: ['A-9', 'A-20'] }] }],
};
const at = (t: number) => {
  const tl = operationsTimeline(site, ops, { activities: true });
  tl.seek(t);
  return tl;
};
const view = (source: Loose) => {
  const renderer = { domElement: document.createElement('canvas'), setPixelRatio() {}, setSize() {}, render() {}, dispose() {}, shadowMap: {}, info: { render: { calls: 0, triangles: 0 } } };
  const container = document.createElement('div');
  const v = new FlowView({ container, source, renderer: renderer as never, autoplay: false, renderers: [pickAreaRenderer] });
  views.push(v);
  return { v, container };
};
const walker = { worker: 'people/person/0' };
/** A time at which the picker walks and has a corner ahead. */
const walking = () => {
  for (let t = 5; t < 60; t++) if (plannedPath(at(t).context, walker.worker).length > 2) return t;
  throw new Error('never walks round a corner');
};

/** A time at which the picker is more than 2 m from where they were at 5 s, and 1 m along z. */
const far = () => {
  const from = positionOf(at(5).context, walker)!;
  for (let t = 6; t < 120; t++) {
    const p = positionOf(at(t).context, walker)!;
    if (Math.hypot(p.x - from.x, p.z - from.z) > 2 && Math.abs(p.z - from.z) > 1 && plannedPath(at(t).context, walker.worker).length) return t;
  }
  throw new Error('never gets far');
};

describe('positionOf and plannedPath', () => {
  it('a vehicle goes along its lanes to where it is going', () => {
    const tl = at(1015);
    const path = plannedPath(tl.context, 'cars/vehicle/0');
    expect(path[0]).toEqual(positionOf(tl.context, { worker: 'cars/vehicle/0' }));
    expect(path.at(-1)).toMatchObject({ x: 10, z: 40 });
  });

  it('the rest of a walk is as long as it takes to walk it', () => {
    const t = walking();
    const path = plannedPath(at(t).context, walker.worker);
    const long = path.slice(1).reduce((n, b, i) => n + Math.hypot(b.x - path[i]!.x, b.z - path[i]!.z), 0);
    const then = at(t + long + 0.5).context;
    const end = positionOf(then, walker)!;
    expect(Math.hypot(end.x - path.at(-1)!.x, end.z - path.at(-1)!.z)).toBeLessThan(0.3);
  });

  it('only a truck at a door has a place', () => {
    expect(positionOf(at(0).context, { truck: 'T1' })).toBeUndefined();
    expect(positionOf(at(150).context, { truck: 'T1' })).toMatchObject({ x: 0, z: 50 });
    expect(positionOf(at(150).context, { order: 'orders/1' })).toBeUndefined();
    expect(positionOf(at(0).context, { worker: 'nobody/person/0' })).toBeUndefined();
    expect(plannedPath(at(0).context, 'cars/vehicle/7')).toEqual([]);
  });
});

describe('in the view', () => {
  it('follows with the camera, keeping its direction, until it is ended', () => {
    const tl = at(5);
    const { v } = view(tl);
    const end = follow(v, () => tl.context, walker);
    const from = v.perspective.position.clone().sub(v.controls.target);
    expect(from.length()).toBeLessThanOrEqual(16.001);
    const before = v.controls.target.clone();
    v.seek(far());
    const p = positionOf(tl.context, walker)!;
    expect(v.controls.target.distanceTo(before)).toBeGreaterThan(2);
    expect(v.controls.target.x).toBeCloseTo(p.x, 5);
    expect(v.controls.target.z).toBeCloseTo(p.z, 5);
    expect(v.perspective.position.clone().sub(v.controls.target).distanceTo(from)).toBeLessThan(1e-6);
    expect((v.scene.getObjectByName('planned-paths') as InstancedMesh).count).toBeGreaterThan(1);
    end();
    expect(v.scene.getObjectByName('planned-paths')).toBeUndefined();
    const still = v.controls.target.clone();
    v.seek(v.sim.time + 5);
    expect(v.controls.target.equals(still)).toBe(true);
  });

  it('goes along in the plan view too', () => {
    const tl = at(5);
    const { v } = view(tl);
    v.setView('plan');
    const end = follow(v, () => tl.context, walker);
    const off = () => [v.plan.position.x - v.controls.target.x, v.plan.position.z - v.controls.target.z];
    const was = off();
    const { z } = v.controls.target;
    v.seek(far());
    expect(Math.abs(v.controls.target.z - z)).toBeGreaterThan(1);
    expect(off()[0]).toBeCloseTo(was[0]!, 6);
    expect(off()[1]).toBeCloseTo(was[1]!, 6);
    end();
  });

  it('takes the id of a person from the 3D view', () => {
    const tl = at(walking());
    const { v, container } = view(tl);
    const id = v.riders.find((r) => r.node === 'people')!.id;
    expect(id).toBe('people/member/0');
    expect(positionOf(tl.context, { worker: id })).toEqual(positionOf(tl.context, walker));
    expect(plannedPath(tl.context, id)).toEqual(plannedPath(tl.context, walker.worker));
    expect(inspect(tl.context, { worker: id })).toEqual(inspect(tl.context, walker));
    expect(inspect(tl.context, { worker: 'people/member/7' })).toBeUndefined();
    expect(inspect(tl.context, { worker: 'cars/member/0' })).toBeUndefined();
    // By either name it is one person, with one label.
    render(<SiteOverlay site={tl.context} view={v} labels={[walker]} follow={{ worker: id }} />);
    expect([...container.querySelectorAll<HTMLElement>('.of3d-marker')].filter((e) => e.style.display !== 'none')).toHaveLength(1);
  });

  it('changes the materials for seeing through, and puts them back', () => {
    const { v } = view(at(5));
    const all = () => {
      const out = new Set<Material>();
      v.equipment.traverse((o) => void ((o as Mesh).material && out.add((o as Mesh).material as Material)));
      return [...out];
    };
    const was = all().map((m) => m.onBeforeCompile);
    const end = seeThrough(v, () => ({ x: 0, y: 0, z: 0 }));
    const lit = all().find((m) => m.customProgramCacheKey().endsWith('|see-through'))!;
    const shader: Loose = { uniforms: {}, vertexShader: '', fragmentShader: 'void main() {\n#include <clipping_planes_fragment>\n}' };
    lit.onBeforeCompile(shader, v.renderer);
    expect(shader.fragmentShader).toContain('discard');
    expect(shader.uniforms.ofRadius.value).toBe(2.5);
    end();
    expect(all().map((m) => m.onBeforeCompile)).toEqual(was);
    expect(() => seeThrough(v, () => undefined, { radius: 0 })).toThrow(/radius/);
  });

  it('labels say what each one does, in other words if you like', () => {
    const tl = at(150);
    const what = [{ truck: 'T1' }, walker, { truck: 'T9' }];
    const [truck, person, ...rest] = taskLabels(tl.context, what)();
    expect(rest).toEqual([]);
    expect(truck!.text).toMatch(/^T1: at the door/);
    expect(person!.text).toMatch(/^people\/person\/0: /);
    expect(taskLabels(tl.context, what, { text: (d) => d.kind })().map((m) => m.text)).toEqual(['truck', 'worker']);
    expect(taskLabels(at(walking()).context, [walker])()[0]!.text).toContain('racks for orders/1');
  });

  it('names go as the camera comes near, and are read from its side', () => {
    const quiet = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    const tl = at(0);
    const { v } = view(tl);
    const zones = zonesOf(tl.context, { racks: 'Picking', door: '' });
    expect(zones.map((z) => z.text)).toEqual(['Picking']);
    const end = zoneNames(v, zones);
    const name = v.scene.getObjectByName('zone:Picking') as Mesh<Loose, Loose>;
    const [x, , z] = zones[0]!.at;
    const look = (dz: number) => {
      v.perspective.position.set(x, 5, z + dz);
      v.seek(v.sim.time);
      return { shown: name.visible, turned: Math.abs(name.rotation.y) > 1 };
    };
    expect(look(60)).toEqual({ shown: true, turned: false });
    expect(look(-60)).toEqual({ shown: true, turned: true });
    expect(look(5).shown).toBe(false);
    end();
    expect(v.scene.getObjectByName('zone:Picking')).toBeUndefined();
    expect(() => zoneNames(v, [{ text: 'x', at: [0, 0] } as Loose])).toThrow(/zones\[0\] needs/);
    expect(() => zoneNames(v, [], { fade: [30, 10] })).toThrow(/fade/);
    quiet.mockRestore();
  });
});

describe('<SiteOverlay>', () => {
  it('labels, follows and cleans up', () => {
    const tl = at(walking());
    const { v, container } = view(tl);
    const s = () => tl.context;
    const labels = () => [...container.querySelectorAll<HTMLElement>('.of3d-marker')].filter((e) => e.style.display !== 'none').map((e) => e.textContent);
    const { rerender, unmount } = render(<SiteOverlay site={s} view={v} labels={[{ worker: 'cars/vehicle/0' }]} markers={() => [{ at: { x: 0, y: 0, z: 0 }, text: 'own' }]} paths />);
    expect(labels()).toEqual([expect.stringMatching(/^cars\/vehicle\/0: /), 'own']);
    rerender(<SiteOverlay site={s} view={v} labels={[{ worker: 'cars/vehicle/0' }]} follow={walker} />);
    expect(labels()).toEqual([expect.stringMatching(/^cars/), expect.stringMatching(/^people/)]);
    expect(v.controls.target.x).toBeCloseTo(positionOf(tl.context, walker)!.x, 5);
    unmount();
    expect(labels()).toEqual([]);
    expect(v.scene.getObjectByName('planned-paths')).toBeUndefined();
  });
});
