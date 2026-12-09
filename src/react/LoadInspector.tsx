import type { JSX } from 'react';
import { type Strings, defaultStrings } from '../three/strings.js';
import type { CSSProperties, ReactNode } from 'react';
import type { Load } from '../core/load.js';
import type { Simulation } from '../core/simulation.js';
import { formatDuration } from '../three/view.js';
import { type ViewLike, formatClock, useFrameValue, useView } from './context.js';
import { button, muted, panel } from './styles.js';

export interface LoadInspectorProps {
  view?: ViewLike | null;
  /** History entries to show, most recent last. Default 8. */
  historyLength?: number;
  /** Extra rows for application data (SKU, order, ...). Default: every `load.data` field. */
  fields?: (load: Load, sim: Simulation) => [string, ReactNode][];
  /** Shown when nothing is selected; null hides the card. Default null. */
  empty?: ReactNode;
  className?: string;
  style?: CSSProperties;
}

/** What the selected load is, where it is, where it's going and where it has been. */
export function LoadInspector(props: LoadInspectorProps): JSX.Element | null {
  const view = useView(props.view);
  const snap = useFrameValue(
    view,
    (v) => {
      const l = v.selected;
      return l ? `${l.id}|${l.holder?.id ?? ''}|${l.dest ?? ''}|${l.history.length}|${Math.floor(v.time)}` : '';
    },
    200,
  );
  if (!view) return null;
  const load = view.selected;
  const style = props.className ? props.style : { ...panel, width: 280, ...props.style };
  if (!load || !snap) {
    return props.empty ? (
      <div className={props.className} style={style}>
        {props.empty}
      </div>
    ) : null;
  }
  const sim = view.sim;
  const t = (view as { strings?: Strings }).strings ?? defaultStrings;
  const fields = props.fields ? props.fields(load, sim) : Object.entries(load.data).map(([k, val]) => [k, String(val)] as [string, ReactNode]);
  const history = load.history.slice(-(props.historyLength ?? 8));
  return (
    <section className={props.className} style={style} aria-label={`${load.kind} ${load.id}`}>
      <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8 }}>
        <h3 style={{ margin: 0, fontSize: 14 }}>
          {load.kind} #{load.id}
        </h3>
        <button type="button" style={{ ...button(), padding: '1px 8px' }} onClick={() => view.select(null)} aria-label={t.clearSelection}>
          ×
        </button>
      </header>
      <dl style={{ display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '2px 12px', margin: '6px 0' }}>
        <dt style={muted}>{t.inspectorAt}</dt>
        <dd style={{ margin: 0, fontWeight: 600 }}>{load.holder?.id ?? '—'}</dd>
        <dt style={muted}>{t.inspectorGoingTo}</dt>
        <dd style={{ margin: 0 }}>{load.dest ?? '—'}</dd>
        <dt style={muted}>{t.inspectorInSystem}</dt>
        <dd style={{ margin: 0 }}>{formatDuration(sim.time - load.createdAt, t)}</dd>
        {fields.map(([k, val]) => [
          <dt key={`k-${k}`} style={muted}>
            {k}
          </dt>,
          <dd key={`v-${k}`} style={{ margin: 0 }}>
            {val}
          </dd>,
        ])}
      </dl>
      <ol style={{ margin: 0, padding: 0, listStyle: 'none', ...muted }}>
        {history.map((h, i) => (
          <li key={`${h.t}-${i}`}>
            <time style={{ fontFamily: 'ui-monospace, Menlo, monospace', color: 'var(--of3d-ink, #11161c)', marginRight: 6 }}>{formatClock(h.t)}</time>
            {h.event} · {h.at}
          </li>
        ))}
      </ol>
    </section>
  );
}
