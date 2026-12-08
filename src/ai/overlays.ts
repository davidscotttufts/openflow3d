import { Crew } from '../core/equipment/crew.js';
import type { Fleet } from '../core/equipment/fleet.js';
import type { ProximityMonitor } from '../core/proximity.js';
import type { Simulation } from '../core/simulation.js';
import type { DecisionLog } from './record.js';

/** A text marker for `FlowView.setMarkers` (openflow3d/three). */
export interface AgentMarker {
  at: { x: number; y: number; z: number };
  text: string;
  color?: number;
}

/** A person or vehicle as an overlay describes it. */
export interface AgentState {
  /** `<equipment>/<index>`. */
  id: string;
  equipment: string;
  index: number;
  kind: 'person' | 'vehicle';
  state: string;
  /** Id of the load a vehicle carries, if any. */
  load: number | null;
}

export interface AgentMarkerOptions {
  /** Marker text, or null for no marker. Default: id and state, and the load a vehicle carries. */
  text?: (a: AgentState) => string | null;
  /** Height above the floor, metres. Default 2.2. */
  height?: number;
  color?: number;
}

/** Markers naming every person and vehicle and what it is doing. Pass to `view.setMarkers`. */
export function agentMarkers(sources: readonly (Fleet | Crew)[], opts: AgentMarkerOptions = {}): (sim: Simulation) => AgentMarker[] {
  const h = opts.height ?? 2.2;
  const text = opts.text ?? ((a: AgentState) => `${a.id} · ${a.state}${a.load !== null ? ` · load ${a.load}` : ''}`);
  return () => {
    const out: AgentMarker[] = [];
    for (const s of sources) {
      const crew = s instanceof Crew;
      const list = crew ? s.members : s.vehicles;
      for (const m of list) {
        const load = !crew && 'load' in m && m.load ? m.load.id : null;
        const t = text({ id: `${s.id}/${m.index}`, equipment: s.id, index: m.index, kind: crew ? 'person' : 'vehicle', state: m.state, load });
        if (t !== null) out.push({ at: { x: m.pos.x, y: m.pos.y + h, z: m.pos.z }, text: t, color: opts.color });
      }
    }
    return out;
  };
}

/** Markers at recent near misses (the last `within` seconds, default 60; none later than now). */
export function nearMissMarkers(monitor: ProximityMonitor, opts: { within?: number; color?: number } = {}): (sim: Simulation) => AgentMarker[] {
  const within = opts.within ?? 60;
  const color = opts.color ?? 0xd2491b;
  return (sim) => {
    const out: AgentMarker[] = [];
    for (let i = monitor.events.length - 1; i >= 0; i--) {
      const e = monitor.events[i]!;
      // After seeking back, events later than now are in the future: not shown.
      if (e.t > sim.time) continue;
      if (e.t < sim.time - within) break;
      out.push({ at: { x: e.at.x, y: e.at.y + 1.8, z: e.at.z }, text: `near miss ${e.distance.toFixed(2)} m · ${e.person} / ${e.vehicle}`, color });
    }
    return out;
  };
}

/** Markers over vehicles showing their latest recorded `assign` decision (the last `within` seconds, default 30; none later than now, so a seek back shows no negative ages). */
export function decisionMarkers(fleet: Fleet, log: DecisionLog, opts: { within?: number; height?: number; color?: number } = {}): (sim: Simulation) => AgentMarker[] {
  const within = opts.within ?? 30;
  const h = opts.height ?? 2.6;
  return (sim) => {
    const latest = new Map<number, { t: number; pickup: string }>();
    for (let i = log.records.length - 1; i >= 0; i--) {
      const r = log.records[i]!;
      // After seeking back (a replay, a timeline), decisions later than now haven't happened yet: not shown.
      if (r.t > sim.time) continue;
      if (r.t < sim.time - within) break;
      if (r.owner !== fleet.id || r.point !== 'assign' || !r.answer || typeof r.answer !== 'object') continue;
      const a = r.answer as { pickup: string; vehicle: number };
      if (!latest.has(a.vehicle)) latest.set(a.vehicle, { t: r.t, pickup: a.pickup });
    }
    const out: AgentMarker[] = [];
    for (const [i, d] of [...latest].sort((x, y) => x[0] - y[0])) {
      const v = fleet.vehicles[i];
      if (v) out.push({ at: { x: v.pos.x, y: v.pos.y + h, z: v.pos.z }, text: `→ ${d.pickup} (${Math.round(sim.time - d.t)} s ago)`, color: opts.color });
    }
    return out;
  };
}

/** Several marker sources as one. */
export function combineMarkers(...fns: ((sim: Simulation) => AgentMarker[])[]): (sim: Simulation) => AgentMarker[] {
  return (sim) => fns.flatMap((f) => f(sim));
}
