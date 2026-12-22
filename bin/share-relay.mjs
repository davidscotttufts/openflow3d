// The relay behind `openflow3d-share`: passes share messages (openflow3d/share)
// between the viewers in a room. Node standard library only.
//
//   GET  <base>/rooms/<room>/events    Server-Sent Events: first a `welcome` event with
//                                      this stream's token, then one event per message.
//                                      Header x-share-resume: the token of this viewer's
//                                      last stream, to keep its id after a reconnect
//   POST <base>/rooms/<room>/messages  one message (JSON text) with header x-share-token;
//                                      it goes to everyone else in the room
//   GET  <base>/health                 {"ok":true, rooms, viewers, dropped} (counts only)
//
// It keeps rooms apart, never stores a message (each is passed on at once and
// forgotten), checks every message as a session does (parseShareMessage), caps
// size and rate, and ties each stream to the one peer id it first sends as. An
// id belongs to one stream in a room: no other stream may send as it, and for
// `holdMs` after that stream ends only a stream that resumes it (with the old
// stream's token) may. So the `from` of every message passed on is proved by
// the stream's token, and sessions can trust it (the presenter lock relies on it).
// With an access token (option `token`), every request but a CORS preflight
// must carry `Authorization: Bearer <token>`; others get 401.
// See SECURITY.md and docs/share.md.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';

/** Defaults; each can be changed with an option of `startRelay` (and a flag of `openflow3d-share`). */
export const RELAY_DEFAULTS = Object.freeze({
  host: '127.0.0.1',
  port: 8787,
  /** Path the relay is served under, such as "/of3d" behind a proxy. */
  base: '',
  /** Largest message, bytes. */
  maxMessageBytes: 4096,
  /** Messages per second from one stream, on average... */
  maxPerSecond: 20,
  /** ...with bursts of up to this many. */
  burst: 40,
  /** Streams in one room. */
  maxPerRoom: 32,
  /** Rooms at once. */
  maxRooms: 256,
  /** Streams at once, in all rooms. */
  maxViewers: 1024,
  /** A stream whose unsent data passes this many bytes (a viewer that doesn't read) is closed. */
  maxBuffered: 1 << 20,
  /** Keep-alive comment on every stream, ms (proxies close quiet streams). */
  keepAliveMs: 15_000,
  /** The Access-Control-Allow-Origin answer: "*" or one origin such as "https://example.com". */
  allowOrigin: '*',
  /** An access token: when set, every request but a CORS preflight needs `Authorization: Bearer <token>`. Default none. */
  token: null,
  /** After a stream ends, its viewer id is kept this long (ms) for that viewer to reconnect with (x-share-resume); no one else may use it meanwhile. */
  holdMs: 30_000,
});

/** What a token may be: 16 to 1024 visible ASCII characters (no spaces). */
export const TOKEN_RULE = /^[\x21-\x7e]{16,1024}$/;

const ROOM = /^[A-Za-z0-9_-]{1,64}$/;
const TOKEN = /^[A-Za-z0-9_-]{22}$/;

/**
 * Start a relay. Resolves when it listens, with its address, its counters and
 * `close()`. Options as `RELAY_DEFAULTS`, plus `parse` (the message check,
 * `parseShareMessage` from openflow3d/share) and `log` (a function for one-line
 * notes, default none).
 */
export async function startRelay(options = {}) {
  const o = { ...RELAY_DEFAULTS, ...options };
  for (const k of Object.keys(options)) if (!(k in RELAY_DEFAULTS) && k !== 'parse' && k !== 'log') throw new RangeError(`startRelay: unknown option "${k}"`);
  for (const k of ['maxMessageBytes', 'maxPerSecond', 'burst', 'maxPerRoom', 'maxRooms', 'maxViewers', 'maxBuffered', 'keepAliveMs', 'holdMs'])
    if (!Number.isInteger(o[k]) || o[k] < 1) throw new RangeError(`startRelay: ${k} must be a whole number >= 1, got ${o[k]}`);
  if (!Number.isInteger(o.port) || o.port < 0 || o.port > 65535) throw new RangeError(`startRelay: port must be a whole number from 0 to 65535, got ${o.port}`);
  if (typeof o.host !== 'string' || !o.host) throw new RangeError('startRelay: host must be a host name or address');
  if (typeof o.base !== 'string' || !/^(\/[A-Za-z0-9._~-]+)*$/.test(o.base)) throw new RangeError(`startRelay: base must be empty or a path such as /of3d, got ${JSON.stringify(o.base)}`);
  if (typeof o.allowOrigin !== 'string' || !(o.allowOrigin === '*' || /^https?:\/\/[^\s/]+$/.test(o.allowOrigin)))
    throw new RangeError(`startRelay: allowOrigin must be "*" or one origin such as https://example.com, got ${JSON.stringify(o.allowOrigin)}`);
  if (typeof o.parse !== 'function') throw new TypeError('startRelay: parse must be the message check (parseShareMessage from openflow3d/share)');
  const log = typeof o.log === 'function' ? o.log : () => {};

  /** room name -> Set of streams */
  const rooms = new Map();
  /** token -> stream { token, room, res, from, resume, bucket } */
  const streams = new Map();
  /** "room/id" -> the stream that sends as that id */
  const owners = new Map();
  /** "room/id" -> { token, until }: the id of a stream that ended, kept for it to resume */
  const held = new Map();
  if (o.token !== null && (typeof o.token !== 'string' || !TOKEN_RULE.test(o.token)))
    throw new RangeError('startRelay: token must be 16 to 1024 visible ASCII characters without spaces');
  // Compared as SHA-256 digests with timingSafeEqual: constant time, whatever the length sent.
  const tokenDigest = o.token === null ? null : createHash('sha256').update(o.token).digest();
  const authorized = (req) => {
    if (!tokenDigest) return true;
    const h = req.headers.authorization;
    const sent = typeof h === 'string' && h.startsWith('Bearer ') ? h.slice(7) : '';
    const ok = timingSafeEqual(createHash('sha256').update(sent).digest(), tokenDigest);
    return ok && sent.length > 0;
  };
  const stats = { accepted: 0, delivered: 0, dropped: { oversized: 0, invalid: 0, rate: 0, unknownToken: 0, impostor: 0, idTaken: 0, full: 0, slow: 0, unauthorized: 0 } };

  const cors = (res) => {
    res.setHeader('access-control-allow-origin', o.allowOrigin);
    if (o.allowOrigin !== '*') res.setHeader('vary', 'origin');
  };
  const answer = (res, status, body) => {
    cors(res);
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
    res.end(JSON.stringify(body));
  };

  const leave = (s) => {
    if (!streams.delete(s.token)) return;
    if (s.from !== null) {
      const key = `${s.room}/${s.from}`;
      if (owners.get(key) === s) owners.delete(key);
      const now = Date.now();
      held.set(key, { token: s.token, until: now + o.holdMs });
      // Bounded: expired holds go first, then the oldest.
      if (held.size > o.maxViewers) for (const [k, h] of held) if (h.until <= now) held.delete(k);
      while (held.size > o.maxViewers) held.delete(held.keys().next().value);
    }
    const set = rooms.get(s.room);
    set?.delete(s);
    if (set && set.size === 0) rooms.delete(s.room);
    clearInterval(s.keepAlive);
    if (!s.res.writableEnded) s.res.end();
  };

  const write = (s, text) => {
    // A viewer that doesn't read: close it rather than hold its backlog.
    if (s.res.writableLength > o.maxBuffered) {
      stats.dropped.slow++;
      leave(s);
      return;
    }
    s.res.write(text);
  };

  const openStream = (req, res, room) => {
    let set = rooms.get(room);
    if (streams.size >= o.maxViewers || (!set && rooms.size >= o.maxRooms) || (set && set.size >= o.maxPerRoom)) {
      stats.dropped.full++;
      return answer(res, 503, { error: 'the relay or the room is full' });
    }
    if (!set) rooms.set(room, (set = new Set()));
    const token = randomBytes(16).toString('base64url');
    const resume = req.headers['x-share-resume'];
    const s = { token, room, res, from: null, resume: typeof resume === 'string' && TOKEN.test(resume) ? resume : null, bucket: { tokens: o.burst, at: Date.now() }, keepAlive: undefined };
    streams.set(token, s);
    set.add(s);
    cors(res);
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no', 'x-content-type-options': 'nosniff' });
    res.write(`event: welcome\ndata: ${JSON.stringify({ token })}\n\n`);
    s.keepAlive = setInterval(() => write(s, ': keep-alive\n\n'), o.keepAliveMs);
    s.keepAlive.unref?.();
    const gone = () => leave(s);
    req.on('close', gone);
    res.on('error', gone);
  };

  const postMessage = (req, res, room) => {
    const token = req.headers['x-share-token'];
    const s = typeof token === 'string' && TOKEN.test(token) ? streams.get(token) : undefined;
    if (!s || s.room !== room) {
      stats.dropped.unknownToken++;
      req.resume();
      return answer(res, 403, { error: 'unknown stream: open GET /rooms/<room>/events first and send its token' });
    }
    const declared = Number(req.headers['content-length']);
    if (declared > o.maxMessageBytes) {
      stats.dropped.oversized++;
      req.resume();
      return answer(res, 413, { error: `message over ${o.maxMessageBytes} bytes` });
    }
    // Rate before reading the body: a flood costs only the header.
    const now = Date.now();
    const b = s.bucket;
    b.tokens = Math.min(o.burst, b.tokens + ((now - b.at) / 1000) * o.maxPerSecond);
    b.at = now;
    if (b.tokens < 1) {
      stats.dropped.rate++;
      req.resume();
      return answer(res, 429, { error: `over ${o.maxPerSecond} messages a second` });
    }
    b.tokens -= 1;
    const chunks = [];
    let size = 0;
    let over = false;
    req.on('data', (c) => {
      if (over) return;
      size += c.length;
      // Counted as it arrives: an over-long body is never held whole.
      if (size > o.maxMessageBytes) {
        over = true;
        chunks.length = 0;
        stats.dropped.oversized++;
        answer(res, 413, { error: `message over ${o.maxMessageBytes} bytes` });
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => {
      if (over) return;
      let text;
      try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
      } catch {
        stats.dropped.invalid++;
        return answer(res, 400, { error: 'message is not UTF-8' });
      }
      const parsed = o.parse(text, { maxMessageBytes: o.maxMessageBytes });
      if (!parsed.ok) {
        stats.dropped[parsed.reason === 'oversized' ? 'oversized' : 'invalid']++;
        return answer(res, 400, { error: parsed.error });
      }
      // One stream, one viewer: the first id it sends as is the only one it may use,
      // and one viewer, one stream: an id another stream in the room holds (or held a
      // moment ago and may resume) is refused, so no one can send as someone else.
      const id = parsed.message.from;
      if (s.from === null) {
        const key = `${room}/${id}`;
        const owner = owners.get(key);
        const h = held.get(key);
        const heldForOther = h !== undefined && h.until > Date.now() && h.token !== s.resume;
        if ((owner !== undefined && owner !== s) || heldForOther) {
          stats.dropped.idTaken++;
          return answer(res, 409, { error: 'another viewer in this room uses this id' });
        }
        held.delete(key);
        owners.set(key, s);
        s.from = id;
      } else if (s.from !== id) {
        stats.dropped.impostor++;
        return answer(res, 403, { error: 'this stream sends as another viewer' });
      }
      stats.accepted++;
      // Passed on as one SSE event, written again so it has no line breaks, and forgotten.
      const event = `data: ${JSON.stringify(parsed.message)}\n\n`;
      for (const other of rooms.get(room) ?? []) {
        if (other === s) continue;
        write(other, event);
        stats.delivered++;
      }
      cors(res);
      res.writeHead(204);
      res.end();
    });
  };

  const server = createServer((req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://relay');
      let path = url.pathname;
      if (o.base) {
        if (path !== o.base && !path.startsWith(`${o.base}/`)) return answer(res, 404, { error: 'not found' });
        path = path.slice(o.base.length) || '/';
      }
      if (req.method === 'OPTIONS') {
        cors(res);
        res.writeHead(204, { 'access-control-allow-methods': 'GET, POST', 'access-control-allow-headers': 'authorization, content-type, x-share-token, x-share-resume', 'access-control-max-age': '600' });
        return res.end();
      }
      // Everything else needs the access token, when there is one (health included).
      if (!authorized(req)) {
        stats.dropped.unauthorized++;
        req.resume();
        res.setHeader('www-authenticate', 'Bearer');
        return answer(res, 401, { error: 'this relay needs an access token (Authorization: Bearer ...)' });
      }
      if (path === '/health' && req.method === 'GET') return answer(res, 200, { ok: true, rooms: rooms.size, viewers: streams.size, accepted: stats.accepted, dropped: stats.dropped });
      const m = /^\/rooms\/([^/]+)\/(events|messages)$/.exec(path);
      if (!m) return answer(res, 404, { error: 'not found' });
      const room = m[1];
      if (!ROOM.test(room)) return answer(res, 400, { error: 'room must be 1 to 64 letters, digits, - and _' });
      if (m[2] === 'events' && req.method === 'GET') return openStream(req, res, room);
      if (m[2] === 'messages' && req.method === 'POST') return postMessage(req, res, room);
      res.setHeader('allow', m[2] === 'events' ? 'GET' : 'POST');
      return answer(res, 405, { error: 'method not allowed' });
    } catch (err) {
      log(`openflow3d-share: ${err instanceof Error ? err.message : String(err)}`);
      if (!res.headersSent) answer(res, 500, { error: 'relay error' });
      else res.end();
    }
  });
  // Slow senders: the headers and a POST body have 10 s. SSE streams are answers, not requests, so they stay open.
  server.headersTimeout = 10_000;
  server.requestTimeout = 10_000;
  server.maxHeadersCount = 50;

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(o.port, o.host, () => {
      server.off('error', reject);
      resolve();
    });
  });
  const addr = server.address();
  const host = addr.family === 'IPv6' ? `[${addr.address}]` : addr.address;
  const url = `http://${host}:${addr.port}${o.base}`;
  log(`openflow3d-share: relay on ${url} (rooms at ${url}/rooms/<room>)`);
  return {
    url,
    port: addr.port,
    stats,
    /** Rooms and viewers now (counts only). */
    get rooms() {
      return rooms.size;
    },
    get viewers() {
      return streams.size;
    },
    /** Close every stream and stop listening. */
    close() {
      for (const s of [...streams.values()]) leave(s);
      held.clear();
      const closed = new Promise((resolve) => server.close(() => resolve()));
      // Idle keep-alive connections would hold close() for seconds.
      server.closeAllConnections();
      return closed;
    },
  };
}
