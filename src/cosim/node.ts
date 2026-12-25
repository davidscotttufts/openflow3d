// openflow3d/cosim/node: the co-simulation line transport over stdio, a child
// process and a local TCP socket, and binary FMUs (`loadFmu`, through the
// optional peer koffi), Node only. Node's modules are fetched at
// run time with `process.getBuiltinModule` (Node 20.16 and newer), so nothing
// here imports a Node module statically. TCP is local only: 127.0.0.1 (or
// ::1); the server refuses any other address and any connection past
// `maxConnections`.
import { COSIM_RPC_LIMITS, type LineChannel, LineDecoder, type RemoteOptions, RemoteParticipant, remoteParticipant, serveParticipant } from './rpc.js';
import { CosimError, type CosimParticipant } from './participant.js';

export { FmuParticipant, loadFmu, type FmuLogMessage, type LoadFmuOptions } from './fmu.js';
export { FmuRuntimeMissingError, FmuRuntimeVersionError, KOFFI_RANGE, KOFFI_VERSION, koffiRuntime, loadKoffi, type KoffiModule } from './fmu-koffi.js';
export type { FmuNativeInstance, FmuNativeKind, FmuNativeLibrary, FmuNativeStep, FmuRuntime } from './fmu-native.js';

interface Readable {
  on(event: 'data', fn: (chunk: Uint8Array) => void): unknown;
  on(event: 'end' | 'close', fn: () => void): unknown;
  on(event: 'error', fn: (e: Error) => void): unknown;
}
interface Writable {
  write(data: string): boolean;
  end(): void;
  on(event: 'data', fn: (chunk: Uint8Array) => void): unknown;
  on(event: 'end' | 'close', fn: () => void): unknown;
  on(event: 'error', fn: (e: Error) => void): unknown;
}
interface Socket extends Readable, Writable {
  destroy(): void;
  setNoDelay(v?: boolean): void;
  readonly remoteAddress?: string;
}
interface Server {
  listen(port: number, host: string, cb: () => void): Server;
  close(cb?: () => void): Server;
  address(): { port: number } | string | null;
  on(event: 'error', fn: (e: Error) => void): Server;
}
interface ChildProcess {
  readonly stdin: Writable;
  readonly stdout: Readable;
  readonly stderr: Readable;
  kill(signal?: string): boolean;
  readonly exitCode: number | null;
  on(event: 'exit', fn: (code: number | null, signal: string | null) => void): unknown;
  on(event: 'error', fn: (e: Error) => void): unknown;
}

function builtin<T>(name: string, what: string): T {
  const g = globalThis as { process?: { getBuiltinModule?: (m: string) => unknown } };
  const m = g.process?.getBuiltinModule?.(name) as T | undefined;
  if (!m) throw new Error(`${what}: needs Node 20.16 or newer (${name} through process.getBuiltinModule); in a browser, use linePair or your own LineChannel`);
  return m;
}

const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost']);

/** Check a host is this machine; "localhost" becomes 127.0.0.1. */
function loopback(host: string | undefined, what: string): string {
  const h = host ?? '127.0.0.1';
  if (!LOOPBACK.has(h)) throw new CosimError(`${what}: host must be 127.0.0.1, ::1 or localhost (co-simulation over TCP is local only), got ${JSON.stringify(h)}`);
  return h === 'localhost' ? '127.0.0.1' : h;
}

const isLoopbackAddress = (a: string | undefined) => a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';

/** A line channel over a readable and a writable stream. */
export function streamChannel(input: Readable, output: Writable, opts: { maxLineBytes?: number; onClose?: () => void } = {}): LineChannel {
  const decoder = new LineDecoder(opts.maxLineBytes ?? COSIM_RPC_LIMITS.maxLineBytes);
  const lines: ((l: string) => void)[] = [];
  const closes: ((e?: Error) => void)[] = [];
  let closed = false;
  const close = (e?: Error) => {
    if (closed) return;
    closed = true;
    for (const fn of closes) fn(e);
    opts.onClose?.();
  };
  input.on('data', (chunk) => {
    if (closed) return;
    let got: string[];
    try {
      got = decoder.push(typeof chunk === 'string' ? chunk : chunk);
    } catch (e) {
      close(e instanceof Error ? e : new CosimError(String(e)));
      return;
    }
    for (const l of got) for (const fn of lines) fn(l);
  });
  input.on('end', () => close());
  input.on('close', () => close());
  input.on('error', (e) => close(e));
  output.on('error', (e) => close(e));
  return {
    send(line) {
      if (closed) throw new CosimError('channel is closed');
      if (line.includes('\n')) throw new CosimError('a line cannot hold a newline');
      output.write(`${line}\n`);
    },
    onLine(fn) {
      lines.push(fn);
    },
    onClose(fn) {
      closes.push(fn);
    },
    close() {
      close();
    },
  };
}

/** This process's stdin and stdout as a line channel (to serve a participant to the process that started us). */
export function stdioChannel(opts: { maxLineBytes?: number } = {}): LineChannel {
  const p = (globalThis as { process?: { stdin: Readable; stdout: Writable } }).process;
  if (!p?.stdin) throw new Error('stdioChannel: needs Node (process.stdin)');
  return streamChannel(p.stdin, p.stdout, opts);
}

export interface SpawnParticipantOptions extends RemoteOptions {
  /** Program to run, such as "python3". */
  command: string;
  /** Its arguments. */
  args?: readonly string[];
  /** Working directory. */
  cwd?: string;
  /** Environment. Default this process's. */
  env?: Record<string, string>;
  /** Longest line accepted, bytes. */
  maxLineBytes?: number;
}

/**
 * Start a participant as a child process speaking line-delimited JSON-RPC on
 * its stdin and stdout, and connect to it. What it writes on stderr is kept
 * (the last 4 KiB) and shown if it ends or fails. `terminate()` ends it: the
 * call, then its stdin is closed, and it is killed if still running 2 s later.
 */
export async function spawnParticipant(opts: SpawnParticipantOptions): Promise<RemoteParticipant> {
  if (!opts || typeof opts.command !== 'string' || !opts.command) throw new TypeError('spawnParticipant: command must be the program to run, such as "python3"');
  if (opts.args !== undefined && !(Array.isArray(opts.args) && opts.args.every((a) => typeof a === 'string'))) throw new TypeError('spawnParticipant: args must be a list of strings');
  const cp = builtin<{ spawn(cmd: string, args: readonly string[], o: Record<string, unknown>): ChildProcess }>('node:child_process', 'spawnParticipant');
  const child = cp.spawn(opts.command, opts.args ?? [], { stdio: ['pipe', 'pipe', 'pipe'], cwd: opts.cwd, env: opts.env, shell: false });
  let stderr = '';
  const dec = new TextDecoder();
  child.stderr.on('data', (c) => {
    stderr = (stderr + dec.decode(c, { stream: true })).slice(-4096);
  });
  let killTimer: ReturnType<typeof setTimeout> | undefined;
  const why = new Promise<Error>((resolve) => {
    child.on('error', (e) => resolve(new CosimError(`${opts.command}: could not start (${e.message})`)));
    child.on('exit', (code, signal) => {
      if (killTimer) clearTimeout(killTimer);
      resolve(new CosimError(`${opts.command} ended (${signal ? `signal ${signal}` : `exit code ${code}`})${stderr.trim() ? `: ${stderr.trim().split('\n').slice(-5).join(' | ')}` : ''}`));
    });
  });
  const inner = streamChannel(child.stdout, child.stdin, {
    maxLineBytes: opts.maxLineBytes,
    onClose: () => {
      try {
        child.stdin.end();
      } catch {
        // Already gone.
      }
      if (child.exitCode === null) killTimer = setTimeout(() => child.kill('SIGKILL'), 2000);
    },
  });
  // Closing listeners hear why the child ended (with its last stderr lines), if it ends within half a second.
  const closes: ((e?: Error) => void)[] = [];
  inner.onClose((e) => {
    if (e) {
      for (const fn of closes) fn(e);
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<undefined>((r) => (timer = setTimeout(() => r(undefined), 500)));
    void Promise.race([why, late]).then((ended) => {
      clearTimeout(timer);
      for (const fn of closes) fn(e ?? ended);
    });
  });
  const channel: LineChannel = { send: (l) => inner.send(l), onLine: (fn) => inner.onLine(fn), onClose: (fn) => void closes.push(fn), close: () => inner.close() };
  try {
    // A child that ends before it describes itself fails the start; one that ends later is not an unhandled rejection.
    const ended = why.then((e) => Promise.reject(e));
    ended.catch(() => undefined);
    return await Promise.race([remoteParticipant(channel, opts), ended]);
  } catch (e) {
    channel.close();
    child.kill('SIGKILL');
    throw e;
  }
}

export interface TcpServeOptions {
  /** Port; 0 (default) picks a free one. */
  port?: number;
  /** 127.0.0.1 (default), ::1 or localhost. */
  host?: string;
  /** Connections served at once; one more is closed straight away. Default 1. */
  maxConnections?: number;
  /** Longest line accepted, bytes. */
  maxLineBytes?: number;
}

/** A local TCP server of participants. */
export interface TcpParticipantServer {
  /** The port it listens on. */
  readonly port: number;
  /** Connections refused (over `maxConnections`, or not from this machine). */
  readonly refused: number;
  close(): Promise<void>;
}

/**
 * Serve participants on a local TCP port: each connection gets a new one
 * from `make()` and line-delimited JSON-RPC. Only this machine can connect.
 */
export async function serveTcp(make: () => CosimParticipant, opts: TcpServeOptions = {}): Promise<TcpParticipantServer> {
  if (typeof make !== 'function') throw new TypeError('serveTcp: make must be a function returning a participant');
  const host = loopback(opts.host, 'serveTcp');
  const port = opts.port ?? 0;
  if (!(Number.isInteger(port) && port >= 0 && port <= 65535)) throw new RangeError(`serveTcp: port must be a whole number from 0 to 65535, got ${port}`);
  const maxConnections = opts.maxConnections ?? 1;
  if (!(Number.isInteger(maxConnections) && maxConnections >= 1)) throw new RangeError(`serveTcp: maxConnections must be a whole number ≥ 1, got ${maxConnections}`);
  const net = builtin<{ createServer(fn: (s: Socket) => void): Server }>('node:net', 'serveTcp');
  const open = new Set<Socket>();
  const all = new Set<Socket>();
  let refused = 0;
  const server = net.createServer((socket) => {
    all.add(socket);
    socket.on('close', () => all.delete(socket));
    if (open.size >= maxConnections || !isLoopbackAddress(socket.remoteAddress)) {
      refused++;
      socket.on('error', () => undefined);
      try {
        socket.write(`${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32000, message: open.size >= maxConnections ? `busy: at most ${maxConnections} connection${maxConnections > 1 ? 's' : ''}` : 'only local connections' } })}\n`);
      } finally {
        socket.end();
      }
      return;
    }
    open.add(socket);
    socket.setNoDelay(true);
    const channel = streamChannel(socket, socket, { maxLineBytes: opts.maxLineBytes, onClose: () => socket.destroy() });
    channel.onClose(() => open.delete(socket));
    let participant: CosimParticipant;
    try {
      participant = make();
    } catch (e) {
      socket.write(`${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32000, message: e instanceof Error ? e.message : String(e) } })}\n`);
      channel.close();
      return;
    }
    serveParticipant(participant, channel);
  });
  return await new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(port, host, () => {
      const addr = server.address();
      const p = typeof addr === 'object' && addr ? addr.port : port;
      resolve({
        port: p,
        get refused() {
          return refused;
        },
        close: () =>
          new Promise<void>((done) => {
            for (const s of all) s.destroy();
            server.close(() => done());
          }),
      });
    });
  });
}

export interface TcpConnectOptions extends RemoteOptions {
  port: number;
  /** 127.0.0.1 (default), ::1 or localhost. */
  host?: string;
  /** Longest line accepted, bytes. */
  maxLineBytes?: number;
}

/** Connect to a participant served on a local TCP port. */
export async function connectTcp(opts: TcpConnectOptions): Promise<RemoteParticipant> {
  if (!opts || !(Number.isInteger(opts.port) && opts.port > 0 && opts.port <= 65535)) throw new RangeError(`connectTcp: port must be a whole number from 1 to 65535, got ${opts?.port}`);
  const host = loopback(opts.host, 'connectTcp');
  const net = builtin<{ connect(o: { host: string; port: number }): Socket }>('node:net', 'connectTcp');
  const socket = net.connect({ host, port: opts.port });
  socket.setNoDelay(true);
  const channel = streamChannel(socket, socket, { maxLineBytes: opts.maxLineBytes, onClose: () => socket.destroy() });
  return await remoteParticipant(channel, opts);
}

/** Serve one participant on this process's stdin and stdout until they close. */
export function serveStdio(participant: CosimParticipant, opts: { maxLineBytes?: number } = {}): LineChannel {
  const channel = stdioChannel(opts);
  serveParticipant(participant, channel);
  return channel;
}
