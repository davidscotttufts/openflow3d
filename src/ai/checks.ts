import { busyTotals } from '../core/bottleneck.js';
import { Sink } from '../core/equipment/sink.js';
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

/**
 * Sanity checks on a finished run, for people and assistants who build
 * scenarios: are loads conserved, does Little's law hold, is the system
 * keeping up, are utilisations and KPIs in range, does every sink receive
 * anything. Start `monitor` at time 0, before the run, for the conservation and
 * Little's-law checks.
 */
export function sanityChecks(sim: Simulation, monitor: FlowMonitor, kpis: Record<string, number> = {}): SanityCheck[] {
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
  if (w.length >= 9) {
    const third = Math.floor(w.length / 3);
    const mean = (a: [number, number][]) => a.reduce((s, x) => s + x[1], 0) / a.length;
    const mid = mean(w.slice(third, 2 * third));
    const end = mean(w.slice(2 * third));
    const growing = end > mid * 1.25 && end - mid > 10;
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

  // KPIs finite.
  const bad = Object.entries(kpis).filter(([, v]) => !Number.isFinite(v));
  out.push(
    bad.length
      ? { name: 'KPIs', status: 'fail', detail: `Not a finite number: ${bad.map(([k]) => k).join(', ')}.` }
      : { name: 'KPIs', status: 'pass', detail: `${Object.keys(kpis).length} KPIs are finite numbers.` },
  );

  // Every sink receives something.
  const idle = sinks.filter((s) => !sim.metrics.count(`${s.id}.consumed`));
  if (sinks.length)
    out.push(
      idle.length
        ? { name: 'sinks reached', status: 'warn', detail: `Nothing reached ${idle.map((s) => s.id).join(', ')}: check routing, demand and the run length.` }
        : { name: 'sinks reached', status: 'pass', detail: `All ${sinks.length} sinks received loads.` },
    );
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
