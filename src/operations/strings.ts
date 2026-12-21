import { devWarnOnce } from '../core/dev.js';
import { shown } from '../react/styles.js';

/** The English text with the given parts in place of it, for `who` (named in messages). */
export function withStrings<S extends object>(who: string, english: S, given: Partial<S> | undefined): S {
  if (given === undefined) return english;
  if (!given || typeof given !== 'object' || Array.isArray(given)) throw new TypeError(`${who}: strings must be an object of key: text, got ${shown(given)}`);
  const out = { ...english } as Record<string, unknown>;
  for (const [k, x] of Object.entries(given)) {
    const was = (english as Record<string, unknown>)[k];
    if (was === undefined) {
      devWarnOnce(`openflow3d ${who} strings: unknown string key "${k}": it is never shown`);
      continue;
    }
    if (x === undefined) continue;
    if (typeof x !== typeof was) throw new TypeError(`${who}: strings.${k} must be ${typeof was === 'function' ? 'a function' : typeof was === 'object' ? 'an object of name: text' : 'text'}, got ${shown(x)}`);
    // Of a group of names, those given; the others stay.
    out[k] = typeof was === 'object' ? { ...was, ...Object.fromEntries(Object.entries(x ?? {}).filter(([, y]) => y !== undefined)) } : x;
  }
  return out as S;
}
