import type { CSSProperties, JSX, ReactNode } from 'react';
import type { ViewLike } from '../../react/context.js';
import type { FlowView } from '../../three/view.js';
import { muted, panel, v } from '../../react/styles.js';
import { describeChange } from '../change-text.js';
import type { Chance } from '../chance.js';
import type { DelayImpact as Impact } from '../delay-impact.js';
import { LATE_COLOR } from '../door-look.js';
import { DoorBoard } from './DoorBoard.js';
import { type Site, css, hourMinute, useStrings } from './common.js';

export interface DelayImpactStrings {
  /** The heading, with the late truck's name. */
  title: (truck: string) => string;
  asItIs: string;
  delayed: (truck: string) => string;
  doors: string;
  door: string;
  /** Minutes a truck stood at the door. */
  busy: string;
  difference: string;
  /** Runs the late truck was at this door. */
  there: (truck: string) => string;
  waited: string;
  truck: string;
  /** Runs it waited for a door a minute or more. */
  runs: string;
  meanWait: string;
  onlyWithDelay: (runs: number) => string;
  schedule: string;
  leaveBy: string;
  leaves: string;
  late: string;
  /** A truck the delay makes late. */
  pushed: string;
  /** The late truck itself, in the schedule. */
  itself: string;
  work: string;
  /** Mean seconds a task waited for a crew or fleet. */
  waitFor: (team: string) => string;
  orders: string;
  order: string;
  lines: string;
  shipBy: string;
  lateRuns: string;
  missedRuns: string;
  goesOn: string;
  noTruck: string;
  ordersLate: (before: number, after: number) => string;
  fix: string;
  /** A change that brings the others back, and how many other trucks are late a run as it is, with the delay and with the change. */
  fixLine: (change: string, before: number, delayed: number, after: number) => string;
  noFix: (tried: number) => string;
  /** "and 4 more". */
  more: (n: number) => string;
  /** A change in minutes, signed. */
  shift: (seconds: number) => string;
  /** A chance, 0 to 1. */
  chance: (c: number) => string;
}

const signed = (s: number) => `${s >= 0 ? '+' : '−'}${Math.round(Math.abs(s) / 60)} min`;
const one = (x: number) => String(Math.round(x * 10) / 10);

export const defaultDelayImpactStrings: DelayImpactStrings = {
  title: (t) => `If ${t} is late`,
  asItIs: 'As it is',
  delayed: (t) => `With ${t} late`,
  doors: 'Doors',
  door: 'Door',
  busy: 'Truck at it (min)',
  difference: 'Difference',
  there: (t) => `${t} there (runs)`,
  waited: 'Waited for a door',
  truck: 'Truck',
  runs: 'Runs',
  meanWait: 'Mean wait (min)',
  onlyWithDelay: (n) => `only with the delay in ${n}`,
  schedule: 'Next loading schedule',
  leaveBy: 'Leave by',
  leaves: 'Leaves',
  late: 'Late',
  pushed: 'Made late',
  itself: 'late',
  work: 'Work waits',
  waitFor: (team) => `for ${team} (s a task)`,
  orders: 'Orders that slip',
  order: 'Order',
  lines: 'Lines',
  shipBy: 'Ship by',
  lateRuns: 'Late (runs)',
  missedRuns: 'Not on it (runs)',
  goesOn: 'Goes on',
  noTruck: 'no truck',
  ordersLate: (b, a) => `Orders late a run: ${one(b)} → ${one(a)}`,
  fix: 'Smallest fix tried',
  fixLine: (c, b, d, a) => `${c}: other trucks late a run ${one(b)} as it is, ${one(d)} with the delay, ${one(a)} with this`,
  noFix: (n) => `None of the ${n} changes tried brings the rest of the schedule back.`,
  more: (n) => `and ${n} more`,
  shift: signed,
  chance: (c) => `${Math.round(c * 100)}%`,
};

/** One side of the comparison live: a site and the view it follows. */
export interface DelaySide {
  site: Site;
  /** The view it follows: a `FlowView`, or the view of an `<OpenFlowView>`. */
  view?: ViewLike | FlowView | null;
}

export interface DelayImpactProps {
  /** What `delayImpact` gave. */
  impact: Impact;
  /** The door boards as it is and with the delay, live: give both, each with its own view (`delayTimelines`). */
  before?: DelaySide;
  after?: DelaySide;
  /** Most rows of each list. Default 12. */
  top?: number;
  /** Called with a truck's id when its name is clicked. Without it the names aren't buttons. */
  onSelect?: (truck: string) => void;
  formatTime?: (t: number) => string;
  strings?: Partial<DelayImpactStrings>;
  className?: string;
  style?: CSSProperties;
}

const cell: CSSProperties = { padding: '2px 6px', textAlign: 'right', whiteSpace: 'nowrap' };
const head: CSSProperties = { ...cell, fontWeight: 600, borderBottom: `1px solid ${v.line}` };
const first: CSSProperties = { ...cell, textAlign: 'left' };

function Table(props: { label: string; head: ReactNode[]; rows: { key: string; cells: ReactNode[]; style?: CSSProperties }[]; more?: string }): JSX.Element {
  return (
    <>
      <table aria-label={props.label} style={{ borderCollapse: 'collapse', fontVariantNumeric: 'tabular-nums', width: '100%' }}>
        <thead>
          <tr>
            {props.head.map((h, i) => (
              <th key={i} scope="col" style={i ? head : { ...head, textAlign: 'left' }}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {props.rows.map((r) => (
            <tr key={r.key} style={r.style}>
              {r.cells.map((c, i) =>
                i ? (
                  <td key={i} style={cell}>
                    {c}
                  </td>
                ) : (
                  <th key={i} scope="row" style={{ ...first, fontWeight: 'normal' }}>
                    {c}
                  </th>
                ),
              )}
            </tr>
          ))}
        </tbody>
      </table>
      {props.more ? <p style={{ ...muted, margin: '2px 0 0' }}>{props.more}</p> : null}
    </>
  );
}

/**
 * What a late truck does to the day, from `delayImpact`: a few lines in plain
 * words, each door as it is and with the delay, the trucks that waited for a
 * door, the departure schedule with what moved, the work that waits longer,
 * the orders that slip and the smallest fix tried. With `before` and `after`
 * it shows the two door boards side by side, each following its own view.
 */
export function DelayImpact(props: DelayImpactProps): JSX.Element {
  const t = useStrings('DelayImpact', defaultDelayImpactStrings, props.strings);
  const r = props.impact;
  if (!r || typeof r !== 'object' || !Array.isArray(r.departures) || !r.delayed) throw new TypeError('<DelayImpact>: impact must be what delayImpact gives');
  if (!props.before !== !props.after) throw new TypeError('<DelayImpact>: give before and after together, or neither');
  const clock = props.formatTime ?? hourMinute;
  const top = props.top ?? 12;
  const n = r.seeds.length;
  const name = (id: string) =>
    props.onSelect ? (
      <button type="button" onClick={() => props.onSelect!(id)} style={{ font: 'inherit', color: v.accent, background: 'none', border: 0, padding: 0, cursor: 'pointer', textDecoration: 'underline' }}>
        {id}
      </button>
    ) : (
      id
    );
  const rows = <T,>(list: readonly T[]) => list.slice(0, top);
  const more = (list: readonly unknown[]) => (list.length > top ? t.more(list.length - top) : undefined);
  const chances = (c: { before: Chance; after: Chance }) => `${t.chance(c.before.share)} → ${t.chance(c.after.share)}`;
  const lateStyle: CSSProperties = { color: css(LATE_COLOR), fontWeight: 600 };
  const section = (title: string, body: ReactNode) => (
    <section aria-label={title} style={{ marginTop: 12 }}>
      <h4 style={{ margin: '0 0 4px', fontSize: 13 }}>{title}</h4>
      {body}
    </section>
  );
  const d = r.delayed;
  const pushed = new Set(r.pushed);

  return (
    <section aria-label={t.title(r.truck)} className={props.className} style={props.className ? props.style : { ...panel, ...props.style }}>
      <h3 style={{ margin: '0 0 6px', fontSize: 14 }}>{t.title(r.truck)}</h3>
      <ul aria-label="summary" style={{ margin: 0, paddingLeft: 18 }}>
        {r.summary.map((s) => (
          <li key={s}>{s}</li>
        ))}
      </ul>

      {props.before && props.after ? (
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginTop: 12 }}>
          <DoorBoard site={props.before.site} view={props.before.view as ViewLike | null | undefined} formatTime={clock} strings={{ title: t.asItIs }} />
          <DoorBoard site={props.after.site} view={props.after.view as ViewLike | null | undefined} formatTime={clock} strings={{ title: t.delayed(r.truck) }} />
        </div>
      ) : null}

      {section(
        t.doors,
        <Table
          label={t.doors}
          head={[t.door, t.asItIs, t.delayed(r.truck), t.difference, t.there(r.truck)]}
          rows={r.doors.map((x) => ({
            key: x.door,
            cells: [x.door, String(Math.round(x.busy.base.mean / 60)), String(Math.round(x.busy.variant.mean / 60)), `${t.shift(x.busy.diff.mean)}${x.busy.significant ? ' *' : ''}`, `${x.delayed.before} → ${x.delayed.after} / ${n}`],
          }))}
        />,
      )}

      {r.waited.length
        ? section(
            t.waited,
            <Table
              label={t.waited}
              head={[t.truck, t.door, t.runs, t.meanWait, '']}
              rows={rows(r.waited).map((w) => ({
                key: w.truck,
                cells: [name(w.truck), w.door ?? '–', `${w.before.runs} → ${w.after.runs}`, `${Math.round(w.before.mean / 60)} → ${Math.round(w.after.mean / 60)}`, w.new ? <span style={lateStyle}>{t.onlyWithDelay(w.new)}</span> : ''],
              }))}
              more={more(r.waited)}
            />,
          )
        : null}

      {section(
        t.schedule,
        <Table
          label={t.schedule}
          head={[t.truck, t.leaveBy, t.asItIs, t.delayed(r.truck), t.difference, t.late]}
          rows={[
            {
              key: `${d.at}/${d.truck}`,
              style: { background: 'rgba(0,0,0,0.04)' },
              cells: [<>{name(d.truck)} <span style={muted}>({t.itself})</span></>, d.leaveBy === undefined ? '–' : clock(d.leaveBy), clock(d.left.before.mean), clock(d.left.after.mean), t.shift(d.left.diff.mean), chances(d.late)],
            },
            ...rows(r.departures).map((x) => ({
              key: `${x.at}/${x.truck}`,
              cells: [
                <>
                  {name(x.truck)}
                  {pushed.has(x.truck) ? <span style={{ ...lateStyle, marginLeft: 6 }}>⚠ {t.pushed}</span> : null}
                </>,
                x.leaveBy === undefined ? '–' : clock(x.leaveBy),
                clock(x.left.before.mean),
                clock(x.left.after.mean),
                <span style={Math.abs(x.left.diff.mean) >= 60 ? { fontWeight: 600 } : muted}>{t.shift(x.left.diff.mean)}</span>,
                <span style={x.late.after.share > x.late.before.share ? lateStyle : undefined}>{chances(x.late)}</span>,
              ],
            })),
          ]}
          more={more(r.departures)}
        />,
      )}

      {r.teams.length
        ? section(
            t.work,
            <Table
              label={t.work}
              head={['', t.asItIs, t.delayed(r.truck), t.difference]}
              rows={r.teams.map((x) => ({ key: x.team, cells: [t.waitFor(x.team), String(Math.round(x.wait.base.mean)), String(Math.round(x.wait.variant.mean)), `${x.wait.diff.mean >= 0 ? '+' : '−'}${Math.round(Math.abs(x.wait.diff.mean))}${x.wait.significant ? ' *' : ''}`] }))}
            />,
          )
        : null}

      {r.orders
        ? section(
            t.orders,
            <>
              <p style={{ margin: '0 0 4px' }}>{t.ordersLate(r.orders.late.base.mean, r.orders.late.variant.mean)}</p>
              {r.orders.slipped.length ? (
                <Table
                  label={t.orders}
                  head={[t.order, t.lines, t.truck, t.shipBy, t.lateRuns, t.missedRuns, t.goesOn]}
                  rows={rows(r.orders.slipped).map((o) => ({
                    key: o.order,
                    cells: [o.order, String(o.lines), name(o.promised), clock(o.shipBy), `${o.late.before} → ${o.late.after}`, `${o.missed.before} → ${o.missed.after}`, o.truck === undefined ? t.noTruck : name(o.truck)],
                  }))}
                  more={more(r.orders.slipped)}
                />
              ) : null}
            </>,
          )
        : null}

      {r.fixes.length || r.tried.length
        ? section(
            t.fix,
            r.fix ? <p style={{ margin: 0 }}>{t.fixLine(describeChange(r.fix.change), r.fix.othersLate.before, r.fix.othersLate.delayed, r.fix.othersLate.after)}</p> : <p style={{ margin: 0 }}>{t.noFix(r.tried.length)}</p>,
          )
        : null}
    </section>
  );
}
