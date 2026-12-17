import { type CSSProperties, type JSX, useEffect, useMemo, useRef, useState } from 'react';
import type { WebGLRenderer } from 'three';
import { button, muted, panel, pixels, shown, v } from '../../react/styles.js';
import type { BuiltOperations } from '../build.js';
import { type EquipmentModelOptions, type EquipmentPoint, EquipmentViewer, POINT_COLORS, type PointMark, equipmentModel } from '../equipment-viewer.js';
import { css, useStrings } from './common.js';

/** One line of the checklist, and its number on the model. */
export interface CheckPoint extends EquipmentPoint {
  /** What to look at or do, in a sentence. */
  help?: string;
}

export interface EquipmentCheckStrings {
  ok: string;
  fault: string;
  /** How far it is. */
  progress: (done: number, total: number, faults: number) => string;
  /** The model, for who can't see it. */
  model: (what: string) => string;
  /** In place of the model, where there is no 3D. */
  no3d: string;
  whole: string;
}

export const defaultEquipmentCheckStrings: EquipmentCheckStrings = {
  ok: 'OK',
  fault: 'Fault',
  progress: (done, total, faults) => `${done} of ${total} checked${faults ? `, ${faults} ${faults === 1 ? 'fault' : 'faults'}` : ''}`,
  model: (what) => `${what} in 3D; each number on it is a line of the list`,
  no3d: 'The model can\'t be shown on this device. The list works without it.',
  whole: 'Whole model',
};

/** What was found, by index of the point. */
export type CheckResult = Readonly<Record<number, PointMark>>;

const NOTHING: CheckResult = {};

export interface EquipmentCheckProps {
  site: BuiltOperations;
  /** A vehicle (`forklifts/vehicle/0`) or other equipment, by id. */
  what: string;
  points: readonly CheckPoint[];
  /** What was found so far. Without it the component remembers it itself, for each `what`. */
  found?: CheckResult;
  onFound?: (found: CheckResult) => void;
  models?: EquipmentModelOptions['models'];
  /** Pixels. Default 360. */
  height?: number;
  strings?: Partial<EquipmentCheckStrings>;
  className?: string;
  style?: CSSProperties;
  /** Makes the model's renderer. Default a new `WebGLRenderer`. */
  makeRenderer?: () => WebGLRenderer;
}

/** A machine in 3D with numbered points, beside the list of what to check at each. */
export function EquipmentCheck(props: EquipmentCheckProps): JSX.Element {
  const { site, what, points, models, makeRenderer } = props;
  const who = '<EquipmentCheck>';
  if (!Array.isArray(points)) throw new TypeError(`${who}: points must be a list, got ${shown(points)}`);
  const t = useStrings('EquipmentCheck', defaultEquipmentCheckStrings, props.strings);
  const height = pixels(who, 'height', props.height, 360);
  // A list written in the render is a new one each time: only a change of what's in it counts.
  const key = JSON.stringify(points.map((p) => [p.at, p.text]));
  // Of each machine and list by itself: what was found on one says nothing of another.
  const [own, setOwn] = useState<Readonly<Record<string, CheckResult>>>({});
  const mine = `${what} ${key}`;
  const found = props.found ?? own[mine] ?? NOTHING;
  // The latest, for two clicks before the next render.
  const latest = useRef(found);
  latest.current = found;
  const [chosen, setChosen] = useState(-1);
  const [broken, setBroken] = useState(false);
  const host = useRef<HTMLDivElement>(null);
  const lines = useRef<(HTMLLIElement | null)[]>([]);
  const viewer = useRef<EquipmentViewer | null>(null);
  const label = useMemo(() => t.model(what), [t, what]);
  const make = useRef(makeRenderer);
  make.current = makeRenderer;
  const list = useRef(points);
  list.current = points;

  useEffect(() => {
    setChosen(-1);
    const model = equipmentModel(site, what, { models });
    const renderer = make.current?.();
    let made: EquipmentViewer | null = null;
    try {
      made = new EquipmentViewer({
        container: host.current!,
        object: model.object,
        points: list.current.map(({ at, text }) => ({ at, text })),
        label,
        ...(renderer && { renderer }),
        onPoint: (i) => {
          setChosen(i);
          lines.current[i]?.scrollIntoView?.({ block: 'nearest' });
        },
      });
      setBroken(false);
    } catch (e) {
      // A wrong point is a mistake in the page; no WebGL is not.
      if (e instanceof RangeError || e instanceof TypeError) throw e;
      setBroken(true);
    }
    viewer.current = made;
    return () => {
      viewer.current = null;
      made?.dispose();
      renderer?.dispose();
      model.free();
    };
  }, [site, what, models, key, label]);
  useEffect(() => viewer.current?.look(chosen), [chosen, site, what, models, key, label]);
  useEffect(() => points.forEach((_, i) => viewer.current?.mark(i, found[i])), [found, points, site, what, models, key, label]);

  const set = (i: number, m: PointMark) => {
    const { [i]: was, ...rest } = latest.current;
    // Pressed again: not checked yet after all.
    const next = was === m ? rest : { ...rest, [i]: m };
    latest.current = next;
    if (props.found === undefined) setOwn((o) => ({ ...o, [mine]: next }));
    setChosen(i);
    props.onFound?.(next);
  };
  const marks = points.map((_, i) => found[i]);
  const choice = (i: number, m: PointMark) => (
    <button
      type="button"
      aria-pressed={found[i] === m}
      aria-label={`${i + 1}: ${t[m]}`}
      onClick={() => set(i, m)}
      style={{ ...button(), minWidth: 52, ...(found[i] === m && { background: css(POINT_COLORS[m]), borderColor: css(POINT_COLORS[m]), color: '#fff' }) }}
    >
      {t[m]}
    </button>
  );
  return (
    <section aria-label={what} className={props.className} style={props.className ? props.style : { ...panel, ...props.style }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, marginBottom: 8 }}>
        <b>{what}</b>
        <span role="status" style={muted}>
          {t.progress(marks.filter(Boolean).length, points.length, marks.filter((m) => m === 'fault').length)}
        </span>
        {broken ? null : (
          <button
            type="button"
            style={{ ...button(), marginLeft: 'auto' }}
            onClick={() => {
              setChosen(-1);
              viewer.current?.reset();
            }}
          >
            {t.whole}
          </button>
        )}
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12 }}>
        <div ref={host} style={{ flex: '3 1 300px', height: broken ? 'auto' : height, borderRadius: 6, overflow: 'hidden' }}>
          {broken ? <p style={{ ...muted, margin: 0 }}>{t.no3d}</p> : null}
        </div>
        <ol style={{ flex: '2 1 260px', margin: 0, padding: 0, listStyle: 'none', maxHeight: broken ? undefined : height, overflowY: 'auto' }}>
          {points.map((p, i) => (
            <li
              key={i}
              ref={(el) => {
                lines.current[i] = el;
              }}
              style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '6px 6px', borderBottom: `1px solid ${v.line}`, borderRadius: 4, background: i === chosen ? '#e8f0fc' : undefined }}
            >
              <button type="button" aria-current={i === chosen || undefined} onClick={() => setChosen(i)} style={{ flex: 1, minWidth: 0, display: 'flex', gap: 8, textAlign: 'left', font: 'inherit', color: 'inherit', background: 'none', border: 0, padding: 0, cursor: 'pointer' }}>
                <span aria-hidden="true" style={{ flex: 'none', width: 22, height: 22, borderRadius: '50%', background: css(POINT_COLORS[found[i] ?? 'none']), color: '#fff', fontWeight: 700, fontSize: 12, display: 'grid', placeItems: 'center' }}>
                  {i + 1}
                </span>
                <span>
                  {p.text}
                  {p.help ? <span style={{ ...muted, display: 'block' }}>{p.help}</span> : null}
                </span>
              </button>
              {choice(i, 'ok')}
              {choice(i, 'fault')}
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}
