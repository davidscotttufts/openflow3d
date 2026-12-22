// Machine-checkable expectations on a measured scenario. Each one names what
// it checks and, when it fails, says what was found.
import { buildPath, type NodeSpec, type ScenarioSpec } from '../../src/core/index.js';
import type { Measured, RunMeasure } from './measure.js';

export interface ExpectationResult {
  pass: boolean;
  detail: string;
}

export interface Expectation {
  /** What is checked, e.g. "throughput 81–99 /h". */
  name: string;
  check(m: Measured): ExpectationResult;
}

export interface Range {
  min?: number;
  max?: number;
}

const r3 = (x: number) => (Number.isFinite(x) ? Math.round(x * 1000) / 1000 : x);
const fmt = (r: Range) => (r.min !== undefined && r.max !== undefined ? `${r.min}–${r.max}` : r.min !== undefined ? `≥ ${r.min}` : `≤ ${r.max}`);
const within = (x: number, r: Range) => Number.isFinite(x) && (r.min === undefined || x >= r.min) && (r.max === undefined || x <= r.max);

/** A figure (mean over the grading seeds) within a range. */
export function figure(label: string, f: (m: Measured) => number, r: Range): Expectation {
  return {
    name: `${label} ${fmt(r)}`,
    check: (m) => {
      const x = f(m);
      return { pass: within(x, r), detail: `${label} = ${r3(x)}` };
    },
  };
}

/** A per-run figure, averaged over the grading seeds. */
export const perRun = (label: string, f: (r: RunMeasure) => number, r: Range) => figure(label, (m) => m.mean(f), r);

/** Loads into sinks per hour (all sinks). */
export const throughput = (r: Range) => perRun('throughput /h', (x) => x.throughput, r);

/** Loads created per hour (the arrival rate the scenario actually produces). */
export const arrivals = (r: Range) => perRun('arrivals /h', (x) => (x.created * 3600) / x.duration, r);

/** Mean time in the system of loads that reached a sink, seconds. */
export const timeInSystem = (r: Range) => perRun('mean time in system (s)', (x) => x.timeInSystem, r);

/** Mean busy share over the stations that pass `which` (default all). */
export function stationUtil(r: Range, which: (s: RunMeasure['stations'][number]) => boolean = () => true, label = 'mean station utilisation') {
  return perRun(label, (x) => {
    const st = x.stations.filter(which);
    return st.length ? st.reduce((a, s) => a + s.busy, 0) / st.length : NaN;
  }, r);
}

/** Sum of the counters whose name matches, per hour. */
export const counterRate = (label: string, re: RegExp, r: Range) =>
  perRun(label, (x) => (Object.entries(x.counters).filter(([k]) => re.test(k)).reduce((a, [, v]) => a + v, 0) * 3600) / x.duration, r);

/** Mean busy share of the parts whose id matches. */
export const busy = (label: string, re: RegExp, r: Range) =>
  perRun(label, (x) => {
    const v = Object.entries(x.busy).filter(([k]) => re.test(k)).map(([, b]) => b);
    return v.length ? v.reduce((a, b) => a + b, 0) / v.length : NaN;
  }, r);

/** Number of nodes of a type. */
export function nodes(type: NodeSpec['type'], r: Range | number): Expectation {
  const range = typeof r === 'number' ? { min: r, max: r } : r;
  const label = `${type} nodes`;
  return {
    name: typeof r === 'number' ? `${r} ${label}` : `${label} ${fmt(range)}`,
    check: (m) => {
      const n = m.nodeCount[type] ?? 0;
      return { pass: within(n, range), detail: `${n} ${label}` };
    },
  };
}

/** The scenario's own run length. */
export function duration(seconds: number): Expectation {
  return {
    name: `duration ${seconds} s`,
    check: (m) => ({ pass: m.spec.duration === seconds, detail: `duration ${m.spec.duration ?? 'unset (3600)'}` }),
  };
}

/** A structural check on the scenario itself. */
export function spec(name: string, f: (s: ScenarioSpec) => boolean | string): Expectation {
  return {
    name,
    check: (m) => {
      const r = f(m.spec);
      return typeof r === 'string' ? { pass: false, detail: r } : { pass: r, detail: r ? 'yes' : 'no' };
    },
  };
}

/** Nodes of a type, typed. */
export function ofType<T extends NodeSpec['type']>(s: ScenarioSpec, type: T): Extract<NodeSpec, { type: T }>[] {
  return s.nodes.filter((n): n is Extract<NodeSpec, { type: T }> => n.type === type);
}

/** Total length of all conveyor tracks, metres. */
export const conveyorLength = (r: Range) => figure('conveyor length (m)', (m) => ofType(m.spec, 'track').reduce((a, t) => a + buildPath(t.path).length, 0), r);

/** Mean per hour of loads created (or delivered) over the given hours of the run (0 = the first hour). */
export function hourly(label: string, hours: number[], what: 'created' | 'consumed', r: Range): Expectation {
  return perRun(label, (x) => {
    const v = hours.map((h) => x.hourly[h]?.[what]).filter((n): n is number => n !== undefined);
    return v.length === hours.length ? v.reduce((a, b) => a + b, 0) / v.length : NaN;
  }, r);
}

/** Conveyor speed where a track sets none, m/s (the Track default). */
const DEFAULT_TRACK_SPEED = 0.8;

/**
 * Shortest time an empty conveyor takes a load from a source to a sink,
 * seconds: Σ track length / speed (DEFAULT_TRACK_SPEED where unset) along the
 * way, through stations and any other node with an `output` at no cost (their
 * process times are left out). NaN when no sink can be reached that way.
 */
export function emptyTransit(s: ScenarioSpec): number {
  const byId = new Map(s.nodes.map((n) => [n.id, n] as const));
  const best = new Map<string, number>();
  const todo: [string, number][] = [];
  for (const n of s.nodes) if (n.type === 'source') todo.push([n.output, 0]);
  let out = Infinity;
  // Few nodes: relax until nothing improves.
  while (todo.length) {
    const [id, t] = todo.pop()!;
    if (t >= (best.get(id) ?? Infinity)) continue;
    best.set(id, t);
    const n = byId.get(id);
    if (!n) continue;
    if (n.type === 'sink') {
      out = Math.min(out, t);
      continue;
    }
    if (n.type === 'track') {
      const dt = buildPath(n.path).length / (n.speed ?? DEFAULT_TRACK_SPEED);
      for (const e of n.exits ?? []) todo.push([e, t + dt]);
      continue;
    }
    const o = (n as { output?: unknown }).output;
    if (typeof o === 'string') todo.push([o, t]);
  }
  return Number.isFinite(out) ? out : NaN;
}
