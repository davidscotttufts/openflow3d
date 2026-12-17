import { Crew } from '../core/equipment/crew.js';
import { Fleet, type Vehicle } from '../core/equipment/fleet.js';
import type { Vec3 } from '../core/math.js';
import { bookedTrucks } from './booked.js';
import type { BuiltOperations } from './build.js';
import type { Inspected } from './inspect.js';

/** What a walk is made of, inside `Crew`. */
interface Walk {
  from: Vec3;
  to: Vec3;
  departAt: number;
  arriveAt: number;
  poly: Vec3[] | null;
  polyLen: number[];
}

/** The id of a person or vehicle as the records have it: the 3D view calls `pickers/person/0` `pickers/member/0`. */
export const workerId = (id: string): string => id.replace(/\/member\/(\d+)$/, '/person/$1');

/** The person or vehicle with an id, by either name. */
export function workerOf(site: BuiltOperations, worker: string): { crew: Crew; i: number } | { fleet: Fleet; i: number } | undefined {
  const m = /^(.+)\/(person|vehicle)\/(\d+)$/.exec(workerId(worker));
  const node = m && site.nodes.get(m[1]!);
  const i = m ? Number(m[3]) : -1;
  if (m && m[2] === 'person' && node instanceof Crew && node.members[i]) return { crew: node, i };
  if (m && m[2] === 'vehicle' && node instanceof Fleet && node.vehicles[i]) return { fleet: node, i };
  return undefined;
}

/** Where a person or vehicle is now, or a truck at its door. Undefined for a truck that isn't at a door, and for an order. */
export function positionOf(site: BuiltOperations, what: Inspected): Vec3 | undefined {
  if ('worker' in what) {
    const w = workerOf(site, what.worker);
    if (!w) return undefined;
    return { ...('crew' in w ? w.crew.members[w.i]! : w.fleet.vehicles[w.i]!).pos };
  }
  if ('truck' in what) {
    const v = bookedTrucks(site, site.operations).find((b) => b.id === what.truck && (what.at === undefined || b.at === what.at))?.visit;
    const door = v && site.doors.find((d) => d.visit === v);
    return door && { ...door.frame.origin };
  }
  return undefined;
}

/** The way a person or vehicle still has to go: from where it is now, corner by corner, to where it is going. Empty if it stands still. */
export function plannedPath(site: BuiltOperations, worker: string): Vec3[] {
  const w = workerOf(site, worker);
  if (!w) return [];
  let ahead: Vec3[];
  let pos: Vec3;
  if ('fleet' in w) {
    const v = w.fleet.vehicles[w.i]! as Vehicle & { moving: boolean; segTo: number; route: number[] };
    pos = v.pos;
    ahead = [...(v.moving ? [v.segTo] : []), ...v.route].map((n) => w.fleet.waypoints[n]!);
  } else {
    const p = w.crew.members[w.i]! as (typeof w.crew.members)[number] & Walk;
    pos = p.pos;
    if (p.state !== 'walking') return [];
    if (p.poly) {
      const gone = ((w.crew.sim.time - p.departAt) / (p.arriveAt - p.departAt)) * p.polyLen.at(-1)!;
      ahead = p.poly.filter((_, i) => p.polyLen[i]! > gone + 1e-6);
    } else if (w.crew.route === 'manhattan') {
      // Along x first, then z.
      const turned = Math.abs(p.pos.x - p.to.x) < 1e-6;
      ahead = turned ? [p.to] : [{ x: p.to.x, y: p.pos.y, z: p.from.z }, p.to];
    } else ahead = [p.to];
  }
  const out = [{ ...pos }];
  for (const a of ahead) {
    const b = out.at(-1)!;
    if (Math.hypot(a.x - b.x, a.z - b.z) > 1e-3) out.push({ ...a });
  }
  return out.length > 1 ? out : [];
}
