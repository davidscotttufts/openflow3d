// The assistant's tools in a worker: the same results, and a hard wall-clock
// limit and Stop that end the worker.
import { describe, expect, it } from 'vitest';
import { Assistant, ToolLimitError, runSimulationTool, scriptedChat, serveAssistantTools, workerToolRunner } from '../src/assistant/index.js';
import { nodeWorker, type WorkerEventLike, type WorkerLike } from '../src/worker/index.js';
import { distFresh } from './helpers/dist.js';
import { line } from './helpers/assistant.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
const limits = { maxDuration: 14_400, maxRunMs: 5_000 };
const signal = () => new AbortController().signal;

/** A worker in this thread: serveAssistantTools on one side, a WorkerLike on the other. `mode` makes it hang or fail. */
function fakeWorkers(mode: { hang?: boolean; fail?: boolean } = {}) {
  const made: { terminated: boolean }[] = [];
  const create = (): WorkerLike => {
    const fns: Record<string, ((e: WorkerEventLike) => void)[]> = { message: [], error: [], messageerror: [] };
    const me = { terminated: false };
    made.push(me);
    const inner: ((e: { data: unknown }) => void)[] = [];
    serveAssistantTools({ addEventListener: (_t, fn) => inner.push(fn), postMessage: (m) => setTimeout(() => !me.terminated && fns.message!.forEach((f) => f({ data: m })), 0) });
    return {
      postMessage: (m) =>
        setTimeout(() => {
          if (mode.fail) return fns.error!.forEach((f) => f({ message: 'out of memory' }));
          if (!mode.hang) inner.forEach((f) => f({ data: m }));
        }, 0),
      addEventListener: (type, fn) => fns[type]!.push(fn),
      terminate: () => {
        me.terminated = true;
      },
    };
  };
  return { create, made };
}

describe('workerToolRunner', () => {
  it('gives the same results as the tools in this thread, and errors as errors', async () => {
    const w = fakeWorkers();
    const run = workerToolRunner(w.create);
    const args = { scenario: line(), duration: 1200 };
    const out: Loose = await run('run_scenario', args, { limits, signal: signal() });
    const here: Loose = runSimulationTool('run_scenario', args, limits);
    expect({ ...out, wallMs: 0 }).toEqual({ ...here, wallMs: 0 });
    await expect(run('run_scenario', { scenario: line(), duration: 99_999 }, { limits, signal: signal() })).rejects.toBeInstanceOf(ToolLimitError);
    await expect(run('validate_scenario', { scenaro: 1 }, { limits, signal: signal() })).rejects.toThrow(/unknown argument "scenaro"/);
    // One worker for all of them.
    expect(w.made).toHaveLength(1);
  });

  it('ends a worker past the wall-clock limit, and starts a new one for the next call', async () => {
    const w = fakeWorkers({ hang: true });
    const run = workerToolRunner(w.create, { graceMs: 0 });
    const t0 = Date.now();
    const err: Loose = await run('run_scenario', {}, { limits: { ...limits, maxRunMs: 40 }, signal: signal() }).catch((e: Loose) => e);
    expect(err).toBeInstanceOf(ToolLimitError);
    expect(err.message).toMatch(/stopped after 40 ms of wall-clock time/);
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(w.made.map((m) => m.terminated)).toEqual([true]);
    await run('run_scenario', {}, { limits: { ...limits, maxRunMs: 10 }, signal: signal() }).catch(() => {});
    expect(w.made).toHaveLength(2);
  });

  it('ends the worker at once on Stop', async () => {
    const w = fakeWorkers({ hang: true });
    const run = workerToolRunner(w.create);
    const c = new AbortController();
    const p = run('run_scenario', {}, { limits, signal: c.signal });
    setTimeout(() => c.abort(), 10);
    await expect(p).rejects.toThrow('Stopped by the user.');
    expect(w.made[0]!.terminated).toBe(true);
    await expect(run('run_scenario', {}, { limits, signal: c.signal })).rejects.toThrow('Stopped by the user.');
  });

  it('reports a failed worker and replaces it', async () => {
    const w = fakeWorkers({ fail: true });
    const run = workerToolRunner(w.create);
    await expect(run('run_scenario', {}, { limits, signal: signal() })).rejects.toThrow(/The tool's worker failed: out of memory/);
    await expect(run('run_scenario', {}, { limits, signal: signal() })).rejects.toThrow(/worker failed/);
    expect(w.made).toHaveLength(2);
  });

  it('checks its options', () => {
    expect(() => workerToolRunner('w' as Loose)).toThrow(/create must be a function/);
    expect(() => workerToolRunner(() => ({}) as Loose, { graceMs: -1 })).toThrow(/graceMs must be a number of milliseconds, 0 or more/);
  });
});

describe('workerToolRunner on a real worker thread', () => {
  const built = distFresh();
  const file = new URL('./fixtures/assistant-worker.mjs', import.meta.url);
  // A tiny time step: hours of wall-clock time to run, if nothing stopped it.
  const slow = { ...line(), dt: 0.0002, duration: 14_000 };

  it.runIf(built)('runs a tool, then ends a slow run at the limit', async () => {
    const run = workerToolRunner(nodeWorker(file), { graceMs: 0 });
    try {
      const out: Loose = await run('check_scenario', { scenario: line() }, { limits, signal: signal() });
      expect(out.status).toMatch(/pass|warn/);
      const t0 = Date.now();
      await expect(run('run_scenario', { scenario: slow }, { limits: { ...limits, maxRunMs: 200 }, signal: signal() })).rejects.toThrow(/stopped after 200 ms of wall-clock time/);
      expect(Date.now() - t0).toBeLessThan(5000);
    } finally {
      run.close();
    }
  }, 30_000);

  it.runIf(built)('lets Stop end a long run in the middle', async () => {
    const run = workerToolRunner(nodeWorker(file));
    const a = new Assistant({ chat: scriptedChat([{ toolCalls: [{ id: 'r', name: 'run_scenario', arguments: { scenario: slow } }] }]), runner: run, limits: { maxRunMs: 60_000 } });
    try {
      const t0 = Date.now();
      const p = a.send('run the slow one');
      setTimeout(() => a.stop(), 300);
      const r = await p;
      expect(r.end).toBe('stopped');
      expect(Date.now() - t0).toBeLessThan(5000);
      expect(a.messages.find((m) => m.role === 'tool')!.content).toBe('Error: Stopped by the user.');
    } finally {
      run.close();
    }
  }, 30_000);
});
