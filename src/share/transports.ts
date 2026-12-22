/**
 * How share messages travel. A transport carries text to the other viewers in
 * one room and hands their text to the session; it does not need to send a
 * viewer's own messages back (a session ignores them if it does).
 */
export interface ShareTransport {
  /** Send one message (JSON text) to everyone else in the room. */
  send(text: string): void;
  /** Call `fn` with each message (text) from someone else. Returns a function that stops it. */
  onMessage(fn: (text: string) => void): () => void;
  /** Stop: no more sends or messages. */
  close(): void;
}

const shown = (v: unknown): string => (typeof v === 'string' ? JSON.stringify(v) : v === null ? 'null' : typeof v === 'object' ? 'an object' : String(v));
const ROOM = /^[A-Za-z0-9_-]{1,64}$/;
function checkRoom(where: string, room: unknown): string {
  if (typeof room !== 'string' || !ROOM.test(room)) throw new RangeError(`${where}: room must be 1 to 64 letters, digits, - and _, got ${shown(room)}`);
  return room;
}

/** Listeners for incoming text; one that throws doesn't stop the others. */
function listeners() {
  const fns = new Set<(t: string) => void>();
  return {
    add(fn: (t: string) => void): () => void {
      if (typeof fn !== 'function') throw new TypeError(`onMessage: the listener must be a function, got ${shown(fn)}`);
      fns.add(fn);
      return () => fns.delete(fn);
    },
    emit(text: string): void {
      for (const f of [...fns])
        try {
          f(text);
        } catch (err) {
          console.error('openflow3d/share: a message listener threw', err);
        }
    },
    clear: () => fns.clear(),
  };
}

/**
 * Several tabs or frames of one browser (same origin) in a room, through a
 * `BroadcastChannel` named `openflow3d-share:<room>`. Also works between
 * worker threads in Node.
 */
export function broadcastChannelTransport(room: string): ShareTransport {
  checkRoom('broadcastChannelTransport', room);
  const BC = (globalThis as { BroadcastChannel?: typeof BroadcastChannel }).BroadcastChannel;
  if (typeof BC !== 'function') throw new Error('broadcastChannelTransport: this environment has no BroadcastChannel');
  const channel = new BC(`openflow3d-share:${room}`);
  const subs = listeners();
  let closed = false;
  channel.onmessage = (e: MessageEvent) => {
    // Only text: anything else (an object posted by other code on the same channel name) is ignored.
    if (!closed && typeof e.data === 'string') subs.emit(e.data);
  };
  return {
    send(text) {
      if (closed) return;
      if (typeof text !== 'string') throw new TypeError(`broadcastChannelTransport.send: text must be a string, got ${shown(text)}`);
      channel.postMessage(text);
    },
    onMessage: (fn) => subs.add(fn),
    close() {
      if (closed) return;
      closed = true;
      subs.clear();
      channel.close();
    },
  };
}

/** A transport you feed yourself: see `callbackTransport`. */
export interface CallbackTransport extends ShareTransport {
  /** Hand the session a message that arrived (text). Ignored after `close`. */
  receive(text: string): void;
}

/**
 * Carry messages over any channel you already have: a WebSocket, a chat
 * app's data channel, a worker. `send` is called with each outgoing message
 * (text); call `receive` with each incoming one.
 *
 * ```ts
 * const ws = new WebSocket(url);
 * const transport = callbackTransport((text) => ws.send(text));
 * ws.onmessage = (e) => transport.receive(String(e.data));
 * ```
 */
export function callbackTransport(send: (text: string) => void, onClose?: () => void): CallbackTransport {
  if (typeof send !== 'function') throw new TypeError(`callbackTransport: send must be a function, got ${shown(send)}`);
  if (onClose !== undefined && typeof onClose !== 'function') throw new TypeError(`callbackTransport: onClose must be a function, got ${shown(onClose)}`);
  const subs = listeners();
  let closed = false;
  return {
    send(text) {
      if (!closed) send(text);
    },
    receive(text) {
      if (!closed && typeof text === 'string') subs.emit(text);
    },
    onMessage: (fn) => subs.add(fn),
    close() {
      if (closed) return;
      closed = true;
      subs.clear();
      onClose?.();
    },
  };
}

export interface RelayTransportOptions {
  /** The relay's address, such as `http://127.0.0.1:8787` or `https://share.example.com/of3d`. */
  url: string;
  /** Room name: 1 to 64 letters, digits, - and _. Anyone who knows it can join, so make it long and random. */
  room: string;
  /** The relay's access token, when it has one (`openflow3d-share --token-file`): sent as `Authorization: Bearer <token>` with every request. */
  token?: string;
  /** The fetch to use (default: the global one). */
  fetch?: typeof fetch;
  /** First wait before reconnecting after the stream drops, ms (doubles up to 10 s). Default 500. */
  retryMs?: number;
  /** Called when the stream connects (true) or drops (false). */
  onStatus?: (connected: boolean) => void;
}

/**
 * A room on an `openflow3d-share` relay: messages come in as Server-Sent
 * Events (read with fetch, so it works in Node too) and go out as POSTs. Drops
 * reconnect by themselves; messages sent while not connected wait (at most 64,
 * oldest dropped first).
 */
export function relayTransport(opts: RelayTransportOptions): ShareTransport & { readonly connected: boolean; readonly error: string | null } {
  if (!opts || typeof opts !== 'object') throw new TypeError(`relayTransport: options must be an object, got ${shown(opts)}`);
  const room = checkRoom('relayTransport', opts.room);
  let base: URL;
  try {
    base = new URL(String(opts.url));
  } catch {
    throw new RangeError(`relayTransport: url must be an http or https address, got ${shown(opts.url)}`);
  }
  if (base.protocol !== 'http:' && base.protocol !== 'https:') throw new RangeError(`relayTransport: url must be an http or https address, got ${shown(opts.url)}`);
  const f = opts.fetch ?? (globalThis.fetch as typeof fetch | undefined);
  if (typeof f !== 'function') throw new Error('relayTransport: no fetch in this environment; pass options.fetch');
  const retry0 = opts.retryMs ?? 500;
  if (typeof retry0 !== 'number' || !(retry0 > 0) || retry0 > 60_000) throw new RangeError(`relayTransport: retryMs must be a number above 0 and at most 60000, got ${shown(retry0)}`);
  if (opts.onStatus !== undefined && typeof opts.onStatus !== 'function') throw new TypeError(`relayTransport: onStatus must be a function, got ${shown(opts.onStatus)}`);
  // Not quoted in the error: it is a secret.
  if (opts.token !== undefined && (typeof opts.token !== 'string' || !/^[\x21-\x7e]{16,1024}$/.test(opts.token)))
    throw new RangeError('relayTransport: token must be 16 to 1024 visible ASCII characters without spaces');
  const auth: Record<string, string> = opts.token ? { authorization: `Bearer ${opts.token}` } : {};
  let lastError: string | null = null;
  const path = base.pathname.replace(/\/+$/, '');
  const at = (p: string) => new URL(`${path}/rooms/${room}/${p}`, base).toString();
  const subs = listeners();
  const queue: string[] = [];
  let token: string | null = null;
  /** The last stream's token: sent when reconnecting, so the relay gives this viewer its id back. */
  let resume: string | null = null;
  let closed = false;
  let abort: AbortController | null = null;
  let wait = retry0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const post = (text: string) => {
    const t = token;
    if (!t) return;
    f(at('messages'), { method: 'POST', headers: { ...auth, 'content-type': 'text/plain;charset=utf-8', 'x-share-token': t }, body: text }).then(
      (r) => {
        if (r.status === 401) lastError = 'the relay refused the access token (401)';
        // 403: the relay no longer knows this stream (it restarted): connect again.
        if (r.status === 403 && token === t) abort?.abort();
        // 409: another stream in the room sends as this viewer's id (or did a moment ago and may come back).
        if (r.status === 409) lastError = 'another viewer in this room uses this id (409)';
        else if (r.ok && lastError?.endsWith('(409)')) lastError = null;
        void r.body?.cancel();
      },
      () => {},
    );
  };
  const setStatus = (up: boolean) => {
    try {
      opts.onStatus?.(up);
    } catch (err) {
      console.error('openflow3d/share: onStatus threw', err);
    }
  };

  const connect = async () => {
    if (closed) return;
    abort = new AbortController();
    const mine = abort;
    let up = false;
    try {
      const res = await f(at('events'), { headers: { ...auth, accept: 'text/event-stream', ...(resume ? { 'x-share-resume': resume } : {}) }, signal: mine.signal });
      if (res.status === 401) lastError = opts.token ? 'the relay refused the access token (401)' : 'the relay needs an access token (401): pass options.token';
      if (!res.ok || !res.body) throw new Error(`relay answered ${res.status}`);
      lastError = null;
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buf = '';
      let event = 'message';
      let data: string[] = [];
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += value;
        // Events are blocks of lines ended by a blank line (SSE).
        let nl: number;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl).replace(/\r$/, '');
          buf = buf.slice(nl + 1);
          if (line === '') {
            if (event === 'welcome') {
              try {
                const w = JSON.parse(data.join('\n')) as { token?: unknown };
                if (typeof w.token === 'string') {
                  token = w.token;
                  resume = w.token;
                  up = true;
                  wait = retry0;
                  setStatus(true);
                  for (const q of queue.splice(0)) post(q);
                }
              } catch {
                /* a bad welcome: wait for the next connect */
              }
            } else if (data.length) subs.emit(data.join('\n'));
            event = 'message';
            data = [];
          } else if (line.startsWith('data:')) data.push(line.slice(line[5] === ' ' ? 6 : 5));
          else if (line.startsWith('event:')) event = line.slice(6).trim();
          // Comments (": keep-alive") and other fields are ignored.
        }
        // A line longer than any message the relay sends: drop the stream.
        if (buf.length > 1 << 20) throw new Error('relay sent an over-long line');
      }
    } catch {
      /* dropped, refused or aborted: reconnect below */
    }
    token = null;
    if (up) setStatus(false);
    if (closed) return;
    timer = setTimeout(connect, wait);
    wait = Math.min(wait * 2, 10_000);
  };
  void connect();

  return {
    get connected() {
      return token !== null;
    },
    /** Why the last connection failed (a refused access token, say), or null. */
    get error() {
      return lastError;
    },
    send(text) {
      if (closed) return;
      if (typeof text !== 'string') throw new TypeError(`relayTransport.send: text must be a string, got ${shown(text)}`);
      if (token) post(text);
      else {
        queue.push(text);
        if (queue.length > 64) queue.shift();
      }
    },
    onMessage: (fn) => subs.add(fn),
    close() {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      subs.clear();
      queue.length = 0;
      abort?.abort();
    },
  };
}
