import { busyTotals } from '../core/bottleneck.js';
import { releasesOf } from '../core/demand.js';
import { Crew } from '../core/equipment/crew.js';
import { TruckDock } from '../core/equipment/dock.js';
import { Fleet } from '../core/equipment/fleet.js';
import { Sink } from '../core/equipment/sink.js';
import { LoopSorter as Sorter } from '../core/equipment/sorter.js';
import { Station } from '../core/equipment/station.js';
import { StorageAisle } from '../core/equipment/storage.js';
import { toWorld, type Frame } from '../core/math.js';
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
  /**
   * Other work that can pile up without loads in the system growing, sampled
   * with `wip`: `orders` (orders given to an order release and not yet
   * completed: waiting for release, released or being picked), `tasks` (crew tasks waiting for a
   * person) and `trucks` (trucks waiting in dock yards). Each is [t, count].
   */
  readonly backlogs: { orders: [number, number][]; tasks: [number, number][]; trucks: [number, number][] } = { orders: [], tasks: [], trucks: [] };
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
      const t = Math.round(sim.time * 1000) / 1000;
      this.wip.push([t, sim.loadCount]);
      const b = openBacklogs(sim);
      this.backlogs.orders.push([t, b.orders]);
      this.backlogs.tasks.push([t, b.tasks]);
      this.backlogs.trucks.push([t, b.trucks]);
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

/**
 * Work waiting that is not counted as loads in the system: orders given to
 * each order release and not yet completed (`PickRelease.openOrders`: waiting
 * for release, released or being picked), crew tasks waiting for a person,
 * trucks waiting in dock yards. Read from the objects themselves, never from
 * counter names.
 */
function openBacklogs(sim: Simulation): { orders: number; tasks: number; trucks: number } {
  let orders = 0;
  for (const r of releasesOf(sim)) orders += r.openOrders;
  let tasks = 0;
  let trucks = 0;
  for (const n of sim.nodes) {
    if (n instanceof Crew) tasks += n.waiting;
    else if (n instanceof TruckDock) trucks += n.yard;
  }
  return { orders, tasks, trucks };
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

/**
 * The "fleet traffic" check warns when a fleet's vehicles waited for a lane
 * held by another vehicle at least this many times per move. Fleets laid out
 * with a waypoint every few metres and homes off the through lanes stay under
 * 0.1 (the bundled examples under 0.36); one long lane or a loop of four
 * waypoints with no homes gives 0.45 to 1.2.
 */
const FLEET_BLOCKED_SHARE = 0.4;
/** ...and at least this many times, so a short run with a few waits is not warned about. */
const FLEET_BLOCKED_MIN = 50;

const r3 = (x: number) => Math.round(x * 1000) / 1000;
const r1 = (x: number) => Math.round(x * 10) / 10;
/** A distance over a limit, to 0.1 m, or rounded up to the mm where 0.1 m would show the limit itself (3.01 m, not 3 m). */
const past = (d: number, limit: number) => (r1(d) > limit ? r1(d) : Math.ceil(d * 1000) / 1000);

/** Chains of stations where each one's output leads, over tracks with a single exit, to the next; only stations that processed loads. */
function stationsInSeries(sim: Simulation): string[][] {
  const worked = (n: unknown): n is Station => n instanceof Station && sim.metrics.count(`${n.id}.processed`) > 0;
  const next = new Map<Station, Station>();
  for (const s of sim.nodes) {
    if (!worked(s)) continue;
    let n = s.output;
    for (let hops = 0; n instanceof Track && n.exits.length === 1 && hops < 50; hops++) n = n.exits[0];
    if (worked(n) && n !== s) next.set(s, n);
  }
  const heads = [...next.keys()].filter((s) => ![...next.values()].includes(s));
  return heads.map((h) => {
    const chain = [h.id];
    for (let s = next.get(h); s && !chain.includes(s.id); s = next.get(s)) chain.push(s.id);
    return chain;
  });
}

/** Tracks where loads waited at a divert because the exit their route chose was full (`<id>.divertBlocked`), most first, and a sentence naming them ('' if none); `skip` holds quoted ids already named otherwise. */
function divertsHeld(sim: Simulation, skip: readonly string[] = []): [[string, number][], string] {
  const held = Object.entries(sim.metrics.snapshot())
    .filter(([k, n]) => k.endsWith('.divertBlocked') && n > 0 && !skip.includes(`"${k.slice(0, -14)}"`))
    .sort((a, b) => b[1] - a[1]);
  if (!held.length) return [held, ''];
  const at = held.slice(0, 3).map(([k, n]) => `${n} at "${k.slice(0, -14)}"`);
  return [held, ` Loads waited at diverts because the exit their route chose was full: ${at.join(', ')}${held.length > 3 ? ` and ${held.length - 3} more` : ''}; what is past that exit can't keep up.`];
}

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

  // Keeping up: loads in the system, open orders, waiting crew tasks and
  // trucks in the yard should not keep growing.
  const w = monitor.wip;
  let growing = false;
  if (w.length >= 9) {
    const third = Math.floor(w.length / 3);
    const mean = (a: [number, number][]) => a.reduce((s, x) => s + x[1], 0) / a.length;
    const trend = (a: [number, number][]) => [mean(a.slice(third, 2 * third)), mean(a.slice(2 * third))] as const;
    const [mid, end] = trend(w);
    // [key in values, what, series, smallest rise that counts]
    const series: [string, string, [number, number][], number][] = [
      ['', 'loads in the system', w, 10],
      ['orders', 'open orders (created, not completed)', monitor.backlogs.orders, 10],
      ['tasks', 'crew tasks waiting for a person', monitor.backlogs.tasks, 10],
      ['trucks', 'trucks waiting in the yard', monitor.backlogs.trucks, 3],
    ];
    const grows: string[] = [];
    const values: Record<string, number> = { middleThird: r3(mid), lastThird: r3(end) };
    for (const [key, what, a, min] of series) {
      if (a.length !== w.length) continue;
      const [m, e] = trend(a);
      if (key && !m && !e) continue;
      if (key) {
        values[`${key}MiddleThird`] = r3(m);
        values[`${key}LastThird`] = r3(e);
      }
      if (e > m * 1.25 && e - m >= min) grows.push(`${what} grow from ${r3(m)} to ${r3(e)}`);
    }
    growing = grows.length > 0;
    const [held, cause] = divertsHeld(sim);
    if (growing) for (const [k, n] of held) values[k] = n;
    out.push({
      name: 'keeping up',
      status: growing ? 'warn' : 'pass',
      detail: growing
        ? `${grows.join('; ')} on average (middle vs last third of the run): demand is above capacity somewhere, so averages depend on run length.${cause}`
        : `Loads in the system${values.ordersMiddleThird !== undefined ? ', open orders' : ''}${values.tasksMiddleThird !== undefined ? ', waiting crew tasks' : ''}${values.trucksMiddleThird !== undefined ? ', trucks in the yard' : ''} are steady (loads ${r3(mid)} then ${r3(end)} on average).`,
      values,
    });
  } else out.push({ name: 'keeping up', status: 'skip', detail: 'The run is too short to see a trend.' });
  // Stations one after another (a station's output leads, over tracks with one exit, to another): every load is
  // worked at each, which is easily meant as one station per load (pick stations on a release loop).
  const keeping = out.find((c) => c.name === 'keeping up' && c.status === 'warn');
  const lines = keeping ? stationsInSeries(sim) : [];
  if (keeping && lines.length) {
    keeping.detail += ` Loads go through stations one after another (${lines.map((l) => l.join(' → ')).join('; ')}), so every load is worked at each of them; if a load should be worked at one, give each station its own spur off the main line.`;
    keeping.values = { ...keeping.values, stationsInSeries: lines.reduce((n, l) => n + l.length, 0) };
  }

  // Arrivals turned away because there was no room.
  const snap = sim.metrics.snapshot();
  const blocked = Object.entries(snap).filter(([k, v]) => k.endsWith('.blocked') && v > 0);
  // A track ending in two or more stations: a load waits there for its own and holds up the rest.
  const shared = blocked.length ? [...sim.nodes].filter((n) => n instanceof Track && n.exits.filter((e) => e instanceof Station).length > 1).map((n) => `"${n.id}"`) : [];
  out.push(
    blocked.length
      ? {
          name: 'arrivals turned away',
          status: 'warn',
          detail: `${blocked.map(([k, v]) => `${k.slice(0, -8)}: ${v}`).join(', ')} arrivals found no room and were dropped, so throughput is below demand. A source keeps one arrival waiting while its output has no room and drops those that come meanwhile. If only a few, random arrivals came closer together than a load takes to clear the first belt's start ((length + spacing) / speed): put a station with capacity (the places to wait) and processTime 0 between the source and that belt as a queue; a faster first belt or smaller spacing there only makes fewer of them. If many, add capacity after the source.${shared.length ? ` At the end of ${shared.join(', ')} a load waits for its station and holds up those behind, even while another station is free: give each station its own short spur.` : ''}${divertsHeld(sim, shared)[1]}`,
          values: Object.fromEntries([...blocked, ...divertsHeld(sim, shared)[0]]),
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
        detail: `${full.map(([id, u]) => `${id} (${Math.round(u * 100)}% busy)`).join(', ')} ${full.length > 1 ? 'are' : 'is'} busy all the time while ${growing ? 'a backlog keeps growing (see "keeping up")' : 'arrivals are turned away'}: demand is above ${full.length > 1 ? 'their' : 'its'} capacity. Add capacity there, shorten its process time, or lower the demand.`,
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

  // A station of several places (capacity > 1) with fewer than one load in work
  // on average. Capacity is loads worked on at once, easily taken for room to
  // wait, which makes one picker several. Crew stations are left out: their
  // places wait for people. So are stations with processTime 0: a queue, whose
  // places are room to wait.
  const queue = (s: Station): boolean => (s as unknown as { opts: { processTime: unknown } }).opts.processTime === 0;
  const many = T >= 600 ? stations.filter((s) => s.capacity > 1 && !s.crew && !queue(s) && sim.metrics.count(`${s.id}.processed`) > 0) : [];
  const spare = many.filter((s) => s.serverBusyTime() < T);
  if (spare.length)
    out.push({
      name: 'station places',
      status: 'warn',
      detail: `${spare.map((s) => `${s.id} (capacity ${s.capacity}, ${r3(s.serverBusyTime() / T)} loads in work on average)`).join(', ')} ${spare.length > 1 ? 'use' : 'uses'} fewer than one place on average: "capacity" is loads worked on at once (people or machines), not room to wait. For one person or machine, give capacity 1; loads wait on the track that feeds it.`,
      values: Object.fromEntries(spare.map((s) => [s.id, r3(s.serverBusyTime() / T)])),
    });
  else if (many.length) out.push({ name: 'station places', status: 'pass', detail: 'Every station of several places had more than one load in work on average.' });

  // A station with no output removes every load it finishes: they leave the
  // system there, never reaching a sink, so throughput and time in system
  // (counted at sinks) miss them. Rarely meant; a sink is how a scenario says
  // "loads leave here", and it is never warned about.
  const dropping = stations.filter((s) => !s.output && sim.metrics.count(`${s.id}.processed`) > 0);
  if (dropping.length)
    out.push({
      name: 'station outputs',
      status: 'warn',
      detail: `${dropping.map((s) => `${s.id} (${sim.metrics.count(`${s.id}.processed`).toLocaleString('en-US')} loads)`).join(', ')} ${dropping.length > 1 ? 'have' : 'has'} no output, so the loads finished there were removed from the system without reaching a sink: throughput and time in system, which are counted at sinks, leave them out. Give ${dropping.length > 1 ? 'each' : 'it'} an "output" (a sink, or a conveyor to one, or back to storage).`,
      values: Object.fromEntries(dropping.map((s) => [s.id, sim.metrics.count(`${s.id}.processed`)])),
    });

  // Fleet traffic: a vehicle reserves the whole lane to its next waypoint, so
  // long lanes, few waypoints and idle vehicles parked on the through lanes
  // keep vehicles waiting for each other, and the fleet looks busier and
  // slower than the layout it stands for. Warned when vehicles were held up
  // at least FLEET_BLOCKED_SHARE times per move (and FLEET_BLOCKED_MIN times).
  const fleetIssues: string[] = [];
  const fleetValues: Record<string, number> = {};
  let fleetCount = 0;
  for (const n of sim.nodes) {
    if (!(n instanceof Fleet) || n.vehicles.length < 2) continue;
    fleetCount++;
    const moves = sim.metrics.count(`${n.id}.moves`);
    const waits = sim.metrics.count(`${n.id}.blockedWaits`);
    const untangles = sim.metrics.count(`${n.id}.untangles`);
    fleetValues[`${n.id}.blockedWaits`] = waits;
    fleetValues[`${n.id}.moves`] = moves;
    if (waits >= FLEET_BLOCKED_MIN && waits >= FLEET_BLOCKED_SHARE * moves)
      fleetIssues.push(`${n.id}: vehicles waited for a lane held by another ${waits.toLocaleString('en-US')} times in ${moves.toLocaleString('en-US')} moves${untangles ? `, and the fleet had to untangle ${untangles.toLocaleString('en-US')} times` : ''}`);
  }
  if (fleetCount)
    out.push(
      fleetIssues.length
        ? {
            name: 'fleet traffic',
            status: 'warn',
            detail: `${fleetIssues.join('; ')}. A vehicle reserves the whole lane to its next waypoint, so a long lane holds one vehicle at a time and an idle vehicle on a through lane stands in the way: busy shares and travel times are inflated by waiting. Put waypoints every few metres where vehicles follow or pass each other, and give idle vehicles "homes" off the through lanes.`,
            values: fleetValues,
          }
        : { name: 'fleet traffic', status: 'pass', detail: 'Vehicles rarely waited for each other.', values: fleetValues },
    );

  // Fleet lockups: vehicles on their way to a pickup or drop-off that none got
  // closer to for `deadlockAfter` seconds (`<fleet>.deadlocks`), which the fleet
  // then untangled. Usually lanes used both ways, so vehicles meet head-on.
  // Locked-up vehicles count as busy and queue rather than wait per move, so
  // "fleet traffic" can stay quiet while busy shares and travel times are inflated.
  const lockups: string[] = [];
  const lockupValues: Record<string, number> = {};
  for (const n of sim.nodes) {
    if (!(n instanceof Fleet)) continue;
    const d = sim.metrics.count(`${n.id}.deadlocks`);
    lockupValues[`${n.id}.deadlocks`] = d;
    if (d > 0) lockups.push(`${n.id}: vehicles locked up ${d.toLocaleString('en-US')} time${d > 1 ? 's' : ''} (none got closer to its goal for ${n.deadlockAfter} s)`);
  }
  if (Object.keys(lockupValues).length)
    out.push(
      lockups.length
        ? {
            name: 'fleet lockups',
            status: 'warn',
            detail: `${lockups.join('; ')}. Lanes are two-way unless marked "one-way", so vehicles going opposite ways on one meet head-on and wait or lock up; busy shares and travel times include that time. For vehicles that pass each other, use a loop of one-way lanes (out on one, back on the other) or two parallel lanes, with homes off the through lanes.`,
            values: lockupValues,
          }
        : { name: 'fleet lockups', status: 'pass', detail: 'No fleet locked up.', values: lockupValues },
    );

  // A station a track hands loads to should be at that track's end: loads jump
  // the gap otherwise (a station drawn along a line it is not connected to).
  const gaps: string[] = [];
  const at = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 };
  let handovers = 0;
  for (const t of sim.nodes) {
    if (!(t instanceof Track)) continue;
    const end = t.path.pointAt(t.length, at);
    const { x, y, z } = end;
    for (const e of t.exits) {
      if (e instanceof Track) {
        // A track takes loads on at its start: one drawn elsewhere makes them jump.
        handovers++;
        const s = e.path.pointAt(0, at);
        const d = Math.hypot(s.x - x, s.y - y, s.z - z);
        if (d > 0.1) gaps.push(`${e.id} starts ${past(d, 0.1)} m from the end of ${t.id}`);
      }
      // Equipment that takes loads at a point of its own (a stacker crane's P/D input, openflow3d/equipment-extra).
      const intake = (e as { inputPoint?: [number, number]; frame?: Frame }).inputPoint;
      if (intake && (e as { frame?: Frame }).frame) {
        handovers++;
        const o = toWorld((e as unknown as { frame: Frame }).frame, intake[0], 0, intake[1], at);
        const d = Math.hypot(o.x - x, o.z - z);
        if (d > 3) gaps.push(`${e.id} takes loads ${past(d, 3)} m from the end of ${t.id}`);
      }
      if (!(e instanceof Station)) continue;
      handovers++;
      const o = e.frame.origin;
      const d = Math.hypot(o.x - x, o.z - z);
      if (d > 3) gaps.push(`${e.id} is ${past(d, 3)} m from the end of ${t.id}`);
    }
  }
  // The other way round: a track a station, aisle, dock or other placed piece of
  // equipment puts its loads on should start where it hands them over (the
  // station itself, the end of an aisle's outfeed queue, a dock's unload point),
  // within the same 3 m as a station at a track's end.
  let outputs = 0;
  for (const n of sim.nodes) {
    const out = (n as { output?: unknown }).output;
    const frame = (n as { frame?: Frame }).frame;
    if (n instanceof Track || !(out instanceof Track) || !frame?.origin) continue;
    outputs++;
    const local: [number, number] =
      n instanceof StorageAisle ? [-(1.2 + 0.7 * (n.queueCapacity - 1)), 0] : n instanceof TruckDock ? (n['opts'].unloadTo ?? [1.4, 0]) : ((n as { outputPoint?: [number, number] }).outputPoint ?? [0, 0]);
    const o = toWorld(frame, local[0], 0, local[1], at);
    const s = out.path.pointAt(0, { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 });
    const d = Math.hypot(s.x - o.x, s.z - o.z);
    if (d > 3) gaps.push(`${out.id} starts ${past(d, 3)} m from ${n.id}, which puts loads on it`);
  }
  // Equipment that hands loads on at several places of its own (a tugger train's stops, openflow3d/equipment-extra).
  for (const n of sim.nodes) {
    const hs = (n as { handoffs?: () => { to: unknown; x: number; z: number }[] }).handoffs?.() ?? [];
    for (const h of hs) {
      if (!(h.to instanceof Track)) continue;
      outputs++;
      const s = h.to.path.pointAt(0, { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 });
      const d = Math.hypot(s.x - h.x, s.z - h.z);
      if (d > 3) gaps.push(`${h.to.id} starts ${past(d, 3)} m from where ${n.id} puts loads on it`);
    }
  }
  if (gaps.length)
    out.push({
      name: 'connected',
      status: 'warn',
      detail: `${gaps.join('; ')}: loads jump the gap. Start a track where the one feeding it ends, and an output track where its station, aisle or dock hands loads over; for stations along a line, cut the line at each station and add a spur to it (see docs/cookbook).`,
    });
  // Without output tracks the text is the first sentence alone, as before the output tracks were checked.
  else if (handovers || outputs)
    out.push({
      name: 'connected',
      status: 'pass',
      detail: [
        handovers ? 'Every track and station a conveyor feeds starts at that conveyor\'s end.' : '',
        outputs ? 'Every track a station, aisle or dock puts loads on starts where it hands them over.' : '',
      ].filter(Boolean).join(' '),
    });

  // Requests that pile up in equipment that serves them (a stacker crane's retrievals, openflow3d/equipment-extra):
  // demand above what it can do, or asking for stock that isn't there.
  const piled: string[] = [];
  for (const n of sim.nodes) {
    // Only a backlog() method counts: some core and operations nodes keep a `backlog` array instead.
    const fn = (n as { backlog?: unknown }).backlog;
    const b = typeof fn === 'function' ? (fn.call(n) as { what: string; count: number; served: number } | undefined) : undefined;
    if (b && b.count > Math.max(10, 0.05 * b.served)) piled.push(`${n.id} has ${b.count} ${b.what} waiting (${b.served} served)`);
  }
  if (piled.length)
    out.push({
      name: 'requests waiting',
      status: 'warn',
      detail: `${piled.join('; ')} at the end of the run: requests come faster than the equipment serves them, or ask for stock it doesn't hold. Lower the request rate, add equipment, or check its stock.`,
    });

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
 * check a model's queue against. `rate` must be 0 or more, `service` greater
 * than 0 and `servers` a whole number of at least 1 (each finite); throws naming
 * the argument otherwise, and throws if the queue is unstable. Computed with
 * the Erlang B recurrence, so it stays finite for any number of servers (no
 * a^c / c! to overflow).
 */
export function mmcReference(rate: number, service: number, servers: number): QueueReference {
  if (!(typeof rate === 'number' && Number.isFinite(rate) && rate >= 0)) throw new Error(`mmcReference: rate must be a finite number of arrivals per second, 0 or more, got ${String(rate)}`);
  if (!(typeof service === 'number' && Number.isFinite(service) && service > 0)) throw new Error(`mmcReference: service must be a finite mean service time in seconds, greater than 0, got ${String(service)}`);
  if (!(Number.isInteger(servers) && servers >= 1)) throw new Error(`mmcReference: servers must be a whole number, at least 1, got ${String(servers)}`);
  const c = servers;
  const a = rate * service; // offered load, in servers
  const rho = a / c;
  if (!(rho < 1)) throw new Error(`Unstable queue: utilisation ${r3(rho)} ≥ 1`);
  // Erlang B by its recurrence B(k) = a B(k−1) / (k + a B(k−1)), then Erlang C.
  let b = 1;
  for (let k = 1; k <= c; k++) b = (a * b) / (k + a * b);
  const pWait = b / (1 - rho * (1 - b));
  const Wq = (pWait * service) / (c * (1 - rho));
  const W = Wq + service;
  return { utilisation: rho, pWait, Wq, W, Lq: rate * Wq, L: rate * W };
}
