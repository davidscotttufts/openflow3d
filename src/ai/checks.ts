import { busyTotals } from '../core/bottleneck.js';
import { Sink } from '../core/equipment/sink.js';
import { LoopSorter as Sorter } from '../core/equipment/sorter.js';
import { Station } from '../core/equipment/station.js';
import { Track } from '../core/track.js';
import type { Simulation } from '../core/simulation.js';

/**
 * Watches a run for the sanity checks: the number of loads in the system over
 * time (its area, for Little's law) and its trend. Create it before running.
 */
export class FlowMonitor {
  private area = 0;
  private last: number;
  private readonly start: number;
  private readonly startCreated: number;
  /** Loads in the system, sampled every `every` seconds: [t, count]. */
  readonly wip: [number, number][] = [];
  private nextSample: number;

  constructor(
    readonly sim: Simulation,
    readonly every = 60,
  ) {
    this.start = this.last = sim.time;
    this.startCreated = sim.loadsCreated;
    this.nextSample = sim.time;
    sim.add(this);
  }

  step(): void {
    const sim = this.sim;
    // Loads present during the step just taken.
    this.area += sim.loadCount * (sim.time - this.last);
    this.last = sim.time;
    if (sim.time + 1e-9 >= this.nextSample) {
      this.wip.push([Math.round(sim.time * 1000) / 1000, sim.loadCount]);
      this.nextSample += this.every;
    }
  }

  /** Load-seconds in the system since the monitor started. */
  get loadSeconds(): number {
    return this.area;
  }

  get since(): number {
    return this.start;
  }

  get createdSince(): number {
    return this.sim.loadsCreated - this.startCreated;
  }
}

export type CheckStatus = 'pass' | 'warn' | 'fail' | 'skip';

export interface SanityCheck {
  name: string;
  status: CheckStatus;
  /** What was found, in a sentence. */
  detail: string;
  /** The figures behind it. */
  values?: Record<string, number>;
}

const r3 = (x: number) => Math.round(x * 1000) / 1000;
const r1 = (x: number) => Math.round(x * 10) / 10;

/**
 * Sanity checks on a finished run, for people and assistants who build
 * scenarios: are loads conserved, does Little's law hold, is the system
 * keeping up, are utilisations and KPIs in range, does every sink receive
 * anything, can every load reach where it is sent, is a part saturated while
 * work piles up. Start `monitor` at time 0, before the run, for the
 * conservation and Little's-law checks.
 *
 * Pass the scenario's KPI values as `kpis` (an empty object when it defines
 * none, which is a warning: a run with nothing measured proves little). Leave
 * `kpis` out and the KPI check is not made.
 */
export function sanityChecks(sim: Simulation, monitor: FlowMonitor, kpis?: Record<string, number>): SanityCheck[] {
  const out: SanityCheck[] = [];
  const sinks = [...sim.nodes].filter((n): n is Sink => n instanceof Sink);
  const consumed = sinks.reduce((a, s) => a + sim.metrics.count(`${s.id}.consumed`), 0);
  const created = sim.loadsCreated;
  const live = sim.loadCount;
  const elsewhere = created - live - consumed;

  // Conservation: every load created is still in the system or left it.
  if (elsewhere < 0)
    out.push({ name: 'conservation', status: 'fail', detail: `${-elsewhere} more loads left through sinks than were created: a load was counted twice.`, values: { created, inSystem: live, consumed } });
  else
    out.push({
      name: 'conservation',
      status: 'pass',
      detail: elsewhere ? `${created} created = ${live} in the system + ${consumed} into sinks + ${elsewhere} merged or shipped by other equipment.` : `${created} created = ${live} in the system + ${consumed} into sinks.`,
      values: { created, inSystem: live, consumed, removedElsewhere: elsewhere },
    });

  // Little's law, as an exact identity over the run: load-seconds in the system
  // = time spent by loads that left + time so far of loads still inside.
  // Loads created while building the scenario (before the monitor) start at
  // time 0 too, so only a monitor started later makes the identity unusable.
  if (monitor.since > 1e-9)
    out.push({ name: "Little's law", status: 'skip', detail: `The monitor started at ${r3(monitor.since)} s, not at time 0: create the FlowMonitor before running.` });
  else if (!created) out.push({ name: "Little's law", status: 'skip', detail: 'No load was created.' });
  else {
    // Every load that left, through a sink or other equipment (merged on a
    // pallet, shipped at a dock, consumed at a station).
    const departed = sim.removedLoadSeconds;
    const left = sim.loadsRemoved;
    let inside = 0;
    for (const l of sim.loads) inside += sim.time - l.createdAt;
    const expected = departed + inside;
    const got = monitor.loadSeconds;
    // Sampling at fixed steps: each load can be off by up to one step either end.
    const tol = 2 * sim.dt * created + 1e-6 * expected;
    const T = sim.time;
    const lambda = left / T;
    const W = left ? departed / left : 0;
    out.push({
      name: "Little's law",
      status: Math.abs(got - expected) <= tol ? 'pass' : 'fail',
      detail: left
        ? `Mean loads in the system ${r3(got / T)}; throughput × mean time in system = ${r3(lambda * W)} (${r3(lambda * 3600)}/h × ${r3(W)} s${elsewhere > 0 ? `, counting ${elsewhere} loads that left through equipment other than sinks` : ''})${live ? `, plus ${live} still inside` : ''}.`
        : `No load has left yet; load-seconds in the system ${r3(got)} match the ${live} loads' ages (${r3(expected)}).`,
      values: { meanInSystem: r3(got / T), throughputPerHour: r3(lambda * 3600), meanTimeInSystem: r3(W), loadSeconds: r3(got), expectedLoadSeconds: r3(expected) },
    });
  }

  // Keeping up: loads in the system should not keep growing.
  const w = monitor.wip;
  let growing = false;
  if (w.length >= 9) {
    const third = Math.floor(w.length / 3);
    const mean = (a: [number, number][]) => a.reduce((s, x) => s + x[1], 0) / a.length;
    const mid = mean(w.slice(third, 2 * third));
    const end = mean(w.slice(2 * third));
    growing = end > mid * 1.25 && end - mid > 10;
    out.push({
      name: 'keeping up',
      status: growing ? 'warn' : 'pass',
      detail: growing
        ? `Loads in the system grow from ${r3(mid)} to ${r3(end)} on average (middle vs last third of the run): demand is above capacity somewhere, so averages depend on run length.`
        : `Loads in the system are steady (${r3(mid)} then ${r3(end)} on average).`,
      values: { middleThird: r3(mid), lastThird: r3(end) },
    });
  } else out.push({ name: 'keeping up', status: 'skip', detail: 'The run is too short to see a trend.' });

  // Arrivals turned away because there was no room.
  const snap = sim.metrics.snapshot();
  const blocked = Object.entries(snap).filter(([k, v]) => k.endsWith('.blocked') && v > 0);
  out.push(
    blocked.length
      ? {
          name: 'arrivals turned away',
          status: 'warn',
          detail: `${blocked.map(([k, v]) => `${k.slice(0, -8)}: ${v}`).join(', ')} arrivals found no room and were dropped, so throughput is below demand. Add a buffer or capacity after the source.`,
          values: Object.fromEntries(blocked),
        }
      : { name: 'arrivals turned away', status: 'pass', detail: 'No source dropped an arrival.' },
  );

  // Utilisation in range.
  const over = [...busyTotals(sim)].filter(([, total]) => total > sim.time * (1 + 1e-6) + 1e-6);
  out.push(
    over.length
      ? { name: 'utilisation', status: 'fail', detail: `Busy longer than the run: ${over.map(([id]) => id).join(', ')}.` }
      : { name: 'utilisation', status: 'pass', detail: 'Every busy share is between 0 and 100%.' },
  );

  // KPIs finite, and some defined.
  if (kpis) {
    const bad = Object.entries(kpis).filter(([, v]) => !Number.isFinite(v));
    const n = Object.keys(kpis).length;
    out.push(
      bad.length
        ? { name: 'KPIs', status: 'fail', detail: `Not a finite number: ${bad.map(([k]) => k).join(', ')}.` }
        : n
          ? { name: 'KPIs', status: 'pass', detail: `${n} KPIs are finite numbers.` }
          : { name: 'KPIs', status: 'warn', detail: 'The scenario defines no KPIs, so nothing is measured: add "kpis" (e.g. { "name": "Throughput", "rate": "<sink>.consumed" }).' },
    );
  }

  // Loads sent where they cannot get to: a track whose exits none lead to the
  // load's destination (`<track>.unreachable`), a fleet that cannot reach a
  // pickup or drop (`<fleet>.unreachable`). A modelling error, not congestion.
  const unreachable = Object.entries(snap).filter(([k, v]) => k.endsWith('.unreachable') && k !== 'route.unreachable' && v > 0);
  const routeOnly = snap['route.unreachable'] ?? 0;
  if (unreachable.length)
    out.push({
      name: 'reachable',
      status: 'fail',
      detail: `Loads were sent where they cannot get to: ${unreachable.map(([k, v]) => `${k.slice(0, -12)} (${v.toLocaleString('en-US')} times)`).join(', ')}. No exit of that node leads to the load's destination: check its exits and the destination's id, and that every station on the way has an output.`,
      values: Object.fromEntries(unreachable),
    });
  else if (routeOnly > 0)
    out.push({
      name: 'reachable',
      status: 'warn',
      detail: `${routeOnly.toLocaleString('en-US')} routing decisions found no working exit towards the load's destination (route.unreachable): the exits that lead there were down at the time.`,
      values: { 'route.unreachable': routeOnly },
    });
  else out.push({ name: 'reachable', status: 'pass', detail: 'Every load could be routed towards its destination.' });

  // Saturated: a part busy all the time while work piles up or arrivals are turned away.
  const T = sim.time;
  if (T > 0) {
    const full = [...busyTotals(sim)].filter(([, total]) => total >= 0.97 * T).map(([id, total]) => [id, total / T] as const);
    if (full.length && (growing || blocked.length))
      out.push({
        name: 'overloaded',
        status: 'warn',
        detail: `${full.map(([id, u]) => `${id} (${Math.round(u * 100)}% busy)`).join(', ')} ${full.length > 1 ? 'are' : 'is'} busy all the time while ${growing ? 'loads in the system keep growing' : 'arrivals are turned away'}: demand is above ${full.length > 1 ? 'their' : 'its'} capacity. Add capacity there, shorten its process time, or lower the demand.`,
        values: Object.fromEntries(full.map(([id, u]) => [id, r3(u)])),
      });
  }

  // Stations nothing reached: usually a station no track leads to.
  const stations = [...sim.nodes].filter((n): n is Station => n instanceof Station);
  const unused = stations.filter((s) => !sim.metrics.count(`${s.id}.processed`) && s.busy.busyTime(sim.time) <= 0);
  if (stations.length && T >= 600)
    out.push(
      unused.length
        ? { name: 'stations used', status: 'warn', detail: `No load reached ${unused.map((s) => s.id).join(', ')}: check that a track lists ${unused.length > 1 ? 'each' : 'it'} in its "exits" and that loads are routed there.` }
        : { name: 'stations used', status: 'pass', detail: stations.length > 1 ? `All ${stations.length} stations processed loads.` : 'The station processed loads.' },
    );

  // A station a track hands loads to should be at that track's end: loads jump
  // the gap otherwise (a station drawn along a line it is not connected to).
  const gaps: string[] = [];
  const at = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 };
  let handovers = 0;
  for (const t of sim.nodes) {
    if (!(t instanceof Track)) continue;
    const end = t.path.pointAt(t.length, at);
    for (const e of t.exits) {
      if (!(e instanceof Station)) continue;
      handovers++;
      const o = e.frame.origin;
      const d = Math.hypot(o.x - end.x, o.z - end.z);
      if (d > 3) gaps.push(`${e.id} is ${r1(d)} m from the end of ${t.id}`);
    }
  }
  if (gaps.length)
    out.push({
      name: 'connected',
      status: 'warn',
      detail: `${gaps.join('; ')}, where loads leave it: loads jump the gap. For stations along a line, cut the line at each station and add a spur to it (see docs/cookbook).`,
    });
  else if (handovers) out.push({ name: 'connected', status: 'pass', detail: 'Every station a conveyor feeds is at that conveyor\'s end.' });

  // Every sink receives something, except one fed only by a sorter's reject
  // chute: an empty reject sink means nothing was rejected, which is good news.
  const rejectOnly = rejectOnlySinks(sim);
  const unreached = sinks.filter((s) => !sim.metrics.count(`${s.id}.consumed`));
  const idle = unreached.filter((s) => !rejectOnly.has(s));
  const quiet = unreached.filter((s) => rejectOnly.has(s));
  const note = quiet.length ? ` ${quiet.map((s) => s.id).join(', ')} (fed only by a sorter's reject chute) received nothing: no load was rejected.` : '';
  if (sinks.length)
    out.push(
      idle.length
        ? { name: 'sinks reached', status: 'warn', detail: `Nothing reached ${idle.map((s) => s.id).join(', ')}: check routing, demand and the run length.${note}` }
        : {
            name: 'sinks reached',
            status: 'pass',
            detail: quiet.length ? `${quiet.length < sinks.length ? `The other ${sinks.length - quiet.length} sink${sinks.length - quiet.length > 1 ? 's' : ''} received loads;` : 'No sink but a reject sink:'}${note}` : `All ${sinks.length} sinks received loads.`,
          },
    );
  return out;
}

/**
 * Sinks that only a sorter's reject chute can reach: every track that leads
 * into them lies downstream of a reject chute (through tracks only).
 */
function rejectOnlySinks(sim: Simulation): Set<Sink> {
  const fromReject = new Set<unknown>();
  const stack: unknown[] = [];
  for (const n of sim.nodes) if (n instanceof Sorter) for (const c of n.chuteList) if (c.reject) stack.push(c.node);
  while (stack.length) {
    const n = stack.pop();
    if (fromReject.has(n)) continue;
    fromReject.add(n);
    if (n instanceof Track) stack.push(...n.exits);
  }
  const out = new Set<Sink>();
  for (const n of fromReject) {
    if (!(n instanceof Sink)) continue;
    let only = true;
    for (const t of sim.nodes) {
      if (t instanceof Track && t.exits.includes(n) && !fromReject.has(t)) only = false;
      if (t instanceof Sorter && t.chuteList.some((c) => c.node === n && !c.reject)) only = false;
      // Other equipment handing loads straight to it (a station's output, say).
      if (!(t instanceof Track) && !(t instanceof Sorter) && !fromReject.has(t) && (t as { output?: unknown }).output === n) only = false;
    }
    if (only) out.add(n);
  }
  return out;
}

export interface QueueReference {
  /** Server utilisation λ / (c μ). */
  utilisation: number;
  /** Probability an arrival waits (Erlang C). */
  pWait: number;
  /** Mean wait in the queue, seconds. */
  Wq: number;
  /** Mean time in the queue and in service, seconds. */
  W: number;
  /** Mean number waiting. */
  Lq: number;
  /** Mean number in the queue and in service. */
  L: number;
}

/**
 * The M/M/c queue (Poisson arrivals at `rate` per second, `servers` servers,
 * exponential service with mean `service` seconds): Erlang C. A reference to
 * check a model's queue against. Throws if the queue is unstable.
 */
export function mmcReference(rate: number, service: number, servers: number): QueueReference {
  const c = servers;
  const a = rate * service; // offered load, in servers
  const rho = a / c;
  if (!(rho < 1)) throw new Error(`Unstable queue: utilisation ${r3(rho)} ≥ 1`);
  let term = 1;
  let sum = 1;
  for (let k = 1; k < c; k++) {
    term *= a / k;
    sum += term;
  }
  const last = (term * a) / c / (1 - rho);
  const pWait = last / (sum + last);
  const Wq = (pWait * service) / (c * (1 - rho));
  const W = Wq + service;
  return { utilisation: rho, pWait, Wq, W, Lq: rate * Wq, L: rate * W };
}
