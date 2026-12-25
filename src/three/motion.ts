import type { FlowNode, Load } from '../core/load.js';
import { type Pose, type Vec3, pose as newPose, vec3 } from '../core/math.js';
import type { Simulation } from '../core/simulation.js';
import type { FlowView } from './view.js';
import { Station } from '../core/equipment/station.js';
import { Track } from '../core/track.js';
import { along, chordHeading, easeFrom } from './motion-math.js';

/** Which drawing refinements `loadMotion` makes. Every one is off unless set. */
export interface LoadMotionOptions {
  /**
   * On a conveyor, head the load along the chord between its front and back
   * (half its length either side of its centre) instead of along the polyline
   * piece under its centre, so it turns smoothly through corners and onto the
   * next belt where there is only one way on. Default false.
   */
  chordHeadings?: boolean;
  /**
   * Where one conveyor hands a load to the next (merges, transfers, the start
   * of a belt), ease the drawn position and heading from where the last belt
   * left it over the first `easeDistance` metres. Default false.
   */
  easedJoins?: boolean;
  /**
   * Ease a load from the end of its conveyor into its station slot (over the
   * time the belt takes to carry it `easeDistance`), and from the slot onto
   * the outgoing conveyor (over its first `easeDistance` metres). Default false.
   */
  stationEntry?: boolean;
  /** Metres a join or station move is eased over: a number > 0. Default: the load's length. */
  easeDistance?: number;
}

/**
 * Turns a load's simulated pose into the drawn one (`setMotion`,
 * `LoadLayer.motion`): may change `pose` in place, and returns it.
 */
export type LoadMotion = (load: Load, pose: Pose, sim: Simulation) => Pose;

const gap = (a: Vec3, b: Vec3): number => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const copy = (p: Vec3, out: Vec3): Vec3 => ((out.x = p.x), (out.y = p.y), (out.z = p.z), out);
const KEYS = ['chordHeadings', 'easedJoins', 'stationEntry', 'easeDistance'];

/**
 * Believable load motion for the 3D view, visual only: loads turn through
 * corners, glide across joins between belts and into and out of station slots
 * instead of snapping. Each drawn pose is a pure function of the simulation's
 * state and time (seek or replay draws the same frame), and nothing is
 * written back: timing, events, KPIs and the run fingerprint are unchanged.
 * Give the result to a view with `setMotion(view, ...)`.
 */
export function loadMotion(opts: LoadMotionOptions = {}): LoadMotion {
  if (typeof opts !== 'object' || opts === null) throw new TypeError(`loadMotion: options must be an object, got ${opts === null ? 'null' : typeof opts}`);
  for (const k of Object.keys(opts)) if (!KEYS.includes(k)) throw new TypeError(`loadMotion: unknown option "${k}" (known: ${KEYS.join(', ')})`);
  for (const k of KEYS.slice(0, 3)) {
    const v = (opts as Record<string, unknown>)[k];
    if (v !== undefined && typeof v !== 'boolean') throw new TypeError(`loadMotion: ${k} must be true or false, got ${JSON.stringify(v)}`);
  }
  const dist = opts.easeDistance;
  if (dist !== undefined && !(typeof dist === 'number' && Number.isFinite(dist) && dist > 0)) throw new RangeError(`loadMotion: easeDistance must be a number of metres > 0, got ${JSON.stringify(dist)}`);
  const chord = opts.chordHeadings === true;
  const joins = opts.easedJoins === true;
  const station = opts.stationEntry === true;
  const from = newPose();
  const start = newPose();
  const tmp = newPose();
  const b = vec3();
  const f = vec3();

  /**
   * A point `d` metres along `t`, carried on along `beyond` (or straight on)
   * past either end. A gap between the two belts' ends is closed over `half`
   * metres, so the point moves on without a jump.
   */
  const at = (t: Track, d: number, beyond: Track | null, half: number, out: Vec3): Vec3 => {
    const len = t.path.length;
    if (d >= 0 && d <= len) return copy(t.path.pointAt(d, tmp), out);
    const before = d < 0;
    const e = before ? -d : d - len;
    if (!beyond) return along(t.path.pointAt(before ? 0 : len, tmp), before ? d : e, out);
    const bl = beyond.path.length;
    copy(beyond.path.pointAt(before ? bl - e : e, tmp), out);
    const k = Math.max(0, 1 - e / half);
    const mine = before ? t.path.start : t.path.end;
    const theirs = before ? beyond.path.end : beyond.path.start;
    out.x += (mine.x - theirs.x) * k;
    out.y += (mine.y - theirs.y) * k;
    out.z += (mine.z - theirs.z) * k;
    return out;
  };

  /** How `t` draws `load` with its centre at `s`, coming from belt `back` (null: unknown). */
  const drawn = (t: Track, s: number, load: Load, back: Track | null, out: Pose): Pose => {
    t.path.pointAt(s, out);
    if (!chord) return out;
    const half = load.length / 2;
    const next = t.exits.length === 1 && t.exits[0] instanceof Track ? t.exits[0] : null;
    at(t, s - half, back, half, b);
    at(t, s + half, next, half, f);
    return chordHeading(b, f, out);
  };

  if (!chord && !joins && !station) return (_load, pose) => pose;
  return (load, pose, sim) => {
    const h = load.holder;
    if (!h) return pose;
    const [prev, prev2, t0] = recent(load, h, sim);
    if (h instanceof Track) {
      const len = h.path.length;
      const back = prev instanceof Track ? prev : prev === undefined && h.feeders.length === 1 ? (h.feeders[0] as Track) : null;
      if (chord) drawn(h, load.s, load, back, pose);
      const s = load.s;
      if (s < len && ((joins && prev instanceof Track) || (station && prev instanceof Station))) {
        if (prev instanceof Track) drawn(prev, prev.path.length, load, prev2 instanceof Track ? prev2 : null, from);
        else (prev as Station).poseOf(load, from);
        drawn(h, 0, load, back, start);
        // Over the ease distance, or the gap if longer, so the drawn load never moves much faster than the belt.
        const d = Math.min(Math.max(dist ?? load.length, gap(from, start)), len);
        if (s < d) easeFrom(from, start, pose, s / d, pose);
      }
    } else if (station && h instanceof Station && prev instanceof Track) {
      drawn(prev, prev.path.length, load, prev2 instanceof Track ? prev2 : null, from);
      const speed = prev.speed > 0 ? prev.speed : 1;
      const u = ((sim.time - t0) * speed) / Math.max(dist ?? load.length, gap(from, pose));
      if (u < 1) easeFrom(from, pose, pose, u, pose);
    }
    return pose;
  };
}

/**
 * Draw `view`'s loads with `motion` (from `loadMotion`), or as simulated
 * (null). Visual only: the simulation, its events and KPIs are not touched.
 * A paused view is drawn again at once; a playing one from its next frame.
 * Lives here, not on `FlowView`, so pages that don't use it don't carry it.
 */
export function setMotion(view: FlowView, motion: LoadMotion | null): void {
  if (!view || typeof view !== 'object' || !view.loads) throw new TypeError('setMotion: view must be a FlowView');
  if (motion != null && typeof motion !== 'function') throw new TypeError(`setMotion: motion must be a function from loadMotion(...) or null, got ${typeof motion}`);
  view.loads.motion = motion ?? null;
  if (!view.playing) view.renderAt(view.sim.time);
}

/**
 * The node that held `load` before `holder`, the one before that, and when it
 * entered `holder`, from its history. A node is null when the history shows
 * there was none (or it is no longer known), undefined when older history was
 * dropped (`loadHistory`) so it cannot be told.
 */
function recent(load: Load, holder: FlowNode, sim: Simulation): [FlowNode | null | undefined, FlowNode | null | undefined, number] {
  const hist = load.history;
  const found: string[] = [];
  let t0 = NaN;
  for (let i = hist.length - 1; i >= 0 && found.length < 3; i--) {
    const e = hist[i]!;
    if (e.event !== 'enter') continue;
    if (!found.length) {
      if (e.at !== holder.id) return [undefined, undefined, NaN];
      t0 = e.t;
    } else if (e.at === found[found.length - 1]) {
      // Placed again on the same node: it entered earlier than that.
      if (found.length === 1) t0 = e.t;
      continue;
    }
    found.push(e.at);
  }
  const truncated = hist.length >= load.historyLimit;
  const node = (k: number): FlowNode | null | undefined => {
    const id = found[k];
    if (id === undefined) return truncated ? undefined : null;
    if (!sim.hasId(id)) return null;
    try {
      return sim.node(id);
    } catch {
      return null;
    }
  };
  return [node(1), node(2), t0];
}
