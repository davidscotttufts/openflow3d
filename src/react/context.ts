import type { HeatKind } from '../core/monitor.js';
import { createContext, useContext, useEffect, useRef, useState } from 'react';
import type { Load } from '../core/load.js';
import type { Simulation } from '../core/simulation.js';
import type { ViewMode } from '../three/view.js';
import { clock } from '../three/strings.js';

/**
 * The part of FlowView the UI components use. A FlowView satisfies it; tests
 * and custom hosts can pass anything with the same shape.
 */
export interface ViewLike {
  readonly sim: Simulation;
  readonly time: number;
  readonly playing: boolean;
  readonly selected: Load | null;
  readonly view: ViewMode;
  readonly lagging: boolean;
  speed: number;
  play(): void;
  pause(): void;
  seek(t: number): void;
  select(id: number | null): void;
  setView(mode: ViewMode): void;
  /** Heat map shown, if the view supports heat maps. */
  readonly heat?: HeatKind | null;
  setHeat?(kind: HeatKind | null): void;
  on(event: 'frame', fn: (v: never) => void): () => void;
  on(event: 'select', fn: (l: Load | null) => void): () => void;
}

export const FlowViewContext = createContext<ViewLike | null>(null);

/** The view from the nearest <OpenFlowView>, or the one passed in. */
export function useView(explicit?: ViewLike | null): ViewLike | null {
  const ctx = useContext(FlowViewContext);
  return explicit ?? ctx;
}

/**
 * Re-render with a value read from the view, at most every `intervalMs`
 * (real time). The read runs on every frame event, so keep it cheap. The value
 * is that of the last event: a paused view sends none, so what depends on
 * props that can change is better read in the render, with this to ask for one.
 */
export function useFrameValue<T>(view: ViewLike | null, read: (v: ViewLike) => T, intervalMs = 250, equal: (a: T, b: T) => boolean = Object.is): T | undefined {
  const readRef = useRef(read);
  readRef.current = read;
  // Like `read`, the latest `equal` is used without resubscribing (an inline function is new on every render).
  const equalRef = useRef(equal);
  equalRef.current = equal;
  const [value, setValue] = useState<T | undefined>(() => (view ? read(view) : undefined));
  useEffect(() => {
    if (!view) return;
    let last = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let prev = readRef.current(view);
    setValue(prev);
    const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
    const read = () => {
      timer = null;
      last = now();
      const next = readRef.current(view);
      if (!equalRef.current(prev, next)) {
        prev = next;
        setValue(next);
      }
    };
    const update = () => {
      const wait = intervalMs - (now() - last);
      if (wait <= 0) read();
      // Throttled: make sure the latest state still lands, even if no frame follows (paused).
      else if (!timer) timer = setTimeout(read, wait);
    };
    const offFrame = view.on('frame', update);
    const offSelect = view.on('select', () => {
      last = 0;
      update();
    });
    return () => {
      offFrame();
      offSelect();
      if (timer) clearTimeout(timer);
    };
  }, [view, intervalMs]);
  return value;
}

/**
 * Simulation time as hh:mm:ss, as the core `clock()` shows it: negative, NaN and
 * infinite times show as 00:00:00.
 */
export function formatClock(time: number): string {
  // A hair over, so 59.9999999 (float drift) reads as 00:01:00.
  return clock(time + 1e-6);
}
