import { type InstancedMesh, type PointLight, Scene } from 'three';
import { describe, expect, it } from 'vitest';
import { lampPoints } from '../src/cinema/environment.js';
import { validateCinema } from '../src/cinema/script.js';
import { CinemaSky } from '../src/cinema/sky.js';

const camera = { x: 0, y: 10, z: 30 };
const bounds = { x0: -20, x1: 20, z0: -10, z1: 10 };

function lamps(scene: Scene): { meshes: InstancedMesh[]; lights: PointLight[] } {
  const g = scene.getObjectByName('lamps');
  const meshes: InstancedMesh[] = [];
  const lights: PointLight[] = [];
  g?.traverse((o) => {
    if ((o as InstancedMesh).isInstancedMesh) meshes.push(o as InstancedMesh);
    if ((o as PointLight).isPointLight) lights.push(o as PointLight);
  });
  return { meshes, lights };
}

describe('lamps round a plant in the open', () => {
  it('stand round the bounds, outside them, about the spacing apart', () => {
    const pts = lampPoints({ spacing: 10, margin: 4 }, bounds);
    // Outline 48 × 28 m: 152 m round, 10 m apart.
    expect(pts.length).toBe(15);
    for (const [x, z] of pts) {
      const onX = Math.abs(Math.abs(x) - 24) < 1e-9 && Math.abs(z) <= 14 + 1e-9;
      const onZ = Math.abs(Math.abs(z) - 14) < 1e-9 && Math.abs(x) <= 24 + 1e-9;
      expect(onX || onZ).toBe(true);
    }
    expect(lampPoints({ at: [[1, 2]] }, bounds)).toEqual([[1, 2]]);
    expect(lampPoints({}, null)).toEqual([]);
    // Bounded however small the spacing.
    expect(lampPoints({ spacing: 0.001 }, bounds).length).toBe(400);
  });

  it('light only once the sun is down, with a capped number of real lights', () => {
    const scene = new Scene();
    const sky = new CinemaSky({ hour: 23, lamps: { lights: 3 } }, scene, { bounds });
    sky.update(0, camera);
    const night = lamps(scene);
    expect(night.meshes.length).toBe(3); // poles, heads, pools: three draw calls for any number of lamps
    expect(night.meshes[0]!.count).toBe(lampPoints({}, bounds).length);
    expect(night.lights.length).toBe(3);
    expect(night.lights.every((l) => l.visible && l.intensity > 0)).toBe(true);
    sky.setSpec({ hour: 13, lamps: { lights: 3 } });
    sky.update(0, camera);
    const day = lamps(scene);
    expect(day.lights.length).toBe(3);
    expect(day.lights.every((l) => !l.visible && l.intensity === 0)).toBe(true);
    sky.dispose();
    expect(scene.getObjectByName('lamps')).toBeUndefined();
  });

  it('add nothing to a film that does not ask for them', () => {
    const scene = new Scene();
    const sky = new CinemaSky({ hour: 23 }, scene, { bounds });
    sky.update(0, camera);
    expect(scene.getObjectByName('lamps')).toBeUndefined();
    let lights = 0;
    scene.traverse((o) => void ((o as PointLight).isPointLight && lights++));
    expect(lights).toBe(0);
    sky.dispose();
  });

  it('say when they have nowhere to stand as the spec is set, not on a later frame', () => {
    const scene = new Scene();
    expect(() => new CinemaSky({ hour: 23, lamps: true }, scene)).toThrow(/lamps need `at` or the `bounds` option/);
    const sky = new CinemaSky({ hour: 23 }, scene);
    expect(() => sky.setSpec({ hour: 23, lamps: true })).toThrow(/lamps need/);
    expect(() => new CinemaSky({ hour: 23, lamps: { at: [] } }, scene, { bounds })).toThrow(/lamps.at is empty/);
    sky.update(0, camera);
    sky.setSpec({ hour: 23, lamps: { at: [[0, 0], [10, 0]] } });
    sky.update(0, camera);
    expect(lamps(scene).lights.length).toBe(2);
    sky.dispose();
  });

  it('are checked in a script', () => {
    const issues = (sky: unknown) => validateCinema({ cinema: 1, sky }).map((i) => i.path);
    expect(issues({ lamps: true })).toEqual([]);
    expect(issues({ lamps: { at: [[0, 0], [10, 5]], height: 9, lights: 4, color: 0xffd2a0 } })).toEqual([]);
    expect(issues({ lamps: 'yes' })).toEqual(['sky.lamps']);
    expect(issues({ lamps: { at: [[0, 0, 0]] } })).toEqual(['sky.lamps.at']);
    expect(issues({ lamps: { lights: 2.5 } })).toEqual(['sky.lamps.lights']);
    expect(issues({ lamps: { bright: 1 } })).toEqual(['sky.lamps.bright']);
  });
});
