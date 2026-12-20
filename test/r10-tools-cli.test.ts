// Round 10 fixes for the CLI. Finding 2: `check`, `prove`, `verify` and `size`
// exited at once after writing --json, which cut a long answer off at the
// pipe's buffer (64 KiB on macOS) when read through a pipe, as a child
// process or `| jq` reads it. Finding 10: `assets inspect` with --json and
// several files printed one object after another, which is not one JSON value.
// Finding 8: once a replacement worker could not be started, a ScenarioPool
// with no workers left took later runs and never settled them. Finding 15:
// some commands named the library function in an error and ignored --debug.
import { describe, expect, it } from 'vitest';
import { ScenarioPool, type WorkerLike } from '../src/worker/index.js';
import { distFresh } from './helpers/dist.js';
import { runNode } from './helpers/spawn.js';

const mod = (m: string) => import(m) as Promise<any>;
const { mkdtempSync, writeFileSync, realpathSync } = await mod('node:fs');
const { tmpdir } = await mod('node:os');
const { join } = await mod('node:path');

const root = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const bin = `${root}/bin/openflow3d.mjs`;
const dir: string = realpathSync(mkdtempSync(join(tmpdir(), 'of3d-r10c-')));
const cli = (...args: string[]) => runNode([bin, ...args], { cwd: dir, timeout: 120_000 });

const P = (x: number, z: number) => [x, 0.8, z];
const line = {
  version: 1,
  name: 'cli line',
  duration: 100,
  nodes: [
    { type: 'source', id: 'src', output: 'belt', interval: { exp: 20 } },
    { type: 'track', id: 'belt', path: { start: P(0, 0), segments: [{ straight: 6 }] }, exits: ['st'] },
    { type: 'station', id: 'st', position: P(7, 0), processTime: 12, output: 'out' },
    { type: 'sink', id: 'out' },
  ],
  kpis: [{ name: 'Shipped / h', rate: 'out.consumed' }],
};

describe.skipIf(!distFresh())('--json through a pipe', () => {
  it('check writes all of a long answer before it exits', async () => {
    const files = Array.from({ length: 60 }, (_, i) => {
      const f = join(dir, `s${i}.json`);
      writeFileSync(f, JSON.stringify(line));
      return f;
    });
    const r = await cli('check', ...files, '--json');
    expect(r.out.length).toBeGreaterThan(70_000);
    const all = JSON.parse(r.out);
    expect(all).toHaveLength(60);
    expect(r.code).toBe(0);
  }, 120_000);

  it('assets inspect --json gives one object for one file, a list for several', async () => {
    const glb = `${root}/test/fixtures/draco-box.glb`;
    const one = await cli('assets', 'inspect', glb, '--json');
    expect(JSON.parse(one.out).file).toBe(glb);
    const two = await cli('assets', 'inspect', glb, glb, '--json');
    expect(JSON.parse(two.out).map((r: { file: string }) => r.file)).toEqual([glb, glb]);
  }, 120_000);
});

describe.skipIf(!distFresh())('errors from the library', () => {
  it('name the command, not the function, and --debug adds the stack', async () => {
    const ops = ['forecast-trucks', `${root}/examples/operations/truck-yard.json`, '--operations', `${root}/examples/operations/truck-yard-operations.json`, '--now', '5', '--until', '1'];
    const r = await cli(...ops);
    expect(r.code).toBe(1);
    expect(r.err.trim()).toBe('openflow3d forecast-trucks: until must be a time after now (5 s), not 1');
    const d = await cli(...ops, '--debug');
    expect(d.err).toMatch(/\n\s+at /);
  }, 120_000);
});

describe('a pool whose workers are all gone', () => {
  it('settles later runs: it starts a worker again, or says why it cannot', async () => {
    let made = 0;
    let startable = false;
    const crasher = (): WorkerLike => {
      const on: Record<string, (e: unknown) => void> = {};
      return {
        postMessage: () => setTimeout(() => on.error?.({ message: 'crash' }), 0),
        addEventListener: (t, fn) => (on[t] = fn as (e: unknown) => void),
        terminate: () => {},
      };
    };
    const pool = new ScenarioPool(() => {
      if (made++ > 0 && !startable) throw new Error('no worker today');
      return crasher();
    }, 1);
    await expect(pool.run(line)).rejects.toThrow(/crash/);
    expect(pool.size).toBe(0);
    await expect(pool.run(line)).rejects.toThrow(/no worker is running, and a new one could not be started: .*no worker today/);
    startable = true;
    await expect(pool.run(line)).rejects.toThrow(/crash/);
    pool.close();
  });
});
