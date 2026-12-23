// Cube-grid storage (openflow3d/equipment-extra) against the model in docs/equipment-extra.md:
// digging depth under random placement, the robot cycle as travel plus handling per bin, and
// throughput that rises with robots and then saturates at the ports; its scenario node, checks and 3D.
import { describe, expect, it } from 'vitest';
import { Simulation, buildScenario, validateKpis, validateScenario, vec3 } from '../src/core/index.js';
import { FlowMonitor, sanityChecks } from '../src/ai/index.js';
import { CubeGrid } from '../src/equipment-extra/index.js';
import { defaultRenderers, defaultTheme, materialCache } from '../src/three/index.js';
import { cubeGridRenderer } from '../src/equipment-extra/three.js';
import { distFresh } from './helpers/dist.js';

const mod = (m: string) => import(m) as Promise<any>;
const { readFileSync } = await mod('node:fs');
const { spawnSync } = await mod('node:child_process');

const PORTS: { at: [number, number]; pickTime: () => number }[] = [
  { at: [-1, 1], pickTime: () => 10 },
  { at: [-1, 5], pickTime: () => 10 },
];

/** A grid asked for a bin every second (far more than it can serve), run for `duration` seconds. */
function busy(robots: number, opts: Partial<ConstructorParameters<typeof CubeGrid>[1]> = {}, seed = 4, duration = 40_000) {
  const sim = new Simulation({ seed });
  const grid = new CubeGrid(sim, { id: 'g', position: vec3(), robots, requestInterval: () => 1, zipf: 0, ports: PORTS, ...opts });
  sim.run(duration);
  const st = (n: string) => sim.metrics.stat(`g.${n}`);
  return { sim, grid, st, perHour: (sim.metrics.count('g.delivered') * 3600) / duration };
}

describe('CubeGrid against its analytical model', () => {
  it('random placement digs (h − 1)/2 bins on average from a stack h high, at depths 4, 8 and 12', () => {
    for (const depth of [4, 8, 12]) {
      const { st } = busy(2, { depth });
      const dig = st('dig');
      const h = st('stack');
      expect(dig.count).toBeGreaterThan(1000);
      // Three standard errors of the two means together.
      const se = dig.stdev / Math.sqrt(dig.count) + h.stdev / 2 / Math.sqrt(h.count);
      expect(Math.abs(dig.mean - (h.mean - 1) / 2), `depth ${depth}`).toBeLessThan(3 * se);
      // Stacks nearly full: close to (N − 1)/2, short of it by half the room left on top.
      expect(dig.mean).toBeLessThan((depth - 1) / 2 + 3 * se);
      expect(dig.mean).toBeGreaterThan((depth - 1) / 2 - (depth - h.mean) / 2 - 3 * se);
    }
  }, 120_000);

  it('a robot cycle is its travel plus one handling time per bin lifted or lowered: h × (2 × dug + 2)', () => {
    const { grid, st } = busy(4);
    const handled = grid.handleTime * (2 * st('dig').mean + 2);
    expect(st('cycle').count).toBe(st('dig').count);
    expect(Math.abs(st('cycle').mean - st('travel').mean - handled)).toBeLessThan(1e-6);
    // Each bin dug out goes to a neighbouring stack and the robot comes back: two cells of travel at least.
    expect(st('travel').mean).toBeGreaterThan(((2 * grid.cellSize) / grid.speed) * st('dig').mean);
  }, 60_000);

  it('throughput rises with robots, then saturates at what the ports allow', () => {
    const runs = [1, 2, 4, 8, 16].map((r) => busy(r));
    const t = runs.map((r) => r.perHour);
    // Nearly in proportion at first.
    expect(t[1]!).toBeGreaterThan(1.8 * t[0]!);
    for (let i = 1; i < t.length; i++) expect(t[i]!).toBeGreaterThan(0.97 * t[i - 1]!);
    // Then flat: 16 robots do no more than 8.
    expect(t[4]! / t[3]!).toBeLessThan(1.05);
    // A port place is held from dispatch until the picked bin is lifted out: at least a cycle, a pick and a lift.
    const { st, grid } = runs[4]!;
    const bound = (2 * 2 * 3600) / (st('cycle').mean + 10 + grid.handleTime);
    expect(t[4]!).toBeLessThan(bound);
    expect(t[4]!).toBeGreaterThan(0.9 * bound);
  }, 120_000);

  it('popular bins stay near the top: a bin goes back on top of a stack, so the ones asked for most are seldom deep', () => {
    const uniform = busy(2).st('dig').mean;
    expect(busy(2, { zipf: 1 }).st('dig').mean).toBeLessThan(0.85 * uniform);
    expect(busy(2, { zipf: 1, placement: 'port' }).st('dig').mean).toBeLessThan(0.85 * uniform);
  }, 120_000);

  it('runs the same twice for a seed, and differently for another', () => {
    const a = busy(3, {}, 9, 5000).st('cycle').mean;
    expect(busy(3, {}, 9, 5000).st('cycle').mean).toBe(a);
    expect(busy(3, {}, 10, 5000).st('cycle').mean).not.toBe(a);
  });

  it('keeps every bin: in a stack, on a robot or in a port', () => {
    const { grid, sim } = busy(6, {}, 2, 3000);
    const inPorts = grid.ports.reduce((s, p) => s + p.bins.length, 0);
    const onRobots = grid.robots.filter((r) => r.bin).length;
    expect(grid.stored + inPorts + onRobots).toBe(sim.loadsCreated);
    for (const s of grid.stacks) expect(s.length).toBeLessThanOrEqual(grid.depth);
  });
});

const example = () => JSON.parse(readFileSync(new URL('../examples/equipment-extra/cube-grid.json', import.meta.url), 'utf8'));

describe('the "cubegrid" scenario node', () => {
  it('the example is valid, runs and passes every sanity check', () => {
    const spec = example();
    expect(validateScenario(spec)).toEqual([]);
    const sim = new Simulation({ seed: spec.seed });
    const built = buildScenario(sim, spec);
    expect(validateKpis(sim, built)).toEqual([]);
    const monitor = new FlowMonitor(sim);
    sim.run(spec.duration);
    const kpis = Object.fromEntries(built.kpis.map((k) => [k.name, k.value(sim)]));
    const checks = sanityChecks(sim, monitor, kpis);
    expect(checks.filter((c) => c.status !== 'pass' && c.status !== 'skip').map((c) => `${c.name}: ${c.detail}`)).toEqual([]);
    expect(kpis['Bins delivered per hour']).toBeGreaterThan(150);
    expect(sim.metrics.count('packing.consumed')).toBeGreaterThan(300);
  }, 60_000);

  it('reports bad values with the JSON path of each', () => {
    const spec = example();
    const n = spec.nodes[0];
    Object.assign(n, { depth: 0, fill: 1, placement: 'top', robots: 2.5, zipf: -1, colour: 'red' });
    n.ports = [{ at: [3, 3] }, { at: [-1, 2], output: 'nowhere', capacity: 0, pickTime: { exp: -1 } }, 'x'];
    const issues = validateScenario(spec).map((i) => `${i.path}: ${i.message}`);
    for (const want of ['nodes[0].depth', 'nodes[0].fill: must be a share from 0 to below 1', 'nodes[0].placement', 'nodes[0].robots', 'nodes[0].zipf', 'nodes[0].colour: unknown field', 'nodes[0].ports[0].at: must be a cell just outside the grid', 'nodes[0].ports[1].output: unknown node "nowhere"', 'nodes[0].ports[1].capacity', 'nodes[0].ports[1].pickTime', 'nodes[0].ports[2]: must be'])
      expect(issues.some((i) => i.startsWith(want)), `${want} in ${issues.join('\n')}`).toBe(true);
  });

  it('names its robots as parts, for failures and utilisation', () => {
    const spec = example();
    spec.failures = [{ target: 'grid/robot/5', at: 100, duration: 100 }];
    spec.kpis.push({ name: 'Robot 1 busy', utilisation: 'grid/robot/1' });
    expect(validateScenario(spec)).toEqual([]);
    spec.failures = [{ target: 'grid/robot/6', at: 100, duration: 100 }];
    expect(validateScenario(spec).map((i) => i.message)).toContain('"grid" has robots 0–5');
  });

  it('"requests waiting" warns when requests outrun the robots and ports', () => {
    const spec = example();
    spec.nodes[0].requestInterval = 3;
    const sim = new Simulation({ seed: 1 });
    const built = buildScenario(sim, spec);
    const monitor = new FlowMonitor(sim);
    sim.run(spec.duration);
    const checks = sanityChecks(sim, monitor, Object.fromEntries(built.kpis.map((k) => [k.name, k.value(sim)])));
    expect(checks.find((c) => c.name === 'requests waiting')?.detail).toMatch(/^grid has \d+ bin requests waiting/);
  }, 60_000);
});

describe('cubeGridRenderer', () => {
  it('draws the grid and ports and moves the robots with the simulation', () => {
    expect(defaultRenderers).toContain(cubeGridRenderer);
    const { sim, grid } = busy(3, {}, 2, 1);
    const v = cubeGridRenderer(grid, { theme: defaultTheme, material: materialCache() })!;
    const robot = v.object.getObjectByName('cubegrid:g:robot:0')!;
    const seen = new Set<string>();
    for (let t = 2; t < 300; t += 5) {
      sim.advanceTo(t);
      v.update!(grid, sim);
      const [x, z] = grid.cellXZ(...grid.robotCell(0));
      expect(robot.position.x).toBeCloseTo(x, 6);
      expect(robot.position.z).toBeCloseTo(z, 6);
      expect(robot.position.y).toBeCloseTo(grid.top, 6);
      seen.add(`${x.toFixed(1)},${z.toFixed(1)}`);
    }
    expect(seen.size).toBeGreaterThan(5);
  });
});

describe.skipIf(!distFresh())('the built library: CLI and pages', () => {
  const root = new URL('../', import.meta.url).pathname;
  it('openflow3d check passes the example, and its page gets scene-extra.js', async () => {
    const r = spawnSync(process.execPath, [`${root}bin/openflow3d.mjs`, 'check', `${root}examples/equipment-extra/cube-grid.json`], { encoding: 'utf8' });
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toMatch(/: pass \(7200 s, seed 1\)/);
    const runtime = readFileSync(`${root}dist/standalone/scene-extra.js`, 'utf8').replace(/<\/script/gi, '<\\/script');
    expect(runtime).toContain('cubegrid');
    const { buildScenePage } = await import(`${root}bin/build-scene.mjs`);
    expect(buildScenePage({ scenario: example() }).html).toContain(runtime);
  }, 120_000);
});
