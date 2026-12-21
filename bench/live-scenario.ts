// A scenario for the live-view benchmarks (bench/live.ts, examples/browser/stress-worker.ts):
// `loops` closed conveyor loops of about 59 m, each filled by its own source
// with `per` loads, which then go round for ever. 200 × 100 = 20,000 loads.
export function liveStressScenario(opts: { loops?: number; per?: number; seed?: number } = {}) {
  const loops = opts.loops ?? 50;
  const per = opts.per ?? 100;
  const colors = ['#2f6fd6', '#0f9d8a', '#8a4fd1', '#d1662f'];
  const nodes: Record<string, unknown>[] = [];
  for (let i = 0; i < loops; i++) {
    const x = (i % 20) * 14;
    const z = Math.floor(i / 20) * 30;
    nodes.push({
      type: 'track',
      id: `loop${i}`,
      path: { start: [x, 0.8, z], heading: 90, segments: [{ straight: 20 }, { arc: [3, 180] }, { straight: 20 }, { arc: [3, 180] }] },
      speed: 1 + (i % 5) * 0.2,
      spacing: 0.02,
      exits: [`loop${i}`],
    });
    nodes.push({ type: 'source', id: `in${i}`, output: `loop${i}`, interval: 0.25, limit: per, load: { kind: 'tote', length: 0.5, width: 0.4, height: 0.3, color: colors[i % 4] } });
  }
  return { version: 1, name: `Live stress: ${loops} loops × ${per} loads`, seed: opts.seed ?? 1, duration: 3600, nodes };
}

/**
 * A scenario for the equipment part of bench/live.ts: one AMR fleet of
 * `vehicles` on a ring of waypoints (two per vehicle, 3 m apart), loads
 * fed to a pickup at one side and taken to a dropoff at the other. Most
 * vehicles wait at their homes; a vehicle costs the same to send whether it
 * moves or not.
 */
export function fleetStressScenario(opts: { vehicles?: number; seed?: number } = {}) {
  const vehicles = opts.vehicles ?? 200;
  const n = Math.max(8, vehicles * 2);
  const r = (n * 3) / (2 * Math.PI);
  const waypoints: Record<string, [number, number, number]> = {};
  const lanes: [string, string][] = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * 2 * Math.PI;
    waypoints[`w${i}`] = [Math.cos(a) * r, 0, Math.sin(a) * r];
    lanes.push([`w${i}`, `w${(i + 1) % n}`]);
  }
  const half = Math.floor(n / 2);
  const homes = Object.keys(waypoints).filter((_, i) => i !== 0 && i !== half);
  return {
    version: 1,
    name: `Live stress: ${vehicles} vehicles`,
    seed: opts.seed ?? 1,
    duration: 3600,
    nodes: [
      { type: 'source', id: 'in', output: 'belt', interval: Math.max(0.2, 40 / vehicles) },
      { type: 'track', id: 'belt', path: { start: [r + 6, 0.8, 0], segments: [{ to: [r + 1, 0.8, 0] }] }, speed: 1.5, exits: ['pickup'] },
      { type: 'fleet', id: 'amr', kind: 'amr', vehicles, speed: 1.5, handlingTime: 4, waypoints, lanes, homes, pickups: [{ id: 'pickup', at: 'w0', capacity: 8 }], dropoffs: [{ id: 'drop', at: `w${half}`, output: 'ship' }] },
      { type: 'sink', id: 'ship', position: [-r, 0, 0] },
    ],
  };
}
