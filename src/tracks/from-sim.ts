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
    this.who.push(...simTags(sim, opts.only));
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

type SimTag = { tag: string; info: TagInfo; pos: () => { x: number; z: number } };

/** Each crew's people (`<crew>/person/<n>`) and fleet's vehicles (`<fleet>/vehicle/<n>`), with where each is (read when called). */
function simTags(sim: Simulation, only?: readonly string[]): SimTag[] {
  const out: SimTag[] = [];
  const seen = new Set<unknown>();
  for (const n of [...sim.nodes, ...sim.busySources]) {
    if (seen.has(n)) continue;
    seen.add(n);
    if (only && !only.includes((n as { id: string }).id)) continue;
    if (n instanceof Crew) for (const m of n.members) out.push({ tag: `${n.id}/person/${m.index}`, info: { kind: 'person', team: n.id }, pos: () => m.pos });
    else if (n instanceof Fleet) for (const v of n.vehicles) out.push({ tag: `${n.id}/vehicle/${v.index}`, info: { kind: 'vehicle', team: n.id }, pos: () => v.pos });
  }
  return out;
}

/** Where one person or vehicle of a simulation is now (`simPositions`). */
export interface SimPosition {
  /** As `recordSimTracks` names it: `<crew>/person/<n>` or `<fleet>/vehicle/<n>`. */
  tag: string;
  kind: 'person' | 'vehicle';
  /** The crew's or fleet's id. */
  team: string;
  x: number;
  z: number;
}

/**
 * Where each person and vehicle of a simulation is now, with the tags
 * `recordSimTracks` gives them, without recording anything (for counting who is
 * in an area, say). `only`: these crews and fleets (ids). Only reads.
 */
export function simPositions(sim: Simulation, opts: { only?: readonly string[] } = {}): SimPosition[] {
  assertKnownKeys(opts, ['only'], 'simPositions');
  const tags = simTags(sim, opts.only);
  if (opts.only) for (const id of opts.only) if (!tags.some((w) => w.info.team === id)) throw new Error(`simPositions: "${id}" is not a crew or fleet of the simulation`);
  return tags.map((w) => {
    const p = w.pos();
    return { tag: w.tag, kind: w.info.kind as 'person' | 'vehicle', team: w.info.team!, x: p.x, z: p.z };
  });
}

/** Start recording a simulation's people and vehicles (create it before running). */
export function recordSimTracks(sim: Simulation, opts: SimTracksOptions = {}): SimTracksRecorder {
  return new SimTracksRecorder(sim, opts);
}
