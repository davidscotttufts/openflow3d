// Scenario node types registered from outside the core: openflow3d/equipment-extra
// adds its stacker cranes, cube-grid storage and tugger trains here when it is
// imported, so their code stays out of openflow3d.js. The validator and the
// builder ask this registry about any type they don't know themselves.
import type { FlowNode } from '../core/load.js';
import type { Simulation } from '../core/simulation.js';

/** What a registered node type is given to check one node with (experimental). */
export interface NodeKindCheck {
  /** Report a problem at a JSON path (`nodes[3].bays`). */
  err(path: string, message: string): void;
  /** Check that `id` names a node, optionally of one of `types`. */
  ref(id: unknown, path: string, types?: string[]): void;
  /** The node types loads can be sent to, for `ref`. */
  flowTargets: string[];
}

/** What a registered node type is given to build one node with (experimental). */
export interface NodeKindBuild {
  /** A built node by id, once pass 1 is over (in `later`). */
  node(id: string): FlowNode | undefined;
  /** Put a node under an id of its own (a port or a stop) so others can send loads to it. */
  set(id: string, node: FlowNode): void;
  /** Run after every node exists: connections to outputs. */
  later(fn: () => void): void;
}

/**
 * A scenario node type defined outside the core (experimental): its checks,
 * with JSON paths, and how to build it. Register one with `registerNodeKind`.
 */
export interface NodeKind {
  /** The `type` value in scenario JSON. */
  type: string;
  /** The types (its own, or those of its `ids`) that loads can be sent to. */
  targets?: string[];
  /** Ids the node adds besides its own, as [id, type]: ports or stops. */
  ids?(node: Record<string, unknown>): [string, string][];
  /** The counters and statistics it records, as "<id>.<name>", for the KPI check (`validateKpis`). */
  records?: { counters: string[]; stats: string[] };
  /** The part that can fail and has its own utilisation, and how many: ["crane", 1]. */
  parts?(node: Record<string, unknown>): [string, number];
  check(node: Record<string, unknown>, path: string, c: NodeKindCheck): void;
  build(sim: Simulation, node: Record<string, unknown>, b: NodeKindBuild): FlowNode;
}

const kinds = new Map<string, NodeKind>();

/** Add a scenario node type (experimental; `openflow3d/equipment-extra` uses it). A second one of the same type replaces the first. */
export function registerNodeKind(kind: NodeKind): void {
  kinds.set(kind.type, kind);
}

/** The registered node type for a `type` value, if any. */
export const nodeKind = (type: unknown): NodeKind | undefined => (typeof type === 'string' ? kinds.get(type) : undefined);

/** Every registered node type, in the order registered. */
export const nodeKinds = (): NodeKind[] => [...kinds.values()];
