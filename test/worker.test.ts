import { describe, expect, it } from 'vitest';
import { distributionCentreSpec } from '../examples/scenarios/distribution-centre.js';
import { goodsToPersonSpec } from '../examples/scenarios/goods-to-person.js';
import { ScenarioPool, type WorkerLike, handleRun } from '../src/worker/index.js';

/** An in-process stand-in for a Worker that answers asynchronously, like a real one. */
function fakeWorker(log: number[]): WorkerLike {
  let listener: ((e: { data: unknown }) => void) | null = null;
  return {
    postMessage: (m) => {
      log.push((m as { id: number }).id);
      setTimeout(() => listener?.({ data: handleRun(m as never) }), 0);
    },
    addEventListener: (_t, fn) => (listener = fn),
    terminate: () => (listener = null),
  };
}

// These run whole simulations (up to 3 × 1200 s of goods-to-person and the distribution
// centre) through the pool: under a second alone, but a full check at load average 51 took
// one past vitest's 5 s default. 60 s leaves room for that and for CI being about 3× slower.
const POOL_TIMEOUT = 60_000;

describe('ScenarioPool', () => {
  it('runs scenarios in parallel and returns results in order, matching a direct run', async () => {
    const log: number[] = [];
    const pool = new ScenarioPool(() => fakeWorker(log), 2);
    const specs = [goodsToPersonSpec({ stations: 2 }), goodsToPersonSpec({ stations: 4 }), distributionCentreSpec()];
    const res = await pool.all(specs, { duration: 1200 });
    expect(res.map((r) => r.time)).toEqual([1200, 1200, 1200].map((t) => expect.closeTo(t, 6)));
    expect(res[2]!.kpis.map((k) => k.name)).toContain('Cases sorted / h');
    const direct = handleRun({ of3dRun: 1, id: 0, scenario: specs[1], duration: 1200 });
    expect(direct.ok && direct.result.kpis).toEqual(res[1]!.kpis);
    expect(log).toHaveLength(3);
    pool.close();
  }, POOL_TIMEOUT);

  it('replications differ by seed and repeat exactly', async () => {
    const pool = new ScenarioPool(() => fakeWorker([]), 3);
    const spec = goodsToPersonSpec();
    const a = await pool.replicate(spec, [1, 2, 3], { duration: 900 });
    const b = await pool.replicate(spec, [1, 2, 3], { duration: 900 });
    expect(a.map((r) => r.kpis)).toEqual(b.map((r) => r.kpis));
    expect(JSON.stringify(a[0]!.kpis)).not.toBe(JSON.stringify(a[1]!.kpis));
    pool.close();
  }, POOL_TIMEOUT);

  it('rejects an invalid scenario with the problem paths, and keeps working', async () => {
    const pool = new ScenarioPool(() => fakeWorker([]), 1);
    await expect(pool.run({ version: 1, nodes: [{ type: 'sink' }] })).rejects.toThrow(/nodes\[0\]\.id/);
    const ok = await pool.run(goodsToPersonSpec(), { duration: 60, counters: true });
    expect(ok.counters).toBeTypeOf('object');
    pool.close();
    await expect(pool.run(goodsToPersonSpec())).rejects.toThrow(/closed/);
  }, POOL_TIMEOUT);
});
