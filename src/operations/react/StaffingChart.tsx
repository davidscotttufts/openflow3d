import { type CSSProperties, type JSX, type KeyboardEvent, type PointerEvent, useEffect, useId, useMemo, useRef, useState } from 'react';
import { button, muted, panel, pixels, shown, v } from '../../react/styles.js';
import type { ScenarioSpec } from '../../scenario/spec.js';
import { type StaffMember, type StaffingResult, staffing } from '../staffing.js';
import type { Change } from '../try-changes.js';
import type { WorkTeam } from '../work-by-hour.js';
import { hourMinute, useStrings } from './common.js';

export interface StaffingChartStrings {
  title: string;
  /** Put all hours back. */
  reset: string;
  needed: string;
  possible: string;
  /** Possible before the changes. */
  before: string;
  /** Of the work chart of a crew: hours of work in each hour. */
  hours: string;
  away: string;
  working: string;
  failed: (why: string) => string;
  /** Table of results. */
  figure: string;
  asIs: string;
  changed: string;
  difference: string;
  /** For a difference whose interval has no 0 in it. */
  clear: string;
  /** For a figure that is the same in every pair of runs. */
  same: string;
  noChanges: string;
  /** A person's bar, for who can't see it. */
  bar: (person: string, from: string, to: string) => string;
  keyboardHelp: string;
}

export const defaultStaffingChartStrings: StaffingChartStrings = {
  title: 'Staffing',
  reset: 'Put back',
  needed: 'Work needed',
  possible: 'Possible',
  before: 'Possible before',
  hours: 'hours of work',
  away: 'Away',
  working: 'Trying it out…',
  failed: (why) => `It couldn't be tried: ${why}`,
  figure: 'Figure',
  asIs: 'As it is',
  changed: 'Changed',
  difference: 'Difference',
  clear: 'more than chance',
  same: 'none',
  noChanges: 'Drag someone\'s hours, or their ends, to see what that would do.',
  bar: (person, from, to) => `${person}, ${from} to ${to}`,
  keyboardHelp: 'Left and right arrow keys move the hours; with Shift they move the end, with Alt the start.',
};

export interface StaffingChartProps {
  scenario: unknown;
  operations: unknown;
  /**
   * Work out what the changes do, such as `staffingInWorker(...).compare`.
   * Undefined in place of a result means that a newer one is on its way.
   * Without it the hours can be dragged and nothing is worked out.
   */
  compare?: (scenario: unknown, operations: unknown, changes: readonly Change[]) => Promise<StaffingResult | undefined>;
  /** Called after each drag with all changes so far, for `applyChanges` or `tryChanges`. */
  onChanges?: (changes: Change[]) => void;
  /** Seconds the ends of shifts snap to. Default 900, a quarter of an hour. */
  snap?: number;
  /** Pixels. Default 720. */
  width?: number;
  formatTime?: (t: number) => string;
  strings?: Partial<StaffingChartStrings>;
  className?: string;
  style?: CSSProperties;
}

const DAY = 86_400;
const ROW = 22;
const LEFT = 130;
const BAR = '#5598e7';
const MOVED = '#184f95';
const NEEDED = '#d9600f';

type Part = 'all' | 'from' | 'to';
type Shift = [number, number];

/**
 * A shift moved or stretched by so many seconds. At least one step long, and it
 * doesn't run into the next one. The chart shows the day up to `end`: a shift
 * that goes on after it is shortened from there.
 */
function changed(shifts: readonly Shift[], k: number, part: Part, by: number, snap: number, end: number): Shift[] {
  const others = shifts.filter((_, i) => i !== k);
  const [a, last] = shifts[k]!;
  const b = last > a && last > end && by && (part === 'to' ? by < 0 : part === 'all' && a === 0 && last === DAY) ? end : last;
  const length = b > a ? b - a : b + DAY - a;
  const wraps = b <= a;
  let [from, to] = [a, a + length];
  if (part !== 'to') from += by;
  if (part !== 'from') to += by;
  if (part === 'from') from = Math.min(from, to - snap);
  if (part === 'to') to = Math.max(to, from + snap);
  if (!wraps) {
    // One within the day stays in it.
    if (part === 'all') {
      const back = from < 0 ? -from : to > DAY ? DAY - to : 0;
      [from, to] = [from + back, to + back];
    } else [from, to] = [Math.max(0, from), Math.min(DAY, to)];
  } else if (to - from > DAY) return [...shifts];
  const day = (t: number) => ((t % DAY) + DAY) % DAY;
  const next: Shift = wraps ? [day(from), day(to)] : [from, to];
  if (next[0] === next[1]) return [...shifts];
  const spans = ([x, y]: Shift) => (y > x ? [[x, y]] : [[x, DAY], [0, y]]) as Shift[];
  if (others.some((o) => spans(o).some(([p, q]) => spans(next).some(([r, s]) => p < s && r < q)))) return [...shifts];
  return shifts.map((s, i) => (i === k ? next : s));
}

/** Who works when, crew by crew, as bars that can be dragged, with the work that needs them above and what a change would do below. */
export function StaffingChart(props: StaffingChartProps): JSX.Element {
  const { scenario, operations, compare } = props;
  const t = useStrings('StaffingChart', defaultStaffingChartStrings, props.strings);
  const snap = props.snap ?? 900;
  if (!(typeof snap === 'number' && snap >= 60 && snap <= 7200)) throw new RangeError(`<StaffingChart>: snap must be from 60 to 7200 seconds, got ${shown(snap)}`);
  const w = pixels('<StaffingChart>', 'width', props.width, 720);
  const clock = props.formatTime ?? hourMinute;
  const [own, setOwn] = useState<Readonly<Record<string, Shift[]>>>({});
  const [drag, setDrag] = useState<{ id: string; k: number; part: Part; x: number; shifts: Shift[] } | null>(null);
  const [result, setResult] = useState<StaffingResult | null>(null);
  const [state, setState] = useState<'idle' | 'working' | { failed: string }>('idle');
  const help = useId();
  const run = useRef(0);
  const told = useRef(props.onChanges);
  told.current = props.onChanges;
  const changes = useMemo(() => Object.entries(own).map(([hours, shifts]): Change => ({ hours, shifts })), [own]);
  const crews = useMemo(() => staffing(scenario, operations), [scenario, operations]);
  const last = useRef(changes);

  useEffect(() => {
    // Not on mount, also where StrictMode runs this twice.
    if (last.current === changes) return;
    last.current = changes;
    told.current?.(changes);
  }, [changes]);
  useEffect(() => {
    if (!compare) return undefined;
    const id = ++run.current;
    setState('working');
    compare(scenario, operations, changes).then(
      (r) => {
        if (id !== run.current || !r) return;
        setResult(r);
        setState('idle');
      },
      (e: unknown) => {
        if (id !== run.current) return;
        // The last figures are of other changes.
        setResult(null);
        setState({ failed: e instanceof Error ? e.message : String(e) });
      },
    );
    return () => {
      run.current++;
    };
  }, [compare, scenario, operations, changes]);

  const end = Math.min(DAY, (scenario as ScenarioSpec).duration ?? 3600);
  const sx = (x: number) => LEFT + (Math.min(x, end) / end) * (w - LEFT - 8);
  const was = (p: StaffMember) => JSON.stringify(p.shifts);
  const put = (p: StaffMember, shifts: Shift[]) =>
    setOwn((o) => {
      if (JSON.stringify(o[p.id] ?? p.shifts) === JSON.stringify(shifts)) return o;
      const { [p.id]: _, ...rest } = o;
      // Dragged back to where they were: no change.
      return was(p) === JSON.stringify(shifts) ? rest : { ...rest, [p.id]: shifts };
    });
  const shiftsOf = (p: StaffMember): Shift[] => (drag?.id === p.id ? drag.shifts : (own[p.id] ?? p.shifts));

  const every = [900, 1800, 3600, 7200, 10_800, 14_400].find((s) => (s / end) * (w - LEFT) >= 48) ?? 21_600;
  const ticks = Array.from({ length: Math.floor(end / every) + 1 }, (_, i) => i * every);

  const bars = (p: StaffMember, y: number) => {
    const now = shiftsOf(p);
    return now.map(([a, b], k) => {
      const pieces = b > a ? [[a, b]] : [[a, DAY], [0, b]];
      const down = (part: Part) => (e: PointerEvent<SVGElement>) => {
        e.preventDefault();
        (e.currentTarget.closest('g') as SVGGElement | null)?.focus?.();
        e.currentTarget.setPointerCapture?.(e.pointerId);
        setDrag({ id: p.id, k, part, x: e.clientX, shifts: now });
      };
      const from = own[p.id] ?? p.shifts;
      const move = (e: PointerEvent<SVGElement>) => {
        if (drag?.id !== p.id || drag.k !== k) return;
        const by = Math.round((((e.clientX - drag.x) / (w - LEFT - 8)) * end) / snap) * snap;
        setDrag({ ...drag, shifts: changed(from, k, drag.part, by, snap, end) });
      };
      const up = () => {
        if (drag?.id !== p.id) return;
        put(p, drag.shifts);
        setDrag(null);
      };
      const key = (e: KeyboardEvent) => {
        const by = e.key === 'ArrowRight' ? snap : e.key === 'ArrowLeft' ? -snap : 0;
        if (!by) return;
        e.preventDefault();
        put(p, changed(from, k, e.shiftKey ? 'to' : e.altKey ? 'from' : 'all', by, snap, end));
      };
      const on = { onPointerMove: move, onPointerUp: up, onPointerCancel: () => setDrag(null) };
      return (
        <g key={k} role="button" tabIndex={0} aria-label={t.bar(p.id, clock(a), clock(b))} aria-describedby={help} onKeyDown={key} data-person={p.id}>
          <title>{t.bar(p.id, clock(a), clock(b))}</title>
          {pieces.map(([f, to], i) => {
            if (f! >= end || to! <= f!) return null;
            const [x0, x1] = [sx(f!), sx(to!)];
            return (
              <g key={i}>
                <rect x={x0} y={y + 4} width={Math.max(2, x1 - x0)} height={ROW - 8} rx={4} fill={own[p.id] || drag?.id === p.id ? MOVED : BAR} style={{ cursor: 'grab', touchAction: 'none' }} onPointerDown={down('all')} {...on} />
                {f === a ? <rect data-end="from" x={x0} y={y + 2} width={9} height={ROW - 4} fill="transparent" style={{ cursor: 'ew-resize', touchAction: 'none' }} onPointerDown={down('from')} {...on} /> : null}
                {to === b ? <rect data-end="to" x={x1 - 9} y={y + 2} width={9} height={ROW - 4} fill="transparent" style={{ cursor: 'ew-resize', touchAction: 'none' }} onPointerDown={down('to')} {...on} /> : null}
              </g>
            );
          })}
        </g>
      );
    });
  };

  /** Work needed and possible by the hour, over the same time as the bars. */
  const work = (after: WorkTeam, before: WorkTeam | undefined) => {
    const h = 70;
    const per = (x: number, i: number) => (x * 3600) / Math.max(1, after.hours[i]!.to - after.hours[i]!.from);
    const top = Math.max(1, ...after.hours.map((x, i) => per(Math.max(x.needed, x.possible, before?.hours[i]?.possible ?? 0), i)));
    const y = (n: number) => 8 + (1 - n / top) * (h - 12);
    const line = (team: WorkTeam, k: 'needed' | 'possible') => team.hours.map((x, i) => `${i ? 'L' : 'M'}${sx(x.from)},${y(per(x[k], i))}L${sx(x.to)},${y(per(x[k], i))}`).join('');
    return (
      <svg role="img" aria-label={`${after.id}: ${after.hours.map((x) => `${clock(x.from)} ${t.needed} ${x.needed.toFixed(1)}, ${t.possible} ${x.possible.toFixed(1)}`).join('; ')}`} width={w} height={h} style={{ display: 'block' }}>
        <text x={LEFT - 6} y={y(top) + 4} textAnchor="end" fontSize={11} fill={v.muted}>
          {top.toFixed(1)} {t.hours}
        </text>
        <text x={LEFT - 6} y={y(0)} textAnchor="end" fontSize={11} fill={v.muted}>
          0
        </text>
        <line x1={LEFT} x2={w - 8} y1={y(0)} y2={y(0)} stroke={v.line} />
        {before && changes.length ? <path d={line(before, 'possible')} fill="none" stroke={v.muted} strokeDasharray="4 3" /> : null}
        <path d={line(after, 'possible')} fill="none" stroke={BAR} strokeWidth={2} />
        <path d={line(after, 'needed')} fill="none" stroke={NEEDED} strokeWidth={2} />
      </svg>
    );
  };
  const swatch = (style: CSSProperties, text: string) => (
    <span>
      <span aria-hidden="true" style={{ display: 'inline-block', width: 16, marginRight: 5, verticalAlign: 'middle', ...style }} />
      {text}
    </span>
  );
  const n = (x: number) => (Number.isInteger(x) || Math.abs(x) >= 100 ? x.toFixed(0) : x.toFixed(Math.abs(x) >= 10 ? 1 : 2));
  const sign = (x: number) => `${x > 0 ? '+' : ''}${n(x)}`;
  const cell: CSSProperties = { textAlign: 'right', padding: '3px 8px' };
  return (
    <section aria-label={t.title} className={props.className} style={props.className ? props.style : { ...panel, width: w, boxSizing: 'content-box', fontVariantNumeric: 'tabular-nums', ...props.style }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 12 }}>
        <h3 style={{ margin: 0, fontSize: 14 }}>{t.title}</h3>
        <span role="status" style={muted}>
          {state === 'working' ? t.working : typeof state === 'object' ? t.failed(state.failed) : ''}
        </span>
        <button type="button" disabled={!changes.length} onClick={() => setOwn({})} style={{ ...button(), marginLeft: 'auto', opacity: changes.length ? 1 : 0.5 }}>
          {t.reset}
        </button>
      </div>
      <p id={help} hidden>
        {t.keyboardHelp}
      </p>
      {result ? (
        <div style={{ ...muted, display: 'flex', gap: 14, margin: '4px 0' }}>
          {swatch({ borderTop: `2px solid ${NEEDED}` }, t.needed)}
          {swatch({ borderTop: `2px solid ${BAR}` }, t.possible)}
          {changes.length ? swatch({ borderTop: `1px dashed ${v.muted}` }, t.before) : null}
        </div>
      ) : null}
      {crews.map((c) => {
        const after = result?.after.find((x) => x.id === c.id);
        const tall = c.people.length * ROW;
        return (
          <div key={c.id} style={{ marginTop: 10, opacity: state === 'working' && result ? 0.75 : 1 }}>
            <b>{c.id}</b>
            {after ? work(after, result!.before.find((x) => x.id === c.id)) : null}
            <svg width={w} height={tall + 18} role="group" aria-label={c.id} style={{ display: 'block' }}>
              {ticks.map((x) => (
                <g key={x}>
                  <line x1={sx(x)} x2={sx(x)} y1={0} y2={tall} stroke={v.line} />
                  <text x={sx(x)} y={tall + 13} textAnchor={sx(x) > w - 20 ? 'end' : 'middle'} fontSize={11} fill={v.muted}>
                    {clock(x)}
                  </text>
                </g>
              ))}
              {c.people.map((p, i) => (
                <g key={p.id}>
                  <text x={0} y={i * ROW + 15} fontSize={12} fill={v.ink}>
                    {p.id.slice(c.id.length + 1)}
                  </text>
                  {bars(p, i * ROW)}
                  {p.away.map((a, k) =>
                    a.from < end ? (
                      <rect key={k} x={sx(a.from)} y={i * ROW + 4} width={Math.max(1, sx(a.to ?? end) - sx(a.from))} height={ROW - 8} fill="#fff" stroke={v.muted} strokeDasharray="3 2" opacity={0.9} pointerEvents="none">
                        <title>{a.reason ?? t.away}</title>
                      </rect>
                    ) : null,
                  )}
                </g>
              ))}
            </svg>
          </div>
        );
      })}
      {!changes.length ? (
        <p style={{ ...muted, margin: '8px 0 0' }}>{t.noChanges}</p>
      ) : result ? (
        <table style={{ borderCollapse: 'collapse', width: '100%', marginTop: 10, opacity: state === 'working' ? 0.5 : 1 }}>
          <thead>
            <tr style={muted}>
              {[t.figure, t.asIs, t.changed, t.difference].map((x, i) => (
                <th key={x} scope="col" style={{ ...cell, ...(i ? {} : { textAlign: 'left', paddingLeft: 0 }) }}>
                  {x}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {result.differences.map((d) => (
              <tr key={d.kpi} style={{ borderTop: `1px solid ${v.line}` }}>
                <th scope="row" style={{ ...cell, textAlign: 'left', paddingLeft: 0, fontWeight: 400 }}>
                  {d.kpi}
                </th>
                <td style={cell}>{n(d.base.mean)}</td>
                <td style={cell}>{n(d.variant.mean)}</td>
                <td style={{ ...cell, fontWeight: d.significant ? 600 : 400 }}>
                  {d.diff.mean === 0 && d.diff.sd === 0 ? t.same : `${sign(d.diff.mean)} (${sign(d.diff.low)} – ${sign(d.diff.high)})${d.significant ? ` ${t.clear}` : ''}`}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
    </section>
  );
}
