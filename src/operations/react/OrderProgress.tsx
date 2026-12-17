import type { CSSProperties, JSX } from 'react';
import { muted, panel, v } from '../../react/styles.js';
import { LATE_COLOR } from '../door-look.js';
import { ORDER_STAGES, type OrderStage, orderProgress } from '../order-progress.js';
import { type SiteProps, css, hourMinute, useSite, useStrings } from './common.js';

export interface OrderProgressStrings {
  title: string;
  /** Header of the first column, for each way to group. */
  by: Record<'service' | 'wave' | 'truck', string>;
  stages: Record<OrderStage, string>;
  total: string;
  late: string;
  wave: (time: string) => string;
  empty: string;
}

export const defaultOrderProgressStrings: OrderProgressStrings = {
  title: 'Orders',
  by: { service: 'Service', wave: 'Wave', truck: 'Truck' },
  stages: { planned: 'Planned', released: 'Being picked', picked: 'Picked', staged: 'At the door', loaded: 'On the truck', shipped: 'Shipped' },
  total: 'Total',
  late: 'Late',
  wave: (t) => `Released ${t}`,
  empty: 'No orders yet',
};

export interface OrderProgressChartProps extends SiteProps {
  /** One row for each service level (default), wave or truck. */
  by?: 'service' | 'wave' | 'truck';
  formatTime?: (t: number) => string;
  strings?: Partial<OrderProgressStrings>;
  className?: string;
  style?: CSSProperties;
}

/** From light to dark: the further, the darker. */
const SHADES: Record<OrderStage, string> = { planned: '#dfe3e8', released: '#b7d3f6', picked: '#86b6ef', staged: '#5598e7', loaded: '#2a78d6', shipped: '#184f95' };

/** How far the orders are: a bar for each service level, wave or truck, darker the further they got, with the numbers beside it. */
export function OrderProgressChart(props: OrderProgressChartProps): JSX.Element {
  const t = useStrings('OrderProgressChart', defaultOrderProgressStrings, props.strings);
  const by = props.by ?? 'service';
  const rows = useSite('OrderProgressChart', props, (s) => orderProgress(s, by));
  const clock = props.formatTime ?? hourMinute;
  const num: CSSProperties = { textAlign: 'right', padding: '4px 6px', whiteSpace: 'nowrap' };
  const several = new Set(rows.map((r) => r.plan)).size > 1;
  return (
    <section aria-label={t.title} className={props.className} style={props.className ? props.style : { ...panel, overflowX: 'auto', ...props.style }}>
      <h3 style={{ margin: '0 0 6px', fontSize: 14 }}>{t.title}</h3>
      {rows.length ? (
        <table style={{ borderCollapse: 'collapse', width: '100%', fontVariantNumeric: 'tabular-nums' }}>
          <thead>
            <tr style={muted}>
              <th scope="col" style={{ ...num, textAlign: 'left', paddingLeft: 0, fontWeight: 600 }}>
                {t.by[by]}
              </th>
              <td style={{ width: '40%' }} />
              {ORDER_STAGES.map((k) => (
                <th key={k} scope="col" style={{ ...num, fontWeight: 600 }}>
                  <span aria-hidden="true" style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 2, background: SHADES[k], marginRight: 4 }} />
                  {t.stages[k]}
                </th>
              ))}
              <th scope="col" style={{ ...num, fontWeight: 600 }}>
                {t.total}
              </th>
              <th scope="col" style={{ ...num, fontWeight: 600 }}>
                {t.late}
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={`${r.plan} ${r.group}`} style={{ borderTop: `1px solid ${v.line}` }}>
                <th scope="row" style={{ ...num, textAlign: 'left', paddingLeft: 0 }}>
                  {several ? `${r.plan}: ` : ''}
                  {typeof r.group === 'number' ? t.wave(clock(r.group)) : r.group}
                </th>
                <td>
                  <span aria-hidden="true" style={{ display: 'flex', gap: 2, height: 14, minWidth: 160 }}>
                    {[...ORDER_STAGES].reverse().map((k) => (r.now[k] ? <span key={k} style={{ flex: r.now[k], background: SHADES[k], borderRadius: 2 }} /> : null))}
                  </span>
                </td>
                {ORDER_STAGES.map((k) => (
                  <td key={k} style={{ ...num, ...(r.now[k] ? {} : muted) }}>
                    {r.now[k]}
                  </td>
                ))}
                <td style={{ ...num, fontWeight: 600 }}>{r.total}</td>
                <td style={{ ...num, ...(r.late ? { color: css(LATE_COLOR), fontWeight: 600 } : muted) }}>{r.late ? `⚠ ${r.late}` : 0}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p style={{ ...muted, margin: 0 }}>{t.empty}</p>
      )}
    </section>
  );
}
