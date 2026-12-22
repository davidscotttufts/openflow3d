// Where loads went: a Sankey diagram's nodes and links from a run's load
// histories or from an event log (flowSankey), and where to draw them
// (sankeyLayout). Plain data and arithmetic: no DOM, no three.js, nothing
// random, so the same input always gives the same diagram.
import { assertKnownKeys } from '../core/keys.js';
import type { Simulation } from '../core/simulation.js';
import type { BuiltScenario } from '../scenario/assemble.js';
import type { LogEvent } from './eventlog.js';

/** How equipment is put together into the boxes of the diagram. */
export type FlowGroupBy = 'node' | 'kind' | 'zone';

export interface FlowSankeyOptions {
  /** One box per piece of equipment (`'node'`, the default), per kind of equipment (`'kind'`) or per zone (`'zone'`). */
  groupBy?: FlowGroupBy;
  /**
   * Kind of each piece of equipment, by id (`{ pick1: 'station' }`), for `groupBy: 'kind'`. Given
   * `{ sim, built }` (what `runScenario` returns), the scenario's node types are used and these
   * add to or override them. An id not found is looked up again by the part before its first "/"
   * (`aisle/shuttle/0` as `aisle`); one still not found is of kind `"unknown"`. Places inside a
   * node with ids of their own in the scenario (a sorter's inducts, a fleet's pick-ups) are of
   * their node's kind, and in its zone.
   */
  kinds?: Readonly<Record<string, string>>;
  /** Equipment ids in each zone (`{ inbound: ['dock-1', 'depal'] }`), for `groupBy: 'zone'`. An id in no zone is in `"no zone"`. */
  zones?: Readonly<Record<string, readonly string[]>>;
  /** Only loads of these kinds ("tote", "pallet"). Default all. */
  loadKinds?: readonly string[];
  /** Only events at or after this time, in seconds. Default the start. */
  from?: number;
  /** Only events before this time, in seconds. Default the end. */
  to?: number;
  /**
   * Boxes that fewer than this many loads came into are put together into one box, `"other"`,
   * so the diagram shows the main flows. Default 0 (none).
   */
  threshold?: number;
  /**
   * For an event log: the events after which a load has left the building (counted as
   * throughput). Default `consumed`, `shipped`, `palletized`, `emptied` and `staged`. A run knows
   * this by itself (the loads it removed), so this option is for logs only.
   */
  exits?: readonly string[];
}

/** One box of the diagram: a piece of equipment, a kind of equipment, a zone, or `"other"`. */
export interface SankeyFlowNode {
  /** The equipment id, kind or zone name; `"other"` for the box of small flows. */
  id: string;
  /** Loads that came in: moved in from another box (`arrived`) or were first seen here (`started`). */
  in: number;
  /** Loads that moved on to another box. */
  out: number;
  /** Loads first seen here: made here, or here when the time window opened. */
  started: number;
  /** Loads that came in from another box. */
  arrived: number;
  /** Loads last seen here: they left the building here, or were still here at the end. */
  ended: number;
  /** Of `ended`, those that left the building here (the throughput of this box). */
  left: number;
  /** For `"other"`: the boxes put together in it. */
  members?: string[];
}

/** Loads moving from one box to another. */
export interface SankeyFlowLink {
  source: string;
  target: string;
  /** How many moves: a load that goes round twice counts twice. */
  value: number;
}

/** What `flowSankey` gives: plain data you can `JSON.stringify`. */
export interface SankeyFlow {
  groupBy: FlowGroupBy;
  /** Boxes in the order loads first reached them. For every box, `in` = `out` + `ended`. */
  nodes: SankeyFlowNode[];
  /** Moves between two different boxes, largest first (ties in the order of the boxes). */
  links: SankeyFlowLink[];
  /** Loads counted: those of the chosen kinds with an event in the window. Equal to the sum of `started` and to the sum of `ended`. */
  loads: number;
  /** Of `loads`, those that left the building in the window: the throughput. Equal to the sum of `left`. */
  left: number;
  /** The window: the first and last event time counted (0 and 0 with none). */
  from: number;
  to: number;
}

/** The box small flows are put together in. */
export const SANKEY_OTHER = 'other';
const UNKNOWN = 'unknown';
const NO_ZONE = 'no zone';
const EXITS = ['consumed', 'shipped', 'palletized', 'emptied', 'staged'];
const OPTION_KEYS = ['groupBy', 'kinds', 'zones', 'loadKinds', 'from', 'to', 'threshold', 'exits'];

/** A run: a Simulation made with `recordHistory: true`, or what `runScenario` returns (which also knows each node's type). */
export type FlowSankeyInput = Simulation | { sim: Simulation; built?: Pick<BuiltScenario, 'spec'> } | readonly LogEvent[];
type RunLike = Pick<Simulation, 'recordHistory' | 'historyLog' | 'getLoad'>;

const isRun = (x: unknown): x is RunLike => !!x && typeof x === 'object' && Array.isArray((x as RunLike).historyLog) && typeof (x as RunLike).getLoad === 'function';
const where = 'flowSankey';
const shown = (x: unknown) => (typeof x === 'string' ? JSON.stringify(x) : x === null ? 'null' : Array.isArray(x) ? 'a list' : typeof x === 'object' ? 'an object' : String(x));

function stringList(x: unknown, name: string): readonly string[] | undefined {
  if (x === undefined) return undefined;
  if (!Array.isArray(x) || !x.every((s) => typeof s === 'string')) throw new TypeError(`${where}: ${name} must be a list of strings, got ${shown(x)}`);
  return x;
}

function stringMap(x: unknown, name: string): Readonly<Record<string, string>> | undefined {
  if (x === undefined) return undefined;
  if (!x || typeof x !== 'object' || Array.isArray(x)) throw new TypeError(`${where}: ${name} must be an object of id: kind, got ${shown(x)}`);
  for (const [k, v] of Object.entries(x)) if (typeof v !== 'string' || !v) throw new TypeError(`${where}: ${name}.${k} must be a non-empty string, got ${shown(v)}`);
  return x as Record<string, string>;
}

/**
 * Where loads went, as the nodes and links of a Sankey diagram: loads moving
 * between pieces of equipment, put together per piece of equipment, per kind of
 * equipment or per zone.
 *
 * Give a run (a `Simulation` made with `recordHistory: true`, or what
 * `runScenario` returns, which also knows each node's type) or an event log
 * (`eventLog(sim)`, `readEventLog(text)`). Each load's events are followed in
 * time: a move from one box to another is a link; staying in the same box is
 * not. Loads are counted by the visit, so for every box what came in equals
 * what went on plus what ended there, and the loads that ended where they left
 * the building add up to the throughput. A pure function of its input.
 */
export function flowSankey(input: FlowSankeyInput, options: FlowSankeyOptions = {}): SankeyFlow {
  if (!options || typeof options !== 'object' || Array.isArray(options)) throw new TypeError(`${where}: options must be an object such as { groupBy: 'kind' }, got ${shown(options)}`);
  assertKnownKeys(options, OPTION_KEYS, where);
  const groupBy = options.groupBy ?? 'node';
  if (groupBy !== 'node' && groupBy !== 'kind' && groupBy !== 'zone') throw new RangeError(`${where}: groupBy must be 'node', 'kind' or 'zone', got ${shown(groupBy)}`);
  const from = options.from ?? -Infinity;
  const to = options.to ?? Infinity;
  for (const [k, x] of [['from', options.from], ['to', options.to]] as const) if (x !== undefined && (typeof x !== 'number' || Number.isNaN(x))) throw new TypeError(`${where}: ${k} must be a time in seconds, got ${shown(x)}`);
  if (!(to > from)) throw new RangeError(`${where}: to (${to}) must be after from (${from})`);
  const threshold = options.threshold ?? 0;
  if (typeof threshold !== 'number' || !(threshold >= 0) || threshold === Infinity) throw new RangeError(`${where}: threshold must be a number of loads, 0 or more, got ${shown(threshold)}`);
  const loadKinds = stringList(options.loadKinds, 'loadKinds');
  const exitList = stringList(options.exits, 'exits');
  const givenKinds = stringMap(options.kinds, 'kinds');
  if (options.zones !== undefined && (!options.zones || typeof options.zones !== 'object' || Array.isArray(options.zones))) throw new TypeError(`${where}: zones must be an object of zone: [equipment ids], got ${shown(options.zones)}`);
  if (groupBy === 'zone' && !options.zones) throw new Error(`${where}: groupBy 'zone' needs zones: { zone: [equipment ids] }`);

  // The events, and how to tell that a load left the building.
  let events: readonly { t: number; load: string | number; kind: string; at: string; event: string }[];
  let leftRun: ((load: string | number) => boolean) | undefined;
  let kinds: Record<string, string> = {};
  const parentOf = new Map<string, string>();
  if (Array.isArray(input)) {
    events = input as readonly LogEvent[];
    events.forEach((e, i) => {
      if (!e || typeof e !== 'object' || !Number.isFinite(e.t) || (typeof e.load !== 'string' && typeof e.load !== 'number') || typeof e.at !== 'string' || typeof e.event !== 'string')
        throw new TypeError(`${where}: events[${i}] must be an event { t, load, kind, at, event } with a finite time, got ${shown(e)}`);
    });
  } else {
    const run = isRun(input) ? input : isRun((input as { sim?: unknown } | null)?.sim) ? (input as { sim: RunLike }).sim : undefined;
    if (!run) throw new TypeError(`${where}: give a Simulation made with recordHistory: true, what runScenario returns ({ sim, built }), or an event log (a list of events), got ${shown(input)}`);
    if (!run.recordHistory) throw new Error(`${where}: create the Simulation with recordHistory: true (a load's own history is dropped when it leaves)`);
    if (exitList) throw new Error(`${where}: exits is for event logs; a run knows which loads it removed`);
    events = run.historyLog;
    leftRun = (id) => run.getLoad(id as number) === undefined;
    const spec = (input as { built?: { spec?: { nodes?: readonly object[] } } }).built?.spec;
    if (spec && Array.isArray(spec.nodes)) {
      const nodes = spec.nodes as readonly { id: string; type: string }[];
      for (const n of nodes) kinds[n.id] = n.type;
      // Places inside a node with ids of their own (a sorter's inducts, a fleet's pick-ups): of their node.
      for (const n of nodes)
        for (const x of Object.values(n))
          if (Array.isArray(x)) for (const p of x) if (p && typeof p === 'object' && typeof p.id === 'string' && !Object.hasOwn(kinds, p.id)) (parentOf.set(p.id, n.id), (kinds[p.id] = n.type));
    }
  }
  kinds = { ...kinds, ...givenKinds };
  if (groupBy === 'kind' && !Object.keys(kinds).length) throw new Error(`${where}: groupBy 'kind' needs kinds: { id: kind }, or give what runScenario returns ({ sim, built }), which knows them`);
  const zoneOf = new Map<string, string>();
  if (options.zones)
    for (const [zone, ids] of Object.entries(options.zones)) {
      if (!Array.isArray(ids) || !ids.every((s) => typeof s === 'string')) throw new TypeError(`${where}: zones.${zone} must be a list of equipment ids, got ${shown(ids)}`);
      for (const id of ids) {
        const was = zoneOf.get(id);
        if (was !== undefined && was !== zone) throw new Error(`${where}: "${id}" is in two zones, "${was}" and "${zone}"`);
        zoneOf.set(id, zone);
      }
    }
  const lookup = (m: (id: string) => string | undefined, at: string, none: string) => m(at) ?? (at.includes('/') ? m(at.slice(0, at.indexOf('/'))) : undefined) ?? none;
  const groupOf = (at: string): string =>
    groupBy === 'node' ? at || UNKNOWN : groupBy === 'kind' ? lookup((x) => (Object.hasOwn(kinds, x) ? kinds[x] : undefined), at, UNKNOWN) : lookup((x) => zoneOf.get(x) ?? zoneOf.get(parentOf.get(x) ?? ''), at, NO_ZONE);
  const exits = new Set(exitList ?? EXITS);

  // Each load's events in time order (stable for equal times), and its very last event.
  const order = events.map((e, i) => i);
  if (Array.isArray(input)) order.sort((a, b) => events[a]!.t - events[b]!.t || a - b);
  const lastOf = new Map<string, number>();
  for (const i of order) lastOf.set(String(events[i]!.load), i);
  const kindOk = loadKinds ? new Set(loadKinds) : undefined;

  interface Acc { started: number; arrived: number; out: number; ended: number; left: number }
  const acc = new Map<string, Acc>();
  const box = (g: string) => {
    let a = acc.get(g);
    if (!a) acc.set(g, (a = { started: 0, arrived: 0, out: 0, ended: 0, left: 0 }));
    return a;
  };
  const moves = new Map<string, Map<string, number>>();
  const inBox = new Map<string, string>(); // load → box it is in now
  let lo = Infinity;
  let hi = -Infinity;
  for (const i of order) {
    const e = events[i]!;
    if (!(e.t >= from && e.t < to)) continue;
    if (kindOk && !kindOk.has(e.kind)) continue;
    const id = String(e.load);
    const g = groupOf(e.at);
    lo = Math.min(lo, e.t);
    hi = Math.max(hi, e.t);
    const was = inBox.get(id);
    if (was === undefined) box(g).started++;
    else if (was !== g) {
      box(was).out++;
      box(g).arrived++;
      let m = moves.get(was);
      if (!m) moves.set(was, (m = new Map()));
      m.set(g, (m.get(g) ?? 0) + 1);
    }
    inBox.set(id, g);
  }
  let left = 0;
  for (const [id, g] of inBox) {
    const a = acc.get(g)!;
    a.ended++;
    const last = events[lastOf.get(id)!]!;
    // Left in the window: its very last event is in the window, and it is gone (a run) or that event is an exit (a log).
    const gone = last.t >= from && last.t < to && (leftRun ? leftRun(last.load) : exits.has(last.event));
    if (gone) {
      a.left++;
      left++;
    }
  }

  let nodes: SankeyFlowNode[] = [...acc].map(([id, a]) => ({ id, in: a.started + a.arrived, out: a.out, started: a.started, arrived: a.arrived, ended: a.ended, left: a.left }));
  let links: SankeyFlowLink[] = [];
  for (const [s, m] of moves) for (const [t, value] of m) links.push({ source: s, target: t, value });

  // Small boxes into "other"; moves between two of them are then inside it and drop out (in and out alike).
  const small = threshold > 0 ? new Set(nodes.filter((n) => n.in < threshold).map((n) => n.id)) : new Set<string>();
  if (small.size > 1 || (small.size === 1 && !acc.has(SANKEY_OTHER))) {
    if (acc.has(SANKEY_OTHER) && !small.has(SANKEY_OTHER)) throw new Error(`${where}: a box is called "${SANKEY_OTHER}", the name of the box for small flows; rename it or set no threshold`);
    const into = (id: string) => (small.has(id) ? SANKEY_OTHER : id);
    const other: SankeyFlowNode = { id: SANKEY_OTHER, in: 0, out: 0, started: 0, arrived: 0, ended: 0, left: 0, members: [] };
    for (const n of nodes)
      if (small.has(n.id)) {
        other.members!.push(n.id);
        for (const k of ['started', 'ended', 'left'] as const) other[k] += n[k];
      }
    const merged = new Map<string, SankeyFlowLink>();
    for (const l of links) {
      const s = into(l.source);
      const t = into(l.target);
      if (s === t) continue;
      const key = `${s}\u0000${t}`;
      const m = merged.get(key);
      if (m) m.value += l.value;
      else merged.set(key, { source: s, target: t, value: l.value });
    }
    links = [...merged.values()];
    const kept = nodes.filter((n) => !small.has(n.id));
    for (const n of kept) {
      n.arrived = links.filter((l) => l.target === n.id).reduce((x, l) => x + l.value, 0);
      n.out = links.filter((l) => l.source === n.id).reduce((x, l) => x + l.value, 0);
      n.in = n.started + n.arrived;
    }
    other.arrived = links.filter((l) => l.target === SANKEY_OTHER).reduce((x, l) => x + l.value, 0);
    other.out = links.filter((l) => l.source === SANKEY_OTHER).reduce((x, l) => x + l.value, 0);
    other.in = other.started + other.arrived;
    nodes = [...kept, other];
  }
  const rank = new Map(nodes.map((n, i) => [n.id, i]));
  links.sort((a, b) => b.value - a.value || rank.get(a.source)! - rank.get(b.source)! || rank.get(a.target)! - rank.get(b.target)!);
  return { groupBy, nodes, links, loads: inBox.size, left, from: inBox.size ? lo : 0, to: inBox.size ? hi : 0 };
}

// ---------------------------------------------------------------- layout

export interface SankeyLayoutOptions {
  /** Width in pixels, labels not included. Default 600. */
  width?: number;
  /** Height in pixels of the boxes (moves back to an earlier column go below it). Default 320. */
  height?: number;
  /** Width of a box in pixels, at most `width`. Default 14. */
  nodeWidth?: number;
  /** Space between boxes in a column, in pixels. Default 12. */
  nodePadding?: number;
  /** Rounds of moving boxes toward the boxes they trade with, which makes fewer links cross. Default 8; 0 keeps them in order. */
  iterations?: number;
}

/** A box, placed. */
export interface SankeyLayoutNode {
  id: string;
  /** The column, from 0 at the left: the order loads reach it in. */
  column: number;
  /** Loads through it (`in`), which sets its height. */
  value: number;
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

/** A link, placed: drawn as `path` with a stroke `width` wide. */
export interface SankeyLayoutLink {
  source: string;
  target: string;
  value: number;
  /** Stroke width in pixels. */
  width: number;
  /** Middle of its band at the source's right side and at the target's left side. */
  y0: number;
  y1: number;
  /** True when it goes back to the same or an earlier column (a loop); drawn below the boxes. */
  back: boolean;
  /** SVG path data: cubic curves. */
  path: string;
}

export interface SankeyLayout {
  /** The whole drawing, the room for moves back included. */
  width: number;
  height: number;
  columns: number;
  nodes: SankeyLayoutNode[];
  links: SankeyLayoutLink[];
  /** Pairs of forward links between the same two columns that cross: what the iterations make fewer. */
  crossings: number;
}

function positive(x: unknown, name: string, fallback: number, zero = false): number {
  if (x === undefined) return fallback;
  if (typeof x !== 'number' || !Number.isFinite(x) || x < 0 || (!zero && x === 0)) throw new RangeError(`sankeyLayout: ${name} must be a number ${zero ? '0 or more' : 'above 0'}, got ${shown(x)}`);
  return x;
}

const r2 = (x: number) => Math.round(x * 100) / 100;
/** Pixels at each side for the turns of moves back. */
const LOOP = 28;

/**
 * Where to draw a `flowSankey` diagram, with no DOM: columns in the order loads
 * flow (a box no link leaves goes in the last column), box heights by
 * the loads through them, and links as cubic curves. Rounds of moving boxes
 * toward the boxes they trade with make fewer links cross; boxes in a column
 * never overlap. Moves back to an earlier column (loops, such as totes going
 * back to storage) are drawn below the boxes. A pure function of its input.
 */
export function sankeyLayout(flow: Pick<SankeyFlow, 'nodes' | 'links'>, options: SankeyLayoutOptions = {}): SankeyLayout {
  if (!flow || typeof flow !== 'object' || !Array.isArray(flow.nodes) || !Array.isArray(flow.links)) throw new TypeError(`sankeyLayout: give what flowSankey returns (nodes and links), got ${shown(flow)}`);
  if (!options || typeof options !== 'object' || Array.isArray(options)) throw new TypeError(`sankeyLayout: options must be an object, got ${shown(options)}`);
  assertKnownKeys(options, ['width', 'height', 'nodeWidth', 'nodePadding', 'iterations'], 'sankeyLayout');
  const W = positive(options.width, 'width', 600);
  const H = positive(options.height, 'height', 320);
  const nw = positive(options.nodeWidth, 'nodeWidth', 14);
  if (nw > W) throw new RangeError(`sankeyLayout: nodeWidth (${nw}) must be at most width (${W}): the boxes would stand outside the drawing`);
  const pad = positive(options.nodePadding, 'nodePadding', 12, true);
  const iterations = positive(options.iterations, 'iterations', 8, true);
  if (!Number.isInteger(iterations)) throw new RangeError(`sankeyLayout: iterations must be a whole number, got ${iterations}`);

  const ids = flow.nodes.map((n, i) => {
    if (!n || typeof n.id !== 'string' || !(n.in >= 0)) throw new TypeError(`sankeyLayout: nodes[${i}] must be a box { id, in, ... }, got ${shown(n)}`);
    return n.id;
  });
  const index = new Map(ids.map((id, i) => [id, i]));
  if (index.size !== ids.length) throw new Error(`sankeyLayout: two boxes are called "${ids.find((id, i) => ids.indexOf(id) !== i)}"`);
  const n = ids.length;
  const links = flow.links.map((l, i) => {
    const s = index.get(l?.source);
    const t = index.get(l?.target);
    if (s === undefined || t === undefined) throw new Error(`sankeyLayout: links[${i}] goes from "${l?.source}" to "${l?.target}", which are not both boxes`);
    if (!(l.value > 0) || !Number.isFinite(l.value)) throw new RangeError(`sankeyLayout: links[${i}] value must be above 0, got ${shown(l.value)}`);
    return { s, t, value: l.value, back: s === t };
  });

  // Loops: a depth-first walk in box order marks the links that close a cycle as going back.
  const outs: number[][] = ids.map(() => []);
  links.forEach((l, i) => outs[l.s]!.push(i));
  const state = new Uint8Array(n); // 0 new, 1 on the path, 2 done
  for (let root = 0; root < n; root++) {
    if (state[root]) continue;
    const stack: [number, number][] = [[root, 0]];
    state[root] = 1;
    while (stack.length) {
      const top = stack[stack.length - 1]!;
      const li = outs[top[0]]![top[1]++];
      if (li === undefined) {
        state[top[0]] = 2;
        stack.pop();
        continue;
      }
      const l = links[li]!;
      if (state[l.t] === 1) l.back = true;
      else if (state[l.t] === 0) {
        state[l.t] = 1;
        stack.push([l.t, 0]);
      }
    }
  }
  // Columns: the longest chain of forward links leading in; a box no forward link leaves goes last.
  const col = new Array<number>(n).fill(0);
  for (let pass = 0, changed = true; changed && pass <= n; pass++) {
    changed = false;
    for (const l of links) if (!l.back && col[l.t]! < col[l.s]! + 1) ((col[l.t] = col[l.s]! + 1), (changed = true));
  }
  const last = n ? Math.max(...col) : 0;
  for (let i = 0; i < n; i++) if (!links.some((l) => l.s === i) && links.some((l) => l.t === i)) col[i] = last;
  const columns = n ? last + 1 : 0;
  // Room at the sides for the turns of moves back.
  const m = links.some((l) => l.back) ? Math.min(LOOP, W / 8) : 0;
  const x0 = (c: number) => m + (columns > 1 ? (c * (W - 2 * m - nw)) / (columns - 1) : (W - 2 * m - nw) / 2);

  // Heights: one scale for all columns, so the fullest column fills the height.
  const value = flow.nodes.map((x, i) => Math.max(x.in, links.reduce((a, l) => a + (l.s === i ? l.value : 0), 0), 1e-9));
  const MIN = 2;
  const byCol: number[][] = Array.from({ length: columns }, () => []);
  for (let i = 0; i < n; i++) byCol[col[i]!]!.push(i);
  let ky = Infinity;
  for (const c of byCol) if (c.length) ky = Math.min(ky, (H - (c.length - 1) * pad - c.length * MIN) / c.reduce((a, i) => a + value[i]!, 0));
  ky = Math.max(0, Number.isFinite(ky) ? ky : 0);
  const h = value.map((x) => x * ky + MIN);
  const y = new Array<number>(n).fill(0);
  for (const c of byCol) {
    let at = 0;
    for (const i of c) ((y[i] = at), (at += h[i]! + pad));
  }

  // Keep a column inside [0, H] and its boxes apart: push down from the top, then up from the bottom.
  const settle = (c: number[]) => {
    c.sort((a, b) => y[a]! - y[b]! || a - b);
    let at = 0;
    for (const i of c) ((y[i] = Math.max(y[i]!, at)), (at = y[i]! + h[i]! + pad));
    let below = H;
    for (let k = c.length - 1; k >= 0; k--) {
      const i = c[k]!;
      y[i] = Math.min(y[i]!, below - h[i]!);
      below = y[i]! - pad;
    }
  };
  const forward = links.filter((l) => !l.back);
  const mid = (i: number) => y[i]! + h[i]! / 2;
  for (let it = 0; it < iterations; it++) {
    const alpha = Math.pow(0.99, it);
    // Left to right: toward the boxes that feed it; then right to left: toward the boxes it feeds.
    for (const [dir, cols] of [
      [1, byCol.slice(1)],
      [-1, byCol.slice(0, -1).reverse()],
    ] as const) {
      for (const c of cols) {
        for (const i of c) {
          let sum = 0;
          let w = 0;
          for (const l of forward)
            if (dir === 1 ? l.t === i : l.s === i) {
              const other = dir === 1 ? l.s : l.t;
              sum += mid(other) * l.value;
              w += l.value;
            }
          if (w > 0) y[i] = y[i]! + (sum / w - mid(i)) * alpha;
        }
        settle(c);
      }
    }
  }
  for (const c of byCol) settle(c);

  // Where each link meets its boxes: bands stacked in the order of the box at the other end.
  const outAt = new Array<number>(n).fill(0);
  const inAt = new Array<number>(n).fill(0);
  const placed = links.map((l, i) => ({ ...l, i, w: l.value * ky, y0: 0, y1: 0 }));
  const sideOrder = (a: (typeof placed)[number], b: (typeof placed)[number], end: 's' | 't') => +a.back - +b.back || y[a[end]]! - y[b[end]]! || a.i - b.i;
  for (const l of [...placed].sort((a, b) => a.s - b.s || sideOrder(a, b, 't'))) ((l.y0 = y[l.s]! + outAt[l.s]! + l.w / 2), (outAt[l.s] = outAt[l.s]! + l.w));
  for (const l of [...placed].sort((a, b) => a.t - b.t || sideOrder(a, b, 's'))) ((l.y1 = y[l.t]! + inAt[l.t]! + l.w / 2), (inAt[l.t] = inAt[l.t]! + l.w));

  // Moves back run below the boxes, each in its own lane.
  let lane = H + 10;
  const out: SankeyLayoutLink[] = placed.map((l) => {
    const sx = x0(col[l.s]!) + nw;
    const tx = x0(col[l.t]!);
    let path: string;
    if (!l.back) {
      const xm = (sx + tx) / 2;
      path = `M${r2(sx)},${r2(l.y0)}C${r2(xm)},${r2(l.y0)} ${r2(xm)},${r2(l.y1)} ${r2(tx)},${r2(l.y1)}`;
    } else {
      const ly = lane + l.w / 2;
      lane += l.w + 4;
      const k = Math.max(m, l.w / 2 + 8);
      path = `M${r2(sx)},${r2(l.y0)}C${r2(sx + k)},${r2(l.y0)} ${r2(sx + k)},${r2(ly)} ${r2(sx)},${r2(ly)}L${r2(tx)},${r2(ly)}C${r2(tx - k)},${r2(ly)} ${r2(tx - k)},${r2(l.y1)} ${r2(tx)},${r2(l.y1)}`;
    }
    return { source: ids[l.s]!, target: ids[l.t]!, value: l.value, width: r2(l.w), y0: r2(l.y0), y1: r2(l.y1), back: l.back, path };
  });

  let crossings = 0;
  for (let a = 0; a < placed.length; a++)
    for (let b = a + 1; b < placed.length; b++) {
      const p = placed[a]!;
      const q = placed[b]!;
      if (p.back || q.back || p.s === q.s || p.t === q.t || col[p.s] !== col[q.s] || col[p.t] !== col[q.t]) continue;
      if ((p.y0 - q.y0) * (p.y1 - q.y1) < 0) crossings++;
    }

  return {
    width: W,
    height: lane > H + 10 ? r2(lane) : H,
    columns,
    nodes: ids.map((id, i) => ({ id, column: col[i]!, value: flow.nodes[i]!.in, x0: r2(x0(col[i]!)), x1: r2(x0(col[i]!) + nw), y0: r2(y[i]!), y1: r2(y[i]! + h[i]!) })),
    links: out,
    crossings,
  };
}
