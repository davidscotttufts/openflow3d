import type { BuiltOperations } from './build.js';
import { type Booked, bookedTrucks, isLate } from './booked.js';
import type { DockDoor } from './dock-door.js';
import type { TruckVisit } from './truck.js';

/**
 * - `free`: no truck, and none booked soon.
 * - `booked`: a truck is booked here soon, or waits to be called.
 * - `arriving`, `leaving`: a truck is backing up, or pulling away.
 * - `unloading`, `loading`.
 * - `ready`: everything is on the truck; it waits to leave.
 * - `blocked`: the truck can't be unloaded, as the way out is full.
 * - `closed`, `down`: takes no new truck, or has failed.
 */
export type DoorStatus = 'free' | 'booked' | 'arriving' | 'unloading' | 'loading' | 'ready' | 'blocked' | 'leaving' | 'closed' | 'down';

/** A door at this moment. Times are seconds of simulated time. */
export interface DoorState {
  id: string;
  kind: 'inbound' | 'outbound' | 'both';
  status: DoorStatus;
  /** The truck at the door. */
  truck?: string;
  leaveBy?: number;
  /** Loads done and in all, of what it does now. */
  done?: number;
  total?: number;
  /** When the work is done at the soonest: nothing in the way, and every load to hand. Missing where loads come straight onto the truck. */
  ready?: number;
  /** It is after `leaveBy`, or can't be ready by then. */
  late: boolean;
  /** Why it is closed. */
  reason?: string;
  /** The next truck: the one that waits for this door, else the next one booked at it. */
  next?: { truck: string; at: number; waiting: boolean };
}

/** A booked truck at this moment. */
export interface TruckState {
  id: string;
  /** The dock or yard it is booked at. */
  at: string;
  direction: 'inbound' | 'outbound' | 'both';
  /** "overdue": it should have come. "missing": it is known not to come. */
  status: 'due' | 'overdue' | 'waiting' | 'at the door' | 'left' | 'missing';
  booked: number;
  leaveBy?: number;
  door?: string;
  arrived?: number;
  left?: number;
  unloaded: number;
  loaded: number;
  /** Left after its `leaveBy`, is still here after it, or can't be ready by then. */
  late: boolean;
}

const at = (d: DockDoor) => d.sim.time;

/** A truck's work can't be done by its `leaveBy`, or it is past it. */
function behind(d: DockDoor, v: TruckVisit): boolean {
  return v.leaveBy !== undefined && (v.left ?? at(d) + (d.work?.seconds ?? 0)) > v.leaveBy + 1e-9;
}

function doorState(site: BuiltOperations, trucks: readonly Booked[], d: DockDoor, ahead: number): DoorState {
  const t = at(d);
  const v = d.visit;
  const w = d.work;
  const waiting = d.visits.find((x) => x.arrived !== undefined && x.called === undefined);
  const coming = trucks.filter((b) => b.at === d.id && !b.visit).sort((x, y) => x.a.at - y.a.at)[0];
  const next = waiting ? { truck: waiting.id, at: waiting.arrived!, waiting: true } : coming && { truck: coming.id, at: coming.a.at, waiting: false };
  const closed = d.closed;
  let status: DoorStatus;
  if (d.down) status = 'down';
  else if (v) {
    if (v.left !== undefined) status = 'leaving';
    else if (!w) status = 'arriving';
    else if (d.mode === 'inbound') status = d.blocked ? 'blocked' : 'unloading';
    else status = w.total > 0 && w.done >= w.total ? 'ready' : 'loading';
  } else if (closed !== null) status = 'closed';
  else status = next && (next.waiting || next.at - t <= ahead) ? 'booked' : 'free';
  return {
    id: d.id,
    kind: d.kind,
    status,
    ...(v && { truck: v.id }),
    ...(v?.leaveBy !== undefined && { leaveBy: v.leaveBy }),
    ...(w && { done: w.done, total: w.total, ...(w.seconds !== undefined && { ready: t + w.seconds }) }),
    late: !!v && behind(d, v),
    ...(closed !== null && { reason: closed }),
    ...(next && { next }),
  };
}

/**
 * What every dock door is doing now, from what `buildOperations` gave. A door
 * counts as booked from `ahead` seconds before its next truck (default an hour).
 * It only reads, so it can be called at any time of a run or a timeline.
 */
export function doorStates(site: BuiltOperations, opts: { ahead?: number } = {}): DoorState[] {
  const ahead = opts.ahead ?? 3600;
  if (!(typeof ahead === 'number' && ahead >= 0)) throw new RangeError(`doorStates: ahead must be a number of seconds, 0 or more, not ${String(ahead)}`);
  const trucks = bookedTrucks(site, site.operations);
  return site.doors.map((d) => doorState(site, trucks, d, ahead));
}

/** Where every booked truck is now, soonest booked first. */
export function truckStates(site: BuiltOperations): TruckState[] {
  if (!site.doors.length) return [];
  const t = at(site.doors[0]!);
  const doors = new Map(site.doors.map((d) => [d.id, d]));
  return bookedTrucks(site, site.operations)
    .map((b): TruckState => {
      const v = b.visit;
      const door = v?.door ?? (doors.has(b.at) ? b.at : undefined);
      const here = door === undefined ? undefined : doors.get(door);
      // Booked at a yard of doors that do the same: what they do.
      const first = here ?? site.yards.find((y) => y.id === b.at)?.doors.find((d) => !b.a.doors || b.a.doors.includes(d.id));
      const direction = b.a.direction ?? (b.a.takes !== undefined ? 'both' : (first?.kind ?? 'inbound'));
      const status = v?.noShow ? 'missing' : v?.left !== undefined ? 'left' : v?.called !== undefined ? 'at the door' : v?.arrived !== undefined ? 'waiting' : t > b.a.at ? 'overdue' : 'due';
      return {
        id: b.id,
        at: b.at,
        direction,
        status,
        booked: b.a.at,
        ...(b.a.leaveBy !== undefined && { leaveBy: b.a.leaveBy }),
        ...(door !== undefined && { door }),
        ...(v?.arrived !== undefined && { arrived: v.arrived }),
        ...(v?.left !== undefined && { left: v.left }),
        unloaded: v?.unloaded ?? 0,
        loaded: v?.loaded ?? 0,
        late: !v?.noShow && (status === 'at the door' && here?.visit === v ? behind(here!, v!) : isLate(b) && (v?.left !== undefined || t > b.a.leaveBy!)),
      };
    })
    .sort((x, y) => x.booked - y.booked);
}
