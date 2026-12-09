// The stdio servers' bounded line reader: a line over the limit is counted,
// never kept, so one huge line with no newline (hundreds of MB) gets an error
// reply instead of ending the process (readline would hold the whole line).
import { describe, expect, it } from 'vitest';
import { distFresh } from './helpers/dist.js';

const mod = (m: string) => import(m) as Promise<any>;
const proc = (globalThis as any).process;
const root = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const { PassThrough } = await mod('node:stream');
const { Buffer } = await mod('node:buffer');
const tick = () => new Promise((r) => setTimeout(r, 0));
const { spawn } = await mod('node:child_process');
const { readLines } = await mod(`${root}/bin/line-reader.mjs`);

function collect(maxBytes: number) {
  const input = new PassThrough();
  const got: unknown[] = [];
  let closed = false;
  readLines(input, { maxBytes, onLine: (l: string, b: number) => got.push([l, b]), onTooLong: (b: number) => got.push(['TOO LONG', b]), onClose: () => (closed = true) });
  return { input, got, closed: () => closed };
}

describe('readLines', () => {
  it('splits lines on bytes, keeps characters split across chunks, drops \\r, and gives sizes in bytes', async () => {
    const { input, got, closed } = collect(100);
    const euro = Buffer.from('€', 'utf8');
    input.write('a\r\nb');
    input.write(Buffer.concat([Buffer.from('c'), euro.subarray(0, 1)]));
    input.write(Buffer.concat([euro.subarray(1), Buffer.from('\n\nlast')]));
    input.end();
    await tick();
    expect(got).toEqual([['a', 2], ['bc€', 5], ['', 0], ['last', 4]]);
    expect(closed()).toBe(true);
  });

  it('counts a line over the limit in bytes (not UTF-16 units), reports it once, and carries on', async () => {
    const { input, got } = collect(10);
    input.write('€€€€'); // 4 characters, 12 bytes
    input.write('\nok\n');
    input.write('x'.repeat(5));
    input.write('y'.repeat(50));
    input.end(); // a line over the limit at the end of input is reported too
    await tick();
    expect(got).toEqual([['TOO LONG', 12], ['ok', 2], ['TOO LONG', 55]]);
  });
});

/** Start a server, send 600 MiB of "a" with no newline, then a newline and `after`; return its replies and stderr. */
async function hugeLine(bin: string, env: Record<string, string>, after: string) {
  const p = spawn(proc.execPath, [`${root}/bin/${bin}`], { env: { ...proc.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
  let out = '';
  let err = '';
  p.stdout.on('data', (d: unknown) => (out += d));
  p.stderr.on('data', (d: unknown) => (err += d));
  const exited = new Promise((r) => p.on('exit', r));
  p.stdin.on('error', () => {}); // a server that died closes the pipe
  const chunk = Buffer.alloc(1 << 20, 'a');
  for (let i = 0; i < 600 && p.exitCode === null; i++) if (!p.stdin.write(chunk)) await Promise.race([new Promise((r) => p.stdin.once('drain', r)), exited]);
  p.stdin.write(`\n${after}\n`);
  const deadline = Date.now() + 50_000;
  while (out.trim().split('\n').length < 2 && p.exitCode === null && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
  const exitCode = p.exitCode;
  p.kill();
  return { replies: out.trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)), err, exitCode };
}

// Past about 512 MiB a JavaScript string cannot hold the line at all: readline ended both servers here.
describe.skipIf(!distFresh())('the stdio servers and a huge line', () => {
  it('openflow3d-mcp answers a 600 MiB line with no newline with -32600 and keeps serving', async () => {
    const { replies, err, exitCode } = await hugeLine('openflow3d-mcp.mjs', { OPENFLOW3D_MCP_MAX_REQUEST_MB: '1' }, '{"jsonrpc":"2.0","id":9,"method":"ping"}');
    expect(err).toBe('');
    expect(exitCode).toBeNull();
    expect(replies[0]).toMatchObject({ id: null, error: { code: -32600, message: expect.stringMatching(/the message is 600 MB, over this server's limit of 1 MB/) } });
    expect(replies[1]).toMatchObject({ jsonrpc: '2.0', id: 9, result: { resultType: 'complete' } });
  }, 60_000);

  it('openflow3d-env answers it with an error and keeps serving', async () => {
    const { replies, err, exitCode } = await hugeLine('openflow3d-env.mjs', { OPENFLOW3D_ENV_MAX_REQUEST_MB: '1' }, '{"id":9,"method":"policies"}');
    expect(err).toBe('');
    expect(exitCode).toBeNull();
    expect(replies[0]).toEqual({ id: null, error: { message: expect.stringMatching(/the request is 600 MB, over this server's limit of 1 MB/) } });
    expect(replies[1].id).toBe(9);
    expect(replies[1].error).toBeUndefined();
  }, 60_000);
});

/** Lines through a server; resolves with its replies once `n` have arrived. */
function exchange(bin: string, env: Record<string, string>, lines: string[], n: number) {
  const p = spawn(proc.execPath, [`${root}/bin/${bin}`], { env: { ...proc.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
  let out = '';
  return new Promise<any[]>((resolve) => {
    p.stdout.on('data', (d: unknown) => {
      out += d;
      const got = out.trim().split('\n').filter(Boolean);
      if (got.length >= n) {
        p.kill();
        resolve(got.map((l) => JSON.parse(l)));
      }
    });
    p.stdin.write(lines.map((l) => `${l}\n`).join(''));
  });
}

describe.skipIf(!distFresh())('request size is counted in bytes of UTF-8 by both servers', () => {
  // 400 000 "€" is 400 000 UTF-16 units (under 1 MB) but 1 200 000 bytes (over it).
  const euros = '€'.repeat(400_000);
  it('openflow3d-mcp', async () => {
    const r = await exchange('openflow3d-mcp.mjs', { OPENFLOW3D_MCP_MAX_REQUEST_MB: '1' }, [JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping', params: { x: euros } }), '{"jsonrpc":"2.0","id":2,"method":"ping"}'], 2);
    expect(r[0]).toMatchObject({ id: null, error: { code: -32600, message: expect.stringMatching(/the message is 1\.\d+ MB, over this server's limit of 1 MB/) } });
    expect(r[1].id).toBe(2);
  }, 30_000);
  it('openflow3d-env', async () => {
    const r = await exchange('openflow3d-env.mjs', { OPENFLOW3D_ENV_MAX_REQUEST_MB: '1' }, [JSON.stringify({ id: 1, method: 'policies', params: { x: euros } }), '{"id":2,"method":"policies"}'], 2);
    expect(r[0]).toEqual({ id: null, error: { message: expect.stringMatching(/over this server's limit of 1 MB/) } });
    expect(r[1].id).toBe(2);
  }, 30_000);
});
