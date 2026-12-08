// Plain-JSON views of the decisions outside deciders and learned policies see,
// and the choice features learned policies score.
import type { OrderLine } from './demand.js';
import type { Crew, CrewMember, WaitingTask } from './equipment/crew.js';
import type { FleetAssignObservation } from './equipment/fleet.js';

/** fleet `assign`: answer `{ pickup, vehicle }`, or null to hold the loads for now. */
export interface AssignView {
  pickups: { id: string; waypoint: string; waiting: number; unclaimed: number; oldestWait: number }[];
  vehicles: { index: number; state: string; at: string; distance: Record<string, number> }[];
}
/** crew `chooseTask`: answer an index into `waiting`, or null to leave the person idle for now. */
export interface ChooseTaskView {
  person: { index: number; at: [number, number, number] };
  waiting: { index: number; priority: number; waited: number; from: string | null; distance: number }[];
}
/** release `station`: answer a station id, or null to release nothing more for now. */
export interface StationView {
  line: { sku: string; order: number; waited: number };
  stations: { id: string; assigned: number }[];
}

/** The plain-JSON view of a fleet `assign` decision. */
export function assignView({ fleet, pickups, vehicles }: FleetAssignObservation, now: number): AssignView {
  return {
    pickups: pickups.map((p) => ({ id: p.id, waypoint: p.waypoint, waiting: p.waiting, unclaimed: p.unclaimed, oldestWait: p.next ? now - p.next.createdAt : 0 })),
    vehicles: vehicles.map((v) => ({
      index: v.index,
      state: v.state,
      at: fleet.waypointIds[v.node]!,
      distance: Object.fromEntries(pickups.map((p) => [p.id, fleet.distanceTo(v.index, p.waypoint)])),
    })),
  };
}

/** The plain-JSON view of a crew `chooseTask` decision. */
export function chooseTaskView({ crew, person, waiting }: { crew: Crew; person: CrewMember; waiting: readonly WaitingTask[] }, now: number): ChooseTaskView {
  return {
    person: { index: person.index, at: [person.pos.x, person.pos.y, person.pos.z] },
    waiting: waiting.map((w, i) => ({ index: i, priority: w.task.priority ?? 0, waited: now - w.since, from: w.task.from ?? null, distance: crew.distance(person.pos, w.task.at) })),
  };
}

/** The plain-JSON view of an order-release `station` decision. */
export function stationView({ line, stations }: { line: OrderLine; stations: { station: { id: string }; assigned: number }[] }, now: number): StationView {
  return { line: { sku: line.sku, order: line.order.id, waited: now - line.order.createdAt }, stations: stations.map((s) => ({ id: s.station.id, assigned: s.assigned })) };
}

