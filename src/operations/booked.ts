import type { BuiltOperations } from './build.js';
import type { AppointmentSpec, OperationsSpec } from './spec.js';
import type { TruckVisit } from './truck.js';

/** A booked truck, the dock or yard it is booked at, and what has happened to it so far. */
export interface Booked {
  id: string;
  at: string;
  a: AppointmentSpec;
  visit: TruckVisit | undefined;
}

/** Every booked truck of the operations, with its visit if it has come (or is known not to). */
export function bookedTrucks(built: BuiltOperations, operations: OperationsSpec): Booked[] {
  const of = (at: string, list: AppointmentSpec[] | undefined, visits: readonly TruckVisit[]): Booked[] => {
    const by = new Map(visits.map((v) => [v.id, v]));
    return (list ?? []).map((a, i) => {
      const id = a.id ?? `${at}/${i + 1}`;
      return { id, at, a, visit: by.get(id) };
    });
  };
  return [
    ...built.doors.flatMap((d) => of(d.id, operations.docks?.[d.id]?.appointments, d.visits)),
    // A yard's trucks are in its doors' visits too, but are booked only here.
    ...built.yards.flatMap((y) => of(y.id, operations.yards?.find((x) => x.id === y.id)?.appointments, y.visits)),
  ];
}

/** Left after its `leaveBy`, or hasn't left. One that never comes isn't late. */
export function isLate(b: Booked): boolean {
  return b.a.leaveBy !== undefined && !b.visit?.noShow && (b.visit?.left ?? Infinity) > b.a.leaveBy + 1e-9;
}
