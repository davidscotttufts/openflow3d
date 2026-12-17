import type { CSSProperties, JSX } from 'react';
import { button, muted, panel, v } from '../../react/styles.js';
import { LATE_COLOR } from '../door-look.js';
import { type TruckState, truckStates } from '../site-state.js';
import type { TruckForecast } from '../truck-forecast.js';
import { type SiteProps, css, hourMinute, useSite, useStrings } from './common.js';

export interface TruckListsStrings {
  title: string;
  inbound: string;
  outbound: string;
  status: Record<TruckState['status'], string>;
  late: string;
  /** Said of a truck in both lists. */
  both: string;
  /** Its booked time and when it has to leave. */
  booked: (at: string, leaveBy: string | undefined) => string;
  left: (time: string) => string;
  unloaded: (n: number) => string;
  loaded: (n: number) => string;
  /** The chance that it leaves late, 0 to 1. */
  chance: (late: number) => string;
  empty: string;
}

export const defaultTruckListsStrings: TruckListsStrings = {
  title: 'Trucks',
  inbound: 'Inbound',
  outbound: 'Outbound',
  status: { due: 'Due', overdue: 'Overdue', waiting: 'Waiting for a door', 'at the door': 'At the door', left: 'Left', missing: 'Not coming' },
  late: 'Late',
  both: 'Same truck',
  booked: (at, by) => (by === undefined ? at : `${at} – ${by}`),
  left: (t) => `Left ${t}`,
  unloaded: (n) => `${n} unloaded`,
  loaded: (n) => `${n} loaded`,
  chance: (x) => `${Math.round(x * 100)}% chance of leaving late`,
  empty: 'No trucks booked',
};

export interface TruckListsProps extends SiteProps {
  /** From `forecastTrucks`: shows the chance that each truck still to leave is late. */
  forecast?: readonly Pick<TruckForecast, 'id' | 'at' | 'late'>[];
  /** Leave out trucks that left, or never came, more than so many seconds ago. Default: show all. */
  keep?: number;
  /** Called with the truck that is clicked. Without it the trucks aren't buttons. */
  onSelect?: (truck: TruckState) => void;
  formatTime?: (t: number) => string;
  strings?: Partial<TruckListsStrings>;
  className?: string;
  style?: CSSProperties;
}

/**
 * The booked trucks, those that bring loads on the left and those that take
 * them on the right, in order of their booked time. A truck that does both is
 * one row across the two, joined by a line: late in, late out.
 */
export function TruckLists(props: TruckListsProps): JSX.Element {
  const t = useStrings('TruckLists', defaultTruckListsStrings, props.strings);
  const { keep } = props;
  if (keep !== undefined && !(typeof keep === 'number' && keep >= 0)) throw new RangeError(`<TruckLists>: keep must be a number of seconds, 0 or more, got ${String(keep)}`);
  const trucks = useSite('TruckLists', props, (s) => {
    const now = s.doors[0]?.sim.time ?? 0;
    return truckStates(s).filter((x) => keep === undefined || now - (x.left ?? (x.status === 'missing' ? x.booked : now)) <= keep);
  });
  const clock = props.formatTime ?? hourMinute;
  const red = css(LATE_COLOR);
  const cell = (x: TruckState, way: 'inbound' | 'outbound') => {
    const n = way === 'inbound' ? x.unloaded : x.loaded;
    const gone = x.status === 'left' || x.status === 'missing';
    const chance = gone ? undefined : props.forecast?.find((f) => f.id === x.id && f.at === x.at)?.late?.share;
    return (
      <div style={{ padding: '6px 8px', borderRadius: 6, border: `1px solid ${x.late ? red : v.line}`, color: gone ? v.muted : undefined }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
          {props.onSelect ? (
            <button type="button" onClick={() => props.onSelect!(x)} style={{ ...button(), padding: '0 6px', fontWeight: 600 }}>
              {x.id}
            </button>
          ) : (
            <b>{x.id}</b>
          )}
          <span>{t.booked(clock(x.booked), x.leaveBy === undefined ? undefined : clock(x.leaveBy))}</span>
        </div>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
          <span>
            {x.left !== undefined ? t.left(clock(x.left)) : t.status[x.status]}
            {x.door !== undefined && x.status !== 'missing' ? ` (${x.door})` : ''}
          </span>
          {x.late ? <b style={{ color: red }}>⚠ {t.late}</b> : null}
        </div>
        {n ? <div style={muted}>{(way === 'inbound' ? t.unloaded : t.loaded)(n)}</div> : null}
        {chance !== undefined ? <div style={muted}>{t.chance(chance)}</div> : null}
      </div>
    );
  };
  const head: CSSProperties = { textAlign: 'left', padding: '0 0 6px', fontWeight: 600 };
  return (
    <section aria-label={t.title} className={props.className} style={props.className ? props.style : { ...panel, ...props.style }}>
      {trucks.length ? (
        <table style={{ borderCollapse: 'separate', borderSpacing: '0 6px', width: '100%', tableLayout: 'fixed', fontVariantNumeric: 'tabular-nums' }}>
          <thead>
            <tr>
              <th scope="col" style={{ ...head, width: '47%' }}>
                {t.inbound}
              </th>
              <td style={{ width: '6%' }} />
              <th scope="col" style={head}>
                {t.outbound}
              </th>
            </tr>
          </thead>
          <tbody>
            {trucks.map((x) => (
              <tr key={`${x.at} ${x.id}`} data-truck={x.id} data-late={x.late || undefined}>
                <td style={{ padding: 0 }}>{x.direction !== 'outbound' ? cell(x, 'inbound') : null}</td>
                <td style={{ padding: 0 }}>{x.direction === 'both' ? <div role="img" aria-label={x.late ? `${t.both}, ${t.late}` : t.both} title={t.both} style={{ borderTop: `3px solid ${x.late ? red : v.muted}` }} /> : null}</td>
                <td style={{ padding: 0 }}>{x.direction !== 'inbound' ? cell(x, 'outbound') : null}</td>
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
