// VDA 5050 messages that openflow3d/fleet-control writes (order, instantActions)
// and the parts of the vehicle's messages it reads (state, connection).
//
// Written from the structure of the public VDA 5050 standard, version 2.0
// (JSON over MQTT). Only the fields listed here are used; it is a subset, and
// schema/vda5050-order-subset.json describes the same subset. Nothing here
// opens a connection or imports a Node module.

/** The VDA 5050 version these messages follow (the `version` field of each header). */
export const VDA5050_VERSION = '2.0.0';

/** The header every VDA 5050 message carries. */
export interface Vda5050Header {
  /** Counts up by one per message, per topic and vehicle. */
  headerId: number;
  /** ISO 8601, UTC, e.g. "2026-12-21T10:00:00.000Z". */
  timestamp: string;
  version: string;
  manufacturer: string;
  serialNumber: string;
}

/** A position on the vehicle's map, metres and radians (theta counter-clockwise). */
export interface Vda5050NodePosition {
  x: number;
  y: number;
  theta?: number;
  /** How far the vehicle may be from the node and still count as there, metres. */
  allowedDeviationXY?: number;
  mapId: string;
}

export interface Vda5050ActionParameter {
  key: string;
  value: string | number | boolean;
}

/** An action at a node, on an edge or instant. */
export interface Vda5050Action {
  /** For example "pick", "drop", "cancelOrder", "startPause", "stopPause". */
  actionType: string;
  /** Unique within the order (or among instant actions). */
  actionId: string;
  /** NONE: may run while driving; SOFT: no driving; HARD: nothing else at the same time. */
  blockingType: 'NONE' | 'SOFT' | 'HARD';
  actionParameters?: Vda5050ActionParameter[];
}

export interface Vda5050Node {
  nodeId: string;
  /** Even numbers: 0, 2, 4, … in order (edges take the odd numbers between). */
  sequenceId: number;
  /** True: part of the base (the vehicle may drive there). False: horizon (planned, not yet allowed). */
  released: boolean;
  nodePosition?: Vda5050NodePosition;
  actions: Vda5050Action[];
}

export interface Vda5050Edge {
  edgeId: string;
  /** Odd numbers: the edge between nodes 2k and 2k+2 is 2k+1. */
  sequenceId: number;
  released: boolean;
  startNodeId: string;
  endNodeId: string;
  /** Top speed on this edge, m/s. */
  maxSpeed?: number;
  actions: Vda5050Action[];
}

/** The `order` topic: where to drive and what to do. */
export interface Vda5050Order extends Vda5050Header {
  orderId: string;
  /** 0 for a new order; each update of the same order counts up. */
  orderUpdateId: number;
  nodes: Vda5050Node[];
  edges: Vda5050Edge[];
}

/** The `instantActions` topic (VDA 5050 2.0 names the list `actions`). */
export interface Vda5050InstantActions extends Vda5050Header {
  actions: Vda5050Action[];
}

/** The instant actions fleet-control sends. */
export type FleetInstantAction = 'cancelOrder' | 'startPause' | 'stopPause';

/** The parts of a vehicle's `state` message fleet-control reads. */
export interface Vda5050VehicleState {
  headerId?: number;
  timestamp?: string;
  version?: string;
  manufacturer?: string;
  serialNumber?: string;
  orderId?: string;
  orderUpdateId?: number;
  lastNodeId?: string;
  lastNodeSequenceId?: number;
  /** Nodes of the order still to be reached (released or not). */
  nodeStates?: { nodeId: string; sequenceId: number; released: boolean; nodePosition?: Vda5050NodePosition }[];
  edgeStates?: { edgeId: string; sequenceId: number; released: boolean }[];
  driving?: boolean;
  paused?: boolean;
  /** AUTOMATIC, SEMIAUTOMATIC, MANUAL, SERVICE or TEACHIN. */
  operatingMode?: string;
  agvPosition?: { x: number; y: number; theta: number; mapId: string; positionInitialized: boolean };
  velocity?: { vx?: number; vy?: number; omega?: number };
  loads?: { loadId?: string; loadType?: string }[];
  actionStates?: { actionId: string; actionType?: string; actionStatus: 'WAITING' | 'INITIALIZING' | 'RUNNING' | 'PAUSED' | 'FINISHED' | 'FAILED' }[];
  batteryState?: { batteryCharge: number; charging: boolean };
  errors?: { errorType: string; errorLevel: 'WARNING' | 'FATAL'; errorDescription?: string }[];
  safetyState?: { eStop: 'AUTOACK' | 'MANUAL' | 'REMOTE' | 'NONE'; fieldViolation: boolean };
}

/** The `connection` topic (sent by the vehicle, and by the broker as its last will). */
export interface Vda5050Connection {
  headerId?: number;
  timestamp?: string;
  manufacturer?: string;
  serialNumber?: string;
  connectionState: 'ONLINE' | 'OFFLINE' | 'CONNECTIONBROKEN';
}

/** Where a VDA 5050 topic is: `<interfaceName>/<majorVersion>/<manufacturer>/<serialNumber>/<topic>`. */
export interface Vda5050TopicParts {
  interfaceName: string;
  majorVersion: string;
  manufacturer: string;
  serialNumber: string;
  topic: string;
}

const LEVEL = /^[^/+#\u0000]+$/;

/** A VDA 5050 topic. Every level must be set and must not hold "/", "+" or "#" (no wildcards: this is for publishing). */
export function vda5050ControlTopic(p: Vda5050TopicParts): string {
  for (const k of ['interfaceName', 'majorVersion', 'manufacturer', 'serialNumber', 'topic'] as const) {
    const v = p[k];
    if (typeof v !== 'string' || !LEVEL.test(v)) throw new Error(`vda5050ControlTopic: ${k} ${JSON.stringify(v)} must be a non-empty topic level without "/", "+" or "#"`);
  }
  return [p.interfaceName, p.majorVersion, p.manufacturer, p.serialNumber, p.topic].join('/');
}

/** Split a VDA 5050 topic into its five levels, or null if it has another shape. */
export function parseVda5050Topic(topic: string): Vda5050TopicParts | null {
  if (typeof topic !== 'string') return null;
  const parts = topic.split('/');
  if (parts.length !== 5 || parts.some((p) => !p)) return null;
  const [interfaceName, majorVersion, manufacturer, serialNumber, t] = parts as [string, string, string, string, string];
  return { interfaceName, majorVersion, manufacturer, serialNumber, topic: t };
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isStr = (v: unknown, max = 256): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;

function actionProblems(a: unknown, where: string, out: string[]): void {
  if (!isObj(a)) {
    out.push(`${where} must be an object { actionType, actionId, blockingType }`);
    return;
  }
  if (!isStr(a.actionType, 64)) out.push(`${where}.actionType must be a non-empty string`);
  if (!isStr(a.actionId, 256)) out.push(`${where}.actionId must be a non-empty string`);
  if (!['NONE', 'SOFT', 'HARD'].includes(a.blockingType as string)) out.push(`${where}.blockingType must be "NONE", "SOFT" or "HARD", got ${JSON.stringify(a.blockingType)}`);
  if (a.actionParameters !== undefined) {
    if (!Array.isArray(a.actionParameters)) out.push(`${where}.actionParameters must be a list of { key, value }`);
    else
      a.actionParameters.forEach((p, i) => {
        if (!isObj(p) || !isStr(p.key, 64) || !['string', 'number', 'boolean'].includes(typeof p.value)) out.push(`${where}.actionParameters[${i}] must be { key: text, value: text, number or true/false }`);
      });
  }
}

/**
 * Problems with the body of an order (nodes and edges), as sentences; empty if
 * it is well formed. Checks what VDA 5050 asks of an order's shape: at least
 * one node; node sequence ids even and edge ids odd, counting up by one along
 * the path; one edge between each pair of nodes, joining them; the first node
 * released; released nodes and edges first, then the horizon (never a released
 * one after one that is not); an edge released only with its end node.
 */
export function orderBodyProblems(nodes: unknown, edges: unknown): string[] {
  const out: string[] = [];
  if (!Array.isArray(nodes) || nodes.length === 0) return ['nodes must be a non-empty list'];
  if (!Array.isArray(edges)) return ['edges must be a list'];
  if (edges.length !== nodes.length - 1) out.push(`an order with ${nodes.length} nodes needs ${nodes.length - 1} edges, got ${edges.length}`);
  let first: number | null = null;
  nodes.forEach((n, i) => {
    const w = `nodes[${i}]`;
    if (!isObj(n)) {
      out.push(`${w} must be an object { nodeId, sequenceId, released, actions }`);
      return;
    }
    if (!isStr(n.nodeId)) out.push(`${w}.nodeId must be a non-empty string`);
    if (!Number.isInteger(n.sequenceId) || (n.sequenceId as number) < 0 || (n.sequenceId as number) % 2 !== 0) out.push(`${w}.sequenceId must be an even whole number ≥ 0, got ${JSON.stringify(n.sequenceId)}`);
    else if (first === null) first = n.sequenceId as number;
    else if (n.sequenceId !== first + 2 * i) out.push(`${w}.sequenceId must be ${first + 2 * i} (nodes count up by 2), got ${n.sequenceId}`);
    if (typeof n.released !== 'boolean') out.push(`${w}.released must be true or false`);
    if (n.nodePosition !== undefined) {
      const p = n.nodePosition;
      if (!isObj(p) || !isNum(p.x) || !isNum(p.y) || !isStr(p.mapId)) out.push(`${w}.nodePosition must be { x, y, mapId } with finite numbers`);
      else if ((p.theta !== undefined && !isNum(p.theta)) || (p.allowedDeviationXY !== undefined && !(isNum(p.allowedDeviationXY) && p.allowedDeviationXY >= 0)))
        out.push(`${w}.nodePosition.theta and allowedDeviationXY must be finite numbers (the deviation ≥ 0)`);
    }
    if (!Array.isArray(n.actions)) out.push(`${w}.actions must be a list (empty for none)`);
    else n.actions.forEach((a, j) => actionProblems(a, `${w}.actions[${j}]`, out));
  });
  edges.forEach((e, i) => {
    const w = `edges[${i}]`;
    if (!isObj(e)) {
      out.push(`${w} must be an object { edgeId, sequenceId, released, startNodeId, endNodeId, actions }`);
      return;
    }
    const a = nodes[i] as Record<string, unknown> | undefined;
    const b = nodes[i + 1] as Record<string, unknown> | undefined;
    if (!isStr(e.edgeId)) out.push(`${w}.edgeId must be a non-empty string`);
    if (first !== null && e.sequenceId !== first + 2 * i + 1) out.push(`${w}.sequenceId must be ${first + 2 * i + 1} (between its two nodes), got ${JSON.stringify(e.sequenceId)}`);
    if (typeof e.released !== 'boolean') out.push(`${w}.released must be true or false`);
    if (isObj(a) && e.startNodeId !== a.nodeId) out.push(`${w}.startNodeId must be ${JSON.stringify(a.nodeId)} (the node before it), got ${JSON.stringify(e.startNodeId)}`);
    if (isObj(b) && e.endNodeId !== b.nodeId) out.push(`${w}.endNodeId must be ${JSON.stringify(b.nodeId)} (the node after it), got ${JSON.stringify(e.endNodeId)}`);
    if (isObj(b) && typeof e.released === 'boolean' && e.released !== b.released) out.push(`${w}.released must match its end node (${String(b.released)})`);
    if (e.maxSpeed !== undefined && !(isNum(e.maxSpeed) && e.maxSpeed > 0)) out.push(`${w}.maxSpeed must be a number > 0 (m/s)`);
    if (!Array.isArray(e.actions)) out.push(`${w}.actions must be a list (empty for none)`);
    else e.actions.forEach((x, j) => actionProblems(x, `${w}.actions[${j}]`, out));
  });
  const r = nodes.map((n) => (isObj(n) ? n.released : undefined));
  if (r[0] !== true) out.push('nodes[0] must be released (the vehicle starts from it)');
  const firstHorizon = r.indexOf(false);
  if (firstHorizon >= 0 && r.slice(firstHorizon).some((x) => x === true)) out.push(`nodes[${r.lastIndexOf(true)}] is released after a node that is not: released nodes come first, then the horizon`);
  return out;
}

/** Number of released (base) nodes in an order. */
export const releasedCount = (o: { nodes: readonly { released: boolean }[] }): number => o.nodes.filter((n) => n.released).length;
