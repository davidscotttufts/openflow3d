import { describe, expect, it } from 'vitest';
import { Group, Object3D } from 'three';
import { floorCuts, floorMesh, gridLines } from '../src/three/ground.js';

/** Area and lowest normal y of a floor mesh's triangles. */
function measure(pos: ArrayLike<number>): { area: number; minUp: number } {
  let area = 0;
  let minUp = Infinity;
  for (let i = 0; i < pos.length; i += 9) {
    const ax = pos[i + 3]! - pos[i]!;
    const az = pos[i + 5]! - pos[i + 2]!;
    const bx = pos[i + 6]! - pos[i]!;
    const bz = pos[i + 8]! - pos[i + 2]!;
    const up = az * bx - ax * bz; // y of (a × b)
    area += Math.abs(up) / 2;
    if (Math.abs(up) > 1e-9) minUp = Math.min(minUp, Math.sign(up));
  }
  return { area, minUp };
}

describe('floor openings', () => {
  it('leaves out each opening, faces up, and merges overlapping ones', () => {
    const root = new Group();
    for (const [x, yaw] of [[0, 0], [3, 0], [20, Math.PI / 6]] as const) {
      const o = new Object3D();
      o.position.set(x, 0, 0);
      o.rotation.y = yaw;
      o.userData.floorCut = [[0, -2], [-10, -2], [-10, 2], [0, 2]];
      root.add(o);
    }
    const cuts = floorCuts(root);
    expect(cuts).toHaveLength(2); // the first two overlap
    const floor = floorMesh(0, 0, 100, 0xffffff, cuts);
    const { area, minUp } = measure(floor.geometry.getAttribute('position').array);
    // 100 × 100, less a 13 × 4 hull and a 10 × 4 rectangle.
    expect(area).toBeCloseTo(10000 - 52 - 40, 3);
    expect(minUp).toBe(1);
    // No grid line passes through an opening.
    const grid = gridLines(0, 0, 60, 0x888888, cuts);
    const p = grid.geometry.getAttribute('position').array;
    for (let i = 0; i < p.length; i += 6) {
      const mx = (p[i]! + p[i + 3]!) / 2;
      const mz = (p[i + 2]! + p[i + 5]!) / 2;
      expect(!(mx > -10 + 0.01 && mx < 3 - 0.01 && mz > -2 + 0.01 && mz < 2 - 0.01)).toBe(true);
    }
  });
});
