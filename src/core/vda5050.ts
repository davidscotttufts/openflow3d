import { assertKnownKeys } from './keys.js';
import type { VehicleReport } from './live.js';

/**
 * The parts of a VDA 5050 (v2) `state` message that a view needs. Field names
 * follow the standard; everything else in the message is kept in `info`.
 */
export interface Vda5050State {
  headerId?: number;
  timestamp?: string;
  version?: string;
  manufacturer?: string;
  serialNumber?: string;
  orderId?: string;
  lastNodeId?: string;
  driving?: boolean;
  paused?: boolean;
  operatingMode?: string;
  agvPosition?: { x: number; y: number; theta: number; mapId?: string; positionInitialized?: boolean };
  loads?: unknown[];
  batteryState?: { batteryCharge?: number; charging?: boolean };
  errors?: { errorType?: string; errorLevel?: 'WARNING' | 'FATAL'; errorDescription?: string }[];
}

export interface Vda5050Options {
  /** Only accept positions on this map (a message without a mapId is rejected too). Default: any map. */
  mapId?: string;
  /** Map frame to world: offset (metres) and rotation (degrees) of the map origin. Default none. */
  origin?: { x?: number; y?: number; rotation?: number };
  /** Treat WARNING errors as faults too. Default false (FATAL only). */
  warnings?: boolean;
}

/** The VDA 5050 MQTT topic for vehicle state: `<interface>/<version>/<manufacturer>/<serialNumber>/state`. */
export function vda5050Topic(opts: { interfaceName?: string; majorVersion?: string; manufacturer?: string; serialNumber?: string; topic?: string } = {}): string {
  if (!opts || typeof opts !== 'object') throw new Error('vda5050Topic: options must be an object { interfaceName, majorVersion, manufacturer, serialNumber, topic }');
  // A misspelt key ("serial") would otherwise subscribe to every vehicle.
  assertKnownKeys(opts, ['interfaceName', 'majorVersion', 'manufacturer', 'serialNumber', 'topic'], 'vda5050Topic');
  const parts = { interfaceName: opts.interfaceName ?? 'uagv', majorVersion: opts.majorVersion ?? 'v2', manufacturer: opts.manufacturer ?? '+', serialNumber: opts.serialNumber ?? '+', topic: opts.topic ?? 'state' };
  for (const [name, v] of Object.entries(parts)) {
    // A whole-level wildcard is fine for subscribing ('+' anywhere, '#' as the last level).
    if (v === '+' || (v === '#' && name === 'topic')) continue;
    if (typeof v !== 'string' || !v || /[/+#\u0000]/.test(v)) throw new Error(`vda5050Topic: ${name} ${JSON.stringify(v)} must be a non-empty topic level without "/", "+" or "#" (use exactly "+" for any)`);
  }
  return [parts.interfaceName, parts.majorVersion, parts.manufacturer, parts.serialNumber, parts.topic].join('/');
}

/**
 * Turn a VDA 5050 `state` message into a vehicle report for a `LiveFleet`, or
 * null if it has no usable position (none, not finite, not initialised, or
 * not on `opts.mapId`). `headerId` becomes the report's `seq`, so a LiveFleet
 * drops messages that arrive out of order.
 * The map frame is right-handed with theta counter-clockwise; drawing y
 * becomes world −z, as everywhere in openflow3d.
 */
export function vda5050Report(msg: Vda5050State, opts: Vda5050Options = {}): VehicleReport | null {
  if (!msg || typeof msg !== 'object') throw new Error(`vda5050Report: expected a VDA 5050 state message (an object), got ${msg === null ? 'null' : typeof msg}`);
  if (!opts || typeof opts !== 'object') throw new Error('vda5050Report: options must be an object { mapId, origin, warnings }');
  // A misspelt option ("mapid") must not silently turn the map filter off.
  assertKnownKeys(opts, ['mapId', 'origin', 'warnings'], 'vda5050Report');
  if (opts.warnings !== undefined && typeof opts.warnings !== 'boolean') throw new Error(`vda5050Report: warnings must be true or false, got ${String(opts.warnings)}`);
  if (opts.mapId !== undefined && (typeof opts.mapId !== 'string' || !opts.mapId)) throw new Error(`vda5050Report: mapId must be a string, and not empty: got ${JSON.stringify(opts.mapId) ?? typeof opts.mapId}`);
  if (opts.origin !== undefined) {
    if (!opts.origin || typeof opts.origin !== 'object') throw new Error('vda5050Report: origin must be an object { x, y, rotation }');
    assertKnownKeys(opts.origin, ['x', 'y', 'rotation'], 'vda5050Report: origin', 'key');
    for (const k of ['x', 'y', 'rotation'] as const)
      if (opts.origin[k] !== undefined && !(typeof opts.origin[k] === 'number' && Number.isFinite(opts.origin[k]))) throw new Error(`vda5050Report: origin.${k} must be a finite number, got ${String(opts.origin[k])}`);
  }
  const p = msg.agvPosition;
  if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return null;
  if (p.theta !== undefined && !Number.isFinite(p.theta)) return null;
  if (p.positionInitialized === false) return null;
  if (opts.mapId && p.mapId !== opts.mapId) return null;
  const rot = ((opts.origin?.rotation ?? 0) * Math.PI) / 180;
  const c = Math.cos(rot);
  const s = Math.sin(rot);
  const mx = (opts.origin?.x ?? 0) + p.x * c - p.y * s;
  const my = (opts.origin?.y ?? 0) + p.x * s + p.y * c;
  // Malformed optional parts (errors or loads that are not lists, a battery that is not a number) are ignored, not thrown.
  const errors = Array.isArray(msg.errors) ? msg.errors.filter((e) => !!e && typeof e === 'object') : [];
  const fault = errors.find((e) => e.errorLevel === 'FATAL' || (opts.warnings && e.errorLevel === 'WARNING'));
  // The serial number tells vehicles apart (VDA 5050 requires it): without one,
  // every such vehicle would share one id, so the message is not usable.
  if (typeof msg.serialNumber !== 'string' || !msg.serialNumber) return null;
  const id = typeof msg.manufacturer === 'string' && msg.manufacturer ? `${msg.manufacturer}/${msg.serialNumber}` : msg.serialNumber;
  const charge = msg.batteryState?.batteryCharge;
  return {
    id,
    x: mx,
    z: -my,
    yaw: -((p.theta ?? 0) + rot),
    driving: msg.driving === true,
    loaded: Array.isArray(msg.loads) && msg.loads.length > 0,
    error: fault ? String(fault.errorDescription ?? fault.errorType ?? fault.errorLevel ?? 'error') : null,
    battery: typeof charge === 'number' && charge >= 0 && charge <= 100 ? charge : null,
    ...(Number.isFinite(msg.headerId) ? { seq: msg.headerId } : {}),
    info: { orderId: msg.orderId, lastNodeId: msg.lastNodeId, operatingMode: msg.operatingMode, paused: msg.paused, mapId: p.mapId, charging: msg.batteryState?.charging },
  };
}
