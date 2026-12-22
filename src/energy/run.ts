// Energy of whole runs: a scenario run with a meter, several seeds, and two
// sets of runs compared seed by seed.
import { assertKnownKeys } from '../core/keys.js';
import { Simulation } from '../core/simulation.js';
import { buildOperations } from '../operations/build.js';
import { buildScenario } from '../scenario/build.js';
import { checkDuration, checkLevel, checkSeed, checkSeeds, checkStreams } from '../scenario/options.js';
import { pairResults, type PairedDifference } from '../scenario/replicate.js';
import type { ScenarioSpec } from '../scenario/spec.js';
import { counterOwners, defaultCounters, recordEnergy, type EnergyReport, type RecordEnergyOptions } from './meter.js';

export interface EnergyRunOptions extends RecordEnergyOptions {
  /** How the site is run (an operations file), as `buildOperations` takes it. */
  operations?: unknown;
  /** Default: the scenario's seed. */
  seed?: number;
  /** Seconds to run. Default: the scenario's duration, else 3600. */
  duration?: number;
  /** Random streams, as `Simulation` takes them. Default: the scenario's. */
  streams?: 'shared' | 'separate';
}

/** One run's energy, with the scenario's KPIs. */
export interface EnergyRun {
  scenario: string | null;
  seed: number;
  duration: number;
  /** The scenario's (and the operations file's) KPIs at the end. */
  kpis: Record<string, number>;
  report: EnergyReport;
}

const RUN_KEYS = ['operations', 'seed', 'duration', 'streams', 'model', 'interval', 'startHour', 'carbon', 'price', 'currency', 'counts', 'fleetKinds'];

/**
 * Build a scenario (with its operations file, if given), run it with an energy
 * meter, and return the energy report and the KPIs. Deterministic: the same
 * scenario, seed and model always give the same figures.
 */
export function energyOfScenario(scenario: unknown, opts: EnergyRunOptions = {}): EnergyRun {
  const who = 'energyOfScenario';
  if (!opts || typeof opts !== 'object' || Array.isArray(opts)) throw new TypeError(`${who}: options must be an object`);
  assertKnownKeys(opts, RUN_KEYS, who);
  if (opts.seed !== undefined) checkSeed(opts.seed, who);
  checkDuration(opts.duration, who);
  checkStreams(opts.streams, who);
  const { operations, seed, duration, streams, ...energy } = opts;
  const spec = scenario as ScenarioSpec;
  const sim = new Simulation({ seed: seed ?? spec?.seed, dt: spec?.dt, streams: streams ?? spec?.streams });
  const built = operations === undefined ? buildScenario(sim, scenario) : buildOperations(sim, scenario, operations);
  const lines = energy.counts?.lines ?? undefined;
  // Its pick releases count lines too, though they are no equipment: no warning for a counter of theirs that has not counted yet.
  if (built.releases.length) counterOwners.set(sim, new Set(built.releases.map((r) => r.id)));
  const meter = recordEnergy(sim, {
    ...energy,
    // A pick release counts the lines it picked; the meter can't find one in the simulation by itself.
    ...(lines === undefined && built.releases.length && { counts: { ...energy.counts, lines: [...defaultCounters(sim).lines, ...built.releases.map((r) => `${r.id}.lines`)] } }),
  });
  const end = duration ?? built.spec.duration ?? 3600;
  sim.run(end);
  return { scenario: built.spec.name ?? null, seed: sim.seed, duration: end, kpis: Object.fromEntries(built.kpis.map((k) => [k.name, k.value(sim)])), report: meter.report() };
}

/** `energyOfScenario` once for each seed. */
export function replicateEnergy(scenario: unknown, opts: Omit<EnergyRunOptions, 'seed'> & { seeds?: readonly number[] } = {}): EnergyRun[] {
  const who = 'replicateEnergy';
  if (!opts || typeof opts !== 'object' || Array.isArray(opts)) throw new TypeError(`${who}: options must be an object`);
  assertKnownKeys(opts, [...RUN_KEYS.filter((k) => k !== 'seed'), 'seeds'], who);
  const { seeds = [1, 2, 3, 4, 5], ...rest } = opts;
  checkSeeds(seeds, who);
  return seeds.map((seed) => energyOfScenario(scenario, { ...rest, seed }));
}

/** The figures of a report that comparisons look at, by name. Missing ones (no loads, no carbon) are left out. */
export function energyFigures(report: EnergyReport): { name: string; value: number }[] {
  const out = [
    { name: 'Energy (kWh)', value: report.kWh },
    { name: 'Peak power (kW)', value: report.peak?.kW ?? 0 },
    { name: 'Standby share', value: report.standbyShare },
  ];
  if (report.kWhPerLoad !== null) out.push({ name: 'kWh per load', value: report.kWhPerLoad });
  if (report.kWhPerLine !== null) out.push({ name: 'kWh per order line', value: report.kWhPerLine });
  if (report.co2) out.push({ name: 'CO2 (kg)', value: report.co2.kg });
  if (report.cost) out.push({ name: 'Energy cost', value: report.cost.total });
  return out;
}

/**
 * Compare the energy of two sets of runs, paired by seed (as `pairResults`
 * does for KPIs): with the same seeds and separate random streams, the
 * difference is the change, not luck. One run each gives the difference
 * without an interval.
 *
 * ```ts
 * const before = replicateEnergy(scenario, { seeds: [1, 2, 3] });
 * const after = replicateEnergy(changed, { seeds: [1, 2, 3] });
 * compareEnergy(before, after); // [{ kpi: 'Energy (kWh)', diff: { mean, half, … }, … }, …]
 * ```
 */
export function compareEnergy(baseline: readonly EnergyRun[], variant: readonly EnergyRun[], level = 0.95): PairedDifference[] {
  const who = 'compareEnergy';
  checkLevel(level, who);
  for (const [name, runs] of [['baseline', baseline], ['variant', variant]] as const)
    if (!Array.isArray(runs) || !runs.length || !runs.every((r) => r && typeof r === 'object' && r.report && typeof r.report.kWh === 'number' && typeof r.seed === 'number'))
      throw new TypeError(`${who}: ${name} must be a non-empty list of runs from energyOfScenario or replicateEnergy`);
  const as = (runs: readonly EnergyRun[]) => runs.map((r) => ({ seed: r.seed, kpis: energyFigures(r.report) }));
  return pairResults(as(baseline), as(variant), level);
}

const csvCell = (v: unknown): string => {
  const s = v === null || v === undefined ? '' : typeof v === 'number' ? String(Number(v.toPrecision(12))) : String(v);
  return /[",\n\r]/.test(s) || /^[=+\-@\t\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** A report as CSV: one row per piece of equipment (`what` "equipment", the default) or per point of the power curve ("curve"). */
export function energyCSV(report: EnergyReport, what: 'equipment' | 'curve' = 'equipment'): string {
  if (what !== 'equipment' && what !== 'curve') throw new RangeError(`energyCSV: what must be "equipment" or "curve", got ${JSON.stringify(what)}`);
  const rows: unknown[][] =
    what === 'curve'
      ? [['from_s', 'to_s', 'kWh', 'kW', 'kg_co2', 'cost'], ...report.curve.map((p) => [p.from, p.to, p.kWh, p.kW, p.kgCO2, p.cost])]
      : [
          ['id', 'node', 'kind', 'kWh', 'busy_kWh', 'travel_kWh', 'idle_kWh', 'standby_kWh', 'work_kWh', 'charging_kWh', 'busy_s', 'travel_s', 'idle_s', 'standby_s', 'loads', 'metres', 'lifts', 'from_battery_kWh'],
          ...report.equipment.map((e) => [e.id, e.node, e.kind, e.kWh, e.byState.busy, e.byState.travel, e.byState.idle, e.byState.standby, e.byState.work, e.byState.charging, e.seconds.busy, e.seconds.travel, e.seconds.idle, e.seconds.standby, e.loads, e.metres, e.lifts, e.fromBatteryKWh]),
        ];
  return `${rows.map((r) => r.map(csvCell).join(',')).join('\n')}\n`;
}
