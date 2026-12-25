// Gzipped size budgets (KiB) of the no-bundler scripts in dist/standalone/, for
// scripts/build-standalone.mjs (which fails a build over budget) and
// test/standalone-budgets.test.ts (which warns when one gets close).
import { gzipSync } from 'node:zlib';

/**
 * Budget per file, KiB gzipped. three.js is most of each. scene-extra.js 288 → 292:
 * one-time maintainer approval 2026-12-25 for motion (the motion view option).
 */
export const BUDGETS = { 'openflow3d.js': 325, 'openflow3d-tools.js': 42, 'openflow3d-editor.js': 30, 'openflow3d-equipment-extra.js': 15, 'scene.js': 285, 'scene-extra.js': 292, 'scene-extra-site.js': 415, 'scene-evidence.js': 287, 'scene-cameras.js': 298, 'scene-cinema.js': 358, 'scene-operations.js': 330, 'scene-operations-cinema.js': 405, 'openwop-viewer.js': 295, 'mcp-app.js': 295, 'view.js': 295, 'worker.js': 84, 'live-worker.js': 84, 'worker-extra.js': 100, 'bundle-page.js': 7.5 };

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
