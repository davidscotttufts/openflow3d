// A spur into a station and the station's exit: the next load waits clear of the one at the station,
// and of the one leaving along the exit. Both tests failed before the fix: the spur's front load drove
// onto the station's load while it was being processed (about 0.47 m deep, 200 to 440 times an hour in
// the goods-to-person examples, whose spur end, station and exit start were one point).
import { describe, expect, it } from 'vitest';
import { Path, Simulation, Sink, Source, Station, loadOverlaps, vec3 } from '../src/core/index.js';
import { pacer } from './helpers/yielding.js';

const mod = (m: string) => import(m) as Promise<any>;
const { spawn } = await mod('node:child_process');
const { existsSync } = await mod('node:fs');
const { fileURLToPath } = await mod('node:url');
const proc = (globalThis as any).process;

describe('a spur into a station', () => {
  it('with the spur end, the station and the exit start at one point: no overlaps, and no lockup', async () => {
    const sim = new Simulation({ seed: 1 });
    sim.on('warning', () => {});
    const done = new Sink(sim, { id: 'done' });
    // As goods-to-person had it: a 1 m arc and 0.5 m to the pick position; the exit leaves from the same point.
    const exit = sim.track({ id: 'exit', path: Path.from(vec3(-6.5, 0.8, 1), 180).straight(0.5).arc(1, 90).build(), speed: 1.2 }).connect(done);
    const pick = new Station(sim, { id: 'pick', position: vec3(-6.5, 0.8, 1), yaw: Math.PI / 2, processTime: () => 6 + sim.rng.next() * 4, output: exit });
    const spur = sim.track({ id: 'spur', path: Path.from(vec3(-5, 0.8, 0), 90).arc(1, 90).straight(0.5).build(), speed: 1.2 }).connect(pick);
    const feed = sim.track({ id: 'feed', path: Path.line(vec3(-5, 0.8, -4), vec3(-5, 0.8, 0)), speed: 1.2 }).connect(spur);
    new Source(sim, { id: 'in', output: feed, interval: 3, make: () => ({ length: 0.6, width: 0.4, height: 0.32 }) });
    let overlaps = 0;
    const pace = pacer(); // turns the event loop now and then, so the test worker can answer
    for (let t = 0.1; t <= 900; t += 0.1) {
      await pace();
      sim.advanceTo(t);
      overlaps += loadOverlaps(sim).length;
    }
    expect(overlaps).toBe(0);
    // About one load every 8.6 s at the station (8 s on average, plus the 0.65 m the next one comes up).
    expect(sim.metrics.count('done.consumed')).toBeGreaterThan(90);
  });
});

// tsx's command line, next to its esm/api entry (OF3D_TSX points at another copy, as in bench-pins.test.ts).
const tsxCli = ((): string | null => {
  const api = proc.env.OF3D_TSX ? new URL(proc.env.OF3D_TSX) : new URL('../node_modules/tsx/dist/esm/api/index.mjs', import.meta.url);
  const cli = fileURLToPath(new URL('../../cli.mjs', api));
  return existsSync(cli) ? cli : null;
})();

function run(args: string[]): Promise<{ file: string; seed: number; overlaps: Record<string, number>; processed: number }[]> {
  return new Promise((resolve, reject) => {
    const child = spawn(proc.execPath, [tsxCli!, fileURLToPath(new URL('./helpers/station-spur-run.ts', import.meta.url)), ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (d: unknown) => (out += String(d)));
    child.stderr.on('data', (d: unknown) => (err += String(d)));
    child.on('error', reject);
    child.on('close', (code: number) => (code === 0 ? resolve(JSON.parse(out.trim().split('\n').at(-1)!)) : reject(new Error(`station-spur-run exited ${code}: ${err.slice(-2000)}`))));
  });
}

describe.skipIf(!tsxCli && !proc.env.OF3D_REQUIRE_BUILD)('goods-to-person pick stations (in a child process)', () => {
  it('no overlaps between spur, station and exit at seeds 1 to 5, in all three examples', async () => {
    if (!tsxCli) throw new Error('tsx (a devDependency) is not installed: run `npm ci` (or point OF3D_TSX at tsx/esm/api)');
    const files = ['goods-to-person', 'goods-to-person-failures', 'goods-to-person-5-stations'].map((f) => fileURLToPath(new URL(`../examples/scenarios/${f}.json`, import.meta.url)));
    const rs = await run([files.join(','), '1,2,3,4,5']);
    expect(rs).toHaveLength(15);
    expect(rs.filter((r) => Object.keys(r.overlaps).length).map((r) => ({ file: r.file, seed: r.seed, overlaps: r.overlaps }))).toEqual([]);
    // Picking goes on: some 700 to 950 picks an hour in each run.
    for (const r of rs) expect(r.processed, `${r.file} seed ${r.seed}`).toBeGreaterThan(600);
  }, 300_000);
});
