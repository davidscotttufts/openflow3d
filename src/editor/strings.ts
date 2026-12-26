// The layout editor's visible text, for translation. Every entry has an
// English default; pass the ones you change (`mountLayoutEditor({ strings })`).

/** The editor's text. Kinds of equipment are named in `kinds`. */
export interface EditorStrings {
  /** Name of the drawing area (read by screen readers). */
  canvasLabel: string;
  /** Keyboard help for the drawing area (read by screen readers, shown by the help button). */
  keyboardHelp: string;
  toolbar: string;
  palette: string;
  select: string;
  drawTrack: string;
  arc: string;
  undo: string;
  redo: string;
  duplicate: string;
  rotate: string;
  remove: string;
  grid: string;
  snap: string;
  fit: string;
  zoomIn: string;
  zoomOut: string;
  /** The toggle that shows the layout in a 3D orbit view while editing (editing waits). */
  look: string;
  /** Announced when the 3D look starts. */
  looking: string;
  load: string;
  exportJson: string;
  run: string;
  edit: string;
  /** Running: the controls of the view. */
  play: string;
  pause: string;
  speed: string;
  /** Name of the simulation clock. */
  time: string;
  /** Starts the run again from time 0 (a run only goes forward). */
  restart: string;
  /** Name of the group of view buttons, and the buttons. */
  viewGroup: string;
  viewPlan: string;
  view3D: string;
  viewWalk: string;
  items: string;
  properties: string;
  problems: string;
  noProblems: string;
  noSelection: string;
  exits: string;
  addExit: string;
  removeExit: (id: string) => string;
  unset: string;
  /** Names of the kinds of equipment, by node type. */
  kinds: Record<string, string>;
  /** Announcements. */
  added: (id: string) => string;
  removed: (id: string) => string;
  moved: (id: string, x: number, z: number) => string;
  turned: (id: string, deg: number) => string;
  selected: (id: string, kind: string) => string;
  connected: (from: string, to: string) => string;
  undone: (label: string) => string;
  redone: (label: string) => string;
  problemCount: (errors: number, warnings: number) => string;
  cannotRun: (errors: number) => string;
  running: string;
  drawing: string;
  nothingToUndo: string;
}

export const defaultEditorStrings: EditorStrings = {
  canvasLabel: 'Layout plan',
  keyboardHelp:
    'Tab to a piece in the item list to select it. Arrow keys move the selection one grid step (Shift: ten). R turns it 15°, Shift+R 90°. Delete removes it. Ctrl or Cmd+D duplicates it. Ctrl or Cmd+Z undoes, Shift+Ctrl or Cmd+Z (or Ctrl+Y) redoes. Escape clears the selection or stops drawing. + and − zoom, F fits the layout, V turns the 3D look on and off; Shift+arrows pan when nothing is selected.',
  toolbar: 'Layout tools',
  palette: 'Equipment',
  select: 'Select',
  drawTrack: 'Draw track',
  arc: 'Arc',
  undo: 'Undo',
  redo: 'Redo',
  duplicate: 'Duplicate',
  rotate: 'Turn 15°',
  remove: 'Delete',
  grid: 'Grid (m)',
  snap: 'Snap',
  fit: 'Fit',
  zoomIn: 'Zoom in',
  zoomOut: 'Zoom out',
  look: '3D look',
  looking: 'The layout in 3D: drag to turn it, scroll to zoom. Editing waits; Escape or 3D look returns to the plan.',
  load: 'Open scenario',
  exportJson: 'Export JSON',
  run: 'Run',
  edit: 'Back to editing',
  play: 'Play',
  pause: 'Pause',
  speed: 'Speed',
  time: 'Time',
  restart: 'Restart',
  viewGroup: 'View',
  viewPlan: 'Plan',
  view3D: '3D',
  viewWalk: 'Walk',
  items: 'Items',
  properties: 'Properties',
  problems: 'Problems',
  noProblems: 'No problems: the scenario is valid.',
  noSelection: 'Select an item to see its properties.',
  exits: 'Exits (leads into)',
  addExit: 'Add exit',
  removeExit: (id) => `Remove exit ${id}`,
  unset: '(default)',
  kinds: {
    track: 'Track',
    source: 'Source',
    sink: 'Sink',
    station: 'Station',
    aisle: 'Storage aisle',
    workstation: 'Workstation',
    sorter: 'Sorter',
    palletizer: 'Palletizer',
    depalletizer: 'Depalletizer',
    dock: 'Dock',
    fleet: 'Fleet',
    crew: 'Crew',
  },
  added: (id) => `Added ${id}`,
  removed: (id) => `Deleted ${id}`,
  moved: (id, x, z) => `${id} at x ${x}, z ${z}`,
  turned: (id, deg) => `${id} turned to ${deg}°`,
  selected: (id, kind) => `${id} selected (${kind})`,
  connected: (from, to) => `${from} leads into ${to}`,
  undone: (label) => `Undone: ${label}`,
  redone: (label) => `Redone: ${label}`,
  problemCount: (e, w) => `${e} ${e === 1 ? 'error' : 'errors'}, ${w} ${w === 1 ? 'warning' : 'warnings'}`,
  cannotRun: (e) => `Fix ${e} ${e === 1 ? 'error' : 'errors'} first`,
  running: 'Running the edited layout',
  drawing: 'Drawing a track: click to add points, hold Shift for an arc, double-click or press Enter to finish, Escape to stop.',
  nothingToUndo: 'Nothing to undo',
};

/**
 * The English text with the given entries in its place. An unknown key throws
 * a RangeError, unless `ignoreUnknown` is true: then a host app's whole
 * catalogue can be passed, and only the editor's keys are taken. `who` (or
 * the string given instead of options) is named in errors.
 */
export function editorStrings(given: Partial<EditorStrings> | undefined, who?: string): EditorStrings;
export function editorStrings(given: Partial<EditorStrings> | Record<string, unknown> | undefined, opts: { who?: string; ignoreUnknown?: boolean }): EditorStrings;
export function editorStrings(given: Partial<EditorStrings> | Record<string, unknown> | undefined, opts: string | { who?: string; ignoreUnknown?: boolean } = 'LayoutEditor'): EditorStrings {
  const { who = 'LayoutEditor', ignoreUnknown = false } = typeof opts === 'string' ? { who: opts } : opts;
  if (given === undefined) return defaultEditorStrings;
  if (!given || typeof given !== 'object' || Array.isArray(given)) throw new TypeError(`${who}: strings must be an object of key: text, got ${String(given)}`);
  const out = { ...defaultEditorStrings } as Record<string, unknown>;
  for (const [k, v] of Object.entries(given)) {
    const was = (defaultEditorStrings as unknown as Record<string, unknown>)[k];
    if (was === undefined && ignoreUnknown) continue;
    if (was === undefined) throw new RangeError(`${who}: strings.${k} is not an editor string (see EditorStrings)`);
    if (v === undefined) continue;
    if (typeof v !== typeof was) throw new TypeError(`${who}: strings.${k} must be ${typeof was === 'function' ? 'a function' : typeof was === 'object' ? 'an object of type: name' : 'text'}, got ${typeof v}`);
    out[k] = typeof was === 'object' ? { ...(was as object), ...(v as object) } : v;
  }
  return out as unknown as EditorStrings;
}
