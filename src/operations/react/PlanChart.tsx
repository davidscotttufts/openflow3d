import { type CSSProperties, type JSX, type KeyboardEvent, useId, useState } from 'react';
import { button, muted, panel, pixels, shown, v } from '../../react/styles.js';
import type { PlanAgainstActual, PlanPoint } from '../plan-actual.js';
import { hourMinute, useStrings } from './common.js';

export interface PlanChartStrings {
  title: string;
  booked: string;
  done: string;
  forecast: string;
  /** The shaded band. */
  range: string;
  now: string;
  time: string;
  table: string;
  /**
   * The headline: loads behind now (below 0 is ahead), and when it is level again, if the runs tell.
   * `worst` is given if it gets further behind than now, with when. `number` writes a number as the chart does.
   */
  headline: (behind: number, level: string | undefined, latest: string | undefined, worst: { behind: number; time: string } | undefined, number?: (x: number) => string) => string;
  /** Read with the chart when it has the focus. */
  keyboardHelp: string;
  /** Language tag for numbers ("de-DE"); empty for the browser's. */
  locale: string;
}

const rounded = (locale: string) => (x: number) => Math.round(x).toLocaleString(locale || undefined);

export const defaultPlanChartStrings: PlanChartStrings = {
  title: 'Plan against actual',
  booked: 'Booked',
  done: 'Done',
  forecast: 'Forecast',
  range: '8 in 10 runs',
  now: 'now',
  time: 'Time',
  table: 'Table',
  headline: (behind, level, latest, worst, round = rounded('en')) => {
    const n = Math.round(Math.abs(behind));
    const loads = `${round(n)} ${n === 1 ? 'load' : 'loads'}`;
    const later = worst ? `; up to ${round(worst.behind)} behind later, at ${worst.time}` : '';
    if (behind < 0.5) return `${n ? `${loads} ahead of the bookings` : 'Level with the bookings'}${later}`;
    const back = level === undefined ? 'not level again in most runs' : `level again about ${level}${latest === undefined ? '' : `, ${latest} at the latest in 9 of 10 runs`}`;
    return `${loads} behind; ${back}${later}`;
  },
  keyboardHelp: 'Left and right arrow keys move through the day.',
  locale: 'en',
};

export interface PlanChartProps {
  /** From `planAgainstActual`. */
  plan: PlanAgainstActual;
  /** Pixels. Default 640 by 260. */
  width?: number;
  height?: number;
  formatTime?: (t: number) => string;
  strings?: Partial<PlanChartStrings>;
  className?: string;
  style?: CSSProperties;
}

const BOOKED = '#5b6673';
const DONE = '#257de0';
const STEPS = [300, 600, 900, 1800, 3600, 7200, 10_800, 21_600, 43_200, 86_400];

/** The top of the scale: round, and even, as half of it is labelled too. */
const nice = (x: number): number => {
  const p = 10 ** Math.floor(Math.log10(Math.max(1, x)));
  return ([1, 1.5, 2, 3, 4, 5, 6, 8, 10].find((m) => m * p >= x && (m * p) % 2 === 0) ?? 10) * p;
};

/** The loads booked and the loads moved, added up over the day, with the forecast from now and when the two are level again. */
export function PlanChart(props: PlanChartProps): JSX.Element {
  const { plan } = props;
  if (!plan || !Array.isArray(plan.points) || plan.points.length < 2) throw new TypeError(`<PlanChart>: plan must be what planAgainstActual gives, got ${shown(plan)}`);
  const t = useStrings('PlanChart', defaultPlanChartStrings, props.strings);
  const clock = props.formatTime ?? hourMinute;
  const round = rounded(t.locale);
  const w = pixels('<PlanChart>', 'width', props.width, 640);
  const h = pixels('<PlanChart>', 'height', props.height, 260);
  const [hover, setHover] = useState<number | null>(null);
  const [table, setTable] = useState(false);
  const id = useId();
  const { points, now } = plan;
  const pad = { l: 44, r: 12, t: 18, b: 22 };
  const t0 = points[0]!.t;
  const t1 = points.at(-1)!.t;
  const top = nice(Math.max(1, ...points.map((p) => Math.max(p.booked, p.done ?? 0, p.forecast?.high ?? 0))));
  const sx = (x: number) => pad.l + ((x - t0) / (t1 - t0)) * (w - pad.l - pad.r);
  const sy = (y: number) => pad.t + (1 - y / top) * (h - pad.t - pad.b);
  const path = (list: readonly PlanPoint[], y: (p: PlanPoint) => number | undefined, step = false) => {
    let d = '';
    let was = 0;
    for (const p of list) {
      const a = y(p);
      if (a === undefined) continue;
      const [px, py] = [sx(p.t).toFixed(1), sy(a).toFixed(1)];
      d += !d ? `M${px},${py}` : step ? `L${px},${sy(was).toFixed(1)}L${px},${py}` : `L${px},${py}`;
      was = a;
    }
    return d;
  };
  const ahead = points.filter((p) => p.forecast);
  const band = ahead.length > 1 ? `M${ahead.map((p) => `${sx(p.t).toFixed(1)},${sy(p.forecast!.high).toFixed(1)}`).join('L')}L${[...ahead].reverse().map((p) => `${sx(p.t).toFixed(1)},${sy(p.forecast!.low).toFixed(1)}`).join('L')}Z` : '';
  const every = STEPS.find((s) => (s / (t1 - t0)) * (w - pad.l - pad.r) >= 56) ?? 86_400;
  const ticks: number[] = [];
  for (let x = Math.ceil(t0 / every) * every; x <= t1; x += every) ticks.push(x);
  const at = hover !== null && hover < points.length ? points[hover]! : null;
  const { middle, latest } = plan.level;
  const headline = t.headline(plan.behind, middle === undefined ? undefined : clock(middle), latest === undefined ? undefined : clock(latest), plan.worst.behind >= 0.5 && plan.worst.behind > plan.behind + 0.5 ? { behind: plan.worst.behind, time: clock(plan.worst.t) } : undefined, round);
  const values = (p: PlanPoint) => [
    [t.booked, round(p.booked)],
    ...(p.done !== undefined ? [[t.done, round(p.done)]] : []),
    ...(p.forecast && p.t > now ? [[t.forecast, `${round(p.forecast.middle)} (${round(p.forecast.low)}–${round(p.forecast.high)})`]] : []),
  ];
  const key = (e: KeyboardEvent) => {
    const i = hover ?? points.findIndex((p) => p.t >= now);
    const next = e.key === 'ArrowRight' ? i + (hover === null ? 0 : 1) : e.key === 'ArrowLeft' ? i - (hover === null ? 0 : 1) : e.key === 'Home' ? 0 : e.key === 'End' ? points.length - 1 : undefined;
    if (e.key === 'Escape') setHover(null);
    if (next === undefined) return;
    e.preventDefault();
    setHover(Math.min(points.length - 1, Math.max(0, next)));
  };
  const swatch = (style: CSSProperties) => <span aria-hidden="true" style={{ display: 'inline-block', width: 16, marginRight: 5, verticalAlign: 'middle', ...style }} />;
  return (
    <section aria-label={t.title} className={props.className} style={props.className ? props.style : { ...panel, width: w, boxSizing: 'content-box', ...props.style }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
        <h3 style={{ margin: 0, fontSize: 14 }}>{t.title}</h3>
        <button type="button" aria-pressed={table} onClick={() => setTable((x) => !x)} style={{ ...button(table), marginLeft: 'auto' }}>
          {t.table}
        </button>
      </div>
      <p style={{ margin: '2px 0 6px' }}>{headline}</p>
      {table ? (
        <div style={{ maxHeight: h, overflowY: 'auto' }}>
          <table style={{ borderCollapse: 'collapse', width: '100%', fontVariantNumeric: 'tabular-nums', textAlign: 'right' }}>
            <thead>
              <tr>
                {[t.time, t.booked, t.done, t.forecast, t.range].map((x) => (
                  <th key={x} scope="col">
                    {x}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {points.map((p) => (
                <tr key={p.t}>
                  <th scope="row">{clock(p.t)}</th>
                  <td>{round(p.booked)}</td>
                  <td>{p.done === undefined ? '–' : round(p.done)}</td>
                  <td>{p.forecast ? round(p.forecast.middle) : '–'}</td>
                  <td>{p.forecast ? `${round(p.forecast.low)}–${round(p.forecast.high)}` : '–'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <>
          <div style={{ ...muted, display: 'flex', gap: 14, flexWrap: 'wrap' }}>
            <span>
              {swatch({ borderTop: `2px solid ${BOOKED}` })}
              {t.booked}
            </span>
            <span>
              {swatch({ borderTop: `3px solid ${DONE}` })}
              {t.done}
            </span>
            <span>
              {swatch({ borderTop: `2px dashed ${DONE}` })}
              {t.forecast}
            </span>
            <span>
              {swatch({ height: 10, background: DONE, opacity: 0.2 })}
              {t.range}
            </span>
          </div>
          <div style={{ position: 'relative' }}>
            <svg
              width={w}
              height={h}
              role="img"
              aria-labelledby={id}
              tabIndex={0}
              style={{ display: 'block' }}
              onKeyDown={key}
              onBlur={() => setHover(null)}
              onPointerMove={(e) => {
                const x = t0 + ((e.clientX - e.currentTarget.getBoundingClientRect().left - pad.l) / (w - pad.l - pad.r)) * (t1 - t0);
                setHover(points.reduce((best, p, i) => (Math.abs(p.t - x) < Math.abs(points[best]!.t - x) ? i : best), 0));
              }}
              onPointerLeave={() => setHover(null)}
            >
              <title id={id}>{`${t.title}. ${headline}. ${t.keyboardHelp}`}</title>
              {[0, 0.5, 1].map((f) => (
                <g key={f}>
                  <line x1={pad.l} x2={w - pad.r} y1={sy(f * top)} y2={sy(f * top)} stroke={v.line} />
                  <text x={pad.l - 6} y={sy(f * top) + 4} textAnchor="end" fontSize={11} fill={v.muted}>
                    {round(f * top)}
                  </text>
                </g>
              ))}
              {ticks.map((x) => (
                <text key={x} x={sx(x)} y={h - 6} textAnchor={sx(x) > w - 18 ? 'end' : 'middle'} fontSize={11} fill={v.muted}>
                  {clock(x)}
                </text>
              ))}
              {band ? <path d={band} fill={DONE} opacity={0.2} /> : null}
              <path data-line="booked" d={path(points, (p) => p.booked, true)} fill="none" stroke={BOOKED} strokeWidth={2} />
              <path data-line="forecast" d={path(ahead, (p) => p.forecast!.middle)} fill="none" stroke={DONE} strokeWidth={2} strokeDasharray="5 4" />
              <path data-line="done" d={path(points, (p) => p.done)} fill="none" stroke={DONE} strokeWidth={3} strokeLinejoin="round" />
              <line x1={sx(now)} x2={sx(now)} y1={pad.t - 4} y2={h - pad.b} stroke={v.ink} strokeDasharray="4 3" />
              <text x={sx(now)} y={pad.t - 7} textAnchor={sx(now) < pad.l + 16 ? 'start' : 'middle'} fontSize={11} fill={v.ink}>
                {t.now}
              </text>
              {at ? (
                <g pointerEvents="none">
                  <line x1={sx(at.t)} x2={sx(at.t)} y1={pad.t} y2={h - pad.b} stroke={v.muted} />
                  <circle cx={sx(at.t)} cy={sy(at.booked)} r={4} fill={BOOKED} stroke="#fff" strokeWidth={2} />
                  <circle cx={sx(at.t)} cy={sy(at.done ?? at.forecast!.middle)} r={4} fill={DONE} stroke="#fff" strokeWidth={2} />
                </g>
              ) : null}
            </svg>
            <div aria-live="polite">
              {at ? (
                <div style={{ position: 'absolute', top: pad.t, left: sx(at.t) > w / 2 ? undefined : sx(at.t) + 10, right: sx(at.t) > w / 2 ? w - sx(at.t) + 10 : undefined, background: v.ink, color: '#fff', borderRadius: 6, padding: '4px 8px', pointerEvents: 'none', fontVariantNumeric: 'tabular-nums' }}>
                  <b>{clock(at.t)}</b>
                  {values(at).map(([k, x]) => (
                    <div key={k}>
                      {k}: {x}
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          </div>
        </>
      )}
    </section>
  );
}
