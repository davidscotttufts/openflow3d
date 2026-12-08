import type { Crew } from './equipment/crew.js';
import type { Fleet } from './equipment/fleet.js';
import type { Vec3 } from './math.js';
import type { Simulation } from './simulation.js';

export interface ProximityOptions {
  /** Prefix for the metrics. Default "safety". */
  id?: string;
  crews: Crew[];
  fleets: Fleet[];
  /** A person and a vehicle closer than this (centre to centre, metres) is a near miss. Default 1. */
  radius?: number;
  /** Width of the corridor around each fleet lane, metres; a person entering it is a lane entry. Default 1.2. */
  laneWidth?: number;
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
  /** True once they have moved apart again. */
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
  readonly events: NearMiss[] = [];
  private readonly open = new Map<string, NearMiss>();
  private readonly inLane = new Set<string>();
  private readonly lanes: { ax: number; az: number; bx: number; bz: number }[] = [];

  constructor(
    readonly sim: Simulation,
    private readonly opts: ProximityOptions,
  ) {
    this.id = opts.id ?? 'safety';
    this.radius = opts.radius ?? 1;
    this.laneWidth = opts.laneWidth ?? 1.2;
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

  step(): void {
    const sim = this.sim;
    const r = this.radius;
    const release = r * 1.25;
    const halfLane = this.laneWidth / 2;
    for (const crew of this.opts.crews) {
      for (const m of crew.members) {
        if (m.state === 'off' || m.state === 'break') continue;
        const person = `${crew.id}/${m.index}`;
        for (const fleet of this.opts.fleets) {
          for (const v of fleet.vehicles) {
            const key = `${person}|${fleet.id}/${v.index}`;
            const d = Math.hypot(v.pos.x - m.pos.x, v.pos.z - m.pos.z);
            const e = this.open.get(key);
            if (e) {
              if (d < e.distance) {
                e.distance = d;
                e.at = { ...m.pos };
              }
              if (d > release) {
                e.closed = true;
                this.open.delete(key);
                sim.metrics.stat(`${this.id}.closestApproach`).add(e.distance);
              }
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
