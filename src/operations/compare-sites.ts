import { assertKnownKeys } from '../core/keys.js';
import { Simulation } from '../core/simulation.js';
import { checkDuration, checkLevel, checkSeeds, checkStreams, checkWarmup } from '../scenario/options.js';
import { type PairedDifference, pairResults } from '../scenario/replicate.js';
import type { ScenarioSpec } from '../scenario/spec.js';
import { runMeasured } from '../scenario/warmup.js';
import { buildOperations } from './build.js';
import { assertOperations } from './validate.js';

/** A site to compare: a scenario and how it is run. */
export interface SiteVariant {
  name: string;
  scenario: unknown;
  /** Default: nothing beside the scenario. */
  operations?: unknown;
}

export interface CompareSitesOptions {
  /** One pair of runs for each. Default 1 to 10. */
  seeds?: readonly number[];
  /** Seconds to run each. Default: the first scenario's duration, else 3600. */
  duration?: number;
  /** Seconds at the start of each run that the KPIs ignore. Default 0. */
  warmup?: number;
  /** Default "separate", so that sites that differ see the same orders and failures. */
  streams?: 'shared' | 'separate';
  level?: number;
}

export interface SiteComparison {
  seeds: number[];
  duration: number;
  /** Each of the others against the first, KPI by KPI. */
  results: { name: string; differences: PairedDifference[] }[];
}

/**
 * Compare whole sites, each a scenario with its operations file, on the KPIs of
 * both files that they have in common. The first is the baseline. To try one
 * change to a site, `tryChanges` is shorter.
 */
export function compareSites(variants: readonly SiteVariant[], opts: CompareSitesOptions = {}): SiteComparison {
  const who = 'compareSites';
  assertKnownKeys(opts, ['seeds', 'duration', 'warmup', 'streams', 'level'], who);
  if (!Array.isArray(variants) || variants.length < 2) throw new Error(`${who}: give at least two sites, { name, scenario, operations }`);
  const seeds = [...(opts.seeds ?? [1, 2, 3, 4, 5, 6, 7, 8, 9, 10])];
  checkSeeds(seeds, who);
  checkDuration(opts.duration, who);
  checkStreams(opts.streams, who);
  checkLevel(opts.level, who);
  const names = new Set<string>();
  // All are checked before the first run.
  const sites = (variants as readonly SiteVariant[]).map((v, i) => {
    assertKnownKeys(v, ['name', 'scenario', 'operations'], `${who}: variants[${i}]`, 'key');
    if (typeof v.name !== 'string' || !v.name) throw new TypeError(`${who}: variants[${i}].name must be a non-empty string`);
    if (names.has(v.name)) throw new Error(`${who}: two sites are called "${v.name}"`);
    names.add(v.name);
    try {
      return { name: v.name, operations: assertOperations(v.operations ?? { operations: 1 }, v.scenario), scenario: v.scenario as ScenarioSpec };
    } catch (e) {
      throw new Error(`${who}: "${v.name}": ${(e as Error).message}`);
    }
  });
  if (!sites[0]!.scenario.kpis?.length && !sites[0]!.operations.kpis?.length) throw new Error(`${who}: "${sites[0]!.name}" has no KPIs, so there is nothing to compare; add "kpis" to its scenario or operations file`);
  const duration = opts.duration ?? sites[0]!.scenario.duration ?? 3600;
  checkWarmup(opts.warmup, duration, who);
  const runs = sites.map(({ scenario, operations }) =>
    seeds.map((seed) => {
      const sim = new Simulation({ seed, dt: scenario.dt, streams: opts.streams ?? 'separate' });
      const built = buildOperations(sim, scenario, operations);
      // The operations' KPIs come after the scenario's: `runMeasured` finds how to leave the start out by their place.
      const all = { ...built, spec: { ...built.spec, kpis: [...(scenario.kpis ?? []), ...(operations.kpis ?? [])] } };
      const values = runMeasured(sim, all, built.kpis, duration, opts.warmup);
      return { seed, kpis: built.kpis.map((k, i) => ({ name: k.name, value: values[i]! })) };
    }),
  );
  return { seeds, duration, results: sites.slice(1).map((s, i) => ({ name: s.name, differences: pairResults(runs[0]!, runs[i + 1]!, opts.level) })) };
}
