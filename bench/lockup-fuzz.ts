// Seeded fuzz of fleet lockups that have a way out (docs/equipment.md, `traffic`).
//
// Each case is a random corridor with dead-end spurs (the layout where
// reservation traffic locks up most), with fewer vehicles than spurs, so any
// lockup can be undone: there is always a free spur to move a vehicle into.
// Pickups stand on the corridor, so loaded and empty vehicles meet head on.
// A case passes if deliveries never stop for good: the longest stretch
// without a delivery, after the first, is under `GAP` seconds.
//
//   npx tsx bench/lockup-fuzz.ts            # a table
//   npx tsx bench/lockup-fuzz.ts --json     # one JSON line (test/bench-pins.test.ts)
//   npx tsx bench/lockup-fuzz.ts --cases 400
import { Simulation } from '../src/core/index.js';
import { buildScenario } from '../src/scenario/index.js';

type Json = Record<string, any>;

/** A small deterministic generator (mulberry32). */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Case `n`: corridor c0 … c(L−1) 5 m apart, spurs s0 … off random corridor waypoints (either side), vehicles < spurs. */
export function fuzzCase(n: number): Json {
  const r = rng(1000 + n);
  const int = (lo: number, hi: number) => lo + Math.floor(r() * (hi - lo + 1));
  const L = int(6, 14);
  const wp: Record<string, number[]> = {};
  const lanes: string[][] = [];
  for (let i = 0; i < L; i++) {
    wp[`c${i}`] = [i * 5, 0, 0];
    if (i) lanes.push([`c${i - 1}`, `c${i}`]);
  }
  const slots = Array.from({ length: 2 * L }, (_, k) => k);
  for (let i = slots.length - 1; i > 0; i--) {
    const j = int(0, i);
    [slots[i], slots[j]] = [slots[j]!, slots[i]!];
  }
  const S = int(3, Math.min(8, L));
  const spurs: string[] = [];
  for (const k of slots.slice(0, S)) {
    const id = `s${spurs.length}`;
    wp[id] = [(k >> 1) * 5, 0, k & 1 ? 5 : -5];
    lanes.push([`c${k >> 1}`, id]);
    spurs.push(id);
  }
  const vehicles = int(2, Math.min(6, S - 1));
  // The drop-off is a spur that isn't a home; homes are other spurs; pickups are corridor waypoints.
  const drop = spurs[vehicles] as string;
  const homes = spurs.slice(0, vehicles);
  const pickups = Array.from({ length: int(2, 3) }, (_, k) => ({ id: `p${k}`, at: `c${int(0, L - 1)}`, capacity: 8 }));
  return {
    version: 1,
    dt: 0.1,
    duration: 7200,
    nodes: [
      ...pickups.map((p) => ({ type: 'source', id: `in-${p.id}`, output: p.id, interval: { exp: int(40, 160) } })),
      { type: 'fleet', id: 'amr', vehicles, speed: 1.5, handlingTime: 6, waypoints: wp, lanes, homes, pickups, dropoffs: [{ id: 'drop', at: drop, output: 'out' }] },
      { type: 'sink', id: 'out' },
    ],
  };
}

/** Run case `n` with `seed`: deliveries, lockups, and the longest stretch without a delivery after the first. */
export function runCase(n: number, seed = 1): { case: number; delivered: number; lockups: number; gap: number } {
  const sim = new Simulation({ seed, dt: 0.1 });
  sim.on('warning', () => {});
  buildScenario(sim, fuzzCase(n) as never);
  let last = -1;
  let gap = 0;
  let count = 0;
  while (sim.time < 7200) {
    sim.run(10);
    const c = sim.metrics.count('out.consumed');
    if (c > count) {
      if (last >= 0) gap = Math.max(gap, sim.time - last);
      last = sim.time;
      count = c;
    }
  }
  if (last >= 0) gap = Math.max(gap, sim.time - last);
  return { case: n, delivered: count, lockups: sim.metrics.count('amr.deadlocks'), gap: Math.round(gap) };
}

/** Longest stretch without a delivery that still counts as recovering, in seconds. */
export const GAP = 900;

const isMain = import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('lockup-fuzz.ts');
if (isMain) {
  const json = process.argv.includes('--json');
  const k = process.argv.indexOf('--cases');
  const cases = k > 0 ? Number(process.argv[k + 1]) : 120;
  const rows = Array.from({ length: cases }, (_, n) => runCase(n));
  const stuck = rows.filter((r) => r.gap >= GAP || r.delivered === 0);
  const summary = { cases, lockedUpCases: rows.filter((r) => r.lockups > 0).length, lockups: rows.reduce((a, r) => a + r.lockups, 0), maxGap: Math.max(...rows.map((r) => r.gap)), stuck: stuck.map((r) => r.case) };
  if (json) console.log(JSON.stringify(summary));
  else {
    for (const r of rows) if (r.lockups) console.log(`case ${r.case}: ${r.delivered} delivered, ${r.lockups} lockups, longest gap ${r.gap} s${r.gap >= GAP ? '  STUCK' : ''}`);
    console.log(summary);
  }
}
