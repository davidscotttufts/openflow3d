import { assertKnownKeys } from './keys.js';

/** A connection to a live data source. */
export interface LiveConnection {
  close(): void;
  /** True while connected: for MQTT, once the broker has accepted the connection (CONNACK). */
  readonly open: boolean;
}

interface SocketLike {
  binaryType: string;
  readyState: number;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: unknown) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  send(data: string | Uint8Array): void;
  close(): void;
}
type SocketCtor = new (url: string, protocols?: string | string[]) => SocketLike;

export interface ConnectOptions {
  /** Called for each message (topic is '' for plain WebSocket messages). */
  onMessage: (topic: string, payload: unknown) => void;
  /** Called on connect, disconnect and errors, for a status line. */
  onStatus?: (status: 'connecting' | 'open' | 'closed' | 'error', detail?: string) => void;
  /** Reconnect after this many seconds when the connection drops. Default 3; 0 = never. */
  reconnect?: number;
  /** A WebSocket implementation (for Node without a global WebSocket, or tests). */
  WebSocket?: SocketCtor;
}

const parse = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
};
/** Hand a message to the caller; an error in its handler is reported, and the connection carries on. */
const deliver = (opts: ConnectOptions, topic: string, payload: unknown) => {
  try {
    opts.onMessage(topic, payload);
  } catch (e) {
    opts.onStatus?.('error', `onMessage threw${topic ? ` on ${topic}` : ''}: ${e instanceof Error ? e.message : String(e)}`);
  }
};
const decoder = new TextDecoder();
const encoder = new TextEncoder();

const CONNECT_KEYS = ['onMessage', 'onStatus', 'reconnect', 'WebSocket'];
const MQTT_KEYS = [...CONNECT_KEYS, 'topics', 'clientId', 'username', 'password', 'keepAlive'];
/** The largest MQTT packet accepted (16 MiB): a longer declared length closes the connection rather than buffering everything after it. */
const MQTT_MAX_PACKET = 16 * 1024 * 1024;

/** Check the options every connection takes; a misspelt one (reconect, keepalive) is an error, not a default. */
function checkOptions(what: string, url: unknown, opts: ConnectOptions, known = CONNECT_KEYS): void {
  if (typeof url !== 'string' || !url) throw new Error(`${what}: url must be a non-empty string`);
  if (!opts || typeof opts !== 'object') throw new Error(`${what}: options must be an object with onMessage`);
  assertKnownKeys(opts, known, what);
  if (typeof opts.onMessage !== 'function') throw new Error(`${what}: onMessage must be a function (topic, payload) => void`);
  if (opts.onStatus !== undefined && typeof opts.onStatus !== 'function') throw new Error(`${what}: onStatus must be a function`);
  if (opts.reconnect !== undefined && !(typeof opts.reconnect === 'number' && Number.isFinite(opts.reconnect) && opts.reconnect >= 0))
    throw new Error(`${what}: reconnect must be 0 (never) or a number of seconds, got ${String(opts.reconnect)}`);
  if (opts.WebSocket !== undefined && typeof opts.WebSocket !== 'function') throw new Error(`${what}: WebSocket must be a WebSocket constructor`);
}

/** MQTT keep-alive: whole seconds 0..65535 (0 turns it off: no PINGREQ is sent). */
function checkKeepAlive(keepAlive: unknown): number {
  if (typeof keepAlive !== 'number' || !Number.isInteger(keepAlive) || keepAlive < 0 || keepAlive > 65535)
    throw new Error(`MQTT: keepAlive must be whole seconds from 0 (off) to 65535, got ${String(keepAlive)}`);
  return keepAlive;
}

function ctor(opts: ConnectOptions): SocketCtor {
  const W = opts.WebSocket ?? (globalThis as unknown as { WebSocket?: SocketCtor }).WebSocket;
  if (!W) throw new Error('No WebSocket available: pass one as `WebSocket`');
  return W;
}

/** Keep a socket open, reconnecting when it drops. */
function keep(url: string, protocols: string | undefined, opts: ConnectOptions, setup: (ws: SocketLike, stop: () => void) => (() => boolean) | void): LiveConnection {
  const W = ctor(opts);
  let ws: SocketLike | null = null;
  // MQTT is open once the broker accepts (CONNACK), not when the socket opens.
  let ready: (() => boolean) | void;
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  // Give up for good (for example the broker refused the credentials): no reconnect.
  const stop = () => {
    closed = true;
    if (timer) clearTimeout(timer);
  };
  const open = () => {
    opts.onStatus?.('connecting');
    ws = protocols ? new W(url, protocols) : new W(url);
    ws.binaryType = 'arraybuffer';
    ws.onerror = () => opts.onStatus?.('error', `cannot reach ${url}`);
    ws.onclose = () => {
      opts.onStatus?.('closed');
      const wait = opts.reconnect ?? 3;
      if (!closed && wait > 0) timer = setTimeout(open, wait * 1000);
    };
    ready = setup(ws, stop);
  };
  open();
  return {
    close() {
      closed = true;
      if (timer) clearTimeout(timer);
      ws?.close();
    },
    get open() {
      return ws?.readyState === 1 && (!ready || ready());
    },
  };
}

/** Receive JSON messages from a WebSocket (one message per frame). */
export function connectWebSocket(url: string, opts: ConnectOptions): LiveConnection {
  checkOptions('connectWebSocket', url, opts);
  return keep(url, undefined, opts, (ws) => {
    ws.onopen = () => opts.onStatus?.('open');
    ws.onmessage = (ev) => {
      const text = typeof ev.data === 'string' ? ev.data : decoder.decode(new Uint8Array(ev.data as ArrayBuffer));
      deliver(opts, '', parse(text));
    };
  });
}

export interface MqttOptions extends ConnectOptions {
  /** Topics to subscribe to (wildcards + and # allowed), e.g. `vda5050Topic()`. */
  topics: string[];
  clientId?: string;
  username?: string;
  password?: string;
  /**
   * Keep-alive in whole seconds, 0 to 65535; 0 turns it off (no PINGREQ is sent, as MQTT 3.1.1 defines). Default 30.
   * A PINGREQ goes out every half of it; if nothing arrives before the next is due, the connection is closed (and reconnected).
   */
  keepAlive?: number;
}

/**
 * Subscribe to MQTT topics over WebSocket (MQTT 3.1.1, QoS 0, no dependencies),
 * the way browsers reach a broker such as Mosquitto, EMQX or HiveMQ
 * (`ws://broker:9001` or `wss://…/mqtt`). Payloads are parsed as JSON when they
 * can be. Read-only: it never publishes.
 */
export function connectMqtt(url: string, opts: MqttOptions): LiveConnection {
  checkOptions('connectMqtt', url, opts, MQTT_KEYS);
  const keepAlive = checkKeepAlive(opts.keepAlive ?? 30);
  if (!Array.isArray(opts.topics) || !opts.topics.length || !opts.topics.every((t) => typeof t === 'string' && t.length > 0))
    throw new Error('connectMqtt: topics must be a non-empty list of topic strings, e.g. [vda5050Topic()]');
  for (const k of ['clientId', 'username', 'password'] as const)
    if (opts[k] !== undefined && typeof opts[k] !== 'string') throw new Error(`connectMqtt: ${k} must be a string`);
  // Checked now, not when the socket opens: MQTT strings carry a 2-byte length.
  opts.topics.forEach((t, i) => str(t, `topics[${i}]`));
  for (const k of ['clientId', 'username', 'password'] as const) if (opts[k] !== undefined) str(opts[k], k);
  if (opts.password !== undefined && opts.username === undefined) throw new Error('MQTT: a password needs a username (MQTT 3.1.1)');
  return keep(url, 'mqtt', opts, (ws, stop) => {
    // Received bytes are buf[at..end): a frame is appended without copying the
    // pending bytes each time (a 16 MiB packet in 1 KiB frames was quadratic).
    let buf = new Uint8Array(0);
    let at = 0;
    let end = 0;
    let accepted = false;
    let ping: ReturnType<typeof setInterval> | null = null;
    /** A PINGREQ is out and nothing has arrived since. */
    let waiting = false;
    ws.onopen = () => {
      ws.send(mqttConnect(opts.clientId ?? `openflow3d-${Math.random().toString(36).slice(2, 10)}`, keepAlive, opts.username, opts.password));
    };
    const prevClose = ws.onclose;
    ws.onclose = (ev) => {
      if (ping) clearInterval(ping);
      prevClose?.(ev);
    };
    ws.onmessage = (ev) => {
      waiting = false;
      const chunk = typeof ev.data === 'string' ? encoder.encode(ev.data) : new Uint8Array(ev.data as ArrayBuffer);
      if (end + chunk.length > buf.length) {
        const next = new Uint8Array(2 * (end - at + chunk.length));
        next.set(buf.subarray(at, end));
        buf = next;
        end -= at;
        at = 0;
      }
      buf.set(chunk, end);
      end += chunk.length;
      for (;;) {
        let pkt: ReturnType<typeof readPacket>;
        try {
          pkt = readPacket(buf.subarray(at, end));
        } catch (e) {
          // A corrupt stream cannot be resynchronised: report it and start afresh.
          opts.onStatus?.('error', e instanceof Error ? e.message : String(e));
          at = end = 0;
          // Over the size cap, the rest of the packet would arrive as garbage: reconnect instead.
          if (e instanceof MqttTooLarge) ws.close();
          break;
        }
        if (!pkt) break;
        at += pkt.size;
        const type = pkt.header >> 4;
        if (type === 2) {
          // CONNACK. The broker sends one; another would subscribe again and start a second keep-alive timer.
          if (accepted) continue;
          const code = pkt.body[1] ?? 0;
          if (code !== 0) {
            opts.onStatus?.('error', `broker refused the connection (code ${code})`);
            stop();
            ws.close();
            return;
          }
          accepted = true;
          ws.send(mqttSubscribe(1, opts.topics));
          if (keepAlive > 0)
            ping = setInterval(() => {
              // Silent since the last PINGREQ (no PINGRESP, no message): the link is dead, though the socket may look open for minutes.
              if (waiting) {
                if (ping) clearInterval(ping);
                ping = null;
                opts.onStatus?.('error', `no answer from the broker for ${keepAlive / 2} s`);
                ws.close();
                return;
              }
              waiting = true;
              ws.send(new Uint8Array([0xc0, 0]));
            }, (keepAlive * 1000) / 2);
          opts.onStatus?.('open');
        } else if (type === 3) {
          // PUBLISH
          const qos = (pkt.header >> 1) & 3;
          const tlen = ((pkt.body[0] ?? 0) << 8) | (pkt.body[1] ?? 0);
          const topic = decoder.decode(pkt.body.subarray(2, 2 + tlen));
          let at = 2 + tlen;
          if (qos > 0) {
            const id = ((pkt.body[at] ?? 0) << 8) | (pkt.body[at + 1] ?? 0);
            at += 2;
            if (qos === 1) ws.send(new Uint8Array([0x40, 2, id >> 8, id & 255])); // PUBACK
          }
          deliver(opts, topic, parse(decoder.decode(pkt.body.subarray(at))));
        } else if (type === 9) {
          // SUBACK: a return code per topic, 0x80 where the broker refused it.
          const codes = [...pkt.body.subarray(2)];
          const refused = opts.topics.filter((_, i) => codes[i] === 0x80);
          if (refused.length) {
            const all = refused.length === opts.topics.length;
            opts.onStatus?.('error', `broker refused the subscription to ${refused.map((t) => JSON.stringify(t)).join(', ')}${all ? ': nothing will arrive' : ''} (check the topic and this client's permissions)`);
            if (all) {
              stop();
              ws.close();
              return;
            }
          }
        }
      }
      if (at === end) at = end = 0;
    };
    return () => accepted;
  });
}

/** An MQTT string: 2-byte length, then UTF-8. Throws past 65535 bytes (the length would wrap: a corrupt packet). */
function str(s: string, what = 'string'): number[] {
  const b = [...encoder.encode(s)];
  if (b.length > 65535) throw new Error(`MQTT: ${what} is ${b.length} bytes of UTF-8, over the 65535 an MQTT string can hold`);
  return [b.length >> 8, b.length & 255, ...b];
}

function packet(header: number, body: number[]): Uint8Array {
  const len: number[] = [];
  let n = body.length;
  do {
    let byte = n % 128;
    n = Math.floor(n / 128);
    if (n > 0) byte |= 128;
    len.push(byte);
  } while (n > 0);
  return new Uint8Array([header, ...len, ...body]);
}

/** An MQTT 3.1.1 CONNECT packet (clean session). */
export function mqttConnect(clientId: string, keepAlive: number, username?: string, password?: string): Uint8Array {
  if (password !== undefined && username === undefined) throw new Error('MQTT: a password needs a username (MQTT 3.1.1)');
  checkKeepAlive(keepAlive);
  let flags = 0x02;
  if (username !== undefined) flags |= 0x80;
  if (password !== undefined) flags |= 0x40;
  const body = [...str('MQTT'), 4, flags, keepAlive >> 8, keepAlive & 255, ...str(clientId, 'clientId')];
  if (username !== undefined) body.push(...str(username, 'username'));
  if (password !== undefined) body.push(...str(password, 'password'));
  return packet(0x10, body);
}

/** An MQTT SUBSCRIBE packet for the topics at QoS 0. */
export function mqttSubscribe(id: number, topics: string[]): Uint8Array {
  if (!(Number.isInteger(id) && id >= 1 && id <= 65535)) throw new Error(`MQTT: a packet id is a whole number from 1 to 65535, got ${id}`);
  return packet(0x82, [id >> 8, id & 255, ...topics.flatMap((t, i) => [...str(t, `topics[${i}]`), 0])]);
}

class MqttTooLarge extends Error {}

/** Read one packet from the front of `buf`, or null if it isn't all there yet. */
function readPacket(buf: Uint8Array): { header: number; body: Uint8Array; size: number } | null {
  if (buf.length < 2) return null;
  let len = 0;
  let mul = 1;
  let i = 1;
  for (;;) {
    if (i >= buf.length) return null;
    const b = buf[i]!;
    len += (b & 127) * mul;
    mul *= 128;
    i++;
    if (!(b & 128)) break;
    if (i > 4) throw new Error('bad MQTT packet length');
  }
  if (len > MQTT_MAX_PACKET) throw new MqttTooLarge(`MQTT packet of ${len} bytes is over the ${MQTT_MAX_PACKET} bytes (16 MiB) this client accepts: closing the connection`);
  if (buf.length < i + len) return null;
  return { header: buf[0]!, body: buf.subarray(i, i + len), size: i + len };
}
