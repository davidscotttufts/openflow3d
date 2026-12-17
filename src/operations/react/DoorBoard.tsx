import type { CSSProperties, JSX } from 'react';
import { button, muted, panel, v } from '../../react/styles.js';
import { DOOR_COLORS, DOOR_STATUS, LATE_COLOR } from '../door-look.js';
import { type DoorState, type DoorStatus, doorStates } from '../site-state.js';
import { type SiteProps, css, hourMinute, useSite, useStrings } from './common.js';

export interface DoorBoardStrings {
  title: string;
  status: Record<DoorStatus, string>;
  late: string;
  /** Loads done, of so many. */
  loads: (done: number, total: number) => string;
  /** When it has to leave, as a clock time. */
  leaveBy: (time: string) => string;
  /** When the work is done at the soonest. */
  ready: (time: string) => string;
  /** The next truck, and when it is booked (or since when it waits). */
  next: (truck: string, time: string) => string;
  waiting: (truck: string, time: string) => string;
}

export const defaultDoorBoardStrings: DoorBoardStrings = {
  title: 'Doors',
  status: DOOR_STATUS,
  late: 'Late',
  loads: (done, total) => `${done} of ${total} loads`,
  leaveBy: (t) => `Leaves by ${t}`,
  ready: (t) => `Ready ${t} at the soonest`,
  next: (truck, t) => `Next: ${truck}, ${t}`,
  waiting: (truck, t) => `${truck} waits since ${t}`,
};

export interface DoorBoardProps extends SiteProps {
  /** Seconds before its next truck that a door counts as booked. Default 3600. */
  ahead?: number;
  /** Called with the door whose card is clicked. Without it the cards aren't buttons. */
  onSelect?: (door: DoorState) => void;
  /** Format a time. Default 13:05. */
  formatTime?: (t: number) => string;
  strings?: Partial<DoorBoardStrings>;
  className?: string;
  style?: CSSProperties;
}

const ICON: Record<DoorStatus, string> = { free: '○', booked: '◷', arriving: '←', unloading: '▼', loading: '▲', ready: '✓', blocked: '■', leaving: '→', closed: '✕', down: '!' };

/** A card for every dock door: what it does now, with which truck, how far it is, and what comes next. */
export function DoorBoard(props: DoorBoardProps): JSX.Element {
  const t = useStrings('DoorBoard', defaultDoorBoardStrings, props.strings);
  const doors = useSite('DoorBoard', props, (s) => doorStates(s, { ahead: props.ahead }));
  const clock = props.formatTime ?? hourMinute;
  const card = (d: DoorState) => {
    const color = css(DOOR_COLORS[d.status]);
    const { done, total } = d;
    const body = (
      <>
        <span style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
          <b>{d.id}</b>
          {d.late ? <b style={{ color: css(LATE_COLOR) }}>⚠ {t.late}</b> : null}
        </span>
        <span>
          <span aria-hidden="true" style={{ color, display: 'inline-block', width: 16 }}>
            {ICON[d.status]}
          </span>
          {t.status[d.status]}
          {d.truck !== undefined ? ` · ${d.truck}` : d.reason !== undefined ? ` · ${d.reason}` : ''}
        </span>
        {total ? (
          <span>
            <span aria-hidden="true" style={{ display: 'block', height: 6, borderRadius: 3, background: v.line, overflow: 'hidden', margin: '2px 0' }}>
              <span style={{ display: 'block', height: '100%', width: `${(100 * done!) / total}%`, background: color }} />
            </span>
            {t.loads(done!, total)}
          </span>
        ) : null}
        {d.leaveBy !== undefined ? <span>{t.leaveBy(clock(d.leaveBy))}</span> : null}
        {d.ready !== undefined && d.status !== 'ready' ? <span style={muted}>{t.ready(clock(d.ready))}</span> : null}
        {d.next ? <span style={muted}>{(d.next.waiting ? t.waiting : t.next)(d.next.truck, clock(d.next.at))}</span> : null}
      </>
    );
    const style: CSSProperties = { display: 'grid', gap: 2, alignContent: 'start', width: '100%', height: '100%', boxSizing: 'border-box', padding: '8px 10px', borderRadius: 6, border: `1px solid ${v.line}`, borderTop: `4px solid ${color}`, fontVariantNumeric: 'tabular-nums' };
    return (
      <li key={d.id} data-status={d.status}>
        {props.onSelect ? (
          <button type="button" onClick={() => props.onSelect!(d)} style={{ ...button(), ...style, textAlign: 'left' }}>
            {body}
          </button>
        ) : (
          <div style={style}>{body}</div>
        )}
      </li>
    );
  };
  return (
    <section aria-label={t.title} className={props.className} style={props.className ? props.style : { ...panel, ...props.style }}>
      <h3 style={{ margin: '0 0 8px', fontSize: 14 }}>{t.title}</h3>
      <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 8, gridTemplateColumns: 'repeat(auto-fill, minmax(190px, 1fr))' }}>{doors.map(card)}</ul>
    </section>
  );
}
