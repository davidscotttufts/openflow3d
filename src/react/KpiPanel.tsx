import { type Strings, defaultStrings } from '../three/strings.js';
import { type CSSProperties, useEffect, useRef, useState } from 'react';
import type { Simulation } from '../core/simulation.js';
import { type ViewLike, formatClock, useView } from './context.js';
import { LineChart } from './LineChart.js';
import { muted, panel } from './styles.js';

export interface Kpi {
  label: string;
  /** Read the current value from the simulation. */
  value: (sim: Simulation) => number;
  /** Format for display. Default: whole number. */
  format?: (value: number) => string;
  /** Draw a chart of this KPI over time. */
  chart?: boolean;
}

export interface KpiPanelProps {
  kpis: Kpi[];
  view?: ViewLike | null;
  /** Simulated seconds between chart samples. Default 30. */
  sampleEvery?: number;
  /** Samples kept per chart. Default 120. */
  history?: number;
  /** Real milliseconds between refreshes of the numbers. Default 250. */
  refreshMs?: number;
  className?: string;
  style?: CSSProperties;
}

/** Live figures, with optional charts over simulation time. */
export function KpiPanel(props: KpiPanelProps) {
  const view = useView(props.view);
  const [, force] = useState(0);
  const series = useRef(new Map<string, { xs: number[]; ys: number[] }>());
  const nextSample = useRef(0);
  const kpisRef = useRef(props.kpis);
  kpisRef.current = props.kpis;
  const sampleEvery = props.sampleEvery ?? 30;
  const keep = props.history ?? 120;
  const refreshMs = props.refreshMs ?? 250;

  useEffect(() => {
    if (!view) return;
    series.current.clear();
    nextSample.current = 0;
    let lastPaint = 0;
    let lastTime = view.time;
    return view.on('frame', () => {
      const sim = view.sim;
      // A backward seek or a rebuild: start the charts again.
      if (sim.time < lastTime - 1e-6) {
        series.current.clear();
        nextSample.current = 0;
      }
      lastTime = sim.time;
      while (sim.time >= nextSample.current) {
        for (const k of kpisRef.current) {
          if (!k.chart) continue;
          let s = series.current.get(k.label);
          if (!s) {
            s = { xs: [], ys: [] };
            series.current.set(k.label, s);
          }
          s.xs.push(nextSample.current);
          s.ys.push(k.value(sim));
          if (s.xs.length > keep) {
            s.xs.shift();
            s.ys.shift();
          }
        }
        nextSample.current += sampleEvery;
        if (sim.time - nextSample.current > sampleEvery * keep) nextSample.current = Math.floor(sim.time / sampleEvery) * sampleEvery;
      }
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      if (now - lastPaint >= refreshMs) {
        lastPaint = now;
        force((n) => n + 1);
      }
    });
  }, [view, sampleEvery, keep, refreshMs]);

  if (!view) return null;
  const sim = view.sim;
  return (
    <section
      aria-label={((view as { strings?: Strings } | null)?.strings ?? defaultStrings).keyFigures}
      className={props.className}
      style={props.className ? props.style : { ...panel, display: 'grid', gap: 6, minWidth: 220, ...props.style }}
    >
      {props.kpis.map((k) => {
        const val = k.value(sim);
        const fmt = k.format ?? ((x: number) => Math.round(x).toLocaleString());
        const s = series.current.get(k.label);
        return (
          <div key={k.label}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 16 }}>
              <span style={muted}>{k.label}</span>
              <b style={{ fontVariantNumeric: 'tabular-nums' }}>{fmt(val)}</b>
            </div>
            {k.chart ? (
              <LineChart label={k.label} xs={s?.xs ?? []} ys={s?.ys ?? []} format={fmt} formatX={formatClock} style={{ marginTop: 2, marginBottom: 4 }} />
            ) : null}
          </div>
        );
      })}
    </section>
  );
}
