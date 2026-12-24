/**
 * What tracks show: the paths walked or driven, where tags spent their time
 * (occupancy) and where they stood still (dwell), and distance, moving and still
 * time per tag. Pure functions of a recording, so a simulation's recording
 * (`recordSimTracks`) and a real one are read the same way and can be compared.
 */
import { type TracksRecording, type TrackPoint } from './recording.js';
import type { TagKind } from './tags.js';

/** Which tags and which window. */
export interface TrackFilter {
  from?: number;
  to?: number;
  /** Only these tags. */
  tags?: readonly string[];
  /** Only tags of this kind (from the recording's tag map). */
  kind?: TagKind;
  /** Only tags of this team. */
  team?: string;
  /** Seconds between two positions above which the tag is taken as unseen in between, not moving straight. Default 10. */
  gap?: number;
}

/** Below this speed (m/s), a tag counts as still. */
export const STILL_SPEED = 0.2;

function chosen(r: TracksRecording, f: TrackFilter): [string, TrackPoint[]][] {
  return Object.entries(r.points).filter(([tag]) => {
    if (f.tags && !f.tags.includes(tag)) return false;
    const info = r.tagMap?.tags[tag];
    if (f.kind && info?.kind !== f.kind) return false;
    if (f.team && info?.team !== f.team) return false;
    return true;
  });
}

/** Each pair of consecutive positions inside the window (clipped to it) and not across a gap. */
function* segments(l: readonly TrackPoint[], f: TrackFilter): Generator<[a: TrackPoint, b: TrackPoint]> {
  const from = f.from ?? -Infinity;
  const to = f.to ?? Infinity;
  const gap = f.gap ?? 10;
  for (let i = 1; i < l.length; i++) {
    let a = l[i - 1]!;
    let b = l[i]!;
    if (b[0] <= from || a[0] >= to || b[0] - a[0] > gap || b[0] <= a[0]) continue;
    const at = (t: number): TrackPoint => {
      const k = (t - a[0]) / (b[0] - a[0]);
      return [t, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
    };
    if (a[0] < from) a = at(from);
    if (b[0] > to) b = at(to);
    yield [a, b];
  }
}

/** One tag's path as lines (split where it was unseen), [x, z] points. */
export interface TrackPath {
  tag: string;
  lines: [x: number, z: number][][];
  /** Metres along the path in the window. */
  metres: number;
}

/** The paths (a spaghetti diagram) of the chosen tags in the window. */
export function trackPaths(r: TracksRecording, f: TrackFilter = {}): TrackPath[] {
  return chosen(r, f).map(([tag, l]) => {
    const lines: [number, number][][] = [];
    let cur: [number, number][] | null = null;
    let lastT = NaN;
    let metres = 0;
    for (const [a, b] of segments(l, f)) {
      if (!cur || a[0] !== lastT) lines.push((cur = [[a[1], a[2]]]));
      cur.push([b[1], b[2]]);
      metres += Math.hypot(b[1] - a[1], b[2] - a[2]);
      lastT = b[0];
    }
    return { tag, lines, metres };
  });
}

/** Seconds spent in each cell of a grid over the floor. */
export interface TrackGrid {
  /** Cell size, metres. */
  cell: number;
  /** World x and z of the grid's corner (cell [0, 0] spans x0…x0+cell, z0…z0+cell). */
  x0: number;
  z0: number;
  cols: number;
  rows: number;
  /** Tag-seconds per cell, row by row (index = row × cols + col). */
  seconds: number[];
  /** The largest value. */
  max: number;
}

/**
 * Tag-seconds per floor cell: `occupancy` counts every second seen, `dwell` only
 * seconds below `STILL_SPEED` (standing, waiting, working in one place). Each
 * segment is split into steps of at most `step` seconds (default 1) and each step
 * counted in the cell it is in at its middle.
 */
export function trackGrid(r: TracksRecording, f: TrackFilter & { cell?: number; step?: number; dwell?: boolean; bounds?: { x0: number; z0: number; x1: number; z1: number } } = {}): TrackGrid {
  const cell = f.cell ?? 1;
  const step = f.step ?? 1;
  if (!(cell > 0) || !(step > 0)) throw new RangeError('trackGrid: cell and step must be above 0');
  if (f.bounds && !(['x0', 'z0', 'x1', 'z1'] as const).every((k) => Number.isFinite(f.bounds![k]))) throw new RangeError('trackGrid: bounds x0, z0, x1 and z1 must be numbers');
  if (f.bounds && !(f.bounds.x1 >= f.bounds.x0 && f.bounds.z1 >= f.bounds.z0)) throw new RangeError('trackGrid: bounds x1 and z1 must not be below x0 and z0');
  const list = chosen(r, f);
  let b = f.bounds;
  if (!b) {
    let x0 = Infinity;
    let z0 = Infinity;
    let x1 = -Infinity;
    let z1 = -Infinity;
    for (const [, l] of list)
      for (const p of l) {
        x0 = Math.min(x0, p[1]);
        z0 = Math.min(z0, p[2]);
        x1 = Math.max(x1, p[1]);
        z1 = Math.max(z1, p[2]);
      }
    b = x0 === Infinity ? { x0: 0, z0: 0, x1: cell, z1: cell } : { x0, z0, x1, z1 };
  }
  const x0 = Math.floor(b.x0 / cell) * cell;
  const z0 = Math.floor(b.z0 / cell) * cell;
  const cols = Math.max(1, Math.floor((b.x1 - x0) / cell) + 1);
  const rows = Math.max(1, Math.floor((b.z1 - z0) / cell) + 1);
  if (cols * rows > 4_000_000) throw new RangeError(`trackGrid: ${cols} × ${rows} cells is too many; use a larger cell`);
  const seconds: number[] = new Array(cols * rows).fill(0);
  for (const [, l] of list)
    for (const [a, c] of segments(l, f)) {
      const dt = c[0] - a[0];
      if (f.dwell && Math.hypot(c[1] - a[1], c[2] - a[2]) / dt >= STILL_SPEED) continue;
      const k = Math.max(1, Math.ceil(dt / step - 1e-9));
      for (let i = 0; i < k; i++) {
        const m = (i + 0.5) / k;
        const col = Math.floor((a[1] + (c[1] - a[1]) * m - x0) / cell);
        const row = Math.floor((a[2] + (c[2] - a[2]) * m - z0) / cell);
        if (col >= 0 && col < cols && row >= 0 && row < rows) seconds[row * cols + col]! += dt / k;
      }
    }
  return { cell, x0, z0, cols, rows, seconds, max: seconds.reduce((m, v) => Math.max(m, v), 0) };
}

/** Movement of one tag in the window. */
export interface TagMovement {
  tag: string;
  kind?: TagKind;
  team?: string;
  /** Metres moved. */
  metres: number;
  /** Seconds moving (at least `STILL_SPEED`). */
  moving: number;
  /** Seconds still. */
  still: number;
  /** Seconds in the window not seen (in a gap, or before its first or after its last position). */
  unseen: number;
  /** Moving share of the time seen: moving / (moving + still). */
  movingShare: number;
}

/** Distance, moving and still time per tag. The window defaults to the recording's span. */
export function trackMovement(r: TracksRecording, f: TrackFilter = {}): TagMovement[] {
  let from = f.from;
  let to = f.to;
  if (from === undefined || to === undefined) {
    let a = Infinity;
    let b = -Infinity;
    for (const l of Object.values(r.points))
      if (l.length) {
        a = Math.min(a, l[0]![0]);
        b = Math.max(b, l[l.length - 1]![0]);
      }
    from ??= a === Infinity ? 0 : a;
    to ??= b === -Infinity ? 0 : b;
  }
  const w = { ...f, from, to };
  return chosen(r, w).map(([tag, l]) => {
    let metres = 0;
    let moving = 0;
    let still = 0;
    for (const [a, b] of segments(l, w)) {
      const dt = b[0] - a[0];
      const d = Math.hypot(b[1] - a[1], b[2] - a[2]);
      metres += d;
      if (d / dt >= STILL_SPEED) moving += dt;
      else still += dt;
    }
    const info = r.tagMap?.tags[tag];
    return { tag, ...(info?.kind && { kind: info.kind }), ...(info?.team !== undefined && { team: info.team }), metres, moving, still, unseen: Math.max(0, to! - from! - moving - still), movingShare: moving + still > 0 ? moving / (moving + still) : 0 };
  });
}

/** Planned against real, per group (kind, team, or all): mean metres per hour seen and moving share, side by side. */
export interface MovementComparison {
  group: string;
  planned: { tags: number; metresPerHour: number; movingShare: number };
  real: { tags: number; metresPerHour: number; movingShare: number };
}

/** Compare two recordings (such as a simulation's and the floor's) by kind (default), team, or "all". */
export function compareMovement(planned: TracksRecording, real: TracksRecording, opts: { by?: 'kind' | 'team' | 'all'; gap?: number } = {}): MovementComparison[] {
  const by = opts.by ?? 'kind';
  const sum = (r: TracksRecording) => {
    const g = new Map<string, { tags: number; metres: number; seen: number; moving: number }>();
    for (const m of trackMovement(r, { gap: opts.gap })) {
      const key = by === 'all' ? 'all' : ((by === 'kind' ? m.kind : m.team) ?? '(none)');
      const x = g.get(key) ?? { tags: 0, metres: 0, seen: 0, moving: 0 };
      x.tags++;
      x.metres += m.metres;
      x.seen += m.moving + m.still;
      x.moving += m.moving;
      g.set(key, x);
    }
    return g;
  };
  const a = sum(planned);
  const b = sum(real);
  const of = (x?: { tags: number; metres: number; seen: number; moving: number }) => ({ tags: x?.tags ?? 0, metresPerHour: x && x.seen > 0 ? (x.metres / x.seen) * 3600 : 0, movingShare: x && x.seen > 0 ? x.moving / x.seen : 0 });
  return [...new Set([...a.keys(), ...b.keys()])].sort().map((group) => ({ group, planned: of(a.get(group)), real: of(b.get(group)) }));
}
