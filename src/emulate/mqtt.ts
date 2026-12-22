// OPC UA PubSub JSON (Part 14) over MQTT for the plant emulator: the sensors
// are published as NetworkMessages (one DataSetMessage, a key frame of every
// field), and the controller's commands, and in lockstep its step field, are
// read from the NetworkMessages it publishes. MQTT 3.1.1 over WebSocket at
// QoS 0, with the packet helpers of the library's own client (connectMqtt)
// and its PubSub reader (parseOpcUaPubSub); no dependency, no Node modules.
import { mqttConnect, mqttSubscribe } from '../core/connect.js';
import { BRIDGE_LIMITS, type PubSubField } from '../live/node/bridge-map.js';
import { type PubSubDataSet, parseOpcUaPubSub } from '../live/node/pubsub.js';
import type { PlantEmulator } from './plant.js';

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

export interface MqttEmulatorLinkOptions {
  /** The broker's WebSocket URL (`ws://127.0.0.1:9001`). */
  url: string;
  clientId?: string;
  username?: string;
  password?: string;
  /** Keep-alive, whole seconds; 0 off. Default 30. */
  keepAlive?: number;
  /** Realtime: seconds between sensor messages (sent only when a value changed, and at least every 10 s). Default 0.1. In lockstep one goes out after each step request. */
  every?: number;
  /** A WebSocket implementation (Node 22 has one built in; tests pass a fake). */
  WebSocket?: SocketCtor;
  /** Connection status and problems, for a status line. */
  onStatus?: (status: 'connecting' | 'open' | 'closed' | 'error', detail?: string) => void;
}

export interface MqttEmulatorLinkStats {
  /** Sensor NetworkMessages published. */
  published: number;
  /** Command payloads received. */
  received: number;
  /** Command and step fields applied. */
  applied: number;
  /** Payloads or fields that could not be used (malformed, Bad status, a value out of range). */
  problems: number;
}

const OPTION_KEYS = ['url', 'clientId', 'username', 'password', 'keepAlive', 'every', 'WebSocket', 'onStatus'];
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function mqttString(s: string): number[] {
  const b = [...encoder.encode(s)];
  if (b.length > 65535) throw new Error(`MQTT: a string of ${b.length} bytes is over the 65535 allowed`);
  return [b.length >> 8, b.length & 255, ...b];
}

/** An MQTT 3.1.1 PUBLISH packet at QoS 0. */
export function mqttPublish(topic: string, payload: string | Uint8Array): Uint8Array {
  if (typeof topic !== 'string' || !topic || /[+#]/.test(topic)) throw new Error(`MQTT: publish needs a topic without wildcards, got ${JSON.stringify(topic)}`);
  const body = [...mqttString(topic), ...(typeof payload === 'string' ? encoder.encode(payload) : payload)];
  const len: number[] = [];
  let n = body.length;
  do {
    let byte = n % 128;
    n = Math.floor(n / 128);
    if (n > 0) byte |= 128;
    len.push(byte);
  } while (n > 0);
  return new Uint8Array([0x30, ...len, ...body]);
}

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
  if (len > BRIDGE_LIMITS.pubsubText + 65536) throw new Error(`an MQTT packet of ${len} bytes is over the ${BRIDGE_LIMITS.pubsubText + 65536} accepted`);
  if (buf.length < i + len) return null;
  return { header: buf[0]!, body: buf.subarray(i, i + len), size: i + len };
}

const matches = (f: PubSubField, ds: PubSubDataSet): boolean => {
  if (f.publisher !== undefined && ds.publisher !== f.publisher) return false;
  if (f.writerGroup !== undefined && ds.writerGroup !== f.writerGroup) return false;
  if (f.dataSetWriter !== undefined) {
    if (typeof f.dataSetWriter === 'number' ? ds.dataSetWriterId !== f.dataSetWriter : ds.dataSetWriterName !== f.dataSetWriter && String(ds.dataSetWriterId) !== f.dataSetWriter) return false;
  }
  return true;
};

/**
 * Links a PlantEmulator to an MQTT broker with OPC UA PubSub JSON: sensors
 * out on `emulate.mqtt.sensorTopic`, commands in from
 * `emulate.mqtt.commandTopic`. Commands are matched by the `opcua` field of
 * each command in the map (publisher, writer group, dataset writer, field
 * name). `plant` can be swapped while connected.
 *
 *   const link = new MqttEmulatorLink(plant, map, { url: 'ws://127.0.0.1:9001' });
 *   link.connect();
 */
export class MqttEmulatorLink {
  /** The plant linked; swap it to link another. */
  plant: PlantEmulator;
  readonly stats: MqttEmulatorLinkStats = { published: 0, received: 0, applied: 0, problems: 0 };
  /** The newest 100 problems, as sentences. */
  readonly problems: string[] = [];
  readonly sensorTopic: string;
  readonly commandTopic: string;
  private readonly publisher: string;
  private readonly writer: number;
  private readonly opts: MqttEmulatorLinkOptions;
  private ws: SocketLike | null = null;
  private accepted = false;
  private closed = false;
  private seq = 0;
  private last = '';
  private lastSent = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private ping: ReturnType<typeof setInterval> | null = null;

  constructor(plant: PlantEmulator, map: { source: string; emulate?: { mqtt?: { sensorTopic?: string; commandTopic?: string; publisher?: string; dataSetWriter?: number } } }, opts: MqttEmulatorLinkOptions) {
    if (!plant || typeof (plant as Partial<PlantEmulator>).publishedFields !== 'function') throw new TypeError('MqttEmulatorLink: the first argument must be a PlantEmulator');
    if (!map || typeof map !== 'object' || typeof map.source !== 'string') throw new TypeError('MqttEmulatorLink: the second argument must be the bridge map');
    if (!opts || typeof opts !== 'object') throw new TypeError('MqttEmulatorLink: options must be an object { url, ... }');
    for (const k of Object.keys(opts)) if (!OPTION_KEYS.includes(k)) throw new Error(`MqttEmulatorLink: unknown option "${k}" (options: ${OPTION_KEYS.join(', ')})`);
    if (!(typeof opts.url === 'string' && /^wss?:\/\/./.test(opts.url))) throw new Error(`MqttEmulatorLink: url must be the broker's ws:// or wss:// URL, got ${JSON.stringify(opts.url)}`);
    if (opts.keepAlive !== undefined && !(Number.isInteger(opts.keepAlive) && opts.keepAlive >= 0 && opts.keepAlive <= 65535)) throw new Error('MqttEmulatorLink: keepAlive must be whole seconds from 0 to 65535');
    if (opts.every !== undefined && !(typeof opts.every === 'number' && opts.every >= 0.01 && opts.every <= 60)) throw new Error('MqttEmulatorLink: every must be seconds from 0.01 to 60');
    for (const k of ['clientId', 'username', 'password'] as const) if (opts[k] !== undefined && typeof opts[k] !== 'string') throw new Error(`MqttEmulatorLink: ${k} must be text`);
    if (opts.password !== undefined && opts.username === undefined) throw new Error('MqttEmulatorLink: a password needs a username (MQTT 3.1.1)');
    if (opts.WebSocket !== undefined && typeof opts.WebSocket !== 'function') throw new TypeError('MqttEmulatorLink: WebSocket must be a WebSocket constructor');
    if (opts.onStatus !== undefined && typeof opts.onStatus !== 'function') throw new TypeError('MqttEmulatorLink: onStatus must be a function');
    this.plant = plant;
    this.opts = opts;
    const m = map.emulate?.mqtt ?? {};
    this.sensorTopic = m.sensorTopic ?? 'openflow3d/emulate/sensors';
    this.commandTopic = m.commandTopic ?? 'openflow3d/emulate/commands';
    this.publisher = m.publisher ?? map.source;
    this.writer = m.dataSetWriter ?? 1;
  }

  /** True once the broker has accepted the connection. */
  get open(): boolean {
    return this.accepted && this.ws?.readyState === 1;
  }

  /** Connect, subscribe to the command topic and start publishing. Reconnects 3 s after the connection drops, until `close()`. */
  connect(): void {
    if (this.ws) return;
    this.closed = false;
    const W = this.opts.WebSocket ?? (globalThis as unknown as { WebSocket?: SocketCtor }).WebSocket;
    if (!W) throw new Error('MqttEmulatorLink: no WebSocket here (Node 22 has one built in); pass one as `WebSocket`');
    this.opts.onStatus?.('connecting');
    const ws = new W(this.opts.url, 'mqtt');
    this.ws = ws;
    ws.binaryType = 'arraybuffer';
    let buf = new Uint8Array(0);
    const keepAlive = this.opts.keepAlive ?? 30;
    ws.onopen = () => ws.send(mqttConnect(this.opts.clientId ?? `openflow3d-emulate-${Math.random().toString(36).slice(2, 10)}`, keepAlive, this.opts.username, this.opts.password));
    ws.onerror = () => this.status('error', `cannot reach ${this.opts.url}`);
    ws.onclose = () => {
      this.accepted = false;
      this.ws = null;
      this.stopTimers();
      this.status('closed');
      if (!this.closed) setTimeout(() => !this.closed && this.connect(), 3000);
    };
    ws.onmessage = (ev) => {
      const chunk = typeof ev.data === 'string' ? encoder.encode(ev.data) : new Uint8Array(ev.data as ArrayBuffer);
      const next = new Uint8Array(buf.length + chunk.length);
      next.set(buf);
      next.set(chunk, buf.length);
      buf = next;
      for (;;) {
        let pkt: ReturnType<typeof readPacket>;
        try {
          pkt = readPacket(buf);
        } catch (e) {
          this.problem(e instanceof Error ? e.message : String(e));
          ws.close();
          return;
        }
        if (!pkt) break;
        buf = buf.slice(pkt.size);
        const type = pkt.header >> 4;
        if (type === 2 && !this.accepted) {
          if ((pkt.body[1] ?? 0) !== 0) {
            this.status('error', `broker refused the connection (code ${pkt.body[1]})`);
            this.closed = true;
            ws.close();
            return;
          }
          this.accepted = true;
          ws.send(mqttSubscribe(1, [this.commandTopic]));
          if (keepAlive > 0) this.ping = setInterval(() => this.ws?.send(new Uint8Array([0xc0, 0])), (keepAlive * 1000) / 2);
          const every = (this.opts.every ?? 0.1) * 1000;
          this.timer = setInterval(() => this.publish(false), every);
          this.status('open');
          this.publish(true);
        } else if (type === 3) {
          const qos = (pkt.header >> 1) & 3;
          const tlen = ((pkt.body[0] ?? 0) << 8) | (pkt.body[1] ?? 0);
          let at = 2 + tlen;
          if (qos > 0) {
            const id = ((pkt.body[at] ?? 0) << 8) | (pkt.body[at + 1] ?? 0);
            at += 2;
            if (qos === 1) ws.send(new Uint8Array([0x40, 2, id >> 8, id & 255]));
          }
          this.feed(decoder.decode(pkt.body.subarray(at)));
        }
      }
    };
  }

  /** Disconnect for good. */
  close(): void {
    this.closed = true;
    this.stopTimers();
    const ws = this.ws;
    this.ws = null;
    this.accepted = false;
    if (ws) {
      try {
        if (ws.readyState === 1) ws.send(new Uint8Array([0xe0, 0]));
      } catch {
        /* closing anyway */
      }
      ws.close();
    }
  }

  private stopTimers(): void {
    if (this.timer) clearInterval(this.timer);
    if (this.ping) clearInterval(this.ping);
    this.timer = this.ping = null;
  }

  private status(s: 'connecting' | 'open' | 'closed' | 'error', detail?: string): void {
    if (s === 'error' && detail) this.problem(detail);
    this.opts.onStatus?.(s, detail);
  }

  private problem(text: string): void {
    this.stats.problems++;
    this.problems.push(text);
    if (this.problems.length > 100) this.problems.splice(0, this.problems.length - 100);
  }

  /** The sensor NetworkMessage as it would be published now (JSON text). */
  message(): string {
    this.seq = (this.seq + 1) % 0x100000000;
    const fields = this.plant.publishedFields();
    return JSON.stringify({
      MessageId: `${this.publisher}-${this.seq}`,
      MessageType: 'ua-data',
      PublisherId: this.publisher,
      Messages: [{ DataSetWriterId: this.writer, SequenceNumber: this.seq, MessageType: 'ua-keyframe', Timestamp: new Date(Math.round(this.plant.sim.time * 1000)).toISOString(), Payload: fields }],
    });
  }

  /** Publish the sensors now (if connected): always with `force`, else only when a value changed or 10 s have passed. */
  publish(force = true): void {
    if (!this.open) return;
    const fields = JSON.stringify(this.plant.publishedFields());
    const now = Date.now();
    if (!force && fields === this.last && now - this.lastSent < 10_000) return;
    this.last = fields;
    this.lastSent = now;
    const text = this.message();
    if (text.length > BRIDGE_LIMITS.pubsubText) {
      this.problem(`the sensor message is ${text.length} characters, over the ${BRIDGE_LIMITS.pubsubText} allowed: not sent`);
      return;
    }
    this.ws!.send(mqttPublish(this.sensorTopic, text));
    this.stats.published++;
  }

  /**
   * Apply one command payload (an OPC UA PubSub NetworkMessage, as JSON text
   * or an object): each command field it carries is set, then in lockstep a
   * step field advances the plant and the sensors are published. Returns the
   * number of fields applied. Bad input is counted in `problems`, never thrown.
   */
  feed(payload: unknown): number {
    this.stats.received++;
    const parsed = parseOpcUaPubSub(payload);
    for (const p of parsed.problems) this.problem(p);
    const { commands, step } = this.plant.subscribedFields();
    let applied = 0;
    let steps = 0;
    for (const ds of parsed.dataSets) {
      if (ds.type !== 'keyframe' && ds.type !== 'deltaframe') continue;
      for (const [fieldName, fv] of Object.entries(ds.fields)) {
        const usable = (what: string): number | boolean | null => {
          if ((fv.status >>> 30) & 2) {
            this.problem(`${what}: the field "${fieldName}" has a Bad status; not applied`);
            return null;
          }
          if (typeof fv.value === 'number' || typeof fv.value === 'boolean') return fv.value;
          if (typeof fv.value === 'string' && /^-?\d{1,15}(\.\d+)?$/.test(fv.value)) return Number(fv.value);
          this.problem(`${what}: the field "${fieldName}" is not a number or true or false`);
          return null;
        };
        for (const c of commands) {
          if ((c.field.field ?? c.field.nodeId) !== fieldName || !matches(c.field, ds)) continue;
          const v = usable(c.name);
          if (v === null) continue;
          this.plant.setCommand(c.name, v);
          applied++;
        }
        if (step && (step.field ?? step.nodeId) === fieldName && matches(step, ds)) {
          const v = usable('step');
          if (v === null) continue;
          if (!(typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= this.plant.maxSteps)) {
            this.problem(`step: ${String(v)} is not a whole number of steps from 0 to ${this.plant.maxSteps}`);
            continue;
          }
          steps += v;
          applied++;
        }
      }
    }
    this.stats.applied += applied;
    if (steps > 0) {
      this.plant.advance(Math.min(steps, this.plant.maxSteps));
      this.publish(true);
    }
    return applied;
  }
}
