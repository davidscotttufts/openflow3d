import { describe, expect, it } from 'vitest';
import { isRobot, peopleSlot } from '../src/three/people.js';

describe('people and robots', () => {
  it('no robots by default; a share picks about that fraction of keys, stably', () => {
    const keys = Array.from({ length: 2000 }, (_, i) => 0x5eed + i * 0x9e3779b1);
    expect(keys.some((k) => isRobot(k, 0))).toBe(false);
    expect(keys.every((k) => isRobot(k, 1))).toBe(true);
    const n = keys.filter((k) => isRobot(k, 0.3)).length;
    expect(n / keys.length).toBeGreaterThan(0.26);
    expect(n / keys.length).toBeLessThan(0.34);
    expect(keys.map((k) => isRobot(k, 0.3))).toEqual(keys.map((k) => isRobot(k, 0.3)));
  });

  it('the slot adds robot.glb as variant 2 only when asked for robots', () => {
    expect(peopleSlot('/a/').variants).toEqual(['/a/human-female.glb']);
    const slot = peopleSlot('/a/', { robots: 0.5 });
    expect(slot.variants).toEqual(['/a/human-female.glb', '/a/robot.glb']);
    const k = [...Array(100).keys()].find((i) => isRobot(i, 0.5))!;
    expect(slot.variant!(k)).toBe(2);
  });
});
