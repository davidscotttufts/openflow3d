// The yielding helpers (test/helpers/yielding.ts) give the same results as the calls they stand
// for, and test files that run simulations use them unless they are measured fast.
import { describe, expect, it } from 'vitest';
import type { Simulation } from '../src/core/index.js';
import { runScenario, scenarioTimeline } from '../src/scenario/index.js';
import { runOperations } from '../src/operations/index.js';
import { runOperationsYielding, runScenarioYielding, seekYielding } from './helpers/yielding.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
const mod = (m: string) => import(m) as Promise<Loose>;
const { readFileSync, readdirSync } = await mod('node:fs');
const json = (path: string): Loose => JSON.parse(readFileSync(new URL(`../${path}`, import.meta.url), 'utf8'));

/** What a run left behind, to compare two runs exactly. */
const state = (sim: Simulation) => ({
  time: sim.time,
  steps: sim.stepCount,
  created: sim.loadsCreated,
  removed: sim.loadsRemoved,
  counters: sim.metrics.snapshot(),
});

describe('the yielding helpers run the same steps as the direct calls', () => {
  it('runOperationsYielding is runOperations', async () => {
    const [s, o] = [json('examples/operations/ship-waves.json'), json('examples/operations/ship-waves-operations.json')];
    const opts = { seed: 3, duration: 5400 };
    const direct = runOperations(s, o, opts);
    const yielded = await runOperationsYielding(s, o, opts);
    expect(state(yielded.sim)).toEqual(state(direct.sim));
    expect(yielded.built.kpis.map((k) => k.name)).toEqual(direct.built.kpis.map((k) => k.name));
    expect([...yielded.built.nodes.keys()]).toEqual([...direct.built.nodes.keys()]);
  }, 60_000);

  it('runOperationsYielding checks the operations file as runOperations does', async () => {
    const s = json('examples/operations/ship-waves.json');
    await expect(runOperationsYielding(s, { version: 1, doors: 'no' })).rejects.toThrow();
    expect(() => runOperations(s, { version: 1, doors: 'no' })).toThrow();
  });

  it('runScenarioYielding is runScenario', async () => {
    const s = json('examples/scenarios/goods-to-person.json');
    expect(state((await runScenarioYielding(s, { seed: 2, duration: 900 })).sim)).toEqual(state(runScenario(s, { seed: 2, duration: 900 }).sim));
  }, 60_000);

  it('seekYielding is timeline.seek', async () => {
    const s = json('examples/scenarios/goods-to-person.json');
    const a = scenarioTimeline(s);
    const b = scenarioTimeline(s);
    a.seek(437.3);
    await seekYielding(b, 437.3);
    expect(state(b.sim)).toEqual(state(a.sim));
  }, 60_000);
});

// Files that run simulations (the calls below) but are measured fast: on an idle laptop, niced, one
// file at a time, no test in them took more than about 2.5 s. A file that grows a long test comes off
// this list and uses the helpers; a new file that runs simulations goes on it only once measured.
const LONG_RUNNING = /\b(runScenario|runOperations|operationsTimeline|scenarioTimeline|tryChanges|calibrate|delayImpact|delayTimelines|planAgainstActual|compareSites|sweepSite|optimizeSite|proveScenario|proveSite|forecast)\(|\.(run|advanceTo|seek)\(/;
const MEASURED_FAST = new Set<string>([
  // Measured 2026-12-29: its 30 tests 2.3 s (longest 1.2 s).
  'cinema.test.ts',
  // Measured 2026-12-29: its four tests 0.14 s (longest 0.11 s).
  'storage-feed-beside.test.ts',
  // Measured 2026-12-29: its three tests 0.5 s (longest 0.4 s).
  'usd-operations.test.ts',
  // Measured 2026-12-29: its six tests 1.5 s (longest 0.2 s).
  'ops-codes.test.ts',
  'bundle-entries.test.ts',
  // Measured 2026-12-28: all twelve tests together 1.2 s (longest 0.4 s).
  'storage-buffer-beside.test.ts',
  // Measured 2026-12-29: both tests together 1.0 s (longest 0.8 s).
  'storage-lift-down.test.ts',
  // Longest test 2.5 s or less, except r9-tools-cli (3.5 s, but in a child process: the worker stays free).
  'activities.test.ts', 'appointments.test.ts', 'basics.test.ts', 'cameras-live-view.test.ts', 'cameras-live.test.ts', 'cameras-view.test.ts', 'compose.test.ts', 'compose-site-ids.test.ts',
  'conservation-proof-fail.test.ts', 'engine-studio.test.ts', 'core-r10.test.ts', 'core-r10b.test.ts', 'core-r12.test.ts',
  'core-r8.test.ts', 'core-r9.test.ts', 'view-seek.test.ts', 'editor-host.test.ts', 'motion-timing.test.ts', 'view-imported.test.ts', 'motion-visual.test.ts', 'host-mount.test.tsx', 'cosim-fmu.test.ts', 'cosim-rpc.test.ts', 'cosim-topple.test.ts', 'cosim.test.ts', 'crew.test.ts', 'delay-impact-react.test.tsx',
  'dispatch-scale.test.ts', 'dist-families.test.ts', 'editor-dom.test.tsx', 'editor-model.test.ts', 'embed-protocol.test.ts', 'emulate.test.ts',
  'energy.test.ts', 'equipment-check.test.tsx', 'equipment-pose.test.ts', 'equipment-extra-cubegrid.test.ts', 'equipment-extra-stacker.test.ts', 'equipment-extra-tugger.test.ts', 'equipment-extra-worker.test.ts', 'equipment-gaps.test.ts', 'equipment-r10.test.ts',
  'equipment-r11.test.ts', 'equipment-r3.test.ts', 'equipment-r4.test.ts', 'equipment-r4b.test.ts',
  'equipment-r5.test.ts', 'equipment-r8.test.ts', 'equipment-r9.test.ts', 'equipment-records.test.ts',
  'evidence.test.ts', 'fairer-defaults.test.ts', 'fleet-control.test.ts', 'flow.test.ts', 'gantt.test.tsx', 'graph.test.ts',
  'junction-capacity.test.ts', 'kinematics.test.ts', 'kpicheck.test.ts', 'layout.test.ts', 'library-lift-ports.test.ts', 'library-references.test.ts', 'library.test.ts', 'lift-groups-browser.test.ts', 'lift-groups-page.test.ts', 'lift.test.ts', 'links.test.ts',
  'live-bridge-modbus.test.ts', 'live-bridge-opcua-client.test.ts', 'live-bridge-opcua.test.ts', 'live-conveyor.test.ts', 'live-grade.test.ts',
  'live.test.ts', 'machine-activities.test.ts', 'managed-fleet.test.ts', 'mcp-pool.test.ts',
  'models.test.ts', 'mount-r7.test.ts', 'mount-warmup.test.ts', 'operations-file.test.ts',
  'operations-import.test.ts', 'operations-react.test.tsx', 'ops-r10.test.ts', 'ops-r10b.test.ts',
  'ops-r10e.test.ts', 'page-a11y.test.ts', 'page-scripts-slim.test.ts', 'phase2b.test.ts', 'phase4.test.ts',
  'phase6.test.ts', 'pibt.test.ts', 'pick-area.test.ts', 'plan.test.ts', 'pool-node.test.ts', 'porting.test.ts',
  'proof-r10.test.ts', 'proof.test.ts', 'r10-tools-cli.test.ts', 'r11-ai.test.ts', 'r2-tools.test.ts',
  'r3-ai2.test.ts', 'r3-tools.test.ts', 'r3f.test.tsx', 'rc9-engine-data.test.ts', 'r5-ai-view.test.ts', 'r5-ai.test.ts',
  'r5-data.test.ts', 'r7-ai.test.ts', 'r7-mcp.test.ts', 'r7-proof-checks-fail.test.ts',
  'r7-tools-cli.test.ts', 'r7-tools-fix.test.ts', 'r7-tools.test.ts', 'r8-ai.test.ts', 'r8-mcp.test.ts',
  'r8-tools-cli.test.ts', 'r8-tools-fix.test.ts', 'r9-ai.test.ts', 'r9-tools-cli.test.ts',
  'r9-tools.test.ts', 'react-r10.test.tsx', 'react-r8.test.tsx', 'react-r9.test.tsx', 'react-view.test.tsx',
  'react.test.tsx', 'recirculate-stations.test.ts', 'render-r4.test.ts', 'sankey.test.ts',
  'sd-couple.test.ts', 'sd.test.ts', 'share-session.test.ts', 'ship-plan.test.ts', 'splat.test.ts', 'step-cost.test.ts',
  'stock-scan.test.ts', 'stock-view.test.tsx', 'storage-aisle-browser.test.ts', 'storage-aisle-page.test.ts', 'storage-geometry.test.ts', 'storage-front.test.ts', 'storage-in-buffer.test.ts', 'storage-transfer.test.ts', 'storage.test.ts', 'synth-render.test.ts', 'three.test.ts',
  'truck-forecast.test.ts', 'try-changes.test.ts', 'turnaround.test.ts', 'usd-animated.test.ts', 'view-demo-ui.test.ts',
  'view-r10.test.ts', 'view-r11.test.ts', 'view-r6.test.ts', 'view-r7.test.ts', 'view-r8.test.ts',
  'view-r9.test.ts', 'view.test.ts', 'work-by-hour.test.ts', 'worker-live-view.test.ts', 'worker.test.ts',
  'xr.test.ts', 'yard.test.ts',
]);

describe('test files that run simulations use the yielding helpers', () => {
  const dir = new URL('./', import.meta.url);
  const files: string[] = readdirSync(dir)
    .filter((f: string) => /\.test\.(ts|tsx|mts|js|mjs)$/.test(f))
    .sort();

  it('or are on the list of files measured fast', () => {
    const missing = files.filter((f) => {
      const text: string = readFileSync(new URL(f, dir), 'utf8');
      return LONG_RUNNING.test(text) && !text.includes('/helpers/yielding.js') && !MEASURED_FAST.has(f);
    });
    expect(missing, 'Run each of these alone and use test/helpers/yielding.ts where a test runs seconds of work (see its header), or add it to MEASURED_FAST once measured fast').toEqual([]);
  });

  it('keeps no stale entries on the list', () => {
    const stale = [...MEASURED_FAST].filter((f) => {
      if (!files.includes(f)) return true;
      const text: string = readFileSync(new URL(f, dir), 'utf8');
      return !LONG_RUNNING.test(text) || text.includes('/helpers/yielding.js');
    });
    expect(stale).toEqual([]);
  });
});
