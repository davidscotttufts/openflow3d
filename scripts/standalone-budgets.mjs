// Gzipped size budgets (KiB) of the no-bundler scripts in dist/standalone/, for
// scripts/build-standalone.mjs (which fails a build over budget) and
// test/standalone-budgets.test.ts (which warns when one gets close).
import { gzipSync } from 'node:zlib';

/**
 * Budget per file, KiB gzipped. three.js is most of each. scene-extra.js 288 → 292:
 * one-time maintainer approval 2026-12-25 for motion (the motion view option). The aisle stages 2 to 5 in the
 * browser (front lanes, banded and climbing shuttles, the shuttle lift, deep racks): each script they grew set to its
 * measured size plus about 1.5%, rounded up to a half KiB, a one-time maintainer approval 2026-12-26 (CHANGELOG). Lift groups in the worker scripts and pages: each worker
 * script they grew past its budget set to its measured size plus about 1.5%, rounded up to a half KiB, a one-time
 * maintainer approval 2026-12-26 (CHANGELOG). The 1.4 grading fixes: openflow3d.js, view.js, mcp-app.js and
 * scene-evidence.js set the same way, a one-time maintainer approval 2026-12-27 (CHANGELOG). plan.js (openflow3d/plan, new): its measured
 * size plus about 1.5%, rounded up to a half KiB, a one-time maintainer approval 2026-12-27 (CHANGELOG). Lifts that work both ways
 * (`liftRoles`): scene.js, scene-extra.js, scene-cameras.js and openwop-viewer.js set the same way, a one-time
 * maintainer approval 2026-12-27 (CHANGELOG).
 * Rack-line buffers and telescopic arms (`bufferBeside`, `shuttle.armSpeed`, about +0.7 KiB where the storage aisle is bundled):
 * openflow3d-editor.js 30 → 30.1 and worker-extra.js 114.5 → 115.5 (measured 30.0 and 114.7), a one-time maintainer
 * approval 2026-12-28 (CHANGELOG). Two-way lifts that wait for each other's line (the fix after 1.6.0): worker-extra.js
 * 115.5 → 117.5, its measured size (115.5) plus about 1.5%, rounded up to a half KiB, a one-time maintainer approval
 * 2026-12-29 (CHANGELOG).
 * plan.js 92 → 93.5 for the 2D plan's operations `build` option (#434): measured 92.0 plus about 1.5%, rounded up to a
 * half KiB, a one-time maintainer approval 2026-12-29 (CHANGELOG). three.js 0.188: scene-evidence.js 298.5 → 303.5,
 * mcp-app.js 309.5 → 315.5 and view.js 309.5 → 315.5, each its measured size (299.0, 310.6, 310.7) plus about 1.5%,
 * rounded up to a half KiB, a one-time maintainer approval 2026-12-29 (CHANGELOG).
 * openwop-viewer.js 309.5 → 314.5 for the storage-aisle fixes after 1.6.0 (#450): measured 309.6 plus about 1.5%, rounded
 * up to a half KiB, a one-time maintainer approval 2026-12-29 (CHANGELOG).
 * FlowView.setNodeTint (#452): openflow3d.js 340.5 → 346.5 (measured 340.91), scene.js 296 → 301 (measured 296.41), scene-extra.js 310 → 315 (measured 310.15), scene-cameras.js 311.5 → 316.5 (measured 311.76), scene-operations.js 340.5 → 346 (measured 340.86), measured plus about 1.5%, rounded up to a half KiB, a
 * one-time maintainer approval 2026-12-29 (CHANGELOG).
 */
export const BUDGETS = { 'openflow3d.js': 346.5, 'openflow3d-tools.js': 43, 'openflow3d-editor.js': 30.1, 'openflow3d-equipment-extra.js': 15, 'scene.js': 301, 'scene-extra.js': 315, 'scene-extra-site.js': 442, 'scene-evidence.js': 303.5, 'scene-cameras.js': 316.5, 'scene-cinema.js': 378.5, 'scene-operations.js': 346, 'scene-operations-cinema.js': 419.5, 'openwop-viewer.js': 314.5, 'mcp-app.js': 315.5, 'view.js': 315.5, 'worker.js': 97.5, 'live-worker.js': 102, 'worker-extra.js': 117.5, 'bundle-page.js': 7.5, 'plan.js': 93.5 };

/** Closer than this (KiB) to its budget, a file gets a warning: time to trim before the next feature. */
export const WARN_WITHIN = 2;

/** Gzipped size in KiB, measured the same way everywhere. */
export const gzipKiB = (bytes) => gzipSync(bytes).length / 1024;

/** A file's size against its budget: gzipped KiB, budget, headroom (budget − size) and whether it is over or close. */
export function budgetCheck(file, bytes) {
  const gz = gzipKiB(bytes);
  const budget = BUDGETS[file];
  const headroom = budget - gz;
  return { file, gz, budget, headroom, over: headroom < 0, close: headroom >= 0 && headroom < WARN_WITHIN };
}
