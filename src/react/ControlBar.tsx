import type { JSX } from 'react';
import type { CSSProperties } from 'react';
import type { HeatKind } from '../core/monitor.js';
import type { ViewMode } from '../three/view.js';
import { type Strings, defaultStrings } from '../three/strings.js';
import { type ViewLike, formatClock, useFrameValue, useView } from './context.js';
import { button, muted, panel } from './styles.js';

export interface ControlBarProps {
  view?: ViewLike | null;
  /** Speed choices, in simulated seconds per real second. */
  speeds?: number[];
  /** Camera views to offer; empty to hide. */
  views?: { mode: ViewMode; label: string }[];
  /** Length of the seek slider in seconds; omit to hide the slider. */
  duration?: number;
  /** Show a restart button (seeks to 0; needs a Timeline source to go backward). */
  restart?: boolean;
  /** Show heat-map buttons (off / conveyors / equipment). Default true when the view supports them. */
  heat?: boolean;
  className?: string;
  style?: CSSProperties;
}

const defaultViews = (t: Strings): { mode: ViewMode; label: string }[] => [
  { mode: 'orbit', label: t.view3D },
  { mode: 'plan', label: t.viewPlanShort },
  { mode: 'ride', label: t.viewRideShort },
  { mode: 'walk', label: t.viewWalkShort },
];

const heats = (t: Strings): { kind: HeatKind | null; label: string }[] => [
  { kind: null, label: t.heatOff },
  { kind: 'congestion', label: t.heatConveyors },
  { kind: 'utilisation', label: t.heatEquipment },
];

/** Play, pause, clock, speed, seek, restart and camera view. */
export function ControlBar(props: ControlBarProps): JSX.Element | null {
  const view = useView(props.view);
  const state = useFrameValue(
    view,
    (v) => ({ playing: v.playing, time: Math.floor(v.time + 1e-6), speed: v.speed, mode: v.view, lagging: v.lagging, heat: v.heat ?? null }),
    100,
    (a, b) => a.playing === b.playing && a.time === b.time && a.speed === b.speed && a.mode === b.mode && a.lagging === b.lagging && a.heat === b.heat,
  );
  if (!view || !state) return null;
  const speeds = props.speeds ?? [1, 10, 50, 200];
  const t = (view as { strings?: Strings }).strings ?? defaultStrings;
  const views = props.views ?? defaultViews(t);
  return (
    <div
      className={props.className}
      role="toolbar"
      aria-label={t.controls}
      style={props.className ? props.style : { ...panel, display: 'flex', gap: 14, alignItems: 'center', flexWrap: 'wrap', ...props.style }}
    >
      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
        <button
          type="button"
          style={{ ...button(), minWidth: 64, fontWeight: 600 }}
          onClick={() => {
            if (view.playing) view.pause();
            else view.play();
          }}
        >
          {state.playing ? t.pause : t.play}
        </button>
        {/* aria-label names a group (it is ignored on a plain span). */}
        <span role="group" aria-label={t.timeLabel} style={{ font: '600 15px ui-monospace, SFMono-Regular, Menlo, monospace', minWidth: '9ch' }}>
          {formatClock(state.time)}
        </span>
        {state.lagging ? <span style={muted}>{t.maxSpeed}</span> : null}
      </div>
      <div role="group" aria-label={t.speedGroup} style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
        <span style={{ ...muted, marginRight: 4 }}>{t.speedGroup}</span>
        {speeds.map((s) => (
          <button
            key={s}
            type="button"
            aria-pressed={state.speed === s}
            style={button(state.speed === s)}
            onClick={() => {
              view.speed = s;
              if (!view.playing) view.play();
            }}
          >
            {s}×
          </button>
        ))}
      </div>
      {views.length ? (
        <div role="group" aria-label={t.viewGroup} style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
          <span style={{ ...muted, marginRight: 4 }}>{t.viewGroup}</span>
          {views.map((o) => (
            <button key={o.mode} type="button" aria-pressed={state.mode === o.mode} style={button(state.mode === o.mode)} onClick={() => view.setView(o.mode)}>
              {o.label}
            </button>
          ))}
        </div>
      ) : null}
      {view.setHeat && props.heat !== false ? (
        <div role="group" aria-label={t.heatGroup} style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
          <span style={{ ...muted, marginRight: 4 }}>{t.heatGroup}</span>
          {heats(t).map((o) => (
            <button key={o.label} type="button" aria-pressed={state.heat === o.kind} style={button(state.heat === o.kind)} onClick={() => view.setHeat?.(o.kind)}>
              {o.label}
            </button>
          ))}
        </div>
      ) : null}
      {props.duration ? (
        <input
          type="range"
          aria-label={t.seek}
          min={0}
          max={props.duration}
          step={1}
          value={Math.min(state.time, props.duration)}
          onChange={(e) => view.seek(Number(e.currentTarget.value))}
          style={{ flex: '1 1 160px' }}
        />
      ) : null}
      {props.restart ? (
        <button
          type="button"
          style={button()}
          onClick={() => {
            view.select(null);
            view.seek(0);
          }}
        >
          {t.restart}
        </button>
      ) : null}
    </div>
  );
}
