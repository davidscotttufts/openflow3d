import type { Rng } from './rng.js';
import type { Simulation } from './simulation.js';

/**
 * What a decision gets besides its observation: the simulation (read it, don't
 * change it) and a random stream of its own, so a policy that draws random
 * numbers never shifts arrivals or failures.
 */
export interface DecisionContext {
  readonly sim: Simulation;
  /** This decision point's own random stream (`policy:<owner>:<point>`). */
  readonly rng: Rng;
  /** The equipment asking, e.g. "amr". */
  readonly owner: string;
  /** The decision, e.g. "assign". */
  readonly point: string;
}

/** A decision context whose random stream is created on first use. */
export function decisionContext(sim: Simulation, owner: string, point: string): DecisionContext {
  let rng: Rng | null = null;
  return {
    sim,
    owner,
    point,
    get rng() {
      if (!rng) rng = sim.stream(`policy:${owner}:${point}`);
      return rng;
    },
  };
}

/** The kinds of equipment that take a policy. */
export type PolicyKind = 'fleet' | 'crew' | 'release' | 'storage' | 'sorter';

/** A policy named in a scenario: a registered name and its parameters. */
export interface PolicyRef {
  name: string;
  params?: Record<string, unknown>;
}

interface Registered {
  kind: PolicyKind;
  description: string;
  make: (params: Record<string, unknown>) => object;
}

const registry = new Map<string, Registered>();

/**
 * Register a named policy, so scenarios (and workers, and MCP tools) can pick it
 * by name: `"policy": "fleet.random"` or `{ "name": "...", "params": {…} }`.
 * Names are conventionally `<kind>.<name>`.
 */
export function registerPolicy(name: string, kind: PolicyKind, make: (params: Record<string, unknown>) => object, description = ''): void {
  registry.set(name, { kind, make, description });
}

/** Registered policy names, optionally of one kind, with their descriptions. */
export function policyNames(kind?: PolicyKind): { name: string; kind: PolicyKind; description: string }[] {
  return [...registry]
    .filter(([, r]) => !kind || r.kind === kind)
    .map(([name, r]) => ({ name, kind: r.kind, description: r.description }))
    .sort((a, b) => (a.name < b.name ? -1 : 1));
}

/** Build a registered policy for equipment of `kind`. Throws on an unknown name or a policy of another kind. */
export function makePolicy<T extends object>(kind: PolicyKind, ref: string | PolicyRef): T {
  const name = typeof ref === 'string' ? ref : ref.name;
  const r = registry.get(name);
  if (!r) throw new Error(`Unknown policy "${name}" (known ${kind} policies: ${policyNames(kind).map((p) => p.name).join(', ') || 'none'})`);
  if (r.kind !== kind) throw new Error(`Policy "${name}" is a ${r.kind} policy, not a ${kind} policy`);
  return r.make(typeof ref === 'string' ? {} : (ref.params ?? {})) as T;
}

/** True if a policy of this name is registered. */
export function hasPolicy(name: string): boolean {
  return registry.has(name);
}
