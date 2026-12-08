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
}

const isFiniteXY = (p: unknown): p is [number, number] => Array.isArray(p) && p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]);

/** Check a layout's shape (missing lists are empty), throwing an error that names the bad entry. */
function checkLayout(layout: unknown): Layout {
  if (!layout || typeof layout !== 'object' || Array.isArray(layout)) throw new Error('layout must be an object { conveyors: [...], stations: [...] }');
  const l = layout as { conveyors?: unknown; stations?: unknown };
  const conveyors = l.conveyors ?? [];
  const stations = l.stations ?? [];
  if (!Array.isArray(conveyors)) throw new Error('layout.conveyors must be a list of { points: [[x, y], ...] }');
  if (!Array.isArray(stations)) throw new Error('layout.stations must be a list of { at: [x, y] }');
  conveyors.forEach((c, i) => {
    if (!c || typeof c !== 'object' || !Array.isArray(c.points)) throw new Error(`layout.conveyors[${i}] must be { points: [[x, y], ...] }`);
    c.points.forEach((p: unknown, j: number) => {
      if (!isFiniteXY(p)) throw new Error(`layout.conveyors[${i}].points[${j}] must be [x, y] (finite numbers), not ${JSON.stringify(p)}`);
    });
    if (c.id !== undefined && (typeof c.id !== 'string' || !c.id)) throw new Error(`layout.conveyors[${i}].id must be a non-empty string`);
    if (c.speed !== undefined && !(Number.isFinite(c.speed) && c.speed >= 0)) throw new Error(`layout.conveyors[${i}].speed must be a number ≥ 0 (m/s)`);
  });
  stations.forEach((st, i) => {
    if (!st || typeof st !== 'object' || !isFiniteXY(st.at)) throw new Error(`layout.stations[${i}] must be { at: [x, y] } (finite numbers)`);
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
  const warn = opts.onWarning ?? (() => {});
  const h = opts.height ?? 0.8;
  const snap = opts.snap ?? 0.5;
  const reach = Math.max(snap, 1.5); // stations are drawn as blocks; conveyors stop at their edge
  const rate = opts.rate ?? 120;
  if (!(typeof rate === 'number' && Number.isFinite(rate) && rate > 0 && rate <= SCENARIO_LIMITS.maxRate))
    throw new Error(`layoutToScenario: rate must be arrivals per hour, more than 0 and at most ${SCENARIO_LIMITS.maxRate.toLocaleString('en-US')}, not ${String(rate)}`);
  if (!(typeof snap === 'number' && Number.isFinite(snap) && snap >= 0)) throw new Error(`layoutToScenario: snap must be a distance in metres ≥ 0, not ${String(snap)}`);
  const w = (p: [number, number], y = h): Point => [round(p[0]), y, round(-p[1])];
  const convs = layout.conveyors
    .map((c, i) => ({ ...c, points: c.points.map((p) => [p[0], p[1]] as [number, number]), id: c.id ?? `conveyor${i + 1}`, fed: false }))
    .filter((c) => {
      // Lengths are rounded to the millimetre in the scenario: shorter than that has no length.
      if (c.points.length >= 2 && lengthOf(c.points) >= 0.001) return true;
      warn(`conveyor ${c.id} has ${c.points.length < 2 ? `${c.points.length} point${c.points.length === 1 ? '' : 's'}` : 'zero length (its points coincide)'}: left out`);
      return false;
    })
    // Repeated points (zero-length pieces) say nothing about the line.
    .map((c) => ({ ...c, points: c.points.filter((p, i) => i === 0 || dist(p, c.points[i - 1]!) >= 0.001) }));
  // Spatial hashes, so joining is about linear in the number of conveyors (a
  // drawing of 20 000 lines imports in seconds, not minutes).
  type Conv = (typeof convs)[number];
  const stationGrid = new Grid<number>(reach);
  layout.stations.forEach((st, i) => stationGrid.add(st.at, i));
  const startGrid = new Grid<Conv>(reach);
  const sideGrid = new Grid<Conv>(Math.max(snap, 1));
  const addConv = (c: Conv) => {
    startGrid.add(c.points[0]!, c);
    for (let i = 1; i < c.points.length; i++) sideGrid.addSegment(c.points[i - 1]!, c.points[i]!, snap, c);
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
  const firstIn = <T>(list: T[], items: T[]): T | undefined => {
    if (items.length < 2) return items[0];
    const at = new Set(items);
    return list.find((x) => at.has(x));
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
    const hits = sideGrid.near(end, snap).filter((d) => d !== c);
    const ordered = hits.length > 1 ? convs.filter((d) => hits.includes(d)) : hits;
    for (const d of ordered) {
      const at = splitPoint(d.points, end, snap);
      if (!at) continue;
      const tail: [number, number][] = [at.point, ...d.points.slice(at.index)];
      d.points = [...d.points.slice(0, at.index), at.point];
      const piece = { ...d, id: fresh(`${d.id}b`), points: tail, fed: false };
      const pos = convs.indexOf(d) + 1;
      convs.splice(pos, 0, piece);
      addConv(piece);
      if (pos <= i) i++;
      break;
    }
  }
  const stations = layout.stations.map((s, i) => ({ ...s, id: s.id ?? `station${i + 1}`, out: null as string | null }));
  const nodes: NodeSpec[] = [];
  let needSink = false;

  const exitsOf = new Map<string, string[]>();
  for (const c of convs) {
    const end = c.points[c.points.length - 1]!;
    const exits: string[] = [];
    // Into a station?
    const sk = firstIn(
      stations.map((_, k) => k),
      stationGrid.near(end, reach).filter((k) => dist(stations[k]!.at, end) <= reach),
    );
    const st = sk === undefined ? undefined : stations[sk];
    if (st) exits.push(st.id);
    else {
      // Onto the start of another conveyor (a continuation or, after splitting, a merge).
      const d = firstIn(convs, startGrid.near(end, snap).filter((d) => d !== c && dist(d.points[0]!, end) <= snap));
      if (d) {
        exits.push(d.id);
        d.fed = true;
      }
    }
    // A closed conveyor (its end back at its own start) is a loop: it feeds itself, after any spur that starts there.
    if (!st && c.points.length > 2 && dist(c.points[0]!, end) <= snap) {
      exits.push(c.id);
      if (exits.length === 1) warn(`conveyor ${c.id} is a closed loop with no way off it: loads go round until something takes them off (add a spur or a station)`);
    }
    exitsOf.set(c.id, exits);
  }
  // Station outputs: a conveyor starting next to it that nothing else feeds.
  for (const s of stations) {
    const c = firstIn(convs, startGrid.near(s.at, reach).filter((c) => !c.fed && dist(c.points[0]!, s.at) <= reach));
    if (c) {
      s.out = c.id;
      c.fed = true;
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
    if (!s.out) needSink = true;
    nodes.push({ type: 'station', id: s.id, position: w(s.at), yaw: s.yaw ?? 0, processTime: s.processTime ?? opts.processTime ?? 30, output: s.out ?? sinkId });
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
  /** Items whose segment covers too many cells to list: always candidates. */
  private readonly wide: T[] = [];
  constructor(private readonly size: number) {
    if (!(size > 0)) this.size = 1;
  }
  private key(ix: number, iy: number): string {
    return `${ix},${iy}`;
  }
  private put(ix: number, iy: number, item: T): void {
    const k = this.key(ix, iy);
    const list = this.cells.get(k);
    if (list) {
      if (list[list.length - 1] !== item) list.push(item);
    } else this.cells.set(k, [item]);
  }
  add(p: [number, number], item: T): void {
    this.put(Math.floor(p[0] / this.size), Math.floor(p[1] / this.size), item);
  }
  /** Add `item` to every cell the segment a–b, widened by `pad`, may touch. */
  addSegment(a: [number, number], b: [number, number], pad: number, item: T): void {
    const x0 = Math.floor((Math.min(a[0], b[0]) - pad) / this.size);
    const x1 = Math.floor((Math.max(a[0], b[0]) + pad) / this.size);
    const y0 = Math.floor((Math.min(a[1], b[1]) - pad) / this.size);
    const y1 = Math.floor((Math.max(a[1], b[1]) + pad) / this.size);
    if (!((x1 - x0 + 1) * (y1 - y0 + 1) <= 4096)) {
      if (this.wide[this.wide.length - 1] !== item) this.wide.push(item);
      return;
    }
    for (let ix = x0; ix <= x1; ix++) for (let iy = y0; iy <= y1; iy++) this.put(ix, iy, item);
  }
  /** Items in the cells within `r` of `p` (each once; a superset of those within r). */
  near(p: [number, number], r: number): T[] {
    const n = Math.max(1, Math.ceil(r / this.size));
    const cx = Math.floor(p[0] / this.size);
    const cy = Math.floor(p[1] / this.size);
    const out = new Set<T>(this.wide);
    for (let ix = cx - n; ix <= cx + n; ix++)
      for (let iy = cy - n; iy <= cy + n; iy++) for (const x of this.cells.get(this.key(ix, iy)) ?? []) out.add(x);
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

// ------------------------------------------------------------------- DXF

export interface DxfOptions {
  /** Layer name patterns. Defaults: conveyors /conv|belt|roller/i, stations /stat|pick|pack|work/i. */
  conveyorLayer?: RegExp;
  stationLayer?: RegExp;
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
  const head = text.slice(0, 32);
  if (head.startsWith('AutoCAD Binary DXF')) throw new Error('This is a binary DXF, which is not supported: save the drawing as ASCII DXF and try again.');
  if (/^AC10\d\d/.test(head)) throw new Error(`This is a DWG file (${head.slice(0, 6)}); DWG is not supported: save the drawing as ASCII DXF and try again.`);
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
  if (opts.scale !== undefined && !(typeof opts.scale === 'number' && opts.scale >= DXF_SCALE[0] && opts.scale <= DXF_SCALE[1]))
    throw new Error(`dxfToLayout: scale must be metres per drawing unit, from ${DXF_SCALE[0]} to ${DXF_SCALE[1].toLocaleString('en-US')} (e.g. 0.001 for mm), not ${String(opts.scale)}`);
  const { entities, insunits } = parseDxf(text);
  const k = opts.scale ?? (insunits !== null ? (UNITS[insunits] ?? 1) : 1);
  const convLayer = opts.conveyorLayer ?? /conv|belt|roller/i;
  const stLayer = opts.stationLayer ?? /stat|pick|pack|work/i;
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
  const warn = opts.onWarning ?? (() => {});
  const what = (e: DxfEntity) => `${e.type}${e.codes.find((c) => c[0] === 5) ? ` ${e.codes.find((c) => c[0] === 5)![1]}` : ''} on layer "${e.layer}"`;
  // Entities skipped for coordinates that are not (finite) numbers, counted for one summary warning.
  let notNumbers = 0;
  const badXY = (pts: [number, number][]) => pts.some((p) => !Number.isFinite(p[0]) || !Number.isFinite(p[1]));
  const piece = (e: DxfEntity, points: [number, number][], reversible?: boolean) => {
    if (badXY(points)) {
      notNumbers++;
      return warn(`${what(e)}: coordinates that are not numbers, skipped`);
    }
    if (points.length < 2 || points.every((p) => dist(p, points[0]!) < 1e-9)) return warn(`${what(e)}: ${points.length < 2 ? 'fewer than two points' : 'zero length'}, skipped`);
    pieces.push({ points, ...(reversible ? { reversible } : {}), ...(opts.stableIds ? { key: key(e, points) } : {}) });
  };
  const station = (e: DxfEntity, s: Layout['stations'][number]) => {
    if (badXY([s.at]) || (s.yaw !== undefined && !Number.isFinite(s.yaw))) {
      notNumbers++;
      return warn(`${what(e)}: coordinates that are not numbers, skipped`);
    }
    stations.push(s);
    if (opts.stableIds) stationKeys.push(key(e, [s.at]));
  };
  for (const e of entities) {
    if (convLayer.test(e.layer)) {
      if (e.type === 'LINE') piece(e, [[num(e, 10) * k, num(e, 20) * k], [num(e, 11) * k, num(e, 21) * k]]);
      else if (e.type === 'LWPOLYLINE' || e.type === 'POLYLINE') piece(e, polyline(e, k));
      // An ARC is always stored counter-clockwise, whatever way the belt runs: let the join turn it round.
      else if (e.type === 'ARC') piece(e, arcPoints(num(e, 10) * k, num(e, 20) * k, num(e, 40) * k, num(e, 50), num(e, 51)), true);
    } else if (stLayer.test(e.layer)) {
      if (e.type === 'INSERT' || e.type === 'CIRCLE' || e.type === 'POINT') {
        station(e, { at: [num(e, 10) * k, num(e, 20) * k], yaw: e.type === 'INSERT' ? -num(e, 50) : 0 });
      } else if (e.type === 'LWPOLYLINE' || e.type === 'POLYLINE') {
        const p = polyline(e, k);
        if (!p.length) {
          warn(`${what(e)}: a polyline with no points, skipped`);
          continue;
        }
        const cx = p.reduce((s, q) => s + q[0], 0) / p.length;
        const cy = p.reduce((s, q) => s + q[1], 0) / p.length;
        station(e, { at: [cx, cy] });
      }
    }
  }
  if (notNumbers) warn(`${notNumbers} entit${notNumbers === 1 ? 'y' : 'ies'} skipped for coordinates that are not numbers (or too large once scaled)`);
  const lines = joinPieces(pieces, 0.05);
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
function joinPieces(pieces: Piece[], tol: number): { points: [number, number][]; key?: string }[] {
  // Seed with directed pieces first, so their direction decides the arcs'.
  const left = pieces.map((p) => ({ points: [...p.points], reversible: !!p.reversible, key: p.key }));
  left.sort((a, b) => Number(a.reversible) - Number(b.reversible));
  type P = (typeof left)[number];
  const out: { points: [number, number][]; key?: string }[] = [];
  const near = (a: [number, number], b: [number, number]) => dist(a, b) <= tol;
  const first = (p: { points: [number, number][] }) => p.points[0]!;
  const last = (p: { points: [number, number][] }) => p.points[p.points.length - 1]!;
  // Spatial hashes of the pieces' ends, and which pieces are used: each look-up
  // is then about constant time, so 20 000 lines join in well under a second.
  const used = new Set<P>();
  const starts = new Grid<P>(tol);
  const ends = new Grid<P>(tol);
  for (const p of left) {
    starts.add(first(p), p);
    ends.add(last(p), p);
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
    out.push({ points, key });
  }
  return out;
}
