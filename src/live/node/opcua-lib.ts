// Loads the optional package node-opcua, which the OPC UA client and the
// simulated OPC UA server use (docs/live-bridges.md). It is an optional peer
// dependency: nothing imports it statically, so openflow3d installs and runs
// without it, and a bundler never pulls it into a page. Asked for only when an
// OPC UA client, browse or simulated server starts; without it, a clear
// "install node-opcua" error.

/** The package and the versions this was built and tested with. */
export const OPCUA_PACKAGE = 'node-opcua';
export const OPCUA_PACKAGE_RANGE = '^2.187.32';

// node-opcua's own types are not part of this library's public types (users
// need not install it to compile), so the parts used here are loose.
export type NodeOpcUa = any;

let loaded: Promise<NodeOpcUa> | null = null;

/** A Node.js process, or a clear error (a browser cannot open TCP connections). */
function needNode(what: string): void {
  const g = globalThis as { process?: { versions?: { node?: string } } };
  if (!g.process?.versions?.node) throw new Error(`${what}: needs Node.js; browsers cannot open TCP connections (use the OPC UA PubSub bridge over a WebSocket broker there)`);
}

/**
 * node-opcua, loaded on first use. Throws with the npm command to run when it
 * is not installed. `specifier` is for tests only.
 */
export async function loadNodeOpcUa(what: string, specifier: string = OPCUA_PACKAGE): Promise<NodeOpcUa> {
  needNode(what);
  if (specifier === OPCUA_PACKAGE && loaded) return loaded;
  // A specifier in a variable, so no bundler tries to resolve or inline the package.
  const p = (import(/* @vite-ignore */ specifier) as Promise<NodeOpcUa>).then(
    (m) => (m && typeof m.OPCUAClient === 'function' ? m : m?.default && typeof m.default.OPCUAClient === 'function' ? m.default : Promise.reject(new Error(`${specifier} has no OPCUAClient`))),
    (e: unknown) => {
      const err = e as { code?: string; message?: string };
      const missing = (err?.code === 'ERR_MODULE_NOT_FOUND' || err?.code === 'MODULE_NOT_FOUND') && String(err.message ?? '').includes(specifier);
      if (missing)
        throw new Error(
          `${what}: the OPC UA client needs the optional package ${OPCUA_PACKAGE}, which is not installed. Install it beside openflow3d with: npm install ${OPCUA_PACKAGE}@"${OPCUA_PACKAGE_RANGE}"`,
        );
      throw new Error(`${what}: could not load ${OPCUA_PACKAGE}: ${String(err?.message ?? e)}`);
    },
  );
  if (specifier === OPCUA_PACKAGE) {
    loaded = p;
    // Do not keep a failure: the package may be installed before the next try.
    p.catch(() => {
      if (loaded === p) loaded = null;
    });
  }
  return p;
}

/** Node's Buffer, for node-opcua's byte strings (this project has no Node type declarations). */
export function nodeBuffer(): { from(data: string | Uint8Array, encoding?: string): Uint8Array; isBuffer(v: unknown): boolean } {
  return (globalThis as unknown as { Buffer: { from(data: string | Uint8Array, encoding?: string): Uint8Array; isBuffer(v: unknown): boolean } }).Buffer;
}

/** Seconds since 1970 from a Date, or undefined. */
export function secondsOf(d: unknown): number | undefined {
  if (!(d instanceof Date)) return undefined;
  const ms = d.getTime();
  // OPC UA's "no time" is 1601-01-01, which node-opcua gives as a date before 1970.
  return Number.isFinite(ms) && ms > 0 ? ms / 1000 : undefined;
}

/** Run a promise with a time limit; the message says what took too long. */
export function withTimeout<T>(p: Promise<T>, seconds: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const t = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what}: no answer within ${seconds} s`)), seconds * 1000);
  });
  return Promise.race([p, t]).finally(() => clearTimeout(timer));
}
