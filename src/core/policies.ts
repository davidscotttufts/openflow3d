// Named policies, so scenarios, workers and MCP tools can choose a decision rule
// by name. Each `*.default`-equivalent policy reproduces the built-in rule
// exactly (tests check this); the others are alternatives to compare against.
import type { CrewPolicy } from './equipment/crew.js';
import type { FleetPolicy } from './equipment/fleet.js';
import type { SorterPolicy } from './equipment/sorter.js';
import type { StoragePolicy } from './equipment/storage.js';
import type { ReleasePolicy } from './demand.js';
import { assertKnownKeys } from './keys.js';
import { registerPolicy } from './policy.js';

/** A registered policy that takes no params: any key in `params` is a mistake (a misspelling would otherwise be silently ignored). */
function noParams<T>(name: string, params: Record<string, unknown>, policy: T): T {
  assertKnownKeys(params, [], name, 'param');
  return policy;
}
import './learned.js';

// ------------------------------------------------------------------ fleet

/** The built-in fleet rule, written as a policy: the oldest waiting load goes to the nearest free vehicle. */
export const fleetNearestIdle: FleetPolicy = {
  assign({ fleet, pickups, vehicles }) {
    let pick = pickups[0]!;
    for (const p of pickups) if (p.next && pick.next && p.next.createdAt < pick.next.createdAt) pick = p;
    let best = -1;
    let bestD = Infinity;
    for (const v of vehicles) {
      const d = fleet.distanceTo(v.index, pick.waypoint);
      if (d < bestD) {
        best = v.index;
        bestD = d;
      }
    }
    return best < 0 ? null : { pickup: pick.id, vehicle: best };
  },
};

/** Each free vehicle, lowest number first, takes the pickup nearest to it. */
export const fleetNearestLoad: FleetPolicy = {
  assign({ fleet, pickups, vehicles }) {
    // The first free vehicle that can reach any pickup (on a connected graph, always the first).
    for (const v of vehicles) {
      let best = pickups[0]!;
      let bestD = Infinity;
      for (const p of pickups) {
        const d = fleet.distanceTo(v.index, p.waypoint);
        if (d < bestD) {
          best = p;
          bestD = d;
        }
      }
      if (bestD < Infinity) return { pickup: best.id, vehicle: v.index };
    }
    return null;
  },
};

/** The oldest waiting load goes to a free vehicle chosen at random (a baseline for comparisons). */
export const fleetRandom: FleetPolicy = {
  assign({ pickups, vehicles }, ctx) {
    let pick = pickups[0]!;
    for (const p of pickups) if (p.next && pick.next && p.next.createdAt < pick.next.createdAt) pick = p;
    return { pickup: pick.id, vehicle: ctx.rng.pick(vehicles).index };
  },
};

// ------------------------------------------------------------------ crew

/** The built-in crew rule, written as a policy: the nearest free person; waiting tasks by priority, then age. */
export const crewNearest: CrewPolicy = {
  choosePerson({ crew, task, free }) {
    let best = free[0]!;
    for (const p of free) if (crew.distance(p.pos, task.at) < crew.distance(best.pos, task.at)) best = p;
    return best.index;
  },
  chooseTask({ waiting }) {
    let bi = 0;
    for (let i = 1; i < waiting.length; i++) if ((waiting[i]!.task.priority ?? 0) > (waiting[bi]!.task.priority ?? 0)) bi = i;
    return bi;
  },
};

/** A free person takes the nearest waiting task (highest priority first). */
export const crewNearestTask: CrewPolicy = {
  chooseTask({ crew, person, waiting }) {
    let bi = 0;
    for (let i = 1; i < waiting.length; i++) {
      const a = waiting[i]!;
      const b = waiting[bi]!;
      const pa = a.task.priority ?? 0;
      const pb = b.task.priority ?? 0;
      if (pa > pb || (pa === pb && crew.distance(person.pos, a.task.at) < crew.distance(person.pos, b.task.at))) bi = i;
    }
    return bi;
  },
};

/** Strictly first come, first served: priorities are ignored. */
export const crewFifo: CrewPolicy = {
  chooseTask: () => 0,
};

// ------------------------------------------------------------------ release

/** The built-in release rule, written as a policy: the station with the fewest totes assigned. */
export const releaseLeastAssigned: ReleasePolicy = {
  station({ stations }) {
    let best: string | null = null;
    let least = Infinity;
    for (const s of stations)
      if (s.assigned < least) {
        least = s.assigned;
        best = s.station.id;
      }
    return best;
  },
};

/** Stations take turns, whatever their load (under the WIP cap). */
export function releaseRoundRobin(): ReleasePolicy {
  let last = -1;
  return {
    station({ release, stations }) {
      const all = release.stationIds;
      for (let k = 1; k <= all.length; k++) {
        const id = all[(last + k) % all.length]!;
        if (stations.some((s) => s.station.id === id)) {
          last = (last + k) % all.length;
          return id;
        }
      }
      return null;
    },
  };
}

// ------------------------------------------------------------------ storage

/** The built-in storage rules, written as a policy: the least busy level; retrieve from quiet levels, front positions, near bays. */
export const storageLeastBusy: StoragePolicy = {
  store({ options }) {
    let bi = -1;
    let least = Infinity;
    options.forEach((o, i) => {
      if (o.busy < least) {
        least = o.busy;
        bi = i;
      }
    });
    return bi < 0 ? null : bi;
  },
  retrieve({ candidates }) {
    let bi = -1;
    let best = Infinity;
    candidates.forEach((c, i) => {
      const score = c.levelQueue * 1000 + c.address.deep * 100 + c.address.bay;
      if (score < best) {
        best = score;
        bi = i;
      }
    });
    return bi < 0 ? null : bi;
  },
};

/** Store near the lifts first (lowest bay), spreading over levels only on ties; for fast-moving stock. */
export const storageNearFront: StoragePolicy = {
  store({ options }) {
    let bi = -1;
    let key = Infinity;
    options.forEach((o, i) => {
      const k = o.address.bay * 1000 + o.busy;
      if (k < key) {
        key = k;
        bi = i;
      }
    });
    return bi < 0 ? null : bi;
  },
};

// ------------------------------------------------------------------ sorter

/** The built-in sorter rule, written as a policy: the chute nearest the load's destination. */
export const sorterNearest: SorterPolicy = {
  chute({ sorter, load, chutes }) {
    const nodes = sorter.chuteList.filter((c) => chutes.includes(c.node.id)).map((c) => c.node);
    return sorter.sim.closestTo(nodes, load.dest)?.id ?? null;
  },
};

/** A random open chute (a baseline for comparisons). */
export const sorterRandom: SorterPolicy = {
  chute: ({ chutes }, ctx) => (chutes.length ? ctx.rng.pick(chutes) : null),
};

// ------------------------------------------------------------------ registry

registerPolicy('fleet.nearestIdle', 'fleet', (p) => noParams('fleet.nearestIdle', p, fleetNearestIdle), 'The oldest waiting load goes to the nearest free vehicle (the built-in rule).');
registerPolicy('fleet.nearestLoad', 'fleet', (p) => noParams('fleet.nearestLoad', p, fleetNearestLoad), 'Each free vehicle takes the pickup nearest to it.');
registerPolicy('fleet.random', 'fleet', (p) => noParams('fleet.random', p, fleetRandom), 'The oldest waiting load goes to a random free vehicle.');
registerPolicy('crew.nearest', 'crew', (p) => noParams('crew.nearest', p, crewNearest), 'The nearest free person; waiting tasks by priority, then age (the built-in rule).');
registerPolicy('crew.nearestTask', 'crew', (p) => noParams('crew.nearestTask', p, crewNearestTask), 'A free person takes the nearest waiting task, highest priority first.');
registerPolicy('crew.fifo', 'crew', (p) => noParams('crew.fifo', p, crewFifo), 'Waiting tasks strictly in arrival order, ignoring priority.');
registerPolicy('release.leastAssigned', 'release', (p) => noParams('release.leastAssigned', p, releaseLeastAssigned), 'The station with the fewest totes assigned (the built-in rule).');
registerPolicy('release.roundRobin', 'release', (p) => noParams('release.roundRobin', p, releaseRoundRobin()), 'Stations take turns.');
/** Retrievals first: lifts go out and shuttles retrieve whenever they can. */
export const storageOutboundFirst: StoragePolicy = {
  ...storageLeastBusy,
  lift: (o) => (o.canOut ? 'out' : 'in'),
  shuttle: (o) => (o.canRetrieve ? 0 : 'store'),
};

registerPolicy('storage.leastBusy', 'storage', (p) => noParams('storage.leastBusy', p, storageLeastBusy), 'Store on the least busy level; retrieve from quiet levels, front positions, near bays (the built-in rules).');
registerPolicy('storage.nearFront', 'storage', (p) => noParams('storage.nearFront', p, storageNearFront), 'Store in the bays nearest the lifts first.');
registerPolicy('storage.outboundFirst', 'storage', (p) => noParams('storage.outboundFirst', p, storageOutboundFirst), 'Lifts and shuttles serve retrievals before storage whenever both are possible.');
registerPolicy('sorter.nearest', 'sorter', (p) => noParams('sorter.nearest', p, sorterNearest), 'The chute nearest the load\'s destination (the built-in rule).');
registerPolicy('sorter.random', 'sorter', (p) => noParams('sorter.random', p, sorterRandom), 'A random open chute.');
