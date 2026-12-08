/**
 * Every piece of text the viewer shows or announces, so it can be translated.
 * Pass the ones you change as `strings` to FlowView (or `mountScene`); the
 * rest stay English.
 */
export interface Strings {
  /** Accessible name of the 3D canvas. */
  canvasLabel: string;
  /** Keyboard help, read by screen readers when the canvas gets focus. */
  keyboardHelp: string;
  heatCongestion: string;
  heatUtilisation: string;
  heatEmpty: string;
  heatFull: string;
  heatIdle: string;
  heatBusy: string;
  heatDown: string;
  playing: string;
  paused: string;
  /** "{n} loads in the system". */
  loadsInSystem: (n: number) => string;
  /** "{ids} down". */
  equipmentDown: (ids: string[]) => string;
  /** Bottleneck callout: "{id} {percent}% busy" (or "{percent}% full" for a conveyor). */
  bottleneck: (id: string, percent: number, kind: 'utilisation' | 'congestion') => string;
  /** "Selected: {description}". */
  selected: (description: string) => string;
  /** "Time {clock}". */
  time: (clock: string) => string;
  /** "{x}× speed". */
  speed: (x: number) => string;
  viewOrbit: string;
  viewPlan: string;
  viewRide: string;
  /** Labels in the standalone page's control bar. */
  play: string;
  pause: string;
  seek: string;
  speedGroup: string;
  viewGroup: string;
  /** Short button labels for the 3D and plan views. */
  view3D: string;
  viewPlanShort: string;
  viewRideShort: string;
  /** Accessible name of the clock. */
  timeLabel: string;
  /** Shown when the simulation can't keep up with the chosen speed. */
  maxSpeed: string;
  clearSelection: string;
  heatGroup: string;
  heatOff: string;
  heatConveyors: string;
  heatEquipment: string;
  controls: string;
  keyFigures: string;
}

export const defaultStrings: Strings = {
  canvasLabel: 'Simulation view',
  keyboardHelp:
    'Space plays or pauses. Plus and minus change speed. Comma and full stop step back or forward ten seconds. ' +
    'N and P select the next or previous load; Escape clears the selection. 1, 2 and 3 switch to orbit, plan and ride views. ' +
    'Arrow keys pan the camera. H cycles the heat map. S reads a summary.',
  heatCongestion: 'Conveyor congestion',
  heatUtilisation: 'Equipment utilisation',
  heatEmpty: 'empty',
  heatFull: 'full',
  heatIdle: 'idle',
  heatBusy: 'busy',
  heatDown: 'down',
  playing: 'Playing',
  paused: 'Paused',
  loadsInSystem: (n) => `${n} load${n === 1 ? '' : 's'} in the system`,
  equipmentDown: (ids) => `${ids.join(', ')} ${ids.length === 1 ? 'is' : 'are'} down`,
  bottleneck: (id, percent, kind) => `${id} · ${percent}% ${kind === 'congestion' ? 'full' : 'busy'}`,
  selected: (d) => `Selected: ${d}`,
  time: (c) => `Time ${c}`,
  speed: (x) => `${x}× speed`,
  viewOrbit: 'Orbit view',
  viewPlan: 'Plan view',
  viewRide: 'Ride view',
  play: 'Play',
  pause: 'Pause',
  seek: 'Seek',
  speedGroup: 'Speed',
  viewGroup: 'View',
  view3D: '3D',
  viewPlanShort: 'Plan',
  viewRideShort: 'Ride',
  timeLabel: 'Simulation time',
  maxSpeed: 'max speed',
  clearSelection: 'Clear selection',
  heatGroup: 'Heat',
  heatOff: 'Off',
  heatConveyors: 'Conveyors',
  heatEquipment: 'Equipment',
  controls: 'Simulation controls',
  keyFigures: 'Key figures',
};

/** Simulation time as hh:mm:ss. */
export function clock(t: number): string {
  const s = Math.max(0, Math.floor(t));
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(Math.floor(s / 3600))}:${p(Math.floor(s / 60) % 60)}:${p(s % 60)}`;
}
