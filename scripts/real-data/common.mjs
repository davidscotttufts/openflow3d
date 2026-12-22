import { pathToFileURL } from 'node:url';
export async function lib(root) {
  const data = await import(pathToFileURL(`${root}/dist/data/index.js`).href);
  const core = await import(pathToFileURL(`${root}/dist/core/index.js`).href);
  const ai = await import(pathToFileURL(`${root}/dist/ai/index.js`).href);
  return { ...core, ...ai, ...data };
}
export const fmtDist = (d) => JSON.stringify(d);
/** One table row per fit: n, mean, sd, winner, KS, p, and every candidate's KS. */
export function fitRow(label, f, unit) {
  const ks = Object.fromEntries(f.candidates.map((c) => [Object.keys(c.dist)[0], +c.ks.toFixed(3)]));
  return { label, unit, n: f.n, mean: +f.mean.toPrecision(4), sd: +f.sd.toPrecision(4), best: f.dist, ks: +f.ks.toFixed(3), p: +f.p.toPrecision(2), aicOrder: f.candidates.map((c) => Object.keys(c.dist)[0]).join(' > '), ksAll: ks, warnings: f.warnings };
}
export function timed(label, fn) {
  const t = performance.now();
  const m0 = process.memoryUsage().heapUsed;
  const r = fn();
  const ms = performance.now() - t;
  console.error(`[time] ${label}: ${(ms / 1000).toFixed(2)} s, heap +${((process.memoryUsage().heapUsed - m0) / 1e6).toFixed(0)} MB`);
  return r;
}
