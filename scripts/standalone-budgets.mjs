// Gzipped size budgets (KiB) of the no-bundler scripts in dist/standalone/, for
// scripts/build-standalone.mjs (which fails a build over budget) and
// test/standalone-budgets.test.ts (which warns when one gets close).
import { gzipSync } from 'node:zlib';

/**
 * Budget per file, KiB gzipped. three.js is most of each. scene-extra.js 288 → 292:
 * one-time maintainer approval 2026-12-25 for motion (the motion view option). The aisle stages 2 to 5 in the
 * browser (front lanes, banded and climbing shuttles, the shuttle lift, deep racks): each script they grew set to its
 * measured size plus about 5%, rounded up to a half KiB, a one-time maintainer approval 2026-12-26 (CHANGELOG).
 */
export const BUDGETS = { 'openflow3d.js': 347, 'openflow3d-tools.js': 44.5, 'openflow3d-editor.js': 31.5, 'openflow3d-equipment-extra.js': 15, 'scene.js': 301, 'scene-extra.js': 315.5, 'scene-extra-site.js': 450, 'scene-evidence.js': 304.5, 'scene-cameras.js': 317, 'scene-cinema.js': 385, 'scene-operations.js': 346, 'scene-operations-cinema.js': 427.5, 'openwop-viewer.js': 314.5, 'mcp-app.js': 314.5, 'view.js': 315.5, 'worker.js': 94.5, 'live-worker.js': 99, 'worker-extra.js': 113.5, 'bundle-page.js': 7.5 };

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
