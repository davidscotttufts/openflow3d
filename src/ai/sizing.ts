// Sizing for people without a simulation team: say how much work arrives and
// how long one unit takes, and get back how many stations a line needs, with a
// scenario that shows it and a proof of the figures.
import { type Dist, checkDist, mean as distMean } from '../core/dist.js';
import { Simulation } from '../core/simulation.js';
import { buildScenario } from '../scenario/build.js';
import type { NodeSpec, ScenarioSpec } from '../scenario/spec.js';
import { runMeasured } from '../scenario/warmup.js';
import { FlowMonitor, sanityChecks } from './checks.js';
import { type Proof, proveScenario } from './proof.js';

/** What a line has to do, in the words of the person who needs it. */
export interface SizingBrief {
  /** Units arriving per hour in the busiest hour. */
  demandPerHour: number;
  /** Seconds of work per unit at a station: a number or a distribution. */
  processTime: Dist;
  /** The largest share of the time a station should be busy, 0.5 to 0.99. Default 0.85 (above that, queues grow fast and people have no slack). */
  maxUtilisation?: number;
  /** The most stations to consider. Default 24. */
  maxStations?: number;
  /** Simulated hours per run. Default 2. */
  hours?: number;
  /** Seeds per trial. Default [1, 2, 3]. */
  seeds?: number[];
  /** A name for the scenario. */
  name?: string;
}

/** One station count tried. */
export interface SizingTrial {
  stations: number;
  /** Units finished per hour, mean over the seeds. */
  throughput: number;
  /** The busiest station's busy share, mean over the seeds. */
  busiest: number;
  /** Whether it meets the brief on every seed. */
  meets: boolean;
  /** Why not, when it does not. */
  reason?: string;
}

export interface SizingResult {
  /** The fewest stations that meet the brief, or null when none up to `maxStations` does. */
  stations: number | null;
  /** The fewest stations the arithmetic allows: demand × process time ÷ the busy share allowed. */
  arithmetic: number;
  trials: SizingTrial[];
  /** The scenario with that many stations (with the most tried when none meets the brief). */
  scenario: ScenarioSpec;
  /** The proof of that scenario's figures (5 seeds). */
  proof: Proof;
  /** The answer in sentences, for someone who will not read the figures. */
  answer: string[];
}

const PITCH = 4;
/** The share of arrivals that may find the belt entry taken before a line counts as full. */
const TURNED_AWAY = 0.01;

/** "1 unit an hour", "2 units an hour". */
const perHour = (n: number) => `${n} unit${n === 1 ? '' : 's'} an hour`;
const r1 = (x: number) => Math.round(x * 10) / 10;

/**
 * The scenario behind a sizing: units arrive on a belt, each is sent to one of
 * `stations` stations on spurs along it (chosen at random, so the stations
 * share the work evenly), is worked on there, and leaves.
 */
export function sizingScenario(brief: SizingBrief, stations: number): ScenarioSpec {
  if (!(Number.isInteger(stations) && stations >= 1 && stations <= 200)) throw new Error(`sizingScenario: stations must be a whole number from 1 to 200, not ${String(stations)}`);
  const ids = Array.from({ length: stations }, (_, i) => `station${i + 1}`);
  const nodes: NodeSpec[] = [{ type: 'source', id: 'arrivals', output: 'line1', rate: brief.demandPerHour, load: { kind: 'carton', length: 0.5, width: 0.4, height: 0.3, dest: ids } }];
  for (let i = 0; i < stations; i++) {
    const x0 = i * PITCH;
    const x1 = x0 + PITCH;
    nodes.push({ type: 'track', id: `line${i + 1}`, path: { start: [x0, 0.8, 0], segments: [{ to: [x1, 0.8, 0] }] }, speed: 1.5, style: 'belt', exits: i + 1 < stations ? [`spur${i + 1}`, `line${i + 2}`] : [`spur${i + 1}`] });
    nodes.push({ type: 'track', id: `spur${i + 1}`, path: { start: [x1, 0.8, 0], segments: [{ to: [x1 + 1, 0.8, 1] }, { to: [x1 + 1, 0.8, 5] }] }, speed: 0.5, style: 'belt', exits: [ids[i]!] });
    nodes.push({ type: 'station', id: ids[i]!, position: [x1 + 1, 0.8, 5.6], yaw: 90, processTime: brief.processTime, output: 'done' });
  }
  nodes.push({ type: 'sink', id: 'done' });
  return {
    version: 1,
    name: brief.name ?? `${stations} station${stations > 1 ? 's' : ''} for ${perHour(brief.demandPerHour)}`,
    description: `Sizing model: ${brief.demandPerHour} units an hour arrive, each takes ${JSON.stringify(brief.processTime)} s at one of ${stations} stations.`,
    seed: 1,
    dt: 0.1,
    duration: Math.round((brief.hours ?? 2) * 3600),
    nodes,
    kpis: [
      { name: 'Units per hour', rate: 'done.consumed' },
      { name: 'Time in system (s)', mean: 'done.timeInSystem' },
    ],
  };
}

function checkBrief(b: SizingBrief): Required<Pick<SizingBrief, 'maxUtilisation' | 'maxStations' | 'hours' | 'seeds'>> {
  if (!b || typeof b !== 'object') throw new TypeError('sizeLine: give a brief { demandPerHour, processTime }');
  for (const k of Object.keys(b)) if (!['demandPerHour', 'processTime', 'maxUtilisation', 'maxStations', 'hours', 'seeds', 'name'].includes(k)) throw new Error(`sizeLine: unknown field "${k}" in the brief (it takes demandPerHour, processTime, maxUtilisation, maxStations, hours, seeds, name)`);
  if (!(typeof b.demandPerHour === 'number' && Number.isFinite(b.demandPerHour) && b.demandPerHour > 0 && b.demandPerHour <= 100_000)) throw new Error(`sizeLine: demandPerHour must be units per hour, more than 0 and at most 100,000, not ${typeof b.demandPerHour === 'string' ? `the text "${b.demandPerHour}"` : String(b.demandPerHour)}`);
  const bad = typeof b.processTime === 'number' ? (b.processTime > 0 ? null : 'must be more than 0') : b.processTime === undefined ? 'is required' : checkDist(b.processTime, { nonNegative: true });
  if (bad) throw new Error(`sizeLine: processTime (seconds per unit) ${bad}`);
  if (!(distMean(b.processTime) > 0)) throw new Error('sizeLine: processTime must have a mean above 0 seconds');
  const maxUtilisation = b.maxUtilisation ?? 0.85;
  if (!(maxUtilisation >= 0.5 && maxUtilisation <= 0.99)) throw new Error(`sizeLine: maxUtilisation must be a share from 0.5 to 0.99, not ${String(b.maxUtilisation)}`);
  const maxStations = b.maxStations ?? 24;
  if (!(Number.isInteger(maxStations) && maxStations >= 1 && maxStations <= 200)) throw new Error(`sizeLine: maxStations must be a whole number from 1 to 200, not ${String(b.maxStations)}`);
  const hours = b.hours ?? 2;
  if (!(hours >= 0.5 && hours <= 24)) throw new Error(`sizeLine: hours must be from 0.5 to 24, not ${String(b.hours)}`);
  const seeds = b.seeds ?? [1, 2, 3];
  if (!Array.isArray(seeds) || !seeds.length || seeds.length > 20 || seeds.some((s) => !Number.isInteger(s) || s < 0) || new Set(seeds).size !== seeds.length) throw new Error('sizeLine: seeds must be 1 to 20 distinct whole numbers');
  return { maxUtilisation, maxStations, hours, seeds };
}

function trial(brief: SizingBrief, stations: number, seeds: number[], maxUtilisation: number): SizingTrial {
  const spec = sizingScenario(brief, stations);
  const duration = spec.duration!;
  const warmup = Math.round(duration * 0.1);
  let throughput = 0;
  let busiest = 0;
  // The busy limit holds on every seed, not on the mean: the worst seed and its share.
  let worst = { seed: seeds[0]!, share: 0 };
  const reasons: string[] = [];
  for (const seed of seeds) {
    const sim = new Simulation({ seed, dt: spec.dt });
    const built = buildScenario(sim, spec);
    const monitor = new FlowMonitor(sim);
    const v = runMeasured(sim, built, built.kpis, duration, warmup);
    throughput += v[0]! / seeds.length;
    const top = Math.max(...built.stations.map((st) => st.utilisation()));
    busiest += top / seeds.length;
    if (top > worst.share) worst = { seed, share: top };
    for (const c of sanityChecks(sim, monitor)) {
      // Two arrivals in the same instant cannot both step onto a belt: a few turned away is not a full line.
      if (c.name === 'arrivals turned away' && c.status !== 'pass') {
        const turned = Object.values(c.values ?? {}).reduce((a, x) => a + x, 0);
        if (turned > TURNED_AWAY * (sim.loadsCreated + turned) && !reasons.includes(c.name)) reasons.push(c.name);
        continue;
      }
      if ((c.name === 'keeping up' || c.name === 'overloaded') && c.status !== 'pass' && c.status !== 'skip' && !reasons.includes(c.name)) reasons.push(c.name);
      if (c.status === 'fail' && !reasons.includes(c.name)) reasons.push(c.name);
    }
  }
  const why: string[] = [];
  if (reasons.includes('arrivals turned away')) why.push('arrivals found the line full');
  if (reasons.includes('keeping up') || reasons.includes('overloaded')) why.push('work piles up faster than it is done');
  for (const r of reasons) if (!['arrivals turned away', 'keeping up', 'overloaded'].includes(r)) why.push(`the check "${r}" failed`);
  // Arrivals are random: over the measured hours a count of E units varies by about √E. At 1 or 2 units an
  // hour that is most of the count, so a shortfall must also be more than three times that to count.
  const expected = (brief.demandPerHour * (duration - warmup) * seeds.length) / 3600;
  const short = ((brief.demandPerHour - throughput) * (duration - warmup) * seeds.length) / 3600;
  if (throughput < 0.97 * brief.demandPerHour && short > 3 * Math.sqrt(expected) && !why.length) why.push(`only ${r1(throughput)} of ${perHour(brief.demandPerHour)} get through`);
  if (worst.share > maxUtilisation && !why.length) why.push(`on seed ${worst.seed} the busiest station is busy ${Number((worst.share * 100).toPrecision(4))}% of the time, above the ${Math.round(maxUtilisation * 100)}% allowed`);
  return { stations, throughput: r1(throughput), busiest: Math.round(busiest * 1000) / 1000, meets: !why.length, ...(why.length ? { reason: why.join('; ') } : {}) };
}

/**
 * How many stations does a line need? Starts at the fewest the arithmetic
 * allows (demand × process time ÷ the busy share allowed) and adds stations
 * until a simulated line takes the demand on every seed: nothing turned away,
 * no backlog growing, no station busier than allowed. The answer comes with
 * its scenario and a proof of its figures. Deterministic.
 */
export function sizeLine(brief: SizingBrief): SizingResult {
  const { maxUtilisation, maxStations, seeds } = checkBrief(brief);
  const s = distMean(brief.processTime);
  const arithmetic = Math.max(1, Math.ceil((brief.demandPerHour * s) / 3600 / maxUtilisation));
  const trials: SizingTrial[] = [];
  let found: number | null = null;
  for (let n = Math.min(arithmetic, maxStations); n <= maxStations; n++) {
    const t = trial(brief, n, seeds, maxUtilisation);
    trials.push(t);
    if (t.meets) {
      found = n;
      break;
    }
  }
  const shown = found ?? trials[trials.length - 1]!.stations;
  const scenario = sizingScenario(brief, shown);
  const proof = proveScenario(scenario, { seeds: [1, 2, 3, 4, 5], warmup: Math.round(scenario.duration! * 0.1) });
  const last = trials[trials.length - 1]!;
  const answer: string[] = [];
  if (found === null) {
    answer.push(`No line of up to ${maxStations} station${maxStations > 1 ? 's' : ''} takes ${perHour(brief.demandPerHour)} at ${r1(s)} s each: with ${last.stations}, ${last.reason}.`);
    answer.push(arithmetic > maxStations ? `The arithmetic alone needs ${arithmetic} stations (${brief.demandPerHour} × ${r1(s)} s ÷ 3600 ÷ ${Math.round(maxUtilisation * 100)}%). Raise maxStations, shorten the process time, or split the demand over two lines.` : 'The stations have the time, so something else limits the line: look at the conveyor feeding them.');
  } else {
    answer.push(`You need ${found} station${found > 1 ? 's' : ''} for ${perHour(brief.demandPerHour)} at ${r1(s)} s each.`);
    answer.push(`With ${found}, the line finishes ${perHour(last.throughput)} and the busiest station works ${Math.round(last.busiest * 100)}% of the time.`);
    if (found > arithmetic) answer.push(`Arithmetic alone says ${arithmetic}; the simulation needs ${found - arithmetic} more, because work does not arrive evenly: ${trials[trials.length - 2]?.reason ?? 'queues build up'} with ${found - 1}.`);
    else answer.push(`That is also the fewest the arithmetic allows (${brief.demandPerHour} × ${r1(s)} s ÷ 3600 ÷ ${Math.round(maxUtilisation * 100)}% = ${r1((brief.demandPerHour * s) / 3600 / maxUtilisation)}).`);
    if (found > 1) answer.push(`One station down leaves ${found - 1}, which ${trials.some((t) => t.stations === found! - 1 && !t.meets) ? 'does not take the demand' : 'was not tried'}: plan cover for breaks and absences.`);
  }
  answer.push(proof.verdict === 'pass' ? 'Every check of the model passed.' : proof.verdict === 'warn' ? `The model's checks passed with caveats: ${proof.checks.filter((c) => c.status === 'warn').map((c) => c.name).join(', ')}.` : `A check of the model failed (${proof.checks.filter((c) => c.status === 'fail').map((c) => c.name).join(', ')}): do not use these figures.`);
  answer.push('This sizes the stations only. It assumes units are shared evenly between stations, and it does not model shifts, breakdowns or what happens upstream and downstream.');
  return { stations: found, arithmetic, trials, scenario, proof, answer };
}
