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
}

const dist = (a: [number, number], b: [number, number]) => Math.hypot(a[0] - b[0], a[1] - b[1]);

/**
 * Turn a layout into a scenario: every conveyor becomes a track; a conveyor
 * whose end is near another's start (or the middle of another, as a merge)
 * feeds it; a conveyor ending at a station feeds the station, and the station
 * feeds a conveyor that starts next to it. Conveyors nothing feeds get a
 * source; ends that lead nowhere go to a sink. Drawing y becomes world −z, so
 * the plan view looks like the drawing.
 */
export function layoutToScenario(layout: Layout, opts: LayoutOptions = {}): ScenarioSpec {
  const h = opts.height ?? 0.8;
  const snap = opts.snap ?? 0.5;
  const reach = Math.max(snap, 1.5); // stations are drawn as blocks; conveyors stop at their edge
  const w = (p: [number, number], y = h): Point => [round(p[0]), y, round(-p[1])];
  const convs = layout.conveyors
    .filter((c) => c.points.length >= 2)
    .map((c, i) => ({ ...c, points: c.points.map((p) => [p[0], p[1]] as [number, number]), id: c.id ?? `conveyor${i + 1}`, fed: false }));
  // A conveyor that ends on the side of another merges there: split the other at
  // that point, so the merge is a junction (tracks take loads at their start).
  for (let guard = 0; guard < 1000; guard++) {
    let split = false;
    for (const c of convs) {
      const end = c.points[c.points.length - 1]!;
      if (layout.stations.some((st) => dist(st.at, end) <= reach)) continue;
      if (convs.some((d) => d !== c && dist(d.points[0]!, end) <= snap)) continue;
      for (const d of convs) {
        if (d === c) continue;
        const at = splitPoint(d.points, end, snap);
        if (!at) continue;
        const tail: [number, number][] = [at.point, ...d.points.slice(at.index)];
        d.points = [...d.points.slice(0, at.index), at.point];
        convs.splice(convs.indexOf(d) + 1, 0, { ...d, id: `${d.id}b`, points: tail, fed: false });
        split = true;
        break;
      }
      if (split) break;
    }
    if (!split) break;
  }
  const stations = layout.stations.map((s, i) => ({ ...s, id: s.id ?? `station${i + 1}`, out: null as string | null }));
  const nodes: NodeSpec[] = [];
  let needSink = false;

  const exitsOf = new Map<string, string[]>();
  for (const c of convs) {
    const end = c.points[c.points.length - 1]!;
    const exits: string[] = [];
    // Into a station?
    const st = stations.find((s) => dist(s.at, end) <= reach);
    if (st) exits.push(st.id);
    else {
      // Onto the start of another conveyor (a continuation or, after splitting, a merge).
      for (const d of convs) {
        if (d === c) continue;
        if (dist(d.points[0]!, end) <= snap) {
          exits.push(d.id);
          d.fed = true;
          break;
        }
      }
    }
    exitsOf.set(c.id, exits);
  }
  // Station outputs: a conveyor starting next to it that nothing else feeds.
  for (const s of stations) {
    const c = convs.find((c) => !c.fed && dist(c.points[0]!, s.at) <= reach);
    if (c) {
      s.out = c.id;
      c.fed = true;
    }
  }
  for (const c of convs) {
    const exits = exitsOf.get(c.id)!;
    if (!exits.length) {
      exits.push('sink');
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
    if (!c.fed) nodes.push({ type: 'source', id: `${c.id}-in`, output: c.id, interval: { exp: round(3600 / (opts.rate ?? 120)) } });
  }
  for (const s of stations) {
    if (!s.out) needSink = true;
    nodes.push({ type: 'station', id: s.id, position: w(s.at), yaw: s.yaw ?? 0, processTime: s.processTime ?? opts.processTime ?? 30, output: s.out ?? 'sink' });
  }
  if (needSink) nodes.push({ type: 'sink', id: 'sink' });
  return { version: 1, name: opts.name ?? 'Imported layout', nodes, kpis: needSink ? [{ name: 'Throughput', rate: 'sink.consumed' }] : [] };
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
  /** Drawing units to metres. Default: from $INSUNITS (mm, cm, m, in, ft), else 1. */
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

const UNITS: Record<number, number> = { 1: 0.0254, 2: 0.3048, 4: 0.001, 5: 0.01, 6: 1 };

/**
 * A layout from a DXF plan: polylines, lines and arcs on conveyor layers are
 * conveyor centre lines (drawn in flow direction; touching pieces are joined);
 * blocks (INSERT), circles and closed polylines on station layers are stations.
 */
export function dxfToLayout(text: string, opts: DxfOptions = {}): Layout {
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
  const piece = (e: DxfEntity, points: [number, number][], reversible?: boolean) =>
    pieces.push({ points, ...(reversible ? { reversible } : {}), ...(opts.stableIds ? { key: key(e, points) } : {}) });
  const station = (e: DxfEntity, s: Layout['stations'][number]) => {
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
        const cx = p.reduce((s, q) => s + q[0], 0) / p.length;
        const cy = p.reduce((s, q) => s + q[1], 0) / p.length;
        station(e, { at: [cx, cy] });
      }
    }
  }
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
  const closed = (Number(e.codes.find((c) => c[0] === 70)?.[1] ?? 0) & 1) === 1;
  if (closed && pts.length) pts.push([...pts[0]!]);
  const out: [number, number][] = [pts[0]!];
  for (let i = 1; i < pts.length; i++) {
    const b = bulges[i - 1]!;
    if (b) out.push(...bulgeArc(pts[i - 1]!, pts[i]!, b));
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
  const out: { points: [number, number][]; key?: string }[] = [];
  const near = (a: [number, number], b: [number, number]) => dist(a, b) <= tol;
  const first = (p: { points: [number, number][] }) => p.points[0]!;
  const last = (p: { points: [number, number][] }) => p.points[p.points.length - 1]!;
  while (left.length) {
    const seed = left.shift()!;
    let line = seed.points;
    // The key of the line's first piece, in flow order.
    let key = seed.key;
    // While the line is a lone arc, its own direction is still open.
    let free = seed.reversible;
    let grown = true;
    while (grown) {
      grown = false;
      const end = line[line.length - 1]!;
      const start = line[0]!;
      // Candidates that continue from the end (as drawn, or an arc reversed).
      const fwd = left.filter((q) => near(first(q), end) || (q.reversible && near(last(q), end)));
      if (fwd.length === 1) {
        const q = fwd[0]!;
        const pts = near(first(q), end) ? q.points : [...q.points].reverse();
        line = [...line, ...pts.slice(1)];
        left.splice(left.indexOf(q), 1);
        free = false;
        grown = true;
        continue;
      }
      // Candidates that lead into the start.
      const back = left.filter((q) => near(last(q), start) || (q.reversible && near(first(q), start)));
      if (back.length === 1) {
        const q = back[0]!;
        const pts = near(last(q), start) ? q.points : [...q.points].reverse();
        line = [...pts, ...line.slice(1)];
        key = q.key;
        left.splice(left.indexOf(q), 1);
        free = false;
        grown = true;
        continue;
      }
      if (free) {
        // A lone arc whose drawn direction is wrong: a directed piece starts at its start, or ends at its end.
        const fromStart = left.filter((q) => near(first(q), start));
        const intoEnd = left.filter((q) => near(last(q), end));
        if (fromStart.length === 1 || intoEnd.length === 1) {
          line = [...line].reverse();
          free = false;
          grown = true;
        }
      }
    }
    out.push({ points: line, key });
  }
  return out;
}
