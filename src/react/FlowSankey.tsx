import type { JSX } from 'react';
import { type CSSProperties, type KeyboardEvent, useId, useMemo, useState } from 'react';
import { devWarnOnce } from '../core/dev.js';
import { type SankeyFlow, type SankeyFlowLink, type SankeyFlowNode, SANKEY_OTHER, sankeyLayout } from '../data/sankey.js';
import { button, panel, pixels, shown, v } from './styles.js';

/** Every piece of text `<FlowSankey>` shows or announces, for translation. Pass the ones you change as `strings`. */
export interface FlowSankeyStrings {
  /** Visible title and accessible name. */
  title: string;
  /** What kind of thing it is, said by screen readers in place of "application". */
  chart: string;
  /** Name of the box of small flows. */
  other: string;
  /** Table headers. */
  box: string;
  source: string;
  target: string;
  loads: string;
  in: string;
  out: string;
  ended: string;
  left: string;
  /** The button that shows the tables instead of the diagram (a toggle). */
  showTable: string;
  /** Keyboard help, read when the diagram gets focus. */
  keyboardHelp: string;
  /** Shown when there are no loads. */
  empty: string;
  /** A number of loads, as text. */
  count: (n: number) => string;
  /** A box, announced on Enter and shown on hover: name, loads in, on, ended here, left the building here. */
  node: (name: string, into: string, on: string, ended: string, left: string) => string;
  /** A link: from, to, loads, and its share of what left the source (0 to 1). */
  link: (from: string, to: string, loads: string, share: string) => string;
  /** Accessible description: boxes, loads and how many left. */
  summary: (boxes: number, loads: string, left: string) => string;
  /** Language tag for numbers ("de-DE"); empty for the browser's. */
  locale: string;
}

/** The English text. */
export const defaultFlowSankeyStrings: FlowSankeyStrings = {
  title: 'Where loads went',
  chart: 'Sankey diagram',
  other: 'Other',
  box: 'Box',
  source: 'From',
  target: 'To',
  loads: 'Loads',
  in: 'In',
  out: 'On',
  ended: 'Ended here',
  left: 'Left here',
  showTable: 'Table',
  keyboardHelp: 'Up and down move between boxes in a column, left and right between columns, Enter reads the box and where its loads went.',
  empty: 'No loads in this period',
  count: (n) => `${n.toLocaleString()} ${n === 1 ? 'load' : 'loads'}`,
  node: (name, a, b, c, d) => `${name}: ${a} in, ${b} on, ${c} ended here, ${d} left the building here`,
  link: (a, b, n, s) => `${a} to ${b}: ${n} (${s} of what left ${a})`,
  summary: (n, a, b) => `${n} boxes, ${a}, ${b} left the building`,
  locale: '',
};

function resolveStrings(given: Partial<FlowSankeyStrings> | undefined): FlowSankeyStrings {
  if (given === undefined) return defaultFlowSankeyStrings;
  if (!given || typeof given !== 'object' || Array.isArray(given)) throw new TypeError(`<FlowSankey>: strings must be an object of key: text, got ${shown(given)}`);
  const out: Record<string, unknown> = { ...defaultFlowSankeyStrings };
  for (const [k, x] of Object.entries(given)) {
    if (!(k in defaultFlowSankeyStrings)) {
      devWarnOnce(`openflow3d <FlowSankey> strings: unknown string key "${k}": it is never shown`);
      continue;
    }
    if (x === undefined) continue;
    const want = typeof defaultFlowSankeyStrings[k as keyof FlowSankeyStrings];
    if (typeof x !== want) throw new TypeError(`<FlowSankey>: strings.${k} must be ${want === 'function' ? 'a function' : 'text'}, got ${shown(x)}`);
    out[k] = x;
  }
  return out as unknown as FlowSankeyStrings;
}

/** Box colours, the same validated set as the Gantt chart's states, light and dark. "Other" is grey. */
const COLORS = {
  light: ['#257de0', '#00b894', '#f47230', '#6a4ce2', '#f2a600', '#ee7fac', '#ec4647'],
  dark: ['#338ced', '#00a888', '#e76624', '#9887ef', '#d28e05', '#e24d8b', '#eb6263'],
};

export interface FlowSankeyProps {
  /** What `flowSankey` (`openflow3d/data`) returns. */
  flow: SankeyFlow;
  /** Width in pixels. Default 640. */
  width?: number;
  /** Height of the boxes in pixels; loops back are drawn below. Default 320. */
  height?: number;
  /** Width of a box in pixels. Default 14. */
  nodeWidth?: number;
  /** Space between boxes in a column. Default 12. */
  nodePadding?: number;
  /** Rounds of moving boxes to make fewer links cross (`sankeyLayout`). Default 8. */
  iterations?: number;
  /** Light or dark colours. Default light. Box colours can be set with `--of3d-sankey-0` … `--of3d-sankey-6`. */
  theme?: 'light' | 'dark';
  /** Names to show for box ids (`{ 'pick-1': 'Pick 1' }`). Default the ids. */
  names?: Readonly<Record<string, string>>;
  /** Text for translation (English by default). */
  strings?: Partial<FlowSankeyStrings>;
  /** Start with the tables instead of the diagram. Default false (they are always there for screen readers). */
  showTable?: boolean;
  /** Called with the box Enter is pressed on or that is clicked, or the link clicked. */
  onSelect?: (what: { node: SankeyFlowNode } | { link: SankeyFlowLink }) => void;
  className?: string;
  style?: CSSProperties;
}

const hidden: CSSProperties = { position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' };
const LABEL = 6;

type Hover = { node: number } | { link: number };

/**
 * Where loads went, from `flowSankey`: boxes in the order loads reach them,
 * as tall as the loads through them, and bands between them as wide as the
 * loads moved. Hovering a box or a band shows its figures. With focus, the
 * arrow keys move between boxes and Enter reads a box and where its loads
 * went. Tables of the boxes and the links are always there for screen
 * readers, and can be shown instead of the diagram.
 */
export function FlowSankey(props: FlowSankeyProps): JSX.Element {
  const { flow } = props;
  if (!flow || !Array.isArray(flow.nodes) || !Array.isArray(flow.links)) throw new TypeError(`<FlowSankey>: flow must be what flowSankey returns (nodes and links), got ${shown(flow)}`);
  if (props.theme !== undefined && props.theme !== 'light' && props.theme !== 'dark') throw new RangeError(`<FlowSankey>: theme must be 'light' or 'dark', got ${shown(props.theme)}`);
  if (props.names !== undefined && (!props.names || typeof props.names !== 'object' || Array.isArray(props.names))) throw new TypeError(`<FlowSankey>: names must be an object of id: name, got ${shown(props.names)}`);
  const w = pixels('<FlowSankey>', 'width', props.width, 640);
  const hBoxes = pixels('<FlowSankey>', 'height', props.height, 320);
  const t = useMemo(() => resolveStrings(props.strings), [props.strings]);
  const dark = props.theme === 'dark';
  const ink = dark ? 'var(--of3d-ink, #efefef)' : v.ink;
  const muted = dark ? 'var(--of3d-muted, #9c9c9c)' : v.muted;
  const line = dark ? 'var(--of3d-line, #303030)' : v.line;
  const surface = dark ? 'var(--of3d-panel, #191919)' : v.panel;
  const btn = (on: boolean): CSSProperties => (dark ? { ...button(on), background: on ? ink : 'transparent', color: on ? '#191919' : ink, borderColor: on ? ink : line } : button(on));
  const loc = t.locale || undefined;
  const num = (n: number) => n.toLocaleString(loc);
  const pct = (x: number) => `${(x * 100).toLocaleString(loc, { maximumFractionDigits: 1 })}%`;
  const nameOf = (id: string) => (id === SANKEY_OTHER && flow.nodes.some((n) => n.id === id && n.members) ? t.other : props.names && Object.hasOwn(props.names, id) ? props.names[id]! : id);

  const layout = useMemo(
    () => sankeyLayout(flow, { width: Math.max(40, w), height: hBoxes, nodeWidth: props.nodeWidth, nodePadding: props.nodePadding, iterations: props.iterations }),
    [flow, w, hBoxes, props.nodeWidth, props.nodePadding, props.iterations],
  );
  const color = (i: number) => {
    if (flow.nodes[i]!.members) return dark ? '#8a8a8a' : '#9aa3ad';
    const k = i % COLORS.light.length;
    return `var(--of3d-sankey-${k}, ${COLORS[dark ? 'dark' : 'light'][k]})`;
  };
  const index = useMemo(() => new Map(flow.nodes.map((n, i) => [n.id, i])), [flow.nodes]);
  // Keyboard order: column by column, top to bottom.
  const cols = useMemo(() => {
    const out: number[][] = Array.from({ length: layout.columns }, () => []);
    layout.nodes.forEach((n, i) => out[n.column]!.push(i));
    for (const c of out) c.sort((a, b) => layout.nodes[a]!.y0 - layout.nodes[b]!.y0);
    return out.filter((c) => c.length);
  }, [layout]);

  const [table, setTable] = useState(!!props.showTable);
  const [hover, setHover] = useState<Hover | null>(null);
  const [active, setActive] = useState<number | null>(null);
  const [focused, setFocused] = useState(false);
  const [said, setSaid] = useState('');
  const ids = { title: useId(), desc: useId() };

  const describeNode = (i: number) => {
    const n = flow.nodes[i]!;
    return t.node(nameOf(n.id), t.count(n.in), t.count(n.out), t.count(n.ended), t.count(n.left));
  };
  const describeLink = (l: SankeyFlowLink) => {
    const s = flow.nodes[index.get(l.source)!]!;
    return t.link(nameOf(l.source), nameOf(l.target), t.count(l.value), pct(s.out ? l.value / s.out : 0));
  };
  const onKey = (e: KeyboardEvent) => {
    if (!cols.length) return;
    const where = active === null ? null : cols.findIndex((c) => c.includes(active));
    let next: number | null = null;
    if (where === null || where < 0) {
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'Enter', ' '].includes(e.key)) next = cols[0]![0]!;
    } else {
      const c = cols[where]!;
      const k = c.indexOf(active!);
      const mid = (i: number) => (layout.nodes[i]!.y0 + layout.nodes[i]!.y1) / 2;
      const nearest = (list: number[]) => list.reduce((b, i) => (Math.abs(mid(i) - mid(active!)) < Math.abs(mid(b) - mid(active!)) ? i : b), list[0]!);
      switch (e.key) {
        case 'ArrowDown':
          next = c[Math.min(c.length - 1, k + 1)]!;
          break;
        case 'ArrowUp':
          next = c[Math.max(0, k - 1)]!;
          break;
        case 'ArrowRight':
          next = nearest(cols[Math.min(cols.length - 1, where + 1)]!);
          break;
        case 'ArrowLeft':
          next = nearest(cols[Math.max(0, where - 1)]!);
          break;
        case 'Home':
          next = cols[0]![0]!;
          break;
        case 'End':
          next = cols[cols.length - 1]![0]!;
          break;
        case 'Enter':
        case ' ': {
          const n = flow.nodes[active!]!;
          const outs = flow.links.filter((l) => l.source === n.id).map(describeLink);
          const text = [describeNode(active!), ...outs].join('. ');
          // A changed text each time, so the same box is read again.
          setSaid((p) => (p === text ? `${text} ` : text));
          props.onSelect?.({ node: n });
          break;
        }
        case 'Escape':
          setActive(null);
          e.preventDefault();
          return;
        default:
          return;
      }
    }
    e.preventDefault();
    if (next !== null) setActive(next);
  };

  const shownHover = hover ?? (focused && active !== null ? { node: active } : null);
  const lit = (li: number) => {
    if (!shownHover) return false;
    if ('link' in shownHover) return shownHover.link === li;
    const id = flow.nodes[shownHover.node]!.id;
    return flow.links[li]!.source === id || flow.links[li]!.target === id;
  };
  const tipText = !shownHover ? null : 'link' in shownHover ? describeLink(flow.links[shownHover.link]!) : describeNode(shownHover.node);
  const tipAt = (() => {
    if (!shownHover) return { x: 0, y: 0 };
    if ('link' in shownHover) {
      const l = layout.links[shownHover.link]!;
      const s = layout.nodes[index.get(l.source)!]!;
      const d = layout.nodes[index.get(l.target)!]!;
      return { x: (s.x1 + d.x0) / 2, y: l.back ? layout.height : (l.y0 + l.y1) / 2 + l.width / 2 };
    }
    const n = layout.nodes[shownHover.node]!;
    return { x: n.x0, y: n.y1 };
  })();
  const lastCol = layout.columns - 1;
  const box: CSSProperties = {
    ...(props.className ? {} : panel),
    ...(dark && !props.className ? { background: surface, color: ink, borderColor: line } : {}),
    position: 'relative',
    width: w,
    boxSizing: 'content-box',
    ...props.style,
  };
  const th: CSSProperties = { textAlign: 'right', padding: '2px 6px', borderBottom: `1px solid ${line}` };
  const td: CSSProperties = { textAlign: 'right', padding: '2px 6px' };
  const rowHead: CSSProperties = { textAlign: 'left', padding: '2px 6px', fontWeight: 'normal' };
  const tableStyle: CSSProperties = table ? { borderCollapse: 'collapse', fontVariantNumeric: 'tabular-nums', width: '100%', marginBottom: 8 } : hidden;
  const summary = t.summary(flow.nodes.length, t.count(flow.loads), num(flow.left));

  return (
    <div className={props.className} style={box} data-theme={dark ? 'dark' : 'light'}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6 }}>
        <strong id={ids.title} style={{ marginRight: 'auto' }}>
          {t.title}
        </strong>
        <button type="button" style={btn(table)} aria-pressed={table} onClick={() => setTable((x) => !x)}>
          {t.showTable}
        </button>
      </div>
      {table ? null : !flow.nodes.length ? (
        <div style={{ color: muted, padding: '12px 0' }}>{t.empty}</div>
      ) : (
        <div style={{ position: 'relative' }}>
          <svg
            width={w}
            height={layout.height}
            role="application"
            aria-roledescription={t.chart}
            aria-labelledby={ids.title}
            aria-describedby={ids.desc}
            tabIndex={0}
            style={{ display: 'block', overflow: 'visible', outline: focused ? `2px solid ${v.accent}` : 'none' }}
            onKeyDown={onKey}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            onPointerLeave={() => setHover(null)}
          >
            <desc id={ids.desc}>{`${summary}. ${t.keyboardHelp}`}</desc>
            <g fill="none">
              {layout.links.map((l, i) => (
                <path
                  key={`${l.source}>${l.target}`}
                  d={l.path}
                  stroke={color(index.get(l.source)!)}
                  strokeOpacity={lit(i) ? 0.7 : dark ? 0.4 : 0.32}
                  strokeWidth={Math.max(1, l.width)}
                  data-link={`${l.source}>${l.target}`}
                  data-value={l.value}
                  onPointerEnter={() => setHover({ link: i })}
                  onClick={() => props.onSelect?.({ link: flow.links[i]! })}
                />
              ))}
            </g>
            {layout.nodes.map((n, i) => {
              const right = n.column < lastCol || layout.columns === 1;
              const on = active === i;
              return (
                <g key={n.id} data-node={n.id} onPointerEnter={() => setHover({ node: i })} onClick={() => (setActive(i), props.onSelect?.({ node: flow.nodes[i]! }))}>
                  <rect x={n.x0} y={n.y0} width={n.x1 - n.x0} height={Math.max(1, n.y1 - n.y0)} fill={color(i)} rx={2} stroke={on ? ink : 'none'} strokeWidth={on ? 2 : 0} />
                  <text x={right ? n.x1 + LABEL : n.x0 - LABEL} y={(n.y0 + n.y1) / 2 + 4} textAnchor={right ? 'start' : 'end'} fontSize={11} fill={ink} pointerEvents="none" style={{ paintOrder: 'stroke', stroke: dark ? '#191919' : '#ffffff', strokeWidth: 3, strokeLinejoin: 'round' }}>
                    {`${nameOf(n.id)} · ${num(n.value)}`}
                  </text>
                </g>
              );
            })}
          </svg>
          {tipText ? (
            <div
              role="tooltip"
              style={{
                position: 'absolute',
                left: Math.min(Math.max(0, tipAt.x), w - 220),
                top: tipAt.y + 4,
                background: dark ? '#efefef' : v.ink,
                color: dark ? '#191919' : '#fff',
                borderRadius: 6,
                padding: '4px 8px',
                fontSize: '0.92em',
                pointerEvents: 'none',
                maxWidth: 260,
                zIndex: 1,
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              {tipText}
            </div>
          ) : null}
        </div>
      )}
      <table style={tableStyle}>
        <caption style={hidden}>{`${t.title}: ${summary}`}</caption>
        <thead>
          <tr>
            <th scope="col" style={{ ...th, textAlign: 'left' }}>
              {t.box}
            </th>
            {[t.in, t.out, t.ended, t.left].map((x) => (
              <th key={x} scope="col" style={th}>
                {x}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {flow.nodes.map((n) => (
            <tr key={n.id}>
              <th scope="row" style={rowHead}>
                {nameOf(n.id)}
              </th>
              {[n.in, n.out, n.ended, n.left].map((x, k) => (
                <td key={k} style={{ ...td, color: x ? ink : muted }}>
                  {num(x)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <table style={tableStyle}>
        <caption style={hidden}>{`${t.title}: ${t.source} – ${t.target}`}</caption>
        <thead>
          <tr>
            <th scope="col" style={{ ...th, textAlign: 'left' }}>
              {t.source}
            </th>
            <th scope="col" style={{ ...th, textAlign: 'left' }}>
              {t.target}
            </th>
            <th scope="col" style={th}>
              {t.loads}
            </th>
          </tr>
        </thead>
        <tbody>
          {flow.links.map((l) => (
            <tr key={`${l.source}>${l.target}`}>
              <th scope="row" style={rowHead}>
                {nameOf(l.source)}
              </th>
              <td style={{ ...td, textAlign: 'left' }}>{nameOf(l.target)}</td>
              <td style={td}>{num(l.value)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div aria-live="polite" style={hidden}>
        {said}
      </div>
    </div>
  );
}
