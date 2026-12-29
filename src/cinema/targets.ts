// Where named camera targets are: in a simulation now, or recorded over time.
// A live simulation only knows its present, so a follow shot that averages its
// target's recent past needs a recording: `recordTargets` runs the scenario
// once without drawing it and keeps each target's path, which can then be read
// at any time, forwards or back.
import { assembleScenario } from '../scenario/assemble.js';
import type { ScenarioSpec } from '../scenario/spec.js';
import { Simulation } from '../core/simulation.js';
import type { Shot, TargetPose, TargetResolver } from './camera.js';
import { wrapAngle } from './math.js';

/** Where `load:<id>`, `vehicle:<fleet>/<i>` or `node:<id>` is in a simulation now, or null. */
export function simTarget(sim: Simulation, name: string): TargetPose | null {
  const i = name.indexOf(':');
  if (i < 0) return null;
  const kind = name.slice(0, i);
  const id = name.slice(i + 1);
  if (kind === 'load') {
    const l = sim.getLoad(Number(id));
    const p = l && sim.poseOf(l);
    return p ? { x: p.x, y: p.y, z: p.z, yaw: p.yaw } : null;
  }
  if (kind !== 'vehicle' && kind !== 'node') return null;
  const slash = kind === 'vehicle' ? id.lastIndexOf('/') : -1;
  const nodeId = slash < 0 ? id : id.slice(0, slash);
  const node = [...sim.nodes].find((n) => n.id === nodeId) as unknown as
    | { vehicles?: { pos: { x: number; y: number; z: number }; yaw: number }[]; frame?: { origin: { x: number; y: number; z: number }; yaw: number }; path?: { pointAt(s: number): { x: number; y: number; z: number }; length: number } }
    | undefined;
  if (!node) return null;
  if (kind === 'vehicle') {
    const v = node.vehicles?.[slash < 0 ? 0 : Number(id.slice(slash + 1))];
    return v ? { x: v.pos.x, y: v.pos.y + 0.5, z: v.pos.z, yaw: v.yaw } : null;
  }
  if (node.frame) return { x: node.frame.origin.x, y: node.frame.origin.y + 1, z: node.frame.origin.z, yaw: node.frame.yaw };
  if (node.path) {
    const p = node.path.pointAt(node.path.length / 2);
    return { x: p.x, y: p.y, z: p.z };
  }
  return null;
}

/** The named targets that shots aim at or follow. */
export function shotTargets(shots: readonly Shot[]): string[] {
  const names = new Set<string>();
  const add = (a: unknown) => typeof a === 'string' && names.add(a);
  for (const s of shots) {
    if ('around' in s) add(s.around);
    if ('target' in s) add(s.target);
    if (s.kind === 'keys') for (const k of s.keys) add(k.target);
  }
  return [...names];
}

export interface RecordOptions {
  /** Record up to this simulation time, s. Default the scenario's duration. */
  until?: number;
  /** Seconds between samples. Default 0.1. */
  step?: number;
  /** Finds targets that aren't in the simulation itself (such as `DockTrucks.targetIn`), tried first. */
  find?: (sim: Simulation, name: string) => TargetPose | null;
  /** How the run is built, as the view's was: `(sim, s) => buildOperations(sim, s, operations)` with an operations file. Default the scenario alone. */
  build?: (sim: Simulation, scenario: ScenarioSpec) => unknown;
}

/**
 * Run a scenario once, undrawn, and record where the named targets are. The
 * result resolves each name at any time: between samples it interpolates, and
 * while a target isn't there (a truck between visits) it gives the nearest
 * moment it was. Names never seen resolve to null. The scenario must already be
 * valid (`validateScenario`), as it is when a view was built from it.
 */
export function recordTargets(spec: ScenarioSpec, names: readonly string[], opts: RecordOptions = {}): TargetResolver {
  const step = opts.step ?? 0.1;
  const until = opts.until ?? spec.duration ?? 600;
  if (!(step > 0) || !Number.isFinite(step)) throw new RangeError(`recordTargets: step must be > 0 seconds, got ${String(opts.step)}`);
  if (!(until >= 0) || !Number.isFinite(until)) throw new RangeError(`recordTargets: until must be >= 0 seconds, got ${String(opts.until)}`);
  const sim = new Simulation({ seed: spec.seed, dt: spec.dt, streams: spec.streams });
  (opts.build ?? assembleScenario)(sim, spec);
  const tracks = new Map<string, (TargetPose | null)[]>(names.map((n) => [n, []]));
  const count = Math.ceil(until / step) + 1;
  for (let i = 0; i < count; i++) {
    sim.advanceTo(i * step, Infinity);
    for (const [name, track] of tracks) {
      const p = opts.find?.(sim, name) ?? simTarget(sim, name);
      track.push(p ? { ...p } : null);
    }
  }
  for (const [name, track] of tracks) {
    if (track.every((p) => !p)) {
      tracks.delete(name);
      continue;
    }
    // Fill the gaps with the last place it was seen, and the start with the first.
    let last = track.find((p) => p)!;
    for (let i = 0; i < track.length; i++) track[i] = last = track[i] ?? last;
  }
  return (name, t) => {
    const track = tracks.get(name) as TargetPose[] | undefined;
    if (!track) return null;
    const s = Math.min(track.length - 1, Math.max(0, t / step));
    const i = Math.min(track.length - 1, Math.floor(s));
    const a = track[i]!;
    const b = track[Math.min(track.length - 1, i + 1)]!;
    const f = s - i;
    const mix = (p: number, q: number) => p + (q - p) * f;
    return { x: mix(a.x, b.x), y: mix(a.y, b.y), z: mix(a.z, b.z), ...(a.yaw !== undefined && b.yaw !== undefined ? { yaw: a.yaw + wrapAngle(b.yaw - a.yaw) * f } : {}) };
  };
}
