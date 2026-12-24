/**
 * A simulation's people and vehicles as tracks, in the same format as a real
 * location system's, so the analyses and the drawing read both and planned can
 * be set beside real.
 */
import { Crew } from '../core/equipment/crew.js';
import { Fleet } from '../core/equipment/fleet.js';
import { assertKnownKeys } from '../core/keys.js';
import type { Simulation } from '../core/simulation.js';
import type { TracksRecording, TrackPoint } from './recording.js';
import type { TagInfo, TagMap } from './tags.js';

export interface SimTracksOptions {
  /** Seconds between samples. Default 1. */
  every?: number;
  /** Only these crews and fleets (ids). Default all. */
  only?: readonly string[];
}

/** Records a simulation's people (`<crew>/person/<n>`) and vehicles (`<fleet>/vehicle/<n>`) as it runs; read it with `recording()`. Only reads, so the run is the same with or without it. */
export class SimTracksRecorder {
  private readonly points = new Map<string, TrackPoint[]>();
  private readonly who: { tag: string; info: TagInfo; pos: () => { x: number; z: number } }[] = [];
  private next: number;
  private readonly every: number;

  constructor(
    private readonly sim: Simulation,
    opts: SimTracksOptions = {},
  ) {
    assertKnownKeys(opts, ['every', 'only'], 'recordSimTracks');
    this.every = opts.every ?? 1;
    if (!(typeof this.every === 'number' && this.every > 0 && Number.isFinite(this.every))) throw new RangeError('recordSimTracks: every must be a number of seconds above 0');
    const seen = new Set<unknown>();
    for (const n of [...sim.nodes, ...sim.busySources]) {
      if (seen.has(n)) continue;
      seen.add(n);
      if (opts.only && !opts.only.includes((n as { id: string }).id)) continue;
      if (n instanceof Crew) for (const m of n.members) this.who.push({ tag: `${n.id}/person/${m.index}`, info: { kind: 'person', team: n.id }, pos: () => m.pos });
      else if (n instanceof Fleet) for (const v of n.vehicles) this.who.push({ tag: `${n.id}/vehicle/${v.index}`, info: { kind: 'vehicle', team: n.id }, pos: () => v.pos });
    }
    if (opts.only) for (const id of opts.only) if (!this.who.some((w) => w.info.team === id)) throw new Error(`recordSimTracks: "${id}" is not a crew or fleet of the simulation`);
    for (const w of this.who) this.points.set(w.tag, []);
    this.next = sim.time;
    sim.add(this);
  }

  /** Called by the simulation every step. */
  step(): void {
    const t = this.sim.time;
    if (t < this.next - 1e-9) return;
    for (const w of this.who) {
      const p = w.pos();
      this.points.get(w.tag)!.push([Math.round(t * 1e6) / 1e6, p.x, p.z]);
    }
    this.next += this.every * Math.max(1, Math.floor((t - this.next) / this.every + 1e-9) + 1);
  }

  /** What was recorded so far. */
  recording(name?: string): TracksRecording {
    const tagMap: TagMap = { tagMap: 1, tags: Object.fromEntries(this.who.map((w) => [w.tag, w.info])) };
    return { tracks: 1, ...(name && { name }), source: 'simulation', tagMap, points: Object.fromEntries([...this.points].map(([k, l]) => [k, l.map((p) => [...p] as TrackPoint)])) };
  }
}

/** Start recording a simulation's people and vehicles (create it before running). */
export function recordSimTracks(sim: Simulation, opts: SimTracksOptions = {}): SimTracksRecorder {
  return new SimTracksRecorder(sim, opts);
}
