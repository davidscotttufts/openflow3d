import { describe, expect, it } from 'vitest';
// @ts-expect-error: plain JavaScript module without types
import { ToolPool } from '../bin/mcp-pool.mjs';

const worker = new URL('./helpers/mcp-test-worker.mjs', import.meta.url);

describe('MCP tool pool', () => {
  it('fails the job of a worker that exits, and replaces the worker', async () => {
    const pool = new ToolPool(1, worker);
    try {
      const dead = await pool.run('exit', {});
      expect(dead).toMatchObject({ ok: false, crashed: true });
      expect(dead.message).toMatch(/code 3/);
      // The pool still works: a new worker takes the next job.
      expect(await pool.run('echo', { x: 1 })).toMatchObject({ ok: true, out: { x: 1 } });
      expect(pool.count).toBe(1);
    } finally {
      pool.close();
    }
  }, 30_000);

  it('fails the job of a worker that dies of an uncaught error, with the reason', async () => {
    const pool = new ToolPool(1, worker);
    try {
      const dead = await pool.run('throw', {});
      expect(dead).toMatchObject({ ok: false, crashed: true, message: 'boom in the worker' });
      expect(await pool.run('echo', 2)).toMatchObject({ ok: true, out: 2 });
    } finally {
      pool.close();
    }
  }, 30_000);

  it('queues past its size, cancels a running job and keeps going', async () => {
    const pool = new ToolPool(1, worker);
    try {
      let job = 0;
      const long = pool.run('sleep', { ms: 60_000 }, (j: number) => (job = j));
      const next = pool.run('echo', 'after');
      expect(pool.cancel(job)).toBe(true);
      expect(await long).toMatchObject({ cancelled: true });
      expect(await next).toMatchObject({ ok: true, out: 'after' });
      expect(pool.count).toBe(1);
    } finally {
      pool.close();
    }
  }, 30_000);
});
