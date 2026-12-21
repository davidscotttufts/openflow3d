import type { JSX } from 'react';
import { type CSSProperties, useId, useState } from 'react';
import { type Strings, resolveStrings } from '../three/strings.js';
import { pixels, v } from './styles.js';

export interface LineChartProps {
  /** Sample times (x) and values (y), same length, x increasing. */
  xs: readonly number[];
  ys: readonly number[];
  width?: number;
  height?: number;
  /** Line colour (a CSS colour). Default the accent. */
  color?: string;
  /** Format a value for the axis and tooltip. Default: whole numbers from 10 up, two significant digits below (0.0003). */
  format?: (y: number) => string;
  /** Format an x value (time) for the tooltip. */
  formatX?: (x: number) => string;
  /** Accessible name. */
  label: string;
  /** Text for the accessible description (English by default). */
  strings?: Partial<Strings>;
  style?: CSSProperties;
}

/**
 * A small single-series line chart: 2px line, a light baseline and top gridline,
 * the top of the scale labelled (and the bottom, below zero), and a crosshair
 * with a tooltip on hover. The latest value is in the accessible description.
 */
export function LineChart(props: LineChartProps): JSX.Element {
  const { xs, ys } = props;
  for (const k of ['xs', 'ys'] as const) if (!Array.isArray(props[k])) throw new TypeError(`<LineChart>: ${k} must be a list of numbers, got ${props[k] === null ? 'null' : typeof props[k]}`);
  if (typeof props.label !== 'string') throw new TypeError(`<LineChart>: label must be text (the chart's accessible name), got ${props.label === null ? 'null' : typeof props.label}`);
  const w = pixels('<LineChart>', 'width', props.width, 220);
  const h = pixels('<LineChart>', 'height', props.height, 56);
  // Whole numbers from 10 up, two significant digits below (0.00032), never "-0".
  const fmt = props.format ?? ((y: number) => String(Math.abs(y) >= 10 ? Math.round(y) : Number(y.toPrecision(2)) || 0));
  const fmtX = props.formatX ?? ((x: number) => x.toFixed(0));
  const color = props.color ?? v.accent;
  const [hover, setHover] = useState<number | null>(null);
  const titleId = useId();
  const t = resolveStrings(props.strings, '<LineChart> strings');
  const pad = { l: 2, r: 2, t: 6, b: 4 };
  // Points with a non-finite x or y (NaN, Infinity) are left out: the line has a gap there.
  const n = Math.min(xs.length, ys.length);
  const ok = (i: number) => Number.isFinite(xs[i]) && Number.isFinite(ys[i]);
  let first = -1;
  let last = -1;
  let peak = -Infinity;
  let trough = Infinity;
  for (let i = 0; i < n; i++) {
    if (!ok(i)) continue;
    if (first < 0) first = i;
    last = i;
    if (ys[i]! > peak) peak = ys[i]!;
    if (ys[i]! < trough) trough = ys[i]!;
  }
  if (first < 0 || first === last) {
    return (
      <svg width={w} height={h} role="img" aria-label={t.chartCollecting(props.label)} style={props.style}>
        <line x1={0} x2={w} y1={h - pad.b} y2={h - pad.b} stroke={v.line} />
      </svg>
    );
  }
  const x0 = xs[first]!;
  const x1 = xs[last]!;
  // The scale runs from 0 (or a nice floor below the lowest value, when some are
  // negative) to a nice ceiling above the highest, so every point is in the chart.
  const yMin = trough < 0 ? -niceCeil(-trough) : 0;
  const yMax = peak > 0 ? niceCeil(peak) : yMin < 0 ? 0 : 1;
  const sx = (x: number) => pad.l + ((x - x0) / (x1 - x0 || 1)) * (w - pad.l - pad.r);
  const sy = (y: number) => pad.t + ((yMax - y) / (yMax - yMin)) * (h - pad.t - pad.b);
  // A long series is thinned to its lowest and highest point per group of
  // samples (about two per pixel column), so the path stays small and every peak shows.
  const group = Math.max(1, Math.floor(n / (2 * w)));
  let d = '';
  let gap = true;
  const to = (i: number) => {
    d += `${gap ? 'M' : 'L'}${sx(xs[i]!).toFixed(1)},${sy(ys[i]!).toFixed(1)}`;
    gap = false;
  };
  let low = -1;
  let high = -1;
  const flush = () => {
    if (low < 0) return;
    to(Math.min(low, high));
    if (high !== low) to(Math.max(low, high));
    low = high = -1;
  };
  for (let i = 0; i < n; i++) {
    if (i % group === 0) flush();
    if (!ok(i)) {
      flush();
      gap = true;
      continue;
    }
    if (low < 0 || ys[i]! < ys[low]!) low = i;
    if (high < 0 || ys[i]! > ys[high]!) high = i;
  }
  flush();
  // The series may have shrunk or changed since the pointer moved: only a point still there.
  const hi = hover !== null && hover < n && ok(hover) ? hover : null;
  return (
    <svg
      width={w}
      height={h}
      role="img"
      aria-labelledby={titleId}
      style={{ display: 'block', overflow: 'visible', ...props.style }}
      onPointerMove={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        const x = x0 + ((e.clientX - r.left - pad.l) / (w - pad.l - pad.r)) * (x1 - x0);
        let best = first;
        for (let i = first + 1; i <= last; i++) if (ok(i) && Math.abs(xs[i]! - x) < Math.abs(xs[best]! - x)) best = i;
        setHover(best);
      }}
      onPointerLeave={() => setHover(null)}
    >
      <title id={titleId}>{t.chartSummary(props.label, fmt(ys[last]!), fmt(peak))}</title>
      <line x1={pad.l} x2={w - pad.r} y1={sy(yMax)} y2={sy(yMax)} stroke={v.line} strokeDasharray="2 3" />
      <line x1={pad.l} x2={w - pad.r} y1={sy(0)} y2={sy(0)} stroke={v.line} />
      <text x={w - pad.r} y={sy(yMax) - 2} textAnchor="end" fontSize={9} fill={v.muted}>
        {fmt(yMax)}
      </text>
      {yMin < 0 ? (
        <text x={w - pad.r} y={h - 1} textAnchor="end" fontSize={9} fill={v.muted}>
          {fmt(yMin)}
        </text>
      ) : null}
      <path d={d} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
      {hi !== null ? (
        <g pointerEvents="none">
          <line x1={sx(xs[hi]!)} x2={sx(xs[hi]!)} y1={pad.t} y2={h - pad.b} stroke={v.muted} strokeWidth={1} />
          <circle cx={sx(xs[hi]!)} cy={sy(ys[hi]!)} r={4} fill={color} stroke="#fff" strokeWidth={2} />
          <g transform={`translate(${Math.min(Math.max(sx(xs[hi]!), 40), w - 40)}, ${h + 4})`}>
            <rect x={-40} y={0} width={80} height={18} rx={4} fill={v.ink} />
            <text x={0} y={12.5} textAnchor="middle" fontSize={10} fill="#fff">
              {fmtX(xs[hi]!)} · {fmt(ys[hi]!)}
            </text>
          </g>
        </g>
      ) : null}
    </svg>
  );
}

function niceCeil(x: number): number {
  const p = 10 ** Math.floor(Math.log10(x));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= x) return m * p;
  return 10 * p;
}
