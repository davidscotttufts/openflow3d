// How fleet-control talks to a broker: a small transport interface, an
// in-process broker for tests and simulations (MemoryBroker), and an MQTT
// 3.1.1 client over WebSocket that can publish (connectVda5050Mqtt). Browser-
// safe: no Node modules.
import { assertKnownKeys } from '../core/keys.js';
import { mqttConnect, mqttSubscribe } from '../core/connect.js';

/** What fleet-control and the simulated vehicles need from a broker. */
export interface Vda5050Transport {
  /** Publish a payload (JSON text) on a topic. May throw, or return a promise that rejects, when it cannot. */
  publish(topic: string, payload: string): void | Promise<void>;
  /** Receive messages on these topics (MQTT wildcards + and #). Returns a function that stops it. */
  subscribe(topics: string[], onMessage: (topic: string, payload: unknown) => void): () => void;
  /** Close the connection, if there is one. */
  close?(): void;
}

/** True if an MQTT topic filter (with + and #) matches a topic. */
export function topicMatches(filter: string, topic: string): boolean {
  const f = filter.split('/');
  const t = topic.split('/');
  for (let i = 0; i < f.length; i++) {
    if (f[i] === '#') return i === f.length - 1;
    if (i >= t.length) return false;
    if (f[i] !== '+' && f[i] !== t[i]) return false;
  }
  return f.length === t.length;
}

const parse = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
};

/**
 * An in-process broker: messages published by one client reach every
 * subscriber whose filter matches, in the order they were published. Delivery
 * is queued: nothing is delivered from inside `publish`, so a message sent in
 * reply to another is never handled before the first has finished. Call
 * `flush()` to deliver (a stepped simulation does so each step), or leave
 * `autoFlush` on to deliver on the next microtask. For tests, examples and
 * simulated fleets; it is not a network broker.
 */
export class MemoryBroker {
  private readonly subs: { filters: string[]; fn: (topic: string, payload: unknown) => void }[] = [];
  private readonly queue: [string, string][] = [];
  private scheduled = false;
  private readonly autoFlush: boolean;
  /** Every message published, in order, as [topic, payload text] (the last `keep`). */
  readonly log: [topic: string, payload: string][] = [];
  private readonly keep: number;

  constructor(opts: { autoFlush?: boolean; keep?: number } = {}) {
    if (!opts || typeof opts !== 'object') throw new Error('MemoryBroker: options must be an object { autoFlush, keep }');
    assertKnownKeys(opts, ['autoFlush', 'keep'], 'MemoryBroker');
    if (opts.autoFlush !== undefined && typeof opts.autoFlush !== 'boolean') throw new Error('MemoryBroker: autoFlush must be true or false');
    if (opts.keep !== undefined && !(Number.isInteger(opts.keep) && opts.keep >= 0)) throw new Error(`MemoryBroker: keep must be a whole number ≥ 0, got ${String(opts.keep)}`);
    this.autoFlush = opts.autoFlush ?? true;
    this.keep = opts.keep ?? 10_000;
  }

  /** A client of this broker. */
  client(): Vda5050Transport {
    return {
      publish: (topic, payload) => {
        if (typeof topic !== 'string' || !topic || /[+#]/.test(topic)) throw new Error(`MemoryBroker: cannot publish to ${JSON.stringify(topic)}: a topic is non-empty text without wildcards`);
        if (typeof payload !== 'string') throw new Error('MemoryBroker: a payload is text (JSON)');
        this.queue.push([topic, payload]);
        this.log.push([topic, payload]);
        if (this.log.length > this.keep) this.log.splice(0, this.log.length - this.keep);
        if (this.autoFlush && !this.scheduled) {
          this.scheduled = true;
          queueMicrotask(() => {
            this.scheduled = false;
            this.flush();
          });
        }
      },
      subscribe: (filters, fn) => {
        if (!Array.isArray(filters) || !filters.length || !filters.every((f) => typeof f === 'string' && f.length > 0)) throw new Error('MemoryBroker: subscribe needs a non-empty list of topic filters');
        if (typeof fn !== 'function') throw new Error('MemoryBroker: subscribe needs a function (topic, payload) => void');
        const sub = { filters: [...filters], fn };
        this.subs.push(sub);
        return () => {
          const i = this.subs.indexOf(sub);
          if (i >= 0) this.subs.splice(i, 1);
        };
      },
    };
  }

  /** Deliver every queued message, including ones published while delivering. Returns how many. */
  flush(): number {
    let n = 0;
    for (let guard = 0; this.queue.length; guard++) {
      if (guard > 1_000_000) throw new Error('MemoryBroker: over a million messages in one flush: clients keep answering each other');
      const [topic, text] = this.queue.shift()!;
      n++;
      for (const s of [...this.subs]) if (s.filters.some((f) => topicMatches(f, topic))) s.fn(topic, parse(text));
    }
    return n;
  }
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

export interface Vda5050MqttOptions {
  /** A WebSocket implementation (for tests, or Node without a global WebSocket). */
  WebSocket?: SocketCtor;
  clientId?: string;
  username?: string;
  password?: string;
  /** Keep-alive in seconds (0 off). Default 30. */
  keepAlive?: number;
  /** Connect, disconnect and errors, for a status line. */
  onStatus?: (status: 'connecting' | 'open' | 'closed' | 'error', detail?: string) => void;
}

/** A transport over MQTT that also says whether it is connected. */
export interface Vda5050MqttTransport extends Vda5050Transport {
  readonly open: boolean;
  close(): void;
  /** Resolves once the broker has accepted the connection; rejects if it refuses or the socket fails first. */
  ready: Promise<void>;
}

const enc = new TextEncoder();
const dec = new TextDecoder();

function packet(header: number, body: number[] | Uint8Array): Uint8Array {
  const len: number[] = [];
  let n = body.length;
  do {
    let byte = n % 128;
    n = Math.floor(n / 128);
    if (n > 0) byte |= 128;
    len.push(byte);
  } while (n > 0);
  const out = new Uint8Array(1 + len.length + body.length);
  out[0] = header;
  out.set(len, 1);
  out.set(body, 1 + len.length);
  return out;
}

/** An MQTT 3.1.1 PUBLISH packet at QoS 0. */
export function mqttPublish(topic: string, payload: string): Uint8Array {
  const t = enc.encode(topic);
  if (t.length > 65535) throw new Error('MQTT: topic over 65535 bytes');
  const p = enc.encode(payload);
  const body = new Uint8Array(2 + t.length + p.length);
  body[0] = t.length >> 8;
  body[1] = t.length & 255;
  body.set(t, 2);
  body.set(p, 2 + t.length);
  return packet(0x30, body);
}

/** Read one MQTT packet from the front of `buf`, or null if it is not all there. */
export function readMqttPacket(buf: Uint8Array): { header: number; body: Uint8Array; size: number } | null {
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
  if (len > 16 * 1024 * 1024) throw new Error(`MQTT packet of ${len} bytes is over 16 MiB`);
  if (buf.length < i + len) return null;
  return { header: buf[0]!, body: buf.subarray(i, i + len), size: i + len };
}

/**
 * Connect to an MQTT broker over WebSocket (MQTT 3.1.1, QoS 0, clean session)
 * as a transport that can publish and subscribe. It does not reconnect by
 * itself and never queues: publishing while not connected throws, so nothing
 * is sent late or twice. Use `ready` to wait for the connection.
 */
export function connectVda5050Mqtt(url: string, opts: Vda5050MqttOptions = {}): Vda5050MqttTransport {
  if (typeof url !== 'string' || !/^wss?:\/\//.test(url)) throw new Error(`connectVda5050Mqtt: url must be a ws:// or wss:// broker URL, got ${JSON.stringify(url)}`);
  if (!opts || typeof opts !== 'object') throw new Error('connectVda5050Mqtt: options must be an object');
  assertKnownKeys(opts, ['WebSocket', 'clientId', 'username', 'password', 'keepAlive', 'onStatus'], 'connectVda5050Mqtt');
  const keepAlive = opts.keepAlive ?? 30;
  if (!(Number.isInteger(keepAlive) && keepAlive >= 0 && keepAlive <= 65535)) throw new Error(`connectVda5050Mqtt: keepAlive must be whole seconds 0 to 65535, got ${String(opts.keepAlive)}`);
  for (const k of ['clientId', 'username', 'password'] as const) if (opts[k] !== undefined && typeof opts[k] !== 'string') throw new Error(`connectVda5050Mqtt: ${k} must be a string`);
  if (opts.onStatus !== undefined && typeof opts.onStatus !== 'function') throw new Error('connectVda5050Mqtt: onStatus must be a function');
  const W = opts.WebSocket ?? (globalThis as unknown as { WebSocket?: SocketCtor }).WebSocket;
  if (typeof W !== 'function') throw new Error('connectVda5050Mqtt: no WebSocket available: pass one as `WebSocket`');
  const subs: { filters: string[]; fn: (topic: string, payload: unknown) => void }[] = [];
  let accepted = false;
  let closed = false;
  let nextId = 1;
  let ping: ReturnType<typeof setInterval> | null = null;
  let resolve!: () => void;
  let reject!: (e: Error) => void;
  const ready = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  ready.catch(() => {});
  opts.onStatus?.('connecting');
  const ws = new W(url, 'mqtt');
  ws.binaryType = 'arraybuffer';
  let buf = new Uint8Array(0);
  const sendSub = (filters: string[]) => {
    ws.send(mqttSubscribe(nextId, filters));
    nextId = (nextId % 65535) + 1;
  };
  ws.onopen = () => ws.send(mqttConnect(opts.clientId ?? `openflow3d-fc-${Math.random().toString(36).slice(2, 10)}`, keepAlive, opts.username, opts.password));
  ws.onerror = () => {
    opts.onStatus?.('error', `cannot reach ${url}`);
    reject(new Error(`connectVda5050Mqtt: cannot reach ${url}`));
  };
  ws.onclose = () => {
    accepted = false;
    if (ping) clearInterval(ping);
    opts.onStatus?.('closed');
    reject(new Error(`connectVda5050Mqtt: the connection to ${url} closed`));
  };
  ws.onmessage = (ev) => {
    const chunk = typeof ev.data === 'string' ? enc.encode(ev.data) : new Uint8Array(ev.data as ArrayBuffer);
    const next = new Uint8Array(buf.length + chunk.length);
    next.set(buf);
    next.set(chunk, buf.length);
    buf = next;
    for (;;) {
      let pkt: ReturnType<typeof readMqttPacket>;
      try {
        pkt = readMqttPacket(buf);
      } catch (e) {
        opts.onStatus?.('error', e instanceof Error ? e.message : String(e));
        ws.close();
        return;
      }
      if (!pkt) break;
      buf = buf.slice(pkt.size);
      const type = pkt.header >> 4;
      if (type === 2) {
        if ((pkt.body[1] ?? 0) !== 0) {
          opts.onStatus?.('error', `broker refused the connection (code ${pkt.body[1]})`);
          reject(new Error(`connectVda5050Mqtt: broker refused the connection (code ${pkt.body[1]})`));
          ws.close();
          return;
        }
        accepted = true;
        for (const s of subs) sendSub(s.filters);
        if (keepAlive > 0) ping = setInterval(() => ws.readyState === 1 && ws.send(new Uint8Array([0xc0, 0])), (keepAlive * 1000) / 2);
        opts.onStatus?.('open');
        resolve();
      } else if (type === 3) {
        const qos = (pkt.header >> 1) & 3;
        const tlen = ((pkt.body[0] ?? 0) << 8) | (pkt.body[1] ?? 0);
        const topic = dec.decode(pkt.body.subarray(2, 2 + tlen));
        let at = 2 + tlen;
        if (qos > 0) {
          const id = ((pkt.body[at] ?? 0) << 8) | (pkt.body[at + 1] ?? 0);
          at += 2;
          if (qos === 1) ws.send(new Uint8Array([0x40, 2, id >> 8, id & 255]));
        }
        const payload = parse(dec.decode(pkt.body.subarray(at)));
        for (const s of [...subs])
          if (s.filters.some((f) => topicMatches(f, topic)))
            try {
              s.fn(topic, payload);
            } catch (e) {
              opts.onStatus?.('error', `a subscriber threw on ${topic}: ${e instanceof Error ? e.message : String(e)}`);
            }
      }
    }
  };
  return {
    ready,
    get open() {
      return !closed && accepted && ws.readyState === 1;
    },
    publish(topic, payload) {
      if (closed || !accepted || ws.readyState !== 1) throw new Error(`connectVda5050Mqtt: not connected to ${url}: nothing sent`);
      ws.send(mqttPublish(topic, payload));
    },
    subscribe(filters, fn) {
      if (!Array.isArray(filters) || !filters.length || !filters.every((f) => typeof f === 'string' && f.length > 0)) throw new Error('connectVda5050Mqtt: subscribe needs a non-empty list of topic filters');
      const sub = { filters: [...filters], fn };
      subs.push(sub);
      if (accepted) sendSub(sub.filters);
      return () => {
        const i = subs.indexOf(sub);
        if (i >= 0) subs.splice(i, 1);
      };
    },
    close() {
      closed = true;
      if (ping) clearInterval(ping);
      if (ws.readyState === 1) ws.send(new Uint8Array([0xe0, 0]));
      ws.close();
    },
  };
}
