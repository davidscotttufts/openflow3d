import type { JSX } from 'react';
import { type CSSProperties, type KeyboardEvent, type PointerEvent, useEffect, useId, useMemo, useRef, useState } from 'react';
import { devWarnOnce } from '../core/dev.js';
import { RESOURCE_STATES, type ResourceState, type StateLog, type StateSegment, type StateSummary } from '../core/states.js';
import { summarizeStates } from '../core/state-recorder.js';
import { type ViewLike, formatClock, useFrameValue, useView } from './context.js';
import { button, panel, pixels, shown, v } from './styles.js';

/** Every piece of text `<GanttChart>` shows or announces, for translation. Pass the ones you change as `strings`. */
export interface GanttStrings {
  /** Visible title and accessible name. */
  title: string;
  /** What kind of thing it is, said by screen readers in place of "application". */
  chart: string;
  /** Name of each state (legend, labels, tooltip, table). Give only the ones you change. */
  states: Record<ResourceState, string>;
  /** Table header of the resource column. */
  resource: string;
  zoomIn: string;
  zoomOut: string;
  resetZoom: string;
  /** The button that shows the table instead of the chart (a toggle). */
  showTable: string;
  /** Label of the "now" line. */
  now: string;
  /** Keyboard help, read when the chart gets focus. */
  keyboardHelp: string;
  /** Shown when there are no segments. */
  empty: string;
  /** A duration in seconds, as text. */
  duration: (seconds: number) => string;
  /** One segment, announced on Enter: resource, state name, from, to (as clock times) and duration (as text). */
  segment: (resource: string, state: string, from: string, to: string, duration: string) => string;
  /** Accessible description: how many resources over which period. */
  summary: (resources: number, from: string, to: string) => string;
  /** Note when the recorder dropped its oldest segments. */
  dropped: (n: number) => string;
  /** Language tag for numbers ("de-DE"); empty for the browser's. */
  locale: string;
}

const durationEn = (s: number): string => {
  const t = Math.max(0, s);
  if (t < 60) return `${+t.toFixed(1)} s`;
  if (t < 3600) return `${Math.floor(t / 60)} min ${Math.round(t % 60)} s`;
  return `${Math.floor(t / 3600)} h ${Math.round((t % 3600) / 60)} min`;
};

/** The English text. */
export const defaultGanttStrings: GanttStrings = {
  title: 'Resource states',
  chart: 'Gantt chart',
  states: {
    busy: 'Busy',
    blocked: 'Blocked',
    travel: 'Travel',
    starved: 'Starved',
    off: 'Off shift',
    idle: 'Idle',
    down: 'Down',
  },
  resource: 'Resource',
  zoomIn: 'Zoom in',
  zoomOut: 'Zoom out',
  resetZoom: 'Whole run',
  showTable: 'Table',
  now: 'now',
  keyboardHelp: 'Arrow keys move between resources and segments, Enter reads the segment, + and − zoom, 0 shows the whole run.',
  empty: 'No states recorded yet',
  duration: durationEn,
  segment: (r, s, a, b, d) => `${r}: ${s} from ${a} to ${b}, ${d}`,
  summary: (n, a, b) => `${n} resources from ${a} to ${b}`,
  dropped: (n) => `The oldest ${n} segments were dropped (maxSegments)`,
  locale: '',
};

function resolveGanttStrings(given: Partial<GanttStrings> | undefined): GanttStrings {
  if (given === undefined) return defaultGanttStrings;
  if (!given || typeof given !== 'object' || Array.isArray(given)) throw new TypeError(`<GanttChart>: strings must be an object of key: text, got ${shown(given)}`);
  for (const [k, x] of Object.entries(given)) {
    if (!(k in defaultGanttStrings)) {
      devWarnOnce(`openflow3d <GanttChart> strings: unknown string key "${k}": it is never shown`);
      continue;
    }
    const want = typeof defaultGanttStrings[k as keyof GanttStrings];
    if (x !== undefined && typeof x !== want) throw new TypeError(`<GanttChart>: strings.${k} must be ${want === 'function' ? 'a function' : want === 'object' ? 'an object of state: text' : 'text'}, got ${shown(x)}`);
  }
  // An entry left undefined (a translation missing that key) stays English.
  const set = (o: object | undefined) => Object.fromEntries(Object.entries(o ?? {}).filter(([, x]) => x !== undefined));
  return {
    ...defaultGanttStrings,
    ...set(given),
    states: { ...defaultGanttStrings.states, ...set(given.states) },
  };
}

/** State colours, validated as a set (dataviz palette checks) in light and in dark. */
const COLORS: Record<'light' | 'dark', Record<ResourceState, string>> = {
  light: {
    busy: '#257de0',
    blocked: '#f47230',
    travel: '#00b894',
    starved: '#f2a600',
    off: '#ee7fac',
    idle: '#6a4ce2',
    down: '#ec4647',
  },
  dark: {
    busy: '#338ced',
    blocked: '#e76624',
    travel: '#00a888',
    starved: '#d28e05',
    off: '#e24d8b',
    idle: '#9887ef',
    down: '#eb6263',
  },
};

export interface GanttChartProps {
  /** A `StateRecorder.log()` (or anything with its segments, resources and period). */
  log: Pick<StateLog, 'segments' | 'resources' | 'from' | 'to'> & Partial<Pick<StateLog, 'dropped' | 'summary'>>;
  /**
   * A vertical "now" line: a time in seconds, or 'view' to follow the time of
   * the view (`view` prop or the nearest `<OpenFlowView>`). Default: none.
   */
  now?: number | 'view';
  view?: ViewLike | null;
  /** Width in pixels. Default 640. */
  width?: number;
  /** Height of one row in pixels. Default 22. */
  rowHeight?: number;
  /** Width of the resource names column. Default 130. */
  labelWidth?: number;
  /** Light or dark colours. Default light. Each state's colour can also be set with `--of3d-state-<state>`. */
  theme?: 'light' | 'dark';
  /** Format a time for the axis, tooltip and table. Default hh:mm:ss. */
  formatTime?: (t: number) => string;
  /** Text for translation (English by default). */
  strings?: Partial<GanttStrings>;
  /** Start with the table instead of the chart. Default false (the table is always there for screen readers). */
  showTable?: boolean;
  /** Called with the segment Enter is pressed on, or that is clicked. */
  onSelect?: (segment: StateSegment) => void;
  className?: string;
  style?: CSSProperties;
}

const hidden: CSSProperties = {
  position: 'absolute',
  width: 1,
  height: 1,
  overflow: 'hidden',
  clip: 'rect(0 0 0 0)',
  whiteSpace: 'nowrap',
};
const AXIS = 22;
const MIN_SPAN = 1;

/** Steps for axis ticks, in seconds. */
const STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 10800, 21600, 43200, 86400];

interface Cursor {
  row: number;
  seg: number;
}

/**
 * One row per resource and a bar for each stretch of time in one state, from
 * `recordStates`. Wheel or the buttons zoom, dragging pans, hovering shows the
 * segment. With focus, the arrow keys move between rows and segments and
 * Enter reads the segment out. A table of time and share per state is always
 * there for screen readers, and can be shown instead of the chart.
 */
export function GanttChart(props: GanttChartProps): JSX.Element {
  const { log } = props;
  if (!log || !Array.isArray(log.segments) || !Array.isArray(log.resources)) throw new TypeError(`<GanttChart>: log must be a StateRecorder log (with segments and resources), got ${shown(log)}`);
  if (!Number.isFinite(log.from) || !Number.isFinite(log.to)) throw new RangeError(`<GanttChart>: log.from and log.to must be finite times, got ${log.from} and ${log.to}`);
  if (props.now !== undefined && props.now !== 'view' && !Number.isFinite(props.now)) throw new RangeError(`<GanttChart>: now must be a time in seconds or 'view', got ${shown(props.now)}`);
  if (props.theme !== undefined && props.theme !== 'light' && props.theme !== 'dark') throw new RangeError(`<GanttChart>: theme must be 'light' or 'dark', got ${shown(props.theme)}`);
  const w = pixels('<GanttChart>', 'width', props.width, 640);
  const rowH = pixels('<GanttChart>', 'rowHeight', props.rowHeight, 22);
  const labelW = pixels('<GanttChart>', 'labelWidth', props.labelWidth, 130);
  const t = useMemo(() => resolveGanttStrings(props.strings), [props.strings]);
  const fmt = props.formatTime ?? formatClock;
  const dark = props.theme === 'dark';
  const ink = dark ? 'var(--of3d-ink, #efefef)' : v.ink;
  const muted = dark ? 'var(--of3d-muted, #9c9c9c)' : v.muted;
  const line = dark ? 'var(--of3d-line, #303030)' : v.line;
  const surface = dark ? 'var(--of3d-panel, #191919)' : v.panel;
  // The kit's buttons, with dark ink and surface in the dark theme.
  const btn = (on: boolean): CSSProperties => (dark ? { ...button(on), background: on ? ink : 'transparent', color: on ? '#191919' : ink, borderColor: on ? ink : line } : button(on));
  const color = (s: ResourceState) => `var(--of3d-state-${s}, ${COLORS[dark ? 'dark' : 'light'][s]})`;
  // Label ink inside a fill: white, except dark on the yellow.
  const onFill = (s: ResourceState) => (s === 'starved' ? '#0b0b0b' : '#ffffff');

  const view = useView(props.view);
  const viewTime = useFrameValue(props.now === 'view' ? view : null, (x) => x.time, 100);
  const now = props.now === 'view' ? viewTime : props.now;

  const rows = useMemo(() => {
    const by = new Map<string, StateSegment[]>(log.resources.map((r) => [r, []]));
    for (const s of log.segments) by.get(s.resource)?.push(s);
    for (const list of by.values()) list.sort((a, b) => a.from - b.from);
    return log.resources.map((r) => ({ resource: r, segs: by.get(r)! }));
  }, [log.segments, log.resources]);
  const summary: StateSummary[] = useMemo(() => log.summary ?? summarizeStates(log), [log]);
  const present = useMemo(() => RESOURCE_STATES.filter((s) => log.segments.some((x) => x.state === s)), [log.segments]);

  // The time window shown; null follows the whole log as it grows.
  const [asked, setWin] = useState<[number, number] | null>(null);
  const full: [number, number] = [log.from, Math.max(log.to, log.from + MIN_SPAN)];
  const clampWin = (x0: number, x1: number): [number, number] | null => {
    const span = Math.min(full[1] - full[0], Math.max(MIN_SPAN, x1 - x0));
    if (span >= full[1] - full[0] - 1e-9) return null;
    const lo = Math.min(Math.max(x0, full[0]), full[1] - span);
    return [lo, lo + span];
  };
  // Inside the log as it is now: going back in time makes it shorter.
  const win = asked && clampWin(...asked);
  const [a, b] = win ?? full;
  const plotW = Math.max(40, w - labelW - 8);
  const sx = (x: number) => labelW + ((x - a) / (b - a)) * plotW;
  const [table, setTable] = useState(!!props.showTable);
  const [hover, setHover] = useState<Cursor | null>(null);
  const [cursor, setActive] = useState<Cursor | null>(null);
  const row = Math.min(cursor?.row ?? -1, rows.length - 1);
  const active: Cursor | null = row < 0 ? null : { row, seg: Math.max(0, Math.min(cursor!.seg, rows[row]!.segs.length - 1)) };
  const [focused, setFocused] = useState(false);
  const [said, setSaid] = useState('');
  const ids = { title: useId(), desc: useId(), tip: useId() };
  const svgRef = useRef<SVGSVGElement>(null);
  const drag = useRef<{ x: number; a: number; b: number } | null>(null);

  const zoom = (factor: number, at = (a + b) / 2) => setWin(clampWin(at - (at - a) * factor, at + (b - at) * factor));
  // Keep the latest zoom for the wheel listener, which is added once.
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const pos = useRef({ labelW, plotW, a, b });
  pos.current = { labelW, plotW, a, b };
  useEffect(() => {
    const el = svgRef.current;
    if (!el) return;
    // Not a React onWheel: that one is passive, so the page would scroll too.
    const onWheel = (e: WheelEvent) => {
      const p = pos.current;
      const x = e.clientX - el.getBoundingClientRect().left;
      if (x < p.labelW) return;
      e.preventDefault();
      zoomRef.current(Math.pow(1.2, Math.sign(e.deltaY)), p.a + ((x - p.labelW) / p.plotW) * (p.b - p.a));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [table, log.segments.length > 0]);

  const segAt = (c: Cursor | null) => (c ? rows[c.row]?.segs[c.seg] : undefined);
  const describe = (s: StateSegment) => t.segment(s.resource, t.states[s.state], fmt(s.from), fmt(s.to), t.duration(s.to - s.from));
  const show = (c: Cursor) => {
    setActive(c);
    const s = segAt(c);
    // Bring the segment into view, keeping the zoom.
    if (s && win && (s.to <= a || s.from >= b)) setWin(clampWin((s.from + s.to) / 2 - (b - a) / 2, (s.from + s.to) / 2 + (b - a) / 2));
  };
  const onKey = (e: KeyboardEvent) => {
    if (!rows.length) return;
    const cur = active ?? {
      row: 0,
      seg: Math.max(
        0,
        rows[0]!.segs.findIndex((s) => s.to > a),
      ),
    };
    const segs = rows[cur.row]!.segs;
    const mid = (() => {
      const s = segs[cur.seg];
      return s ? (Math.max(s.from, a) + Math.min(s.to, b)) / 2 : (a + b) / 2;
    })();
    const inRow = (r: number) => {
      const list = rows[r]!.segs;
      const i = list.findIndex((s) => s.from <= mid && s.to > mid);
      return { row: r, seg: i >= 0 ? i : Math.max(0, list.length - 1) };
    };
    let next: Cursor | null = null;
    switch (e.key) {
      case 'ArrowRight':
        next = active ? { row: cur.row, seg: Math.min(segs.length - 1, cur.seg + 1) } : cur;
        break;
      case 'ArrowLeft':
        next = active ? { row: cur.row, seg: Math.max(0, cur.seg - 1) } : cur;
        break;
      case 'ArrowDown':
        next = active ? inRow(Math.min(rows.length - 1, cur.row + 1)) : cur;
        break;
      case 'ArrowUp':
        next = active ? inRow(Math.max(0, cur.row - 1)) : cur;
        break;
      case 'Home':
        next = { row: cur.row, seg: 0 };
        break;
      case 'End':
        next = { row: cur.row, seg: Math.max(0, segs.length - 1) };
        break;
      case 'Enter':
      case ' ': {
        const s = segAt(cur);
        if (!active) setActive(cur);
        if (s) {
          // A changed text each time, so the same segment is read again.
          setSaid((p) => (p === describe(s) ? `${describe(s)} ` : describe(s)));
          props.onSelect?.(s);
        }
        break;
      }
      case '+':
      case '=':
        zoom(1 / 1.5, segAt(cur) ? mid : undefined);
        break;
      case '-':
      case '_':
        zoom(1.5);
        break;
      case '0':
        setWin(null);
        break;
      case 'Escape':
        setActive(null);
        break;
      default:
        return;
    }
    e.preventDefault();
    if (next) show(next);
  };

  const onDown = (e: PointerEvent<SVGSVGElement>) => {
    drag.current = { x: e.clientX, a, b };
    (e.currentTarget as Element & { setPointerCapture?: (id: number) => void }).setPointerCapture?.(e.pointerId);
  };
  const onMove = (e: PointerEvent<SVGSVGElement>) => {
    const d = drag.current;
    if (!d || !e.buttons) return;
    const dt = ((d.x - e.clientX) / plotW) * (d.b - d.a);
    if (Math.abs(e.clientX - d.x) > 2) setWin(clampWin(d.a + dt, d.b + dt));
  };

  const showNow = now !== undefined && now >= a && now <= b;
  // Room under the rows for the "now" label.
  const h = AXIS + rows.length * rowH + (showNow ? 16 : 4);
  const ticks = useMemo(() => {
    const span = b - a;
    const step = STEPS.find((s) => (s / span) * plotW >= 70) ?? Math.ceil(span / 86400) * 86400;
    const out: number[] = [];
    for (let x = Math.ceil(a / step) * step; x <= b + 1e-9 && out.length < 50; x += step) out.push(x);
    return out;
  }, [a, b, plotW]);

  const tip = hover ?? (focused ? active : null);
  const tipSeg = segAt(tip);
  const loc = t.locale || undefined;
  const pct = (x: number) => `${(x * 100).toLocaleString(loc, { maximumFractionDigits: 1 })}%`;
  const label = t.title;
  const box: CSSProperties = {
    ...(props.className ? {} : panel),
    ...(dark && !props.className ? { background: surface, color: ink, borderColor: line } : {}),
    position: 'relative',
    width: w,
    boxSizing: 'content-box',
    ...props.style,
  };

  const tableEl = (
    <table
      style={
        table
          ? {
              borderCollapse: 'collapse',
              fontVariantNumeric: 'tabular-nums',
              width: '100%',
            }
          : hidden
      }
    >
      <caption style={hidden}>{`${label}: ${t.summary(rows.length, fmt(log.from), fmt(log.to))}`}</caption>
      <thead>
        <tr>
          <th
            scope="col"
            style={{
              textAlign: 'left',
              padding: '2px 6px',
              borderBottom: `1px solid ${line}`,
            }}
          >
            {t.resource}
          </th>
          {RESOURCE_STATES.map((s) => (
            <th
              key={s}
              scope="col"
              style={{
                textAlign: 'right',
                padding: '2px 6px',
                borderBottom: `1px solid ${line}`,
              }}
            >
              {t.states[s]}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {summary.map((r) => (
          <tr key={r.resource}>
            <th
              scope="row"
              style={{
                textAlign: 'left',
                padding: '2px 6px',
                fontWeight: 'normal',
              }}
            >
              {r.resource}
            </th>
            {RESOURCE_STATES.map((s) => (
              <td
                key={s}
                style={{
                  textAlign: 'right',
                  padding: '2px 6px',
                  color: r.time[s] ? ink : muted,
                }}
              >
                {r.time[s] ? `${t.duration(r.time[s])} (${pct(r.share[s])})` : '–'}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );

  return (
    <div className={props.className} style={box} data-theme={dark ? 'dark' : 'light'}>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          marginBottom: 6,
          flexWrap: 'wrap',
        }}
      >
        <strong id={ids.title} style={{ marginRight: 'auto' }}>
          {label}
        </strong>
        {table ? null : (
          <>
            <button type="button" style={btn(false)} onClick={() => zoom(1 / 1.5)} aria-label={t.zoomIn}>
              +
            </button>
            <button type="button" style={btn(false)} onClick={() => zoom(1.5)} aria-label={t.zoomOut}>
              −
            </button>
            <button type="button" style={btn(false)} onClick={() => setWin(null)} disabled={!win}>
              {t.resetZoom}
            </button>
          </>
        )}
        <button type="button" style={btn(table)} aria-pressed={table} onClick={() => setTable((x) => !x)}>
          {t.showTable}
        </button>
      </div>
      {present.length ? (
        <ul
          style={{
            listStyle: 'none',
            margin: '0 0 6px',
            padding: 0,
            display: 'flex',
            gap: 12,
            flexWrap: 'wrap',
            color: muted,
            fontSize: '0.92em',
          }}
          aria-label={label}
        >
          {present.map((s) => (
            <li key={s} style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              <span
                aria-hidden="true"
                style={{
                  width: 10,
                  height: 10,
                  borderRadius: 2,
                  background: color(s),
                  display: 'inline-block',
                }}
              />
              {t.states[s]}
            </li>
          ))}
        </ul>
      ) : null}
      {log.dropped ? <div style={{ color: muted, fontSize: '0.92em', marginBottom: 4 }}>{t.dropped(log.dropped)}</div> : null}
      {table ? null : !log.segments.length ? (
        <div style={{ color: muted, padding: '12px 0' }}>{t.empty}</div>
      ) : (
        <div style={{ position: 'relative' }}>
          <svg
            ref={svgRef}
            width={w}
            height={h}
            role="application"
            aria-roledescription={t.chart}
            aria-labelledby={ids.title}
            aria-describedby={ids.desc}
            tabIndex={0}
            style={{
              display: 'block',
              outline: focused ? `2px solid ${v.accent}` : 'none',
              touchAction: 'none',
              cursor: drag.current ? 'grabbing' : 'default',
            }}
            onKeyDown={onKey}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            onPointerDown={onDown}
            onPointerMove={onMove}
            onPointerUp={() => (drag.current = null)}
            onPointerLeave={() => setHover(null)}
          >
            <desc id={ids.desc}>{`${t.summary(rows.length, fmt(log.from), fmt(log.to))}. ${t.keyboardHelp}`}</desc>
            <defs>
              <clipPath id={`${ids.tip}-clip`}>
                <rect x={labelW} y={0} width={plotW} height={h} />
              </clipPath>
            </defs>
            {ticks.map((x) => (
              <g key={x}>
                <line x1={sx(x)} x2={sx(x)} y1={AXIS - 4} y2={h - 4} stroke={line} strokeWidth={1} />
                <text x={sx(x)} y={AXIS - 8} textAnchor="middle" fontSize={10} fill={muted} style={{ fontVariantNumeric: 'tabular-nums' }}>
                  {fmt(x)}
                </text>
              </g>
            ))}
            {rows.map((r, i) => {
              const y = AXIS + i * rowH;
              let lastPx = -Infinity;
              return (
                <g key={r.resource} data-row={r.resource}>
                  <text x={labelW - 8} y={y + rowH / 2 + 4} textAnchor="end" fontSize={11} fill={ink}>
                    {r.resource.length > 22 ? `${r.resource.slice(0, 21)}…` : r.resource}
                  </text>
                  <g clipPath={`url(#${ids.tip}-clip)`}>
                    {r.segs.map((s, k) => {
                      if (s.to <= a || s.from >= b) return null;
                      const x0 = sx(Math.max(s.from, a));
                      const x1 = sx(Math.min(s.to, b));
                      // Many segments in one pixel: draw the first, so the row stays fast.
                      if (x1 - x0 < 1 && Math.floor(x0) === lastPx) return null;
                      lastPx = Math.floor(x0);
                      // A 2px surface gap between neighbouring fills, when there is room.
                      const gap = x1 - x0 > 4 ? 1 : 0;
                      const on = active?.row === i && active.seg === k;
                      const name = t.states[s.state];
                      const fits = x1 - x0 - 8 > name.length * 6;
                      return (
                        <g key={k} onPointerEnter={() => setHover({ row: i, seg: k })} onClick={() => (setActive({ row: i, seg: k }), props.onSelect?.(s))} data-state={s.state}>
                          <rect x={x0 + gap} y={y + 3} width={Math.max(0.5, x1 - x0 - 2 * gap)} height={rowH - 6} rx={Math.min(3, (x1 - x0) / 2)} fill={color(s.state)} stroke={on ? ink : 'none'} strokeWidth={on ? 2 : 0} />
                          {fits ? (
                            <text x={x0 + 5} y={y + rowH / 2 + 4} fontSize={10} fill={onFill(s.state)} pointerEvents="none">
                              {name}
                            </text>
                          ) : null}
                        </g>
                      );
                    })}
                  </g>
                </g>
              );
            })}
            {showNow && now !== undefined ? (
              <g pointerEvents="none" data-now={now}>
                <line x1={sx(now)} x2={sx(now)} y1={AXIS - 4} y2={h - 14} stroke={ink} strokeWidth={1.5} strokeDasharray="4 3" />
                <text x={sx(now)} y={h - 3} textAnchor="middle" fontSize={10} fill={ink}>
                  {t.now}
                </text>
              </g>
            ) : null}
          </svg>
          {tipSeg && tip ? (
            <div
              id={ids.tip}
              role="tooltip"
              style={{
                position: 'absolute',
                left: Math.min(Math.max(0, sx(Math.max(tipSeg.from, a))), w - 200),
                top: AXIS + (tip.row + 1) * rowH,
                background: dark ? '#efefef' : v.ink,
                color: dark ? '#191919' : '#fff',
                borderRadius: 6,
                padding: '4px 8px',
                fontSize: '0.92em',
                pointerEvents: 'none',
                maxWidth: 260,
                zIndex: 1,
              }}
            >
              <div>
                <strong>{tipSeg.resource}</strong> · {t.states[tipSeg.state]}
              </div>
              <div style={{ fontVariantNumeric: 'tabular-nums' }}>
                {fmt(tipSeg.from)} – {fmt(tipSeg.to)} · {t.duration(tipSeg.to - tipSeg.from)}
              </div>
            </div>
          ) : null}
        </div>
      )}
      {tableEl}
      <div aria-live="polite" style={hidden}>
        {said}
      </div>
    </div>
  );
}
