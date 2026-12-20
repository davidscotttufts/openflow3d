import type { JSX } from 'react';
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
  /**
   * Simulated seconds between chart samples. Default 30. A jump over sample
   * times (a seek, `startAt`, a long frame at high speed) leaves a gap in the
   * charts: the panel only plots values it saw.
   */
  sampleEvery?: number;
  /** Samples kept per chart. Default 120. */
  history?: number;
  /** Real milliseconds between refreshes of the numbers. Default 250. */
  refreshMs?: number;
  /**
   * On narrow screens (or when true), show the panel as a sheet along the bottom
   * of the view that opens and closes, with the first figure always visible.
   * 'auto' (default): below 640 px wide. false: always the full panel.
   */
  sheet?: boolean | 'auto';
  className?: string;
  style?: CSSProperties;
}

/** True while the window is narrower than `px`. */
function useNarrow(px: number, on: boolean): boolean {
  const query = `(max-width: ${px - 0.02}px)`;
  const mm = typeof globalThis.matchMedia === 'function' ? globalThis.matchMedia(query) : null;
  const [narrow, setNarrow] = useState(on && !!mm?.matches);
  useEffect(() => {
    if (!on || !mm) return setNarrow(false);
    const f = () => setNarrow(mm.matches);
    f();
    mm.addEventListener?.('change', f);
    return () => mm.removeEventListener?.('change', f);
  }, [on, query]);
  return narrow;
}

/** Live figures, with optional charts over simulation time. */
export function KpiPanel(props: KpiPanelProps): JSX.Element | null {
  const view = useView(props.view);
  const [, force] = useState(0);
  const series = useRef(new Map<string, { xs: number[]; ys: number[] }>());
  const nextSample = useRef(0);
  const kpisRef = useRef(props.kpis);
  kpisRef.current = props.kpis;
  const sampleEvery = props.sampleEvery ?? 30;
  const keep = props.history ?? 120;
  const refreshMs = props.refreshMs ?? 250;
  // Checked here: a step of 0 or less would sample at the same time for ever.
  if (!(sampleEvery > 0 && sampleEvery < Infinity)) throw new RangeError(`<KpiPanel>: sampleEvery must be simulated seconds > 0, got ${String(sampleEvery)}`);
  if (!(Number.isInteger(keep) && keep >= 1)) throw new RangeError(`<KpiPanel>: history must be a whole number >= 1, got ${String(keep)}`);
  if (!(refreshMs >= 0 && refreshMs < Infinity)) throw new RangeError(`<KpiPanel>: refreshMs must be milliseconds >= 0, got ${String(refreshMs)}`);
  const narrow = useNarrow(640, props.sheet === 'auto' || props.sheet === undefined);
  const asSheet = props.sheet === true || narrow;
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!view) return;
    series.current.clear();
    nextSample.current = 0;
    let lastPaint = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let lastTime = view.time;
    const clockNow = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
    const paint = () => {
      timer = null;
      lastPaint = clockNow();
      force((n) => n + 1);
    };
    const off = view.on('frame', () => {
      const sim = view.sim;
      // A backward seek or a rebuild: start the charts again.
      if (sim.time < lastTime - 1e-6) {
        series.current.clear();
        nextSample.current = 0;
      }
      lastTime = sim.time;
      if (sim.time >= nextSample.current) {
        // One sample, at the last sample time reached. Values are only known now, so sample
        // times a jump passed over (a seek, startAt, a long frame) get a gap, never a copy of now.
        const at = Math.max(nextSample.current, Math.floor(sim.time / sampleEvery) * sampleEvery);
        for (const k of kpisRef.current) {
          if (!k.chart) continue;
          let s = series.current.get(k.label);
          if (!s) {
            s = { xs: [], ys: [] };
            series.current.set(k.label, s);
          }
          if (at > nextSample.current && s.xs.length) {
            s.xs.push(nextSample.current);
            s.ys.push(NaN);
          }
          s.xs.push(at);
          s.ys.push(k.value(sim));
          while (s.xs.length > keep) {
            s.xs.shift();
            s.ys.shift();
          }
        }
        nextSample.current = at + sampleEvery;
      }
      const wait = refreshMs - (clockNow() - lastPaint);
      if (wait <= 0) paint();
      // Too soon: later, as no frame may follow (paused).
      else timer ??= setTimeout(paint, wait);
    });
    return () => {
      off();
      if (timer) clearTimeout(timer);
    };
  }, [view, sampleEvery, keep, refreshMs]);

  if (!view) return null;
  const sim = view.sim;
  const strings = (view as { strings?: Strings } | null)?.strings ?? defaultStrings;
  const title = strings.keyFigures;
  const shown = asSheet && !open ? props.kpis.slice(0, 1) : props.kpis;
  const sheetStyle: CSSProperties = {
    ...panel,
    position: 'absolute',
    left: 8,
    right: 8,
    bottom: 8,
    top: 'auto',
    minWidth: 0,
    maxHeight: open ? '60%' : undefined,
    overflowY: 'auto',
    display: 'grid',
    gap: 6,
    zIndex: 4,
  };
  return (
    <section
      aria-label={title}
      className={props.className}
      style={props.className ? props.style : asSheet ? sheetStyle : { ...panel, display: 'grid', gap: 6, minWidth: 220, ...props.style }}
    >
      {asSheet ? (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
          style={{ font: 'inherit', fontWeight: 600, background: 'none', border: 0, padding: '2px 0', textAlign: 'left', cursor: 'pointer', minHeight: 32 }}
        >
          {open ? '▾' : '▸'} {title} ({props.kpis.length})
        </button>
      ) : null}
      {shown.map((k) => {
        const val = k.value(sim);
        const fmt = k.format ?? ((x: number) => Math.round(x).toLocaleString(strings.locale || undefined));
        const s = series.current.get(k.label);
        return (
          <div key={k.label}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 16 }}>
              <span style={muted}>{k.label}</span>
              <b style={{ fontVariantNumeric: 'tabular-nums' }}>{fmt(val)}</b>
            </div>
            {k.chart ? (
              <LineChart label={k.label} strings={strings} xs={s?.xs ?? []} ys={s?.ys ?? []} format={fmt} formatX={formatClock} style={{ marginTop: 2, marginBottom: 4 }} />
            ) : null}
          </div>
        );
      })}
    </section>
  );
}
