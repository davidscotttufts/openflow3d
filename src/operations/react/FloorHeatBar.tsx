import { type CSSProperties, type JSX, useEffect, useRef, useState } from 'react';
import { type ViewLike, useFrameValue, useView } from '../../react/context.js';
import { button, muted, panel } from '../../react/styles.js';
import { heatGradientCSS } from '../../three/heat.js';
import type { FlowView } from '../../three/view.js';
import { FLOOR_HEAT_KINDS, type FloorHeat, type FloorHeatKind, floorHeat } from '../floor-heat.js';
import { type Site, useStrings } from './common.js';

export interface FloorHeatBarStrings {
  title: string;
  off: string;
  kinds: Record<FloorHeatKind, string>;
  /** The most, at the dark end of the colours. */
  most: (kind: FloorHeatKind, value: number) => string;
  none: string;
}

export const defaultFloorHeatBarStrings: FloorHeatBarStrings = {
  title: 'Floor',
  off: 'Off',
  kinds: { traffic: 'Traffic', waiting: 'Waiting', picks: 'Picks' },
  most: (kind, n) => (kind === 'traffic' ? `${n} times or more` : kind === 'waiting' ? `${n < 90 ? `${Math.round(n)} s` : `${Math.round(n / 60)} min`} or more` : `${n} lines or more`),
  none: 'Nothing yet',
};

export interface FloorHeatBarProps {
  /** As for the other screens. Build it with the option `floor` for traffic and waiting. */
  site: Site;
  /** The view to colour: this, or the nearest `<OpenFlowView>`. */
  view?: FlowView | null;
  /** Shown at first. Default nothing. */
  initial?: FloorHeatKind | null;
  strings?: Partial<FloorHeatBarStrings>;
  className?: string;
  style?: CSSProperties;
}

/** Buttons that colour the floor of the view by where people and vehicles went, with the legend. */
export function FloorHeatBar(props: FloorHeatBarProps): JSX.Element {
  const t = useStrings('FloorHeatBar', defaultFloorHeatBarStrings, props.strings);
  const view = useView(props.view as ViewLike | null | undefined) as unknown as FlowView | null;
  const [kind, setKind] = useState<FloorHeatKind | null>(props.initial ?? null);
  const [, drawn] = useState(0);
  const heat = useRef<FloorHeat | null>(null);
  const site = useRef(props.site);
  site.current = props.site;
  const read = () => (typeof site.current === 'function' ? site.current() : site.current);
  useEffect(() => {
    if (!view || !kind) return undefined;
    const h = (heat.current = floorHeat(view, read, kind));
    // A paused view gives no frame to read the legend at.
    drawn((n) => n + 1);
    return () => {
      heat.current = null;
      h.dispose();
    };
  }, [view, kind]);
  useFrameValue(view as ViewLike | null, () => heat.current?.top ?? 0, 250);
  const top = heat.current?.top ?? 0;
  const now = read();
  const can = FLOOR_HEAT_KINDS.filter((k) => (k === 'picks' ? now.pickAreas.length > 0 : k === 'waiting' ? !!now.floor?.vehicles : !!now.floor));
  return (
    <div role="group" aria-label={t.title} className={props.className} style={props.className ? props.style : { ...panel, display: 'inline-flex', alignItems: 'center', gap: 6, ...props.style }}>
      <b style={{ marginRight: 4 }}>{t.title}</b>
      {[null, ...can].map((k) => (
        <button key={k ?? 'off'} type="button" aria-pressed={kind === k} style={button(kind === k)} onClick={() => setKind(k)}>
          {k ? t.kinds[k] : t.off}
        </button>
      ))}
      {kind ? (
        <span style={{ ...muted, display: 'inline-flex', alignItems: 'center', gap: 6, marginLeft: 6 }}>
          {top ? (
            <>
              <span aria-hidden="true" style={{ width: 70, height: 10, borderRadius: 3, background: heatGradientCSS() }} />
              {t.most(kind, top)}
            </>
          ) : (
            t.none
          )}
        </span>
      ) : null}
    </div>
  );
}
