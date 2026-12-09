import { describe, expect, it } from 'vitest';
import { CollisionWorld, box } from '../src/core/collide/index.js';
import { Walker, walkOptions } from '../src/three/walk.js';

/** A 10 m square room with 0.2 m walls and a 2 m table in the middle. */
function room(): CollisionWorld {
  const w = new CollisionWorld();
  w.add('n', box(10, 0.2, 3), { x: 0, y: 0, z: -5 });
  w.add('s', box(10, 0.2, 3), { x: 0, y: 0, z: 5 });
  w.add('w', box(0.2, 10, 3), { x: -5, y: 0, z: 0 });
  w.add('e', box(0.2, 10, 3), { x: 5, y: 0, z: 0 });
  w.add('table', box(2, 2, 0.9), { x: 0, y: 0, z: 0 });
  w.add('mat', box(3, 3, 0.02), { x: 3, y: 0, z: 3 });
  w.add('beam', box(10, 0.3, 0.3), { x: 0, y: 2.5, z: 2 });
  w.add('belt#lane0', box(10, 1.4, 2), { x: 0, y: 0, z: -3 });
  return w;
}

describe('Walker', () => {
  it('walks forward along its heading; yaw 0 faces +x, + side is to the right (+z)', () => {
    const w = new Walker(null);
    w.move(1, 0);
    expect(w.x).toBeCloseTo(1);
    w.move(0, 1);
    expect(w.z).toBeCloseTo(1);
    w.look(Math.PI / 2);
    w.move(1, 0);
    expect(w.z).toBeCloseTo(2);
  });

  it('stops at walls and slides along them, never ending inside one', () => {
    const w = new Walker(room());
    w.placeNear(-3, 3);
    w.yaw = 0;
    w.look(Math.PI / 4); // diagonally into the south wall
    for (let i = 0; i < 100; i++) w.step(0.1, { forward: 1, side: 0, turn: 0 });
    expect(w.z).toBeLessThan(5 - 0.1 - 0.3 + 1e-6);
    expect(w.x).toBeGreaterThan(0); // slid along the wall towards +x
    expect(w.free(w.x, w.z)).toBe(true);
  });

  it('walks around the table, over the floor mat and lane strip, and under the beam', () => {
    const world = room();
    const w = new Walker(world);
    expect(w.free(0, 0)).toBe(false); // the table
    expect(w.free(3, 3)).toBe(true); // a mat is stepped over
    expect(w.free(0, 2)).toBe(true); // a beam overhead
    expect(w.free(2, -3)).toBe(true); // a vehicle lane strip
    w.placeNear(0, 0);
    expect(Math.hypot(w.x, w.z)).toBeGreaterThan(1);
  });

  it('a long move cannot tunnel through a thin wall', () => {
    const w = new Walker(room());
    w.placeNear(4, 3);
    w.yaw = 0;
    w.move(5, 0);
    expect(w.x).toBeLessThan(5);
  });

  it('keys turn and hurry; a tap glides there and stops, and a key cancels it', () => {
    const w = new Walker(room());
    w.placeNear(-3, -2);
    w.step(1, { forward: 0, side: 0, turn: 1 });
    expect(w.yaw).toBeCloseTo(1.8);
    w.yaw = 0;
    const x0 = w.x;
    w.step(1, { forward: 1, side: 0, turn: 0, hurry: true });
    expect(w.x - x0).toBeCloseTo(2.8);
    expect(w.goTo(-3, 3)).toBe(true);
    for (let i = 0; i < 200 && w.gliding; i++) w.step(0.05, { forward: 0, side: 0, turn: 0 });
    expect(w.gliding).toBe(false);
    expect(Math.hypot(w.x + 3, w.z - 3)).toBeLessThan(0.05);
    w.goTo(3, 3);
    w.step(0.05, { forward: 1, side: 0, turn: 0 });
    expect(w.gliding).toBe(false);
  });

  it('pitch is clamped; options are checked', () => {
    const w = new Walker(null, { eyeHeight: 1.7 });
    expect(w.eye).toBe(1.7);
    w.look(0, 10);
    expect(w.pitch).toBeLessThan(1.4);
    expect(() => walkOptions({ eyeHeight: Number.NaN })).toThrow(/eyeHeight/);
    expect(() => walkOptions({ step: 2 })).toThrow(/step/);
    expect(new Walker(room()).nearestFree(0, 0, 0.2)).toBeNull();
  });
});
