// Runs example scenarios and counts overlaps between loads at the pick stations: on a spur, at the
// station, or on its exit. For test/station-spur.test.ts (in a child process: each run is a simulated hour).
// Usage: tsx station-spur-run.ts <scenario.json,...> <seeds, e.g. 1,2,3> [step seconds]
// Prints one JSON line: [{ file, seed, overlaps: { "pick/spur": n, ... }, processed }] (processed: picks done).
import { CollisionWorld, Simulation, box, buildScenario } from '../../src/core/index.js';
import type { Load } from '../../src/core/load.js';
import { pose } from '../../src/core/math.js';

const proc = (globalThis as unknown as { process: { argv: string[] } }).process;
const { readFileSync } = (await import('node:fs' as string)) as { readFileSync: (path: string, enc: string) => string };
const [files = '', seeds = '1', step = '0.1'] = proc.argv.slice(2);
const AT = /^(spur|pick|exit)\d+$/;
const out: { file: string; seed: number; overlaps: Record<string, number>; processed: number }[] = [];
for (const file of files.split(',')) {
  const spec = JSON.parse(readFileSync(file, 'utf8'));
  for (const seed of seeds.split(',').map(Number)) {
    const sim = new Simulation({ seed, dt: spec.dt });
    sim.on('warning', () => {});
    buildScenario(sim, { ...spec, seed });
    let processed = 0;
    sim.on('processed', () => processed++);
    const overlaps: Record<string, number> = {};
    const p = pose();
    const was = new Set<string>();
    for (let t = Number(step); t <= (spec.duration ?? 3600); t += Number(step)) {
      sim.advanceTo(t);
      const world = new CollisionWorld();
      const byId = new Map<string, Load>();
      for (const l of sim.loads as Iterable<Load>) {
        const h = l.holder;
        if (!h || !AT.test(h.id)) continue;
        h.poseOf(l, p);
        byId.set(String(l.id), l);
        world.add(String(l.id), box(l.length - 0.01, l.width - 0.01, l.height - 0.01), { x: p.x, y: p.y + 0.005, z: p.z, yaw: p.yaw, pitch: p.pitch });
      }
      const now = new Set<string>();
      for (const [a, b] of world.pairs()) {
        const key = `${a}|${b}`;
        now.add(key);
        if (was.has(key)) continue;
        // Counted once per contact, by the kinds of node holding the two loads.
        const kinds = [a, b].map((id) => byId.get(id)!.holder!.id.replace(/\d+$/, '')).sort().join('/');
        overlaps[kinds] = (overlaps[kinds] ?? 0) + 1;
      }
      was.clear();
      for (const k of now) was.add(k);
    }
    out.push({ file: file.split('/').pop()!, seed, overlaps, processed });
  }
}
console.log(JSON.stringify(out));
