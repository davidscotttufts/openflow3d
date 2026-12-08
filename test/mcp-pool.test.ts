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

describe('MCP tool pool: budgets', () => {
  it('stops a job that runs over its wall-clock limit, replaces the worker and keeps going', async () => {
    const pool = new ToolPool(1, worker, { timeoutMs: 300 });
    try {
      const t0 = Date.now();
      const r = await pool.run('spin', {});
      expect(r).toMatchObject({ ok: false, timedOut: true });
      expect(r.message).toMatch(/0\.3 s of wall-clock time/);
      expect(Date.now() - t0).toBeLessThan(10_000);
      expect(await pool.run('echo', 'after')).toMatchObject({ ok: true, out: 'after' });
      // A job that finishes in time is not touched by its (cleared) timer.
      expect(await pool.run('sleep', { ms: 50 })).toMatchObject({ ok: true, out: 'slept' });
    } finally {
      pool.close();
    }
  }, 30_000);

  it('a worker that runs out of its heap fails its job only', async () => {
    const pool = new ToolPool(1, worker, { maxMemoryMb: 64 });
    try {
      const r = await pool.run('oom', {});
      expect(r).toMatchObject({ ok: false, crashed: true });
      expect(r.message).toMatch(/memory/i);
      expect(await pool.run('echo', 1)).toMatchObject({ ok: true, out: 1 });
    } finally {
      pool.close();
    }
  }, 60_000);

  it('refuses a timeout beyond what a timer can hold', () => {
    expect(() => new ToolPool(1, worker, { timeoutMs: 1e10 })).toThrow(/timeoutMs must be/);
  });
});
