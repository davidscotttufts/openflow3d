import type { CrewMember, CrewPolicy, CrewTask, WaitingTask } from '../core/equipment/crew.js';
import type { Fleet, FleetPickupView, FleetPolicy, Vehicle } from '../core/equipment/fleet.js';
import type { Load } from '../core/load.js';
import type { DecisionContext } from '../core/policy.js';
import { Rng } from '../core/rng.js';
import type { Simulation } from '../core/simulation.js';

/** What a person or vehicle is, as an agent. */
export type AgentKind = 'person' | 'forklift' | 'amr' | 'agv';

/** One person or vehicle, with an identity and attributes of its own. */
export interface Agent {
  /** `<equipment>/<index>`, e.g. "forklifts/2". */
  readonly id: string;
  readonly kind: AgentKind;
  /** The fleet or crew it belongs to. */
  readonly equipment: string;
  /** Its index in that fleet or crew (`Vehicle.index`, `CrewMember.index`). */
  readonly index: number;
  /** Seeded attributes (e.g. skill, experience), fixed for the run. */
  readonly attrs: Readonly<Record<string, number>>;
  /** Its own random stream (`agent:<id>`). */
  readonly rng: Rng;
}

/** Make an agent's attributes from its own random stream. Called once per agent. */
export type AttributeMaker = (agent: { id: string; kind: AgentKind; index: number }, rng: Rng) => Record<string, number>;

const AGENT_KINDS: readonly AgentKind[] = ['person', 'forklift', 'amr', 'agv'];

/** Check the options of fleetAgents / crewAgents up front, naming the field. */
function checkAgentOptions(fn: string, opts: unknown, keys: readonly string[]): void {
  if (opts === undefined) return;
  if (opts === null || typeof opts !== 'object' || Array.isArray(opts)) throw new Error(`${fn}: options must be an object (got ${opts === null ? 'null' : Array.isArray(opts) ? 'an array' : typeof opts})`);
  const o = opts as Record<string, unknown>;
  for (const k of Object.keys(o)) if (!keys.includes(k)) throw new Error(`${fn}: unknown option "${k}" (known: ${keys.join(', ')})`);
  for (const k of ['attributes', 'policyFor']) if (o[k] !== undefined && typeof o[k] !== 'function') throw new Error(`${fn}: ${k} must be a function (got ${o[k] === null ? 'null' : typeof o[k]})`);
  if (o.kind !== undefined && !AGENT_KINDS.includes(o.kind as AgentKind)) throw new Error(`${fn}: kind must be one of ${AGENT_KINDS.join(', ')} (got ${JSON.stringify(o.kind)})`);
}

function makeAgent(sim: Simulation, equipment: string, kind: AgentKind, index: number, attributes?: AttributeMaker): Agent {
  const id = `${equipment}/${index}`;
  // Attributes come from their own stream, so adding or changing them never shifts the agent's decisions.
  let attrs: Readonly<Record<string, number>> = Object.freeze({});
  if (attributes) {
    const made: unknown = attributes({ id, kind, index }, Rng.derive(sim.seed, `agent-attrs:${id}`));
    if (!made || typeof made !== 'object' || Array.isArray(made)) throw new Error(`${id}: attributes() must return an object of numbers (got ${made === null ? 'null' : Array.isArray(made) ? 'an array' : typeof made})`);
    for (const [k, v] of Object.entries(made)) if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`${id}: attribute "${k}" must be a number (got ${typeof v === 'number' ? v : typeof v})`);
    attrs = Object.freeze({ ...(made as Record<string, number>) });
  }
  return { id, kind, equipment, index, attrs, rng: sim.stream(`agent:${id}`) };
}

// ------------------------------------------------------------------ vehicles

/**
 * A vehicle's own decisions. Free vehicles propose; the fleet's arbiter grants.
 * Return undefined from any to behave like the built-in rule.
 */
export interface VehicleAgentPolicy {
  /**
   * Which pickup this free vehicle offers to serve, and its score (lower wins),
   * or null to decline (a score of NaN or +Infinity also declines, as in
   * `crewAgents`). `oldest` is the pickup the built-in rule serves next.
   * Default: `oldest`, scored by driving distance.
   */
  propose?(obs: { agent: Agent; vehicle: Vehicle; fleet: Fleet; pickups: FleetPickupView[]; oldest: FleetPickupView; distance: (pickup: FleetPickupView) => number }, ctx: DecisionContext): { pickup: string; score: number } | null | undefined;
  /** Where to set a load down (a drop-off id). Default: nearest its destination. */
  dropoff?(obs: { agent: Agent; vehicle: Vehicle; fleet: Fleet; load: Load; dropoffs: string[] }, ctx: DecisionContext): string | undefined;
  /** Where to wait when there is nothing to do (a waypoint name), or null to stay. Default: the nearest free home. */
  park?(obs: { agent: Agent; vehicle: Vehicle; fleet: Fleet; homes: string[] }, ctx: DecisionContext): string | null | undefined;
}

export interface FleetAgentsOptions {
  /** The kind of agent. Default "amr" (the fleet's kind is used once known). */
  kind?: AgentKind;
  /** Seeded attributes per vehicle. */
  attributes?: AttributeMaker;
  /** Each vehicle's own policy. Default: the built-in behaviour for all. */
  policyFor?: (agent: Agent) => VehicleAgentPolicy | undefined;
}

/** A fleet policy made of one agent per vehicle, plus the agents themselves. */
export interface FleetAgents extends FleetPolicy {
  /** The agents, by vehicle index (empty until the fleet first decides; call `agentsOf(fleet)` to create them now). */
  readonly agents: readonly Agent[];
  /** The agents of this fleet, created if need be. */
  agentsOf(fleet: Fleet): readonly Agent[];
  /** Proposals the arbiter has granted, by agent id. */
  readonly granted: ReadonlyMap<string, number>;
}

/**
 * Turn every vehicle of a fleet into an agent with its own attributes and
 * policy. Pass the result as `FleetOptions.policy`. With no per-agent policies
 * the fleet behaves exactly as without agents (tests check this bit for bit):
 * every free vehicle proposes the oldest waiting load, scored by distance, and
 * the arbiter grants the lowest score, ties to the lowest index.
 */
export function fleetAgents(opts: FleetAgentsOptions = {}): FleetAgents {
  checkAgentOptions('fleetAgents', opts, ['kind', 'attributes', 'policyFor']);
  const agents: Agent[] = [];
  const policies: (VehicleAgentPolicy | undefined)[] = [];
  const granted = new Map<string, number>();
  let owner: string | null = null;
  const ensure = (fleet: Fleet) => {
    if (owner !== null) {
      if (fleet.id !== owner) throw new Error(`fleetAgents: these agents belong to fleet "${owner}"; make a new fleetAgents() for fleet "${fleet.id}"`);
      return agents;
    }
    owner = fleet.id;
    const kind = opts.kind ?? (fleet.kind as AgentKind);
    for (const v of fleet.vehicles) {
      const a = makeAgent(fleet.sim, fleet.id, kind, v.index, opts.attributes);
      agents.push(a);
      policies.push(opts.policyFor?.(a));
    }
    return agents;
  };
  const self: FleetAgents = {
    get agents() {
      return agents;
    },
    agentsOf: ensure,
    granted,
    assign({ fleet, pickups, vehicles }, ctx) {
      ensure(fleet);
      let oldest = pickups[0]!;
      for (const p of pickups) if (p.next && oldest.next && p.next.createdAt < oldest.next.createdAt) oldest = p;
      let best: { vehicle: number; pickup: string; score: number } | null = null;
      for (const v of vehicles) {
        const agent = agents[v.index]!;
        const pol = policies[v.index];
        const distance = (p: FleetPickupView) => fleet.distanceTo(v.index, p.waypoint);
        let prop = pol?.propose?.({ agent, vehicle: v, fleet, pickups, oldest, distance }, ctx);
        if (prop === undefined) prop = { pickup: oldest.id, score: distance(oldest) };
        if (prop === null || !(prop.score < Infinity)) continue;
        if (!pickups.some((p) => p.id === prop!.pickup)) throw new Error(`${agent.id}: proposed pickup "${prop.pickup}", which has no unclaimed load`);
        // Lowest score wins; on a tie, the lower index (vehicles come in index order).
        if (!best || prop.score < best.score) best = { vehicle: v.index, pickup: prop.pickup, score: prop.score };
      }
      if (!best) return null;
      const id = agents[best.vehicle]!.id;
      granted.set(id, (granted.get(id) ?? 0) + 1);
      return { pickup: best.pickup, vehicle: best.vehicle };
    },
    dropoff(obs, ctx) {
      ensure(obs.fleet);
      return policies[obs.vehicle.index]?.dropoff?.({ ...obs, agent: agents[obs.vehicle.index]! }, ctx);
    },
    park(obs, ctx) {
      ensure(obs.fleet);
      return policies[obs.vehicle.index]?.park?.({ ...obs, agent: agents[obs.vehicle.index]! }, ctx);
    },
  };
  return self;
}

// ------------------------------------------------------------------ people

/** A person's own decisions. Return undefined from either to behave like the built-in rule. */
export interface PersonAgentPolicy {
  /** Offer to take a new task: a score (lower wins) or null to decline (NaN and +Infinity also decline). Default: walking distance. */
  propose?(obs: { agent: Agent; person: CrewMember; task: CrewTask; distance: number }, ctx: DecisionContext): number | null | undefined;
  /** Having finished, which waiting task to take (an index into `waiting`), or null for none yet. Default: priority, then age. */
  chooseTask?(obs: { agent: Agent; person: CrewMember; waiting: readonly WaitingTask[] }, ctx: DecisionContext): number | null | undefined;
}

export interface CrewAgentsOptions {
  attributes?: AttributeMaker;
  policyFor?: (agent: Agent) => PersonAgentPolicy | undefined;
}

/** A crew policy made of one agent per person, plus the agents. */
export interface CrewAgents extends CrewPolicy {
  readonly agents: readonly Agent[];
  readonly granted: ReadonlyMap<string, number>;
}

/**
 * Turn every person of a crew into an agent with its own attributes and policy.
 * Pass the result as `CrewOptions.policy`. With no per-agent policies the crew
 * behaves exactly as without agents: free people propose their walking distance
 * and the arbiter grants the nearest, ties to the lowest index.
 */
export function crewAgents(opts: CrewAgentsOptions = {}): CrewAgents {
  checkAgentOptions('crewAgents', opts, ['attributes', 'policyFor']);
  const agents: Agent[] = [];
  const policies: (PersonAgentPolicy | undefined)[] = [];
  const granted = new Map<string, number>();
  let owner: string | null = null;
  const ensure = (crew: { id: string; sim: Simulation; members: readonly CrewMember[] }) => {
    if (owner !== null) {
      if (crew.id !== owner) throw new Error(`crewAgents: these agents belong to crew "${owner}"; make a new crewAgents() for crew "${crew.id}"`);
      return;
    }
    owner = crew.id;
    for (const m of crew.members) {
      const a = makeAgent(crew.sim, crew.id, 'person', m.index, opts.attributes);
      agents.push(a);
      policies.push(opts.policyFor?.(a));
    }
  };
  return {
    get agents() {
      return agents;
    },
    granted,
    choosePerson({ crew, task, free }, ctx) {
      ensure(crew);
      let best = -1;
      let bestScore = Infinity;
      for (const p of free) {
        const distance = crew.distance(p.pos, task.at);
        let score = policies[p.index]?.propose?.({ agent: agents[p.index]!, person: p, task, distance }, ctx);
        if (score === undefined) score = distance;
        // A declined or unusable proposal (NaN, +Infinity) takes no part, as in fleetAgents.
        else if (score === null || !(score < Infinity)) continue;
        if (score < bestScore || best < 0) {
          bestScore = score;
          best = p.index;
        }
      }
      if (best < 0) return null;
      const id = agents[best]!.id;
      granted.set(id, (granted.get(id) ?? 0) + 1);
      return best;
    },
    chooseTask({ crew, person, waiting }, ctx) {
      ensure(crew);
      return policies[person.index]?.chooseTask?.({ agent: agents[person.index]!, person, waiting }, ctx);
    },
  };
}
