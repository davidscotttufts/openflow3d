import { describe, expect, it } from 'vitest';
import { peopleSlot, robotPicker } from '../src/three/people.js';

const keys = Array.from({ length: 2000 }, (_, i) => (0x5eed + i * 0x9e3779b1) >>> 0);

describe('people and robots', () => {
  it('none at 0, all at 1, and the asked-for share in between', () => {
    const none = robotPicker(0), all = robotPicker(1), some = robotPicker(0.3);
    expect(keys.some(none)).toBe(false);
    expect(keys.every(all)).toBe(true);
    const n = keys.filter(some).length;
    expect(Math.abs(n - 0.3 * keys.length)).toBeLessThanOrEqual(1);
  });

  it('spreads robots evenly in placement order: never two in a row at 30%', () => {
    for (let start = 0; start < 50; start++) {
      const pick = robotPicker(0.3);
      const row = keys.slice(start, start + 10).map(pick);
      expect(row.filter(Boolean).length).toBeGreaterThanOrEqual(2);
      expect(row.filter(Boolean).length).toBeLessThanOrEqual(4);
      for (let i = 1; i < row.length; i++) expect(row[i] && row[i - 1]).toBe(false);
    }
  });

  it('is stable: the same key keeps its answer, and the same order gives the same robots', () => {
    const a = robotPicker(0.3), b = robotPicker(0.3);
    const first = keys.map(a);
    expect(keys.map(a)).toEqual(first);
    expect(keys.map(b)).toEqual(first);
  });

  it('the slot adds robot.glb as variant 2 only when asked for robots', () => {
    expect(peopleSlot('/a/').variants).toEqual(['/a/human-female.glb']);
    const slot = peopleSlot('/a/', { robots: 0.5 });
    expect(slot.variants).toEqual(['/a/human-female.glb', '/a/robot.glb']);
    const variants = keys.slice(0, 10).map((k) => slot.variant!(k));
    expect(variants.filter((v) => v === 2).length).toBe(5);
  });
});

describe('people DNA', () => {
  it('gives every person one of four outfits and hairstyles; the afro only with the african skin', async () => {
    const { dnaOf } = await import('../src/three/people.js');
    const seen = { outfit: new Set<number>(), hair: new Set<number>() };
    for (const k of keys) {
      const d = dnaOf(k);
      seen.outfit.add(d.outfit);
      seen.hair.add(d.hairStyle);
      if (d.sex === 'male' && d.hairStyle === 3) expect(d.skin).toBe('african');
    }
    expect([...seen.outfit].sort()).toEqual([0, 1, 2, 3]);
    expect([...seen.hair].sort()).toEqual([0, 1, 2, 3]);
  });
});
