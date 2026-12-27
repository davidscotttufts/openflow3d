// Lifts that share traffic (`liftGroups`) outside Node: openflow3d.js, every worker script (worker.js, live-worker.js,
// worker-extra.js) and every page script run them with the figures of a Node run for each rule; `openflow3d build`
// makes a page of one, embedding the groups as given.
import { describe, expect, it } from 'vitest';
import { Simulation } from '../src/core/simulation.js';
import { scenarioTimeline } from '../src/scenario/build.js';
import { buildScenario, validateScenario } from '../src/scenario/index.js';
import { ScenarioPool, WorkerTimeline, handleRun, nodeWorker, workerScriptFor } from '../src/worker/index.js';
import { distFresh } from './helpers/dist.js';

const mod = (m: string) => import(m) as Promise<any>;
const { readFileSync, mkdtempSync, rmSync } = await mod('node:fs');
const { tmpdir } = await mod('node:os');
const { join } = await mod('node:path');
const vm = await mod('node:vm');
const root = new URL('..', import.meta.url).pathname;
const DURATION = 900;

const plant = () => JSON.parse(readFileSync(`${root}docs/cookbook/lift-groups.json`, 'utf8'));
const withRule = (rule: string) => {
  const s = plant();
  s.liftGroups[0].rule = rule;
  return s;
};
/** Two aisles' front lanes from 4.8 m down to 0.8 m and on to "ship", in one group (no lift node: live-worker.js runs it). */
const twoAisles = () => {
  const tote = { kind: 'tote', length: 0.6, width: 0.4, height: 0.32 };
  const track = (id: string, from: number[], to: number[], exits: string[]) => ({ type: 'track', id, path: { start: from, segments: [{ to }] }, speed: 0.5, exits });
  const aisle = (id: string, z: number) => [
    { type: 'aisle', id, position: [0, 0, z], levels: 10, bays: 10, lifts: 1, front: [{ height: 0.8, role: 'out', output: `${id}-low` }, { height: 4.8, role: 'in' }] },
    { type: 'track', id: `${id}-low`, path: { start: [-2.6, 0.8, z + 0.4], heading: 180, segments: [{ straight: 4 }] }, speed: 0.5, exits: ['ship'] },
  ];
  return {
    version: 1,
    name: 'Two aisles sharing the traffic down',
    seed: 1,
    duration: 1800,
    nodes: [
      { type: 'source', id: 'upper', output: 'main', rate: 300, load: { ...tote, dest: 'ship' } },
      track('main', [-20, 4.8, -0.4], [-12, 4.8, -0.4], ['to-a', 'to-b']),
      track('to-a', [-12, 4.8, -0.4], [-2.6, 4.8, -0.4], ['a.F2.in']),
      track('to-b', [-12, 4.8, -0.4], [-12, 4.8, -8.4], ['to-b2']),
      track('to-b2', [-12, 4.8, -8.4], [-2.6, 4.8, -8.4], ['b.F2.in']),
      ...aisle('a', 0),
      ...aisle('b', -8),
      { type: 'sink', id: 'ship', position: [-8, 0.8, 0] },
    ],
    kpis: [{ name: 'Shipped', count: 'ship.consumed' }],
    liftGroups: [{ id: 'down', members: ['a.F2.in', 'b.F2.in'] }],
  };
};
const KINDS: [string, () => any][] = [
  ['the cookbook plant (shortestQueue)', plant],
  ['nearest', () => withRule('nearest')],
  ['roundRobin', () => withRule('roundRobin')],
  ['two aisles\' front lanes (rule left out)', twoAisles],
];

/** The figures a run gives: its KPIs and its counters (how many of each event). */
function nodeRun(spec: any, duration = DURATION) {
  const sim = new Simulation({ seed: spec.seed });
  const built = buildScenario(sim, spec);
  sim.run(duration);
  return { kpis: built.kpis.map((k) => ({ name: k.name, value: k.value(sim) })), counters: sim.metrics.snapshot() };
}

/** A jsdom window with the given dist/standalone scripts run in it, in order. */
async function page(...scripts: string[]) {
  const { JSDOM } = await mod('jsdom');
  const dom = new JSDOM('<!doctype html><body></body>', { runScripts: 'outside-only', pretendToBeVisual: true, url: 'http://localhost/' });
  for (const s of scripts) new vm.Script(readFileSync(`${root}dist/standalone/${s}`, 'utf8'), { filename: s }).runInContext(dom.getInternalVMContext());
  return dom.window as any;
}

describe('in Node: every kind validates, and the group did the sharing', () => {
  it.each(KINDS)('%s', (_n, make) => {
    const spec = make();
    expect(validateScenario(spec)).toEqual([]);
    const r = nodeRun(spec);
    expect(r.counters['down.assigned']).toBeGreaterThan(0);
  });
});

describe.skipIf(!distFresh())('openflow3d.js', () => {
  it.each(KINDS)('%s: validates and runs it with the figures of a Node run', async (name, make) => {
    const O = (await page('openflow3d.js')).OpenFlow3D;
    const spec = make();
    expect(O.validateScenario(spec), name).toEqual([]);
    const sim = new O.Simulation({ seed: spec.seed });
    const built = O.buildScenario(sim, spec);
    sim.run(DURATION);
    const want = nodeRun(spec);
    expect(built.kpis.map((k: any) => ({ name: k.name, value: k.value(sim) })), name).toEqual(want.kpis);
    expect(sim.metrics.snapshot(), name).toEqual(want.counters);
  }, 120_000);
});

describe.skipIf(!distFresh())('the worker scripts run every kind with the figures of a Node run', () => {
  const dir = new URL('../dist/standalone/', import.meta.url);

  const RUNS = KINDS.flatMap(([name, make]) => ['worker.js', 'worker-extra.js'].map((script) => [script, name, make] as const));
  it.each(RUNS)('%s: ScenarioPool runs %s', async (script, name, make) => {
    const pool = new ScenarioPool(nodeWorker(new URL(script, dir)), 1);
    try {
      const spec = make();
      const r = await pool.run(spec, { duration: DURATION, counters: true });
      const d = handleRun({ of3dRun: 1, id: 0, scenario: spec, duration: DURATION, counters: true });
      expect(d.ok, name).toBe(true);
      if (!d.ok) return;
      expect(r.kpis, name).toEqual(d.result.kpis);
      expect(r.counters, name).toEqual(d.result.counters);
      expect(r.counters, name).toEqual(nodeRun(spec).counters);
    } finally {
      pool.close();
    }
  }, 120_000);

  /** Each kind in the live script workerScriptFor names for it (live-worker.js has no lifts), and in worker-extra.js. */
  const LIVE = KINDS.flatMap(([name, make]) => [...new Set([workerScriptFor(make(), 'live'), 'worker-extra.js'])].map((script) => [script, name, make] as const));
  it('workerScriptFor names live-worker.js for the groups of aisle lanes, worker-extra.js for those with lifts', () => {
    expect(LIVE.map(([script, name]) => `${script} ${name}`)).toEqual([
      'worker-extra.js the cookbook plant (shortestQueue)',
      'worker-extra.js nearest',
      'worker-extra.js roundRobin',
      "live-worker.js two aisles' front lanes (rule left out)",
      "worker-extra.js two aisles' front lanes (rule left out)",
    ]);
  });
  it.each(LIVE)('%s: a WorkerTimeline of %s shows what the main thread\'s own run shows', async (script, name, make) => {
    const { Worker } = await mod('node:worker_threads');
    const spec = make();
    const wt = new WorkerTimeline(spec, { worker: new Worker(new URL(script, dir)) });
    try {
      await wt.ready();
      for (const t of [300, 610]) {
        wt.seek(t);
        await wt.ready();
        const main = scenarioTimeline(spec);
        main.seek(t);
        expect(wt.info!.counters, `${name} at ${t}`).toEqual(main.sim.metrics.snapshot());
      }
    } finally {
      wt.dispose();
    }
  }, 120_000);
});

describe.skipIf(!distFresh())('openflow3d build and the page scripts', () => {
  it('makes a page of the cookbook lift-groups.json, embedding the groups as given', async () => {
    const { runNode } = await import('./helpers/spawn.js');
    const bin = new URL('../bin/openflow3d.mjs', import.meta.url).pathname;
    const tmp = mkdtempSync(join(tmpdir(), 'of3d-lift-groups-page-'));
    try {
      const out = join(tmp, 'lift-groups.html');
      const r = await runNode([bin, 'build', `${root}docs/cookbook/lift-groups.json`, '-o', out]);
      expect(r.code, r.err).toBe(0);
      const html: string = readFileSync(out, 'utf8');
      const json = html.slice(html.indexOf('id="of3d-scene">') + 16, html.indexOf('</script>', html.indexOf('id="of3d-scene">')));
      expect(JSON.parse(json).scenario.liftGroups).toEqual(plant().liftGroups);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }, 120_000);

  it('every script that runs a scenario carries the lift groups', () => {
    for (const f of ['scene.js', 'scene-extra.js', 'scene-extra-site.js', 'scene-evidence.js', 'scene-cameras.js', 'scene-cinema.js', 'scene-operations.js', 'scene-operations-cinema.js', 'openwop-viewer.js', 'mcp-app.js', 'view.js', 'worker.js', 'live-worker.js', 'worker-extra.js', 'openflow3d.js']) {
      const src: string = readFileSync(`${root}dist/standalone/${f}`, 'utf8');
      expect(src, f).toContain('a member belongs to one group');
    }
  });
});
