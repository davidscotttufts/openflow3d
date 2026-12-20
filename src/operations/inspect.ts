import type { CrewMember } from '../core/equipment/crew.js';
import type { VehicleState } from '../core/equipment/fleet.js';
import type { ActivityRow } from './activities.js';
import { bookedTrucks } from './booked.js';
import type { BuiltOperations } from './build.js';
import { ManagedFleet } from './managed-fleet.js';
import { orderKey, sameOrder } from './order-key.js';
import { type TruckState, truckStates } from './site-state.js';
import { workerId, workerOf } from './whereabouts.js';

/**
 * What to look at: a booked truck (`at` is its dock or yard, where two could
 * have the same name), an order by its key ("orders/12") or number, or a
 * person or vehicle ("pickers/person/0", "forklifts/vehicle/2"). A person's id
 * in the 3D view ("pickers/member/0", from `view.riders` or a click) will do too.
 */
export type Inspected = { truck: string; at?: string } | { order: string } | { worker: string };

/** Something that happened, or is yet to. */
export interface InspectedStep<S extends string> {
  step: S;
  /** Seconds of simulated time; missing until it happens. */
  t?: number;
}

export interface TruckDetails extends TruckState {
  kind: 'truck';
  steps: InspectedStep<'arrived' | 'called' | 'docked' | 'emptied' | 'left'>[];
  /** Keys of the orders planned on it now, or that it left with. */
  orders: string[];
  /** Orders that were first planned on it, and aren't any more or are still here without it. */
  leftBehind: string[];
}

export interface OrderDetails {
  kind: 'order';
  id: string;
  /** Items, one for each line, if it ships by a plan. */
  skus: string[];
  service?: string;
  /** When it has to leave: `leaveBy` of the truck it was first planned on. */
  shipBy?: number;
  /** The truck it goes on now, and its door. */
  truck?: string;
  door?: string;
  /** Times it was moved to a later truck. */
  moved: number;
  late: boolean;
  steps: InspectedStep<'placed' | 'released' | 'picked' | 'staged' | 'loaded' | 'left'>[];
  /** All that was done for it. Missing unless the site records activities. */
  tasks?: ActivityRow[];
}

export interface WorkerDetails {
  kind: 'worker';
  id: string;
  worker: 'person' | 'vehicle';
  /** What it does now. "away": taken out of use or not there. "off": outside the shift. */
  status: CrewMember['state'] | VehicleState | 'away' | 'charging' | 'down';
  /** Metres a person has walked. */
  walked?: number;
  /** Charge of a vehicle with a battery, 0 to 1. */
  charge?: number;
  /** The person aboard, for a vehicle that needs one. */
  driver?: string;
  /** Id of the load a vehicle carries. */
  load?: number;
  /** Of the time so far: on the way, and working. A person at the wheel counts as working. Missing unless the site records activities. */
  share?: { travel: number; handling: number };
  /** Tasks finished. */
  done?: number;
  /** The task in hand. */
  task?: ActivityRow;
  /** The latest tasks, newest last, that in hand included. */
  tasks?: ActivityRow[];
}

export type Details = TruckDetails | OrderDetails | WorkerDetails;

/**
 * Everything known now about one truck, order, person or vehicle of a site;
 * undefined if there is no such thing (yet: an order drawn at random exists
 * from when it is placed). Build the site with `activities: true` to have the
 * tasks as well.
 */
export function inspect(site: BuiltOperations, what: Inspected, opts: { /** Latest tasks of a person or vehicle to list. Default 8. */ tasks?: number } = {}): Details | undefined {
  if (!what || typeof what !== 'object') throw new TypeError('inspect: say what to look at, such as { truck: "north-1" }, { order: "orders/12" } or { worker: "pickers/person/0" }');
  if ('truck' in what) return truck(site, what);
  if ('order' in what) return order(site, what.order);
  if ('worker' in what) return worker(site, what.worker, opts.tasks ?? 8);
  throw new TypeError('inspect: say what to look at, such as { truck: "north-1" }, { order: "orders/12" } or { worker: "pickers/person/0" }');
}

function truck(site: BuiltOperations, what: { truck: string; at?: string }): TruckDetails | undefined {
  const is = (b: { id: string; at: string }) => b.id === what.truck && (what.at === undefined || b.at === what.at);
  const state = truckStates(site).find(is);
  if (!state) return undefined;
  const v = bookedTrucks(site, site.operations).find((b) => b.id === state.id && b.at === state.at)!.visit;
  const steps = (['arrived', 'called', 'docked', 'emptied', 'left'] as const)
    // One that is only loaded is never emptied.
    .filter((s) => s !== 'emptied' || state.direction !== 'outbound')
    .map((step) => ({ step, ...(v?.[step] !== undefined && { t: v[step] }) }));
  const records = site.shipping.filter((p) => p.hasTruck(state.id, state.door ?? state.at)).flatMap((p) => p.records);
  const on = records.filter((r) => r.truck === state.id);
  const behind = records.filter((r) => r.promised === state.id && r.truck !== state.id);
  return { kind: 'truck', ...state, steps, orders: on.map((r) => orderKey(r.order)), leftBehind: behind.map((r) => orderKey(r.order)) };
}

function order(site: BuiltOperations, key: string): OrderDetails | undefined {
  const tasks = site.activities?.rows({ order: key });
  const r = site.shipping.flatMap((p) => p.records).find((x) => sameOrder(orderKey(x.order), key));
  const now = site.shipping[0]?.sim.time ?? 0;
  if (r)
    return {
      kind: 'order',
      id: orderKey(r.order),
      skus: r.order.lines.map((l) => l.sku),
      service: r.service,
      shipBy: r.shipBy,
      ...(r.truck !== undefined && { truck: r.truck, door: r.door }),
      moved: r.moved,
      late: (r.left ?? now) > r.shipBy + 1e-9,
      steps: (['placed', 'released', 'picked', 'staged', 'loaded', 'left'] as const).map((step) => ({ step, ...(r[step] !== undefined && { t: r[step] }) })),
      ...(tasks && { tasks }),
    };
  // One that ships by no plan: known from what was done for it.
  const id = tasks?.[0]?.orders.find((k) => sameOrder(k, key));
  return id === undefined ? undefined : { kind: 'order', id, skus: [...new Set(tasks!.flatMap((t) => t.sku ?? []))], moved: 0, late: false, steps: [], tasks };
}

function worker(site: BuiltOperations, asked: string, most: number): WorkerDetails | undefined {
  const w = workerOf(site, asked);
  if (!w) return undefined;
  const id = workerId(asked);
  const { i } = w;
  let base: WorkerDetails;
  let now: number;
  if ('crew' in w) {
    const node = w.crew;
    const p = node.members[i]!;
    now = node.sim.time;
    base = { kind: 'worker', id, worker: 'person', status: p.state === 'off' && node.personOnShift(i, now) ? 'away' : p.state, walked: p.walked };
  } else {
    const node = w.fleet;
    const v = node.vehicles[i]!;
    now = node.sim.time;
    const f = node instanceof ManagedFleet ? node : undefined;
    const needs = site.operations.fleets?.[node.id];
    const by = f?.driver(i);
    base = {
      kind: 'worker',
      id,
      worker: 'vehicle',
      status: v.down ? 'down' : f?.away(i) ? 'away' : f?.charging(i) ? 'charging' : v.state,
      ...(needs?.battery && { charge: f!.charge(i) }),
      ...(needs?.drivers && by != null && { driver: `${needs.drivers.crew}/person/${by}` }),
      ...(v.load && { load: v.load.id }),
    };
  }
  const rows = site.activities?.rows({ actor: id });
  if (!rows) return base;
  const sum = (k: 'travel' | 'handling') => (now > 0 ? rows.reduce((s, r) => s + r[k], 0) / now : 0);
  const task = rows.filter((r) => r.end === undefined).at(-1);
  return { ...base, share: { travel: sum('travel'), handling: sum('handling') }, done: rows.filter((r) => r.end !== undefined && !r.dropped).length, ...(task && { task }), tasks: most > 0 ? rows.slice(-most) : [] };
}
