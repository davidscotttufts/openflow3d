// Runs long test work in a child process, so it doesn't block the Vitest worker: seconds of
// solid computation in the worker held it long enough under load for Vitest's own messages to
// time out ("Timeout calling onTaskUpdate"). The work is an exported function of a module
// under test/ (see test/helpers/jobs.ts); its result comes back through JSON.
const mod = (m: string) => import(m) as Promise<any>;
const { spawn } = await mod('node:child_process');
const { existsSync } = await mod('node:fs');
const { fileURLToPath } = await mod('node:url');
const proc = (globalThis as any).process;

/** tsx's command line, next to its esm/api entry (OF3D_TSX points at another copy, as in bench-pins.test.ts). */
export const tsxCli = ((): string | null => {
  const api = proc.env.OF3D_TSX ? new URL(proc.env.OF3D_TSX) : new URL('../../node_modules/tsx/dist/esm/api/index.mjs', import.meta.url);
  const cli = fileURLToPath(new URL('../../cli.mjs', api));
  return existsSync(cli) ? cli : null;
})();

/** Runs `tsx <script> ...args` and resolves with the last line of its output, parsed as JSON. */
export function runTsx<T>(script: URL, args: string[]): Promise<T> {
  if (!tsxCli) return Promise.reject(new Error('tsx (a devDependency) is not installed: run `npm ci` (or point OF3D_TSX at tsx/esm/api)'));
  return new Promise((resolve, reject) => {
    const child = spawn(proc.execPath, [tsxCli, fileURLToPath(script), ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (d: unknown) => (out += String(d)));
    child.stderr.on('data', (d: unknown) => (err += String(d)));
    child.on('error', reject);
    child.on('close', (code: number) => {
      if (code !== 0) return reject(new Error(`${fileURLToPath(script)} exited ${code}: ${err.slice(-2000)}`));
      try {
        resolve(JSON.parse(out.trim().split('\n').at(-1)!) as T);
      } catch (e) {
        reject(new Error(`${fileURLToPath(script)} printed no JSON line: ${out.slice(-500)} ${err.slice(-1000)}`));
      }
    });
  });
}

/** `name(...args)` from the module at `url`, in a child process. */
export const inChild = <T>(url: URL, name: string, ...args: unknown[]): Promise<T> =>
  runTsx<T>(new URL('./child-job.ts', import.meta.url), [url.href, name, JSON.stringify(args)]);
