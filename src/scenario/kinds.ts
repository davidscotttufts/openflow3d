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
 * How a `WorkerTimeline` carries the moving parts of a registered node type
 * (a crane's carriage, robots, trains) from the worker to the nodes the main
 * thread draws (experimental). The worker writes `size` numbers per snapshot;
 * the main thread puts them, interpolated, on its own copy of the node, which
 * is never stepped.
 */
export interface NodeKindLive {
  /** Float64 words this node's state takes in a snapshot. */
  size: number;
  /** Worker side: write the node's state into `f` from `o` on. */
  write(node: FlowNode, f: Float64Array, o: number): void;
  /**
   * Main thread: make `node` show the state in snapshots. Returns how to put the state
   * at `alpha` (0 to 1) between snapshot `a` (null: `b` exactly) and snapshot `b`, both read from `o` on.
   */
  bind(node: FlowNode): (a: Float64Array | null, b: Float64Array, o: number, alpha: number) => void;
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
  /**
   * The node with every id it names (outputs, a return point) rewritten by `f`: the new id, or null to drop
   * the reference. Return the same object when nothing changes. The layout editor uses it to rename and remove.
   */
  refs?(node: Record<string, unknown>, f: (id: string) => string | null): Record<string, unknown>;
  /** The moving parts a `WorkerTimeline` carries for a node built from this type (null: none of this node's). */
  live?(node: FlowNode): NodeKindLive | null;
  check(node: Record<string, unknown>, path: string, c: NodeKindCheck): void;
  build(sim: Simulation, node: Record<string, unknown>, b: NodeKindBuild): FlowNode;
}

const kinds = new Map<string, NodeKind>();

/** Add a scenario node type (experimental; `openflow3d/equipment-extra` uses it). A second one of the same type replaces the first. */
export function registerNodeKind(kind: NodeKind): void {
  kinds.set(kind.type, kind);
}

const schemas = new Map<string, object>();

/**
 * Give the JSON Schema of a registered node type, so tools that describe the
 * format (the in-page assistant's `scenario_schema`) include it
 * (experimental). openflow3d/equipment-extra registers its own.
 */
export function registerNodeSchema(type: string, schema: object): void {
  schemas.set(type, schema);
}

/** The JSON Schemas registered with `registerNodeSchema`, in the order registered. */
export const registeredNodeSchemas = (): object[] => [...schemas.values()];

/** The registered node type for a `type` value, if any. */
export const nodeKind = (type: unknown): NodeKind | undefined => (typeof type === 'string' ? kinds.get(type) : undefined);

/** Every registered node type, in the order registered. */
export const nodeKinds = (): NodeKind[] => [...kinds.values()];

/** Types defined in openflow3d/equipment-extra, for a better message where it isn't loaded (internal). */
export const EXTRA_NODE_TYPES: readonly string[] = ['stacker', 'cubegrid', 'tugger'];

/** The openflow3d/equipment-extra node types a scenario uses, each once, in the order they first appear (internal). */
export function extraTypesIn(scenario: unknown): string[] {
  const nodes = (scenario as { nodes?: unknown } | null)?.nodes;
  if (!Array.isArray(nodes)) return [];
  return [...new Set(nodes.map((n) => (n as { type?: unknown } | null)?.type).filter((t): t is string => typeof t === 'string' && EXTRA_NODE_TYPES.includes(t)))];
}
