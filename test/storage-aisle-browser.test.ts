// The storage aisle's stages 2 to 5 outside Node: front lanes, shuttles that serve several levels (climbing, several
// per band, a lift for shuttles only) and racks more than two deep run in openflow3d.js and in every worker script with
// the figures of a Node run; openflow3d-tools.js knows their fields; `openflow3d build` makes pages of them; a
// WorkerTimeline carries the banded shuttles to the drawn nodes; the 3D view draws lanes, bands, deep racks and the
// shuttle lift.
import { describe, expect, it } from 'vitest';
import type { InstancedMesh, Object3D } from 'three';
import { Matrix4, Vector3 } from 'three';
import { Simulation } from '../src/core/simulation.js';
import { StorageAisle } from '../src/core/equipment/storage.js';
import { scenarioTimeline } from '../src/scenario/build.js';
import { buildScenario, validateScenario } from '../src/scenario/index.js';
import { EquipmentLayout } from '../src/worker/live-equipment.js';
import { ScenarioPool, WorkerTimeline, handleRun, nodeWorker, workerScriptFor } from '../src/worker/index.js';
import { defaultTheme, materialCache } from '../src/three/index.js';
import { storageRenderer } from '../src/three/equipment.js';
import { distFresh } from './helpers/dist.js';

const mod = (m: string) => import(m) as Promise<any>;
const { readFileSync, mkdtempSync, writeFileSync, rmSync } = await mod('node:fs');
const { tmpdir } = await mod('node:os');
const { join } = await mod('node:path');
const vm = await mod('node:vm');
const root = new URL('..', import.meta.url).pathname;
const cookbook = (f: string) => JSON.parse(readFileSync(new URL(`../docs/cookbook/storage-aisle-${f}.json`, import.meta.url), 'utf8'));
const DURATION = 900;

/** Each new aisle kind: the four cookbook aisles and the bands one with a lift for shuttles only. */
const changeLift = () => {
  const s = cookbook('bands');
  s.name = 'Storage aisle with a lift for shuttles only';
  s.nodes[0].shuttle = { levels: 2, changeTime: 4, changeLift: { speed: 2, accel: 2, position: 'far-end' } };
  return s;
};
const KINDS: [string, () => any][] = [
  ['front lanes', () => cookbook('lanes')],
  ['banded shuttles', () => cookbook('bands')],
  ['climbing shuttles, two per band', () => cookbook('climb')],
  ['racks three deep', () => cookbook('deep')],
  ['a lift for shuttles only', changeLift],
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

/** What the renderer reads of an aisle every frame: each shuttle's place and the shuttle lift's. */
const moving = (sim: { nodes: Iterable<unknown> }) => {
  const a = [...sim.nodes].find((n) => n instanceof StorageAisle) as StorageAisle;
  return { shuttles: a.shuttleStates(), lift: a.shuttleLiftState(), lifts: a.liftStates().map((l) => l.y) };
};

describe('the stages in Node: every kind validates and runs', () => {
  it.each(KINDS)('%s', (_n, make) => {
    const spec = make();
    expect(validateScenario(spec)).toEqual([]);
    const r = nodeRun(spec, 300);
    expect(r.kpis.length).toBeGreaterThan(0);
  });
});

describe.skipIf(!distFresh())('openflow3d.js and openflow3d-tools.js', () => {
  it.each(KINDS)('%s: openflow3d.js validates and runs it with the figures of a Node run', async (_n, make) => {
    const w = await page('openflow3d.js');
    const O = w.OpenFlow3D;
    const spec = make();
    expect(O.validateScenario(spec)).toEqual([]);
    const sim = new O.Simulation({ seed: spec.seed });
    const built = O.buildScenario(sim, spec);
    sim.run(DURATION);
    const want = nodeRun(spec);
    expect(built.kpis.map((k: any) => ({ name: k.name, value: k.value(sim) }))).toEqual(want.kpis);
    expect(sim.metrics.snapshot()).toEqual(want.counters);
  }, 120_000);

  it('openflow3d-tools.js: the validator takes every field, and the aisle schema carries them as field detail', async () => {
    const w = await page('openflow3d.js', 'openflow3d-tools.js');
    const O = w.OpenFlow3D;
    for (const [, make] of KINDS) {
      const spec = make();
      expect(O.validateScenario(spec)).toEqual([]);
      expect(O.staticChecks(spec).filter((c: { level?: string }) => c.level === 'error')).toEqual([]);
    }
    const aisle = O.scenarioJsonSchema.properties.nodes.items.oneOf.find((n: any) => n.properties.type.const === 'aisle');
    const shuttle = aisle.properties.shuttle.properties;
    for (const k of ['levels', 'bands', 'change', 'changeTime', 'climbSpeed', 'climbAccel', 'perBand', 'deepTime', 'changeLift']) expect(shuttle[k], k).toBeDefined();
    expect(Object.keys(shuttle.changeLift.properties)).toEqual(['speed', 'accel', 'transferTime', 'position']);
    expect(aisle.properties.placement.enum).toEqual(['front-first', 'by-class', 'same-sku']);
    expect(aisle.properties.rehandleTo.enum).toEqual(['first', 'nearest']);
    expect(aisle.properties.depth.$full).toEqual({ type: 'integer', minimum: 1, maximum: 8 });
    expect(aisle.properties.front.items.properties.height).toBeDefined();
    // The compact form (what JSON.stringify gives) stays as it was.
    const compact = JSON.stringify(O.scenarioJsonSchema);
    for (const k of ['changeLift', 'rehandleTo', 'perBand', '$full']) expect(compact).not.toContain(k);
    // Bad values are still refused, with paths.
    const bad = changeLift();
    bad.nodes[0].shuttle.changeLift.position = 'middle';
    bad.nodes[0].depth = 9;
    expect(O.validateScenario(bad).map((x: { path: string }) => x.path).sort()).toEqual(['nodes[0].depth', 'nodes[0].shuttle.changeLift.position']);
  }, 120_000);
});

describe('EquipmentLayout carries banded and climbing shuttles and the shuttle lift', () => {
  const at = (spec: unknown, t: number) => {
    const tl = scenarioTimeline(spec);
    tl.seek(t);
    const layout = new EquipmentLayout(tl.sim);
    const f = new Float64Array(layout.words);
    layout.write(tl.sim, f);
    return { sim: tl.sim, f };
  };
  it.each(KINDS.slice(1, 3).concat([KINDS[4]!]))('%s: a run built for drawing shows the worker\'s state exactly, and halfway between', (_n, make) => {
    const spec = make();
    const [a, b] = [400, 401].map((t) => at(spec, t));
    const tl = scenarioTimeline(spec);
    const apply = new EquipmentLayout(tl.sim).bind(tl.sim, { load: () => undefined, held: () => [], stamp: 0 });
    apply(null, a!.f, 1);
    expect(moving(tl.sim)).toEqual(moving(a!.sim));
    apply(a!.f, b!.f, 0.5);
    const [ma, mb, half] = [moving(a!.sim), moving(b!.sim), moving(tl.sim)];
    half.shuttles.forEach((s, i) => {
      expect(s.x).toBeCloseTo((ma.shuttles[i]!.x + mb.shuttles[i]!.x) / 2, 9);
      expect(s.y).toBeCloseTo((ma.shuttles[i]!.y + mb.shuttles[i]!.y) / 2, 9);
    });
  });
});

describe.skipIf(!distFresh())('the worker scripts run every kind with the figures of a Node run', () => {
  const dir = new URL('../dist/standalone/', import.meta.url);

  it.each(['worker.js', 'worker-extra.js'])('%s: ScenarioPool runs', async (script) => {
    const pool = new ScenarioPool(nodeWorker(new URL(script, dir)), 1);
    try {
      for (const [name, make] of KINDS) {
        const spec = make();
        const r = await pool.run(spec, { duration: DURATION, counters: true });
        const d = handleRun({ of3dRun: 1, id: 0, scenario: spec, duration: DURATION, counters: true });
        expect(d.ok, name).toBe(true);
        if (!d.ok) continue;
        expect(r.kpis, name).toEqual(d.result.kpis);
        expect(r.counters, name).toEqual(d.result.counters);
        expect(r.counters, name).toEqual(nodeRun(spec).counters);
      }
    } finally {
      pool.close();
    }
  }, 240_000);

  it.each(['live-worker.js', 'worker-extra.js'])('%s: a WorkerTimeline shows what the main thread\'s own run shows', async (script) => {
    const { Worker } = await mod('node:worker_threads');
    for (const [name, make] of KINDS) {
      const spec = make();
      expect(workerScriptFor(spec, 'live')).toBe('live-worker.js');
      const wt = new WorkerTimeline(spec, { worker: new Worker(new URL(script, dir)) });
      try {
        await wt.ready();
        for (const t of [300, 610]) {
          wt.seek(t);
          await wt.ready();
          const main = scenarioTimeline(spec);
          main.seek(t);
          expect(moving(wt.sim), `${name} at ${t}`).toEqual(moving(main.sim));
          expect(wt.info!.counters, `${name} at ${t}`).toEqual(main.sim.metrics.snapshot());
        }
      } finally {
        wt.dispose();
      }
    }
  }, 240_000);
});

describe.skipIf(!distFresh())('openflow3d build', () => {
  it('makes a page of each cookbook storage-aisle-*.json, embedding the scenario as given', async () => {
    const { runNode } = await import('./helpers/spawn.js');
    const bin = new URL('../bin/openflow3d.mjs', import.meta.url).pathname;
    const tmp = mkdtempSync(join(tmpdir(), 'of3d-aisle-pages-'));
    try {
      for (const f of ['lanes', 'bands', 'climb', 'deep']) {
        const out = join(tmp, `${f}.html`);
        const r = await runNode([bin, 'build', `${root}docs/cookbook/storage-aisle-${f}.json`, '-o', out]);
        expect(r.code, `${f}: ${r.err}`).toBe(0);
        const html: string = readFileSync(out, 'utf8');
        const json = html.slice(html.indexOf('id="of3d-scene">') + 16, html.indexOf('</script>', html.indexOf('id="of3d-scene">')));
        expect(JSON.parse(json).scenario.nodes[0], f).toEqual(cookbook(f).nodes[0]);
      }
      const spec = join(tmp, 'change-lift.json');
      writeFileSync(spec, JSON.stringify(changeLift()));
      const r = await runNode([bin, 'build', spec, '-o', join(tmp, 'change-lift.html')]);
      expect(r.code, r.err).toBe(0);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }, 120_000);

  it('the page scripts carry the stages (their checks are in every script that runs a scenario)', () => {
    for (const f of ['scene.js', 'scene-extra.js', 'scene-extra-site.js', 'scene-evidence.js', 'scene-cameras.js', 'scene-cinema.js', 'scene-operations.js', 'scene-operations-cinema.js', 'openwop-viewer.js', 'mcp-app.js', 'view.js', 'worker.js', 'live-worker.js', 'worker-extra.js', 'openflow3d.js']) {
      const src: string = readFileSync(`${root}dist/standalone/${f}`, 'utf8');
      expect(src, f).toContain('the levels of the smallest band');
      expect(src, f).toContain('is a lift for shuttles that change level by lift');
    }
  });
});

/** The world-space boxes of an InstancedMesh's instances (min and max corners of each unit box, base at y = 0). */
function boxes(m: InstancedMesh): { min: Vector3; max: Vector3 }[] {
  const out: { min: Vector3; max: Vector3 }[] = [];
  const mat = new Matrix4();
  m.updateWorldMatrix(true, false);
  for (let i = 0; i < m.count; i++) {
    m.getMatrixAt(i, mat);
    mat.premultiply(m.matrixWorld);
    const a = new Vector3(-0.5, 0, -0.5).applyMatrix4(mat), b = new Vector3(0.5, 1, 0.5).applyMatrix4(mat);
    out.push({ min: a.clone().min(b), max: a.max(b) });
  }
  return out;
}
const named = (o: Object3D, name: string) => o.getObjectByName(name)!.children[0] as InstancedMesh;

describe('the 3D view draws the stages, against the simulated positions', () => {
  const draw = (spec: any) => {
    const sim = new Simulation({ seed: spec.seed });
    buildScenario(sim, spec);
    const a = [...sim.nodes].find((n) => n instanceof StorageAisle) as StorageAisle;
    const v = storageRenderer(a, { theme: defaultTheme, material: materialCache() } as never)!;
    return { sim, a, v };
  };

  it('front lanes: a belt for each lane end at its height, on its side', () => {
    const spec = cookbook('lanes');
    const { a, v } = draw(spec);
    const belts = (v.object.children.filter((c) => (c as InstancedMesh).isInstancedMesh) as InstancedMesh[]).flatMap(boxes);
    // each lane's top at its height, one belt per side it has places on
    for (const L of spec.nodes[0].front as { height: number; role: string }[]) expect(belts.filter((b) => Math.abs(b.max.y - L.height) < 1e-6 && b.max.x < 0.5).length, `${L.role} ${L.height}`).toBeGreaterThanOrEqual(1);
    const at = (h: number) => belts.filter((b) => Math.abs(b.max.y - h) < 1e-6 && b.max.x < 0.5).map((b) => Math.sign(b.min.z + b.max.z));
    // in lanes on the in side (-z, the default inSide), out lanes on the other
    for (const h of [0.8, 2.8, 4.8]) expect(new Set(at(h))).toEqual(new Set([-1, 1]));
    // no default infeed or outfeed at transferHeight beyond the lanes
    expect(a.front!.length).toBe(6);
  });

  it('banded and climbing shuttles: one per shuttle, at the place and height the simulation gives, between levels while climbing', () => {
    const spec = cookbook('climb');
    const { sim, a, v } = draw(spec);
    const shuttles = named(v.object, `aisle:${a.id}:shuttles`);
    expect(shuttles.count).toBe(a.shuttleBands!.length);
    expect(shuttles.count).toBe(4);
    let between = 0;
    for (let t = 1; t < 600; t += 1) {
      sim.advanceTo(t);
      v.update!(a, sim);
      const ss = a.shuttleStates();
      boxes(shuttles).forEach((b, i) => {
        expect((b.min.x + b.max.x) / 2).toBeCloseTo(ss[i]!.x + a.frame.origin.x, 6);
        expect(b.max.y).toBeCloseTo(ss[i]!.y - 0.01 + a.frame.origin.y, 6);
      });
      if (ss.some((s) => Math.abs(s.y - a.levelY(s.level)) > 0.05)) between++;
    }
    expect(between).toBeGreaterThan(0);
  });

  it('shuttles changing level by lift ride in it; the shuttle lift has masts and a carriage under the shuttle it carries', () => {
    const spec = changeLift();
    const { sim, a, v } = draw(spec);
    const shuttles = named(v.object, `aisle:${a.id}:shuttles`);
    const carriages = named(v.object, `aisle:${a.id}:lifts`);
    expect(carriages.count).toBe(a.liftStates().length + 1);
    expect(shuttles.count).toBe(4);
    let rode = 0;
    for (let t = 1; t < 900; t += 0.5) {
      sim.advanceTo(t);
      v.update!(a, sim);
      const c = a.shuttleLiftState()!;
      const deck = boxes(carriages).at(-1)!;
      expect((deck.min.x + deck.max.x) / 2).toBeCloseTo(c.x, 6);
      expect(deck.max.y).toBeCloseTo(c.y - 0.15, 6);
      for (const s of a.shuttleStates()) if (s.x === c.x && Math.abs(s.y - c.y) < 1e-9 && Math.abs(s.y - a.levelY(s.level)) > 0.05) rode++;
    }
    expect(rode).toBeGreaterThan(0);
    expect(a.shuttleLiftState()!.x).toBeCloseTo(a.frontLength + a.rackLength, 9);
  });

  it('racks three deep: uprights at the rack\'s full depth, every slot inside the rack', () => {
    const { a, v } = draw(cookbook('deep'));
    expect(a.depth).toBe(3);
    const uprights = (v.object.children[0] as InstancedMesh);
    const z = boxes(uprights).map((b) => Math.abs((b.min.z + b.max.z) / 2));
    const outer = a.aisleWidth / 2 + 3 * a.slotDepth;
    expect(Math.max(...z)).toBeCloseTo(outer, 6);
    for (let s = 0; s < a.slotCount; s++) expect(Math.abs(a.slotLocal(s)[2])).toBeLessThan(outer);
  });

  it('an aisle without the stages draws as before: a shuttle per level, no shuttle lift', () => {
    const spec = cookbook('bands');
    delete spec.nodes[0].shuttle;
    const { a, v } = draw(spec);
    expect(named(v.object, `aisle:${a.id}:shuttles`).count).toBe(a.levels);
    expect(named(v.object, `aisle:${a.id}:lifts`).count).toBe(a.liftStates().length);
    expect(a.shuttleLiftState()).toBeNull();
    expect(v.riders!.filter((r) => r.id.includes('/shuttle/')).length).toBe(a.levels);
  });
});
