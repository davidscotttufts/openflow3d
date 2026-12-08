// Capacity sweeps: run a model at a range of offered loads (and several seeds),
// and find where achieved throughput stops keeping up — the knee — and which
// resource is busiest there.

/** What one run at one offered load reports. */
export interface SweepSample {
  /** Achieved throughput, in the same unit as the offered load (e.g. orders/h). */
  throughput: number;
  /** Busy share (0–1) of each resource worth naming as a bottleneck. */
  utilisation?: Record<string, number>;
  /** Any other figures to average per load (order time, queue length…). */
  values?: Record<string, number>;
}

export interface SweepOptions {
  /** Offered loads to try, increasing (e.g. orders/h). */
  loads: number[];
  /** Seeds (replications) per load. Default [1, 2, 3]. */
  seeds?: number[];
  /** Run the model once. May return a promise (a worker pool), so runs go in parallel. */
  run: (load: number, seed: number) => SweepSample | Promise<SweepSample>;
  /** Throughput at or above this share of the offered load counts as keeping up. Default 0.95. */
  keepUp?: number;
}

/** Mean and range over the seeds. */
export interface Spread {
  mean: number;
  min: number;
  max: number;
}

export interface SweepPoint {
  load: number;
  throughput: Spread;
  /** Mean throughput ÷ offered load. */
  ratio: number;
  /** Mean busy share per resource. */
  utilisation: Record<string, number>;
  values: Record<string, Spread>;
  /** The busiest resource at this load, if any were reported. */
  busiest: string | null;
  /** Mean throughput kept up with the offered load (ratio ≥ keepUp). */
  keepsUp: boolean;
}

export interface SweepResult {
  points: SweepPoint[];
  /** The highest offered load that is still kept up with, or null if even the lowest is not. */
  knee: number | null;
  /** The highest mean throughput seen: what the system can do at most, within the loads tried. */
  capacity: number;
  /** The busiest resource at the first load that is not kept up with (else at the highest load): the likely bottleneck. */
  binding: string | null;
}

const spread = (xs: number[]): Spread => ({
  mean: xs.reduce((s, x) => s + x, 0) / (xs.length || 1),
  min: Math.min(...xs),
  max: Math.max(...xs),
});

/**
 * Run `run` at every load × seed (all started at once, so a worker pool runs
 * them in parallel) and summarise. Deterministic when `run` is.
 *
 * ```ts
 * const pool = new ScenarioPool(() => new Worker('openflow3d-worker.js'));
 * const result = await capacitySweep({
 *   loads: [200, 400, 600, 800],
 *   run: async (rate, seed) => {
 *     const r = await pool.run(withRate(spec, rate), { seed, duration: 4 * 3600 });
 *     const kpi = (n: string) => r.kpis.find((k) => k.name === n)!.value;
 *     return { throughput: kpi('Orders/h'), utilisation: { stations: kpi('Station use'), lifts: kpi('Lift use') } };
 *   },
 * });
 * ```
 */
export async function capacitySweep(opts: SweepOptions): Promise<SweepResult> {
  const seeds = opts.seeds?.length ? opts.seeds : [1, 2, 3];
  const keepUp = opts.keepUp ?? 0.95;
  const loads = [...opts.loads].sort((a, b) => a - b);
  const samples = await Promise.all(loads.map((load) => Promise.all(seeds.map((seed) => opts.run(load, seed)))));
  const points: SweepPoint[] = loads.map((load, i) => {
    const runs = samples[i]!;
    const throughput = spread(runs.map((r) => r.throughput));
    const utilisation: Record<string, number> = {};
    const names = new Set(runs.flatMap((r) => Object.keys(r.utilisation ?? {})));
    for (const n of names) utilisation[n] = spread(runs.map((r) => r.utilisation?.[n] ?? 0)).mean;
    const values: Record<string, Spread> = {};
    const vnames = new Set(runs.flatMap((r) => Object.keys(r.values ?? {})));
    for (const n of vnames) values[n] = spread(runs.map((r) => r.values?.[n] ?? 0));
    let busiest: string | null = null;
    for (const n of names) if (busiest === null || utilisation[n]! > utilisation[busiest]!) busiest = n;
    const ratio = load > 0 ? throughput.mean / load : 1;
    return { load, throughput, ratio, utilisation, values, busiest, keepsUp: ratio >= keepUp };
  });
  let knee: number | null = null;
  for (const p of points) {
    if (!p.keepsUp) break;
    knee = p.load;
  }
  const capacity = Math.max(0, ...points.map((p) => p.throughput.mean));
  const firstShort = points.find((p) => !p.keepsUp) ?? points[points.length - 1];
  return { points, knee, capacity, binding: firstShort?.busiest ?? null };
}
