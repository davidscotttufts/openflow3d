import type { JSX } from 'react';
import { type CSSProperties, useId, useState } from 'react';
import type { SweepResult } from '../scenario/sweep.js';
import { type Strings, resolveStrings } from '../three/strings.js';
import { pixels, shown, v } from './styles.js';

export interface CapacityCurveProps {
  /** A `capacitySweep` result. */
  result: SweepResult;
  /** Unit of load and throughput, e.g. "orders/h". */
  unit?: string;
  width?: number;
  height?: number;
  /** Accessible name and visible title. Default "Capacity". */
  label?: string;
  /** Format a load or throughput value. */
  format?: (x: number) => string;
  /** Text for translation (English by default). */
  strings?: Partial<Strings>;
  /** Show the data as a table under the chart. Default false (the table is still there for screen readers). */
  showTable?: boolean;
  style?: CSSProperties;
}

const hidden: CSSProperties = { position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' };

/**
 * Achieved throughput against offered load, from a capacity sweep: a 2px line
 * through the means with the seed range as a band, the "keeps up" diagonal as a
 * dashed reference, the knee marked, and the bottleneck named. Hover a point for
 * its figures; a data table is always present for screen readers.
 */
export function CapacityCurve(props: CapacityCurveProps): JSX.Element | null {
  const { result } = props;
  if (!result || !Array.isArray(result.points)) throw new TypeError(`<CapacityCurve>: result must be a capacitySweep result (with points), got ${shown(result)}`);
  const pts = result.points;
  const w = pixels('<CapacityCurve>', 'width', props.width, 420);
  const h = pixels('<CapacityCurve>', 'height', props.height, 240);
  const unit = props.unit ?? '';
  const t = resolveStrings(props.strings, '<CapacityCurve> strings');
  const loc = t.locale || undefined;
  const fmt = props.format ?? ((x: number) => (Math.abs(x) >= 100 ? Math.round(x) : x).toLocaleString(loc, { minimumFractionDigits: Math.abs(x) >= 100 ? 0 : 1, maximumFractionDigits: Math.abs(x) >= 100 ? 0 : 1 }));
  const label = props.label ?? t.capacityTitle;
  const [hover, setHover] = useState<number | null>(null);
  const titleId = useId();
  const pad = { l: 44, r: 12, t: 12, b: 34 };
  if (!pts.length) return null;
  const xMax = niceCeil(Math.max(...pts.map((p) => p.load)));
  const yMax = niceCeil(Math.max(xMax, ...pts.map((p) => p.throughput.max)));
  const sx = (x: number) => pad.l + (x / xMax) * (w - pad.l - pad.r);
  const sy = (y: number) => pad.t + (1 - y / yMax) * (h - pad.t - pad.b);
  const line = pts.map((p, i) => `${i ? 'L' : 'M'}${sx(p.load).toFixed(1)},${sy(p.throughput.mean).toFixed(1)}`).join('');
  const band =
    pts.map((p, i) => `${i ? 'L' : 'M'}${sx(p.load).toFixed(1)},${sy(p.throughput.max).toFixed(1)}`).join('') +
    [...pts].reverse().map((p) => `L${sx(p.load).toFixed(1)},${sy(p.throughput.min).toFixed(1)}`).join('') +
    'Z';
  const ticks = [0, 0.25, 0.5, 0.75, 1];
  const summary =
    result.knee !== null
      ? t.capacityKeepsUp(fmt(result.knee), fmt(result.capacity), unit, result.binding ?? null)
      : t.capacityNeverKeepsUp(fmt(pts[0]!.load), unit, result.binding ?? null);
  const hp = hover !== null ? pts[hover]! : null;
  return (
    <figure style={{ margin: 0, font: v.font, color: v.ink, position: 'relative', ...props.style }}>
      <figcaption style={{ fontWeight: 600, marginBottom: 2 }}>{label}</figcaption>
      <div style={{ color: v.muted, fontSize: '0.9em', marginBottom: 6 }}>{summary}</div>
      <div style={{ display: 'flex', gap: 14, fontSize: '0.85em', color: v.muted, marginBottom: 4 }} aria-hidden="true">
        <span><svg width={18} height={8}><line x1={0} x2={18} y1={4} y2={4} stroke={v.accent} strokeWidth={2} /></svg> {t.capacityLegendAchieved}</span>
        <span><svg width={18} height={8}><line x1={0} x2={18} y1={4} y2={4} stroke={v.muted} strokeDasharray="3 3" /></svg> {t.capacityLegendKeepsUp}</span>
      </div>
      <svg
        width={w}
        height={h}
        role="img"
        aria-labelledby={titleId}
        style={{ display: 'block', overflow: 'visible' }}
        onPointerMove={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          const x = ((e.clientX - r.left - pad.l) / (w - pad.l - pad.r)) * xMax;
          let best = 0;
          for (let i = 1; i < pts.length; i++) if (Math.abs(pts[i]!.load - x) < Math.abs(pts[best]!.load - x)) best = i;
          setHover(best);
        }}
        onPointerLeave={() => setHover(null)}
      >
        <title id={titleId}>{`${label}: ${summary}`}</title>
        {ticks.map((t) => (
          <g key={`y${t}`}>
            <line x1={pad.l} x2={w - pad.r} y1={sy(t * yMax)} y2={sy(t * yMax)} stroke={v.line} strokeWidth={t === 0 ? 1 : 0.5} />
            <text x={pad.l - 6} y={sy(t * yMax) + 3} textAnchor="end" fontSize={10} fill={v.muted}>{fmt(t * yMax)}</text>
          </g>
        ))}
        {ticks.map((t) => (
          <text key={`x${t}`} x={sx(t * xMax)} y={h - pad.b + 14} textAnchor="middle" fontSize={10} fill={v.muted}>{fmt(t * xMax)}</text>
        ))}
        <text x={(pad.l + w - pad.r) / 2} y={h - 4} textAnchor="middle" fontSize={10} fill={v.muted}>{t.capacityOffered}{unit ? ` (${unit})` : ''}</text>
        <text x={10} y={pad.t + (h - pad.t - pad.b) / 2} textAnchor="middle" fontSize={10} fill={v.muted} transform={`rotate(-90 10 ${pad.t + (h - pad.t - pad.b) / 2})`}>{t.capacityAchieved}</text>
        <line x1={sx(0)} y1={sy(0)} x2={sx(Math.min(xMax, yMax))} y2={sy(Math.min(xMax, yMax))} stroke={v.muted} strokeDasharray="3 3" />
        <path d={band} fill={v.accent} opacity={0.14} stroke="none" />
        <path d={line} fill="none" stroke={v.accent} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        {pts.map((p) => (
          <circle key={p.load} cx={sx(p.load)} cy={sy(p.throughput.mean)} r={4} fill={v.accent} stroke="#fff" strokeWidth={2} />
        ))}
        {result.knee !== null ? (
          <g>
            <line x1={sx(result.knee)} x2={sx(result.knee)} y1={pad.t} y2={sy(0)} stroke={v.ink} strokeDasharray="2 3" />
            <text x={sx(result.knee) + 4} y={pad.t + 10} fontSize={10} fill={v.ink}>{t.capacityKnee(fmt(result.knee))}</text>
          </g>
        ) : null}
        {hp ? (
          <g pointerEvents="none">
            <line x1={sx(hp.load)} x2={sx(hp.load)} y1={pad.t} y2={sy(0)} stroke={v.muted} />
            <circle cx={sx(hp.load)} cy={sy(hp.throughput.mean)} r={6} fill={v.accent} stroke="#fff" strokeWidth={2} />
          </g>
        ) : null}
      </svg>
      {hp ? (
        <div
          role="status"
          style={{
            position: 'absolute',
            left: Math.min(Math.max(sx(hp.load) - 90, 0), w - 180),
            top: 60,
            width: 180,
            background: v.ink,
            color: '#fff',
            borderRadius: 6,
            padding: '6px 8px',
            fontSize: 11,
            pointerEvents: 'none',
          }}
        >
          <div>{t.capacityOffered} {fmt(hp.load)} {unit}</div>
          <div>{t.capacityAchieved} {fmt(hp.throughput.mean)} ({fmt(hp.throughput.min)}–{fmt(hp.throughput.max)}), {Math.round(hp.ratio * 100)}%</div>
          {hp.busiest ? <div>{t.capacityBusiest}: {hp.busiest} {Math.round((hp.utilisation[hp.busiest] ?? 0) * 100)}%</div> : null}
        </div>
      ) : null}
      <table style={props.showTable ? { marginTop: 8, fontSize: '0.85em', borderCollapse: 'collapse' } : hidden}>
        <caption style={hidden}>{label}</caption>
        <thead>
          <tr>
            <th scope="col" style={{ textAlign: 'right', paddingRight: 8 }}>{t.capacityOffered}</th>
            <th scope="col" style={{ textAlign: 'right', paddingRight: 8 }}>{t.capacityAchieved}</th>
            <th scope="col" style={{ textAlign: 'right', paddingRight: 8 }}>{t.capacityRange}</th>
            <th scope="col" style={{ textAlign: 'left' }}>{t.capacityBusiest}</th>
          </tr>
        </thead>
        <tbody>
          {pts.map((p) => (
            <tr key={p.load}>
              <td style={{ textAlign: 'right', paddingRight: 8 }}>{fmt(p.load)}</td>
              <td style={{ textAlign: 'right', paddingRight: 8 }}>{fmt(p.throughput.mean)}</td>
              <td style={{ textAlign: 'right', paddingRight: 8 }}>{fmt(p.throughput.min)}–{fmt(p.throughput.max)}</td>
              <td>{p.busiest ? `${p.busiest} ${Math.round((p.utilisation[p.busiest] ?? 0) * 100)}%` : '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}

function niceCeil(x: number): number {
  if (x <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(x));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= x) return m * p;
  return 10 * p;
}
