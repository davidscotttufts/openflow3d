import { describe, expect, it, vi } from 'vitest';
import { checkStrings, clock, defaultStrings, resolveStrings } from '../src/three/strings.js';
import { formatKpi } from '../src/standalone/mount.js';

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

  it('an unknown key warns once (with the closest key); a wrong kind of entry throws naming the key', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const t = resolveStrings({ play: 'Lire', plya: 'x', bogusKey: 'y' } as never, 'FlowView strings');
    expect(t.play).toBe('Lire');
    resolveStrings({ plya: 'x' } as never, 'FlowView strings'); // the same mistake again: no second warning
    expect(warn.mock.calls.map((c) => c[0])).toEqual([
      'openflow3d FlowView strings: unknown string key "plya" (did you mean "play"?): it is never shown',
      'openflow3d FlowView strings: unknown string key "bogusKey": it is never shown',
    ]);
    warn.mockRestore();
    expect(() => resolveStrings({ loadsInSystem: 'x' } as never, 'FlowView strings')).toThrow(/^FlowView strings: strings\.loadsInSystem must be a function .*got string$/);
    expect(() => resolveStrings({ play: (() => 'x') as never }, 'w')).toThrow(/strings\.play must be text, got function/);
    expect(() => resolveStrings('fr' as never, 'w')).toThrow(/strings must be an object/);
    expect(checkStrings({ lang: 'fr', play: 'Lire' })).toEqual({ unknown: [], wrong: [] });
  });
});

describe('number locale (round 3)', () => {
  it('strings.locale must be a language tag Intl accepts; empty means the default', () => {
    expect(checkStrings({ locale: 'de-DE' })).toEqual({ unknown: [], wrong: [] });
    expect(checkStrings({ locale: '' })).toEqual({ unknown: [], wrong: [] });
    expect(checkStrings({ locale: 'not a locale' }).wrong).toEqual(['strings.locale must be a BCP 47 language tag such as "de-DE", got "not a locale"']);
    expect(() => resolveStrings({ locale: 'en_US!' }, 'FlowView strings')).toThrow(/FlowView strings: strings\.locale must be a BCP 47 language tag/);
    expect(defaultStrings.locale).toBe('');
  });

  it('formatKpi follows the locale it is given (en-US by default)', () => {
    expect(formatKpi(1234.4)).toBe('1,234');
    expect(formatKpi(1234.4, undefined, 'de-DE')).toBe('1.234');
    expect(formatKpi(2.5, undefined, 'de-DE')).toBe('2,5');
    expect(formatKpi(0.25, 'percent', 'de-DE')).toBe('25\u00a0%');
    expect(formatKpi(0.25, 'percent')).toBe('25%');
    expect(formatKpi(12345.6, 'count', 'fr-FR')).toBe('12\u202f346');
    expect(formatKpi(Number.NaN, 'count', 'de-DE')).toBe('—');
  });
});

