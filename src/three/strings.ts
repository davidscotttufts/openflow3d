import { closest } from '../assets/slots.js';
import { devWarnOnce } from '../core/dev.js';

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
  viewWalk: string;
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
  viewWalkShort: string;
  gallery: string;
  galleryClose: string;
  galleryReset: string;
  galleryHelp: string;
  /** Accessible name of the clock. */
  timeLabel: string;
  /** Shown when the simulation can't keep up with the chosen speed. */
  maxSpeed: string;
  clearSelection: string;
  /** The camera control of pages with a cinema script: the film's camera, or the viewer's. */
  cameraGroup: string;
  cameraFilm: string;
  cameraFree: string;
  /** Heads the credits of a film's models. */
  modelCredits: string;
  heatGroup: string;
  heatOff: string;
  heatConveyors: string;
  heatEquipment: string;
  controls: string;
  keyFigures: string;
  /** The standalone page's warm-up progress line: "{warmingUp}: 00:05:00 / 00:15:00 (33%)". */
  warmingUp: string;
  /** The evidence panel of a page built with a proof (`openflow3d build --proof`). */
  evidence: string;
  /** Button that repeats the proof's reference run in this browser. */
  evidenceCheck: string;
  evidenceRunning: string;
  /** Shown when the repeated run ended in the state the proof records. */
  evidenceSame: string;
  /** Shown when it did not. */
  evidenceDifferent: string;
  /** The card that shows a clicked node's equipment record (OpenEBF). */
  equipmentRecord: string;
  /** Shown on the card when the record's digest matches the scenario's note of it. */
  equipmentSame: string;
  /** Shown when it does not: the record was changed after it was applied. */
  equipmentChanged: string;
  // -- The evidence panel and equipment card (src/standalone/evidence.ts). Text only, so a strings file can set them.
  // Left empty in defaultStrings: the English text is in evidence.ts, so only scene-evidence.js carries it. --
  /** A proof's verdicts. */
  evidencePass: string;
  evidenceWarn: string;
  evidenceFail: string;
  /** The panel's heading before the viewer re-runs the proof, and after a re-run that matched. */
  evidenceNotRerun: string;
  evidenceRerunSame: string;
  /** "the proof says" (its verdict, in brackets after the heading). */
  evidenceProofSays: string;
  /** The proof's digest does not match its content. */
  evidenceChanged: string;
  /** The proof is for another scenario than the page's. */
  evidenceOtherScenario: string;
  /** Under the figures: they are the proof's own, and what the button re-runs. */
  evidenceOwnFigures: string;
  /** Before the KPIs of the run made in this browser. */
  evidenceThisRun: string;
  /** After a KPI interval's seed count ("95%, 3 seeds"). */
  evidenceSeeds: string;
  /** Mean time between failures and to repair, on the equipment card. */
  equipmentMtbf: string;
  equipmentMttr: string;
  // -- end of the evidence block --
  /** Restart button (React ControlBar). */
  restart: string;
  /** A duration in seconds as text ("42 s", "3 min 5 s", "2 h 4 min"). */
  duration: (seconds: number) => string;
  /** Default load label lines: "at {holder}", "to {destination}", "in system {duration}". */
  loadAt: (holder: string) => string;
  loadTo: (dest: string) => string;
  loadInSystem: (duration: string) => string;
  /** Default equipment tooltips (percent values are 0–100). */
  nodeStation: (id: string, busyPercent: number, occupancy: number, capacity: number, open: boolean) => string;
  nodeAisle: (id: string, stored: number, slots: number, levels: number, liftBusyPercents: number[]) => string;
  nodeConveyor: (id: string, lengthM: number, loads: number, speed: number, blocked: boolean, running: boolean) => string;
  /**
   * Names of people, vehicles and machines you can select or ride, by `kind`, the
   * equipment `id` and a number counted from 1 (0 for a fleet of one vehicle):
   * "st operator", "Forklift 2 (fl)", "crew, person 1", "a1 shuttle, level 3", "a1 lift 2".
   */
  rider: (kind: 'operator' | 'person' | 'forklift' | 'amr' | 'agv' | 'shuttle' | 'lift', id: string, n: number) => string;
  /** React LoadInspector row labels. */
  inspectorAt: string;
  inspectorGoingTo: string;
  inspectorInSystem: string;
  /** React LineChart accessible names. */
  chartCollecting: (label: string) => string;
  chartSummary: (label: string, latest: string, peak: string) => string;
  /** React CapacityCurve text. */
  capacityTitle: string;
  capacityOffered: string;
  capacityAchieved: string;
  capacityRange: string;
  capacityBusiest: string;
  capacityLegendAchieved: string;
  capacityLegendKeepsUp: string;
  capacityKnee: (value: string) => string;
  /** "Keeps up to {knee} {unit}; at most about {capacity} {unit}, limited by {binding}." */
  capacityKeepsUp: (knee: string, capacity: string, unit: string, binding: string | null) => string;
  /** "Does not keep up even at {load} {unit}; limited by {binding}." */
  capacityNeverKeepsUp: (load: string, unit: string, binding: string | null) => string;
  /** React ScenarioSliders default accessible name. */
  scenario: string;
  /**
   * Locale for numbers (a BCP 47 tag such as 'de-DE'), used with Intl.NumberFormat
   * for KPI values. Empty (the default): the standalone page uses its `lang`
   * (else en-US), React components use the browser's locale.
   */
  locale?: string;
}

function englishDuration(s: number): string {
  s = nonNegative(s);
  if (s < 60) return `${s.toFixed(0)} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ${Math.floor(s % 60)} s`;
  return `${Math.floor(m / 60)} h ${m % 60} min`;
}

export const defaultStrings: Strings = {
  canvasLabel: 'Simulation view',
  keyboardHelp:
    'Space plays or pauses. Plus and minus change speed. Comma and full stop step ten seconds back or forward. ' +
    'N and P select the next or previous load; Escape clears it. 1 to 4 switch to orbit, plan, ride and walk views. ' +
    'Arrows pan, or in the walk view walk and turn. H cycles the heat map. I reads a summary (so does S, except in the walk view, where S walks back).',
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
  viewWalk: 'Walk view: arrows or W and S walk, A and D sidestep, left and right or Q and E turn, Shift hurries, I reads a summary. Drag to look; click the floor to walk there.',
  play: 'Play',
  pause: 'Pause',
  seek: 'Seek',
  speedGroup: 'Speed',
  viewGroup: 'View',
  view3D: '3D',
  viewPlanShort: 'Plan',
  viewRideShort: 'Ride',
  viewWalkShort: 'Walk',
  gallery: 'Gallery view',
  galleryClose: 'Close',
  galleryReset: 'Reset view',
  galleryHelp: 'Drag to rotate · right-drag or Shift-drag to pan · scroll to zoom · Escape closes',
  timeLabel: 'Simulation time',
  maxSpeed: 'max speed',
  clearSelection: 'Clear selection',
  cameraGroup: 'Camera',
  cameraFilm: 'Film',
  cameraFree: 'Free',
  modelCredits: 'Model credits',
  heatGroup: 'Heat',
  heatOff: 'Off',
  heatConveyors: 'Conveyors',
  heatEquipment: 'Equipment',
  controls: 'Simulation controls',
  keyFigures: 'Key figures',
  warmingUp: 'Warming up',
  evidence: 'Evidence',
  evidenceCheck: 'Check it in this browser',
  evidenceRunning: 'Running the reference run again…',
  evidenceSame: 'Checked here: this browser ran the scenario again and reached the same state as the proof records.',
  evidenceDifferent: 'Not confirmed: this browser ran the scenario again and reached a different state than the proof records.',
  equipmentRecord: 'Equipment record',
  equipmentSame: 'The same record the scenario was set from.',
  equipmentChanged: 'Not the record the scenario was set from: it has changed since.',
  // -- The evidence panel and equipment card (src/standalone/evidence.ts). Empty: its English text, which is kept in scene-evidence.js to keep the other bundles small. --
  evidencePass: '',
  evidenceWarn: '',
  evidenceFail: '',
  evidenceNotRerun: '',
  evidenceRerunSame: '',
  evidenceProofSays: '',
  evidenceChanged: '',
  evidenceOtherScenario: '',
  evidenceOwnFigures: '',
  evidenceThisRun: '',
  evidenceSeeds: '',
  equipmentMtbf: '',
  equipmentMttr: '',
  // -- end of the evidence block --
  restart: 'Restart',
  duration: englishDuration,
  loadAt: (h) => `at ${h}`,
  loadTo: (d) => `to ${d}`,
  loadInSystem: (d) => `in system ${d}`,
  nodeStation: (id, busy, occupancy, capacity, open) => `${id} · station\nbusy ${busy}% · ${occupancy}/${capacity} here\n${open ? 'open' : 'closed'}`,
  nodeAisle: (id, stored, slots, levels, lifts) => `${id} · storage aisle\n${stored} / ${slots} slots used\n${levels} levels · lifts busy ${lifts.map((p) => `${p}%`).join(' / ')}`,
  nodeConveyor: (id, length, loads, speed, blocked, running) =>
    `${id} · conveyor ${length.toFixed(1)} m\n${loads} load${loads === 1 ? '' : 's'} · ${speed} m/s${blocked ? ' · blocked' : ''}${running ? '' : ' · stopped'}`,
  rider: (kind, id, n) =>
    kind === 'operator'
      ? `${id} operator`
      : kind === 'person'
        ? `${id}, person ${n}`
        : kind === 'shuttle'
          ? `${id} shuttle, level ${n}`
          : kind === 'lift'
            ? `${id} lift ${n}`
            : `${kind === 'forklift' ? 'Forklift' : kind.toUpperCase()}${n ? ` ${n}` : ''} (${id})`,
  inspectorAt: 'At',
  inspectorGoingTo: 'Going to',
  inspectorInSystem: 'In system',
  chartCollecting: (label) => `${label}: collecting data`,
  chartSummary: (label, latest, peak) => `${label}: latest ${latest}, peak ${peak}`,
  capacityTitle: 'Capacity',
  capacityOffered: 'Offered',
  capacityAchieved: 'Achieved',
  capacityRange: 'Range',
  capacityBusiest: 'Busiest',
  capacityLegendAchieved: 'Achieved (mean, band = seed range)',
  capacityLegendKeepsUp: 'Keeps up with demand',
  capacityKnee: (x) => `knee ${x}`,
  capacityKeepsUp: (knee, cap, unit, binding) => `Keeps up to ${knee} ${unit}; at most about ${cap} ${unit}${binding ? `, limited by ${binding}` : ''}.`,
  capacityNeverKeepsUp: (load, unit, binding) => `Does not keep up even at ${load} ${unit}${binding ? `; limited by ${binding}` : ''}.`,
  scenario: 'Scenario',
  locale: '',
};

/**
 * Problems with a set of strings: keys that aren't string keys (with the closest
 * one), and entries of the wrong kind (text where a function is expected, or the
 * other way round). `unknown` are only suspicious; `wrong` would fail when shown.
 */
export function checkStrings(given: unknown): { unknown: string[]; wrong: string[] } {
  const out = { unknown: [] as string[], wrong: [] as string[] };
  if (given === undefined || given === null) return out;
  if (typeof given !== 'object' || Array.isArray(given)) {
    out.wrong.push(`strings must be an object of key: text, got ${Array.isArray(given) ? 'a list' : typeof given}`);
    return out;
  }
  const keys = Object.keys(defaultStrings);
  for (const [k, v] of Object.entries(given)) {
    if (k === 'lang') continue; // a strings.json may carry its language
    if (!Object.prototype.hasOwnProperty.call(defaultStrings, k)) {
      const near = closest(k, keys);
      out.unknown.push(`unknown string key "${k}"${near ? ` (did you mean "${near}"?)` : ''}: it is never shown`);
      continue;
    }
    if (v === undefined) continue;
    const want = typeof defaultStrings[k as keyof Strings];
    if (k === 'locale' && typeof v === 'string' && v !== '' && !validLocale(v))
      out.wrong.push(`strings.locale must be a BCP 47 language tag such as "de-DE", got ${JSON.stringify(v)}`);
    else if (typeof v !== want)
      out.wrong.push(`strings.${k} must be ${want === 'function' ? `a function (it formats values, like the English one: ${String(defaultStrings[k as keyof Strings]).slice(0, 60)})` : 'text'}, got ${v === null ? 'null' : typeof v}`);
  }
  return out;
}

/**
 * The full set of strings: the English defaults with `given` on top. A wrong
 * kind of entry throws a TypeError naming the key; an unknown key warns (in
 * development), naming `where`.
 */
export function resolveStrings(given: Partial<Strings> | undefined, where: string): Strings {
  const { unknown, wrong } = checkStrings(given);
  if (wrong.length) throw new TypeError(`${where}: ${wrong.join('; ')}`);
  for (const u of unknown) devWarnOnce(`openflow3d ${where}: ${u}`);
  // An entry left undefined (a translation missing that key) stays English.
  const out: Record<string, unknown> = { ...defaultStrings };
  for (const [k, v] of Object.entries(given ?? {})) if (v !== undefined) out[k] = v;
  return out as unknown as Strings;
}

/** True when `tag` is a language tag Intl accepts ("de", "de-DE", "pt-BR"). */
export function validLocale(tag: unknown): tag is string {
  if (typeof tag !== 'string' || !tag) return false;
  try {
    return Intl.getCanonicalLocales(tag).length === 1;
  } catch {
    return false;
  }
}

/** Durations and clock times below 0, NaN or infinite count as 0. */
export const nonNegative = (s: number): number => (Number.isFinite(s) ? Math.max(0, s) : 0);

/**
 * Simulation time as hh:mm:ss. Negative times show as 00:00:00, and so do
 * NaN and infinite ones (they are not times).
 */
export function clock(t: number): string {
  // A hair over, so 59.9999999 (float drift from the steps) reads as 00:01:00.
  const s = Math.floor(nonNegative(t) + 1e-6);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(Math.floor(s / 3600))}:${p(Math.floor(s / 60) % 60)}:${p(s % 60)}`;
}
