import { describe, expect, it } from 'vitest';
import { clock, defaultStrings } from '../src/three/strings.js';

describe('strings', () => {
  it('formats the clock and plural phrases', () => {
    expect(clock(0)).toBe('00:00:00');
    expect(clock(3725.9)).toBe('01:02:05');
    expect(clock(-4)).toBe('00:00:00');
    expect(defaultStrings.loadsInSystem(1)).toBe('1 load in the system');
    expect(defaultStrings.loadsInSystem(3)).toBe('3 loads in the system');
    expect(defaultStrings.equipmentDown(['a', 'b'])).toBe('a, b are down');
  });

  it('every entry is text or a function, so translations can replace any of them', () => {
    for (const [k, v] of Object.entries(defaultStrings)) expect(['string', 'function'], k).toContain(typeof v);
  });
});
