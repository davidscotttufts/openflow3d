// Path.arc is bounded like scenario arcs: a huge angle used to build billions of points and run out of memory.
import { describe, expect, it } from 'vitest';
import { Path, vec3 } from '../src/core/index.js';

describe('Path arc limit', () => {
  it('a huge arc throws a clear error instead of running out of memory', () => {
    expect(() => Path.from(vec3(0, 0, 0)).arc(1, 1e9)).toThrow(/arc: angle must be at most 3600°.*got 1000000000/);
    expect(() => Path.from(vec3(0, 0, 0)).arc(1, -3601)).toThrow(RangeError);
    expect(Path.from(vec3(0, 0, 0)).arc(1.2, 3600, 6).build().length).toBeGreaterThan(75);
  });
});
