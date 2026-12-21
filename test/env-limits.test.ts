// openflow3d-env limits: request size and depth, wall clock per request (the
// worker holding the environments is replaced, and the error names what closed),
// and OPENFLOW3D_ENV_MAX_ENVS. The server is a child process, so slow work never
// blocks the Vitest worker.
import { describe, expect, it } from 'vitest';
import { distFresh } from './helpers/dist.js';
const mod = (m: string) => import(m) as Promise<any>;
const { spawn, spawnSync } = await mod('node:child_process');
const { createInterface } = await mod('node:readline');
const proc = (globalThis as any).process;
const bin = new URL('../bin/openflow3d-env.mjs', import.meta.url).pathname;

const built = distFresh();

function server(env: Record<string, string> = {}) {
  const p = spawn(proc.execPath, [bin], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...proc.env, ...env } });
  let stderr = '';
  p.stderr.on('data', (d: unknown) => (stderr += String(d)));
  const replies: any[] = [];
  const waiters: ((m: any) => void)[] = [];
  createInterface({ input: p.stdout, crlfDelay: Infinity }).on('line', (l: string) => {
    const m = JSON.parse(l);
    const w = waiters.shift();
    if (w) w(m);
    else replies.push(m);
  });
  // Replies come one per request, in order.
  const nextReply = () => new Promise<any>((resolve) => (replies.length ? resolve(replies.shift()) : waiters.push(resolve)));
  let id = 0;
  const raw = (line: string) => {
    p.stdin.write(`${line}\n`);
    return nextReply();
  };
  const call = (method: string, params: unknown = {}) => raw(JSON.stringify({ id: ++id, method, params }));
  return { raw, call, stderr: () => stderr, close: () => p.kill() };
}

const queue = {
  version: 1,
  dt: 0.5,
  nodes: [
    { type: 'source', id: 'in', output: 'q', interval: { exp: 60 } },
    { type: 'track', id: 'q', path: { start: [0, 0.8, 0], segments: [{ straight: 30 }] }, speed: 1, exits: ['servers'] },
    { type: 'station', id: 'servers', position: [31, 0.8, 0], capacity: 3, processTime: { exp: 150 }, output: 'out' },
    { type: 'sink', id: 'out' },
  ],
  kpis: [{ name: 'Time in system', mean: 'out.timeInSystem' }],
};
const dc = new URL('../examples/scenarios/distribution-centre.json', import.meta.url).pathname;
const envArgs = { scenario: dc, drive: ['forklifts'], horizon: 600 };
const variables = [{ name: 'servers', path: 'nodes[id=servers].capacity', type: 'int', min: 1, max: 8 }];

describe.runIf(built)('openflow3d-env limits', () => {
  it('a request over the size limit is an error naming the limit; the server carries on', async () => {
    const s = server({ OPENFLOW3D_ENV_MAX_REQUEST_MB: '1' });
    try {
      const big = await s.raw(JSON.stringify({ id: 'big', method: 'create', params: { scenario: { ...queue, name: 'x'.repeat(2 * 1024 * 1024) } } }));
      expect(big.error.message).toMatch(/over this server's limit of 1 MB \(set OPENFLOW3D_ENV_MAX_REQUEST_MB/);
      expect((await s.call('policies')).result.length).toBeGreaterThan(0);
      expect(s.stderr()).toBe('');
    } finally {
      s.close();
    }
  }, 60_000);

  it('a request nested 100 000 deep is an error with its id, not a crash', async () => {
    const s = server();
    try {
      const deep = `${'['.repeat(100_000)}${']'.repeat(100_000)}`;
      const r = await s.raw(`{"id":"deep","method":"create","params":{"scenario":{"x":${deep}}}}`);
      expect(r.id).toBe('deep');
      expect(r.error.message).toMatch(/nested more than 64 levels deep \(.*OPENFLOW3D_ENV_MAX_DEPTH/);
      expect((await s.call('policies')).result.length).toBeGreaterThan(0);
    } finally {
      s.close();
    }
  }, 60_000);

  it('a request over the wall-clock limit is stopped; the environments close, and new ones get new ids', async () => {
    const s = server({ OPENFLOW3D_ENV_MAX_SECONDS: '2' });
    try {
      const a = (await s.call('create', envArgs)).result.env;
      expect((await s.call('reset', { env: a, seed: 1 })).error).toBeUndefined();
      const t0 = Date.now();
      // The finest time step for a week: far more than 2 s of work.
      const slow = await s.call('evaluate', { scenario: { ...queue, dt: 0.0001 }, variables, candidates: [[3]], seeds: [1], duration: 7 * 86400 });
      expect(Date.now() - t0).toBeLessThan(20_000);
      expect(slow.error.message).toMatch(/evaluate was stopped: it ran over this server's limit of 2 s of wall-clock time per request \(set OPENFLOW3D_ENV_MAX_SECONDS/);
      expect(slow.error.message).toMatch(new RegExp(`environments it held \\(${a}\\) were closed`));
      expect((await s.call('step', { env: a })).error.message).toMatch(new RegExp(`No environment ${a}`));
      // A fresh worker: environments work again, and ids are not reused.
      const b = (await s.call('create', envArgs)).result.env;
      expect(b).toBeGreaterThan(a);
      expect((await s.call('reset', { env: b, seed: 1 })).result).toBeDefined();
      // A second timeout lists only what was open then.
      const again = await s.call('evaluate', { scenario: { ...queue, dt: 0.0001 }, variables, candidates: [[3]], seeds: [1], duration: 7 * 86400 });
      expect(again.error.message).toMatch(new RegExp(`environments it held \\(${b}\\) were closed`));
    } finally {
      s.close();
    }
  }, 120_000);

  it('caps open environments with OPENFLOW3D_ENV_MAX_ENVS; closing one frees a place', async () => {
    const s = server({ OPENFLOW3D_ENV_MAX_ENVS: '2' });
    try {
      const a = (await s.call('create', envArgs)).result.env;
      (await s.call('create', envArgs)).result.env;
      const third = await s.call('create', envArgs);
      expect(third.error.message).toMatch(/too many environments open \(2, set OPENFLOW3D_ENV_MAX_ENVS to change it\)/);
      // A create that fails does not take a place.
      expect((await s.call('create', { ...envArgs, drive: ['nope'] })).error).toBeDefined();
      await s.call('close', { env: a });
      expect((await s.call('create', envArgs)).result.env).toBeGreaterThan(a);
    } finally {
      s.close();
    }
  }, 60_000);

  it('a scenario path that is not a regular file, or is over the request-size limit, is refused before it is read', async () => {
    const { mkdtempSync, writeFileSync, rmSync } = await mod('node:fs');
    const { tmpdir } = await mod('node:os');
    const dir: string = mkdtempSync(`${tmpdir()}/of3d-env-files-`);
    const fifo = `${dir}/pipe.json`;
    expect(spawnSync('mkfifo', [fifo]).status).toBe(0);
    const big = `${dir}/big.json`;
    writeFileSync(big, JSON.stringify({ ...queue, name: 'x'.repeat(2 * 1024 * 1024) }));
    const small = `${dir}/queue.json`;
    writeFileSync(small, JSON.stringify(queue));
    // A short wall-clock limit: without the check, the pipe would hold the request (and close the environment) until then.
    const s = server({ OPENFLOW3D_ENV_MAX_REQUEST_MB: '1', OPENFLOW3D_ENV_MAX_SECONDS: '5' });
    try {
      const a = (await s.call('create', envArgs)).result.env;
      const t0 = Date.now();
      const notFile = /not a regular file/;
      // A pipe with no writer: refused at once, not after the wall-clock limit.
      expect((await s.call('create', { scenario: fifo, drive: [] })).error.message).toMatch(notFile);
      expect(Date.now() - t0).toBeLessThan(4_000);
      // A device (/dev/null stands in for /dev/zero, which never ends) and a folder.
      expect((await s.call('create', { scenario: '/dev/null', drive: [] })).error.message).toMatch(/not a regular file \(a device, pipe or socket\)/);
      expect((await s.call('create', { scenario: dir, drive: [] })).error.message).toMatch(/not a regular file \(a folder\)/);
      const over = /the file is over this server's limit of 1 MB \(.*OPENFLOW3D_ENV_MAX_REQUEST_MB/;
      expect((await s.call('create', { scenario: big, drive: [] })).error.message).toMatch(over);
      // evaluate's scenario, and the operations file of create and evaluate, take the same path.
      expect((await s.call('evaluate', { scenario: fifo, variables, candidates: [[3]], seeds: [1], duration: 60 })).error.message).toMatch(notFile);
      expect((await s.call('evaluate', { scenario: big, variables, candidates: [[3]], seeds: [1], duration: 60 })).error.message).toMatch(over);
      expect((await s.call('create', { ...envArgs, operations: fifo })).error.message).toMatch(/operations ".*": not a regular file/);
      expect((await s.call('evaluate', { scenario: small, operations: '/dev/null', variables, candidates: [[3]], seeds: [1], duration: 60 })).error.message).toMatch(/operations ".*": not a regular file/);
      // The environment opened first is still there: nothing stopped the worker.
      expect((await s.call('reset', { env: a, seed: 1 })).result).toBeDefined();
      expect((await s.call('evaluate', { scenario: small, variables, candidates: [[3]], seeds: [1], duration: 60 })).result).toHaveLength(1);
    } finally {
      s.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);

  it('a bad limit in the environment stops the server at start with a message', () => {
    for (const [k, v] of [['OPENFLOW3D_ENV_MAX_SECONDS', 'abc'], ['OPENFLOW3D_ENV_MAX_ENVS', '2.5'], ['OPENFLOW3D_ENV_MAX_DEPTH', '0']] as [string, string][]) {
      const r = spawnSync(proc.execPath, [bin], { input: '', encoding: 'utf8', env: { ...proc.env, [k]: v }, timeout: 30_000 });
      expect(r.status, `${k}=${v}`).toBe(2);
      expect(r.stderr).toMatch(new RegExp(`${k} must be`));
    }
  }, 60_000);
});
