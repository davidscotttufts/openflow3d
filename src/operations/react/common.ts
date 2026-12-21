import { useMemo, useRef } from 'react';
import { type ViewLike, useFrameValue, useView } from '../../react/context.js';
import { shown } from '../../react/styles.js';
import type { BuiltOperations } from '../build.js';
import { nonNegative } from '../../three/strings.js';
import { withStrings } from '../strings.js';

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
  // Read in the render, so that a changed prop shows at once: a paused view gives no frame to read at.
  // The view only tells when what is on the screen is no longer so.
  const value = now();
  const screen = useRef(value);
  screen.current = value;
  useFrameValue(view, () => ({ value: now() }), 250, (_, next) => same(screen.current, next.value));
  return value;
}

/** Hours and minutes of simulated time: 13:05. They run on after midnight (25:10 is ten past one the next day), so that no two times look the same. */
export function hourMinute(t: number): string {
  // Below 0, NaN or infinite: 0:00, as clock() shows them.
  const m = Math.round(nonNegative(t) / 60);
  return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
}

/** The English text with the given parts in place of it. */
export function useStrings<S extends object>(who: string, english: S, given: Partial<S> | undefined): S {
  return useMemo(() => withStrings(`<${who}>`, english, given), [who, english, given]);
}

export const css = (c: number): string => `#${c.toString(16).padStart(6, '0')}`;
