import type { Crew } from './equipment/crew.js';
import type { Fleet } from './equipment/fleet.js';
import type { Vec3 } from './math.js';
import type { Simulation } from './simulation.js';
import { warnUnknownKeys } from './equipment/check.js';

export interface ProximityOptions {
  /** Prefix for the metrics. Default "safety". */
  id?: string;
  crews: Crew[];
  fleets: Fleet[];
  /** A person and a vehicle closer than this (centre to centre, metres) is a near miss. Default 1. */
  radius?: number;
  /** Width of the corridor around each fleet lane, metres; a person entering it is a lane entry. Default 1.2. */
  laneWidth?: number;
  /**
   * Largest height difference (metres) at which a person and a vehicle count
   * as close, e.g. 1.5 so a person on a mezzanine and a forklift below aren't
   * a near miss. Default Infinity (plan distance only).
   */
  dy?: number;
}

/** A person and a vehicle closer than the near-miss radius. */
export interface NearMiss {
  /** When they came within the radius. */
  t: number;
  /** Agent ids: `<crew>/<index>`, `<fleet>/<index>`. */
  person: string;
  vehicle: string;
  /** Closest distance (updated while they stay close). */
  distance: number;
  /** Where the person was at the closest point. */
  at: Vec3;
  /** True once they have moved apart again (or the person went on a break or off shift, or `flush` was called). */
  closed: boolean;
}

/**
 * Watches people and vehicles for near misses (closer than `radius`) and people
 * entering vehicle lanes. It only reads positions, so it never changes a run.
 *
 * Metrics: counters `<id>.nearMiss` and `<id>.laneEntries`, stat
 * `<id>.closestApproach` (one value per near miss, once they move apart).
 * Each near miss is also listed in `events`, for display.
 */
export class ProximityMonitor {
  readonly id: string;
  readonly radius: number;
  readonly laneWidth: number;
  /** Largest height difference counted (`ProximityOptions.dy`). */
  readonly dy: number;
  readonly events: NearMiss[] = [];
  private readonly open = new Map<string, NearMiss>();
  private readonly inLane = new Set<string>();
  private readonly lanes: { ax: number; az: number; bx: number; bz: number }[] = [];

  constructor(
    readonly sim: Simulation,
    private readonly opts: ProximityOptions,
  ) {
    if (!opts || typeof opts !== 'object') throw new TypeError(`ProximityMonitor: expected options { crews, fleets, ... }, got ${String(opts)}`);
    this.id = opts.id ?? 'safety';
    warnUnknownKeys((m) => sim.warn(m), `ProximityMonitor "${this.id}"`, opts, ['id', 'crews', 'fleets', 'radius', 'laneWidth', 'dy']);
    this.radius = opts.radius ?? 1;
    this.laneWidth = opts.laneWidth ?? 1.2;
    this.dy = opts.dy ?? Infinity;
    if (!(this.radius > 0 && Number.isFinite(this.radius))) throw new RangeError(`ProximityMonitor "${this.id}": radius must be a positive number of metres, got ${opts.radius}`);
    if (!(this.dy >= 0)) throw new RangeError(`ProximityMonitor "${this.id}": dy must be ≥ 0, got ${opts.dy}`);
    if (!(Number.isFinite(this.laneWidth) && this.laneWidth >= 0)) throw new RangeError(`ProximityMonitor "${this.id}": laneWidth must be a finite number of metres, 0 or more, got ${opts.laneWidth}`);
    for (const k of ['crews', 'fleets'] as const) if (!Array.isArray(opts[k])) throw new TypeError(`ProximityMonitor "${this.id}": ${k} must be a list (use [] for none), got ${String(opts[k])}`);
    for (const [k, keys] of [['crews', ['members']], ['fleets', ['lanes', 'vehicles']]] as const)
      (opts[k] as unknown[]).forEach((v, i) => {
        if (!keys.every((n) => Array.isArray((v as Record<string, unknown> | null)?.[n]))) throw new TypeError(`ProximityMonitor "${this.id}": ${k}[${i}] must be a ${k === 'crews' ? 'Crew' : 'Fleet'}, got ${v && typeof v === 'object' ? 'another object' : String(v)}`);
      });
    for (const f of opts.fleets)
      for (const [a, b] of f.lanes) {
        const p = f.waypoints[a]!;
        const q = f.waypoints[b]!;
        this.lanes.push({ ax: p.x, az: p.z, bx: q.x, bz: q.z });
      }
    sim.add(this);
  }

  /** Near misses so far. */
  get count(): number {
    return this.events.length;
  }

  /** Near misses still open (the two are still close). */
  get openCount(): number {
    return this.open.size;
  }

  private close(key: string, e: NearMiss): void {
    e.closed = true;
    this.open.delete(key);
    this.sim.metrics.stat(`${this.id}.closestApproach`).add(e.distance);
  }

  /**
   * Close every open near miss now (record its closest approach), e.g. at the
   * end of a run, so `<id>.closestApproach` counts all of them.
   */
  flush(): void {
    for (const [key, e] of [...this.open]) this.close(key, e);
  }

  step(): void {
    const r = this.radius;
    const release = r * 1.25;
    const halfLane = this.laneWidth / 2;
    const sim = this.sim;
    for (const crew of this.opts.crews) {
      for (const m of crew.members) {
        const person = `${crew.id}/${m.index}`;
        if (m.state === 'off' || m.state === 'break') {
          // Gone from the floor: whatever was open ends here.
          if (this.open.size) {
            const prefix = `${person}|`;
            for (const [key, e] of [...this.open]) if (key.startsWith(prefix)) this.close(key, e);
          }
          this.inLane.delete(person);
          continue;
        }
        for (const fleet of this.opts.fleets) {
          for (const v of fleet.vehicles) {
            const key = `${person}|${fleet.id}/${v.index}`;
            const far = Math.abs(v.pos.y - m.pos.y) > this.dy;
            const d = far ? Infinity : Math.hypot(v.pos.x - m.pos.x, v.pos.z - m.pos.z);
            const e = this.open.get(key);
            if (e) {
              if (d < e.distance) {
                e.distance = d;
                e.at = { ...m.pos };
              }
              if (d > release) this.close(key, e);
            } else if (d < r) {
              const ev: NearMiss = { t: sim.time, person, vehicle: `${fleet.id}/${v.index}`, distance: d, at: { ...m.pos }, closed: false };
              this.open.set(key, ev);
              this.events.push(ev);
              sim.metrics.mark(`${this.id}.nearMiss`, sim.time);
            }
          }
        }
        // Lane entries.
        let inside = false;
        for (const l of this.lanes) {
          if (segDist(m.pos.x, m.pos.z, l) < halfLane) {
            inside = true;
            break;
          }
        }
        if (inside && !this.inLane.has(person)) {
          this.inLane.add(person);
          sim.metrics.mark(`${this.id}.laneEntries`, sim.time);
        } else if (!inside) this.inLane.delete(person);
      }
    }
  }
}

function segDist(px: number, pz: number, l: { ax: number; az: number; bx: number; bz: number }): number {
  const dx = l.bx - l.ax;
  const dz = l.bz - l.az;
  const len2 = dx * dx + dz * dz;
  const u = len2 > 0 ? Math.max(0, Math.min(1, ((px - l.ax) * dx + (pz - l.az) * dz) / len2)) : 0;
  return Math.hypot(px - (l.ax + u * dx), pz - (l.az + u * dz));
}
