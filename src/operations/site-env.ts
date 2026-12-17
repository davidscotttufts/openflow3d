import { type EnvOptions, ScenarioEnv } from '../ai/env.js';
import { assertKnownKeys } from '../core/keys.js';
import { type BuiltOperations, validateOperationsKpis } from './build.js';
import { buildSite } from './build-site.js';
import type { Site } from './sweep-site.js';
import { assertOperations } from './validate.js';

/**
 * `ScenarioEnv` for a scenario with its operations file: an agent decides for
 * a fleet, crew or order release of the scenario while trucks come as booked,
 * people pick and vehicles charge. Rewards can count what the operations file
 * adds (`door1.noShows`), and `kpis()` gives the KPIs of both files. The
 * default reward is that of the scenario alone: what it delivers.
 */
export class SiteEnv extends ScenarioEnv {
  constructor(site: Site, opts: EnvOptions) {
    assertKnownKeys(site, ['scenario', 'operations'], 'SiteEnv: site', 'key');
    const ops = assertOperations(site.operations, site.scenario);
    super(site.scenario, opts, {
      build: (sim, spec, options) => buildSite(sim, spec, ops, options),
      // The reward's counters come as the scenario's KPIs; the file's own were checked with it.
      kpiIssues: (sim, built) => validateOperationsKpis(sim, { ...(built as BuiltOperations), operations: { ...ops, kpis: [] } }).map((i) => ({ ...i, path: i.path.replace('scenario.', '') })),
    });
  }
}
