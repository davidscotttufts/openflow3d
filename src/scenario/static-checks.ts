// Checks that read the scenario and its built graph, without running it, so
// they add no counters and change nothing a run measures.
import { mean } from '../core/dist.js';
import type { FlowNode } from '../core/load.js';
import { Simulation } from '../core/simulation.js';
import { Track } from '../core/track.js';
import { buildScenario } from './build.js';
import type { AisleSpec, LiftSpec, LoadSpec, ScenarioSpec } from './spec.js';
import { assertScenario } from './validate.js';

/** One finding of `staticChecks`, in the shape of `sanityChecks` (openflow3d/ai). */
export interface StaticCheck {
  name: string;
  status: 'pass' | 'warn' | 'fail';
  /** What was found, in a sentence. */
  detail: string;
  values?: Record<string, number>;
}

/** dt above this share of the shortest mean process time is coarse. */
const PROCESS_SHARE = 0.1;
/** dt above the time a load takes to move its own length plus the gap is coarse: it jumps a whole place in one step. */
const PITCH_SHARE = 1;
/** Load length when a source does not give one (Load's default). */
const LOAD_LENGTH = 0.6;

/** Three decimals; a small positive figure keeps two significant figures instead of showing as 0. */
const r3 = (x: number) => (x > 0 && x < 5e-4 ? +x.toPrecision(2) : Math.round(x * 1000) / 1000);

/**
 * Checks of a valid scenario that need no run:
 *
 * - `reachable`: every load destination (a source's, dock's, palletizer's,
 *   depalletizer's or aisle fill's `load.dest`, and each order release's
 *   stations) can be reached from where those loads enter, following track
 *   exits, equipment outputs and outlets. A destination nothing leads to is a
 *   fail, also on single-exit tracks, where a run never has to choose an exit
 *   and so never counts `<track>.unreachable`.
 * - `time step`: a warn when `dt` is coarse next to the shortest mean process
 *   time (more than 10% of it), or longer than the time a load takes to travel
 *   its own length plus the gap on the fastest conveyor or sorter.
 * - `settings`, only when one is found (since 1.0.1): an inbound dock with no
 *   `output`, a station whose `output` is itself, a track among its own
 *   `exits`, a track with no `exits` that something leads into, and order
 *   streams asking for more SKUs than their aisles stock; since 1.4, a lift
 *   whose levels are out of height order, a lift level nothing feeds and with
 *   no output, and a lift with no output at all; an aisle's front lane nothing
 *   feeds (in) or with no output (out), and a lift that brings loads to an aisle
 *   from the height of one of its in lanes (the lifting may be counted twice).
 *
 * Throws a ScenarioError for an invalid scenario.
 */
export function staticChecks(scenario: unknown): StaticCheck[] {
  const spec = assertScenario(scenario);
  return [...layoutWarnings(spec).map((detail): StaticCheck => ({ name: 'settings', status: 'warn', detail })), reachableCheck(spec), timeStep(spec)];
}

/** Layout settings that are valid but almost always a mistake, in sentences (the `settings` warnings of `staticChecks`). */
function layoutWarnings(spec: ScenarioSpec): string[] {
  const warnings: string[] = [];
  const byId = new Map(spec.nodes.map((n) => [n.id, n]));
  for (const n of spec.nodes) {
    if (n.type === 'dock' && n.mode === 'inbound' && n.output === undefined)
      warnings.push(`${n.id}: an inbound dock with no output keeps every load it unloads; give it an output to send them on.`);
    if (n.type === 'station' && n.output === n.id) warnings.push(`${n.id}: the station's output is itself, so every load comes back to it.`);
    if (n.type === 'track' && n.exits?.includes(n.id)) warnings.push(`${n.id}: the track lists itself among its exits, so loads can go round it for ever.`);
    if ((n as { type: string }).type === 'lift') liftWarnings(n as unknown as LiftSpec, spec, warnings);
    if (n.type === 'aisle' && n.front) laneWarnings(n, spec, warnings);
  }
  // A track with no exits that something leads into (another node names it: a source's output, a track's exits): its loads stay at its end.
  // An aisle sends loads out only when an order stream releases from it, so an aisle nothing draws from feeds nothing.
  const drawn = new Set((spec.demand ?? []).flatMap((d) => d.release.from));
  const feeders = new Map<string, Set<string>>();
  const collect = (v: unknown, self: string): void => {
    if (typeof v === 'string') {
      if (v !== self) (feeders.get(v) ?? feeders.set(v, new Set()).get(v)!).add(self);
    } else if (v && typeof v === 'object') for (const x of Object.values(v)) collect(x, self);
  };
  for (const n of spec.nodes) collect(n, n.id);
  const feeds = (id: string): boolean => byId.get(id)?.type !== 'aisle' || drawn.has(id);
  for (const n of spec.nodes)
    if (n.type === 'track' && !n.exits?.length && [...(feeders.get(n.id) ?? [])].some(feeds))
      warnings.push(`${n.id}: the track has no exits, so it fills up and then holds up what feeds it; give it exits (a sink if loads leave here).`);
  for (const d of spec.demand ?? []) {
    if (d.type !== 'orders') continue;
    let stocked = 0;
    let known = true;
    for (const a of d.release.from) {
      const n = byId.get(a);
      if (!n || n.type !== 'aisle') continue;
      const f = n.fill;
      if (!f) continue;
      if (f.skus !== undefined) stocked = Math.max(stocked, f.count !== undefined ? Math.min(f.skus, f.count) : f.skus);
      else if (f.count !== undefined) stocked = Math.max(stocked, f.count);
      else known = false;
    }
    if (known && d.skus.count > stocked)
      warnings.push(
        `${d.id ?? 'orders'}: orders ask for ${d.skus.count} SKUs but the aisles they are released from stock ${stocked === 0 ? 'none' : `only ${stocked}`} (fill.skus); orders for the others never finish unless stock arrives during the run.`,
      );
  }
  return warnings;
}

/** A lift's levels: out of height order, not connected at all, or no way off anywhere. */
function liftWarnings(n: LiftSpec, spec: ScenarioSpec, warnings: string[]): void {
  const fed = new Set<string>();
  for (const m of spec.nodes) {
    const o = m as unknown as Record<string, unknown>;
    for (const k of ['output', 'sourceOutput', 'orderOutput', 'palletOutput']) if (typeof o[k] === 'string') fed.add(o[k] as string);
    if (m.type === 'track') for (const e of m.exits ?? []) fed.add(e);
    if (m.type === 'sorter') for (const c of m.chutes) fed.add(c.to);
    if (m.type === 'fleet') for (const d of m.dropoffs) fed.add(d.output);
    if ((m as { type: string }).type === 'lift') for (const l of (m as unknown as LiftSpec).levels) if (l.output) fed.add(l.output);
  }
  const h = n.levels.map((l) => l.height);
  const k = h.findIndex((y, i) => i > 0 && y < h[i - 1]!);
  if (k > 0) warnings.push(`${n.id}: its levels are not in order of height (L${k + 1} at ${h[k]} m is below L${k} at ${h[k - 1]} m); a lift takes them in any order, but L1 is usually the lowest.`);
  const loose = n.levels.flatMap((l, i) => (!l.output && !fed.has(`${n.id}.L${i + 1}.in`) ? [`L${i + 1}`] : []));
  const many = loose.length > 1;
  if (loose.length) warnings.push(`${n.id}: level${many ? 's' : ''} ${loose.join(', ')} ${many ? 'are' : 'is'} not connected: nothing feeds ${loose.map((l) => `"${n.id}.${l}.in"`).join(', ')} and ${many ? 'they have' : 'it has'} no output.`);
  if (!n.levels.some((l) => l.output)) warnings.push(`${n.id}: no level has an output, so loads that board the lift can never leave it.`);
}

/** An aisle's front lanes: an in lane nothing feeds, an out lane with no output, and a lift node doing the aisle lift's work. */
function laneWarnings(n: AisleSpec, spec: ScenarioSpec, warnings: string[]): void {
  const lanes = n.front!;
  const fed = new Set<string>();
  const into = new Map<string, string[]>(); // node id -> the ids it sends loads to
  for (const m of spec.nodes) {
    const o = m as unknown as Record<string, unknown>;
    const to: string[] = [];
    for (const k of ['output', 'sourceOutput', 'orderOutput', 'palletOutput']) if (typeof o[k] === 'string') to.push(o[k] as string);
    if (m.type === 'track') to.push(...(m.exits ?? []));
    if (m.type === 'sorter') to.push(...m.chutes.map((c) => c.to));
    if (m.type === 'fleet') to.push(...m.dropoffs.map((d) => d.output));
    into.set(m.id, to);
    for (const t of to) fed.add(t);
  }
  const end = (k: number) => `${n.id}.F${k + 1}.in`;
  lanes.forEach((l, k) => {
    if (l.role !== 'out' && !fed.has(end(k)) && !(k === 0 && fed.has(n.id))) warnings.push(`${n.id}: lane F${k + 1} is an ${l.role} lane, but nothing feeds "${end(k)}"; loads can't enter there.`);
    if (l.role !== 'in' && !l.output && !n.output) warnings.push(`${n.id}: lane F${k + 1} is an ${l.role} lane with no output (and the aisle has none), so loads set down there stay on it.`);
  });
  // A lift node bringing loads to a lane from a height where the aisle has an in lane of its own: the aisle's lift
  // already reaches that height, so the lifting may be counted twice.
  const y0 = n.position[1];
  const entry = (id: string) => id === n.id || lanes.some((_, k) => id === end(k));
  for (const m of spec.nodes) {
    if ((m as { type: string }).type !== 'lift') continue;
    const lift = m as unknown as LiftSpec;
    const levels = lift.levels;
    const feedsAisle = levels.findIndex((v) => v.output !== undefined && (entry(v.output) || (into.get(v.output) ?? []).some(entry)));
    if (feedsAisle < 0) continue;
    levels.forEach((v, j) => {
      if (j === feedsAisle) return;
      const k = lanes.findIndex((l) => l.role !== 'out' && Math.abs(y0 + l.height - v.height) < 0.05);
      if (k >= 0)
        warnings.push(`${lift.id}: L${j + 1} (${v.height} m) is at ${n.id}'s lane F${k + 1}, and the lift takes loads on to ${n.id}: the lifting may be counted twice, as the aisle's own lift already reaches this height. Feed F${k + 1} directly.`);
    });
  }
}

/** The `reachable` check, with loads that something beside the scenario sends in. `spec` has to be valid. */
export function reachableCheck(spec: ScenarioSpec, more: readonly { owner: string; entry: string; load: LoadSpec }[] = []): StaticCheck {
  const sim = new Simulation({ seed: spec.seed, dt: spec.dt });
  buildScenario(sim, spec);
  const byId = new Map<string, FlowNode>();
  for (const n of sim.nodes) byId.set(n.id, n);
  const next = (n: FlowNode): readonly FlowNode[] => {
    const out: FlowNode[] = [];
    if (n instanceof Track) out.push(...n.exits);
    else {
      const o = n.outlets?.();
      if (o) out.push(...o);
    }
    // Stations, aisles and the like pass loads on to their output (routing does not look through them, but loads go there).
    const single = (n as { output?: FlowNode }).output;
    if (single && typeof single === 'object' && 'id' in single) out.push(single);
    return out;
  };
  const reach = new Map<string, Set<string>>();
  const from = (id: string): Set<string> => {
    let seen = reach.get(id);
    if (seen) return seen;
    seen = new Set<string>();
    const start = byId.get(id);
    if (start) {
      const queue = [start];
      seen.add(start.id);
      for (let i = 0; i < queue.length; i++)
        for (const m of next(queue[i]!)) {
          if (seen.has(m.id)) continue;
          seen.add(m.id);
          queue.push(m);
        }
    }
    reach.set(id, seen);
    return seen;
  };

  const problems: string[] = [];
  const unreachable: Record<string, number> = {};
  const checkLoad = (owner: string, entry: string | undefined, load: LoadSpec | undefined) => {
    if (!load?.dest || entry === undefined) return;
    const dests = Array.isArray(load.dest) ? load.dest : [load.dest];
    const seen = from(entry);
    const missing = dests.filter((d) => !seen.has(d));
    if (!missing.length) return;
    for (const d of missing) unreachable[`${owner}->${d}`] = 1;
    problems.push(`${owner}'s loads for ${missing.map((d) => `"${d}"`).join(', ')} enter at "${entry}", from which nothing leads there`);
  };
  for (const n of spec.nodes) {
    switch (n.type) {
      case 'source':
        checkLoad(n.id, n.output, n.load);
        break;
      case 'dock':
        if (n.mode === 'inbound') checkLoad(n.id, n.output, n.load);
        break;
      case 'palletizer':
        checkLoad(n.id, n.output, n.pallet);
        break;
      case 'depalletizer':
        checkLoad(n.id, n.output, n.case);
        break;
      case 'aisle':
        checkLoad(n.id, n.output, n.fill?.load);
        break;
    }
  }
  for (const m of more) checkLoad(m.owner, m.entry, m.load);
  for (const [i, d] of (spec.demand ?? []).entries()) {
    for (const a of d.release.from) {
      const seen = from(a);
      // A release sends stock totes to a workstation's source port: tracks lead to "<id>.source", never to the id itself.
      const missing = d.release.to.filter((st) => !seen.has(byId.has(`${st}.source`) ? `${st}.source` : st));
      for (const st of missing) unreachable[`${a}->${st}`] = 1;
      if (missing.length) problems.push(`demand[${i}] releases from aisle "${a}" to ${missing.map((s) => `"${s}"`).join(', ')}, which nothing from "${a}" leads to`);
    }
  }
  if (problems.length)
    return {
      name: 'reachable',
      status: 'fail',
      detail: `Loads are sent where they cannot get to: ${problems.join('; ')}. Check the exits and outputs on the way, and the destination's id.`,
      values: unreachable,
    };
  return { name: 'reachable', status: 'pass', detail: 'Every load destination can be reached from where its loads enter.' };
}

function timeStep(spec: ScenarioSpec): StaticCheck {
  const dt = spec.dt ?? 0.02;
  const findings: string[] = [];
  const values: Record<string, number> = { dt };
  // The shortest mean process time.
  let shortest: { id: string; t: number } | null = null;
  const proc = (id: string, d: unknown) => {
    if (d === undefined) return;
    let t: number;
    try {
      t = mean(d as Parameters<typeof mean>[0]);
    } catch {
      return;
    }
    if (Number.isFinite(t) && t > 0 && (!shortest || t < shortest.t)) shortest = { id, t };
  };
  // The shortest time to move one load pitch.
  let tightest: { id: string; t: number } | null = null;
  const pitch = (id: string, metres: number, speed: number) => {
    if (!(speed > 0) || !(metres > 0)) return;
    const t = metres / speed;
    if (!tightest || t < tightest.t) tightest = { id, t };
  };
  const lengths = spec.nodes.flatMap((n) => (n.type === 'source' && n.load?.length ? [n.load.length] : []));
  const loadLength = lengths.length ? Math.min(...lengths) : LOAD_LENGTH;
  for (const n of spec.nodes) {
    if (n.type === 'station') proc(n.id, n.processTime);
    else if (n.type === 'workstation') proc(n.id, n.pickTime);
    else if (n.type === 'palletizer' || n.type === 'depalletizer') proc(n.id, n.cycleTime);
    else if (n.type === 'track') {
      pitch(n.id, loadLength + (n.spacing ?? 0.05), n.speed ?? 0.8);
      // A transfer or a timed hand-over is a short task at the track's end, counted in whole steps like a process time.
      const stop = (n.transferTime ?? 0) + (typeof n.handoverTime === 'number' ? n.handoverTime : 0);
      if (stop > 0) proc(n.id, stop);
    }
    else if (n.type === 'sorter' && n.pitch !== undefined && n.speed !== undefined) pitch(n.id, n.pitch, n.speed);
  }
  const s = shortest as { id: string; t: number } | null;
  const p = tightest as { id: string; t: number } | null;
  if (s && dt > PROCESS_SHARE * s.t) {
    values[`${s.id}.processTime`] = r3(s.t);
    findings.push(`dt ${dt} s is ${Math.round((dt / s.t) * 100)}% of ${s.id}'s mean process time (${r3(s.t)} s): its process times are exact, but a load is put on a track only at the next step (up to ${dt} s late each time), which is large next to so short a task; use dt ≤ ${r3(PROCESS_SHARE * s.t)} s`);
  }
  if (p && dt > PITCH_SHARE * p.t) {
    values[`${p.id}.pitchTime`] = r3(p.t);
    findings.push(`on ${p.id} a load moves ${r3(dt / p.t)} of its own length plus the gap in one step of ${dt} s (${r3(p.t)} s per pitch): spacing and merges become coarse; use dt ≤ ${r3(PITCH_SHARE * p.t)} s or a slower speed`);
  }
  if (findings.length) return { name: 'time step', status: 'warn', detail: `The time step is coarse: ${findings.join('; ')}.`, values };
  return { name: 'time step', status: 'pass', detail: `dt ${dt} s is fine next to the process times and conveyor speeds.`, values };
}
