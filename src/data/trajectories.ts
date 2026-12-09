import { Crew } from '../core/equipment/crew.js';
import { Fleet } from '../core/equipment/fleet.js';
import { failures } from '../core/failures.js';
import type { Simulation } from '../core/simulation.js';
import type { LogEvent } from './eventlog.js';

/** One sample of an agent: a vehicle or a person. */
export interface TrajectoryPoint {
  t: number;
  /** "<fleet>/vehicle/<i>" or "<crew>/person/<i>". */
  agent: string;
  kind: 'vehicle' | 'person';
  x: number;
  y: number;
  z: number;
  yaw: number;
  state: string;
  /** The id of the load carried, if any. */
  load: number | null;
}

/**
 * Records where every vehicle and person is, every `every` seconds, for
 * training learned fleet and traffic models. Create it before running.
 */
export class TrajectoryRecorder {
  readonly points: TrajectoryPoint[] = [];
  private next: number;

  constructor(
    readonly sim: Simulation,
    readonly every = 1,
  ) {
    if (!(typeof every === 'number' && Number.isFinite(every) && every > 0)) throw new Error(`TrajectoryRecorder: every must be a number of seconds > 0, not ${String(every)}`);
    this.next = sim.time;
    sim.add(this);
  }

  step(): void {
    const sim = this.sim;
    if (sim.time + 1e-9 < this.next) return;
    this.next += this.every;
    const t = Math.round(sim.time * 1000) / 1000;
    const r = (v: number) => Math.round(v * 1000) / 1000;
    for (const n of sim.nodes) {
      if (n instanceof Fleet)
        for (const v of n.vehicles) this.points.push({ t, agent: `${n.id}/vehicle/${v.index}`, kind: 'vehicle', x: r(v.pos.x), y: r(v.pos.y), z: r(v.pos.z), yaw: r(v.yaw), state: v.down ? 'down' : v.state, load: v.load?.id ?? null });
      else if (n instanceof Crew)
        for (const p of n.members) this.points.push({ t, agent: `${n.id}/person/${p.index}`, kind: 'person', x: r(p.pos.x), y: r(p.pos.y), z: r(p.pos.z), yaw: r(p.yaw), state: p.state, load: null });
    }
  }
}

/** A period a failure target was down: [from, to), `to` null if still down. */
export interface FaultInterval {
  target: string;
  from: number;
  to: number | null;
}

/** Every period each target was down, from the simulation's failure log. */
export function faultIntervals(sim: Simulation): FaultInterval[] {
  const open = new Map<string, number>();
  const out: FaultInterval[] = [];
  for (const e of failures(sim).log) {
    if (e.down && !open.has(e.target)) open.set(e.target, e.t);
    else if (!e.down && open.has(e.target)) {
      out.push({ target: e.target, from: open.get(e.target)!, to: e.t });
      open.delete(e.target);
    }
  }
  for (const [target, from] of open) out.push({ target, from, to: null });
  return out.sort((a, b) => a.from - b.from || (a.target < b.target ? -1 : 1));
}

/** An event with the faults active when it happened. */
export interface LabelledEvent extends LogEvent {
  /** Failure targets down at that moment. */
  faults: string[];
  /** True when the event's own equipment (or one of its parts, "<id>/…") was down. */
  atFault: boolean;
}

/**
 * Label events with the faults active at their time, for training models that
 * detect or diagnose faults from event streams.
 */
export function labelFaults(events: readonly LogEvent[], intervals: readonly FaultInterval[]): LabelledEvent[] {
  if (!Array.isArray(events)) throw new Error(`labelFaults: events must be a list of log events (eventLog(sim) or readEventLog(text)), got ${events === null ? 'null' : typeof events}`);
  if (!Array.isArray(intervals)) throw new Error(`labelFaults: intervals must be a list of { target, from, to } (faultIntervals(sim)), got ${intervals === null ? 'null' : typeof intervals}`);
  events.forEach((e, i) => {
    if (!e || typeof e !== 'object' || typeof e.t !== 'number' || Number.isNaN(e.t)) throw new Error(`labelFaults: events[${i}] must be a log event with a time t`);
  });
  intervals.forEach((f, i) => {
    if (!f || typeof f !== 'object' || typeof f.target !== 'string' || typeof f.from !== 'number' || Number.isNaN(f.from) || !(f.to === null || (typeof f.to === 'number' && !Number.isNaN(f.to))))
      throw new Error(`labelFaults: intervals[${i}] must be { target, from, to } with numeric times (to null while still down)`);
    if (f.to !== null && f.to < f.from) throw new Error(`labelFaults: intervals[${i}] (${f.target}) ends before it starts (from ${f.from}, to ${f.to}): an interval is [from, to) with to ≥ from`);
  });
  // A sweep in time order: intervals open as events pass their start and close
  // at their end, so the cost is O((events + intervals) log) plus the labels.
  const order = events.map((_, i) => i).sort((a, b) => events[a]!.t - events[b]!.t || a - b);
  const rank = new Map(intervals.map((f, i) => [f, i]));
  const byFrom = [...intervals].sort((a, b) => a.from - b.from);
  const active: FaultInterval[] = [];
  const out: LabelledEvent[] = new Array(events.length);
  let next = 0;
  for (const i of order) {
    const e = events[i]!;
    while (next < byFrom.length && byFrom[next]!.from <= e.t) active.push(byFrom[next++]!);
    for (let j = active.length - 1; j >= 0; j--) {
      const to = active[j]!.to;
      if (to !== null && to <= e.t) active.splice(j, 1);
    }
    // In the order the intervals were given, as before.
    const faults = active.length > 1 ? [...active].sort((a, b) => rank.get(a)! - rank.get(b)!).map((f) => f.target) : active.map((f) => f.target);
    out[i] = { ...e, faults, atFault: faults.some((f) => f === e.at || f.startsWith(`${e.at}/`)) };
  }
  return out;
}
