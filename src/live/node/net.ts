// The few parts of Node's `node:net` the Modbus bridge uses, typed here because
// the project has no Node type declarations. The module is fetched at run time
// with `process.getBuiltinModule` (Node 20.16 and newer), so nothing in this
// entry point imports a Node module statically and a browser bundle that pulls
// it in by mistake fails with a clear error, not at build time.

/** A TCP socket, as far as the bridge uses it. */
export interface NetSocket {
  write(data: Uint8Array): boolean;
  destroy(error?: Error): void;
  setNoDelay(noDelay?: boolean): void;
  on(event: 'data', fn: (chunk: Uint8Array) => void): NetSocket;
  on(event: 'connect' | 'close' | 'end', fn: () => void): NetSocket;
  on(event: 'error', fn: (e: Error) => void): NetSocket;
  readonly destroyed: boolean;
  readonly remoteAddress?: string;
}

/** A TCP server, as far as the simulated PLC uses it. */
export interface NetServer {
  listen(port: number, host: string, cb: () => void): NetServer;
  close(cb?: (e?: Error) => void): NetServer;
  address(): { port: number; address: string } | string | null;
  on(event: 'error', fn: (e: Error) => void): NetServer;
}

export interface NetModule {
  connect(opts: { host: string; port: number }): NetSocket;
  createServer(fn: (socket: NetSocket) => void): NetServer;
}

/** Node's `node:net`, or a clear error where there is none (a browser, or Node before 20.16). */
export function nodeNet(what: string): NetModule {
  const g = globalThis as { process?: { getBuiltinModule?: (m: string) => unknown } };
  const net = g.process?.getBuiltinModule?.('node:net') as NetModule | undefined;
  if (!net || typeof net.connect !== 'function')
    throw new Error(`${what}: needs Node 20.16 or newer (node:net through process.getBuiltinModule); browsers cannot open TCP connections, so use the OPC UA PubSub or MQTT bridge there`);
  return net;
}
