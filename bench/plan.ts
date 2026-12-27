// openflow3d/plan per frame: recordPlan (the warm-up a film renderer pays once) and drawPlan (every frame), on a
// counting canvas stub (no native canvas). `npx tsx bench/plan.ts`; prints a Markdown table.
//   npx tsx bench/plan.ts [--to 120] [--every 0.2] [--frames 200]
import { readFileSync } from 'node:fs';
import { drawPlan, encodePlanTrack, recordPlan } from '../src/plan/index.js';
import type { PlanContext } from '../src/plan/index.js';
import { loopsScenario } from './plan-scenario.js';

const arg = (n: string, d: number) => {
  const i = process.argv.indexOf(n);
  return i > 0 ? Number(process.argv[i + 1]) : d;
};
const to = arg('--to', 120);
const every = arg('--every', 0.2);
const frames = arg('--frames', 200);

/** A context that only counts calls, so the time measured is drawPlan's own. */
function countingContext(): PlanContext & { calls: number } {
  const c = { calls: 0, fillStyle: '' as unknown, strokeStyle: '' as unknown, lineWidth: 1, globalAlpha: 1, font: '', textAlign: '', textBaseline: '' };
  const f = () => void c.calls++;
  return Object.assign(c, { save: f, restore: f, setTransform: f, beginPath: f, moveTo: f, lineTo: f, closePath: f, rect: f, arc: f, fill: f, stroke: f, fillText: f });
}

const cases: [string, unknown][] = [
  ['1,000 moving loads (bench/plan-scenario.ts)', loopsScenario(8, 125)],
  ['goods-to-person', JSON.parse(readFileSync(new URL('../examples/scenarios/goods-to-person.json', import.meta.url), 'utf8'))],
  ['fulfilment-centre (largest example)', JSON.parse(readFileSync(new URL('../examples/scenarios/fulfilment-centre.json', import.meta.url), 'utf8'))],
];
console.log(`recorded 0 → ${to} s, kept from ${to - 30} s, a sample every ${every} s; ${frames} frames drawn across the 30 s\n`);
console.log('| scenario | loads drawn | recordPlan ms | track bytes | drawPlan ms/frame | heat + labels ms/frame | calls/frame |');
console.log('|---|---:|---:|---:|---:|---:|---:|');
for (const [name, sc] of cases) {
  let t = performance.now();
  const track = recordPlan(sc, { from: to - 30, to, sampleEvery: every, maxLoadSteps: 1e10 });
  const rec = performance.now() - t;
  const bytes = encodePlanTrack(track).length;
  const ctx = countingContext();
  const times = Array.from({ length: frames }, (_, i) => to - 30 + (30 * i) / frames + 0.013);
  for (const x of times.slice(0, 20)) drawPlan(ctx, track, x, { width: 1280, height: 720, devicePixelRatio: 2, labels: false });
  ctx.calls = 0;
  t = performance.now();
  for (const x of times) drawPlan(ctx, track, x, { width: 1280, height: 720, devicePixelRatio: 2, labels: false });
  const plain = (performance.now() - t) / frames;
  const calls = ctx.calls / frames;
  t = performance.now();
  for (const x of times) drawPlan(ctx, track, x, { width: 1280, height: 720, devicePixelRatio: 2, heat: true });
  const full = (performance.now() - t) / frames;
  const loads = Math.max(...Array.from({ length: track.times.length }, (_, k) => track.offsets[k + 1]! - track.offsets[k]!));
  console.log(`| ${name} | ${loads.toLocaleString('en')} | ${rec.toFixed(0)} | ${bytes.toLocaleString('en')} | ${plain.toFixed(2)} | ${full.toFixed(2)} | ${Math.round(calls).toLocaleString('en')} |`);
}
