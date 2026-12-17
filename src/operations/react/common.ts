import { useMemo } from 'react';
import { devWarnOnce } from '../../core/dev.js';
import { type ViewLike, useFrameValue, useView } from '../../react/context.js';
import { shown } from '../../react/styles.js';
import type { BuiltOperations } from '../build.js';

/**
 * The site shown: what `buildOperations` or `runOperations` gave. With a
 * timeline give a function, `() => timeline.context`, as going back in time
 * builds the site again.
 */
export type Site = BuiltOperations | (() => BuiltOperations);

export interface SiteProps {
  site: Site;
  /** The view whose time it follows: this, or the nearest `<OpenFlowView>`. Without one it shows the site as it is when rendered. */
  view?: ViewLike | null;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Something read from the site, kept up with the view. */
export function useSite<T>(who: string, props: SiteProps, read: (site: BuiltOperations) => T): T {
  const { site } = props;
  if (!site || (typeof site !== 'function' && !Array.isArray(site.doors))) throw new TypeError(`<${who}>: site must be what buildOperations gives, or a function that returns it, got ${shown(site)}`);
  const view = useView(props.view);
  const now = () => read(typeof site === 'function' ? site() : site);
  const live = useFrameValue(view, now, 250, same);
  return view && live !== undefined ? live : now();
}

/** Hours and minutes of simulated time: 13:05. */
export function hourMinute(t: number): string {
  const m = Math.round(t / 60);
  return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
}

/** The English text with the given parts in place of it. */
export function useStrings<S extends object>(who: string, english: S, given: Partial<S> | undefined): S {
  return useMemo(() => {
    if (given === undefined) return english;
    if (!given || typeof given !== 'object' || Array.isArray(given)) throw new TypeError(`<${who}>: strings must be an object of key: text, got ${shown(given)}`);
    const out = { ...english } as Record<string, unknown>;
    for (const [k, x] of Object.entries(given)) {
      const was = (english as Record<string, unknown>)[k];
      if (was === undefined) {
        devWarnOnce(`openflow3d <${who}> strings: unknown string key "${k}": it is never shown`);
        continue;
      }
      if (x === undefined) continue;
      if (typeof x !== typeof was) throw new TypeError(`<${who}>: strings.${k} must be ${typeof was === 'function' ? 'a function' : typeof was === 'object' ? 'an object of name: text' : 'text'}, got ${shown(x)}`);
      out[k] = typeof was === 'object' ? { ...was, ...(x as object) } : x;
    }
    return out as S;
  }, [who, english, given]);
}

export const css = (c: number): string => `#${c.toString(16).padStart(6, '0')}`;
