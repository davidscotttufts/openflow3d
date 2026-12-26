// Which ready-made worker script runs a scenario, and what a worker says when
// it was given one that needs another.
import { extraTypesIn } from '../scenario/kinds.js';

/**
 * The ready-made worker script in `openflow3d/standalone/` that runs
 * `scenario` (experimental): `worker-extra.js` when it has stacker cranes,
 * cube-grid storage or tugger trains (openflow3d/equipment-extra), or for a
 * `WorkerTimeline` of a scenario with a `lift` (since 1.4), else `worker.js`
 * for `ScenarioPool` runs or `live-worker.js` for a `WorkerTimeline`.
 * `worker-extra.js` does both jobs.
 *
 * ```ts
 * const worker = new Worker(new URL(`openflow3d/standalone/${workerScriptFor(scenario, 'live')}`, import.meta.url));
 * ```
 */
export function workerScriptFor(scenario: unknown, use: 'run' | 'live' = 'run'): 'worker.js' | 'live-worker.js' | 'worker-extra.js' {
  if (use !== 'run' && use !== 'live') throw new TypeError(`workerScriptFor: use must be "run" or "live", got ${JSON.stringify(use)}`);
  if (extraTypesIn(scenario).length) return 'worker-extra.js';
  if (use === 'run') return 'worker.js';
  // live-worker.js has no room for lifts; worker-extra.js has them. (Aisles' front lanes are in worker.js only: a
  // live view of one runs with openflow3d.js on the page's thread, or in a worker script of your own that imports openflow3d.)
  const nodes = (scenario as { nodes?: unknown } | null)?.nodes;
  return Array.isArray(nodes) && nodes.some((n) => (n as { type?: unknown } | null)?.type === 'lift') ? 'worker-extra.js' : 'live-worker.js';
}

/** A worker's error, with where to find node types it doesn't have (internal). */
export const workerError = (m: string): string => (m.includes('is in openflow3d/equipment-extra') ? `${m} (in a worker: use the worker-extra.js script, or import openflow3d/equipment-extra in your own worker script)` : m);
