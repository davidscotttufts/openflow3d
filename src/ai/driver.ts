import type { ReleasePolicy } from '../core/demand.js';
import type { CrewPolicy, WaitingTask } from '../core/equipment/crew.js';
import type { FleetPolicy } from '../core/equipment/fleet.js';
import { assertKnownKeys } from '../core/keys.js';
import { choiceFeatures } from '../core/learned.js';
import { type AssignView, type ChooseTaskView, type StationView, assignView, chooseTaskView, stationView } from '../core/views.js';

export type { AssignView, ChooseTaskView, StationView };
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

/** An answer: the choice, null for "not now", or undefined for "use the built-in rule this time". */
export type DecisionAnswer = { pickup: string; vehicle: number } | number | string | null | undefined;

interface Open {
  req: DecisionRequest;
  answered: boolean;
  answer: DecisionAnswer;
  /** What the answer refers to, checked when it is applied. */
  refs: unknown[];
}

export interface DecisionDriverOptions {
  /**
   * Seconds of simulated time after a "not now" (null) answer before the same
   * decision is asked again; until then the equipment is told "not now"
   * without asking. Default 0: asked again on the next step. Each ask can be a
   * model call, so a decider that often waits should set this (see
   * docs/agents.md).
   */
  reaskAfter?: number;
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
 * keep their built-in rules. A decision with nothing to choose (no reachable
 * pickup and free vehicle, no waiting task, no station with room) is never
 * asked: the built-in rule handles it, and `skipped` counts it.
 */
export class DecisionDriver {
  private seq = 0;
  private readonly open = new Map<string, Open>();
  /** Decisions asked of the outside decider so far. */
  asked = 0;
  /**
   * Decisions with no choice to make (no free vehicle can reach a pickup, no
   * task waiting, no station with room) that were never asked: the built-in
   * rule handled them (which, with nothing to choose, does nothing).
   */
  skipped = 0;

  private readonly quietUntil = new Map<string, number>();
  private readonly reaskAfter: number;

  constructor(
    readonly sim: Simulation,
    opts: DecisionDriverOptions = {},
  ) {
    if (!opts || typeof opts !== 'object' || Array.isArray(opts)) throw new Error('DecisionDriver: options must be an object');
    // A misspelt option ("reaskAftr") would otherwise silently use the default.
    assertKnownKeys(opts, ['reaskAfter'], 'DecisionDriver');
    const r = opts.reaskAfter ?? 0;
    if (!(Number.isFinite(r) && r >= 0)) throw new Error(`DecisionDriver: reaskAfter must be a number of seconds ≥ 0 (got ${String(opts.reaskAfter)})`);
    this.reaskAfter = r;
  }

  /** Decisions waiting for an answer, oldest first. */
  get pending(): DecisionRequest[] {
    return [...this.open.values()].filter((o) => !o.answered).map((o) => o.req);
  }

  /**
   * Answer a pending decision (see `DecisionAnswer`). Throws if the answer is
   * malformed: the wrong type or shape for the decision, or a choice that isn't
   * in the view it was asked with. (An answer that was right when given but no
   * longer fits when it is applied is stale; that decision is simply asked again.)
   */
  answer(id: number, answer: DecisionAnswer): void {
    for (const o of this.open.values())
      if (o.req.id === id && !o.answered) {
        checkAnswer(o.req, answer);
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
      if (o.answer === null && this.reaskAfter > 0) this.quietUntil.set(key, this.sim.time + this.reaskAfter);
      if (o.answer === undefined || o.answer === null || valid(o.answer, o.refs)) return { answer: o.answer, refs: o.refs };
      // The situation changed before the answer could be applied: ask again.
    } else if (o) {
      if (noChoice(point, view)) {
        // It can no longer be answered with a choice: drop it, as if never asked.
        this.open.delete(key);
        this.skipped++;
        return { answer: undefined, refs: [] };
      }
      o.req.view = view;
      o.req.t = this.sim.time;
      o.refs = refs;
      return 'wait';
    }
    // Recently told "not now": say so again without asking, until reaskAfter has passed.
    const quiet = this.quietUntil.get(key);
    if (quiet !== undefined) {
      if (this.sim.time + this.sim.dt / 2 < quiet) return { answer: null, refs: [] };
      this.quietUntil.delete(key);
    }
    // Nothing to choose: never ask (a decider can't answer it, and a model call would be wasted). The built-in rule handles it.
    if (noChoice(point, view)) {
      this.skipped++;
      return { answer: undefined, refs: [] };
    }
    this.asked++;
    this.open.set(key, { req: { id: ++this.seq, t: this.sim.time, owner, point, view }, answered: false, answer: undefined, refs });
    return 'wait';
  }

  /** A fleet policy whose `assign` decisions are made outside. */
  fleet(): FleetPolicy {
    return {
      assign: (obs) => {
        const { fleet, pickups, vehicles } = obs;
        const view = assignView(obs, this.sim.time);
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
      chooseTask: (obs) => {
        const { crew, person, waiting } = obs;
        const view = chooseTaskView(obs, this.sim.time);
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
      station: (obs) => {
        const { release, line, stations } = obs;
        const view = stationView(obs, this.sim.time);
        const a = this.ask(`${release.id}:station`, 'station', release.id, view, [line], (ans, refs) => refs[0] === line && stations.some((s) => s.station.id === ans));
        return a === 'wait' ? null : (a.answer as string | null | undefined);
      },
    };
  }
}

/** True when a decision has no choice at all (the same rows as the RL environment's mask). */
function noChoice(point: DriverPoint, view: DecisionRequest['view']): boolean {
  return choiceFeatures(point, view).answers.length === 0;
}

/** Throw if `answer` can't be an answer to `req` as it was asked. */
export function checkAnswer(req: DecisionRequest, answer: DecisionAnswer): void {
  if (answer === undefined || answer === null) return;
  const bad = (why: string): never => {
    throw new Error(`Decision ${req.id} (${req.owner} ${req.point} at t=${req.t.toFixed(2)} s): malformed answer ${JSON.stringify(answer) ?? String(answer)}: ${why}`);
  };
  switch (req.point) {
    case 'assign': {
      const v = req.view as AssignView;
      const a = answer as { pickup?: unknown; vehicle?: unknown };
      if (typeof a !== 'object' || typeof a.pickup !== 'string' || typeof a.vehicle !== 'number' || !Number.isInteger(a.vehicle)) bad('expected { pickup: <pickup id>, vehicle: <vehicle index> }, null or undefined');
      if (!v.pickups.some((p) => p.id === a.pickup)) bad(`pickup "${String(a.pickup)}" is not one of ${v.pickups.map((p) => `"${p.id}"`).join(', ') || 'none'}`);
      if (!v.vehicles.some((x) => x.index === a.vehicle)) bad(`vehicle ${String(a.vehicle)} is not one of the free vehicles ${v.vehicles.map((x) => x.index).join(', ') || 'none'}`);
      return;
    }
    case 'chooseTask': {
      const v = req.view as ChooseTaskView;
      if (typeof answer !== 'number' || !Number.isInteger(answer)) bad('expected a task index, null or undefined');
      if ((answer as number) < 0 || (answer as number) >= v.waiting.length) bad(`task index out of range (${v.waiting.length} waiting)`);
      return;
    }
    case 'station': {
      const v = req.view as StationView;
      if (typeof answer !== 'string') bad('expected a station id, null or undefined');
      if (!v.stations.some((s) => s.id === answer)) bad(`station "${String(answer)}" is not one of ${v.stations.map((s) => `"${s.id}"`).join(', ') || 'none'}`);
      return;
    }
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

