import { type CSSProperties, type ReactNode, forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import type { Load } from '../core/load.js';
import type { Simulation } from '../core/simulation.js';
import type { Timeline } from '../core/timeline.js';
import { FlowView, type FlowViewOptions } from '../three/view.js';
import { FlowViewContext, type ViewLike } from './context.js';

export interface OpenFlowViewProps extends Omit<FlowViewOptions, 'container' | 'source'> {
  /** The simulation or timeline to show. A new source rebuilds the view. */
  source: Simulation | Timeline<unknown>;
  /** Called once the view exists (and again if it is rebuilt). */
  onReady?: (view: FlowView) => void;
  /** Called when the selection changes (including when the selected load leaves the system). */
  onSelect?: (load: Load | null) => void;
  /** Start in this camera view. */
  initialView?: 'orbit' | 'plan' | 'ride';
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
  const { source, onReady, onSelect, initialView, className, style, children, speed, ...options } = props;
  const host = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<FlowView | null>(null);
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const cb = useRef({ onReady, onSelect });
  cb.current = { onReady, onSelect };

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const fv = new FlowView({ ...optionsRef.current, container: el, source, speed: speed ?? 1 });
    if (initialView) fv.setView(initialView);
    const off = fv.on('select', (l) => cb.current.onSelect?.(l));
    setView(fv);
    cb.current.onReady?.(fv);
    return () => {
      off();
      fv.dispose();
      setView(null);
    };
    // Rebuild only when the source changes; other options apply on the next rebuild.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source]);

  useEffect(() => {
    if (view && speed !== undefined) view.speed = speed;
  }, [view, speed]);

  useImperativeHandle(ref, () => view as FlowView, [view]);

  return (
    <div className={className} style={{ position: 'relative', width: '100%', height: '100%', overflow: 'hidden', ...style }}>
      <div ref={host} style={{ position: 'absolute', inset: 0 }} />
      <FlowViewContext.Provider value={view as ViewLike | null}>{view ? children : null}</FlowViewContext.Provider>
    </div>
  );
});
