// Two ways in for a feed of events in Node: a webhook (an HTTP POST receiver
// on node:http, on this computer only by default, with a token and size
// limits) and a drop folder of CSV files, read once each by polling. Both hand
// what they get to a callback, such as LiveSite's `feed` and `feedCsv`
// (docs/live-site.md). Node's modules are fetched at run time with
// `process.getBuiltinModule`, as for the Modbus bridge: nothing here imports
// one statically.

interface Req {
  method?: string;
  url?: string;
  headers: Record<string, string | string[] | undefined>;
  on(event: 'data', fn: (chunk: Uint8Array) => void): Req;
  on(event: 'end' | 'error' | 'close', fn: (e?: Error) => void): Req;
  destroy(e?: Error): void;
  pause(): void;
}
interface Res {
  statusCode: number;
  setHeader(name: string, value: string | number): void;
  end(body?: string, cb?: () => void): void;
  readonly headersSent: boolean;
}
interface HttpServer {
  listen(port: number, host: string, cb: () => void): HttpServer;
  close(cb?: (e?: Error) => void): HttpServer;
  closeAllConnections?(): void;
  address(): { port: number; address: string } | string | null;
  on(event: 'error', fn: (e: Error) => void): HttpServer;
  requestTimeout: number;
  headersTimeout: number;
}
interface HttpModule {
  createServer(fn: (req: Req, res: Res) => void): HttpServer;
}
interface Stats {
  size: number;
  mtimeMs: number;
  isFile(): boolean;
}
interface FsModule {
  readdirSync(dir: string): string[];
  statSync(path: string): Stats;
  readFileSync(path: string, enc: 'utf8'): string;
}

function builtin<T>(name: string, what: string, has: string): T {
  const g = globalThis as { process?: { getBuiltinModule?: (m: string) => unknown } };
  const m = g.process?.getBuiltinModule?.(name) as Record<string, unknown> | undefined;
  if (!m || typeof m[has] !== 'function') throw new Error(`${what}: needs Node 20.16 or newer (${name} through process.getBuiltinModule); it does not run in a browser`);
  return m as T;
}

export interface WebhookOptions {
  /** Called with each JSON body, as text. What it returns is sent back as JSON (`{ "results": ... }`), such as `live.feed`'s list. */
  onPayload: (text: string) => unknown;
  /** Called with each CSV body (`Content-Type: text/csv`), as text. Without it, CSV is refused (415). */
  onCsv?: (text: string, name: string) => unknown;
  /** The secret a sender gives as `Authorization: Bearer <token>`. At least 16 characters. A request without it, or with another, is refused (401) and not read. */
  token: string;
  /** Address to listen on. Default "127.0.0.1": this computer only. */
  host?: string;
  /** Port. Default 0: any free one (see `port` of the result). */
  port?: number;
  /** Path it takes events on. Default "/events". */
  path?: string;
  /** Most bytes of a JSON body. Default 65536, what `LiveSite.feed` takes. Larger is refused (413). */
  maxBytes?: number;
  /** Most bytes of a CSV body. Default 8 MiB. */
  maxCsvBytes?: number;
  /** Milliseconds a sender has to send a whole request. Default 10000. */
  timeout?: number;
}

export interface WebhookStats {
  /** Requests taken and handed on. */
  accepted: number;
  /** Refused: no or another token (401), another path (404), not POST (405), too large (413), another content type (415), or the callback threw (500). */
  unauthorized: number;
  notFound: number;
  badMethod: number;
  tooLarge: number;
  badType: number;
  failed: number;
}

export interface WebhookReceiver {
  /** The URL to send events to, such as http://127.0.0.1:43117/events. */
  readonly url: string;
  readonly port: number;
  readonly stats: Readonly<WebhookStats>;
  /** Stop listening. */
  close(): Promise<void>;
}

/** Same length and bytes, in a time that doesn't tell how much of the token was right. */
function sameToken(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  for (let i = 0; i < b.length; i++) diff |= (a.charCodeAt(i % (a.length || 1)) || 0) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * An HTTP receiver for events that a site's systems POST: JSON to `onPayload`,
 * CSV to `onCsv`. It listens on 127.0.0.1 unless told otherwise, needs a
 * token, refuses bodies over its limits before reading them through, and
 * gives each sender `timeout` ms. Node only.
 */
export function webhookReceiver(opts: WebhookOptions): Promise<WebhookReceiver> {
  const who = 'webhookReceiver';
  if (!opts || typeof opts !== 'object') throw new TypeError(`${who}: options must be an object { onPayload, token, ... }`);
  const KEYS = ['onPayload', 'onCsv', 'token', 'host', 'port', 'path', 'maxBytes', 'maxCsvBytes', 'timeout'];
  for (const k of Object.keys(opts)) if (!KEYS.includes(k)) throw new Error(`${who}: unknown option "${k}" (options: ${KEYS.join(', ')})`);
  if (typeof opts.onPayload !== 'function') throw new TypeError(`${who}: onPayload must be a function (text) => results, such as (t) => live.feed(t)`);
  if (opts.onCsv !== undefined && typeof opts.onCsv !== 'function') throw new TypeError(`${who}: onCsv must be a function (text, name) => results`);
  if (typeof opts.token !== 'string' || opts.token.length < 16 || /\s/.test(opts.token)) throw new Error(`${who}: token must be a secret of at least 16 characters without spaces`);
  const host = opts.host ?? '127.0.0.1';
  if (typeof host !== 'string' || !host) throw new TypeError(`${who}: host must be an address such as 127.0.0.1`);
  const port = opts.port ?? 0;
  if (!(Number.isInteger(port) && port >= 0 && port <= 65535)) throw new RangeError(`${who}: port must be a whole number from 0 to 65535, not ${String(port)}`);
  const path = opts.path ?? '/events';
  if (typeof path !== 'string' || !path.startsWith('/')) throw new Error(`${who}: path must start with "/", not ${JSON.stringify(path)}`);
  const size = (k: 'maxBytes' | 'maxCsvBytes' | 'timeout', d: number, most: number) => {
    const v = opts[k] ?? d;
    if (!(Number.isInteger(v) && v >= 1 && v <= most)) throw new RangeError(`${who}: ${k} must be a whole number from 1 to ${most}, not ${String(v)}`);
    return v;
  };
  const maxBytes = size('maxBytes', 65536, 64 * 1024 * 1024);
  const maxCsv = size('maxCsvBytes', 8 * 1024 * 1024, 64 * 1024 * 1024);
  const timeout = size('timeout', 10000, 600000);
  const http = builtin<HttpModule>('node:http', who, 'createServer');
  const stats: WebhookStats = { accepted: 0, unauthorized: 0, notFound: 0, badMethod: 0, tooLarge: 0, badType: 0, failed: 0 };
  const expected = `Bearer ${opts.token}`;
  let files = 0;

  const server = http.createServer((req, res) => {
    const send = (code: number, body: unknown, count?: keyof WebhookStats, after?: () => void) => {
      if (count) stats[count]++;
      if (res.headersSent) return;
      res.statusCode = code;
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Cache-Control', 'no-store');
      if (code === 413 || code === 401) res.setHeader('Connection', 'close');
      res.end(JSON.stringify(body), after);
    };
    const url = (req.url ?? '').split('?')[0];
    if (url !== path) return send(404, { error: `not found; events go to ${path}` }, 'notFound');
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      return send(405, { error: 'events are sent with POST' }, 'badMethod');
    }
    const auth = req.headers.authorization;
    if (typeof auth !== 'string' || !sameToken(auth, expected)) {
      req.pause();
      return send(401, { error: 'a token is needed: Authorization: Bearer <token>' }, 'unauthorized');
    }
    const type = String(req.headers['content-type'] ?? 'application/json').split(';')[0]!.trim().toLowerCase();
    const csv = type === 'text/csv';
    if (!(csv && opts.onCsv) && type !== 'application/json') return send(415, { error: `content type ${type} is not taken; send application/json${opts.onCsv ? ' or text/csv' : ''}` }, 'badType');
    const most = csv ? maxCsv : maxBytes;
    const said = Number(req.headers['content-length']);
    if (Number.isFinite(said) && said > most) {
      req.pause();
      return send(413, { error: `${said} bytes is over the ${most} taken` }, 'tooLarge');
    }
    const chunks: Uint8Array[] = [];
    let got = 0;
    let over = false;
    req.on('data', (c) => {
      if (over) return;
      got += c.length;
      if (got > most) {
        over = true;
        // Answered first, then the rest is not read.
        send(413, { error: `over the ${most} bytes taken` }, 'tooLarge', () => req.destroy());
        return;
      }
      chunks.push(c);
    });
    req.on('error', () => undefined);
    req.on('end', () => {
      if (over) return;
      const all = new Uint8Array(got);
      let at = 0;
      for (const c of chunks) all.set(c, (at += c.length) - c.length);
      const text = new TextDecoder().decode(all);
      try {
        const name = typeof req.headers['x-file-name'] === 'string' ? (req.headers['x-file-name'] as string).slice(0, 200) : `webhook-${++files}.csv`;
        const results = csv ? opts.onCsv!(text, name) : opts.onPayload(text);
        send(200, { results: results === undefined ? null : results }, 'accepted');
      } catch (e) {
        send(500, { error: `the receiver failed: ${e instanceof Error ? e.message : String(e)}` }, 'failed');
      }
    });
  });
  server.requestTimeout = timeout;
  server.headersTimeout = Math.min(timeout, 60000);
  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(port, host, () => {
      const a = server.address();
      const p = typeof a === 'object' && a ? a.port : port;
      const shown = host.includes(':') ? `[${host}]` : host;
      resolve({
        url: `http://${shown}:${p}${path}`,
        port: p,
        stats,
        close: () =>
          new Promise<void>((done) => {
            server.closeAllConnections?.();
            server.close(() => done());
          }),
      });
    });
  });
}

export interface DropFolderOptions {
  /** The folder a site's system writes its files into. */
  dir: string;
  /** Called once for each new file, with its text and name, in name order. */
  onFile: (text: string, name: string) => unknown;
  /** Milliseconds between looks. Default 2000. */
  every?: number;
  /** Names of the files to read. Default: those ending in .csv. */
  match?: RegExp;
  /** Most bytes of one file; a larger one is skipped and counted. Default 8 MiB. */
  maxBytes?: number;
  /** Read only files whose size and time have not changed since the look before, so that one still being written is not read half. Default true. */
  settle?: boolean;
}

export interface DropFolderStats {
  /** Files read and handed on. */
  read: number;
  /** Files too large, skipped for good. */
  tooLarge: number;
  /** Looks or reads that failed (the folder gone, a file that can't be read), or callbacks that threw. */
  errors: number;
}

export interface DropFolderWatcher {
  readonly stats: Readonly<DropFolderStats>;
  /** The last error, if any. */
  readonly lastError: string | undefined;
  /** Look now, and read the files that are ready. Returns their names. */
  poll(): string[];
  /** Stop looking. */
  stop(): void;
}

/** Reads of one file that may fail before it is skipped for good. */
const READ_TRIES = 3;

/**
 * Watch a folder for files of events, by looking every `every` ms (no file
 * system events, which differ between systems). Each file is read once, when
 * its size has stopped changing: a file of the same name is not read again,
 * so a system writes each drop under a new name. A file that can't be read
 * is tried again on the next two polls before it is skipped. Node only.
 */
export function dropFolderWatcher(opts: DropFolderOptions): DropFolderWatcher {
  const who = 'dropFolderWatcher';
  if (!opts || typeof opts !== 'object') throw new TypeError(`${who}: options must be an object { dir, onFile, ... }`);
  const KEYS = ['dir', 'onFile', 'every', 'match', 'maxBytes', 'settle'];
  for (const k of Object.keys(opts)) if (!KEYS.includes(k)) throw new Error(`${who}: unknown option "${k}" (options: ${KEYS.join(', ')})`);
  if (typeof opts.dir !== 'string' || !opts.dir) throw new TypeError(`${who}: dir must be the folder to watch`);
  if (typeof opts.onFile !== 'function') throw new TypeError(`${who}: onFile must be a function (text, name) => void, such as (t, n) => live.feedCsv(t, n)`);
  const every = opts.every ?? 2000;
  if (!(Number.isInteger(every) && every >= 50 && every <= 3_600_000)) throw new RangeError(`${who}: every must be a whole number of ms from 50 to 3600000, not ${String(every)}`);
  if (opts.match !== undefined && !(opts.match instanceof RegExp)) throw new TypeError(`${who}: match must be a regular expression, such as /\\.csv$/i`);
  const match = opts.match ?? /\.csv$/i;
  const maxBytes = opts.maxBytes ?? 8 * 1024 * 1024;
  if (!(Number.isInteger(maxBytes) && maxBytes >= 1)) throw new RangeError(`${who}: maxBytes must be a whole number, 1 or more, not ${String(maxBytes)}`);
  if (opts.settle !== undefined && typeof opts.settle !== 'boolean') throw new TypeError(`${who}: settle must be true or false`);
  const settle = opts.settle ?? true;
  const fs = builtin<FsModule>('node:fs', who, 'readdirSync');
  const sep = opts.dir.endsWith('/') || opts.dir.endsWith('\\') ? '' : '/';
  const stats: DropFolderStats = { read: 0, tooLarge: 0, errors: 0 };
  /** Names read or skipped for good, and the size and time of those seen but not read yet. */
  const done = new Set<string>();
  const seen = new Map<string, string>();
  /** Failed reads so far of files not given up on. */
  const tries = new Map<string, number>();
  let lastError: string | undefined;
  const fail = (m: string) => {
    stats.errors++;
    lastError = m;
  };

  const poll = (): string[] => {
    let names: string[];
    try {
      names = fs.readdirSync(opts.dir).filter((n) => match.test(n) && !done.has(n)).sort();
    } catch (e) {
      fail(`${who}: can't read ${opts.dir}: ${(e as Error).message}`);
      return [];
    }
    const read: string[] = [];
    for (const name of names) {
      const path = opts.dir + sep + name;
      let st: Stats;
      try {
        st = fs.statSync(path);
      } catch {
        continue; // gone again
      }
      if (!st.isFile()) continue;
      if (st.size > maxBytes) {
        done.add(name);
        stats.tooLarge++;
        lastError = `${who}: ${name} is ${st.size} bytes, over the ${maxBytes} taken`;
        continue;
      }
      const mark = `${st.size}:${st.mtimeMs}`;
      if (settle && seen.get(name) !== mark) {
        seen.set(name, mark);
        continue;
      }
      let text: string;
      try {
        text = fs.readFileSync(path, 'utf8');
      } catch (e) {
        // A file still locked by its writer, or briefly unreadable: try it again on the next polls (its size and time stay
        // noted, so an unchanged file is read again on the very next one), then give up on it.
        const n = (tries.get(name) ?? 0) + 1;
        if (n >= READ_TRIES) {
          tries.delete(name);
          done.add(name);
        } else tries.set(name, n);
        fail(`${who}: can't read ${name}${n >= READ_TRIES ? ` (gave up after ${n} tries)` : ` (try ${n} of ${READ_TRIES})`}: ${(e as Error).message}`);
        continue;
      }
      seen.delete(name);
      tries.delete(name);
      done.add(name);
      stats.read++;
      read.push(name);
      try {
        opts.onFile(text, name);
      } catch (e) {
        fail(`${who}: onFile threw on ${name}: ${(e as Error).message}`);
      }
    }
    return read;
  };
  const timer = setInterval(poll, every);
  (timer as { unref?: () => void }).unref?.();
  return {
    stats,
    get lastError() {
      return lastError;
    },
    poll,
    stop: () => clearInterval(timer),
  };
}
