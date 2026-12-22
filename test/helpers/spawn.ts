// Run a child process without blocking the test worker. spawnSync stops the
// worker's event loop for as long as the child runs, and on a busy machine a
// long one makes Vitest's worker RPC time out ("[vitest-worker]: Timeout
// calling onTaskUpdate") even though the test itself passes.
const mod = (m: string) => import(m) as Promise<any>;
const { spawn } = await mod('node:child_process');

export interface Ran {
  code: number | null;
  out: string;
  err: string;
}

/** Run `cmd args`, resolving with its exit code and output; killed after `timeout` ms (default 55 s). */
export function runAsync(cmd: string, args: string[], opts: { cwd?: string; timeout?: number; input?: string; env?: Record<string, string | undefined> } = {}): Promise<Ran> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd: opts.cwd, stdio: ['pipe', 'pipe', 'pipe'], ...(opts.env ? { env: opts.env } : {}) });
    let out = '';
    let err = '';
    child.stdout.setEncoding('utf8').on('data', (d: string) => (out += d));
    child.stderr.setEncoding('utf8').on('data', (d: string) => (err += d));
    const timer = setTimeout(() => child.kill('SIGKILL'), opts.timeout ?? 55_000);
    child.on('error', (e: Error) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code: number | null) => {
      clearTimeout(timer);
      resolve({ code, out, err });
    });
    // A child that exits before reading its input (or fails to start) closes the pipe: writing then
    // raises EPIPE on stdin, which would surface as an unhandled error. The exit code and output
    // still come through 'close'; the write simply had no reader.
    child.stdin.on('error', () => {});
    if (child.exitCode === null && !child.killed && child.stdin.writable) child.stdin.end(opts.input ?? '');
  });
}

/** `node <args>` with the current Node. */
export const runNode = (args: string[], opts: { cwd?: string; timeout?: number; input?: string; env?: Record<string, string | undefined> } = {}): Promise<Ran> =>
  runAsync((globalThis as any).process.execPath as string, args, opts);
