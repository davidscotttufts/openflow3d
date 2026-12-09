import { assertKnownKeys } from '../core/keys.js';
import { SCENARIO_LIMITS } from './limits.js';
import type { NodeSpec, Point, ScenarioSpec } from './spec.js';

type P3 = [number, number, number];

/** One drawn conveyor piece, as a CAD or planning tool exports it (metres; y up). */
export interface GraphSegment {
  a: P3;
  b: P3;
  /** A circular arc from a to b about (cx, cz); sweep > 0 turns from +x toward +z. Heights vary linearly. */
  arc?: { cx: number; cz: number; sweep: number };
  /** Known flow direction: 'ab' (a to b) or 'ba'. Decides its whole run. */
  flow?: 'ab' | 'ba';
  /** Equipment kind, e.g. 'roller', 'belt', 'pick'. */
  kind?: string;
  /** Conveyor width in metres. A run takes its widest piece's. */
  width?: number;
}

export interface ConveyorGraphInput {
  segments: GraphSegment[];
  /** Points where loads enter ('start') or leave ('end') the system. */
  markers?: { at: P3; role: 'start' | 'end' }[];
}

export interface ConveyorGraphOptions {
  /** Ends closer than this (m, in plan) are one node. Default 0.05. */
  merge?: number;
  /** ... and within this height difference. Default 0.1. */
  mergeHeight?: number;
  /** Dead ends are joined to a run start (or a dead start to a run end) within this distance. Default 1.0. */
  snap?: number;
  /** Runs shorter than this that lead nowhere or come from nowhere are dropped as drawing artefacts. Default 1.6. */
  stub?: number;
  /** Cycles shorter than this are cut where a run has another way out (loads can't circulate in them). Default 6. */
  ring?: number;
  /** Corners sharper than 10° are rounded to at most this radius. Default 1.0; 0 keeps them square. */
  fillet?: number;
  /** Added to every output point. Default [0, 0, 0]. */
  offset?: P3;
  /** A run's kind: the first of these that any of its pieces has; else its most common kind. */
  kindPriority?: string[];
  /** Width when no piece gives one. Default 0.5. */
  width?: number;
}

export interface ConveyorRun {
  id: string;
  /** Points in flow direction, [x, y, z]. */
  pts: P3[];
  /** Runs this one feeds. */
  exits: string[];
  kind: string;
  width: number;
  /** 'start' when it begins at a start marker, 'end' when it ends at an end marker. */
  role?: 'start' | 'end';
}

export interface ConveyorGraph {
  runs: ConveyorRun[];
  /** Runs nothing feeds. */
  sources: string[];
  /** Runs that feed nothing. */
  sinks: string[];
  stats: { nodes: number; snapped: number; pruned: number; rounded: number };
}

interface GNode {
  id: number;
  x: number;
  z: number;
  h: number;
  role: 'start' | 'end' | null;
  segs: Seg[];
}
interface Seg extends GraphSegment {
  A: GNode;
  B: GNode;
}

/**
 * Conveyor runs from an undirected drawing: pieces in any order and direction,
 * as planning and CAD tools export them. Ends that meet become nodes; a run is
 * a chain between junctions; flow follows a piece's known `flow`, then the
 * markers, then the way most pieces were drawn. Then the usual drawing faults
 * are repaired: small gaps at modules are closed, stub artefacts pruned, tiny
 * cycles cut, and square corners rounded so loads can follow them. The end of
 * a piece at least `stub` long that meets the middle of a straight piece (a
 * T-junction) splits that piece there, so the branch joins it rather than ending in nothing.
 * `graphToScenario` makes a scenario from the result.
 */
export function conveyorGraph(input: ConveyorGraphInput, opts: ConveyorGraphOptions = {}): ConveyorGraph {
  checkGraphInput(input, opts);
  const MERGE = opts.merge ?? 0.05;
  const MERGE_H = opts.mergeHeight ?? 0.1;
  const SNAP = opts.snap ?? 1.0;
  const STUB = opts.stub ?? 1.6;
  const RING = opts.ring ?? 6;
  const FILLET = opts.fillet ?? 1.0;
  const OFFSET = opts.offset ?? [0, 0, 0];

  // Nodes: ends within MERGE in plan and MERGE_H in height.
  const nodes: GNode[] = [];
  const grid = new Map<string, GNode[]>();
  const k = (x: number) => Math.round(x / MERGE);
  const nodeAt = (p: P3): GNode => {
    for (let dx = -1; dx <= 1; dx++)
      for (let dz = -1; dz <= 1; dz++)
        for (const n of grid.get(`${k(p[0]) + dx},${k(p[2]) + dz}`) ?? []) if (Math.hypot(n.x - p[0], n.z - p[2]) < MERGE && Math.abs(n.h - p[1]) < MERGE_H) return n;
    const n: GNode = { id: nodes.length, x: p[0], z: p[2], h: p[1], role: null, segs: [] };
    nodes.push(n);
    const key = `${k(p[0])},${k(p[2])}`;
    (grid.get(key) ?? grid.set(key, []).get(key)!).push(n);
    return n;
  };
  const segs: Seg[] = [];
  for (const s of splitAtTees(input.segments, MERGE, MERGE_H, STUB)) {
    const seg = { ...s, A: nodeAt(s.a), B: nodeAt(s.b) } as Seg;
    if (seg.A === seg.B) continue;
    seg.A.segs.push(seg);
    seg.B.segs.push(seg);
    segs.push(seg);
  }
  for (const m of input.markers ?? []) {
    for (const n of nodes) if (Math.hypot(n.x - m.at[0], n.z - m.at[2]) < MERGE && Math.abs(n.h - m.at[1]) < MERGE_H) n.role = m.role;
  }

  const polyline = (s: Seg, fromA: boolean): P3[] => {
    let pts: P3[];
    if (s.arc) {
      const { cx, cz, sweep } = s.arc;
      const r = Math.hypot(s.a[0] - cx, s.a[2] - cz);
      const t0 = Math.atan2(s.a[2] - cz, s.a[0] - cx);
      let d = Math.atan2(s.b[2] - cz, s.b[0] - cx) - t0;
      if (sweep > 0) while (d <= 0) d += 2 * Math.PI;
      else while (d >= 0) d -= 2 * Math.PI;
      const n = Math.max(2, Math.ceil(Math.abs(d) / ((6 * Math.PI) / 180)));
      pts = Array.from({ length: n + 1 }, (_, i) => {
        const t = t0 + (d * i) / n;
        return [cx + r * Math.cos(t), s.a[1] + ((s.b[1] - s.a[1]) * i) / n, cz + r * Math.sin(t)] as P3;
      });
    } else pts = [[...s.a], [...s.b]];
    return fromA ? pts : pts.reverse();
  };

  // Runs: chains through nodes with exactly two pieces.
  const used = new Set<Seg>();
  type Walk = { start: GNode; end: GNode; chain: { s: Seg; fromA: boolean }[] };
  const walks: Walk[] = [];
  const isJunction = (n: GNode) => n.segs.length !== 2;
  const walk = (start: GNode, s0: Seg): Walk => {
    const chain: Walk['chain'] = [];
    let n = start;
    let s: Seg | undefined = s0;
    for (;;) {
      used.add(s);
      const fromA = s.A === n;
      chain.push({ s, fromA });
      n = fromA ? s.B : s.A;
      if (isJunction(n) || n === start) break;
      s = n.segs.find((o) => o !== s);
      if (!s || used.has(s)) break;
    }
    return { start, end: n, chain };
  };
  for (const n of nodes) if (isJunction(n)) for (const s of n.segs) if (!used.has(s)) walks.push(walk(n, s));
  for (const s of segs) if (!used.has(s)) walks.push(walk(s.A, s)); // closed loops

  const forward = (w: Walk): boolean => {
    let vote = 0;
    for (const { s, fromA } of w.chain) {
      if (s.flow) return (s.flow === 'ab') === fromA;
      vote += fromA ? 1 : -1;
    }
    if (w.start.role === 'start' || w.end.role === 'end') return true;
    if (w.end.role === 'start' || w.start.role === 'end') return false;
    return vote >= 0;
  };

  const rnd = (x: number) => +x.toFixed(3);
  type Run = ConveyorRun & { from: number; to: number };
  const out: Run[] = [];
  for (const [i, w] of walks.entries()) {
    const fwd = forward(w);
    const steps = fwd ? w.chain : [...w.chain].reverse().map(({ s, fromA }) => ({ s, fromA: !fromA }));
    const pts: P3[] = [];
    for (const { s, fromA } of steps)
      for (const p of polyline(s, fromA)) {
        const q: P3 = [rnd(p[0] + OFFSET[0]), rnd(p[1] + OFFSET[1]), rnd(p[2] + OFFSET[2])];
        const last = pts[pts.length - 1];
        if (!last || Math.hypot(q[0] - last[0], q[1] - last[1], q[2] - last[2]) > 1e-3) pts.push(q);
      }
    if (pts.length < 2) continue;
    const kinds = steps.map(({ s }) => s.kind).filter((x): x is string => !!x);
    const kind = (opts.kindPriority ?? []).find((x) => kinds.includes(x)) ?? mostCommon(kinds) ?? 'roller';
    const widths = steps.map(({ s }) => s.width).filter((x): x is number => x !== undefined);
    const fromN = fwd ? w.start : w.end;
    const toN = fwd ? w.end : w.start;
    const role = fromN.role === 'start' ? 'start' : toN.role === 'end' ? 'end' : undefined;
    out.push({ id: `r${i}`, from: fromN.id, to: toN.id, ...(role ? { role } : {}), kind, width: widths.length ? Math.max(...widths) : (opts.width ?? 0.5), pts, exits: [] });
  }
  // Connect: a run's exits are the runs leaving its end node.
  const leaving = new Map<number, string[]>();
  for (const r of out) (leaving.get(r.from) ?? leaving.set(r.from, []).get(r.from)!).push(r.id);
  for (const r of out) r.exits = (leaving.get(r.to) ?? []).filter((id) => id !== r.id);

  // Snap dead ends to the nearest run start (and dead starts to the nearest run end) at the same height.
  const fed = new Set(out.flatMap((r) => r.exits));
  const near = (p: P3, q: P3) => (Math.abs(p[1] - q[1]) < 0.2 ? Math.hypot(p[0] - q[0], p[2] - q[2]) : Infinity);
  const byId = new Map(out.map((r) => [r.id, r]));
  let snapped = 0;
  for (const r of out)
    if (!r.exits.length) {
      const end = r.pts[r.pts.length - 1]!;
      let best: Run | null = null;
      let d = SNAP;
      for (const o of out)
        if (o !== r) {
          const x = near(end, o.pts[0]!) + (fed.has(o.id) ? 0.25 : 0);
          if (x < d) {
            d = x;
            best = o;
          }
        }
      if (best) {
        r.pts.push([...best.pts[0]!]);
        r.exits = [best.id];
        fed.add(best.id);
        snapped++;
      }
    }
  for (const r of out)
    if (!fed.has(r.id)) {
      const start = r.pts[0]!;
      let best: Run | null = null;
      let d = SNAP;
      for (const o of out)
        if (o !== r && !o.exits.includes(r.id)) {
          const x = near(start, o.pts[o.pts.length - 1]!);
          if (x < d) {
            d = x;
            best = o;
          }
        }
      if (best) {
        if (d > 1e-3) r.pts.unshift([...best.pts[best.pts.length - 1]!]);
        best.exits.push(r.id);
        fed.add(r.id);
        snapped++;
      }
    }

  // Prune artefacts.
  const len = (r: Run) => r.pts.reduce((s, p, i) => (i ? s + Math.hypot(p[0] - r.pts[i - 1]![0], p[1] - r.pts[i - 1]![1], p[2] - r.pts[i - 1]![2]) : 0), 0);
  const gone = new Set<string>();
  const dropRun = (r: Run) => {
    gone.add(r.id);
    for (const o of out) o.exits = o.exits.filter((e) => e !== r.id);
  };
  for (const r of out) {
    const a = r.pts[0]!;
    const b = r.pts[r.pts.length - 1]!;
    if (Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < 0.05) dropRun(r);
  }
  for (const r of out)
    if (!gone.has(r.id) && len(r) < STUB)
      for (const e of r.exits) {
        const o = byId.get(e);
        if (o && !gone.has(o.id) && len(o) < STUB && o.exits.includes(r.id)) {
          dropRun(r);
          dropRun(o);
          break;
        }
      }
  // Cut tiny cycles at a run that has another way out.
  for (const r of out) {
    if (gone.has(r.id)) continue;
    const stack: [string, string[], number][] = [[r.id, [r.id], len(r)]];
    while (stack.length) {
      const [cur, path, l] = stack.pop()!;
      const run = byId.get(cur)!;
      for (const e of run.exits) {
        if (e === r.id && path.length > 1) {
          const cut = path.map((id) => byId.get(id)!).find((x, i) => x.exits.length > 1 && x.exits.some((y) => y !== path[(i + 1) % path.length]));
          if (cut) {
            const i = path.indexOf(cut.id);
            cut.exits = cut.exits.filter((y) => y !== path[(i + 1) % path.length]);
          }
          continue;
        }
        const o = byId.get(e);
        if (!o || gone.has(e) || path.includes(e)) continue;
        const nl = l + len(o);
        if (nl <= RING) stack.push([e, [...path, e], nl]);
      }
    }
  }
  for (let changed = true; changed; ) {
    changed = false;
    const feeders = new Set(out.filter((r) => !gone.has(r.id)).flatMap((r) => r.exits));
    for (const r of out) {
      if (gone.has(r.id) || len(r) >= STUB) continue;
      if (!r.exits.length || !feeders.has(r.id)) {
        dropRun(r);
        changed = true;
      }
    }
  }
  const kept = out.filter((r) => !gone.has(r.id));
  const fedNow = new Set(kept.flatMap((r) => r.exits));

  let rounded = 0;
  if (FILLET > 0)
    for (const r of kept) {
      const before = r.pts.length;
      r.pts = fillet(r.pts, FILLET);
      if (r.pts.length !== before) rounded++;
    }
  const runs: ConveyorRun[] = kept.map(({ from: _f, to: _t, ...r }) => r);
  return {
    runs,
    sources: kept.filter((r) => !fedNow.has(r.id)).map((r) => r.id),
    sinks: kept.filter((r) => !r.exits.length).map((r) => r.id),
    stats: { nodes: nodes.length, snapped, pruned: gone.size, rounded },
  };
}

/**
 * Split straight pieces where the end of another piece at least `stub` long
 * meets their middle (within `merge` in plan and `mergeHeight` in height), so
 * a T-junction drawn without a break in the through piece becomes a node.
 * Arcs are not split.
 */
function splitAtTees(segments: readonly GraphSegment[], merge: number, mergeH: number, stub: number): GraphSegment[] {
  // Only the ends of pieces at least `stub` long: a shorter piece touching a belt's middle is the kind of
  // drawing artefact that is pruned, and splitting the belt for it would leave the belt in pieces.
  const ends = segments.filter((s) => Math.hypot(s.b[0] - s.a[0], s.b[2] - s.a[2]) >= stub).flatMap((s) => [s.a, s.b]);
  const out: GraphSegment[] = [];
  for (const s of segments) {
    if (s.arc) {
      out.push(s);
      continue;
    }
    const dx = s.b[0] - s.a[0];
    const dz = s.b[2] - s.a[2];
    const l2 = dx * dx + dz * dz;
    const l = Math.sqrt(l2);
    if (l <= 2 * merge) {
      out.push(s);
      continue;
    }
    const x0 = Math.min(s.a[0], s.b[0]) - merge;
    const x1 = Math.max(s.a[0], s.b[0]) + merge;
    const z0 = Math.min(s.a[2], s.b[2]) - merge;
    const z1 = Math.max(s.a[2], s.b[2]) + merge;
    const cuts: number[] = [];
    for (const p of ends) {
      if (p === s.a || p === s.b || p[0] < x0 || p[0] > x1 || p[2] < z0 || p[2] > z1) continue;
      const t = ((p[0] - s.a[0]) * dx + (p[2] - s.a[2]) * dz) / l2;
      // Not within `merge` of an end (that is already a node).
      if (t * l < merge || (1 - t) * l < merge) continue;
      const qx = s.a[0] + t * dx;
      const qz = s.a[2] + t * dz;
      const qy = s.a[1] + t * (s.b[1] - s.a[1]);
      if (Math.hypot(p[0] - qx, p[2] - qz) < merge && Math.abs(p[1] - qy) < mergeH) cuts.push(t);
    }
    if (!cuts.length) {
      out.push(s);
      continue;
    }
    cuts.sort((x, y) => x - y);
    const at = (t: number): P3 => [s.a[0] + t * dx, s.a[1] + t * (s.b[1] - s.a[1]), s.a[2] + t * dz];
    let prev = 0;
    let from = s.a;
    for (const t of [...cuts, 1]) {
      if (t < 1 && (t - prev) * l < merge) continue; // two ends at one place: one cut
      const to = t === 1 ? s.b : at(t);
      out.push({ ...s, a: from, b: to });
      from = to;
      prev = t;
    }
  }
  return out;
}

const GRAPH_OPTIONS = ['merge', 'mergeHeight', 'snap', 'stub', 'ring', 'fillet', 'offset', 'kindPriority', 'width'];
const isP3 = (p: unknown): p is P3 => Array.isArray(p) && p.length === 3 && p.every((x) => typeof x === 'number' && Number.isFinite(x));
const show = (v: unknown) => (Array.isArray(v) ? `[${v.map((x) => (typeof x === 'string' ? JSON.stringify(x) : String(x))).join(', ')}]` : typeof v === 'string' ? JSON.stringify(v) : String(v));

/**
 * Check a drawing and options up front, naming the piece and field: a piece
 * with a coordinate that is not a number was dropped silently, and a string
 * coordinate crashed deep inside.
 */
function checkGraphInput(input: ConveyorGraphInput, opts: ConveyorGraphOptions): void {
  const bad = (what: string, must: string, v: unknown) => {
    throw new Error(`conveyorGraph: ${what} must be ${must}, not ${show(v)}`);
  };
  if (input === null || typeof input !== 'object' || Array.isArray(input)) bad('input', '{ segments: [{ a, b }], markers? }', input);
  assertKnownKeys(input, ['segments', 'markers'], 'conveyorGraph: input', 'key');
  if (!Array.isArray(input.segments)) bad('segments', 'a list of pieces { a: [x, y, z], b: [x, y, z] }', input.segments);
  input.segments.forEach((s, i) => {
    const at = `segments[${i}]`;
    if (s === null || typeof s !== 'object' || Array.isArray(s)) bad(at, 'a piece { a: [x, y, z], b: [x, y, z] }', s);
    // A misspelt key (`flw`, `widht`) would otherwise be ignored without a word.
    assertKnownKeys(s, ['a', 'b', 'arc', 'flow', 'kind', 'width'], `conveyorGraph: ${at}`, 'key');
    for (const k of ['a', 'b'] as const) if (!isP3(s[k])) bad(`${at}.${k}`, '[x, y, z] of finite numbers (metres)', s[k]);
    if (s.arc !== undefined) {
      const a = s.arc;
      if (!(a && typeof a === 'object' && [a.cx, a.cz, a.sweep].every((x) => typeof x === 'number' && Number.isFinite(x)) && a.sweep !== 0)) bad(`${at}.arc`, '{ cx, cz, sweep } of finite numbers, sweep ≠ 0', JSON.stringify(a));
    }
    if (s.flow !== undefined && s.flow !== 'ab' && s.flow !== 'ba') bad(`${at}.flow`, '"ab" or "ba"', s.flow);
    if (s.width !== undefined && !(typeof s.width === 'number' && Number.isFinite(s.width) && s.width > 0)) bad(`${at}.width`, 'a width in metres > 0', s.width);
    if (s.kind !== undefined && typeof s.kind !== 'string') bad(`${at}.kind`, 'a string', s.kind);
  });
  if (input.markers !== undefined) {
    if (!Array.isArray(input.markers)) bad('markers', 'a list of { at: [x, y, z], role }', input.markers);
    input.markers.forEach((m, i) => {
      if (m === null || typeof m !== 'object') bad(`markers[${i}]`, '{ at: [x, y, z], role }', m);
      assertKnownKeys(m, ['at', 'role'], `conveyorGraph: markers[${i}]`, 'key');
      if (!isP3(m.at)) bad(`markers[${i}].at`, '[x, y, z] of finite numbers (metres)', m.at);
      if (m.role !== 'start' && m.role !== 'end') bad(`markers[${i}].role`, '"start" or "end"', m.role);
    });
  }
  if (opts === null || typeof opts !== 'object' || Array.isArray(opts)) bad('options', 'an object', opts);
  assertKnownKeys(opts, GRAPH_OPTIONS, 'conveyorGraph');
  const num = (k: keyof ConveyorGraphOptions, positive: boolean) => {
    const v = opts[k];
    if (v !== undefined && !(typeof v === 'number' && Number.isFinite(v) && (positive ? v > 0 : v >= 0))) bad(k, positive ? 'a number > 0 (metres)' : 'a number ≥ 0 (metres)', v);
  };
  num('merge', true);
  num('mergeHeight', true);
  num('width', true);
  for (const k of ['snap', 'stub', 'ring', 'fillet'] as const) num(k, false);
  if (opts.offset !== undefined && !isP3(opts.offset)) bad('offset', '[x, y, z] of finite numbers (metres)', opts.offset);
  if (opts.kindPriority !== undefined && !(Array.isArray(opts.kindPriority) && opts.kindPriority.every((x) => typeof x === 'string'))) bad('kindPriority', 'a list of kinds (strings)', opts.kindPriority);
}

function mostCommon(xs: string[]): string | undefined {
  const m = new Map<string, number>();
  for (const x of xs) m.set(x, (m.get(x) ?? 0) + 1);
  let best: string | undefined;
  for (const [x, n] of m) if (best === undefined || n > m.get(best)!) best = x;
  return best;
}

/** Round corners turning more than 10° into arcs of radius ≤ `radius` (what fits in half of each piece), every 5°. */
function fillet(pts: P3[], radius: number): P3[] {
  const out: P3[] = [pts[0]!];
  for (let i = 1; i < pts.length - 1; i++) {
    const A = pts[i - 1]!;
    const B = pts[i]!;
    const C = pts[i + 1]!;
    const ux = B[0] - A[0];
    const uz = B[2] - A[2];
    const vx = C[0] - B[0];
    const vz = C[2] - B[2];
    const lu = Math.hypot(ux, uz);
    const lv = Math.hypot(vx, vz);
    if (lu < 1e-6 || lv < 1e-6) {
      out.push(B);
      continue;
    }
    const cos = (ux * vx + uz * vz) / (lu * lv);
    const theta = Math.acos(Math.max(-1, Math.min(1, cos)));
    if (theta < (10 * Math.PI) / 180) {
      out.push(B);
      continue;
    }
    const half = Math.tan(theta / 2);
    const t = Math.min(radius * half, 0.5 * lu, 0.5 * lv);
    const r = t / half;
    const p1: P3 = [B[0] - (ux / lu) * t, B[1] - ((B[1] - A[1]) * t) / lu, B[2] - (uz / lu) * t];
    const p2: P3 = [B[0] + (vx / lv) * t, B[1] + ((C[1] - B[1]) * t) / lv, B[2] + (vz / lv) * t];
    const side = Math.sign(ux * vz - uz * vx);
    const cx = p1[0] - side * (uz / lu) * r;
    const cz = p1[2] + side * (ux / lu) * r;
    const a0 = Math.atan2(p1[2] - cz, p1[0] - cx);
    const n = Math.max(2, Math.ceil(theta / ((5 * Math.PI) / 180)));
    for (let k = 0; k <= n; k++) {
      const a = a0 + side * theta * (k / n);
      out.push([+(cx + r * Math.cos(a)).toFixed(3), +(p1[1] + ((p2[1] - p1[1]) * k) / n).toFixed(3), +(cz + r * Math.sin(a)).toFixed(3)]);
    }
  }
  out.push(pts[pts.length - 1]!);
  return out;
}

export interface GraphScenarioOptions {
  name?: string;
  /** Conveyor speed, m/s. Default 0.6. */
  speed?: number;
  /** Arrivals per hour at each source run. Default 120. */
  rate?: number;
}

/**
 * A scenario from conveyor runs: a track per run (exits as found), a source on
 * each run nothing feeds, and a sink after each run that feeds nothing.
 */
export function graphToScenario(graph: ConveyorGraph, opts: GraphScenarioOptions = {}): ScenarioSpec {
  if (!graph || typeof graph !== 'object' || !Array.isArray(graph.runs) || !Array.isArray(graph.sources) || !Array.isArray(graph.sinks))
    throw new TypeError('graphToScenario: graph must be what conveyorGraph returns ({ runs, sources, sinks })');
  if (opts === null || typeof opts !== 'object' || Array.isArray(opts)) throw new TypeError('graphToScenario: options must be an object');
  assertKnownKeys(opts, ['name', 'speed', 'rate'], 'graphToScenario');
  // Checked here, like layoutToScenario, so a bad figure is named as the option given, not as a scenario field.
  const rate = opts.rate ?? 120;
  if (!(typeof rate === 'number' && Number.isFinite(rate) && rate > 0 && rate <= SCENARIO_LIMITS.maxRate))
    throw new Error(`graphToScenario: rate must be arrivals per hour, > 0 and ≤ ${SCENARIO_LIMITS.maxRate}, not ${show(rate)}`);
  const speed = opts.speed ?? 0.6;
  if (!(typeof speed === 'number' && Number.isFinite(speed) && speed > 0)) throw new Error(`graphToScenario: speed must be metres per second > 0, not ${show(speed)}`);
  if (opts.name !== undefined && typeof opts.name !== 'string') throw new TypeError(`graphToScenario: name must be a string, not ${show(opts.name)}`);
  const nodes: NodeSpec[] = [];
  const sinks = new Set(graph.sinks);
  const sources = new Set(graph.sources);
  for (const r of graph.runs) {
    const [first, ...rest] = r.pts;
    nodes.push({
      type: 'track',
      id: r.id,
      path: { start: first as Point, segments: rest.map((p) => ({ to: p as Point })) },
      speed,
      width: r.width,
      style: r.kind === 'belt' ? 'belt' : 'roller',
      exits: sinks.has(r.id) ? ['sink'] : r.exits,
    });
    if (sources.has(r.id)) nodes.push({ type: 'source', id: `${r.id}-in`, output: r.id, interval: { exp: Math.round((3600 / rate) * 1000) / 1000 } });
  }
  if (sinks.size) nodes.push({ type: 'sink', id: 'sink' });
  return { version: 1, name: opts.name ?? 'Conveyor graph', nodes, kpis: sinks.size ? [{ name: 'Throughput', rate: 'sink.consumed' }] : [] };
}
