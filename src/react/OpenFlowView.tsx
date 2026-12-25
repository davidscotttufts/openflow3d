import { type CSSProperties, type ReactNode, forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import type { Load } from '../core/load.js';
import type { Simulation } from '../core/simulation.js';
import type { Timeline } from '../core/timeline.js';
import { FlowView, type FlowViewOptions } from '../three/view.js';
import { FlowViewContext, type ViewLike } from './context.js';
import { isDev } from '../core/dev.js';

/** Options applied to the live view when they change (the rest are read only when it is built). */
const LIVE = new Set(['models', 'heat', 'bottlenecks', 'motion']);
const plain = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && (Array.isArray(v) || Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);
/** Same value: plain objects and arrays compared deeply, functions ignored (inline callbacks change identity every render), anything else by identity. */
function sameValue(a: unknown, b: unknown, depth = 0): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a === 'function' && typeof b === 'function') return true;
  if (!plain(a) || !plain(b) || Array.isArray(a) !== Array.isArray(b) || depth > 8) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k) => Object.prototype.hasOwnProperty.call(b, k) && sameValue(a[k], b[k], depth + 1));
}

/**
 * Props of `<OpenFlowView>`. Changing `source` rebuilds the view. `speed`,
 * `models`, `heat`, `bottlenecks`, `motion` and `initialView` are applied to the live
 * view when they change. Every other option (theme, lighting, renderer,
 * renderers, quality, strings, ...) is read only when the view is built, so a
 * change takes effect on the next rebuild (give the component a new `key` to
 * force one).
 */
export interface OpenFlowViewProps extends Omit<FlowViewOptions, 'container' | 'source'> {
  /** The simulation or timeline to show. A new source rebuilds the view. */
  source: Simulation | Timeline<unknown>;
  /** Called once the view exists (and again if it is rebuilt). */
  onReady?: (view: FlowView) => void;
  /** Called when the selection changes (including when the selected load leaves the system). */
  onSelect?: (load: Load | null) => void;
  /** Start in this camera view (a later change switches the live view to it). */
  initialView?: 'orbit' | 'plan' | 'ride' | 'walk';
  className?: string;
  style?: CSSProperties;
  /** Overlays, drawn over the canvas. Components inside can use the view through context. */
  children?: ReactNode;
}

/**
 * A 3D view of a simulation. Works with React 18 and 19 and needs no
 * react-three-fiber. The ref gives the underlying FlowView.
 */
export const OpenFlowView = forwardRef<FlowView | null, OpenFlowViewProps>(function OpenFlowView(props, ref) {
  const { source, onReady, onSelect, onContextLost, onContextRestored, initialView, className, style, children, speed, ...options } = props;
  const { models, heat, bottlenecks, motion } = options;
  const host = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<FlowView | null>(null);
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const cb = useRef({ onReady, onSelect, onContextLost, onContextRestored });
  cb.current = { onReady, onSelect, onContextLost, onContextRestored };
  // What the live view already shows, so the effects below skip a redundant first call.
  const bottleneckKey = JSON.stringify(bottlenecks ?? false);
  const applied = useRef({ models, heat, bottleneckKey, initialView, motion });
  /** The options the live view was built with, and the props already warned about. */
  const built = useRef<{ options: Record<string, unknown>; warned: Set<string> } | null>(null);
  /** The view the build effect made last (effects of a render may still hold a disposed one). */
  const live = useRef<FlowView | null>(null);

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    // The context callbacks go through cb, so the latest ones are called (no rebuild).
    const fv = new FlowView({
      ...optionsRef.current,
      container: el,
      source,
      speed: speed ?? 1,
      onContextLost: (v) => cb.current.onContextLost?.(v),
      onContextRestored: (v) => cb.current.onContextRestored?.(v),
    });
    live.current = fv;
    built.current = { options: { ...optionsRef.current }, warned: built.current?.warned ?? new Set() };
    if (initialView) fv.setView(initialView);
    const o = optionsRef.current;
    applied.current = { models: o.models, heat: o.heat, bottleneckKey: JSON.stringify(o.bottlenecks ?? false), initialView, motion: o.motion };
    const off = fv.on('select', (l) => cb.current.onSelect?.(l));
    setView(fv);
    cb.current.onReady?.(fv);
    return () => {
      off();
      // Frees the scene and, unless a renderer prop was given, the renderer and its WebGL context.
      fv.dispose();
      if (live.current === fv) live.current = null;
      setView(null);
    };
    // Rebuild only when the source changes; other options apply on the next rebuild.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source]);

  // Development: say when a prop that is read only at build time changes without a rebuild.
  useEffect(() => {
    const b = built.current;
    if (!b || !isDev()) return;
    const now = optionsRef.current as Record<string, unknown>;
    for (const k of new Set([...Object.keys(b.options), ...Object.keys(now)])) {
      if (LIVE.has(k) || b.warned.has(k) || sameValue(b.options[k], now[k])) continue;
      b.warned.add(k);
      console.warn(
        `openflow3d <OpenFlowView>: the "${k}" prop changed, but it is only read when the view is built, so the change is ignored. Give the component a new \`key\` to rebuild it (see docs/react.md).`,
      );
    }
  });

  useEffect(() => {
    // Back to undefined means back to the default speed, 1.
    if (view && view === live.current) view.speed = speed ?? 1;
  }, [view, speed]);

  useEffect(() => {
    if (!view || view !== live.current || applied.current.models === models) return;
    applied.current.models = models;
    view.setModels(models ?? null);
  }, [view, models]);

  useEffect(() => {
    if (!view || view !== live.current || applied.current.heat === heat) return;
    applied.current.heat = heat;
    view.setHeat(heat ?? null);
  }, [view, heat]);

  useEffect(() => {
    if (!view || view !== live.current || applied.current.bottleneckKey === bottleneckKey) return;
    applied.current.bottleneckKey = bottleneckKey;
    // The prop itself, not its JSON key: JSON turns NaN into null, which would make the error unclear.
    view.setBottlenecks(optionsRef.current.bottlenecks ?? false);
  }, [view, bottleneckKey]);

  useEffect(() => {
    // A new motion function (keep it in useMemo to avoid redrawing a paused view each render) replaces the old one.
    if (!view || view !== live.current || applied.current.motion === motion) return;
    applied.current.motion = motion;
    view.setMotion(motion ?? null);
  }, [view, motion]);

  useEffect(() => {
    if (!view || view !== live.current || applied.current.initialView === initialView) return;
    applied.current.initialView = initialView;
    if (initialView) view.setView(initialView);
  }, [view, initialView]);

  useImperativeHandle(ref, () => view as FlowView, [view]);

  return (
    <div className={className} style={{ position: 'relative', width: '100%', height: '100%', overflow: 'hidden', ...style }}>
      <div ref={host} style={{ position: 'absolute', inset: 0 }} />
      <FlowViewContext.Provider value={view as ViewLike | null}>{view ? children : null}</FlowViewContext.Provider>
    </div>
  );
});
