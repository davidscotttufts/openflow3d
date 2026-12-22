import { type CSSProperties, type JSX, type KeyboardEvent, useState } from 'react';
import { button, muted, panel, v } from '../../react/styles.js';
import { SCAN_COLORS } from '../stock-look.js';
import { type LocationCheck, SCAN_STATUSES, type ScanAisle, type ScanStatus, type StockReconciliation } from '../stock-scan.js';
import { css, useStrings } from './common.js';

export interface StockScanViewStrings {
  title: string;
  /** The name of each status. */
  status: Record<ScanStatus, string>;
  /** Location, item and unit accuracy as shares (0 to 1), or null with nothing counted. */
  accuracy: (locations: number | null, items: number | null, units: number | null, counted: number) => string;
  /** The time of the scan (ISO, UTC). */
  scanned: (from: string, to: string) => string;
  left: string;
  right: string;
  /** Places drawn as one box, in a big rack. */
  many: (n: number) => string;
  exceptions: string;
  noExceptions: string;
  /** Of exceptions not listed. */
  more: (n: number) => string;
  item: string;
  book: string;
  scan: string;
  confidence: string;
  time: string;
  /** Pallet or tote numbers. */
  lpns: string;
  lpnDiffers: string;
  /** Image references, shown as text: never loaded. */
  images: string;
  lines: string;
  close: string;
  /** Aisles of the book the scan didn't read. */
  notRead: (aisles: string) => string;
  /** The button that starts a run from the scan. */
  adopt: string;
  adoptNote: string;
  /** Of one side of an aisle, for who can't see it. */
  side: (aisle: string, side: string, exceptions: number) => string;
  none: string;
}

const pct = (x: number | null) => (x === null ? '–' : `${(100 * x).toFixed(1)}%`);

export const defaultStockScanViewStrings: StockScanViewStrings = {
  title: 'Stock scan against the book',
  status: {
    match: 'Matches',
    missing: 'Missing',
    unexpected: 'Unexpected',
    'wrong-item': 'Wrong item',
    'quantity-mismatch': 'Quantity differs',
    'empty-but-booked': 'Empty, but booked',
    'occupied-but-empty': 'Occupied, booked empty',
    'low-confidence': 'Count again',
    'not-scanned': 'Not scanned',
  },
  accuracy: (l, i, u, n) => `Location accuracy ${pct(l)}, item accuracy ${pct(i)}, units ${pct(u)}, of ${n} places counted`,
  scanned: (from, to) => `Scanned ${from.slice(0, 16).replace('T', ' ')} to ${to.slice(11, 16)} UTC`,
  left: 'Left',
  right: 'Right',
  many: (n) => `${n} places`,
  exceptions: 'To look at',
  noExceptions: 'Every place counted agrees with the book.',
  more: (n) => `and ${n} more`,
  item: 'Item',
  book: 'Book',
  scan: 'Scan',
  confidence: 'Confidence',
  time: 'Scanned',
  lpns: 'Pallet or tote',
  lpnDiffers: 'The pallet or tote numbers differ from the book.',
  images: 'Images (not loaded)',
  lines: 'Lines in the export',
  close: 'Close',
  notRead: (a) => `Not in the scan: ${a}`,
  adopt: 'Start a what-if from the scan',
  adoptNote: 'A run from the scanned stock is a what-if, not the book.',
  side: (aisle, side, n) => `${aisle}, ${side}: ${n} ${n === 1 ? 'place' : 'places'} to look at`,
  none: 'The scan has no readings in any storage aisle.',
};

export interface StockScanViewProps {
  /** What `reconcileStock` or `checkStockScan` gives. */
  scan: StockReconciliation;
  /** Statuses shown in colour; the others are faded. Leave it out and the view keeps it itself (all of them). */
  show?: readonly ScanStatus[];
  onShow?: (show: ScanStatus[]) => void;
  /** The place whose scan and book are shown, by location code. Leave it out and the view keeps it itself. */
  location?: string | null;
  /** Called when a place is chosen, or none (undefined). */
  onLocation?: (place: LocationCheck | undefined) => void;
  /** Exceptions listed. Default 8. */
  list?: number;
  /** Given: a button to start a what-if run from the scanned stock (`adoptScan`). */
  onAdopt?: () => void;
  strings?: Partial<StockScanViewStrings>;
  className?: string;
  style?: CSSProperties;
}

const ACROSS = 60;
const UP = 24;
const rank = new Map(SCAN_STATUSES.map((s, i) => [s, i]));
const FADED = '#f3f4f6';

/** One side of an aisle, a box for each place (two side by side in a rack two deep). */
function Side({ a, places, shown, chosen, label, pick }: { a: ScanAisle; places: (LocationCheck | undefined)[]; shown: Set<ScanStatus>; chosen?: string; label: string; pick: (l: LocationCheck) => void }): JSX.Element {
  const nx = Math.ceil(a.bays / ACROSS);
  const ny = Math.ceil(a.levels / UP);
  const w = Math.ceil(a.bays / nx);
  const h = Math.ceil(a.levels / ny);
  const boxes: JSX.Element[] = [];
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      for (let d = 0; d < a.depth; d++) {
        // The most serious place of those this box stands for.
        let worst: LocationCheck | undefined;
        let n = 0;
        for (let l = y * ny; l < Math.min(a.levels, (y + 1) * ny); l++)
          for (let b = x * nx; b < Math.min(a.bays, (x + 1) * nx); b++) {
            const p = places[(l * a.bays + b) * a.depth + d];
            if (!p) continue;
            n++;
            if (!worst || rank.get(p.status)! < rank.get(worst.status)!) worst = p;
          }
        if (!worst) continue;
        const top = (h - 1 - y) * 10;
        const bw = 8 / a.depth;
        const on = shown.has(worst.status);
        // A place empty in the book and the scan alike is drawn open.
        const open = worst.status === 'match' && !worst.book && !worst.scan;
        const fill = !on ? FADED : open ? '#ffffff' : css(SCAN_COLORS[worst.status]);
        const sel = chosen !== undefined && worst.location === chosen;
        const go = () => pick(worst!);
        boxes.push(
          <rect
            key={`${x} ${y} ${d}`}
            x={x * 10 + 1 + d * bw}
            y={top + 1}
            width={bw - (a.depth > 1 ? 0.4 : 0)}
            height={8}
            fill={fill}
            stroke={sel ? v.ink : open && on ? css(SCAN_COLORS.match) : v.line}
            strokeWidth={sel ? 1.2 : 0.5}
            role="button"
            tabIndex={on && worst.status !== 'match' && worst.status !== 'not-scanned' ? 0 : -1}
            aria-label={`${worst.location}: ${worst.status}`}
            data-location={worst.location}
            data-status={worst.status}
            style={{ cursor: 'pointer' }}
            onClick={go}
            onKeyDown={(e: KeyboardEvent) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                go();
              }
            }}
          >
            <title>{n > 1 ? `${worst.location} (+${n - 1})` : worst.location}</title>
          </rect>,
        );
      }
  return (
    <svg role="group" aria-label={label} viewBox={`0 0 ${w * 10} ${h * 10}`} style={{ display: 'block', width: '100%', maxWidth: w * 16, height: 'auto' }}>
      {boxes}
    </svg>
  );
}

/** The scan and the book of one place. */
function Detail({ l, t, close }: { l: LocationCheck; t: StockScanViewStrings; close: () => void }): JSX.Element {
  const cell: CSSProperties = { padding: '2px 8px 2px 0', textAlign: 'left' };
  return (
    <div role="region" aria-label={l.location} style={{ border: `1px solid ${v.line}`, borderRadius: 8, padding: '8px 10px', margin: '8px 0' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <span aria-hidden="true" style={{ width: 11, height: 11, background: css(SCAN_COLORS[l.status]), display: 'inline-block' }} />
        <b>{l.location}</b>
        <span>{t.status[l.status]}</span>
        <button type="button" onClick={close} style={{ ...button(), marginLeft: 'auto' }}>
          {t.close}
        </button>
      </div>
      <div style={muted}>
        {l.aisle}, {l.side === 'left' ? t.left : t.right}
      </div>
      {l.items.length ? (
        <table style={{ borderCollapse: 'collapse', margin: '4px 0' }}>
          <thead>
            <tr>
              <th style={cell}>{t.item}</th>
              <th style={cell}>{t.book}</th>
              <th style={cell}>{t.scan}</th>
              <th style={cell}>{t.lpns}</th>
            </tr>
          </thead>
          <tbody>
            {l.items.map((i) => (
              <tr key={i.sku}>
                <td style={cell}>{i.sku}</td>
                <td style={cell}>{+i.book.toFixed(3)}</td>
                <td style={cell}>{l.status === 'not-scanned' ? '–' : +i.scan.toFixed(3)}</td>
                <td style={cell}>{[...(i.bookLpns ?? []), ...(i.scanLpns ?? []).filter((x) => !i.bookLpns?.includes(x))].join(', ')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      <div>{l.text}</div>
      {l.lpnDiffers ? <div>{t.lpnDiffers}</div> : null}
      {l.confidence !== undefined ? (
        <div>
          {t.confidence}: {+l.confidence.toFixed(3)}
        </div>
      ) : null}
      {l.time !== undefined ? (
        <div>
          {t.time}: {l.time.replace('T', ' ').replace(/\.000Z$|Z$/, ' UTC')}
        </div>
      ) : null}
      {l.images.length ? (
        <div style={{ wordBreak: 'break-all' }}>
          {t.images}: <code>{l.images.join(' ')}</code>
        </div>
      ) : null}
      {l.lines.length ? (
        <div style={muted}>
          {t.lines}: {l.lines.join(', ')}
        </div>
      ) : null}
    </div>
  );
}

/**
 * A stock scan against the book: every place of each aisle the scan read,
 * coloured by how it compares (`SCAN_COLORS`), with the accuracy, a filter by
 * status, the places to look at most serious first, and the scan and book of a
 * place when it is clicked. For the same colours in 3D, give the view
 * `colorOf={scanColors(scan)}` and `scanMarkers` from `openflow3d/operations/three`.
 */
export function StockScanView(props: StockScanViewProps): JSX.Element {
  const t = useStrings('StockScanView', defaultStockScanViewStrings, props.strings);
  const r = props.scan;
  if (!r || !Array.isArray(r.locations) || !r.counts) throw new TypeError('<StockScanView>: scan must be what reconcileStock gives');
  const [ownShow, setOwnShow] = useState<ScanStatus[]>([...SCAN_STATUSES]);
  const [ownAt, setOwnAt] = useState<string | null>(null);
  const shown = new Set(props.show ?? ownShow);
  const at = props.location === undefined ? ownAt : props.location;
  const chosen = at === null ? undefined : r.locations.find((l) => l.location === at);
  const pick = (l: LocationCheck | undefined) => {
    setOwnAt(l?.location ?? null);
    props.onLocation?.(l);
  };
  const toggle = (s: ScanStatus) => {
    const next = SCAN_STATUSES.filter((x) => (x === s ? !shown.has(x) : shown.has(x)));
    setOwnShow(next);
    props.onShow?.(next);
  };
  const list = r.exceptions.filter((l) => shown.has(l.status));
  const n = props.list ?? 8;
  const a = r.accuracy;
  return (
    <section aria-label={t.title} className={props.className} style={props.className ? props.style : { ...panel, ...props.style }}>
      <h3 style={{ margin: 0, fontSize: 14 }}>{t.title}</h3>
      <p role="status" style={{ margin: '4px 0' }}>
        {t.accuracy(a.locations.share, a.items.share, a.units.share, a.locations.counted)}
      </p>
      {r.from !== undefined && r.to !== undefined ? <div style={muted}>{t.scanned(r.from, r.to)}</div> : null}
      {r.notScanned.length ? <div style={muted}>{t.notRead(r.notScanned.join(', '))}</div> : null}
      {props.onAdopt ? (
        <div style={{ margin: '6px 0', display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <button type="button" onClick={props.onAdopt} style={button()}>
            {t.adopt}
          </button>
          <span style={muted}>{t.adoptNote}</span>
        </div>
      ) : null}
      <fieldset style={{ border: 0, padding: 0, margin: '6px 0', display: 'flex', gap: 12, flexWrap: 'wrap' }}>
        {SCAN_STATUSES.map((s) => (
          <label key={s} style={{ whiteSpace: 'nowrap', opacity: r.counts[s] ? 1 : 0.55 }}>
            <input type="checkbox" checked={shown.has(s)} onChange={() => toggle(s)} />{' '}
            <span aria-hidden="true" style={{ display: 'inline-block', width: 11, height: 11, background: css(SCAN_COLORS[s]), verticalAlign: -1, marginRight: 4 }} />
            {t.status[s]} {r.counts[s]}
          </label>
        ))}
      </fieldset>
      {chosen ? <Detail l={chosen} t={t} close={() => pick(undefined)} /> : null}
      {r.aisles.length ? (
        r.aisles.map((aisle) => {
          const mine = r.locations.filter((l) => l.aisle === aisle.id);
          const sides = [0, 1].map((s) => {
            const places: (LocationCheck | undefined)[] = new Array(aisle.levels * aisle.bays * aisle.depth);
            for (const l of mine) if ((l.side === 'left' ? 0 : 1) === s) places[(l.level * aisle.bays + l.bay) * aisle.depth + l.deep] = l;
            return places;
          });
          return (
            <div key={aisle.id} style={{ margin: '10px 0 0' }}>
              <b>{aisle.id}</b>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                {([t.left, t.right] as const).map((name, i) => (
                  <div key={i}>
                    <div style={muted}>{name}</div>
                    <Side a={aisle} places={sides[i]!} shown={shown} chosen={chosen?.location} pick={pick} label={t.side(aisle.id, name, sides[i]!.filter((l) => l && l.status !== 'match' && l.status !== 'not-scanned').length)} />
                  </div>
                ))}
              </div>
            </div>
          );
        })
      ) : (
        <p style={{ ...muted, margin: 0 }}>{t.none}</p>
      )}
      <h4 style={{ margin: '10px 0 4px', fontSize: 13 }}>{t.exceptions}</h4>
      {list.length ? (
        <ol style={{ margin: 0, paddingLeft: 20 }}>
          {list.slice(0, n).map((l) => (
            <li key={l.location}>
              <button type="button" onClick={() => pick(l)} style={{ font: 'inherit', background: 'none', border: 0, padding: 0, color: v.accent, cursor: 'pointer', textAlign: 'left' }}>
                {l.location}
              </button>{' '}
              {t.status[l.status]}: {l.text}
            </li>
          ))}
          {list.length > n ? <li style={{ ...muted, listStyle: 'none' }}>{t.more(list.length - n)}</li> : null}
        </ol>
      ) : (
        <p style={{ ...muted, margin: 0 }}>{t.noExceptions}</p>
      )}
    </section>
  );
}
