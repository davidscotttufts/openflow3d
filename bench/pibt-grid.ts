// PIBT against waypoint reservation on a crowded grid.
//
//   npx tsx bench/pibt-grid.ts          (a table)
//   npx tsx bench/pibt-grid.ts --json   (the same, as JSON)
//
// An 8 × 6 grid of two-way lanes at 2 m: a pickup at each row's left end, a
// drop-off at its right end, homes in the middle. 8, 16, 24 and 32 AMRs,
// 1 simulated hour per run, seeds 1-20, both traffic modes. These are the
// figures in docs/equipment.md (`traffic`); test/bench-pins.test.ts pins them.
import { Fleet, Simulation, Sink, Source, type Vec3, vec3 } from '../src/core/index.js';

export interface GridRun {
  /** Loads delivered. */
  delivered: number;
  /** Longest time (s) in which no vehicle started a move (fleet-wide). */
  stall: number;
  /** Longest time (s) one vehicle on its way to a pickup or drop-off stood still (per vehicle). */
  still: number;
  /** Lockups the fleet detected (`amr.deadlocks`). */
  lockups: number;
}

export function gridRun(seed: number, traffic: 'reserve' | 'pibt', vehicles: number, seconds = 3600): GridRun {
  const W = 8;
  const H = 6;
  const sim = new Simulation({ seed, dt: 0.1 });
  sim.on('warning', () => {}); // lockup warnings are counted, not printed
  const waypoints: Record<string, Vec3> = {};
  const lanes: [string, string][] = [];
  for (let x = 0; x < W; x++)
    for (let z = 0; z < H; z++) {
      waypoints[`w${x}_${z}`] = vec3(x * 2, 0, z * 2);
      if (x) lanes.push([`w${x - 1}_${z}`, `w${x}_${z}`]);
      if (z) lanes.push([`w${x}_${z - 1}`, `w${x}_${z}`]);
    }
  const homes: string[] = [];
  for (let x = 2; x < W - 2; x++) for (let z = 0; z < H; z++) homes.push(`w${x}_${z}`);
  const fleet = new Fleet(sim, { id: 'amr', waypoints, lanes, vehicles, homes: homes.slice(0, vehicles), handlingTime: 3, traffic, policy: { dropoff: ({ load }) => `d${String(load.dest).slice(3)}` } });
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
  let lastMoves = 0;
  let lastMoveAt = 0;
  let stall = 0;
  let still = 0;
  const since = new Map<number, number>();
  const prevAt = new Map<number, string>();
  sim.add({
    step() {
      for (const v of fleet.vehicles) {
        const p = v.pos;
        const key = v.index;
        const at = `${p.x},${p.z}`;
        const prev = since.get(key);
        if ((v.state !== 'toPickup' && v.state !== 'toDropoff') || prevAt.get(key) !== at || prev === undefined) {
          since.set(key, sim.time);
          prevAt.set(key, at);
        } else still = Math.max(still, sim.time - prev);
      }
      const m = sim.metrics.count('amr.moves');
      if (m !== lastMoves) {
        lastMoves = m;
        lastMoveAt = sim.time;
      } else stall = Math.max(stall, sim.time - lastMoveAt);
    },
  });
  sim.run(seconds);
  return { delivered: sinks.reduce((a, s) => a + sim.metrics.count(`${s.id}.consumed`), 0), stall, still, lockups: sim.metrics.count('amr.deadlocks') };
}

export interface GridRow {
  vehicles: number;
  /** Mean loads delivered per run. */
  reserve: number;
  pibt: number;
  /** pibt / reserve. */
  ratio: number;
  /** Longest stall over all seeds, per mode. */
  stallReserve: number;
  stallPibt: number;
  /** Longest time one vehicle on its way stood still, over all seeds, per mode. */
  stillReserve: number;
  stillPibt: number;
  /** Lockups detected over all seeds with reserve traffic. */
  lockups: number;
}

export function gridStudy(seeds = Array.from({ length: 20 }, (_, i) => i + 1), sizes = [8, 16, 24, 32], seconds = 3600): GridRow[] {
  return sizes.map((vehicles) => {
    const r = seeds.map((s) => gridRun(s, 'reserve', vehicles, seconds));
    const p = seeds.map((s) => gridRun(s, 'pibt', vehicles, seconds));
    const sum = (xs: GridRun[]) => xs.reduce((a, x) => a + x.delivered, 0);
    return {
      vehicles,
      reserve: sum(r) / seeds.length,
      pibt: sum(p) / seeds.length,
      ratio: sum(p) / sum(r),
      stallReserve: Math.max(...r.map((x) => x.stall)),
      stallPibt: Math.max(...p.map((x) => x.stall)),
      stillReserve: Math.max(...r.map((x) => x.still)),
      stillPibt: Math.max(...p.map((x) => x.still)),
      lockups: r.reduce((a, x) => a + x.lockups, 0),
    };
  });
}

if (import.meta.url === `file://${(globalThis as { process?: { argv: string[] } }).process?.argv[1]}`) {
  const rows = gridStudy();
  if ((globalThis as { process?: { argv: string[] } }).process?.argv.includes('--json')) console.log(JSON.stringify(rows));
  else for (const r of rows) console.log(`${r.vehicles} AMRs: reserve ${r.reserve.toFixed(1)}, pibt ${r.pibt.toFixed(1)} loads/h (${r.ratio.toFixed(2)}×); longest fleet-wide stall ${r.stallReserve.toFixed(0)} s / ${r.stallPibt.toFixed(0)} s; longest one vehicle stood still on its way ${r.stillReserve.toFixed(0)} s / ${r.stillPibt.toFixed(0)} s; reserve lockups ${r.lockups}`);
}
