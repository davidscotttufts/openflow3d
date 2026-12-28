import { Scene, type BufferGeometry, type LineBasicMaterial, type LineSegments } from 'three';
import { describe, expect, it } from 'vitest';
import { CinemaSky } from '../src/cinema/sky.js';

type Rain = LineSegments<BufferGeometry, LineBasicMaterial>;
const camera = { x: 5, y: 2, z: -3 };

/** The drops as the renderer reads them: the geometry's attribute, not the class's own array. */
function drops(sky: CinemaSky, scene: Scene, t: number): { visible: boolean; count: number; at: number[] } {
  sky.update(t, camera);
  const rain = scene.getObjectByName('rain') as Rain;
  const count = rain.geometry.drawRange.count;
  return { visible: rain.visible, count, at: Array.from(rain.geometry.attributes.position!.array.slice(0, count * 3)) };
}

describe('rain in a film', () => {
  it('draws streaks round the camera that fall, the same for the same time', () => {
    const scene = new Scene();
    const sky = new CinemaSky({ hour: 15, seed: 3, weather: { rain: 1 } }, scene);
    const a = drops(sky, scene, 2);
    expect(a.visible).toBe(true);
    expect(a.count).toBeGreaterThan(1000);
    // Spread over the box round the camera, not all at one point.
    const xs = a.at.filter((_, i) => i % 3 === 0);
    expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThan(50);
    // The first streak has a length, and falls 9 m a second.
    expect(a.at[4]! - a.at[1]!).toBeCloseTo(0.7, 4);
    const b = drops(sky, scene, 2.01);
    const falls = a.at.filter((_, i) => i % 6 === 1).map((y, i) => y - b.at[i * 6 + 1]!);
    expect(falls.filter((d) => Math.abs(d - 0.09) < 1e-3).length).toBeGreaterThan(falls.length * 0.99);
    expect(drops(sky, scene, 2).at).toEqual(a.at);
    sky.dispose();
  });

  it('draws none in dry weather', () => {
    const scene = new Scene();
    const sky = new CinemaSky({ hour: 15, seed: 3, weather: { cloud: 1 } }, scene);
    expect(drops(sky, scene, 2).visible).toBe(false);
    sky.dispose();
  });

  it('is darker and bluish grey by day, and as pale as before at night', () => {
    const colour = (hour: number) => {
      const scene = new Scene();
      const sky = new CinemaSky({ hour, seed: 3, weather: { rain: 1 } }, scene);
      sky.update(2, camera);
      const hex = (scene.getObjectByName('rain') as Rain).material.color.getHex();
      sky.dispose();
      return { hex, r: hex >> 16, g: (hex >> 8) & 255, b: hex & 255 };
    };
    const day = colour(13);
    const night = colour(1);
    expect(night.hex).toBe(0xc4d0dc);
    // Much darker than the night's pale streaks, and bluer than it is red.
    expect(day.r + day.g + day.b).toBeLessThan((night.r + night.g + night.b) * 0.6);
    expect(day.b).toBeGreaterThan(day.r + 8);
  });
});
