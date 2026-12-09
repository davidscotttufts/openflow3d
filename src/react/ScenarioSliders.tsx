import type { JSX } from 'react';
import { type Strings, defaultStrings } from '../three/strings.js';
import { type CSSProperties, useMemo, useState } from 'react';
import type { Simulation } from '../core/simulation.js';
import { Timeline, type TimelineOptions } from '../core/timeline.js';
import { muted, panel, shown } from './styles.js';

export interface ScenarioParam {
  key: string;
  label: string;
  min: number;
  max: number;
  step?: number;
  /** Format the value for display. */
  format?: (value: number) => string;
}

export type ScenarioValues = Record<string, number>;

/**
 * A timeline built from parameter values. Changing a value rebuilds the
 * scenario from time 0 with the same seed, so runs compare fairly. `options`
 * go to the Timeline as they are (seed, dt, streams, recordHistory,
 * keepSamples, loadHistory, checkpoints…); changing any of them rebuilds too.
 */
export function useScenario<T>(
  build: (sim: Simulation, values: ScenarioValues) => T,
  initial: ScenarioValues,
  options: TimelineOptions = {},
): { timeline: Timeline<T>; values: ScenarioValues; set: (key: string, value: number) => void; reset: () => void } {
  const [values, setValues] = useState(initial);
  // Compared by value: an inline `{ seed: 7 }` must not rebuild on every render.
  const optionsKey = JSON.stringify(options ?? {});
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const timeline = useMemo(() => new Timeline((sim) => build(sim, values), { ...options }), [values, optionsKey]);
  return {
    timeline,
    values,
    set: (key, value) => setValues((v) => (v[key] === value ? v : { ...v, [key]: value })),
    reset: () => setValues(initial),
  };
}

export interface ScenarioSlidersProps {
  params: ScenarioParam[];
  values: ScenarioValues;
  /** Called when a slider is released (not on every move, so the scenario rebuilds once). */
  onChange: (key: string, value: number) => void;
  title?: string;
  /** Text for translation (English by default): `scenario` names the panel when there is no title. */
  strings?: Partial<Strings>;
  className?: string;
  style?: CSSProperties;
}

/** One slider per scenario parameter. */
export function ScenarioSliders(props: ScenarioSlidersProps): JSX.Element {
  const [draft, setDraft] = useState<ScenarioValues>({});
  for (const p of props.params) checkParam(p, props.values?.[p.key]);
  return (
    <section
      aria-label={props.title ?? props.strings?.scenario ?? defaultStrings.scenario}
      className={props.className}
      style={props.className ? props.style : { ...panel, display: 'grid', gap: 8, minWidth: 220, ...props.style }}
    >
      {props.title ? <h3 style={{ margin: 0, fontSize: 14 }}>{props.title}</h3> : null}
      {props.params.map((p) => {
        const value = draft[p.key] ?? props.values[p.key] ?? p.min;
        const fmt = p.format ?? ((x: number) => String(x));
        const commit = () => {
          const d = draft[p.key];
          if (d === undefined) return;
          setDraft(({ [p.key]: _, ...rest }) => rest);
          props.onChange(p.key, d);
        };
        return (
          <label key={p.key} style={{ display: 'grid', gap: 2 }}>
            <span style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span style={muted}>{p.label}</span>
              <b style={{ fontVariantNumeric: 'tabular-nums' }}>{fmt(value)}</b>
            </span>
            <input
              type="range"
              min={p.min}
              max={p.max}
              step={p.step ?? 1}
              value={value}
              onChange={(e) => {
                // Read now: React clears currentTarget before a state updater runs.
                const next = Number(e.currentTarget.value);
                setDraft((d) => ({ ...d, [p.key]: next }));
              }}
              onPointerUp={commit}
              onKeyUp={commit}
              onBlur={commit}
            />
          </label>
        );
      })}
    </section>
  );
}

/** A slider needs finite min < max, a step > 0 and a finite value (else RangeError, naming the parameter). */
function checkParam(p: ScenarioParam, value: unknown): void {
  const bad = (what: string, got: unknown) => {
    throw new RangeError(`<ScenarioSliders>: parameter ${shown(p?.key)}: ${what}, got ${shown(got)}`);
  };
  if (!p || typeof p.key !== 'string') bad('key must be a string', p?.key);
  if (!Number.isFinite(p.min)) bad('min must be a finite number', p.min);
  if (!Number.isFinite(p.max) || p.max < p.min) bad(`max must be a finite number >= min (${p.min})`, p.max);
  if (p.step !== undefined && !(Number.isFinite(p.step) && p.step > 0)) bad('step must be a number > 0', p.step);
  if (value !== undefined && !Number.isFinite(value)) bad('its value must be a finite number', value);
}
