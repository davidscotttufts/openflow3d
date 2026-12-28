// Moving a fragment's nodes into place, and rewriting the ids they name.
// Plain JSON in, plain JSON out: the nodes are copies the caller owns.
import { vec3 } from '../core/math.js';
import { Path } from '../core/path.js';
import { nodeKind } from '../scenario/kinds.js';
import type { PathSpec } from '../scenario/spec.js';

type Obj = Record<string, unknown>;
export const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** A rigid move on the floor: turn by `rotate` degrees about the vertical axis, then shift by `at`. */
export interface Placement {
  at: [number, number, number];
  rotate: number;
}

/** True when the placement moves nothing (then values are copied bit for bit). */
export const isIdentity = (p: Placement) => p.rotate === 0 && p.at[0] === 0 && p.at[1] === 0 && p.at[2] === 0;

/** cos and sin of `deg`, exact for multiples of 90° (so a quarter turn gives 0, not 6e-17). */
function cosSin(deg: number): [number, number] {
  const q = ((deg % 360) + 360) % 360;
  if (q === 0) return [1, 0];
  if (q === 90) return [0, 1];
  if (q === 180) return [-1, 0];
  if (q === 270) return [0, -1];
  const r = (deg * Math.PI) / 180;
  return [Math.cos(r), Math.sin(r)];
}

/** Rounded to a nanometre, so 0.1 + 0.2 lands on the number 0.3 is written as; never -0. */
const clean = (v: number) => Math.round(v * 1e9) / 1e9 || 0;

/** The functions that move points, offsets and headings by a placement. */
export function mover(p: Placement) {
  const [c, s] = cosSin(p.rotate);
  return {
    point: (v: unknown): unknown => {
      if (!(Array.isArray(v) && v.length === 3 && v.every(isNum))) return v;
      const [x, y, z] = v as [number, number, number];
      return [clean(x * c - z * s + p.at[0]), clean(y + p.at[1]), clean(x * s + z * c + p.at[2])];
    },
    offset: (v: unknown): unknown => {
      if (!(Array.isArray(v) && v.length === 2 && v.every(isNum))) return v;
      const [x, z] = v as [number, number];
      return [clean(x * c - z * s), clean(x * s + z * c)];
    },
    heading: (v: unknown): unknown => (isNum(v) ? clean(v + p.rotate) : v),
  };
}

/**
 * Move one node (a copy, changed in place). Positions, path starts and `to`
 * points, waypoints, homes, the [dx, dz] offsets of pickups, drop-offs and
 * inducts, headings and yaws turn and shift; values in a node's own frame
 * (`operatorAt`, a dock's `unloadTo`) and lengths do not change.
 */
export function placeNode(n: Obj, p: Placement): void {
  if (isIdentity(p)) return;
  const m = mover(p);
  const turned = p.rotate !== 0;
  const pathOf = (path: unknown) => {
    if (!isObj(path)) return;
    path.start = m.point(path.start);
    // A path without a heading heads along +x: it turns with the rest.
    if (turned) path.heading = m.heading(path.heading ?? 0);
    if (Array.isArray(path.segments)) for (const seg of path.segments) if (isObj(seg) && 'to' in seg) seg.to = m.point(seg.to);
  };
  const points = (rec: unknown) => {
    if (isObj(rec)) for (const k of Object.keys(rec)) rec[k] = m.point(rec[k]);
  };
  switch (n.type) {
    case 'track':
      pathOf(n.path);
      break;
    case 'sorter':
      pathOf(n.path);
      if (Array.isArray(n.inducts)) for (const x of n.inducts) if (isObj(x) && x.place !== undefined) x.place = m.offset(x.place);
      break;
    case 'station':
    case 'aisle':
    case 'workstation':
    case 'palletizer':
    case 'depalletizer':
    case 'dock':
      n.position = m.point(n.position);
      if (turned) n.yaw = m.heading(n.yaw ?? 0);
      break;
    case 'sink':
      if (n.position !== undefined) n.position = m.point(n.position);
      break;
    case 'lift':
      n.position = m.point(n.position);
      if (turned) n.yaw = m.heading(n.yaw ?? 0);
      // Level heights are world heights: they rise with the placement.
      if (p.at[1] !== 0 && Array.isArray(n.levels)) for (const l of n.levels) if (isObj(l) && isNum(l.height)) l.height = clean(l.height + p.at[1]);
      break;
    case 'crew':
      n.home = m.point(n.home);
      if (isObj(n.walkGraph)) points(n.walkGraph.waypoints);
      break;
    case 'fleet':
      points(n.waypoints);
      if (Array.isArray(n.pickups))
        for (const x of n.pickups) {
          if (!isObj(x)) continue;
          if (x.place !== undefined) x.place = m.offset(x.place);
          // Without a queue heading, loads queue along −x (180°): that direction turns too.
          if (turned) x.queueHeading = m.heading(x.queueHeading ?? 180);
        }
      if (Array.isArray(n.dropoffs)) for (const x of n.dropoffs) if (isObj(x) && x.place !== undefined) x.place = m.offset(x.place);
      break;
  }
}

/** Where a load spec sends its load: `dest`, one id or a list, and the stops of its `route`, each one id or a list. */
function dest(load: unknown, at: string, f: (v: string, path: string) => string): void {
  if (!isObj(load)) return;
  const ids = (v: unknown, p: string): unknown => (typeof v === 'string' ? f(v, p) : Array.isArray(v) ? v.map((d, j) => (typeof d === 'string' ? f(d, `${p}[${j}]`) : d)) : v);
  if (load.dest !== undefined) load.dest = ids(load.dest, `${at}.dest`);
  if (Array.isArray(load.route)) load.route = load.route.map((stop, i) => ids(stop, `${at}.route[${i}]`));
}

/**
 * Call `f` on every node id a node names (exits, outputs, chutes, a crew, load
 * destinations) and store what it returns. `at` is the node's path, for messages.
 */
export function nodeRefs(n: Obj, at: string, f: (v: string, path: string) => string): void {
  const one = (o: Obj, k: string, p: string) => {
    if (typeof o[k] === 'string') o[k] = f(o[k] as string, `${p}.${k}`);
  };
  switch (n.type) {
    case 'track':
      if (Array.isArray(n.exits)) n.exits = n.exits.map((e, j) => (typeof e === 'string' ? f(e, `${at}.exits[${j}]`) : e));
      break;
    case 'station':
      one(n, 'output', at);
      one(n, 'crew', at);
      break;
    case 'aisle':
      one(n, 'output', at);
      if (isObj(n.fill)) dest(n.fill.load, `${at}.fill.load`, f);
      if (Array.isArray(n.front)) n.front.forEach((x, j) => isObj(x) && one(x, 'output', `${at}.front[${j}]`));
      break;
    case 'source':
      one(n, 'output', at);
      dest(n.load, `${at}.load`, f);
      break;
    case 'sorter':
      if (Array.isArray(n.chutes)) n.chutes.forEach((x, j) => isObj(x) && one(x, 'to', `${at}.chutes[${j}]`));
      break;
    case 'workstation':
      one(n, 'sourceOutput', at);
      one(n, 'orderOutput', at);
      break;
    case 'fleet':
      if (Array.isArray(n.dropoffs)) n.dropoffs.forEach((x, j) => isObj(x) && one(x, 'output', `${at}.dropoffs[${j}]`));
      break;
    case 'palletizer':
      one(n, 'output', at);
      dest(n.pallet, `${at}.pallet`, f);
      break;
    case 'depalletizer':
      one(n, 'output', at);
      one(n, 'palletOutput', at);
      dest(n.case, `${at}.case`, f);
      break;
    case 'dock':
      one(n, 'output', at);
      dest(n.load, `${at}.load`, f);
      break;
    case 'lift':
      if (Array.isArray(n.levels)) n.levels.forEach((x, j) => isObj(x) && one(x, 'output', `${at}.levels[${j}]`));
      break;
  }
}

/** The ids of a node's named ends that others send loads to: a workstation's "<id>.source" and "<id>.order", a lift's "<id>.L<k>.in", an aisle's in and both lanes' "<id>.F<k>.in". */
export function portIds(n: Obj): string[] {
  if (typeof n.id !== 'string') return [];
  if (n.type === 'workstation') return [`${n.id}.source`, `${n.id}.order`];
  if (n.type === 'lift' && Array.isArray(n.levels)) return n.levels.map((_, k) => `${n.id}.L${k + 1}.in`);
  if (n.type === 'aisle' && Array.isArray(n.front)) return n.front.flatMap((l, k) => (isObj(l) && l.role === 'out' ? [] : [`${n.id}.F${k + 1}.in`]));
  return [];
}

/**
 * A lift end or an aisle lane end a fragment port can name, "<lift>.L<k>.in" or ".out", "<aisle>.F<k>.in" or ".out":
 * the node's id (`lift`), the level or lane (from 1), the direction, and `lane` for an aisle's.
 */
export function liftEnd(ref: string): { lift: string; level: number; direction: 'in' | 'out'; lane: boolean } | null {
  const m = /^(.+)\.([LF])([1-9]\d*)\.(in|out)$/.exec(ref);
  return m ? { lift: m[1]!, level: Number(m[3]), direction: m[4] as 'in' | 'out', lane: m[2] === 'F' } : null;
}

/**
 * The level of a lift or the lane of an aisle that `e` names on node `n`: the object (its `output` is the out end),
 * the in end's id, its world height and its name ("L2", "F3"); null when `n` has no such level or lane (`problem`
 * says why); undefined when `n` is not a lift (L) or an aisle with front lanes (F).
 */
export function endOf(n: Obj, e: { level: number; direction: 'in' | 'out'; lane: boolean }): { level: Obj; id: string; height: number; name: string } | { problem: string } | undefined {
  const list = e.lane ? (n.type === 'aisle' ? n.front : undefined) : n.type === 'lift' ? n.levels : undefined;
  if (!Array.isArray(list)) return undefined;
  const c = e.lane ? 'F' : 'L', name = `${c}${e.level}`, level = list[e.level - 1];
  const what = e.lane ? 'aisle' : 'lift', kind = e.lane ? 'lanes' : 'levels';
  if (!isObj(level)) return { problem: `${what} "${String(n.id)}" has ${kind} ${c}1 to ${c}${list.length}, not ${name}` };
  if (e.lane && (level.role === 'out' ? 'in' : level.role === 'in' ? 'out' : '') === e.direction) return { problem: `${name} of aisle "${String(n.id)}" is an ${String(level.role)} lane, so it has no ${e.direction} end` };
  const y0 = e.lane && Array.isArray(n.position) && isNum(n.position[1]) ? n.position[1] : 0;
  return { level, id: `${String(n.id)}.${name}.in`, height: y0 + (level.height as number), name };
}

/** The ids a node brings: its own, and those of its inducts, pickups, drop-offs and workstation ports. */
export function ownIds(n: Obj, at: string): { id: string; path: string }[] {
  const out: { id: string; path: string }[] = [];
  if (typeof n.id === 'string') out.push({ id: n.id, path: `${at}.id` });
  const sub = (list: unknown, key: string) => {
    if (Array.isArray(list)) list.forEach((x, j) => isObj(x) && typeof x.id === 'string' && out.push({ id: x.id, path: `${at}.${key}[${j}].id` }));
  };
  if (n.type === 'sorter') sub(n.inducts, 'inducts');
  if (n.type === 'fleet') {
    sub(n.pickups, 'pickups');
    sub(n.dropoffs, 'dropoffs');
  }
  return out;
}

/**
 * Every id a reference may name among these nodes, as the scenario's checks
 * count them: the nodes, their inducts, pickups and drop-offs, a
 * workstation's two ports, and the ids a registered kind of node brings.
 */
export function composedIds(nodes: readonly Obj[]): Set<string> {
  const out = new Set<string>();
  for (const n of nodes) {
    if (!isObj(n)) continue;
    for (const { id } of ownIds(n, '')) out.add(id);
    if (typeof n.id !== 'string') continue;
    for (const id of portIds(n)) out.add(id); // a workstation's "<id>.source" and "<id>.order", a lift's "<id>.L<k>.in"
    try {
      for (const [id] of nodeKind(n.type)?.ids?.(n) ?? []) out.add(id);
    } catch {
      // a node its kind cannot read: the scenario's checks say what is wrong with it
    }
  }
  return out;
}

/** Rename a node's own ids (and its inducts', pickups', drop-offs'). */
export function renameOwn(n: Obj, f: (v: string) => string): void {
  if (typeof n.id === 'string') n.id = f(n.id);
  for (const key of ['inducts', 'pickups', 'dropoffs']) {
    const list = n[key];
    if ((key === 'inducts') === (n.type === 'sorter') && Array.isArray(list)) for (const x of list) if (isObj(x) && typeof x.id === 'string') x.id = f(x.id);
  }
}

/** Where a path starts and ends, with the direction of travel at each (degrees, from +x toward +z). */
export function pathEnds(spec: PathSpec): { start: [number, number, number]; startHeading: number; end: [number, number, number]; endHeading: number } {
  const b = Path.from(vec3(...spec.start), spec.heading ?? 0);
  for (const seg of spec.segments) {
    if ('straight' in seg) b.straight(seg.straight);
    else if ('arc' in seg) b.arc(seg.arc[0], seg.arc[1], seg.arc[2] ?? 0);
    else if ('climb' in seg) b.climb(seg.climb[0], seg.climb[1]);
    else b.to(vec3(...seg.to));
  }
  const e = b.position;
  return { start: [...spec.start], startHeading: spec.heading ?? 0, end: [e.x, e.y, e.z], endHeading: b.headingDeg };
}

/** The smallest angle between two headings, 0–180°. */
export function angleBetween(a: number, b: number): number {
  const d = (((a - b) % 360) + 360) % 360;
  return d > 180 ? 360 - d : d;
}
