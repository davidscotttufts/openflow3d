import type { HeatKind } from '../core/monitor.js';
import { createContext, useContext, useEffect, useRef, useState } from 'react';
import type { Load } from '../core/load.js';
import type { Simulation } from '../core/simulation.js';
import type { ViewMode } from '../three/view.js';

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
 * (real time). The read runs on every frame event, so keep it cheap.
 */
export function useFrameValue<T>(view: ViewLike | null, read: (v: ViewLike) => T, intervalMs = 250, equal: (a: T, b: T) => boolean = Object.is): T | undefined {
  const readRef = useRef(read);
  readRef.current = read;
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
      if (!equal(prev, next)) {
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

export function formatClock(time: number): string {
  const t = time + 1e-6;
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = Math.floor(t % 60);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}
