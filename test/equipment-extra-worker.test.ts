// openflow3d/equipment-extra in the background worker and the pooled runner: a
// WorkerTimeline carries the crane's carriage, the robots and the trains to the
// nodes the main thread draws; worker-extra.js runs both jobs with these node
// types; the plain workers say where to find them; workerScriptFor picks the script.
import { describe, expect, it } from 'vitest';
import '../src/equipment-extra/index.js';
import { scenarioTimeline } from '../src/scenario/build.js';
import { EquipmentLayout } from '../src/worker/live-equipment.js';
import { StackerCrane, CubeGrid, TuggerTrain } from '../src/equipment-extra/index.js';
import { ScenarioPool, WorkerTimeline, handleRun, nodeWorker, workerScriptFor } from '../src/worker/index.js';
import { distFresh } from './helpers/dist.js';

const mod = (m: string) => import(m) as Promise<any>;
const { existsSync, readFileSync } = await mod('node:fs');
const example = (f: string) => JSON.parse(readFileSync(new URL(`../examples/equipment-extra/${f}`, import.meta.url), 'utf8'));
const tsx = ((): string | null => {
  const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env.OF3D_TSX;
  if (env) return env;
  const local = new URL('../node_modules/tsx/dist/esm/api/index.mjs', import.meta.url);
  return existsSync(local) ? local.href : null;
})();

const stacker = example('stacker-crane.json');
const grid = example('cube-grid.json');
const tugger = example('tugger-milk-run.json');

/** What the renderers read of each extra node: the carriage, every robot's cell, every train's place. */
function moving(sim: { nodes: Iterable<unknown> }): Record<string, number[]> {
  const out: Record<string, number[]> = {};
  for (const n of sim.nodes) {
    if (n instanceof StackerCrane) out[n.id] = [n.carriage().x, n.carriage().y];
    if (n instanceof CubeGrid) out[n.id] = n.robots.flatMap((_, i) => n.robotCell(i));
    if (n instanceof TuggerTrain) out[n.id] = n.trains.map((_, i) => n.trainAt(i));
  }
  return out;
}

describe('EquipmentLayout carries the extras\' moving parts', () => {
  const at = (spec: unknown, t: number) => {
    const tl = scenarioTimeline(spec);
    tl.seek(t);
    const layout = new EquipmentLayout(tl.sim);
    const f = new Float64Array(layout.words);
    layout.write(tl.sim, f);
    return { sim: tl.sim, f };
  };
  const shown = (spec: unknown) => {
    const tl = scenarioTimeline(spec);
    return { sim: tl.sim, apply: new EquipmentLayout(tl.sim).bind(tl.sim, { load: () => undefined, held: () => [], stamp: 0 }) };
  };

  it.each([
    ['stacker crane', stacker, [400, 1300]],
    ['cube grid', grid, [300, 1100]],
    ['tugger train', tugger, [750, 1400]],
  ])('%s: a run built for drawing shows the worker\'s state exactly, and halfway between two snapshots', (_name, spec, times) => {
    const [a, b] = (times as number[]).map((t) => at(spec, t));
    const s = shown(spec);
    const still = moving(s.sim);
    s.apply(null, a!.f, 1);
    const want = moving(a!.sim);
    expect(moving(s.sim)).toEqual(want);
    // It moved: without the layout the drawn run would still show time 0.
    expect(want).not.toEqual(still);
    s.apply(a!.f, b!.f, 0.5);
    const wb = moving(b!.sim);
    const half = moving(s.sim);
    for (const id of Object.keys(want))
      want[id]!.forEach((v, i) => {
        if (spec !== tugger) expect(half[id]![i]).toBeCloseTo((v + wb[id]![i]!) / 2, 9);
        else {
          // Forward round the loop.
          const L = ([...s.sim.nodes].find((n) => n instanceof TuggerTrain) as TuggerTrain).length;
          expect(half[id]![i]).toBeCloseTo(v + ((((wb[id]![i]! - v) % L) + L) % L) / 2, 9);
        }
      });
  });

  it('a tugger train crossing the depot goes forward round the loop, not back along it', () => {
    const tl = scenarioTimeline(tugger);
    // On its way round (135 m along the route).
    tl.seek(750);
    const t = [...tl.sim.nodes].find((n) => n instanceof TuggerTrain) as TuggerTrain;
    const layout = new EquipmentLayout(tl.sim);
    const s = shown(tugger);
    const fa = new Float64Array(layout.words);
    const fb = new Float64Array(layout.words);
    layout.write(tl.sim, fa);
    expect(t.trainAt(0)).toBeCloseTo(135, 9);
    const k = [...fa].findIndex((v) => v === t.trainAt(0));
    expect([...fa].filter((v) => v === t.trainAt(0))).toHaveLength(1);
    fa[k] = t.length - 2;
    fb.set(fa);
    fb[k] = 2;
    s.apply(fa, fb, 0.5);
    const shownTrain = [...s.sim.nodes].find((n) => n instanceof TuggerTrain) as TuggerTrain;
    expect(shownTrain.trainAt(0)).toBeCloseTo(t.length, 9);
  });
});

describe('workerScriptFor', () => {
  it('picks worker-extra.js for a scenario with extra nodes, else the plain script for the job', () => {
    expect(workerScriptFor(stacker)).toBe('worker-extra.js');
    expect(workerScriptFor(tugger, 'live')).toBe('worker-extra.js');
    const plain = { version: 1, nodes: [{ type: 'source', id: 'a', output: 'b' }, { type: 'sink', id: 'b' }] };
    expect(workerScriptFor(plain)).toBe('worker.js');
    expect(workerScriptFor(plain, 'live')).toBe('live-worker.js');
    expect(workerScriptFor(null, 'live')).toBe('live-worker.js');
    expect(() => workerScriptFor(plain, 'both' as never)).toThrow(/use must be "run" or "live"/);
  });
});

describe('worker-extra.js: runs and live views of scenarios with extra nodes', () => {
  it.skipIf(!tsx)('from source in a thread: a WorkerTimeline shows the same crane, robots and trains as the main thread\'s own run', async () => {
    const { Worker } = await mod('node:worker_threads');
    for (const spec of [stacker, grid, tugger]) {
      const w = new Worker(new URL('./fixtures/live-worker.mjs', import.meta.url), { workerData: { tsx, script: '../../src/standalone/worker-extra.ts' } });
      const wt = new WorkerTimeline(spec, { worker: w });
      try {
        await wt.ready();
        for (const t of [750, 1350]) {
          wt.seek(t);
          await wt.ready();
          const main = scenarioTimeline(spec);
          main.seek(t);
          expect(moving(wt.sim)).toEqual(moving(main.sim));
          expect(wt.info!.counters).toEqual(main.sim.metrics.snapshot());
        }
      } finally {
        wt.dispose();
      }
    }
  }, 120_000);

  it.skipIf(!tsx)('from source in a thread: ScenarioPool runs match a direct run', async () => {
    const pool = new ScenarioPool(nodeWorker(new URL('./fixtures/live-worker.mjs', import.meta.url), { workerOptions: { workerData: { tsx, script: '../../src/standalone/worker-extra.ts' } } }), 2);
    try {
      const rs = await pool.replicate(stacker, [1, 2], { duration: 1800 });
      for (const r of rs) {
        const d = handleRun({ of3dRun: 1, id: 0, scenario: { ...stacker, seed: r.seed }, duration: 1800 });
        expect(d.ok && d.result.kpis).toEqual(r.kpis);
      }
    } finally {
      pool.close();
    }
  }, 120_000);

  it.skipIf(!distFresh())('built: worker-extra.js runs the extras; worker.js and live-worker.js name it', async () => {
    const dir = new URL('../dist/standalone/', import.meta.url);
    const pool = new ScenarioPool(nodeWorker(new URL('worker-extra.js', dir)), 1);
    try {
      const [r] = await pool.replicate(grid, [4], { duration: 1200 });
      const d = handleRun({ of3dRun: 1, id: 0, scenario: { ...grid, seed: 4 }, duration: 1200 });
      expect(d.ok && d.result.kpis).toEqual(r!.kpis);
    } finally {
      pool.close();
    }
    const plain = new ScenarioPool(nodeWorker(new URL('worker.js', dir)), 1);
    try {
      await expect(plain.run(stacker)).rejects.toThrow(/"stacker" is in openflow3d\/equipment-extra.*use the worker-extra\.js script/s);
    } finally {
      plain.close();
    }
    const { Worker } = await mod('node:worker_threads');
    const wt = new WorkerTimeline(tugger, { worker: new Worker(new URL('live-worker.js', dir)) });
    try {
      // The main thread builds the scenario (this test registered the extras); the plain live worker can't.
      const err = await new Promise<string>((resolve) => wt.on('error', (e: Error) => resolve(e.message)));
      expect(err).toMatch(/"tugger" is in openflow3d\/equipment-extra.*use the worker-extra\.js script/s);
    } finally {
      wt.dispose();
    }
  }, 120_000);
});

describe.skipIf(!distFresh())('openflow3d batch (the pooled runner of batch and studio) with extra nodes', () => {
  it('runs a tugger scenario in its worker threads, with the figures of run --seed', async () => {
    const { runNode } = await import('./helpers/spawn.js');
    const { mkdtempSync, writeFileSync, copyFileSync } = await mod('node:fs');
    const { tmpdir } = await mod('node:os');
    const { join } = await mod('node:path');
    const bin = new URL('../bin/openflow3d.mjs', import.meta.url).pathname;
    const dir = mkdtempSync(join(tmpdir(), 'of3d-batch-extra-'));
    copyFileSync(new URL('../examples/equipment-extra/tugger-milk-run.json', import.meta.url), join(dir, 'tugger.json'));
    writeFileSync(join(dir, 'jobs.json'), JSON.stringify({ jobs: [{ name: 'milk-run', scenario: 'tugger.json', seeds: [2], duration: 3600 }] }));
    const b = await runNode([bin, 'batch', join(dir, 'jobs.json'), '-o', join(dir, 'out'), '--parallel', '1']);
    expect(b.code, b.err).toBe(0);
    const res = JSON.parse(readFileSync(join(dir, 'out/results.json'), 'utf8'));
    const r = await runNode([bin, 'run', join(dir, 'tugger.json'), '--seed', '2', '--duration', '3600', '--json']);
    expect(r.code, r.err).toBe(0);
    expect(res.jobs[0].runs[0].kpis).toEqual(JSON.parse(r.out).kpis);
  }, 120_000);
});
