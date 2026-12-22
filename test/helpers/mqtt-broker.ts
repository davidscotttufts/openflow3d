// A minimal MQTT 3.1.1 broker over WebSocket on node:net, for tests only:
// CONNECT/CONNACK, SUBSCRIBE/SUBACK (with + and #), PUBLISH at QoS 0 fanned
// out to matching subscribers, PINGREQ/PINGRESP, DISCONNECT. It listens on
// 127.0.0.1 only. Not shipped, not a real broker: no QoS 1/2, no retained
// messages, no sessions, no authentication.
import { readMqttPacket, topicMatches } from '../../src/fleet-control/transport.js';

// No Node type declarations in this project: Node modules are loaded loosely typed.
type Loose = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const load = (m: string) => import(m) as Promise<Loose>;
const { createHash } = await load('node:crypto');
const { createServer } = await load('node:net');
const { Buffer } = await load('node:buffer');
type Buffer = Loose;
type Socket = Loose;
type Server = Loose;

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

interface Client {
  socket: Socket;
  filters: string[];
  buf: Buffer;
  open: boolean;
  mqtt: Uint8Array;
}

function wsFrame(data: Uint8Array): Buffer {
  const n = data.length;
  const head = n < 126 ? Buffer.from([0x82, n]) : n < 65536 ? Buffer.from([0x82, 126, n >> 8, n & 255]) : Buffer.concat([Buffer.from([0x82, 127]), (() => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n)); return b; })()]);
  return Buffer.concat([head, Buffer.from(data)]);
}

export interface TestBroker {
  url: string;
  /** Every PUBLISH seen, as [topic, payload text]. */
  published: [string, string][];
  /** Connected clients. */
  readonly clients: number;
  close(): Promise<void>;
}

export async function startTestBroker(): Promise<TestBroker> {
  const clients = new Set<Client>();
  const published: [string, string][] = [];
  const send = (c: Client, pkt: Uint8Array) => {
    if (!c.socket.destroyed) c.socket.write(wsFrame(pkt));
  };
  const onMqtt = (c: Client, data: Uint8Array) => {
    const merged = new Uint8Array(c.mqtt.length + data.length);
    merged.set(c.mqtt);
    merged.set(data, c.mqtt.length);
    c.mqtt = merged;
    for (;;) {
      const pkt = readMqttPacket(c.mqtt);
      if (!pkt) break;
      c.mqtt = c.mqtt.slice(pkt.size);
      const type = pkt.header >> 4;
      if (type === 1) send(c, new Uint8Array([0x20, 2, 0, 0]));
      else if (type === 8) {
        const id = [pkt.body[0]!, pkt.body[1]!];
        const codes: number[] = [];
        let at = 2;
        while (at < pkt.body.length) {
          const len = (pkt.body[at]! << 8) | pkt.body[at + 1]!;
          c.filters.push(Buffer.from(pkt.body.subarray(at + 2, at + 2 + len)).toString('utf8'));
          at += 2 + len + 1;
          codes.push(0);
        }
        send(c, new Uint8Array([0x90, 2 + codes.length, ...id, ...codes]));
      } else if (type === 3) {
        const tlen = (pkt.body[0]! << 8) | pkt.body[1]!;
        const topic = Buffer.from(pkt.body.subarray(2, 2 + tlen)).toString('utf8');
        const qos = (pkt.header >> 1) & 3;
        const payload = pkt.body.subarray(2 + tlen + (qos ? 2 : 0));
        published.push([topic, Buffer.from(payload).toString('utf8')]);
        // Fan out at QoS 0.
        const body = new Uint8Array(2 + tlen + payload.length);
        body.set(pkt.body.subarray(0, 2 + tlen));
        body.set(payload, 2 + tlen);
        const len: number[] = [];
        let n = body.length;
        do {
          let b = n % 128;
          n = Math.floor(n / 128);
          if (n > 0) b |= 128;
          len.push(b);
        } while (n > 0);
        const out = new Uint8Array([0x30, ...len, ...body]);
        for (const o of clients) if (o.filters.some((f) => topicMatches(f, topic))) send(o, out);
      } else if (type === 12) send(c, new Uint8Array([0xd0, 0]));
      else if (type === 14) c.socket.end();
    }
  };
  const server: Server = createServer((socket: Socket) => {
    const c: Client = { socket, filters: [], buf: Buffer.alloc(0), open: false, mqtt: new Uint8Array(0) };
    clients.add(c);
    socket.on('close', () => clients.delete(c));
    socket.on('error', () => clients.delete(c));
    socket.on('data', (chunk: Buffer) => {
      c.buf = Buffer.concat([c.buf, chunk]);
      if (!c.open) {
        const end = c.buf.indexOf('\r\n\r\n');
        if (end < 0) return;
        const head = c.buf.subarray(0, end).toString('latin1');
        c.buf = c.buf.subarray(end + 4);
        const key = /sec-websocket-key:\s*(\S+)/i.exec(head)?.[1] ?? '';
        const accept = createHash('sha1').update(key + GUID).digest('base64');
        socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\nSec-WebSocket-Protocol: mqtt\r\n\r\n`);
        c.open = true;
      }
      // WebSocket frames from the client (always masked).
      for (;;) {
        if (c.buf.length < 2) return;
        const op = c.buf[0]! & 15;
        let len = c.buf[1]! & 127;
        let at = 2;
        if (len === 126) {
          if (c.buf.length < 4) return;
          len = c.buf.readUInt16BE(2);
          at = 4;
        } else if (len === 127) {
          if (c.buf.length < 10) return;
          len = Number(c.buf.readBigUInt64BE(2));
          at = 10;
        }
        const masked = (c.buf[1]! & 128) !== 0;
        const need = at + (masked ? 4 : 0) + len;
        if (c.buf.length < need) return;
        const mask = masked ? c.buf.subarray(at, at + 4) : null;
        const data = Buffer.from(c.buf.subarray(at + (masked ? 4 : 0), need));
        if (mask) for (let i = 0; i < data.length; i++) data[i]! ^= mask[i & 3]!;
        c.buf = c.buf.subarray(need);
        if (op === 8) {
          socket.end();
          return;
        }
        if (op === 9) socket.write(Buffer.from([0x8a, 0]));
        else if (op === 2 || op === 0 || op === 1) onMqtt(c, data);
      }
    });
  });
  await new Promise<void>((res) => server.listen(0, '127.0.0.1', () => res()));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  return {
    url: `ws://127.0.0.1:${port}/mqtt`,
    published,
    get clients() {
      return clients.size;
    },
    close: () =>
      new Promise<void>((res) => {
        for (const c of clients) c.socket.destroy();
        server.close(() => res());
      }),
  };
}
