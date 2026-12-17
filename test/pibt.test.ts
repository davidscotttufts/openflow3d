// Phase 2: the PIBT traffic planner for dense fleets.
import { describe, expect, it } from 'vitest';
import { Fleet, Simulation, Sink, Source, vec3 } from '../src/core/index.js';
import { type ScenarioSpec, buildScenario, validateScenario } from '../src/scenario/index.js';
import { distributionCentreSpec } from '../examples/scenarios/distribution-centre.js';

/** An 8 × 6 grid at 2 m: pickups down the left edge, a drop-off per row on the right, homes in the middle. */
function grid(seed: number, traffic: 'reserve' | 'pibt', vehicles: number, seconds: number, untangleAfter?: number) {
  const W = 8;
  const H = 6;
  const sim = new Simulation({ seed, dt: 0.1 });
  const waypoints: Record<string, ReturnType<typeof vec3>> = {};
  const lanes: [string, string][] = [];
  for (let x = 0; x < W; x++)
    for (let z = 0; z < H; z++) {
      waypoints[`w${x}_${z}`] = vec3(x * 2, 0, z * 2);
      if (x) lanes.push([`w${x - 1}_${z}`, `w${x}_${z}`]);
      if (z) lanes.push([`w${x}_${z - 1}`, `w${x}_${z}`]);
    }
  const homes: string[] = [];
  for (let x = 2; x < W - 2; x++) for (let z = 0; z < H; z++) homes.push(`w${x}_${z}`);
  const fleet = new Fleet(sim, { id: 'amr', waypoints, lanes, vehicles, homes: homes.slice(0, vehicles), handlingTime: 3, traffic, untangleAfter, policy: { dropoff: ({ load }) => `d${String(load.dest).slice(3)}` } });
  const sinks: Sink[] = [];
  for (let z = 0; z < H; z++) {
    const out = new Sink(sim, { id: `out${z}` });
    sinks.push(out);
    fleet.addDropoff({ id: `d${z}`, at: `w${W - 1}_${z}`, output: out });
  }
  for (let z = 0; z < H; z++) {
    const p = fleet.addPickup({ id: `p${z}`, at: `w0_${z}`, capacity: 50 });
    new Source(sim, { id: `in${z}`, output: p, interval: (s) => s.rng.exp(24), make: (s) => ({ dest: `out${Math.floor(s.rng.next() * H)}` }) });
  }
  // Invariant: no two stopped vehicles on one waypoint; track the longest time without any move.
  let shared = 0;
  let lastMoves = 0;
  let lastMoveAt = 0;
  let stall = 0;
  sim.add({
    step() {
      const nodes = fleet.vehicles.filter((v) => !(v as unknown as { moving: boolean }).moving).map((v) => v.node);
      if (new Set(nodes).size !== nodes.length) shared++;
      const m = sim.metrics.count('amr.moves');
      if (m !== lastMoves) {
        lastMoves = m;
        lastMoveAt = sim.time;
      } else stall = Math.max(stall, sim.time - lastMoveAt);
    },
  });
  sim.run(seconds);
  return { delivered: sinks.reduce((a, s) => a + sim.metrics.count(`${s.id}.consumed`), 0), shared, stall, text: JSON.stringify(sim.metrics.snapshot()) };
}

describe('PIBT traffic planner', () => {
  it('moves more loads than waypoint reservation alone on a crowded grid, never shares a waypoint, never stalls', () => {
    for (const seed of [1, 2, 3]) {
      const reserve = grid(seed, 'reserve', 16, 1800, Infinity);
      const pibt = grid(seed, 'pibt', 16, 1800);
      expect(pibt.delivered).toBeGreaterThan(reserve.delivered * 2);
      expect(pibt.shared).toBe(0);
      expect(pibt.stall).toBeLessThan(60);
    }
  }, 120_000);

  it('is reproducible', () => {
    expect(grid(4, 'pibt', 12, 900).text).toBe(grid(4, 'pibt', 12, 900).text);
  }, 60_000);

  it('can be chosen in a scenario file and runs the distribution centre', () => {
    const spec = structuredClone(distributionCentreSpec()) as ScenarioSpec;
    const fleet = (spec.nodes as unknown as Record<string, unknown>[]).find((n) => n.type === 'fleet')!;
    fleet.traffic = 'pibt';
    expect(validateScenario(spec)).toEqual([]);
    const sim = new Simulation({ seed: 1, dt: spec.dt });
    const built = buildScenario(sim, spec);
    sim.run(1800);
    expect(sim.metrics.count(`${fleet.id as string}.moves`)).toBeGreaterThan(50);
    expect(built.kpis.length).toBeGreaterThan(0);
    fleet.traffic = 'astar';
    expect(validateScenario(spec).length).toBeGreaterThan(0);
  }, 60_000);
});
