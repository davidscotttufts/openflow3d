import { assertKnownKeys } from './keys.js';
import type { FlowNode, Load, LoadSize } from './load.js';
import type { Pose, Vec3 } from './math.js';
import type { Simulation } from './simulation.js';

/** One reported vehicle state, in world coordinates (metres; yaw in radians from +x toward +z). */
export interface VehicleReport {
  id: string;
  x: number;
  z: number;
  yaw: number;
  /** Height of the floor it is on. Default 0. */
  y?: number;
  driving?: boolean;
  loaded?: boolean;
  /** A fault to show, or null. */
  error?: string | null;
  /** Battery charge 0–100, if known. */
  battery?: number | null;
  /** Free text for an inspector: the order, the mode, … */
  info?: Record<string, unknown>;
  /**
   * Message sequence number per vehicle (VDA 5050 `headerId`). A report whose
   * number is not above the last one heard is out of order and dropped; a fall
   * of more than 1000 is taken as a restart of the vehicle's counter.
   */
  seq?: number;
}

/** A vehicle as the view shows it. */
export interface LiveVehicle {
  id: string;
  /** Shown position: eases toward the last report, so motion stays smooth between messages. */
  pos: Vec3;
  yaw: number;
  driving: boolean;
  loaded: boolean;
  error: string | null;
  battery: number | null;
  info: Record<string, unknown>;
  /** Simulation time of the last report. */
  seen: number;
  /** True when nothing has been heard for longer than `staleAfter`. */
  stale: boolean;
}

export interface LiveFleetOptions {
  id: string;
  /** 'amr' (default), 'agv' or 'forklift': how vehicles are drawn. */
  kind?: 'amr' | 'agv' | 'forklift';
  /** Most vehicles drawn at once. Default 64. */
  max?: number;
  /** Seconds without a report before a vehicle is shown as stale. Default 10. */
  staleAfter?: number;
  /** Seconds without a report before a vehicle is removed. Default 120. */
  dropAfter?: number;
  /** How quickly shown positions catch up with reports, per second. Default 6. */
  smoothing?: number;
}

/**
 * Vehicles driven by live data rather than simulated: positions come from
 * reports (`report()`), for example VDA 5050 state messages over MQTT, and are
 * eased between messages. Add it to a simulation like any equipment and a
 * FlowView draws it; mix it with simulated equipment to show a live fleet in a
 * modelled building, or compare a plan with what is happening.
 *
 * Counters: `<id>.reports`, `<id>.errors` (reports with a fault),
 * `<id>.outOfOrder` (dropped: sequence number not above the last),
 * `<id>.invalid` (dropped: not an object, no id, position or yaw not finite, `driving` or
 * `loaded` not true/false, `info` not an object, `error` not a string or null, or
 * `seq` not a finite number) and `<id>.dropped`
 * (dropped: a new vehicle over `max`).
 */
export class LiveFleet implements FlowNode {
  readonly id: string;
  readonly kind: 'amr' | 'agv' | 'forklift';
  readonly max: number;
  private readonly map = new Map<string, LiveVehicle & { target: { x: number; y: number; z: number; yaw: number }; seq?: number }>();
  private readonly staleAfter: number;
  private readonly dropAfter: number;
  private readonly smoothing: number;

  constructor(
    readonly sim: Simulation,
    opts: LiveFleetOptions,
  ) {
    if (!opts || typeof opts !== 'object') throw new Error('LiveFleet: options must be an object { id, kind, max, staleAfter, dropAfter, smoothing }');
    if (typeof opts.id !== 'string' || !opts.id) throw new Error(`LiveFleet: id must be a non-empty string, got ${JSON.stringify(opts.id)}`);
    const where = `LiveFleet "${opts.id}"`;
    // A misspelt option (stalAfter) would otherwise be ignored and its default used.
    assertKnownKeys(opts, ['id', 'kind', 'max', 'staleAfter', 'dropAfter', 'smoothing'], where);
    if (opts.kind !== undefined && !['amr', 'agv', 'forklift'].includes(opts.kind)) throw new Error(`${where}: kind must be "amr", "agv" or "forklift", got ${JSON.stringify(opts.kind)}`);
    const num = (name: 'max' | 'staleAfter' | 'dropAfter' | 'smoothing', dflt: number, int = false): number => {
      const v = opts[name] ?? dflt;
      if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0 || (int && !Number.isInteger(v)))
        throw new Error(`${where}: ${name} must be ${int ? 'a whole number' : 'a number'} greater than 0, got ${String(opts[name])}`);
      return v;
    };
    this.id = opts.id;
    this.kind = opts.kind ?? 'amr';
    this.max = num('max', 64, true);
    this.staleAfter = num('staleAfter', 10);
    this.dropAfter = num('dropAfter', 120);
    this.smoothing = num('smoothing', 6);
    sim.add(this);
  }

  /** The vehicles heard from, in the order first heard. */
  get vehicles(): readonly LiveVehicle[] {
    return [...this.map.values()];
  }

  /** Apply a report. A vehicle seen for the first time appears at its reported position. */
  report(r: VehicleReport): void {
    const now = this.sim.time;
    // Bad input (not an object, no id) is dropped and counted, never thrown.
    if (!r || typeof r !== 'object' || (typeof r.id !== 'string' && typeof r.id !== 'number') || r.id === '') {
      this.sim.metrics.inc(`${this.id}.invalid`);
      return;
    }
    const target = { x: r.x, y: r.y ?? 0, z: r.z, yaw: r.yaw };
    // Flags that are not true/false and info that is not an object are bad input too: "no" must not show as driving.
    const notBool = (b: unknown) => b !== undefined && typeof b !== 'boolean';
    // So are an error that is not text or null, and a sequence number that is not a finite number ("2" would compare as text).
    if (
      ![target.x, target.y, target.z, target.yaw].every(Number.isFinite) ||
      notBool(r.driving) ||
      notBool(r.loaded) ||
      (r.info !== undefined && (!r.info || typeof r.info !== 'object' || Array.isArray(r.info))) ||
      (r.error != null && typeof r.error !== 'string') ||
      (r.seq !== undefined && !(typeof r.seq === 'number' && Number.isFinite(r.seq)))
    ) {
      this.sim.metrics.inc(`${this.id}.invalid`);
      return;
    }
    // A number id is the same vehicle as its string (1 and "1"), and shows as a string.
    const id = String(r.id);
    let v = this.map.get(id);
    if (v && r.seq !== undefined && v.seq !== undefined && r.seq <= v.seq && v.seq - r.seq <= 1000) {
      this.sim.metrics.inc(`${this.id}.outOfOrder`);
      return;
    }
    if (!v) {
      if (this.map.size >= this.max) {
        this.sim.metrics.inc(`${this.id}.dropped`);
        return;
      }
      v = { id, pos: { x: r.x, y: target.y, z: r.z }, yaw: r.yaw, driving: false, loaded: false, error: null, battery: null, info: {}, seen: now, stale: false, target };
      this.map.set(id, v);
    }
    v.target = target;
    if (r.seq !== undefined) v.seq = r.seq;
    v.seen = now;
    v.stale = false;
    if (r.driving !== undefined) v.driving = r.driving;
    if (r.loaded !== undefined) v.loaded = r.loaded;
    if (r.error !== undefined) v.error = r.error;
    // A charge outside 0–100 (or not a number) is not shown: unknown, not 900%.
    if (r.battery !== undefined) v.battery = typeof r.battery === 'number' && r.battery >= 0 && r.battery <= 100 ? r.battery : null;
    if (r.info) v.info = r.info;
    this.sim.metrics.inc(`${this.id}.reports`);
    if (v.error) this.sim.metrics.inc(`${this.id}.errors`);
  }

  step(): void {
    const now = this.sim.time;
    const k = 1 - Math.exp(-this.smoothing * this.sim.dt);
    for (const [id, v] of this.map) {
      const age = now - v.seen;
      if (age > this.dropAfter) {
        this.map.delete(id);
        continue;
      }
      v.stale = age > this.staleAfter;
      const t = v.target;
      // A jump of more than 5 m is a relocation, not motion: go there at once.
      if (Math.hypot(t.x - v.pos.x, t.z - v.pos.z) > 5) {
        v.pos.x = t.x;
        v.pos.z = t.z;
        v.yaw = t.yaw;
      } else {
        v.pos.x += (t.x - v.pos.x) * k;
        v.pos.z += (t.z - v.pos.z) * k;
        let d = t.yaw - v.yaw;
        d = Math.atan2(Math.sin(d), Math.cos(d));
        v.yaw += d * k;
      }
      v.pos.y = t.y;
    }
  }

  canAccept(_load: LoadSize): boolean {
    return false;
  }

  accept(_load: Load): void {
    throw new Error(`LiveFleet "${this.id}" does not take loads`);
  }

  poseOf(_load: Load, out: Pose): Pose {
    return out;
  }
}
