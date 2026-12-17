import type { Crew } from '../core/equipment/crew.js';
import type { Fleet } from '../core/equipment/fleet.js';
import { assertKnownKeys } from '../core/keys.js';
import type { Vec3 } from '../core/math.js';
import type { Simulation } from '../core/simulation.js';

export interface RecordFloorOptions {
  /** Side of a square of floor, in metres. Default 1. */
  cell?: number;
}

/**
 * - `traffic`: how many times a person or a vehicle came into a square.
 * - `waiting`: seconds that vehicles stood there waiting for another one.
 */
export type FloorMeasure = 'traffic' | 'waiting';

/** One square of floor. */
export interface FloorCell {
  /** Its middle, and the height of the floor. */
  x: number;
  y: number;
  z: number;
  value: number;
}

interface Cell {
  x: number;
  y: number;
  z: number;
  traffic: number;
  waiting: number;
}

/** Seconds between looks. Nobody drives far in that, and the way between is filled in. */
const EVERY = 0.5;

/** Where people and vehicles went. */
export class FloorLog {
  readonly cell: number;
  /** Vehicles it watches: without any, nothing waits. */
  readonly vehicles: number;
  private readonly cells = new Map<string, Cell>();

  constructor(
    sim: Simulation,
    crews: readonly Crew[],
    fleets: readonly Fleet[],
    opts: RecordFloorOptions = {},
  ) {
    assertKnownKeys(opts, ['cell'], 'recordFloor');
    const size = (this.cell = opts.cell ?? 1);
    if (!(typeof size === 'number' && size >= 0.25 && size <= 20)) throw new RangeError(`recordFloor: cell must be from 0.25 to 20 metres, got ${String(size)}`);
    const movers: { pos: () => Vec3; last: Vec3; at: Cell | null; waits?: () => boolean }[] = [
      ...crews.flatMap((c) => c.members.map((m) => ({ pos: () => m.pos, last: { ...m.pos }, at: null }))),
      ...fleets.flatMap((f) =>
        f.vehicles.map((v) => ({
          pos: () => v.pos,
          last: { ...v.pos },
          at: null,
          waits: () => !v.down && (v as typeof v & { waitingSince: number | null }).waitingSince !== null && v.state !== 'idle' && v.state !== 'loading' && v.state !== 'unloading',
        })),
      ),
    ];
    this.vehicles = fleets.reduce((n, f) => n + f.vehicles.length, 0);
    let looked = sim.time;
    sim.add({
      step: () => {
        const gone = sim.time - looked;
        if (gone < EVERY - 1e-9) return;
        looked = sim.time;
        for (const m of movers) {
          const p = m.pos();
          const far = Math.hypot(p.x - m.last.x, p.z - m.last.z);
          if (far > 1e-9 || !m.at) {
            const n = Math.max(1, Math.ceil(far / (size / 2)));
            for (let i = 1; i <= n; i++) {
              const c = this.at(m.last.x + ((p.x - m.last.x) * i) / n, p.y, m.last.z + ((p.z - m.last.z) * i) / n);
              if (c === m.at) continue;
              // Where it stands at the start isn't a visit.
              if (m.at) c.traffic++;
              m.at = c;
            }
            m.last = { ...p };
          }
          if (m.waits?.()) m.at!.waiting += gone;
        }
      },
    });
  }

  private at(x: number, y: number, z: number): Cell {
    const s = this.cell;
    const i = Math.floor(x / s);
    const k = Math.floor(z / s);
    const key = `${i},${k},${Math.round(y * 2)}`;
    let c = this.cells.get(key);
    if (!c) this.cells.set(key, (c = { x: (i + 0.5) * s, y, z: (k + 0.5) * s, traffic: 0, waiting: 0 }));
    return c;
  }

  /** The squares where there was any, so far. */
  values(measure: FloorMeasure): FloorCell[] {
    return [...this.cells.values()].flatMap((c) => (c[measure] > 0 ? [{ x: c.x, y: c.y, z: c.z, value: c[measure] }] : []));
  }
}

/** Keep count, from now on, of where these people and vehicles go. It only watches: the run's results are the same with it. */
export function recordFloor(sim: Simulation, movers: { crews?: readonly Crew[]; fleets?: readonly Fleet[] }, opts: RecordFloorOptions = {}): FloorLog {
  return new FloorLog(sim, movers.crews ?? [], movers.fleets ?? [], opts);
}
