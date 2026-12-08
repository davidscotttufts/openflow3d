import { describe, expect, it } from 'vitest';
import { distFresh } from './helpers/dist.js';
import { goodsToPersonSpec } from '../examples/scenarios/goods-to-person.js';
import { ScenarioPool, type WorkerLike, handleRun, nodeWorker } from '../src/worker/index.js';

const mod = (m: string) => import(m) as Promise<any>;
const { existsSync } = await mod('node:fs');
const fixture = new URL('./fixtures/pool-worker.mjs', import.meta.url);
const built = new URL('../dist/standalone/worker.js', import.meta.url);
// tsx runs the TypeScript worker script in the thread (a devDependency; OF3D_TSX points at another copy of tsx/esm/api).
const tsx = ((): string | null => {
  const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env.OF3D_TSX;
  if (env) return env;
  // (import.meta.resolve isn't available under vitest: look in node_modules.)
  const local = new URL('../node_modules/tsx/dist/esm/api/index.mjs', import.meta.url);
  return existsSync(local) ? local.href : null;
})();
// tsx is a devDependency, so in CI (OF3D_REQUIRE_BUILD=1) a missing tsx is a failure, not a skip.
const requireTsx = !!(globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env.OF3D_REQUIRE_BUILD;

// A browser Worker is a WorkerLike (type check only).
const _browser = (w: Worker): WorkerLike => w;
void _browser;

describe('ScenarioPool on real worker threads (nodeWorker)', () => {
  it('runs, then survives a crashed thread, a thrown error and a hung run', async () => {
    const pool = new ScenarioPool(nodeWorker(fixture), 2);
    expect((await pool.replicate({ name: 'ok' }, [1, 2, 3])).map((r) => r.kpis[0]!.value)).toEqual([1, 2, 3]);
    await expect(pool.run({ name: 'crash' })).rejects.toThrow(/exited \(code 3\)/);
    await expect(pool.run({ name: 'throw' })).rejects.toThrow(/boom in the worker/);
    await expect(pool.run({ name: 'hang' }, { timeout: 300 })).rejects.toThrow(/timed out after 300 ms/);
    expect(pool.size).toBe(2);
    // Replacements work, and runs queued behind a failure still finish.
    const [bad, ...good] = await Promise.allSettled([pool.run({ name: 'crash' }), ...[4, 5, 6, 7].map((seed) => pool.run({ name: 'ok' }, { seed }))]);
    expect(bad!.status).toBe('rejected');
    expect(good.map((g) => (g.status === 'fulfilled' ? g.value.kpis[0]!.value : null))).toEqual([4, 5, 6, 7]);
    pool.close();
  }, 60_000);

  it('gives up, rather than looping, when every worker fails at start-up', async () => {
    const pool = new ScenarioPool(nodeWorker(new URL('./fixtures/no-such-worker.mjs', import.meta.url)), 2);
    await expect(pool.run({ name: 'ok' })).rejects.toThrow(/ScenarioPool/);
    pool.close();
  }, 60_000);

  it.skipIf(!tsx && !requireTsx)('runs a real scenario with serveRuns() in a thread, with a warm-up, matching a direct run', async () => {
    if (!tsx) throw new Error('tsx (a devDependency) is not installed, so the TypeScript worker cannot run: run `npm ci` (or point OF3D_TSX at tsx/esm/api)');
    const pool = new ScenarioPool(nodeWorker(new URL('./fixtures/scenario-worker.mjs', import.meta.url), { workerOptions: { workerData: { tsx } } }), 2);
    const spec = goodsToPersonSpec();
    const [r] = await pool.replicate(spec, [3], { duration: 600, warmup: 120 });
    const direct = handleRun({ of3dRun: 1, id: 0, scenario: { ...spec, seed: 3 }, duration: 600, warmup: 120 });
    expect(direct.ok && direct.result.kpis).toEqual(r!.kpis);
    pool.close();
  }, 60_000);

  it.skipIf(!distFresh())('runs a real scenario in the built worker script, matching a direct run', async () => {
    const pool = new ScenarioPool(nodeWorker(built), 2);
    const spec = goodsToPersonSpec();
    const [r] = await pool.replicate(spec, [3], { duration: 600 });
    const direct = handleRun({ of3dRun: 1, id: 0, scenario: { ...spec, seed: 3 }, duration: 600 });
    expect(direct.ok && direct.result.kpis).toEqual(r!.kpis);
    pool.close();
  }, 60_000);
});

describe('ScenarioPool with adapters written for "message" only', () => {
  it('takes a raw worker_threads Worker as is, crashes included', async () => {
    const { Worker } = await mod('node:worker_threads');
    const pool = new ScenarioPool(() => new Worker(fixture) as unknown as WorkerLike, 2);
    expect((await pool.run({ name: 'ok' }, { seed: 4 })).kpis[0]!.value).toBe(4);
    await expect(pool.run({ name: 'crash' })).rejects.toThrow(/exited \(code 3\)/);
    expect((await pool.run({ name: 'ok' }, { seed: 5 })).kpis[0]!.value).toBe(5);
    pool.close();
  }, 60_000);

  it('works when the adapter ignores the event type', async () => {
    const { Worker } = await mod('node:worker_threads');
    const adapt = (): WorkerLike => {
      const w = new Worker(fixture);
      return { postMessage: (m) => w.postMessage(m), addEventListener: (_t, fn) => w.on('message', (data: unknown) => fn({ data })), terminate: () => void w.terminate() };
    };
    const pool = new ScenarioPool(adapt, 2);
    expect((await pool.replicate({ name: 'ok' }, [1, 2, 3, 4])).map((r) => r.kpis[0]!.value)).toEqual([1, 2, 3, 4]);
    // No crash events reach this adapter, but a timeout still frees the pool.
    await expect(pool.run({ name: 'crash' }, { timeout: 500 })).rejects.toThrow(/timed out/);
    expect((await pool.run({ name: 'ok' }, { seed: 9 })).kpis[0]!.value).toBe(9);
    pool.close();
  }, 60_000);
});
