import type { DecisionVariable } from "../ai/optimize.js";
import {
  type CalibrateOptions,
  type Calibration,
  type CalibrationTarget,
  calibrateWith,
} from "../data/calibrate.js";
import { optimizeSite, type Site, sweepSite } from "./sweep-site.js";

/**
 * `calibrate` for a scenario with its operations file: find the values of the
 * variables for which the site's KPIs match observed ones, and report the error
 * on holdout seeds and how tightly each variable is pinned down, as `calibrate`
 * does. Paths are as in `sweepSite`: one that starts with `operations.` is in
 * the operations file.
 *
 * ```ts
 * calibrateSite({ scenario, operations }, [
 *   { name: 'setup', path: 'operations.pickAreas[id=picks].setupTime', min: 30, max: 600 },
 * ], [{ kpi: 'Orders picked / h', observed: 150 }], { budget: 60 });
 * ```
 */
export function calibrateSite(
  site: Site,
  vars: readonly DecisionVariable[],
  targets: readonly CalibrationTarget[],
  opts: CalibrateOptions = {},
): Calibration {
  return calibrateWith(
    "calibrateSite",
    (v, o) => optimizeSite(site, v, o),
    (v, c, o) => sweepSite(site, v, c, o),
    vars,
    targets,
    opts,
  );
}
