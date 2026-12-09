// Runs one exported function of a test module and prints its result as one JSON line.
// test/helpers/child.ts runs it in a child process, so long work doesn't block the Vitest worker.
// Usage: tsx test/helpers/child-job.ts <module URL> <export name> [JSON array of arguments]
const proc = (globalThis as unknown as { process: { argv: string[] } }).process;
const [url, fnName, args = '[]'] = proc.argv.slice(2);
const m = (await import(url!)) as Record<string, (...a: unknown[]) => unknown>;
const fn = m[fnName!];
if (typeof fn !== 'function') throw new Error(`child-job: ${url} has no exported function "${fnName}"`);
console.log(JSON.stringify(await fn(...(JSON.parse(args) as unknown[]))));
export {};
