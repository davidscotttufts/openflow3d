// The stacker crane of openflow3d/equipment-extra against the Bozer–White cycle-time
// formulas (docs/equipment-extra.md), its scenario node (checks with JSON paths), its
// sanity checks and its 3D view.
import { describe, expect, it, vi } from 'vitest';
import { Simulation, Sink, Source, buildScenario, runScenario, validateKpis, validateScenario, vec3 } from '../src/core/index.js';
import { FlowMonitor, sanityChecks } from '../src/ai/index.js';
import { StackerCrane, bozerWhite } from '../src/equipment-extra/index.js';
import { defaultRenderers, defaultTheme, materialCache } from '../src/three/index.js';
import { stackerRenderer } from '../src/equipment-extra/three.js';
import { distFresh } from './helpers/dist.js';

// Node modules through variables: the project has no Node type declarations.
const mod = (m: string) => import(m) as Promise<any>;
const { readFileSync } = await mod('node:fs');
const { spawnSync } = await mod('node:child_process');

/** A saturated crane: a pallet arrives and a retrieval is asked for every 20 s, faster than it can serve them. */
function saturated(dual: boolean, opts: Partial<ConstructorParameters<typeof StackerCrane>[1]> = {}, seed = 3, duration = 200_000) {
  const sim = new Simulation({ seed });
  const crane = new StackerCrane(sim, { id: 'c', position: vec3(), bays: 40, levels: 10, dual, retrieveInterval: () => 20, ...opts });
  crane.fill(crane.slotCount / 2, (i) => ({ data: { class: i < 0.2 * 400 ? 'A' : i < 0.5 * 400 ? 'B' : 'C' } }));
  new Source(sim, { id: 'in', output: crane, interval: () => 20, make: (_s, i) => ({ data: { class: i % 10 < 7 ? 'A' : i % 10 < 9 ? 'B' : 'C' } }) });
  sim.run(duration);
  return { sim, crane };
}

/**
 * The exact means of the discrete rack (locations at bay and level centres, uniform), which the
 * continuous Bozer–White formulas approximate: one-way trips for single commands, and the
 * travel between two independent locations for dual commands.
 */
function discreteMeans(c: StackerCrane) {
  const pts: [number, number][] = [];
  for (let b = 0; b < c.bays; b++) for (let l = 0; l < c.levels; l++) pts.push([c.bayX(b), c.levelY(l)]);
  const t = (a: [number, number], b: [number, number]) => c.travel(a[0], a[1], b[0], b[1]);
  const pd: [number, number] = [0, c.pdHeight];
  let one = 0;
  for (const p of pts) one += t(pd, p);
  one /= pts.length;
  let between = 0;
  for (const p of pts) for (const q of pts) between += t(p, q);
  between /= pts.length * pts.length;
  const h = c.handlingTime;
  return { single: 2 * one + 2 * h, dual: 2 * one + between + 4 * h };
}

describe('StackerCrane against Bozer and White (1984)', () => {
  it('single-command cycles: the mean is the formula T(1 + b²/3) + 2h, within 3 standard errors', () => {
    const { sim, crane } = saturated(false);
    const { T, b } = crane.rackShape();
    const formula = bozerWhite(T, b, crane.handlingTime).single;
    const exact = discreteMeans(crane).single;
    const st = sim.metrics.stat('c.cycle.single');
    const se = st.stdev / Math.sqrt(st.count);
    expect(st.count).toBeGreaterThan(5000);
    expect(sim.metrics.stat('c.cycle.dual').count).toBe(0);
    // The discrete rack is within 0.5% of the continuous one (its locations are bay and level centres).
    expect(Math.abs(exact - formula) / formula).toBeLessThan(0.005);
    // The simulated mean: within 3 standard errors of the exact mean (a 0.3% chance of a false alarm).
    expect(Math.abs(st.mean - exact)).toBeLessThan(3 * se);
    expect(Math.abs(st.mean - formula)).toBeLessThan(3 * se + Math.abs(exact - formula));
  }, 60_000);

  it('dual-command cycles: the mean is (T/30)(40 + 15b² − b³) + 4h, within 3 standard errors', () => {
    const { sim, crane } = saturated(true);
    const { T, b } = crane.rackShape();
    const formula = bozerWhite(T, b, crane.handlingTime).dual;
    const exact = discreteMeans(crane).dual;
    const st = sim.metrics.stat('c.cycle.dual');
    const se = st.stdev / Math.sqrt(st.count);
    expect(st.count).toBeGreaterThan(3500);
    expect(Math.abs(exact - formula) / formula).toBeLessThan(0.005);
    expect(Math.abs(st.mean - exact)).toBeLessThan(3 * se);
    expect(Math.abs(st.mean - formula)).toBeLessThan(3 * se + Math.abs(exact - formula));
  }, 60_000);

  it('holds for another rack shape (b = 1, square in time) and handling time', () => {
    const { sim, crane } = saturated(false, { bays: 30, levels: 12, bayPitch: 1.5, levelHeight: 1.25, travelSpeed: 3, liftSpeed: 1, handlingTime: 3 }, 7, 150_000);
    const { T, b } = crane.rackShape();
    expect(b).toBeCloseTo(1, 6);
    const st = sim.metrics.stat('c.cycle.single');
    const se = st.stdev / Math.sqrt(st.count);
    expect(Math.abs(st.mean - discreteMeans(crane).single)).toBeLessThan(3 * se);
    expect(Math.abs(st.mean - bozerWhite(T, b, 3).single) / bozerWhite(T, b, 3).single).toBeLessThan(0.01);
  }, 60_000);

  it('a dual-command cycle does two jobs in less time than two single ones', () => {
    const { crane } = saturated(true, {}, 3, 1000);
    const f = bozerWhite(crane.rackShape().T, crane.rackShape().b, crane.handlingTime);
    expect(f.dual).toBeLessThan(2 * f.single);
  });

  it('closest-open and class-based storage shorten cycles against random storage', () => {
    const mean = (assignment: 'random' | 'closest' | 'class') => saturated(false, { assignment }, 5, 60_000).sim.metrics.stat('c.cycle.single').mean;
    const random = mean('random');
    expect(mean('closest')).toBeLessThan(random * 0.9);
    expect(mean('class')).toBeLessThan(random * 0.9);
  }, 60_000);

  it('moves both axes at once: the carriage reaches the nearer coordinate first and waits for the other', () => {
    const sim = new Simulation({ seed: 1 });
    const c = new StackerCrane(sim, { id: 'c', position: vec3(), bays: 10, levels: 5 });
    const [load] = c.fill(1);
    c.requestRetrieval();
    const s = c.slots.indexOf(load!);
    const w = c.where(s);
    const tx = c.bayX(w.bay) / c.travelSpeed;
    const ty = (c.levelY(w.level) - c.pdHeight) / c.liftSpeed;
    const tt = Math.max(tx, ty);
    sim.run(tt / 2);
    const mid = c.carriage();
    expect(mid.x).toBeCloseTo(Math.min(c.bayX(w.bay), c.travelSpeed * sim.time), 6);
    expect(mid.y).toBeCloseTo(c.pdHeight + Math.min(c.levelY(w.level) - c.pdHeight, c.liftSpeed * sim.time), 6);
    sim.run(tt / 2 + 0.05);
    expect(c.carried).toBe(load);
  });

  it('runs the same twice for a seed, and differently for another', () => {
    const a = saturated(true, {}, 9, 20_000).sim.metrics.stat('c.cycle.dual').mean;
    const b = saturated(true, {}, 9, 20_000).sim.metrics.stat('c.cycle.dual').mean;
    const c = saturated(true, {}, 10, 20_000).sim.metrics.stat('c.cycle.dual').mean;
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });
});

const example = () => JSON.parse(readFileSync(new URL('../examples/equipment-extra/stacker-crane.json', import.meta.url), 'utf8'));

describe('the "stacker" scenario node', () => {
  it('the example is valid, runs, conserves loads and passes every sanity check', () => {
    const spec = example();
    expect(validateScenario(spec)).toEqual([]);
    const sim = new Simulation({ seed: spec.seed });
    const built = buildScenario(sim, spec);
    // Its KPIs read names the crane records, known before anything is recorded.
    expect(validateKpis(sim, built)).toEqual([]);
    const monitor = new FlowMonitor(sim);
    sim.run(spec.duration);
    const kpis = Object.fromEntries(built.kpis.map((k) => [k.name, k.value(sim)]));
    const checks = sanityChecks(sim, monitor, kpis);
    expect(checks.filter((c) => c.status !== 'pass' && c.status !== 'skip').map((c) => `${c.name}: ${c.detail}`)).toEqual([]);
    expect(checks.find((c) => c.name === 'connected')?.status).toBe('pass');
    expect(kpis['Pallets retrieved per hour']).toBeGreaterThan(20);
    expect(kpis['Crane utilisation']).toBeGreaterThan(0.2);
  }, 60_000);

  it('without openflow3d/equipment-extra loaded, the validator says where the type comes from', async () => {
    vi.resetModules();
    const fresh = (await import('../src/scenario/validate.js')) as typeof import('../src/scenario/validate.js');
    expect(fresh.validateScenario(example())).toContainEqual({ path: 'nodes[2].type', message: '"stacker" is in openflow3d/equipment-extra: import it before validating or building (on a page, load openflow3d-equipment-extra.js after openflow3d.js)' });
    vi.resetModules();
  });

  it('reports bad values with the JSON path of each', () => {
    const spec = example();
    const n = spec.nodes[2];
    Object.assign(n, { bays: 0, levels: 2.5, travelSpeed: -1, assignment: 'nearest', classShares: [0.8, 0.5], dual: 'yes', output: 'nowhere', speed: 3, retrieveInterval: { exp: -2 } });
    n.fill = { count: 10, share: 0.5 };
    const issues = validateScenario(spec).map((i) => `${i.path}: ${i.message}`);
    for (const want of ['nodes[2].bays', 'nodes[2].levels', 'nodes[2].travelSpeed', 'nodes[2].assignment', 'nodes[2].classShares', 'nodes[2].dual', 'nodes[2].output: unknown node "nowhere"', 'nodes[2].speed: unknown field', 'nodes[2].retrieveInterval', 'nodes[2].fill: give either count or share'])
      expect(issues.some((i) => i.startsWith(want)), `${want} in ${issues.join('\n')}`).toBe(true);
  });

  it('refuses more stock than locations, and KPI parts it does not have', () => {
    const spec = example();
    spec.nodes[2].fill = { count: 481 };
    spec.kpis.push({ name: 'x', utilisation: 'asrs/crane/1' });
    const issues = validateScenario(spec).map((i) => `${i.path}: ${i.message}`);
    expect(issues).toContain('nodes[2].fill.count: must be at most 480, the locations of 30 bays × 8 levels × 2 sides');
    expect(issues).toContain('kpis[5].utilisation: "asrs" has cranes 0–0');
  });

  it('can be failed as a whole or as crane/0', () => {
    const spec = example();
    spec.failures = [{ target: 'asrs/crane/0', at: 600, duration: 1800 }];
    expect(validateScenario(spec)).toEqual([]);
    // By the end of the failure, the crane has done nothing for 30 minutes.
    const down = runScenario(spec, { duration: 2400 }).sim.metrics.count('asrs.retrieved');
    const up = runScenario(example(), { duration: 2400 }).sim.metrics.count('asrs.retrieved');
    expect(down).toBeLessThan(up - 15);
    spec.failures = [{ target: 'asrs/crane/2', at: 600, duration: 1800 }];
    expect(validateScenario(spec).map((i) => i.message)).toContain('"asrs" has cranes 0–0');
  }, 60_000);

  it('"requests waiting" warns when retrievals outrun the crane, and "connected" when the infeed ends far from the P/D station', () => {
    const spec = example();
    spec.nodes[2].retrieveInterval = 8;
    spec.nodes[1].path.start = [-40, 0.8, -0.7];
    spec.nodes[1].path.segments = [{ straight: 20 }];
    const sim = new Simulation({ seed: 1 });
    const built = buildScenario(sim, spec);
    const monitor = new FlowMonitor(sim);
    sim.run(spec.duration);
    const checks = sanityChecks(sim, monitor, Object.fromEntries(built.kpis.map((k) => [k.name, k.value(sim)])));
    expect(checks.find((c) => c.name === 'requests waiting')?.detail).toMatch(/^asrs has \d+ retrieval requests waiting/);
    expect(checks.find((c) => c.name === 'connected')?.detail).toMatch(/asrs takes loads 1\d\.\d m from the end of infeed/);
  }, 60_000);

  it('"requests waiting" ignores a node whose backlog is an array, not a method (a pick area, demand)', () => {
    const sim = new Simulation({ seed: 1 });
    const sink = new Sink(sim, { id: 'out' });
    (sink as unknown as { backlog: unknown[] }).backlog = [1, 2, 3];
    const monitor = new FlowMonitor(sim);
    sim.run(10);
    expect(() => sanityChecks(sim, monitor, {})).not.toThrow();
    expect(sanityChecks(sim, monitor, {}).find((c) => c.name === 'requests waiting')).toBeUndefined();
  });
});

describe('stackerRenderer', () => {
  it('draws the racks and moves the crane and its carriage with the simulation', () => {
    expect(defaultRenderers).toContain(stackerRenderer);
    const { sim, crane } = saturated(true, {}, 2, 1);
    const v = stackerRenderer(crane, { theme: defaultTheme, material: materialCache() })!;
    const mast = v.object.getObjectByName('stacker:c:crane')!;
    const car = v.object.getObjectByName('carriage')!;
    let moved = false;
    for (let t = 2; t < 200; t += 3) {
      sim.advanceTo(t);
      v.update!(crane, sim);
      const p = crane.carriage();
      expect(mast.position.x).toBeCloseTo(p.x, 6);
      expect(car.position.y).toBeCloseTo(p.y, 6);
      if (p.x > 5) moved = true;
    }
    expect(moved).toBe(true);
  });
});

describe.skipIf(!distFresh())('the built library: CLI and pages', () => {
  const root = new URL('../', import.meta.url).pathname;
  it('openflow3d check passes the example; a page with a stacker gets scene-extra.js, and a plain page keeps scene.js', async () => {
    const r = spawnSync(process.execPath, [`${root}bin/openflow3d.mjs`, 'check', `${root}examples/equipment-extra/stacker-crane.json`], { encoding: 'utf8' });
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toMatch(/: pass \(7200 s, seed 1\)/);
    const runtime = (f: string) => readFileSync(`${root}dist/standalone/${f}`, 'utf8').replace(/<\/script/gi, '<\\/script');
    const { buildScenePage } = await import(`${root}bin/build-scene.mjs`);
    const page = buildScenePage({ scenario: example() }).html;
    expect(page).toContain(runtime('scene-extra.js'));
    expect(page).not.toContain(runtime('scene.js'));
    const plain = example();
    plain.nodes = plain.nodes.filter((n: { type: string; id: string }) => n.type !== 'stacker' && n.id !== 'infeed');
    plain.nodes[0].output = 'outfeed';
    plain.kpis = [];
    expect(buildScenePage({ scenario: plain }).html).toContain(runtime('scene.js'));
    // A proof or equipment records: scene-extra.js has the evidence panel and the equipment card too.
    const proof = JSON.parse(spawnSync(process.execPath, [`${root}bin/openflow3d.mjs`, 'prove', `${root}examples/equipment-extra/stacker-crane.json`, '--json'], { encoding: 'utf8' }).stdout);
    const proved = buildScenePage({ scenario: example(), proof }).html;
    expect(proved).toContain(runtime('scene-extra.js'));
    expect(runtime('scene-extra.js')).toContain('This proof was changed after it was written');
    // Cameras, a film or an operations file: scene-extra-site.js, which has those parts too.
    const cameras = { cameras: 1, list: [{ id: 'c1', kind: 'tracking', position: [0, 6, 0], target: [10, 0, 0] }] };
    const withCameras = buildScenePage({ scenario: example(), cameras }).html;
    expect(withCameras).toContain(runtime('scene-extra-site.js'));
    expect(withCameras).not.toContain(runtime('scene-cameras.js'));
    const withOperations = buildScenePage({ scenario: example(), operations: { operations: 1, name: 'No changes', kpis: [] } }).html;
    expect(withOperations).toContain(runtime('scene-extra-site.js'));
    // Camera labels are sprites: the scripts that show cameras keep three.js's sprite shader (other page scripts drop it).
    for (const f of ['scene-cameras.js', 'scene-extra-site.js']) expect(runtime(f), f).toContain('uniform float rotation');
    expect(runtime('scene.js')).not.toContain('uniform float rotation');
  }, 120_000);
});
