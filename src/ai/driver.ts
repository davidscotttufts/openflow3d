import type { CrewPolicy, WaitingTask } from '../core/equipment/crew.js';
import type { FleetPolicy } from '../core/equipment/fleet.js';
import type { ReleasePolicy } from '../core/demand.js';
import type { Simulation } from '../core/simulation.js';

/** The decisions a driver can hand to an outside decider. */
export type DriverPoint = 'assign' | 'chooseTask' | 'station';

/** A decision waiting for an answer. `view` is plain JSON: send it anywhere. */
export interface DecisionRequest {
  id: number;
  /** Simulation time it was asked. */
  t: number;
  owner: string;
  point: DriverPoint;
  view: AssignView | ChooseTaskView | StationView;
}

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

/** An answer: the choice, null for "not now", or undefined for "use the built-in rule this time". */
export type DecisionAnswer = { pickup: string; vehicle: number } | number | string | null | undefined;

interface Open {
  req: DecisionRequest;
  answered: boolean;
  answer: DecisionAnswer;
  /** What the answer refers to, checked when it is applied. */
  refs: unknown[];
}

/**
 * Hands decisions to a decider outside the simulation (a person, a language
 * model, a Python agent) without breaking determinism. The simulation runs
 * until a decision is needed; that decision says "not now" and is listed in
 * `pending`; the run pauses at the end of the step; once answered, the answer is
 * applied when the equipment asks again, on the next step. The same answers at
 * the same decisions always give the same run.
 *
 * Fleet `assign`, crew `chooseTask` and order-release `station` decisions can be
 * driven (equipment asks these again each step until answered). Other decisions
 * keep their built-in rules.
 */
export class DecisionDriver {
  private seq = 0;
  private readonly open = new Map<string, Open>();
  /** Decisions asked of the outside decider so far. */
  asked = 0;

  constructor(readonly sim: Simulation) {}

  /** Decisions waiting for an answer, oldest first. */
  get pending(): DecisionRequest[] {
    return [...this.open.values()].filter((o) => !o.answered).map((o) => o.req);
  }

  /** Answer a pending decision (see `DecisionAnswer`). */
  answer(id: number, answer: DecisionAnswer): void {
    for (const o of this.open.values())
      if (o.req.id === id && !o.answered) {
        o.answered = true;
        o.answer = answer;
        return;
      }
    throw new Error(`No pending decision ${id}`);
  }

  /**
   * Step the simulation until a decision is pending or time `until` is reached
   * (always at least one step). Returns the pending decisions.
   */
  advance(until: number): DecisionRequest[] {
    const sim = this.sim;
    do sim.step();
    while (sim.time + sim.dt / 2 < until && !this.pending.length);
    return this.pending;
  }

  private ask(key: string, point: DriverPoint, owner: string, view: DecisionRequest['view'], refs: unknown[], valid: (a: DecisionAnswer, refs: unknown[]) => boolean): { answer: DecisionAnswer; refs: unknown[] } | 'wait' {
    const o = this.open.get(key);
    if (o?.answered) {
      this.open.delete(key);
      if (o.answer === undefined || o.answer === null || valid(o.answer, o.refs)) return { answer: o.answer, refs: o.refs };
      // The situation changed before the answer could be applied: ask again.
    } else if (o) {
      o.req.view = view;
      o.req.t = this.sim.time;
      o.refs = refs;
      return 'wait';
    }
    this.asked++;
    this.open.set(key, { req: { id: ++this.seq, t: this.sim.time, owner, point, view }, answered: false, answer: undefined, refs });
    return 'wait';
  }

  /** A fleet policy whose `assign` decisions are made outside. */
  fleet(): FleetPolicy {
    return {
      assign: ({ fleet, pickups, vehicles }) => {
        const view: AssignView = {
          pickups: pickups.map((p) => ({ id: p.id, waypoint: p.waypoint, waiting: p.waiting, unclaimed: p.unclaimed, oldestWait: p.next ? this.sim.time - p.next.createdAt : 0 })),
          vehicles: vehicles.map((v) => ({
            index: v.index,
            state: v.state,
            at: fleet.waypointIds[v.node]!,
            distance: Object.fromEntries(pickups.map((p) => [p.id, fleet.distanceTo(v.index, p.waypoint)])),
          })),
        };
        const a = this.ask(`${fleet.id}:assign`, 'assign', fleet.id, view, [], (ans) => {
          const x = ans as { pickup: string; vehicle: number };
          return pickups.some((p) => p.id === x.pickup) && vehicles.some((v) => v.index === x.vehicle);
        });
        return a === 'wait' ? null : (a.answer as { pickup: string; vehicle: number } | null | undefined);
      },
    };
  }

  /** A crew policy whose `chooseTask` decisions are made outside. New tasks wait for a decision. */
  crew(): CrewPolicy {
    return {
      choosePerson: () => null,
      chooseTask: ({ crew, person, waiting }) => {
        const view: ChooseTaskView = {
          person: { index: person.index, at: [person.pos.x, person.pos.y, person.pos.z] },
          waiting: waiting.map((w, i) => ({ index: i, priority: w.task.priority ?? 0, waited: this.sim.time - w.since, from: w.task.from ?? null, distance: crew.distance(person.pos, w.task.at) })),
        };
        const a = this.ask(`${crew.id}:chooseTask:${person.index}`, 'chooseTask', crew.id, view, [...waiting], (ans, refs) => waiting.includes(refs[ans as number] as WaitingTask));
        if (a === 'wait') return null;
        // The answer named a task as it was listed when asked; find where it is now.
        if (typeof a.answer === 'number') return waiting.indexOf(a.refs[a.answer] as WaitingTask);
        return a.answer as null | undefined;
      },
    };
  }

  /** An order-release policy whose `station` decisions are made outside. */
  release(): ReleasePolicy {
    return {
      station: ({ release, line, stations }) => {
        const view: StationView = { line: { sku: line.sku, order: line.order.id, waited: this.sim.time - line.order.createdAt }, stations: stations.map((s) => ({ id: s.station.id, assigned: s.assigned })) };
        const a = this.ask(`${release.id}:station`, 'station', release.id, view, [line], (ans, refs) => refs[0] === line && stations.some((s) => s.station.id === ans));
        return a === 'wait' ? null : (a.answer as string | null | undefined);
      },
    };
  }
}

/** Something that answers decisions, possibly asynchronously. */
export type Decider = (req: DecisionRequest) => DecisionAnswer | Promise<DecisionAnswer>;

/**
 * Run until `until`, sending each decision to `decide` and applying its answer.
 * Deciders are called one at a time, in the order decisions were asked.
 */
export async function runDecisions(driver: DecisionDriver, decide: Decider, until: number): Promise<void> {
  while (driver.sim.time + driver.sim.dt / 2 < until) {
    const reqs = driver.advance(until);
    for (const r of reqs) driver.answer(r.id, await decide(r));
  }
}

/** `runDecisions` for a decider that answers at once. */
export function runDecisionsSync(driver: DecisionDriver, decide: (req: DecisionRequest) => DecisionAnswer, until: number): void {
  while (driver.sim.time + driver.sim.dt / 2 < until) {
    const reqs = driver.advance(until);
    for (const r of reqs) driver.answer(r.id, decide(r));
  }
}

