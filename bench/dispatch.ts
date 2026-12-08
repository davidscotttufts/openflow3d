// A trained dispatch policy against today's rule, on held-out seeds.
//
//   npx tsx bench/dispatch.ts
//
// Two layouts, three AMRs, four pickups at different distances, one drop-off:
// - corridor: one two-way aisle with side spurs for the drop-off and homes,
//   where dispatch decides how often vehicles meet head-on;
// - loop: the same stops on a one-way loop with pass-through spurs, where
//   vehicles never meet (the control).
// fleet.linear weights over (distance, oldest wait, waiting, unclaimed) are
// trained with CMA-ES on seeds 1-5, then compared over seeds 101-110 with
// common random numbers: today's rule, a random choice, the trained weights,
// under both traffic modes.
import { type DecisionVariable, optimize } from '../src/ai/index.js';
import { pairedComparison } from '../src/scenario/index.js';

type Json = Record<string, unknown>;

export function corridorScenario(): Json {
  const wp: Record<string, number[]> = {};
  const lanes: unknown[] = [];
  const xs = [0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60];
  xs.forEach((x, i) => {
    wp[`c${x}`] = [x, 0, 0];
    if (i) lanes.push([`c${xs[i - 1]}`, `c${x}`]);
  });
  Object.assign(wp, { d: [20, 0, 8], h1: [25, 0, 5], h2: [15, 0, 5], h3: [30, 0, 5] });
  lanes.push(['c20', 'd'], ['c25', 'h1'], ['c15', 'h2'], ['c30', 'h3']);
  const stops: [string, string, number][] = [['p0', 'c10', 70], ['p1', 'c30', 90], ['p2', 'c0', 200], ['p3', 'c60', 400]];
  return {
    version: 1,
    dt: 0.1,
    duration: 4 * 3600,
    nodes: [
      ...stops.map(([p, , r]) => ({ type: 'source', id: `in-${p}`, output: p, interval: { exp: r } })),
      { type: 'fleet', id: 'amr', vehicles: 3, speed: 1.5, handlingTime: 6, waypoints: wp, lanes, homes: ['h1', 'h2', 'h3'], pickups: stops.map(([id, at]) => ({ id, at, capacity: 8 })), dropoffs: [{ id: 'drop', at: 'd', output: 'out' }] },
      { type: 'sink', id: 'out' },
    ],
    kpis: [{ name: 'Delivered / h', rate: 'out.consumed' }, { name: 'Time in system', mean: 'out.timeInSystem' }],
  };
}

export function loopScenario(): Json {
  const wp: Record<string, number[]> = {};
  const lanes: unknown[] = [];
  const K = 12;
  for (let k = 0; k <= K; k++) {
    wp[`t${k}`] = [k * 5, 0, 0];
    wp[`b${k}`] = [k * 5, 0, 6];
    if (k) lanes.push([`t${k - 1}`, `t${k}`, 'one-way'], [`b${k}`, `b${k - 1}`, 'one-way']);
  }
  lanes.push([`t${K}`, `b${K}`, 'one-way'], ['b0', 't0', 'one-way']);
  const spur = (id: string, a: string, b: string, x: number, z: number) => {
    wp[id] = [x, 0, z];
    lanes.push([a, id, 'one-way'], [id, b, 'one-way']);
  };
  const stops: [string, number, number][] = [['p0', 1, 140], ['p1', 4, 160], ['p2', 7, 150], ['p3', 11, 170]];
  for (const [p, k] of stops) spur(p, `t${k}`, `t${k + 1}`, k * 5 + 2.5, -3);
  spur('d', 'b6', 'b5', 27.5, 9);
  spur('h1', 'b3', 'b2', 12.5, 9);
  spur('h2', 'b9', 'b8', 42.5, 9);
  spur('h3', 'b11', 'b10', 52.5, 9);
  return {
    version: 1,
    dt: 0.1,
    duration: 4 * 3600,
    nodes: [
      ...stops.map(([p, , r]) => ({ type: 'source', id: `in-${p}`, output: p, interval: { exp: r } })),
      { type: 'fleet', id: 'amr', vehicles: 3, speed: 1.5, handlingTime: 6, waypoints: wp, lanes, homes: ['h1', 'h2', 'h3'], pickups: stops.map(([id]) => ({ id, at: id, capacity: 200 })), dropoffs: [{ id: 'drop', at: 'd', output: 'out' }] },
      { type: 'sink', id: 'out' },
    ],
    kpis: [{ name: 'Delivered / h', rate: 'out.consumed' }, { name: 'Time in system', mean: 'out.timeInSystem' }],
  };
}

export const SCALE = [0.05, 0.005, 0.2, 0.2];

/** A copy with the fleet's traffic mode and policy set. */
export function variant(s: Json, traffic: 'reserve' | 'pibt', policy?: unknown): Json {
  const c = structuredClone(s);
  const f = (c.nodes as Json[]).find((n) => n.id === 'amr')!;
  f.traffic = traffic;
  if (policy) f.policy = policy;
  return c;
}

export const linear = (weights: number[]) => ({ name: 'fleet.linear', params: { weights, scale: SCALE } });

/** Train fleet.linear weights on seeds 1-5 (CMA-ES). */
export function train(s: Json, traffic: 'reserve' | 'pibt', objective: 'Delivered / h' | 'Time in system'): number[] {
  const vars: DecisionVariable[] = [0, 1, 2, 3].map((i) => ({ name: `w${i}`, path: `nodes[id=amr].policy.params.weights.${i}`, min: -5, max: 5 }));
  const r = optimize(variant(s, traffic, linear([-1, 0, 0, 0])), vars, { seeds: [1, 2, 3, 4, 5], objective, maximize: objective === 'Delivered / h', budget: 600, seed: 1 });
  return [0, 1, 2, 3].map((i) => r.best.values[`w${i}`] as number);
}

if (import.meta.url === `file://${(globalThis as { process?: { argv: string[] } }).process?.argv[1]}`) {
  const held = Array.from({ length: 10 }, (_, i) => 101 + i);
  const fmt = (x: number) => x.toFixed(1);
  for (const [name, s, objective] of [['corridor', corridorScenario(), 'Delivered / h'], ['loop', loopScenario(), 'Time in system']] as const) {
    for (const traffic of ['reserve', 'pibt'] as const) {
      const w = train(s, traffic, objective);
      const rule = variant(s, traffic);
      console.log(`\n${name}, traffic ${traffic}: trained weights ${JSON.stringify(w.map((x) => +x.toFixed(3)))}`);
      for (const [label, v] of [['random', variant(s, traffic, 'fleet.random')], ['trained', variant(s, traffic, linear(w))]] as const) {
        for (const d of pairedComparison(rule, v, { seeds: held })) console.log(`  ${label} vs rule, ${d.kpi}: ${fmt(d.base.mean)} -> ${fmt(d.variant.mean)}, diff ${fmt(d.diff.mean)} [${fmt(d.diff.low)}, ${fmt(d.diff.high)}]${d.significant ? ' significant' : ''}`);
      }
    }
  }
}
