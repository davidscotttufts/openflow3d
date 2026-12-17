import { type CSSProperties, type JSX, useId, useState } from 'react';
import { muted, panel, v } from '../../react/styles.js';
import { STOCK_COLORS } from '../stock-look.js';
import { type AisleStock, type StockCell, stockState } from '../stock.js';
import { type SiteProps, css, useSite, useStrings } from './common.js';

export interface StockViewStrings {
  title: string;
  /** Label of the field to choose an item. */
  item: string;
  left: string;
  right: string;
  stored: string;
  /** Held back; with an item chosen, of that item. */
  held: string;
  empty: string;
  /** Places filled, in all and free. */
  fill: (stored: number, places: number, free: number) => string;
  heldFor: (n: number, reason: string) => string;
  /** The item chosen: its loads, those held back, and in how many aisles. */
  found: (item: string, stored: number, held: number, aisles: number) => string;
  /** Of one side of an aisle, for who can't see it. */
  side: (aisle: string, side: string, stored: number, places: number, item: number | undefined) => string;
  none: string;
}

export const defaultStockViewStrings: StockViewStrings = {
  title: 'Stock',
  item: 'Find an item',
  left: 'Left',
  right: 'Right',
  stored: 'In stock',
  held: 'Held back',
  empty: 'Free',
  fill: (stored, places, free) => `${Math.round((100 * stored) / Math.max(1, places))}% full: ${stored} of ${places} places, ${free} free`,
  heldFor: (n, reason) => `${n} ${reason}`,
  found: (item, stored, held, aisles) => (stored ? `${item}: ${stored} in stock${held ? `, ${held} of them held back` : ''}, in ${aisles} ${aisles === 1 ? 'aisle' : 'aisles'}` : `${item} isn't in stock`),
  side: (aisle, side, stored, places, item) => `${aisle}, ${side}: ${stored} of ${places} places filled${item === undefined ? '' : `, ${item} with the item chosen`}`,
  none: 'No storage aisles',
};

export interface StockViewProps extends SiteProps {
  /** The item that stands out. Leave it out and the view keeps it itself. */
  item?: string | null;
  /** Called when another item is chosen, or none (undefined). */
  onItem?: (item: string | undefined) => void;
  strings?: Partial<StockViewStrings>;
  className?: string;
  style?: CSSProperties;
}

/** Cells drawn at most each way; a bigger rack has several bays or levels in one. */
const ACROSS = 60;
const UP = 24;

const FILL = { stock: css(STOCK_COLORS.stock), item: css(STOCK_COLORS.item), held: css(STOCK_COLORS.held), faded: css(STOCK_COLORS.faded) };

/** One side of an aisle: a box per place, filled as far as its places are. */
function Side({ a, cells, chosen, label, hatch }: { a: AisleStock; cells: StockCell[]; chosen: boolean; label: string; hatch: string }): JSX.Element {
  const nx = Math.ceil(a.bays / ACROSS);
  const ny = Math.ceil(a.levels / UP);
  const w = Math.ceil(a.bays / nx);
  const h = Math.ceil(a.levels / ny);
  const boxes: JSX.Element[] = [];
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let [places, stored, held, item] = [0, 0, 0, 0];
      for (let l = y * ny; l < Math.min(a.levels, (y + 1) * ny); l++)
        for (let b = x * nx; b < Math.min(a.bays, (x + 1) * nx); b++) {
          const c = cells[l * a.bays + b]!;
          places += a.depth;
          stored += c.stored;
          held += chosen ? c.itemHeld : c.held;
          item += c.item;
        }
      const top = (h - 1 - y) * 10;
      // From the bottom: what is held back, what is looked for, then the rest.
      const first = chosen ? item : held;
      const bar = (from: number, n: number, fill: string, key: string) => (n ? <rect key={key} x={x * 10 + 1} width={8} y={top + 9 - (8 * (from + n)) / places} height={(8 * n) / places} fill={fill} /> : null);
      boxes.push(
        <g key={`${x} ${y}`}>
          <rect x={x * 10 + 1} y={top + 1} width={8} height={8} fill="none" stroke={v.line} strokeWidth={0.8} />
          {bar(first, stored - first, chosen ? FILL.faded : FILL.stock, 'rest')}
          {bar(held, first - held, FILL.item, 'item')}
          {bar(0, held, `url(#${hatch})`, 'held')}
        </g>,
      );
    }
  return (
    <svg role="img" aria-label={label} viewBox={`0 0 ${w * 10} ${h * 10}`} style={{ display: 'block', width: '100%', maxWidth: w * 16, height: 'auto' }}>
      <defs>
        <pattern id={hatch} width={3} height={3} patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <rect width={3} height={3} fill={FILL.held} />
          <rect width={1} height={3} fill="#fff" opacity={0.55} />
        </pattern>
      </defs>
      {boxes}
    </svg>
  );
}

/**
 * The storage aisles seen from the aisle: a box for every place, filled if
 * there is a load in it. Stock held back (damaged, say) is hatched. Choose an
 * item and it stands out from the rest.
 */
export function StockView(props: StockViewProps): JSX.Element {
  const t = useStrings('StockView', defaultStockViewStrings, props.strings);
  const [own, setOwn] = useState('');
  const item = (props.item === undefined ? own : props.item) || undefined;
  const [typed, setTyped] = useState<string | null>(null);
  const id = useId();
  const s = useSite('StockView', props, (site) => stockState(site, { item }));
  const choose = (x: string) => {
    setTyped(x);
    // While it is being typed it is no item yet.
    const next = x === '' ? '' : s.items.some((i) => i.sku === x) ? x : undefined;
    if (next === undefined || next === (item ?? '')) return;
    setOwn(next);
    props.onItem?.(next || undefined);
  };
  const found = item === undefined ? undefined : s.items.find((i) => i.sku === item);
  const sum = (k: StockCell[], f: (c: StockCell) => number) => k.reduce((n, c) => n + f(c), 0);
  const key = (text: string, style: CSSProperties) => (
    <span>
      <span aria-hidden="true" style={{ display: 'inline-block', width: 11, height: 11, marginRight: 5, verticalAlign: -1, boxSizing: 'border-box', ...style }} />
      {text}
    </span>
  );
  return (
    <section aria-label={t.title} className={props.className} style={props.className ? props.style : { ...panel, ...props.style }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <h3 style={{ margin: 0, fontSize: 14 }}>{t.title}</h3>
        {s.items.length ? (
          <label style={{ marginLeft: 'auto' }}>
            {t.item}{' '}
            <input type="search" list={`${id}i`} value={typed ?? item ?? ''} onChange={(e) => choose(e.target.value)} onBlur={() => setTyped(null)} style={{ font: 'inherit', padding: '3px 6px', border: `1px solid ${v.line}`, borderRadius: 6, width: 130 }} />
            <datalist id={`${id}i`}>
              {s.items.map((i) => (
                <option key={i.sku} value={i.sku} />
              ))}
            </datalist>
          </label>
        ) : null}
      </div>
      {s.aisles.length ? (
        <>
          <div style={{ ...muted, display: 'flex', gap: 14, flexWrap: 'wrap', margin: '6px 0' }}>
            {item === undefined ? key(t.stored, { background: FILL.stock }) : key(item, { background: FILL.item })}
            {key(t.held, { background: `repeating-linear-gradient(45deg, ${FILL.held} 0 2px, #f0b48e 2px 3px)` })}
            {item === undefined ? null : key(t.stored, { background: FILL.faded })}
            {key(t.empty, { border: `1px solid ${v.line}` })}
          </div>
          {item !== undefined ? <p role="status" style={{ margin: '0 0 6px' }}>{t.found(item, found?.stored ?? 0, found?.held ?? 0, s.aisles.filter((a) => a.item).length)}</p> : null}
          {s.aisles.map((a) => (
            <div key={a.id} style={{ margin: '10px 0 0' }}>
              <div>
                <b>{a.id}</b> {t.fill(a.stored, a.places, a.free)}
                {Object.entries(a.held).map(([why, n]) => ` · ${t.heldFor(n, why)}`)}
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                {([t.left, t.right] as const).map((name, i) => (
                  <div key={i}>
                    <div style={muted}>{name}</div>
                    <Side a={a} cells={a.sides[i]!} chosen={item !== undefined} hatch={`${id}${a.id}${i}`.replace(/[^\w-]/g, '_')} label={t.side(a.id, name, sum(a.sides[i]!, (c) => c.stored), a.places / 2, item === undefined ? undefined : sum(a.sides[i]!, (c) => c.item))} />
                  </div>
                ))}
              </div>
            </div>
          ))}
        </>
      ) : (
        <p style={{ ...muted, margin: 0 }}>{t.none}</p>
      )}
    </section>
  );
}
