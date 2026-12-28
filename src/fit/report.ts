/**
 * The gap report: where a simulated layout and the plant's model disagree,
 * with a suggested change for each place. Suggestions are data. Nothing here
 * changes a scenario.
 */
import { type CentreOptions, centreAt, centreOptions } from './centre.js';
import { type FittedPoint, fitFromSamples } from './heights.js';
import { type Polyline, polyline } from './polyline.js';
import { type RestSample, restSamples } from './rest.js';
import { FIT_ITEM_KINDS, FIT_LIMITS, type FitItem, type FitItemKind, type FitVec3, numberOption } from './spec.js';
import { type ConveyorLikeOptions, type ConveyorLikeSurface, conveyorLike } from './surfaces.js';
import type { SurfaceIndex } from './surface.js';

/** Options for `gapReport`. */
export interface GapReportOptions {
  /** Differences up to this are not reported, metres. Default 0.02. */
  tolerance?: number;
  /** Distance between samples along a track, metres. Default 0.25. */
  step?: number;
  /** The distance from the model's surface up to where tracks and positions are, metres. Default 0: a track runs on the surface. */
  lift?: number;
  /** How far above and below an item's own height the model's surface is looked for, metres. Default 0.5 each. */
  above?: number;
  below?: number;
  /** The footprint and the choice of height, as in `restHeight`. */
  span?: number;
  casts?: number;
  quantile?: number;
  /** Check tracks against the middle between the model's side guides. Default true; where a side is missing nothing is reported. */
  guides?: boolean;
  /** How the sides are looked for (`guideCentre`). */
  centre?: CentreOptions;
  /** The shortest stretch of a track without model under it that is reported, metres. Default 0.5. */
  minUncovered?: number;
  /** Look for model surfaces that look like conveyors with no track on them. Default true. An object sets its options. */
  surfaces?: boolean | ConveyorLikeOptions;
}

/** A suggested change. Data only: apply it yourself, or not. */
export type FitSuggestion =
  /** Move the whole node by a vector. */
  | { change: 'move'; id: string; by: FitVec3 }
  /** Give a track these heights along its path (the fewest points that follow the model within the tolerance). */
  | { change: 'heights'; id: string; points: FittedPoint[] }
  /** Move a stretch of a track sideways: `right` metres to the right of travel (negative: left), from `from` to `to` metres along it. */
  | { change: 'shift'; id: string; right: number; from: number; to: number };

/** One place where the layout and the model disagree by more than the tolerance. */
export interface FitGap {
  /** The scenario node's id. */
  id: string;
  kind: FitItemKind;
  /**
   * Which way the model lies from the layout: the node should go "up" or
   * "down", or to the "left" or "right" of its direction of travel.
   */
  direction: 'up' | 'down' | 'left' | 'right';
  /** The largest difference in this place, metres. */
  distance: number;
  /** The stretch of the track, metres along it (both 0 for a station or storage position). */
  from: number;
  to: number;
  /** The layout's point where the difference is largest. */
  at: FitVec3;
  /** The same difference as a vector from the layout to the model. */
  vector: FitVec3;
  /**
   * True for a difference in height that nearly fills the height window
   * (`above`, `below`): the surface found may be another one, such as the
   * level above. Look before following the suggestion.
   */
  atEdge: boolean;
  suggestion: FitSuggestion;
}

/** A stretch of a track, or a position, with no model under it. */
export interface FitUncovered {
  id: string;
  kind: FitItemKind;
  from: number;
  to: number;
  /** Metres. */
  length: number;
  /** The layout's point in the middle of the stretch. */
  at: FitVec3;
  /** True when the model has surfaces along at least half of it, but only ones that face down: an underside, or triangles wound the wrong way round. */
  undersides: boolean;
}

/** What was measured for one item. */
export interface FitItemSummary {
  id: string;
  kind: FitItemKind;
  /** Metres along the path (0 for a position). */
  length: number;
  /** Samples taken, how many found a surface, and how many found both side guides. */
  samples: number;
  found: number;
  guided: number;
  /** The largest difference in height and sideways, metres; null when nothing could be measured. */
  vertical: number | null;
  lateral: number | null;
}

/** The gap report. */
export interface GapReport {
  /** The tolerance used, metres. */
  tolerance: number;
  /** Places where layout and model disagree, in the order of the items and along each. */
  gaps: FitGap[];
  /** Tracks and positions with no model under them. */
  uncovered: FitUncovered[];
  /** Model surfaces that look like conveyors with no track on them: a guess, see `ConveyorLikeSurface.confidence`. */
  surfaces: ConveyorLikeSurface[];
  /** One line per item. */
  items: FitItemSummary[];
  /** True when a list was cut at `FIT_LIMITS.maxFindings`. */
  truncated: boolean;
}

const median = (v: number[]): number => {
  const a = [...v].sort((x, y) => x - y);
  return a.length % 2 ? a[(a.length - 1) / 2]! : (a[a.length / 2 - 1]! + a[a.length / 2]!) / 2;
};

const maxAbs = (v: readonly number[]): number => {
  let m = 0;
  for (const x of v) if (Math.abs(x) > m) m = Math.abs(x);
  return m;
};
const range = (v: readonly number[]): number => {
  let lo = Infinity;
  let hi = -Infinity;
  for (const x of v) {
    if (x < lo) lo = x;
    if (x > hi) hi = x;
  }
  return hi - lo;
};

function checkItems(items: unknown): { item: FitItem; line: Polyline }[] {
  if (!Array.isArray(items)) throw new TypeError('gapReport: items must be a list of { id, kind, points }');
  if (items.length > FIT_LIMITS.maxItems) throw new RangeError(`gapReport: ${items.length} items; at most ${FIT_LIMITS.maxItems}`);
  const ids = new Set<string>();
  return items.map((raw, i) => {
    const it = raw as FitItem;
    const at = `gapReport: items[${i}]`;
    if (!it || typeof it !== 'object') throw new TypeError(`${at} must be { id, kind, points }`);
    if (typeof it.id !== 'string' || !it.id || it.id.length > FIT_LIMITS.maxId) throw new TypeError(`${at}.id must be a string of 1 to ${FIT_LIMITS.maxId} characters`);
    if (ids.has(it.id)) throw new RangeError(`${at}.id repeats an earlier id`);
    ids.add(it.id);
    if (!FIT_ITEM_KINDS.includes(it.kind)) throw new RangeError(`${at}.kind must be one of ${FIT_ITEM_KINDS.join(', ')}`);
    const line = polyline(at, it.points);
    if (it.kind === 'track' ? line.points.length < 2 : it.points.length !== 1) throw new RangeError(`${at}.points must be ${it.kind === 'track' ? 'two or more different points' : 'one point'}`);
    return { item: it, line };
  });
}

/**
 * Compare a simulated layout with the plant's model. For every track, station
 * and storage position: is the model's surface where the layout says (in
 * height, and for tracks sideways between the model's guides)? Returns each
 * place that is off by more than the tolerance with its node id, distance,
 * direction and a suggested change; the stretches with no model under them;
 * and model surfaces that look like conveyors but carry no track.
 *
 * Nothing is applied: the report is data.
 */
export function gapReport(index: SurfaceIndex, items: readonly FitItem[], opts: GapReportOptions = {}): GapReport {
  const where = 'gapReport';
  if (!opts || typeof opts !== 'object') throw new TypeError(`${where}: options must be an object`);
  const tolerance = numberOption(where, 'tolerance', opts.tolerance, 0.02, 0, 1e6);
  const lift = numberOption(where, 'lift', opts.lift, 0, -1e6, 1e6);
  const minUncovered = numberOption(where, 'minUncovered', opts.minUncovered, 0.5, 0, 1e6);
  const guides = opts.guides ?? true;
  if (typeof guides !== 'boolean') throw new TypeError(`${where}: guides must be true or false`);
  const centre = centreOptions(where, opts.centre ?? {});
  const rest = { step: opts.step, above: opts.above, below: opts.below, span: opts.span, casts: opts.casts, quantile: opts.quantile };
  const checked = checkItems(items);

  const gaps: FitGap[] = [];
  const uncovered: FitUncovered[] = [];
  const summaries: FitItemSummary[] = [];
  let truncated = false;
  const add = <T,>(list: T[], v: T) => {
    if (list.length < FIT_LIMITS.maxFindings) list.push(v);
    else truncated = true;
  };

  for (const { item, line } of checked) {
    const { id, kind } = item;
    // The model's surface is `lift` under the layout's heights: look for it there.
    const shifted: Polyline = lift ? { ...line, points: line.points.map((p) => [p[0], p[1] - lift, p[2]]) } : line;
    const samples: RestSample[] = restSamples(where, index, shifted, { ...rest, near: 'path' });
    const dv = samples.map((m) => (m.y === null ? null : m.y - m.point[1]));
    const found = dv.filter((d) => d !== null) as number[];
    const layoutPoint = (m: RestSample): FitVec3 => [m.point[0], m.point[1] + lift, m.point[2]];

    // No model under it.
    for (let i = 0; i < samples.length; ) {
      if (dv[i] !== null) {
        i++;
        continue;
      }
      let j = i;
      while (j + 1 < samples.length && dv[j + 1] === null) j++;
      // A stretch without model reaches half a step past its first and last sample, but not past the track's ends.
      const half = samples.length > 1 ? (samples[1]!.s - samples[0]!.s) / 2 : 0;
      const from = Math.max(0, samples[i]!.s - half);
      const to = Math.min(line.length, samples[j]!.s + half);
      if (kind !== 'track' || to - from >= minUncovered) {
        const under = samples.slice(i, j + 1).filter((m) => m.undersides > 0).length;
        add(uncovered, { id, kind, from, to, length: to - from, at: layoutPoint(samples[(i + j) >> 1]!), undersides: under * 2 >= j + 1 - i });
      }
      i = j + 1;
    }

    // Height.
    if (found.length && maxAbs(found) > tolerance) {
      const whole = range(found) <= tolerance;
      const by = median(found);
      const fitted = kind === 'track' && !whole ? fitFromSamples(samples, tolerance / 2, lift).points : [];
      for (let i = 0; i < samples.length; ) {
        const d = dv[i];
        if (d === null || d === undefined || Math.abs(d) <= tolerance) {
          i++;
          continue;
        }
        let j = i;
        let worst = i;
        while (j + 1 < samples.length) {
          const n = dv[j + 1];
          if (n === null || n === undefined || Math.abs(n) <= tolerance || n > 0 !== d > 0) break;
          j++;
          if (Math.abs(n) > Math.abs(dv[worst]!)) worst = j;
        }
        // One difference along the whole item is one gap, whatever lies between.
        if (whole) {
          j = samples.length - 1;
          for (let k = 0; k < samples.length; k++) if (dv[k] !== null && Math.abs(dv[k]!) > Math.abs(dv[worst]!)) worst = k;
        }
        const w = dv[worst]!;
        add(gaps, {
          id,
          kind,
          direction: w > 0 ? 'up' : 'down',
          distance: Math.abs(w),
          from: whole ? 0 : samples[i]!.s,
          to: whole ? line.length : samples[j]!.s,
          at: layoutPoint(samples[worst]!),
          vector: [0, w, 0],
          atEdge: samples[worst]!.atEdge,
          suggestion: whole || kind !== 'track' ? { change: 'move', id, by: [0, by, 0] } : { change: 'heights', id, points: fitted },
        });
        i = j + 1;
      }
    }

    // Sideways, between the model's guides: measured at the model's surface where it was found.
    let guided = 0;
    let lateral: number | null = null;
    if (guides && kind === 'track') {
      const off: (number | null)[] = samples.map((m) => {
        if (m.y === null) return null;
        const c = centreAt(index, [m.point[0], m.y, m.point[2]], m.tangent, centre);
        if (c.offset === null) return null;
        guided++;
        return c.offset;
      });
      const have = off.filter((d) => d !== null) as number[];
      if (have.length) {
        lateral = maxAbs(have);
        const whole = range(have) <= tolerance;
        for (let i = 0; i < samples.length; ) {
          const d = off[i];
          if (d === null || d === undefined || Math.abs(d) <= tolerance) {
            i++;
            continue;
          }
          let j = i;
          let worst = i;
          const stretch = [d];
          while (j + 1 < samples.length) {
            const n = off[j + 1];
            if (n === null || n === undefined || Math.abs(n) <= tolerance || n > 0 !== d > 0) break;
            j++;
            stretch.push(n);
            if (Math.abs(n) > Math.abs(off[worst]!)) worst = j;
          }
          if (whole) {
            j = samples.length - 1;
            for (let k = 0; k < samples.length; k++) if (off[k] !== null && Math.abs(off[k]!) > Math.abs(off[worst]!)) worst = k;
          }
          const w = off[worst]!;
          const m = samples[worst]!;
          add(gaps, {
            id,
            kind,
            direction: w > 0 ? 'right' : 'left',
            distance: Math.abs(w),
            from: whole ? 0 : samples[i]!.s,
            to: whole ? line.length : samples[j]!.s,
            at: layoutPoint(m),
            vector: [-m.tangent[1] * w, 0, m.tangent[0] * w],
            atEdge: false,
            suggestion: { change: 'shift', id, right: whole ? median(have) : median(stretch), from: whole ? 0 : samples[i]!.s, to: whole ? line.length : samples[j]!.s },
          });
          i = j + 1;
        }
      }
    }
    summaries.push({ id, kind, length: line.length, samples: samples.length, found: found.length, guided, vertical: found.length ? maxAbs(found) : null, lateral });
  }

  let surfaces: ConveyorLikeSurface[] = [];
  const s = opts.surfaces ?? true;
  if (s !== false) {
    if (s !== true && (typeof s !== 'object' || s === null)) throw new TypeError(`${where}: surfaces must be true, false or an options object`);
    const r = conveyorLike(index, checked.filter((c) => c.item.kind === 'track').map((c) => c.line), s === true ? {} : s);
    surfaces = r.surfaces;
    truncated ||= r.truncated;
  }
  return { tolerance, gaps, uncovered, surfaces, items: summaries, truncated };
}
