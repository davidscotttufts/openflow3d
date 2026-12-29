import { assertKnownKeys } from '../core/keys.js';
import { SCENARIO_LIMITS } from './limits.js';
import type { NodeSpec, Point, ScenarioSpec } from './spec.js';

/**
 * A plan-view layout: conveyor centre lines and station positions, in metres,
 * in drawing coordinates (x right, y up). This is the neutral form every
 * importer produces; `layoutToScenario` turns it into a runnable scenario.
 */
export interface Layout {
  conveyors: { id?: string; points: [number, number][]; speed?: number }[];
  stations: { id?: string; at: [number, number]; yaw?: number; processTime?: number }[];
}

export interface LayoutOptions {
  name?: string;
  /** Conveyor height in metres. Default 0.8. */
  height?: number;
  /** Ends closer than this (metres) are joined. Default 0.5. */
  snap?: number;
  /** Conveyor speed, m/s. Default 0.6. */
  speed?: number;
  /** Station process time, s. Default 30. */
  processTime?: number;
  /** Arrivals per hour at each conveyor that nothing feeds. Default 120. */
  rate?: number;
  /** Told about what the import dropped or changed (zero-length conveyors, closed loops). Default: none. */
  onWarning?: (message: string) => void;
  /** Told the same warnings as `onWarning`, each with a stable `code` and its `params` (see `ImportWarning`). Default: none. */
  onCodedWarning?: (warning: ImportWarning) => void;
}

/**
 * A warning from `layoutToScenario` or `dxfToLayout` with a stable code, for a host that
 * translates or groups them (`onCodedWarning`); `message` is the English sentence `onWarning` is given.
 * The codes and their params are listed in docs/import.md ("Warning codes").
 */
export interface ImportWarning {
  code: ImportWarningCode;
  message: string;
  /** The values the message names: ids, layer, entity type and handle, counts. */
  params: Record<string, string | number | string[]>;
}

export type ImportWarningCode =
  | 'LAYOUT_TOO_FEW_POINTS'
  | 'LAYOUT_ZERO_LENGTH'
  | 'LAYOUT_SHARED_END'
  | 'LAYOUT_CLOSED_LOOP'
  | 'LAYOUT_STATION_UNREACHED'
  | 'DXF_NO_UNITS'
  | 'DXF_NOT_NUMBERS'
  | 'DXF_NOT_NUMBERS_COUNT'
  | 'DXF_TOO_FEW_POINTS'
  | 'DXF_ZERO_LENGTH'
  | 'DXF_TILTED'
  | 'DXF_BAD_RADIUS'
  | 'DXF_EMPTY_POLYLINE';

type Warn = (code: ImportWarningCode, params: ImportWarning['params'], message: string) => void;
const warner = (opts: { onWarning?: (message: string) => void; onCodedWarning?: (warning: ImportWarning) => void }, list?: ImportWarning[]): Warn => (code, params, message) => {
  const w = { code, message, params };
  list?.push(w);
  opts.onWarning?.(message);
  opts.onCodedWarning?.(w);
};

// Exactly two numbers: a third coordinate would be dropped without a word.
const isFiniteXY = (p: unknown): p is [number, number] => Array.isArray(p) && p.length === 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]);

/** Check a layout's shape (missing lists are empty), throwing an error that names the bad entry. */
function checkLayout(layout: unknown): Layout {
  if (!layout || typeof layout !== 'object' || Array.isArray(layout)) throw new Error('layout must be an object { conveyors: [...], stations: [...] }');
  // A misspelt key (`statoins`, `pionts`) would otherwise drop what it holds without a word.
  // `building` and `nodes` are what `importUsd`'s layout carries beside them: passed over here.
  assertKnownKeys(layout, ['conveyors', 'stations', 'building', 'nodes'], 'layout', 'key');
  const l = layout as { conveyors?: unknown; stations?: unknown };
  const conveyors = l.conveyors ?? [];
  const stations = l.stations ?? [];
  if (!Array.isArray(conveyors)) throw new Error('layout.conveyors must be a list of { points: [[x, y], ...] }');
  if (!Array.isArray(stations)) throw new Error('layout.stations must be a list of { at: [x, y] }');
  conveyors.forEach((c, i) => {
    if (!c || typeof c !== 'object' || !Array.isArray(c.points)) throw new Error(`layout.conveyors[${i}] must be { points: [[x, y], ...] }`);
    assertKnownKeys(c, ['id', 'points', 'speed'], `layout.conveyors[${i}]`, 'key');
    c.points.forEach((p: unknown, j: number) => {
      if (!isFiniteXY(p)) throw new Error(`layout.conveyors[${i}].points[${j}] must be [x, y] (finite numbers), not ${JSON.stringify(p)}`);
    });
    if (c.id !== undefined && (typeof c.id !== 'string' || !c.id)) throw new Error(`layout.conveyors[${i}].id must be a non-empty string`);
    if (c.speed !== undefined && !(Number.isFinite(c.speed) && c.speed >= 0)) throw new Error(`layout.conveyors[${i}].speed must be a number ≥ 0 (m/s)`);
  });
  stations.forEach((st, i) => {
    if (!st || typeof st !== 'object' || !isFiniteXY(st.at)) throw new Error(`layout.stations[${i}] must be { at: [x, y] } (finite numbers)`);
    assertKnownKeys(st, ['id', 'at', 'yaw', 'processTime'], `layout.stations[${i}]`, 'key');
    if (st.yaw !== undefined && !Number.isFinite(st.yaw)) throw new Error(`layout.stations[${i}].yaw must be degrees (a finite number), not ${JSON.stringify(st.yaw)}`);
    if (st.id !== undefined && (typeof st.id !== 'string' || !st.id)) throw new Error(`layout.stations[${i}].id must be a non-empty string`);
  });
  return { conveyors, stations } as Layout;
}

const lengthOf = (pts: [number, number][]) => pts.reduce((t, p, i) => (i ? t + dist(pts[i - 1]!, p) : 0), 0);

const dist = (a: [number, number], b: [number, number]) => Math.hypot(a[0] - b[0], a[1] - b[1]);

/**
 * Turn a layout into a scenario: every conveyor becomes a track; a conveyor
 * whose end is near another's start (or the middle of another, as a merge)
 * feeds it; a conveyor ending at a station feeds the station, and the station
 * feeds a conveyor that starts next to it. Conveyors nothing feeds get a
 * source; ends that lead nowhere go to a sink. Drawing y becomes world −z, so
 * the plan view looks like the drawing.
 */
export function layoutToScenario(input: Layout, opts: LayoutOptions = {}): ScenarioSpec {
  const layout = checkLayout(input);
  assertKnownKeys(opts, ['name', 'height', 'snap', 'speed', 'processTime', 'rate', 'onWarning', 'onCodedWarning'], 'layoutToScenario');
  const warn = warner(opts);
  const h = opts.height ?? 0.8;
  const snap = opts.snap ?? 0.5;
  const reach = Math.max(snap, 1.5); // stations are drawn as blocks; conveyors stop at their edge
  // Checked here, like rate, so a bad number is an error naming the option, not a scenario that fails validation later.
  const num = (k: 'height' | 'snap' | 'speed' | 'processTime', ok: (v: number) => boolean, must: string) => {
    const v = opts[k];
    if (v !== undefined && !(typeof v === 'number' && Number.isFinite(v) && ok(v))) throw new Error(`layoutToScenario: ${k} must be ${must}, not ${typeof v === 'number' ? v : JSON.stringify(v)}`);
  };
  num('height', (v) => Math.abs(v) <= SCENARIO_LIMITS.maxExtent, 'metres (a finite number)');
  num('snap', (v) => v >= 0 && v <= SCENARIO_LIMITS.maxExtent, 'metres ≥ 0');
  num('speed', (v) => v > 0, 'm/s > 0');
  num('processTime', (v) => v >= 0, 'seconds ≥ 0');
  const rate = opts.rate ?? 120;
  if (!(typeof rate === 'number' && Number.isFinite(rate) && rate > 0 && rate <= SCENARIO_LIMITS.maxRate))
    throw new Error(`layoutToScenario: rate must be arrivals per hour, > 0 and ≤ ${SCENARIO_LIMITS.maxRate}, not ${rate}`);
  const w = (p: [number, number], y = h): Point => [round(p[0]), y, round(-p[1])];
  const convs = layout.conveyors
    // `line`: the drawn conveyor a piece comes from, so a split prefers to carry on along its own line.
    .map((c, i) => ({ ...c, points: c.points.map((p) => [p[0], p[1]] as [number, number]), id: c.id ?? `conveyor${i + 1}`, fed: false, line: i, order: i }))
    .filter((c) => {
      // Lengths are rounded to the millimetre in the scenario: shorter than that has no length.
      if (c.points.length >= 2 && lengthOf(c.points) >= 0.001) return true;
      warn(c.points.length < 2 ? 'LAYOUT_TOO_FEW_POINTS' : 'LAYOUT_ZERO_LENGTH', { id: c.id, points: c.points.length }, `conveyor ${c.id} has ${c.points.length < 2 ? `${c.points.length} point${c.points.length === 1 ? '' : 's'}` : 'zero length (its points coincide)'}: left out`);
      return false;
    })
    // Repeated points (zero-length pieces) say nothing about the line.
    .map((c) => ({ ...c, points: c.points.filter((p, i) => i === 0 || dist(p, c.points[i - 1]!) >= 0.001) }));
  // Spatial hashes, so joining is about linear in the number of conveyors (a
  // drawing of 20 000 lines imports in seconds, not minutes).
  type Conv = (typeof convs)[number];
  const stationGrid = new Grid<number>(reach);
  layout.stations.forEach((st, i) => stationGrid.add(i, st.at));
  const startGrid = new Grid<Conv>(reach);
  const sideGrid = new Grid<Conv>(Math.max(snap, 1));
  const addConv = (c: Conv) => {
    startGrid.add(c, c.points[0]!);
    for (let i = 1; i < c.points.length; i++) sideGrid.add(c, c.points[i - 1]!, c.points[i]!, snap);
  };
  convs.forEach(addConv);
  // Ids taken so far, so a split piece or a source never repeats one.
  const taken = new Set<string>(convs.map((c) => c.id));
  for (const s of layout.stations) if (s.id) taken.add(s.id);
  const fresh = (id: string) => {
    let out = id;
    for (let i = 2; taken.has(out); i++) out = `${id}${i}`;
    taken.add(out);
    return out;
  };
  // Cut `d` in two at `at`; the second piece goes right after it in `convs`, and its index is returned.
  const cut = (d: Conv, at: { point: [number, number]; index: number }): number => {
    const oldEnd = d.points[d.points.length - 1]!;
    // At a corner, the corner is the split point: don't repeat it (a zero-length first or last segment).
    const near = (q: [number, number] | undefined) => !!q && dist(q, at.point) < 0.001;
    const tail: [number, number][] = [at.point, ...d.points.slice(near(d.points[at.index]) ? at.index + 1 : at.index)];
    d.points = [...d.points.slice(0, near(d.points[at.index - 1]) ? at.index - 1 : at.index), at.point];
    const pos = convs.indexOf(d) + 1;
    // Drawing order without indexOf on every comparison: halfway to the next one, renumbered when halves run out.
    const next = convs[pos]?.order ?? d.order + 1;
    let order = (d.order + next) / 2;
    if (!(order > d.order && order < next)) {
      convs.forEach((x, i) => (x.order = i));
      order = pos - 0.5;
    }
    const piece = { ...d, id: fresh(`${d.id}b`), points: tail, fed: false, order };
    convs.splice(pos, 0, piece);
    addConv(piece);
    forget(d, piece, oldEnd, at.point);
    return pos;
  };
  // By point: many lines from one point would each look at all the others. A cut changes only what is
  // near the line it cuts, so only those points are worked out again.
  type Cut = { d: Conv; at: { point: [number, number]; index: number } };
  const cuts = new Map<string, { p: [number, number]; list: Cut[] }>();
  const ends = new Map<string, { p: [number, number]; list: Conv[] }>();
  const key = (p: [number, number]) => `${p[0]},${p[1]}`;
  // After `d` is cut at `at` into d and `piece`: a point's cuts change if d was among them or the piece
  // runs near it; the conveyors ending near a point change near d's old end and its new one (`at`).
  const forget = (d: Conv, piece: Conv, oldEnd: [number, number], at: [number, number]) => {
    const nearPiece = (p: [number, number]) => piece.points.some((q, i) => i > 0 && segmentDistance(p, piece.points[i - 1]!, q) <= snap + 1e-9);
    for (const [k, e] of cuts) if (e.list.some((x) => x.d === d) || nearPiece(e.p)) cuts.delete(k);
    for (const [k, e] of ends) if (dist(e.p, oldEnd) <= snap + 1e-9 || dist(e.p, at) <= snap + 1e-9) ends.delete(k);
  };
  /** The conveyors that end within `snap` of `p`. */
  const endingAt = (p: [number, number]) => {
    let e = ends.get(key(p));
    if (!e) ends.set(key(p), (e = { p, list: sideGrid.near(p, snap).filter((d) => dist(d.points[d.points.length - 1]!, p) <= snap) }));
    return e.list;
  };
  // Of the conveyors that `split` would cut, the first in drawing order (indexOf only for those, not in a sort: a
  // star of thousands of lines through one point made that quadratic).
  const firstCut = (c: Conv, p: [number, number]) => {
    let e = cuts.get(key(p));
    if (!e) {
      e = { p, list: [] };
      for (const d of sideGrid.near(p, snap)) {
        const at = splitPoint(d.points, p, snap);
        if (at) e.list.push({ d, at });
      }
      cuts.set(key(p), e);
    }
    const list = e.list;
    let best: Cut | null = null;
    for (const x of list) if (x.d !== c && (!best || x.d.order < best.d.order)) best = x;
    return best;
  };
  // A conveyor that ends on the side of another merges there: split the other at
  // that point, so the merge is a junction (tracks take loads at their start).
  // One pass in order: a split only shortens lines, so it can't make an
  // earlier conveyor's end split anything (the same result as starting over).
  for (let i = 0; i < convs.length; i++) {
    const c = convs[i]!;
    const end = c.points[c.points.length - 1]!;
    if (stationGrid.near(end, reach).some((k) => dist(layout.stations[k]!.at, end) <= reach)) continue;
    if (startGrid.near(end, snap).some((d) => d !== c && dist(d.points[0]!, end) <= snap)) continue;
    const hit = firstCut(c, end);
    if (hit && cut(hit.d, hit.at) <= i) i++;
  }
  // A conveyor that starts on the side of another branches off it: split the other there too, so the
  // branch is a junction (where both pieces start). Not at a station (it takes the station's output) and
  // not at another's end (that is a continuation).
  for (let i = 0; i < convs.length; i++) {
    const c = convs[i]!;
    const start = c.points[0]!;
    if (stationGrid.near(start, reach).some((k) => dist(layout.stations[k]!.at, start) <= reach)) continue;
    if (endingAt(start).some((d) => d !== c)) continue;
    const hit = firstCut(c, start);
    if (hit && cut(hit.d, hit.at) <= i) i++;
  }
  // Drawing order from here on (no more splits), for ties.
  const rank = new Map(convs.map((c, i) => [c, i]));
  const byRank = (a: Conv, b: Conv) => rank.get(a)! - rank.get(b)!;
  const stations = layout.stations.map((s, i) => ({ ...s, id: s.id ?? `station${i + 1}`, out: null as string | null }));
  const nodes: NodeSpec[] = [];
  let needSink = false;

  const exitsOf = new Map<string, string[]>();
  // What each conveyor feeds, and later each station: stations by a key of their own, as one may share a conveyor's id.
  const onward = new Map<string, string[]>();
  const atStation = (id: string) => `\0station ${id}`;
  const reached = new Set<string>(); // stations a conveyor ends at
  for (const c of convs) {
    const end = c.points[c.points.length - 1]!;
    const exits: string[] = [];
    let firstNext: Conv | undefined;
    // Into a station? The nearest in reach (the first drawn, of two as near).
    const k = nearest(stationGrid.near(end, reach).filter((k) => dist(stations[k]!.at, end) <= reach), (k) => stations[k]!.at, end, (a, b) => a - b);
    const st = k === undefined ? undefined : stations[k];
    if (st) {
      exits.push(st.id);
      reached.add(st.id);
    } else {
      // Onto the start of every conveyor that starts there (a continuation, a merge after splitting, or a
      // split): its own line first, then the nearest, then drawing order.
      const next = startGrid
        .near(end, snap)
        .filter((d) => d !== c && dist(d.points[0]!, end) <= snap)
        .sort((a, b) => Number(b.line === c.line) - Number(a.line === c.line) || dist(a.points[0]!, end) - dist(b.points[0]!, end) || byRank(a, b));
      firstNext = next[0];
      for (const d of next) {
        exits.push(d.id);
        d.fed = true;
      }
      if (next.length > 1)
        warn(
          'LAYOUT_SHARED_END',
          { id: c.id, next: next.map((d) => d.id) },
          `conveyor ${c.id} ends where ${next.map((d) => d.id).join(' and ')} start: loads with no destination all take ${next[0]!.id}; give loads destinations (or a router, in code) to share them`,
        );
    }
    // A closed conveyor (its end back at its own start) is a loop: it feeds itself, after any spur that starts there.
    if (!st && c.points.length > 2 && dist(c.points[0]!, end) <= snap) exits.push(c.id);
    // Joined within `snap`: close the gap, so loads don't jump it (its first exit's start; its own, for a loop).
    const joinAt = st ? undefined : exits[0] === c.id ? c.points[0] : firstNext?.points[0];
    if (joinAt && dist(joinAt, end) > 1e-9 && dist(joinAt, c.points[c.points.length - 2]!) > 1e-6) c.points[c.points.length - 1] = [joinAt[0], joinAt[1]];
    exitsOf.set(c.id, exits);
    onward.set(c.id, st ? [atStation(st.id)] : exits);
  }
  // Station outputs: a conveyor starting next to it that nothing else feeds.
  for (const s of stations) {
    const c = nearest(startGrid.near(s.at, reach).filter((c) => !c.fed && dist(c.points[0]!, s.at) <= reach), (c) => c.points[0]!, s.at, byRank);
    if (c) {
      s.out = c.id;
      c.fed = true;
    }
  }
  // Loops with no way off: conveyors whose exits only ever lead to each other (through stations too), with no open
  // end and no station that ends the flow. After the station outputs, so a station whose output leads back in is no way off.
  for (const s of stations) onward.set(atStation(s.id), s.out ? [s.out] : []);
  // A closed polyline that another conveyor merges into is split in two, so this follows the exits.
  {
    // Free: has a way off, or leads to a conveyor that has (backwards from the ways off; linear time).
    const feeders = new Map<string, string[]>();
    const todo: string[] = [];
    for (const [id, ex] of onward) {
      if (!ex.length || ex.some((x) => !onward.has(x))) todo.push(id);
      for (const x of ex) {
        if (!feeders.has(x)) feeders.set(x, []);
        feeders.get(x)!.push(id);
      }
    }
    const free = new Set(todo);
    while (todo.length)
      for (const f of feeders.get(todo.pop()!) ?? [])
        if (!free.has(f)) {
          free.add(f);
          todo.push(f);
        }
    const reach = (id: string) => {
      const seen = new Set<string>();
      const todo = [...onward.get(id)!];
      while (todo.length) {
        const x = todo.pop()!;
        if (seen.has(x)) continue;
        seen.add(x);
        todo.push(...onward.get(x)!);
      }
      return seen;
    };
    const told = new Set<string>();
    for (const c of convs) {
      if (free.has(c.id) || told.has(c.id)) continue;
      const from = reach(c.id);
      if (!from.has(c.id)) continue; // feeds a loop without being on it
      const loop = convs.filter((d) => from.has(d.id) && reach(d.id).has(c.id)).map((d) => d.id);
      for (const id of loop) told.add(id);
      warn('LAYOUT_CLOSED_LOOP', { ids: loop }, `${loop.length > 1 ? `conveyors ${loop.join(', ')} form` : `conveyor ${c.id} is`} a closed loop with no way off it: loads go round until something takes them off (add a spur or a station)`);
    }
  }
  for (const s of stations) taken.add(s.id);
  const sinkId = taken.has('sink') ? fresh('sink') : 'sink';
  for (const c of convs) {
    const exits = exitsOf.get(c.id)!;
    if (!exits.length) {
      exits.push(sinkId);
      needSink = true;
    }
    const [first, ...rest] = c.points;
    nodes.push({
      type: 'track',
      id: c.id,
      path: { start: w(first!), segments: rest.map((p) => ({ to: w(p) })) },
      speed: c.speed ?? opts.speed ?? 0.6,
      exits,
    });
    if (!c.fed) nodes.push({ type: 'source', id: fresh(`${c.id}-in`), output: c.id, interval: { exp: round(3600 / rate) } });
  }
  for (const s of stations) {
    if (!reached.has(s.id)) warn('LAYOUT_STATION_UNREACHED', { id: s.id }, `station ${s.id}: no conveyor ends at it, so nothing reaches it`);
    if (!s.out) needSink = true;
    nodes.push({ type: 'station', id: s.id, position: w(s.at), yaw: s.yaw ?? 0, processTime: s.processTime ?? opts.processTime ?? 30, output: s.out ?? sinkId });
  }
  // A loop of conveyors that only feed each other (a loop with a spur, say) has no free start, so no source
  // was added: give each group that no source reaches one, on its first conveyor in drawing order.
  const outOf = new Map<string, string[]>();
  const add = (id: string, to: string[]) => outOf.set(id, [...(outOf.get(id) ?? []), ...to]);
  for (const n of nodes as Array<{ type: string; id: string; exits?: string[]; output?: string }>) {
    // A station may share a conveyor's id: then reaching either counts as reaching both, which adds no source.
    if (n.type === 'track') add(n.id, n.exits ?? []);
    else if (n.type === 'station' && n.output) add(n.id, [n.output]);
  }
  const fedFrom = new Set<string>();
  const spread = (id: string) => {
    const todo = [id];
    while (todo.length) {
      const x = todo.pop()!;
      if (fedFrom.has(x)) continue;
      fedFrom.add(x);
      todo.push(...(outOf.get(x) ?? []));
    }
  };
  for (const n of nodes as Array<{ type: string; output?: string }>) if (n.type === 'source' && n.output) spread(n.output);
  for (const c of convs) {
    if (fedFrom.has(c.id)) continue;
    nodes.push({ type: 'source', id: fresh(`${c.id}-in`), output: c.id, interval: { exp: round(3600 / rate) } });
    spread(c.id);
  }
  if (needSink) nodes.push({ type: 'sink', id: sinkId });
  return { version: 1, name: opts.name ?? 'Imported layout', nodes, kpis: needSink ? [{ name: 'Throughput', rate: `${sinkId}.consumed` }] : [] };
}

/**
 * A spatial hash of items at points (or along segments), to find what is
 * near a point without looking at everything.
 */
class Grid<T> {
  private readonly cells = new Map<string, T[]>();
  /** Items on a segment that covers too many cells to list: always candidates. */
  private readonly wide = new Set<T>();
  constructor(private readonly size: number) {}
  /** Add `item` to every cell the box of a–b, widened by `pad`, touches. */
  add(item: T, a: [number, number], b = a, pad = 0): void {
    const c = (v: number) => Math.floor(v / this.size);
    const x0 = c(Math.min(a[0], b[0]) - pad);
    const x1 = c(Math.max(a[0], b[0]) + pad);
    const y0 = c(Math.min(a[1], b[1]) - pad);
    const y1 = c(Math.max(a[1], b[1]) + pad);
    if (!((x1 - x0 + 1) * (y1 - y0 + 1) <= 4096)) this.wide.add(item);
    else
      for (let x = x0; x <= x1; x++)
        for (let y = y0; y <= y1; y++) {
          // Only the cells the segment passes near, not its whole box: a long diagonal was a candidate far from itself.
          if ((x1 > x0 || y1 > y0) && segmentDistance([(x + 0.5) * this.size, (y + 0.5) * this.size], a, b) > pad + this.size * Math.SQRT1_2) continue;
          const list = this.cells.get(`${x},${y}`);
          if (!list) this.cells.set(`${x},${y}`, [item]);
          else if (list[list.length - 1] !== item) list.push(item);
        }
  }
  /** Each item in the cells within `r` of `p` once (a superset of those within r). */
  near(p: [number, number], r: number): T[] {
    const n = Math.ceil(r / this.size);
    const cx = Math.floor(p[0] / this.size);
    const cy = Math.floor(p[1] / this.size);
    const out = new Set(this.wide);
    for (let x = cx - n; x <= cx + n; x++) for (let y = cy - n; y <= cy + n; y++) for (const i of this.cells.get(`${x},${y}`) ?? []) out.add(i);
    return [...out];
  }
}

/** Where `p` lies on the side of a polyline (not near either end), within `tol`: the projected point and the vertex index after it. */
function splitPoint(pts: [number, number][], p: [number, number], tol: number): { point: [number, number]; index: number } | null {
  let best: { point: [number, number]; index: number; d: number } | null = null;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const l2 = dx * dx + dy * dy || 1;
    const t = Math.min(1, Math.max(0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2));
    const q: [number, number] = [a[0] + t * dx, a[1] + t * dy];
    const d = dist(q, p);
    if (d > tol || (best && d >= best.d)) continue;
    // Not at the line's own ends (those are joins), and leave at least 1 m each side.
    if (dist(q, pts[0]!) < 1 || dist(q, pts[pts.length - 1]!) < 1) continue;
    best = { point: q, index: i, d };
  }
  return best ? { point: best.point, index: best.index } : null;
}

const round = (x: number) => Math.round(x * 1000) / 1000;

/** How far `p` is from the segment a–b. */
function segmentDistance(p: [number, number], a: [number, number], b: [number, number]): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy || 1;
  const s = Math.min(1, Math.max(0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2));
  return Math.hypot(a[0] + s * dx - p[0], a[1] + s * dy - p[1]);
}

/** The item nearest to `p` (ties: the first by `order`). */
function nearest<T>(items: T[], at: (x: T) => [number, number], p: [number, number], order: (a: T, b: T) => number): T | undefined {
  let best: T | undefined;
  let bd = Infinity;
  for (const x of items) {
    const d = dist(at(x), p);
    if (d < bd - 1e-9 || (Math.abs(d - bd) <= 1e-9 && best !== undefined && order(x, best) < 0)) {
      best = x;
      bd = d;
    }
  }
  return best;
}

// ------------------------------------------------------------------- DXF

export interface DxfOptions {
  /** Layer name patterns. Defaults: conveyors /conv|belt|roller/i, stations /stat|pick|pack|work/i. */
  conveyorLayer?: RegExp;
  stationLayer?: RegExp;
  /**
   * What layers are, by exact name: `{ CONVEYORS: 'conveyor', 'PICK 2': 'station', WALLS: 'none' }`.
   * A layer named here is taken as given, whatever the patterns say; other layers go by the patterns.
   * Default: none (the patterns decide).
   */
  layers?: Record<string, DxfLayerRole>;
  /** Drawing units to metres, from 0.000001 to 10 000. Default: from $INSUNITS (mm, cm, m, in, ft), else 1. */
  scale?: number;
  /**
   * Give conveyors and stations ids that survive edits to the drawing:
   * `conveyor-<handle>` / `station-<handle>` from the DXF entity handle (for a
   * conveyor joined from several pieces, the handle of its first piece), or,
   * in a drawing without handles, `conveyor-<hash>` / `station-<hash>` from
   * the layer and the geometry. Re-importing an edited drawing keeps the ids of
   * the elements that were not changed (with handles, even of moved ones), so
   * `node:<id>` models, KPIs and failures that name them keep working.
   * Default false: no ids, and `layoutToScenario` numbers them in order
   * (`conveyor1`, `station1`), which renumbers when the drawing changes.
   */
  stableIds?: boolean;
  /**
   * Told about entities that were skipped (empty polylines, lines of zero
   * length, coordinates that are not numbers), one message each, then a count
   * of those with coordinates that are not numbers. Default: none.
   */
  onWarning?: (message: string) => void;
  /**
   * Told the same warnings as `onWarning`, each with a stable `code` and its `params`
   * (for an entity: its `type`, `layer` and `handle`, when it has one). Default: none.
   */
  onCodedWarning?: (warning: ImportWarning) => void;
  /** Told once, at the end, what the import made of the drawing (see `DxfImportReport`). Default: none. */
  onReport?: (report: DxfImportReport) => void;
}

/** What a layer is taken as by `dxfToLayout`. */
export type DxfLayerRole = 'conveyor' | 'station' | 'none';

/** What `dxfToLayout` made of a drawing, given to `DxfOptions.onReport`. */
export interface DxfImportReport {
  /** Entities in the drawing (its ENTITIES section; an R12 polyline and its vertices count as one). */
  entities: number;
  /** Drawn conveyor pieces read (lines, polylines, arcs), before joining. */
  pieces: number;
  /** Conveyors in the layout, after joining. */
  conveyors: number;
  /** How many drawn pieces each conveyor of the layout was joined from, in the layout's order. */
  piecesPerConveyor: number[];
  /** Pieces joined onto another one: `pieces - conveyors`. */
  joined: number;
  stations: number;
  /** Entities on conveyor or station layers that were skipped, each with a warning. */
  skipped: number;
  /** What each layer that holds entities was taken as. */
  layers: Record<string, DxfLayerRole>;
  /** Every warning, as `onCodedWarning` was told them. */
  warnings: ImportWarning[];
}

/**
 * Thrown for a file that is not an ASCII DXF but looks like one of the formats
 * people try instead: `code` is `'DXF_BINARY'` (a binary DXF) or `'DWG_UNSUPPORTED'`
 * (a DWG file, which starts with "AC10"). The message says how to convert it.
 */
export class DxfFormatError extends Error {
  readonly code: 'DXF_BINARY' | 'DWG_UNSUPPORTED';
  constructor(code: DxfFormatError['code'], message: string) {
    super(message);
    this.code = code;
  }
}

/**
 * Throw a `DxfFormatError` if a file is a binary DXF or a DWG, from its first bytes;
 * return quietly otherwise. Takes the text, or the file's bytes before decoding them.
 */
export function checkDxfSignature(file: string | Uint8Array | ArrayBuffer): void {
  const head = typeof file === 'string' ? file.slice(0, 32) : String.fromCharCode(...(file instanceof ArrayBuffer ? new Uint8Array(file) : file).subarray(0, 32));
  if (head.startsWith('AutoCAD Binary DXF')) throw new DxfFormatError('DXF_BINARY', 'This is a binary DXF, which is not supported: save the drawing as ASCII DXF and try again.');
  if (/^AC10\d\d/.test(head)) throw new DxfFormatError('DWG_UNSUPPORTED', `This is a DWG file (${head.slice(0, 6)}); DWG is not supported: save the drawing as ASCII DXF and try again.`);
}

/** One layer of a DXF drawing: how many entities of each type it holds. */
export interface DxfLayer {
  name: string;
  entities: number;
  /** Entity counts by type (LINE, LWPOLYLINE, INSERT, ...). */
  types: Record<string, number>;
}

/** The layers that hold entities in a DXF drawing (the ENTITIES section), with counts; most entities first. */
export function dxfLayers(text: string): DxfLayer[] {
  const by = new Map<string, DxfLayer>();
  for (const e of parseDxf(text).entities) {
    let l = by.get(e.layer);
    if (!l) by.set(e.layer, (l = { name: e.layer, entities: 0, types: {} }));
    l.entities++;
    l.types[e.type] = (l.types[e.type] ?? 0) + 1;
  }
  return [...by.values()].sort((a, b) => b.entities - a.entities || (a.name < b.name ? -1 : 1));
}

interface DxfEntity {
  type: string;
  layer: string;
  codes: [number, string][];
}

/** Read the entities of an ASCII DXF file (the ENTITIES section), and its $INSUNITS. */
export function parseDxf(text: string): { entities: DxfEntity[]; insunits: number | null } {
  if (typeof text !== 'string') throw new TypeError(`DXF text must be a string (the file's contents), not ${text === null ? 'null' : typeof text}`);
  checkDxfSignature(text);
  const lines = text.split(/\r?\n/);
  const pairs: [number, string][] = [];
  for (let i = 0; i + 1 < lines.length; i += 2) pairs.push([Number.parseInt(lines[i]!.trim(), 10), lines[i + 1]!.trim()]);
  let insunits: number | null = null;
  for (let i = 0; i < pairs.length - 1; i++) {
    if (pairs[i]![0] === 9 && pairs[i]![1] === '$INSUNITS') insunits = Number(pairs[i + 1]![1]);
  }
  const entities: DxfEntity[] = [];
  let inEntities = false;
  let cur: DxfEntity | null = null;
  for (let i = 0; i < pairs.length; i++) {
    const [code, value] = pairs[i]!;
    if (code === 2 && pairs[i - 1]?.[0] === 0 && pairs[i - 1]?.[1] === 'SECTION') inEntities = value === 'ENTITIES';
    if (!inEntities) continue;
    if (code === 0) {
      if (cur) entities.push(cur);
      cur = value === 'ENDSEC' ? null : { type: value, layer: '0', codes: [] };
      if (value === 'ENDSEC') inEntities = false;
    } else if (cur) {
      if (code === 8) cur.layer = value;
      cur.codes.push([code, value]);
    }
  }
  if (cur) entities.push(cur);
  return { entities: mergeVertices(entities), insunits };
}

/**
 * R12 polylines are a POLYLINE entity, then one VERTEX entity per point, then
 * SEQEND. Fold the vertices into the POLYLINE (as 10/20/42 codes, like an
 * LWPOLYLINE), so the rest of the reader treats both alike.
 */
function mergeVertices(entities: DxfEntity[]): DxfEntity[] {
  const out: DxfEntity[] = [];
  let poly: DxfEntity | null = null;
  for (const e of entities) {
    if (e.type === 'POLYLINE') {
      // The POLYLINE's own 10/20/30 is a dummy "elevation" point: drop it.
      poly = { type: 'POLYLINE', layer: e.layer, codes: e.codes.filter(([c]) => c !== 10 && c !== 20 && c !== 30) };
      out.push(poly);
    } else if (e.type === 'VERTEX' && poly) {
      const flags = Number(e.codes.find((c) => c[0] === 70)?.[1] ?? 0);
      if (flags & 16) continue; // a spline frame control point, not on the line
      for (const c of e.codes) if (c[0] === 10 || c[0] === 20 || c[0] === 42) poly.codes.push(c);
    } else if (e.type === 'SEQEND') poly = null;
    else {
      poly = null;
      out.push(e);
    }
  }
  return out;
}

/** The range of `DxfOptions.scale`, metres per drawing unit: micrometres to 10 km. */
const DXF_SCALE = [0.000001, 10_000] as const;

const UNITS: Record<number, number> = { 1: 0.0254, 2: 0.3048, 4: 0.001, 5: 0.01, 6: 1 };

/**
 * A layout from a DXF plan: polylines, lines and arcs on conveyor layers are
 * conveyor centre lines (drawn in flow direction; touching pieces are joined);
 * blocks (INSERT), circles and closed polylines on station layers are stations.
 */
export function dxfToLayout(text: string, opts: DxfOptions = {}): Layout {
  assertKnownKeys(opts, ['scale', 'conveyorLayer', 'stationLayer', 'layers', 'stableIds', 'onWarning', 'onCodedWarning', 'onReport'], 'dxfToLayout');
  const map = opts.layers;
  if (map !== undefined) {
    if (!map || typeof map !== 'object' || Array.isArray(map)) throw new TypeError(`dxfToLayout: layers must be an object of layer name: 'conveyor' | 'station' | 'none', not ${JSON.stringify(map)}`);
    for (const [n, r] of Object.entries(map))
      if (r !== 'conveyor' && r !== 'station' && r !== 'none') throw new TypeError(`dxfToLayout: layers[${JSON.stringify(n)}] must be 'conveyor', 'station' or 'none', not ${JSON.stringify(r)}`);
  }
  if (opts.onReport !== undefined && typeof opts.onReport !== 'function') throw new TypeError('dxfToLayout: onReport must be a function');
  for (const k of ['conveyorLayer', 'stationLayer'] as const) {
    const v = opts[k];
    if (v !== undefined && !(v instanceof RegExp))
      throw new TypeError(`dxfToLayout: ${k} must be a regular expression such as /^conveyor$/i, not ${typeof v === 'string' ? `the string ${JSON.stringify(v)} (use new RegExp(text) to make one)` : JSON.stringify(v) ?? typeof v}`);
  }
  if (opts.scale !== undefined && !(typeof opts.scale === 'number' && opts.scale >= DXF_SCALE[0] && opts.scale <= DXF_SCALE[1]))
    throw new Error(`dxfToLayout: scale must be metres per drawing unit, from ${DXF_SCALE[0]} to ${DXF_SCALE[1]}, not ${opts.scale}`);
  const { entities, insunits } = parseDxf(text);
  const k = opts.scale ?? (insunits !== null ? (UNITS[insunits] ?? 1) : 1);
  const warnings: ImportWarning[] = [];
  const warn = warner(opts, warnings);
  if (opts.scale === undefined && (insunits === null || UNITS[insunits] === undefined) && entities.length)
    warn('DXF_NO_UNITS', { insunits: insunits ?? 'missing' }, `no drawing units ($INSUNITS ${insunits === null ? 'missing' : `${insunits}, ${insunits === 0 ? 'unitless' : 'not one of mm, cm, m, in, ft'}`}): coordinates are treated as metres; give the scale (metres per drawing unit, e.g. 0.001 for mm) if they are not`);
  const convLayer = opts.conveyorLayer ?? /conv|belt|roller/i;
  const stLayer = opts.stationLayer ?? /stat|pick|pack|work/i;
  const roles: Record<string, DxfLayerRole> = {};
  const role = (layer: string): DxfLayerRole =>
    (roles[layer] ??= map && Object.hasOwn(map, layer) ? map[layer]! : convLayer.test(layer) ? 'conveyor' : stLayer.test(layer) ? 'station' : 'none');
  let skipped = 0;
  const num = (e: DxfEntity, code: number, d = 0) => {
    const c = e.codes.find((x) => x[0] === code);
    return c ? Number(c[1]) : d;
  };
  const pieces: Piece[] = [];
  const stations: Layout['stations'] = [];
  const stationKeys: string[] = [];
  // A stable key per entity: its handle, else a hash of its layer and geometry.
  const key = (e: DxfEntity, pts: [number, number][]) => {
    const h = e.codes.find((c) => c[0] === 5)?.[1];
    return h ? h.toUpperCase() : hash(`${e.layer}|${pts.map((p) => `${round(p[0])},${round(p[1])}`).join(';')}`);
  };
  const what = (e: DxfEntity) => `${e.type}${e.codes.find((c) => c[0] === 5) ? ` ${e.codes.find((c) => c[0] === 5)![1]}` : ''} on layer "${e.layer}"`;
  // The entity's type, layer and handle, for a warning's params.
  const ent = (e: DxfEntity, more?: ImportWarning['params']) => {
    const h = e.codes.find((c) => c[0] === 5)?.[1];
    return { type: e.type, layer: e.layer, ...(h ? { handle: h } : {}), ...more };
  };
  const skip: Warn = (code, params, message) => (skipped++, warn(code, params, message));
  // Entities skipped for coordinates that are not (finite) numbers, counted for one summary warning.
  let notNumbers = 0;
  const badXY = (pts: [number, number][]) => pts.some((p) => !Number.isFinite(p[0]) || !Number.isFinite(p[1]));
  const nan = (e: DxfEntity, pts: [number, number][]) => badXY(pts) && (notNumbers++, skip('DXF_NOT_NUMBERS', ent(e), `${what(e)}: coordinates that are not numbers, skipped`), true);
  const piece = (e: DxfEntity, points: [number, number][], reversible?: boolean) => {
    if (nan(e, points)) return;
    if (points.length < 2 || points.every((p) => dist(p, points[0]!) < 1e-9)) return skip(points.length < 2 ? 'DXF_TOO_FEW_POINTS' : 'DXF_ZERO_LENGTH', ent(e, { points: points.length }), `${what(e)}: ${points.length < 2 ? 'fewer than two points' : 'zero length'}, skipped`);
    pieces.push({ points, ...(reversible ? { reversible } : {}), ...(opts.stableIds ? { key: key(e, points) } : {}) });
  };
  // Arcs, circles, blocks and 2D polylines are stored in their object coordinate system (OCS),
  // set by the extrusion direction (210/220/230). A mirrored entity (MIRROR in CAD) has extrusion
  // (0, 0, -1): its OCS x axis is world -x. Map OCS points to the plan with the DXF arbitrary-axis
  // rule; a tilted extrusion is projected onto the plan, with a warning.
  const ocs = (e: DxfEntity, elevationCode: number) => {
    if (!e.codes.some((c) => c[0] === 210 || c[0] === 220 || c[0] === 230)) return null;
    let nx = num(e, 210, 0);
    let ny = num(e, 220, 0);
    let nz = num(e, 230, 1);
    const len = Math.hypot(nx, ny, nz);
    if (!(len > 0) || !Number.isFinite(len)) return null;
    nx /= len;
    ny /= len;
    nz /= len;
    if (Math.abs(nx) < 1e-12 && Math.abs(ny) < 1e-12 && nz > 0) return null;
    // Ax = (Wy or Wz) x N, Ay = N x Ax (AutoCAD's arbitrary axis algorithm).
    let ax: [number, number, number] = Math.abs(nx) < 1 / 64 && Math.abs(ny) < 1 / 64 ? [nz, 0, -nx] : [-ny, nx, 0];
    const al = Math.hypot(...ax);
    ax = [ax[0] / al, ax[1] / al, ax[2] / al];
    const ay: [number, number, number] = [ny * ax[2] - nz * ax[1], nz * ax[0] - nx * ax[2], nx * ax[1] - ny * ax[0]];
    if (Math.abs(nz) < 1 - 1e-9) warn('DXF_TILTED', ent(e, { extrusion: [nx, ny, nz].map((v) => v.toFixed(3)) }), `${what(e)}: drawn on a tilted plane (extrusion ${nx.toFixed(3)}, ${ny.toFixed(3)}, ${nz.toFixed(3)}); projected onto the plan`);
    const oz = num(e, elevationCode, 0) * k;
    return {
      point: (p: [number, number]): [number, number] => [p[0] * ax[0] + p[1] * ay[0] + oz * nx, p[0] * ax[1] + p[1] * ay[1] + oz * ny],
      /** A direction given as an OCS angle in degrees, as a plan angle in degrees. */
      angle: (deg: number) => {
        const c = Math.cos((deg * Math.PI) / 180);
        const s = Math.sin((deg * Math.PI) / 180);
        return (Math.atan2(c * ax[1] + s * ay[1], c * ax[0] + s * ay[0]) * 180) / Math.PI;
      },
    };
  };
  // 3D polylines (flag 8) and meshes (16, 64) have world coordinates; 2D ones are in the OCS.
  const polylineOcs = (e: DxfEntity) => (e.type === 'POLYLINE' && Number(e.codes.find((c) => c[0] === 70)?.[1] ?? 0) & (8 | 16 | 64) ? null : ocs(e, 38));
  const plan = (o: ReturnType<typeof ocs>, pts: [number, number][]) => (o ? pts.map(o.point) : pts);
  const station = (e: DxfEntity, s: Layout['stations'][number]) => {
    if (nan(e, [s.at, [s.yaw ?? 0, 0]])) return;
    stations.push(s);
    if (opts.stableIds) stationKeys.push(key(e, [s.at]));
  };
  for (const e of entities) {
    const as = role(e.layer);
    if (as === 'conveyor') {
      if (e.type === 'LINE') piece(e, [[num(e, 10) * k, num(e, 20) * k], [num(e, 11) * k, num(e, 21) * k]]);
      else if (e.type === 'LWPOLYLINE' || e.type === 'POLYLINE') piece(e, plan(polylineOcs(e), polyline(e, k)));
      // An ARC is always stored counter-clockwise, whatever way the belt runs: let the join turn it round.
      else if (e.type === 'ARC') {
        // A radius ≤ 0 (some exporters write a mirrored arc so) would put the arc on the far side of its centre.
        const r = num(e, 40);
        if (!(r > 0)) {
          if (Number.isNaN(r)) nan(e, [[NaN, NaN]]);
          else skip('DXF_BAD_RADIUS', ent(e, { radius: r }), `${what(e)}: radius ${r} must be > 0, skipped`);
          continue;
        }
        piece(e, plan(ocs(e, 30), arcPoints(num(e, 10) * k, num(e, 20) * k, r * k, num(e, 50), num(e, 51))), true);
      }
    } else if (as === 'station') {
      if (e.type === 'INSERT' || e.type === 'CIRCLE' || e.type === 'POINT') {
        // A POINT is in world coordinates; a CIRCLE's centre and an INSERT's base point are in the OCS.
        const o = e.type === 'POINT' ? null : ocs(e, 30);
        const at: [number, number] = [num(e, 10) * k, num(e, 20) * k];
        station(e, { at: o ? o.point(at) : at, yaw: e.type === 'INSERT' ? -(o ? o.angle(num(e, 50)) : num(e, 50)) : 0 });
      } else if (e.type === 'LWPOLYLINE' || e.type === 'POLYLINE') {
        const p = plan(polylineOcs(e), polyline(e, k));
        if (!p.length) {
          skip('DXF_EMPTY_POLYLINE', ent(e), `${what(e)}: a polyline with no points, skipped`);
          continue;
        }
        station(e, { at: footprintCentre(p) });
      }
    }
  }
  if (notNumbers) warn('DXF_NOT_NUMBERS_COUNT', { count: notNumbers }, `${notNumbers} entities skipped for coordinates that are not numbers`);
  const lines = joinPieces(pieces, 0.05);
  opts.onReport?.({
    entities: entities.length,
    pieces: pieces.length,
    conveyors: lines.length,
    piecesPerConveyor: lines.map((l) => l.pieces),
    joined: pieces.length - lines.length,
    stations: stations.length,
    skipped,
    layers: roles,
    warnings,
  });
  if (!opts.stableIds) return { conveyors: lines.map((l) => ({ points: l.points })), stations };
  const taken = new Set<string>();
  const unique = (id: string) => {
    let out = id;
    for (let i = 2; taken.has(out); i++) out = `${id}-${i}`;
    taken.add(out);
    return out;
  };
  return {
    conveyors: lines.map((l) => ({ id: unique(`conveyor-${l.key}`), points: l.points })),
    stations: stations.map((s, i) => ({ id: unique(`station-${stationKeys[i]}`), ...s })),
  };
}

/**
 * The centre of a station's outline: the area centroid of the polygon, so a
 * repeated closing vertex or the extra points of a bulged edge don't pull it
 * toward one corner. An outline with no area (a line) gives the mean of its
 * distinct points.
 */
function footprintCentre(p: [number, number][]): [number, number] {
  const pts = p.length > 1 && dist(p[0]!, p[p.length - 1]!) < 1e-9 ? p.slice(0, -1) : p;
  // Relative to the first point, so a plan far from the origin keeps its precision.
  const [ox, oy] = pts[0]!;
  let a = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < pts.length; i++) {
    const x0 = pts[i]![0] - ox;
    const y0 = pts[i]![1] - oy;
    const x1 = pts[(i + 1) % pts.length]![0] - ox;
    const y1 = pts[(i + 1) % pts.length]![1] - oy;
    const c = x0 * y1 - x1 * y0;
    a += c;
    cx += (x0 + x1) * c;
    cy += (y0 + y1) * c;
  }
  let w = 0;
  for (let i = 0; i < pts.length; i++) w = Math.max(w, dist(pts[i]!, pts[0]!));
  if (Math.abs(a) > 1e-9 * Math.max(w * w, 1e-12)) return [ox + cx / (3 * a), oy + cy / (3 * a)];
  return [pts.reduce((s, q) => s + q[0], 0) / pts.length, pts.reduce((s, q) => s + q[1], 0) / pts.length];
}

/** A short, stable hash (FNV-1a, 32 bits, base 36). */
function hash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

function polyline(e: DxfEntity, k: number): [number, number][] {
  const pts: [number, number][] = [];
  const bulges: number[] = [];
  for (const [code, v] of e.codes) {
    if (code === 10) {
      pts.push([Number(v) * k, 0]);
      bulges.push(0);
    } else if (code === 20 && pts.length) pts[pts.length - 1]![1] = Number(v) * k;
    else if (code === 42 && bulges.length) bulges[bulges.length - 1] = Number(v);
  }
  if (!pts.length) return [];
  const closed = (Number(e.codes.find((c) => c[0] === 70)?.[1] ?? 0) & 1) === 1;
  if (closed && pts.length > 1) pts.push([...pts[0]!]);
  const out: [number, number][] = [pts[0]!];
  for (let i = 1; i < pts.length; i++) {
    const b = bulges[i - 1]!;
    if (b && dist(pts[i - 1]!, pts[i]!) > 0) out.push(...bulgeArc(pts[i - 1]!, pts[i]!, b));
    out.push(pts[i]!);
  }
  return out;
}

/** Intermediate points of a bulged polyline segment (bulge = tan(angle/4)). */
function bulgeArc(a: [number, number], b: [number, number], bulge: number): [number, number][] {
  const theta = 4 * Math.atan(bulge);
  const chord = dist(a, b);
  const r = chord / (2 * Math.sin(Math.abs(theta) / 2));
  const mx = (a[0] + b[0]) / 2;
  const my = (a[1] + b[1]) / 2;
  const d = Math.sqrt(Math.max(0, r * r - (chord / 2) ** 2)) * Math.sign(bulge) * (Math.abs(theta) > Math.PI ? -1 : 1);
  const nx = -(b[1] - a[1]) / chord;
  const ny = (b[0] - a[0]) / chord;
  const cx = mx + nx * d;
  const cy = my + ny * d;
  const a0 = Math.atan2(a[1] - cy, a[0] - cx);
  const n = Math.max(2, Math.ceil(Math.abs(theta) / (Math.PI / 12)));
  const out: [number, number][] = [];
  for (let i = 1; i < n; i++) {
    const t = a0 + (theta * i) / n;
    out.push([cx + r * Math.cos(t), cy + r * Math.sin(t)]);
  }
  return out;
}

function arcPoints(cx: number, cy: number, r: number, startDeg: number, endDeg: number): [number, number][] {
  let sweep = endDeg - startDeg;
  if (sweep <= 0) sweep += 360;
  const n = Math.max(2, Math.ceil(sweep / 15));
  return Array.from({ length: n + 1 }, (_, i) => {
    const t = ((startDeg + (sweep * i) / n) * Math.PI) / 180;
    return [cx + r * Math.cos(t), cy + r * Math.sin(t)] as [number, number];
  });
}

interface Piece {
  points: [number, number][];
  /** Drawn in a fixed direction that says nothing about flow (an ARC): may be joined reversed. */
  reversible?: boolean;
  /** Stable key (handle or hash) of the entity. */
  key?: string;
}

/**
 * Chain pieces whose ends touch into longer lines, end to start, so the flow
 * direction of lines and polylines is kept. A reversible piece (an arc) may be
 * turned round to join, so a clockwise bend links up too. A join is only made
 * when it is the only one possible at that end.
 */
function joinPieces(pieces: Piece[], tol: number): { points: [number, number][]; key?: string; pieces: number }[] {
  // Seed with directed pieces first, so their direction decides the arcs'.
  const left = pieces.map((p) => ({ points: [...p.points], reversible: !!p.reversible, key: p.key }));
  left.sort((a, b) => Number(a.reversible) - Number(b.reversible));
  type P = (typeof left)[number];
  const out: { points: [number, number][]; key?: string; pieces: number }[] = [];
  const near = (a: [number, number], b: [number, number]) => dist(a, b) <= tol;
  const first = (p: { points: [number, number][] }) => p.points[0]!;
  const last = (p: { points: [number, number][] }) => p.points[p.points.length - 1]!;
  // Spatial hashes of the pieces' ends, and which pieces are used: each look-up
  // is then about constant time, so 20 000 lines join in well under a second.
  const used = new Set<P>();
  const starts = new Grid<P>(tol);
  const ends = new Grid<P>(tol);
  for (const p of left) {
    starts.add(p, first(p));
    ends.add(p, last(p));
  }
  const at = (g: Grid<P>, pt: [number, number], ok: (q: P) => boolean): P[] => {
    const found = new Set<P>();
    for (const q of g.near(pt, tol)) if (!used.has(q) && ok(q)) found.add(q);
    return [...found];
  };
  const both = (a: P[], b: P[]) => [...new Set([...a, ...b])];
  for (const seed of left) {
    if (used.has(seed)) continue;
    used.add(seed);
    let line = seed.points;
    // Pieces added after the end and before the start (nearest first), put
    // together once at the end, so a long chain is not copied at every step.
    const after: [number, number][][] = [];
    const before: [number, number][][] = [];
    let end = line[line.length - 1]!;
    let start = line[0]!;
    // The key of the line's first piece, in flow order.
    let key = seed.key;
    // While the line is a lone arc, its own direction is still open.
    let free = seed.reversible;
    let grown = true;
    while (grown) {
      grown = false;
      // Candidates that continue from the end (as drawn, or an arc reversed).
      const fwd = both(at(starts, end, (q) => near(first(q), end)), at(ends, end, (q) => q.reversible && near(last(q), end)));
      if (fwd.length === 1) {
        const q = fwd[0]!;
        const pts = near(first(q), end) ? q.points : [...q.points].reverse();
        after.push(pts.slice(1));
        end = pts[pts.length - 1]!;
        used.add(q);
        free = false;
        grown = true;
        continue;
      }
      // Candidates that lead into the start.
      const back = both(at(ends, start, (q) => near(last(q), start)), at(starts, start, (q) => q.reversible && near(first(q), start)));
      if (back.length === 1) {
        const q = back[0]!;
        const pts = near(last(q), start) ? q.points : [...q.points].reverse();
        before.push(pts);
        start = pts[0]!;
        key = q.key;
        used.add(q);
        free = false;
        grown = true;
        continue;
      }
      if (free) {
        // A lone arc whose drawn direction is wrong: a directed piece starts at its start, or ends at its end.
        const fromStart = at(starts, start, (q) => near(first(q), start));
        const intoEnd = at(ends, end, (q) => near(last(q), end));
        if (fromStart.length === 1 || intoEnd.length === 1) {
          // Only a lone arc is free, so nothing has been added yet.
          line = [...line].reverse();
          start = line[0]!;
          end = line[line.length - 1]!;
          free = false;
          grown = true;
        }
      }
    }
    // Outermost first; a piece joined before another replaces that one's first point.
    const points: [number, number][] = [];
    const chain = [...before.reverse(), line];
    chain.forEach((part, i) => {
      for (let j = i ? 1 : 0; j < part.length; j++) points.push(part[j]!);
    });
    for (const part of after) for (const p of part) points.push(p);
    out.push({ points, key, pieces: 1 + before.length + after.length });
  }
  return out;
}
