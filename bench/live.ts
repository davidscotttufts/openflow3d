// Live view with the simulation on the main thread or in a worker, in Node:
//
//   npm run build            (the worker side runs dist/standalone/live-worker.js)
//   npx tsx bench/live.ts                     5,000, 20,000 and 50,000 loads
//   SIZES=20000 FRAMES=300 npx tsx bench/live.ts
//   EQUIP=500 SIZES= npx tsx bench/live.ts    only the equipment part, 500 vehicles (2,000 at most)
//
// Both modes draw into the view's own instanced load layer (LoadLayer.sync,
// three.js without a GPU), so "sync" is the real cost of writing poses into
// instance buffers; uploading them and drawing (the GPU's part) is not here.
// Main-thread mode steps the simulation in the frame, as FlowView does with a
// Simulation or Timeline source. Worker mode runs it in a worker_threads
// thread (WorkerTimeline) and the frame only takes snapshots, interpolates and syncs.
import { Worker } from 'node:worker_threads';
import { existsSync } from 'node:fs';
import { Simulation } from '../src/core/index.js';
import { buildScenario } from '../src/scenario/build.js';
import { LoadLayer } from '../src/three/loads.js';
import { defaultTheme } from '../src/three/theme.js';
import { WorkerTimeline } from '../src/worker/index.js';
import { PosePacker, STRIDE } from '../src/worker/live-protocol.js';
import { EquipmentLayout } from '../src/worker/live-equipment.js';
import { scenarioTimeline } from '../src/scenario/build.js';
import { fleetStressScenario, liveStressScenario } from './live-scenario.js';
import { readFileSync } from 'node:fs';

const sizes = (process.env.SIZES ?? '5000,20000,50000').split(',').filter(Boolean).map(Number);
const fleets = (process.env.EQUIP ?? '100,500,2000').split(',').filter(Boolean).map(Number);
const frames = Number(process.env.FRAMES ?? 240);
const fps = Number(process.env.FPS ?? 60);
const speed = Number(process.env.SPEED ?? 1);
const transports = (process.env.TRANSPORTS ?? 'transfer,shared').split(',') as ('transfer' | 'shared')[];
const built = new URL('../dist/standalone/live-worker.js', import.meta.url);
if (!existsSync(built)) throw new Error('bench/live.ts: run `npm run build` first (it runs dist/standalone/live-worker.js in the worker)');
const FILL = 70; // seconds: every loop is full by 60 s

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)]! : NaN;
};
const p95 = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * 0.95))]! : NaN;
};
const f = (x: number, d = 2) => x.toFixed(d);

async function mainThread(loads: number) {
  const spec = liveStressScenario({ loops: loads / 100, per: 100 });
  const sim = new Simulation({ seed: spec.seed });
  buildScenario(sim, spec);
  const f0 = performance.now();
  sim.advanceTo(FILL);
  const fillMs = performance.now() - f0;
  const layer = new LoadLayer(defaultTheme, 1024);
  const stepMs: number[] = [];
  const syncMs: number[] = [];
  const frameMs: number[] = [];
  let wanted = sim.time;
  for (let i = 0; i < frames; i++) {
    wanted += speed / fps;
    const t0 = performance.now();
    const n = sim.advanceTo(wanted);
    const t1 = performance.now();
    layer.sync(sim);
    const t2 = performance.now();
    if (n) stepMs.push((t1 - t0) / n);
    syncMs.push(t2 - t1);
    frameMs.push(t2 - t0);
  }
  return { fillMs, loads: sim.loadCount, step: median(stepMs), sync: median(syncMs), frame: median(frameMs), frame95: p95(frameMs) };
}

/** Worker-side cost of one snapshot: assign slots and write every record. */
function packCost(loads: number) {
  const spec = liveStressScenario({ loops: loads / 100, per: 100 });
  const sim = new Simulation({ seed: spec.seed });
  buildScenario(sim, spec);
  sim.advanceTo(FILL);
  const packer = new PosePacker();
  const ms: number[] = [];
  let buf = new ArrayBuffer(0);
  for (let i = 0; i < 30; i++) {
    sim.step();
    const t0 = performance.now();
    const slots = packer.assign(sim);
    if (buf.byteLength < slots * STRIDE * 4) buf = new ArrayBuffer(slots * STRIDE * 4);
    packer.write(sim, new Float32Array(buf), new Int32Array(buf));
    ms.push(performance.now() - t0);
  }
  return median(ms.slice(5));
}

async function workerMode(loads: number, transport: 'transfer' | 'shared') {
  const spec = liveStressScenario({ loops: loads / 100, per: 100 });
  const wt = new WorkerTimeline(spec, { worker: new Worker(built), transport, ...(process.env.PUBLISH ? { publishEvery: Number(process.env.PUBLISH) } : {}), ...(process.env.LEAD ? { lead: Number(process.env.LEAD) } : {}) });
  wt.on('error', (e) => console.error(e.message));
  await wt.ready();
  // Fill in the worker, and time its stepping (steps per wall second).
  let t0 = performance.now();
  wt.seek(FILL);
  await wt.ready();
  const fillMs = performance.now() - t0;
  const fillRate = Math.round(FILL / wt.sim.dt / (fillMs / 1000));
  const layer = new LoadLayer(defaultTheme, 1024);
  const sim = wt.sim;
  const frameMs: number[] = [];
  const takeMs: number[] = [];
  const syncMs: number[] = [];
  let behind = 0;
  let wanted = sim.time;
  const start = performance.now();
  for (let i = 0; i < frames; i++) {
    // A frame every 1/fps seconds of wall time, as requestAnimationFrame would.
    const due = start + ((i + 1) * 1000) / fps;
    const wait = due - performance.now();
    if (wait > 0) await sleep(wait);
    else await sleep(0);
    wanted += speed / fps;
    const a = performance.now();
    sim.advanceTo(wanted);
    if (sim.time + sim.dt < wanted) {
      behind++;
      wanted = sim.time; // as FlowView does when it can't keep up
    }
    const b = performance.now();
    layer.sync(sim);
    const c = performance.now();
    takeMs.push(b - a);
    syncMs.push(c - b);
    frameMs.push(c - a);
  }
  const wall = (performance.now() - start) / 1000;
  const shown = layer.count;
  // Steps the worker can do flat out, from a 10 s forward seek.
  t0 = performance.now();
  wt.seek(sim.time + 10);
  await wt.ready();
  const fastRate = Math.round(10 / sim.dt / ((performance.now() - t0) / 1000));
  wt.dispose();
  return { shown, fillMs, fillRate, fastRate, take: median(takeMs), sync: median(syncMs), frame: median(frameMs), frame95: p95(frameMs), behind, simPerWall: (wanted - FILL) / wall };
}

/**
 * The moving parts of equipment: words per snapshot, the worker's cost to
 * write them and the main thread's to put them (interpolated) on the nodes it
 * draws, and, for scale, the main thread's cost of a simulation step.
 */
function equipmentCost(spec: unknown, at: number) {
  const tl = scenarioTimeline(spec);
  tl.seek(at);
  const sim = tl.sim;
  const layout = new EquipmentLayout(sim);
  const a = new Float64Array(layout.words);
  const b = new Float64Array(layout.words);
  const writeMs: number[] = [];
  const stepMs: number[] = [];
  for (let i = 0; i < 30; i++) {
    a.set(b);
    const t0 = performance.now();
    sim.step();
    const t1 = performance.now();
    layout.write(sim, b);
    writeMs.push(performance.now() - t1);
    stepMs.push(t1 - t0);
  }
  // Built for drawing and never stepped, as in a WorkerTimeline.
  const shown = scenarioTimeline(spec).sim;
  const apply = new EquipmentLayout(shown).bind(shown, { load: () => undefined, held: () => [], stamp: 0 });
  const applyMs: number[] = [];
  for (let i = 0; i < 30; i++) {
    const t0 = performance.now();
    apply(a, b, (i + 1) / 31);
    applyMs.push(performance.now() - t0);
  }
  return { words: layout.words, write: median(writeMs.slice(5)), apply: median(applyMs.slice(5)), step: median(stepMs.slice(5)) };
}

console.log(`Node ${process.version}, ${frames} frames at ${fps} fps, speed ${speed}×; median per frame (95th percentile in brackets), ms\n`);
for (const n of sizes) {
  if (!(n % 100 === 0 && n > 0)) throw new Error(`SIZES: ${n} must be a whole number of hundreds`);
  const m = await mainThread(n);
  console.log(`${n.toLocaleString('en')} loads (${m.loads.toLocaleString('en')} placed)`);
  console.log(`  main thread: step ${f(m.step)} · sync ${f(m.sync)} · frame ${f(m.frame)} (${f(m.frame95)}) · fill to ${FILL} s in ${f(m.fillMs / 1000, 1)} s`);
  console.log(`  worker, per snapshot: pack ${f(packCost(n))} (in the worker)`);
  for (const tr of transports) {
    const w = await workerMode(n, tr);
    console.log(
      `  worker (${tr}): main-thread frame ${f(w.frame)} (${f(w.frame95)}) = take+interpolate ${f(w.take)} + sync ${f(w.sync)} · ${w.shown.toLocaleString('en')} loads drawn · ${w.behind}/${frames} frames behind · ${f(w.simPerWall)} sim s per s · worker ${w.fastRate} steps/s flat out (${w.fillRate} while filling: ${f(w.fillMs / 1000, 1)} s)`,
    );
  }
}

if (fleets.length) {
  console.log('\nMoving parts of equipment, median ms: written per snapshot (worker), put on the drawn nodes per frame (main thread); one main-thread step for scale');
  const fulfilment = JSON.parse(readFileSync(new URL('../examples/scenarios/fulfilment-centre.json', import.meta.url), 'utf8'));
  const rows: [string, unknown, number][] = [['fulfilment centre (example scenario)', fulfilment, 600], ...fleets.map((v): [string, unknown, number] => [`${v.toLocaleString('en')} vehicles`, fleetStressScenario({ vehicles: v }), 60])];
  for (const [name, spec, at] of rows) {
    const e = equipmentCost(spec, at);
    console.log(`  ${name}: ${e.words.toLocaleString('en')} words (${((e.words * 8) / 1024).toFixed(1)} KiB) · write ${f(e.write, 3)} · apply ${f(e.apply, 3)} · step ${f(e.step, 3)}`);
  }
}
