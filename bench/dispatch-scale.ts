// Learned dispatch at 10, 25 and 50 vehicles: does the gain of bench/dispatch.ts
// survive at fleet scale?
//
//   npx tsx bench/dispatch-scale.ts                      (a table, every size and traffic mode)
//   npx tsx bench/dispatch-scale.ts --json               (the same, as JSON)
//   npx tsx bench/dispatch-scale.ts --quick --json       (CI-sized: 10 vehicles, short runs)
//   npx tsx bench/dispatch-scale.ts --json --size 25 --traffic pibt   (one cell)
//
// Invented layouts: a grid of two-way lanes, 3 m apart, sized for the fleet
// (about four waypoints per vehicle). Pickups sit in the left part of the grid
// at different distances from the drop-offs on the right edge, with three
// arrival rates (the busiest pickups get four times the loads of the quietest).
// Each pickup's loads go to one drop-off. Demand is set a little above what
// the built-in rule delivers, so the fleet is busy and dispatch can matter.
//
// For each size and traffic mode (waypoint reservation and PIBT):
// 1. train fleet.linear weights over (distance, oldest wait, waiting,
//    unclaimed) with CMA-ES on the training seeds, maximising loads delivered;
// 2. run the built-in rule, the trained weights and a null control on the
//    held-out seeds. The null control is fleet.random (the oldest load goes to
//    a random free vehicle), as in bench/dispatch.ts: a policy with nothing
//    learned in it. The trained weights in another order ("shuffled") are
//    reported too, to show whether the gain comes from what was learned or
//    from any policy that differs from the rule.
// Runs are paired by seed with common random numbers (separate streams, the
// default), so each difference is per seed and its 95% interval is Student t
// over the held-out seeds. Deterministic: a fixed seed list and a fixed
// optimiser seed.
import { optimize, type DecisionVariable } from '../src/ai/index.js';
import { Fleet, Simulation } from '../src/core/index.js';
import { buildScenario, summarize } from '../src/scenario/index.js';

type Json = Record<string, unknown>;
export type Traffic = 'reserve' | 'pibt';
export type Size = 10 | 25 | 50;

/** One layout per fleet size. Demand (loads/h over all pickups) is an assumed figure, set a little above what the built-in rule delivers. */
export const LAYOUTS: Record<Size, { cols: number; rows: number; pickups: number; dropoffs: number; demand: number }> = {
  10: { cols: 8, rows: 5, pickups: 6, dropoffs: 2, demand: 620 },
  25: { cols: 12, rows: 8, pickups: 12, dropoffs: 4, demand: 1050 },
  50: { cols: 16, rows: 12, pickups: 20, dropoffs: 6, demand: 1000 },
};

/** Arrival weights cycled over the pickups: the busiest get 4 times the loads of the quietest. */
const WEIGHTS = [4, 1, 2];
const SPACING = 3;

/** The grid scenario for a fleet of `vehicles`, with the built-in rule and the given traffic mode. `demand` overrides the layout's. */
export function scaleScenario(vehicles: Size, traffic: Traffic = 'reserve', demand?: number): Json {
  const L = LAYOUTS[vehicles];
  if (!L) throw new Error(`dispatch-scale: vehicles must be 10, 25 or 50, not ${vehicles}`);
  const total = demand ?? L.demand;
  if (!(total > 0)) throw new Error(`dispatch-scale: demand must be > 0 loads/h, not ${total}`);
  const { cols: C, rows: R } = L;
  const wp: Record<string, number[]> = {};
  const lanes: [string, string][] = [];
  const id = (x: number, z: number) => `w${x}_${z}`;
  for (let x = 0; x < C; x++)
    for (let z = 0; z < R; z++) {
      wp[id(x, z)] = [x * SPACING, 0, z * SPACING];
      if (x) lanes.push([id(x - 1, z), id(x, z)]);
      if (z) lanes.push([id(x, z - 1), id(x, z)]);
    }
  // Drop-offs on the right edge, spread over the rows.
  const drops = Array.from({ length: L.dropoffs }, (_, k) => id(C - 1, Math.floor(((k + 0.5) * R) / L.dropoffs)));
  // Pickups in the left 60% of the columns, spread by a golden-ratio sequence (near and far from the drop-offs).
  const used = new Set(drops);
  const leftCols = Math.max(1, Math.floor(C * 0.6));
  const picks: string[] = [];
  for (let i = 0; i < L.pickups; i++) {
    let x = Math.floor(((i * 0.6180339887) % 1) * leftCols);
    let z = Math.floor(((i + 0.5) * R) / L.pickups);
    while (used.has(id(x, z))) {
      x = (x + 1) % leftCols;
      if (x === 0) z = (z + 1) % R;
    }
    used.add(id(x, z));
    picks.push(id(x, z));
  }
  // Homes: the free waypoints nearest the middle column.
  const mid = (C - 1) / 2;
  const free = Object.keys(wp).filter((w) => !used.has(w));
  const col = (w: string) => Number(w.slice(1, w.indexOf('_')));
  const row = (w: string) => Number(w.slice(w.indexOf('_') + 1));
  free.sort((a, b) => Math.abs(col(a) - mid) - Math.abs(col(b) - mid) || col(a) - col(b) || row(a) - row(b));
  const homes = free.slice(0, vehicles);
  const sumW = picks.reduce((a, _, i) => a + WEIGHTS[i % WEIGHTS.length]!, 0);
  return {
    version: 1,
    dt: 0.1,
    duration: 3600,
    nodes: [
      ...picks.map((_, i) => ({ type: 'source', id: `in${i}`, output: `p${i}`, rate: (total * WEIGHTS[i % WEIGHTS.length]!) / sumW, load: { dest: `out${i % L.dropoffs}` } })),
      {
        type: 'fleet',
        id: 'amr',
        vehicles,
        speed: 1.5,
        handlingTime: 4,
        traffic,
        waypoints: wp,
        lanes,
        homes,
        pickups: picks.map((at, i) => ({ id: `p${i}`, at, capacity: 8 })),
        dropoffs: drops.map((at, k) => ({ id: `d${k}`, at, output: `out${k}` })),
      },
      ...drops.map((_, k) => ({ type: 'sink', id: `out${k}` })),
    ],
    kpis: drops.map((_, k) => ({ name: `out${k} / h`, rate: `out${k}.consumed` })),
  };
}

/** The feature scale of fleet.linear, as in bench/dispatch.ts: distance, oldest wait, waiting, unclaimed. */
export const SCALE = [0.05, 0.005, 0.2, 0.2];
export const linear = (weights: number[]) => ({ name: 'fleet.linear', params: { weights, scale: SCALE } });

/** A copy with the fleet's policy set. */
export function withPolicy(s: Json, policy: unknown): Json {
  const c = structuredClone(s);
  (c.nodes as Json[]).find((n) => n.id === 'amr')!.policy = policy;
  return c;
}

/** Loads per hour over every sink, from a run's KPI values. */
const delivered = (k: Record<string, number>) => Object.entries(k).reduce((a, [n, v]) => (n.endsWith(' / h') ? a + v : a), 0);

export interface StudyConfig {
  trainSeeds: number[];
  heldOut: number[];
  /** Seconds per run. */
  duration: number;
  /** CMA-ES runs in total (candidates × training seeds). */
  budget: number;
  /** The optimiser's own seed. */
  optimiserSeed: number;
}

/** The full study's settings. Scaled down from bench/dispatch.ts (5 training seeds, 600 runs, 30 held-out seeds, 4 h runs) so the slowest cell (50 vehicles, PIBT) stays under 20 minutes on a shared laptop. */
export const FULL: StudyConfig = { trainSeeds: [1, 2, 3], heldOut: Array.from({ length: 20 }, (_, i) => 101 + i), duration: 3600, budget: 300, optimiserSeed: 1 };
/** CI-sized: a few short runs, enough to check the shape and determinism, not the figures. */
export const QUICK: StudyConfig = { trainSeeds: [1, 2], heldOut: [101, 102, 103], duration: 600, budget: 16, optimiserSeed: 1 };

/** What one held-out run gave. */
export interface RunStats {
  /** Loads delivered per hour. */
  perHour: number;
  /** Loads offered per hour (created at the sources, plus arrivals dropped because a pickup was full). */
  offeredPerHour: number;
  /** Share of vehicle time spent busy (on the way to a pickup or drop-off, or handling). */
  busy: number;
  /** Share of vehicle time on the way to a pickup or drop-off spent standing still. */
  stillShare: number;
  /** Longest time (s) one vehicle on its way to a pickup or drop-off stood still. */
  still: number;
  /** Longest time (s) in which no vehicle started a move (fleet-wide). */
  stall: number;
  /** Lockups the fleet detected (`amr.deadlocks`). */
  lockups: number;
}

/** Run one scenario on one seed and measure throughput, standstills and lockups. */
export function measuredRun(s: Json, seed: number, duration: number): RunStats {
  const sim = new Simulation({ seed, dt: s.dt as number });
  sim.on('warning', () => {}); // lockup warnings are counted, not printed
  const built = buildScenario(sim, s);
  const fleet = built.equipment.find((e): e is Fleet => e instanceof Fleet)!;
  let lastMoves = 0;
  let lastMoveAt = 0;
  let stall = 0;
  let still = 0;
  let busySteps = 0;
  let wayVehicleSteps = 0;
  let stillVehicleSteps = 0;
  let steps = 0;
  const since = new Map<number, number>();
  const prevAt = new Map<number, string>();
  sim.add({
    step() {
      steps++;
      for (const v of fleet.vehicles) {
        const onWay = v.state === 'toPickup' || v.state === 'toDropoff';
        if (v.state !== 'idle' && v.state !== 'parking') busySteps++;
        const at = `${v.pos.x},${v.pos.z}`;
        const prev = since.get(v.index);
        const stood = prevAt.get(v.index) === at;
        if (onWay) {
          wayVehicleSteps++;
          if (stood) stillVehicleSteps++;
        }
        if (!onWay || !stood || prev === undefined) {
          since.set(v.index, sim.time);
          prevAt.set(v.index, at);
        } else still = Math.max(still, sim.time - prev);
      }
      const m = sim.metrics.count('amr.moves');
      if (m !== lastMoves) {
        lastMoves = m;
        lastMoveAt = sim.time;
      } else stall = Math.max(stall, sim.time - lastMoveAt);
    },
  });
  sim.run(duration);
  const hours = duration / 3600;
  let out = 0;
  let offered = 0;
  for (const n of s.nodes as Json[]) {
    if (n.type === 'sink') out += sim.metrics.count(`${n.id}.consumed`);
    if (n.type === 'source') offered += (built.nodes.get(n.id as string) as unknown as { count: number }).count + sim.metrics.count(`${n.id}.blocked`);
  }
  return {
    perHour: out / hours,
    offeredPerHour: offered / hours,
    busy: busySteps / Math.max(1, steps * fleet.vehicles.length),
    stillShare: stillVehicleSteps / Math.max(1, wayVehicleSteps),
    still,
    stall,
    lockups: sim.metrics.count('amr.deadlocks'),
  };
}

/** A paired difference (variant − base) over the held-out seeds, with its 95% interval. */
export interface Paired {
  base: number;
  variant: number;
  diff: number;
  low: number;
  high: number;
  /** The interval excludes zero (the same rule as pairedComparison). */
  significant: boolean;
  /** Seeds where the variant delivered more, less. */
  better: number;
  worse: number;
}

export function paired(base: readonly number[], variant: readonly number[]): Paired {
  const d = variant.map((v, i) => v - base[i]!);
  const s = summarize(d);
  const n = d.length;
  return {
    base: summarize(base).mean,
    variant: summarize(variant).mean,
    diff: s.mean,
    low: s.low,
    high: s.high,
    significant: n > 1 && !(n === 2 && s.sd === 0) && (s.low > 0 || s.high < 0),
    better: d.filter((x) => x > 0).length,
    worse: d.filter((x) => x < 0).length,
  };
}

/** Means and worst cases of an arm's held-out runs. */
export interface ArmSummary {
  perHour: number;
  offeredPerHour: number;
  busy: number;
  stillShare: number;
  /** Longest single-vehicle standstill over all held-out seeds (s). */
  stillMax: number;
  /** Longest fleet-wide stall over all held-out seeds (s). */
  stallMax: number;
  /** Lockups over all held-out seeds. */
  lockups: number;
  /** Loads/h per held-out seed, in seed order. */
  perSeed: number[];
}

function armSummary(runs: RunStats[]): ArmSummary {
  const mean = (f: (r: RunStats) => number) => runs.reduce((a, r) => a + f(r), 0) / runs.length;
  return {
    perHour: mean((r) => r.perHour),
    offeredPerHour: mean((r) => r.offeredPerHour),
    busy: mean((r) => r.busy),
    stillShare: mean((r) => r.stillShare),
    stillMax: Math.max(...runs.map((r) => r.still)),
    stallMax: Math.max(...runs.map((r) => r.stall)),
    lockups: runs.reduce((a, r) => a + r.lockups, 0),
    perSeed: runs.map((r) => r.perHour),
  };
}

export interface ScaleRow {
  vehicles: Size;
  traffic: Traffic;
  /** Trained fleet.linear weights (distance, oldest wait, waiting, unclaimed). */
  weights: number[];
  /** Training: runs used, the best candidate's mean loads/h on the training seeds, and the rule's on the same seeds. */
  training: { runs: number; generations: number; bestPerHour: number; rulePerHour: number };
  rule: ArmSummary;
  trained: ArmSummary;
  /** The null control: fleet.random. */
  nullControl: ArmSummary;
  /** The trained weights in another order: [w3, w0, w1, w2]. */
  shuffled: ArmSummary;
  /** Paired differences in loads/h against the rule (variant − rule). */
  trainedVsRule: Paired;
  nullVsRule: Paired;
  shuffledVsRule: Paired;
  /** Paired difference in the share of time on the way spent standing still (trained − rule). */
  stillShareTrainedVsRule: Paired;
}

/** One cell of the study: train on the training seeds, then compare with the rule on the held-out seeds. */
export function studyCell(vehicles: Size, traffic: Traffic, cfg: StudyConfig): ScaleRow {
  const s = scaleScenario(vehicles, traffic);
  const vars: DecisionVariable[] = [0, 1, 2, 3].map((i) => ({ name: `w${i}`, path: `nodes[id=amr].policy.params.weights.${i}`, min: -5, max: 5 }));
    const r = optimize(withPolicy(s, linear([-1, 0, 0, 0])), vars, { seeds: cfg.trainSeeds, duration: cfg.duration, objective: delivered, maximize: true, budget: cfg.budget, seed: cfg.optimiserSeed });
  const weights = [0, 1, 2, 3].map((i) => r.best.values[`w${i}`] as number);
  const arm = (sc: Json) => cfg.heldOut.map((seed) => measuredRun(sc, seed, cfg.duration));
  const rule = arm(s);
  const ruleTrain = cfg.trainSeeds.map((seed) => measuredRun(s, seed, cfg.duration).perHour);
  const trained = arm(withPolicy(s, linear(weights)));
  const nul = arm(withPolicy(s, 'fleet.random'));
  const shuffledW = [weights[3]!, weights[0]!, weights[1]!, weights[2]!];
  const shuffled = arm(withPolicy(s, linear(shuffledW)));
  const ph = (x: RunStats[]) => x.map((y) => y.perHour);
  return {
    vehicles,
    traffic,
    weights,
    training: { runs: r.history.length * cfg.trainSeeds.length, generations: r.generations, bestPerHour: r.best.objective.mean, rulePerHour: ruleTrain.reduce((a, x) => a + x, 0) / ruleTrain.length },
    rule: armSummary(rule),
    trained: armSummary(trained),
    nullControl: armSummary(nul),
    shuffled: armSummary(shuffled),
    trainedVsRule: paired(ph(rule), ph(trained)),
    nullVsRule: paired(ph(rule), ph(nul)),
    shuffledVsRule: paired(ph(rule), ph(shuffled)),
    stillShareTrainedVsRule: paired(
      rule.map((x) => x.stillShare),
      trained.map((x) => x.stillShare),
    ),
  };
}

export interface ScaleStudy {
  config: StudyConfig;
  rows: ScaleRow[];
}

/** The study over the given sizes and traffic modes. */
export function scaleStudy(cfg: StudyConfig, sizes: Size[] = [10, 25, 50], traffics: Traffic[] = ['reserve', 'pibt']): ScaleStudy {
  const rows: ScaleRow[] = [];
  for (const v of sizes) for (const t of traffics) rows.push(studyCell(v, t, cfg));
  return { config: cfg, rows };
}

/** Parse the command line: --json, --quick, --size 10|25|50 (repeatable), --traffic reserve|pibt (repeatable). */
export function parseArgs(args: readonly string[]): { json: boolean; quick: boolean; sizes: Size[]; traffics: Traffic[] } {
  const sizes: Size[] = [];
  const traffics: Traffic[] = [];
  let json = false;
  let quick = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === '--json') json = true;
    else if (a === '--quick') quick = true;
    else if (a === '--size') {
      const v = Number(args[++i]);
      if (v !== 10 && v !== 25 && v !== 50) throw new Error(`dispatch-scale: --size must be 10, 25 or 50, not ${JSON.stringify(args[i])}`);
      sizes.push(v);
    } else if (a === '--traffic') {
      const t = args[++i];
      if (t !== 'reserve' && t !== 'pibt') throw new Error(`dispatch-scale: --traffic must be reserve or pibt, not ${JSON.stringify(t)}`);
      traffics.push(t);
    } else throw new Error(`dispatch-scale: unknown argument ${JSON.stringify(a)} (use --json, --quick, --size 10|25|50, --traffic reserve|pibt)`);
  }
  return { json, quick, sizes: sizes.length ? sizes : quick ? [10] : [10, 25, 50], traffics: traffics.length ? traffics : ['reserve', 'pibt'] };
}

const argv = (globalThis as { process?: { argv: string[] } }).process?.argv ?? [];
if (import.meta.url === `file://${argv[1]}`) {
  const o = parseArgs(argv.slice(2));
  const study = scaleStudy(o.quick ? QUICK : FULL, o.sizes, o.traffics);
  if (o.json) console.log(JSON.stringify(study));
  else {
    const f = (x: number) => x.toFixed(1);
    const p = (d: Paired) => `${d.diff >= 0 ? '+' : ''}${f(d.diff)} [${f(d.low)}, ${f(d.high)}]${d.significant ? ' significant' : ''}`;
    for (const r of study.rows) {
      console.log(`\n${r.vehicles} vehicles, ${r.traffic}: weights ${JSON.stringify(r.weights.map((x) => +x.toFixed(3)))}, offered ${f(r.rule.offeredPerHour)} loads/h, rule busy ${(r.rule.busy * 100).toFixed(0)}%`);
      console.log(`  training seeds: rule ${f(r.training.rulePerHour)}, trained ${f(r.training.bestPerHour)} loads/h (${r.training.runs} runs)`);
      console.log(`  held-out seeds: rule ${f(r.rule.perHour)}, trained ${f(r.trained.perHour)} loads/h: ${p(r.trainedVsRule)} (${r.trainedVsRule.better} better, ${r.trainedVsRule.worse} worse)`);
      console.log(`  null control (fleet.random) ${p(r.nullVsRule)}; shuffled weights ${p(r.shuffledVsRule)}`);
      console.log(`  standing still on the way: rule ${(r.rule.stillShare * 100).toFixed(1)}%, trained ${(r.trained.stillShare * 100).toFixed(1)}%; longest ${f(r.rule.stillMax)} s / ${f(r.trained.stillMax)} s; fleet-wide stall ${f(r.rule.stallMax)} s / ${f(r.trained.stallMax)} s; lockups ${r.rule.lockups} / ${r.trained.lockups}`);
    }
  }
}
