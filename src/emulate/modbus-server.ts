// A Modbus TCP server for the plant emulator (node:net, fetched at run time,
// no dependency): a controller reads the sensors (FC1 coils, FC2 discrete
// inputs, FC3 holding registers, FC4 input registers) and writes its commands
// (FC5, FC6, FC15, FC16) as it would to the plant's I/O. And a small Modbus
// TCP client for test controllers written in JavaScript (examples/emulate).
// A test tool: it listens on 127.0.0.1 unless told otherwise, and must never
// be put on a plant's network (docs/emulate.md).
import { BRIDGE_LIMITS, type ModbusTable } from '../live/node/bridge-map.js';
import { MODBUS_EXCEPTIONS, ModbusFrameError, parseModbusFrame } from '../live/node/modbus.js';
import { type NetServer, type NetSocket, nodeNet } from '../live/node/net.js';
import type { PlantEmulator } from './plant.js';

/** Function codes the server answers; any other gets exception 1 (illegal function). */
export const MODBUS_SERVER_FUNCTIONS: readonly number[] = [1, 2, 3, 4, 5, 6, 15, 16];

/** The protocol's own limits on one request. */
const MAX_READ_BITS = 2000;
const MAX_READ_REGS = 125;
const MAX_WRITE_BITS = 1968;
const MAX_WRITE_REGS = 123;
const TABLE_OF_READ: Record<number, ModbusTable> = { 1: 'coil', 2: 'discrete', 3: 'holding', 4: 'input' };

export interface ModbusEmulatorServerOptions {
  /** Address to listen on. Default 127.0.0.1 (this machine only). */
  host?: string;
  /** TCP port. Default 0: any free port (read `port` once listening). 502 is Modbus's own, 1502 a common unprivileged one. */
  port?: number;
  /** Client addresses allowed to connect ("127.0.0.1", "::1", "192.168.0.20"); others are closed at once. Default any that can reach `host`. */
  allow?: string[];
  /** Connections open at once; one more is closed at once. Default 8. */
  maxConnections?: number;
  /** Bytes a connection may have waiting unanswered (frames sent faster than answered); past it the connection is closed. Default 65536. */
  maxBuffered?: number;
}

export interface ModbusEmulatorServerStats {
  connections: number;
  /** Connections closed at once: not on the allow list, or over maxConnections. */
  refused: number;
  requests: number;
  /** Requests answered with an exception code. */
  exceptions: number;
  /** Connections closed for a frame that breaks the protocol, or too much waiting. */
  malformed: number;
}

const OPTION_KEYS = ['host', 'port', 'allow', 'maxConnections', 'maxBuffered'];

/** "::ffff:127.0.0.1" and "127.0.0.1" are the same client. */
const plainAddress = (a: string | undefined) => (a ?? '').replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/, '');

/**
 * Serves a PlantEmulator over Modbus TCP.
 *
 *   const server = new ModbusEmulatorServer(plant, { port: 1502 });
 *   await server.listen();
 *   // ... the controller connects to 127.0.0.1:1502
 *   await server.close();
 *
 * `plant` can be swapped while it listens (a test runner gives each case a
 * fresh plant). Requests on one connection are answered in order; a write to
 * the lockstep step register is answered once the plant has moved.
 */
export class ModbusEmulatorServer {
  /** The plant served; swap it to serve another. */
  plant: PlantEmulator;
  readonly stats: ModbusEmulatorServerStats = { connections: 0, refused: 0, requests: 0, exceptions: 0, malformed: 0 };
  private server: NetServer | null = null;
  private readonly sockets = new Set<NetSocket>();
  private readonly host: string;
  private wantPort: number;
  private readonly allow: Set<string> | null;
  private readonly maxConnections: number;
  private readonly maxBuffered: number;
  private boundPort = 0;

  constructor(plant: PlantEmulator, opts: ModbusEmulatorServerOptions = {}) {
    if (!plant || typeof (plant as Partial<PlantEmulator>).read !== 'function') throw new TypeError('ModbusEmulatorServer: the first argument must be a PlantEmulator');
    if (!opts || typeof opts !== 'object') throw new TypeError('ModbusEmulatorServer: options must be an object { host, port, allow, ... }');
    for (const k of Object.keys(opts)) if (!OPTION_KEYS.includes(k)) throw new Error(`ModbusEmulatorServer: unknown option "${k}" (options: ${OPTION_KEYS.join(', ')})`);
    if (opts.host !== undefined && !(typeof opts.host === 'string' && opts.host.length > 0 && opts.host.length <= 253)) throw new Error('ModbusEmulatorServer: host must be a host name or address');
    if (opts.port !== undefined && !(Number.isInteger(opts.port) && opts.port >= 0 && opts.port <= 65535)) throw new Error(`ModbusEmulatorServer: port must be a whole number from 0 to 65535, got ${String(opts.port)}`);
    if (opts.allow !== undefined && !(Array.isArray(opts.allow) && opts.allow.length > 0 && opts.allow.length <= 1000 && opts.allow.every((a) => typeof a === 'string' && a.length > 0 && a.length <= 64)))
      throw new Error('ModbusEmulatorServer: allow must be a non-empty list of client addresses ("127.0.0.1", "::1")');
    if (opts.maxConnections !== undefined && !(Number.isInteger(opts.maxConnections) && opts.maxConnections >= 1 && opts.maxConnections <= 1000)) throw new Error(`ModbusEmulatorServer: maxConnections must be a whole number from 1 to 1000, got ${String(opts.maxConnections)}`);
    if (opts.maxBuffered !== undefined && !(Number.isInteger(opts.maxBuffered) && opts.maxBuffered >= BRIDGE_LIMITS.frameBytes && opts.maxBuffered <= 16 * 1024 * 1024))
      throw new Error(`ModbusEmulatorServer: maxBuffered must be a whole number of bytes from ${BRIDGE_LIMITS.frameBytes} to 16777216, got ${String(opts.maxBuffered)}`);
    this.plant = plant;
    this.host = opts.host ?? '127.0.0.1';
    this.wantPort = opts.port ?? 0;
    this.allow = opts.allow ? new Set(opts.allow.map(plainAddress)) : null;
    this.maxConnections = opts.maxConnections ?? 8;
    this.maxBuffered = opts.maxBuffered ?? 65536;
  }

  /** The port it listens on (after `listen`). */
  get port(): number {
    return this.boundPort;
  }

  /** Open connections. */
  get connections(): number {
    return this.sockets.size;
  }

  /** Start listening. Resolves once it is; rejects if the port cannot be had. */
  listen(): Promise<void> {
    if (this.server) return Promise.resolve();
    const net = nodeNet('ModbusEmulatorServer');
    return new Promise((resolve, reject) => {
      const server = net.createServer((s) => this.serve(s));
      server.on('error', reject);
      server.listen(this.wantPort, this.host, () => {
        const a = server.address();
        this.boundPort = a && typeof a === 'object' ? a.port : this.wantPort;
        this.wantPort = this.boundPort;
        this.server = server;
        resolve();
      });
    });
  }

  /** Stop listening and close every connection. */
  close(): Promise<void> {
    for (const s of this.sockets) s.destroy();
    this.sockets.clear();
    const server = this.server;
    this.server = null;
    if (!server) return Promise.resolve();
    return new Promise((resolve) => server.close(() => resolve()));
  }

  private serve(s: NetSocket): void {
    if ((this.allow && !this.allow.has(plainAddress(s.remoteAddress))) || this.sockets.size >= this.maxConnections) {
      this.stats.refused++;
      s.destroy();
      return;
    }
    this.sockets.add(s);
    this.stats.connections++;
    s.setNoDelay?.(true);
    let buf = new Uint8Array(0);
    const gone = () => this.sockets.delete(s);
    s.on('close', gone);
    s.on('error', gone);
    s.on('data', (chunk) => {
      if (buf.length + chunk.length > this.maxBuffered) {
        this.stats.malformed++;
        s.destroy();
        return;
      }
      const next = new Uint8Array(buf.length + chunk.length);
      next.set(buf);
      next.set(chunk, buf.length);
      buf = next;
      for (;;) {
        let got: ReturnType<typeof parseModbusFrame>;
        try {
          got = parseModbusFrame(buf);
        } catch (e) {
          // The byte stream cannot be trusted after a broken frame: close, as a device does.
          if (e instanceof ModbusFrameError) this.stats.malformed++;
          s.destroy();
          return;
        }
        if (!got) return;
        buf = buf.slice(got.size);
        const pdu = this.answer(got.frame.unit, got.frame.pdu);
        if (s.destroyed) return;
        const tid = got.frame.tid;
        const len = pdu.length + 1;
        const out = new Uint8Array(7 + pdu.length);
        out.set([tid >> 8, tid & 255, 0, 0, len >> 8, len & 255, got.frame.unit]);
        out.set(pdu, 7);
        s.write(out);
      }
    });
  }

  /** The answer to one request PDU (function code first) for `unit`: the reply PDU, or an exception reply (`answerModbus`; 4 if the model throws). */
  answer(unit: number, pdu: Uint8Array): Uint8Array {
    this.stats.requests++;
    let r: Uint8Array;
    try {
      r = answerModbus(this.plant, unit, pdu);
    } catch {
      // The model threw while moving: answer "server device failure" rather than drop the connection.
      r = new Uint8Array([((pdu[0] ?? 0) | 0x80) & 0xff, 4]);
    }
    if (r.length === 2 && r[0]! & 0x80) this.stats.exceptions++;
    return r;
  }
}

const u16 = (p: Uint8Array, i: number) => (p[i]! << 8) | p[i + 1]!;

/**
 * Answer one Modbus request PDU (function code first) from a plant's I/O
 * image: the reply PDU, or an exception reply [fc | 0x80, code]. Exception 1
 * for a function code not served, 2 for an address that is not there or not
 * writable, 3 for a quantity, byte count, length or value out of range, 11
 * for a unit not served.
 */
export function answerModbus(plant: PlantEmulator, unit: number, pdu: Uint8Array): Uint8Array {
  const fc = pdu[0] ?? 0;
  const ex = (code: number) => new Uint8Array([(fc | 0x80) & 0xff, code]);
  if (!MODBUS_SERVER_FUNCTIONS.includes(fc)) return ex(1);
  if (!plant.units.includes(unit)) return ex(11);
  if (fc <= 4) {
    if (pdu.length !== 5) return ex(3);
    const address = u16(pdu, 1);
    const quantity = u16(pdu, 3);
    const max = fc <= 2 ? MAX_READ_BITS : MAX_READ_REGS;
    if (quantity < 1 || quantity > max) return ex(3);
    const got = plant.read(TABLE_OF_READ[fc]!, address, quantity, unit);
    if (!Array.isArray(got)) return ex(got.exception);
    if (fc <= 2) {
      const bytes = new Uint8Array(2 + Math.ceil(quantity / 8));
      bytes[0] = fc;
      bytes[1] = bytes.length - 2;
      got.forEach((v, i) => {
        if (v) bytes[2 + (i >> 3)]! |= 1 << (i & 7);
      });
      return bytes;
    }
    const out = new Uint8Array(2 + 2 * quantity);
    out[0] = fc;
    out[1] = 2 * quantity;
    got.forEach((v, i) => {
      out[2 + 2 * i] = v >> 8;
      out[3 + 2 * i] = v & 255;
    });
    return out;
  }
  if (fc === 5 || fc === 6) {
    if (pdu.length !== 5) return ex(3);
    const address = u16(pdu, 1);
    const value = u16(pdu, 3);
    if (fc === 5 && value !== 0xff00 && value !== 0) return ex(3);
    const r = plant.write(fc === 5 ? 'coil' : 'holding', address, [fc === 5 ? (value ? 1 : 0) : value], unit);
    if (r) return ex(r.exception);
    return pdu.slice(0, 5);
  }
  // 15 and 16: address, quantity, byte count, values.
  if (pdu.length < 6) return ex(3);
  const address = u16(pdu, 1);
  const quantity = u16(pdu, 3);
  const count = pdu[5]!;
  const max = fc === 15 ? MAX_WRITE_BITS : MAX_WRITE_REGS;
  const want = fc === 15 ? Math.ceil(quantity / 8) : 2 * quantity;
  if (quantity < 1 || quantity > max || count !== want || pdu.length !== 6 + count) return ex(3);
  const values: number[] = [];
  for (let i = 0; i < quantity; i++) values.push(fc === 15 ? (pdu[6 + (i >> 3)]! >> (i & 7)) & 1 : u16(pdu, 6 + 2 * i));
  const r = plant.write(fc === 15 ? 'coil' : 'holding', address, values, unit);
  if (r) return ex(r.exception);
  return pdu.slice(0, 5);
}

/** A Modbus exception reply, as an error: its function and code, in words. */
export class ModbusException extends Error {
  constructor(
    readonly fc: number,
    readonly code: number,
  ) {
    super(`Modbus exception ${code} (${MODBUS_EXCEPTIONS[code] ?? 'unknown'}) to function ${fc}`);
  }
}

export interface ModbusClientOptions {
  host?: string;
  port: number;
  /** Unit id sent with each request. Default 1. */
  unit?: number;
  /** Seconds to wait for each reply. Default 5. */
  timeout?: number;
  /**
   * Let this client write (FC5, 6, 15, 16, and any `request()` that is not a
   * read, FC1 to 4). Default false: a write is refused before anything is
   * sent. Set it only to drive the plant emulator (a ModbusEmulatorServer),
   * never real equipment.
   */
  allowWrite?: boolean;
}

/**
 * A small Modbus TCP client, for controllers and tests written in
 * JavaScript: one request at a time, in order. Reads give numbers (0 or 1
 * for bits); writes resolve once answered. An exception reply rejects with
 * a ModbusException. Node only (node:net). It reads only, unless it is
 * made with `allowWrite: true` (for driving the plant emulator).
 *
 *   const plc = new ModbusClient({ port: 1502, allowWrite: true });
 *   await plc.connect();
 *   const eyes = await plc.readDiscreteInputs(0, 5);
 *   await plc.writeCoil(0, true);
 *   plc.close();
 */
export class ModbusClient {
  private sock: NetSocket | null = null;
  private buf = new Uint8Array(0);
  private tid = 0;
  private queue: { tid: number; resolve: (pdu: Uint8Array) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }[] = [];
  private readonly host: string;
  private readonly port: number;
  private readonly unit: number;
  private readonly timeout: number;
  /** True if made with `allowWrite: true`; otherwise writes are refused. It cannot be changed after the client is made. */
  readonly allowWrite: boolean;

  constructor(opts: ModbusClientOptions) {
    if (!opts || typeof opts !== 'object') throw new TypeError('ModbusClient: options must be an object { host, port }');
    for (const k of Object.keys(opts)) if (!['host', 'port', 'unit', 'timeout', 'allowWrite'].includes(k)) throw new Error(`ModbusClient: unknown option "${k}" (options: host, port, unit, timeout, allowWrite)`);
    if (opts.allowWrite !== undefined && typeof opts.allowWrite !== 'boolean') throw new Error(`ModbusClient: allowWrite must be true or false, got ${JSON.stringify(opts.allowWrite)}`);
    this.allowWrite = opts.allowWrite === true;
    // Fixed when made: setting it later (outside TypeScript) throws instead of turning writes on.
    Object.defineProperty(this, 'allowWrite', { value: this.allowWrite, writable: false, configurable: false, enumerable: true });
    if (!(Number.isInteger(opts.port) && opts.port >= 1 && opts.port <= 65535)) throw new Error(`ModbusClient: port must be a whole number from 1 to 65535, got ${String(opts.port)}`);
    if (opts.unit !== undefined && !(Number.isInteger(opts.unit) && opts.unit >= 0 && opts.unit <= 255)) throw new Error(`ModbusClient: unit must be 0 to 255, got ${String(opts.unit)}`);
    if (opts.timeout !== undefined && !(typeof opts.timeout === 'number' && opts.timeout > 0 && opts.timeout <= 600)) throw new Error(`ModbusClient: timeout must be seconds above 0, at most 600, got ${String(opts.timeout)}`);
    this.host = opts.host ?? '127.0.0.1';
    this.port = opts.port;
    this.unit = opts.unit ?? 1;
    this.timeout = opts.timeout ?? 5;
  }

  /** Connect. Resolves once connected. */
  connect(): Promise<void> {
    const net = nodeNet('ModbusClient');
    return new Promise((resolve, reject) => {
      const s = net.connect({ host: this.host, port: this.port });
      this.sock = s;
      s.setNoDelay?.(true);
      s.on('connect', () => resolve());
      s.on('error', (e) => {
        reject(e);
        this.fail(e);
      });
      s.on('close', () => this.fail(new Error('Modbus connection closed')));
      s.on('data', (chunk) => this.received(chunk));
    });
  }

  /** Close the connection; requests waiting are rejected. */
  close(): void {
    this.sock?.destroy();
    this.sock = null;
    this.fail(new Error('Modbus connection closed'));
  }

  private fail(e: Error): void {
    for (const q of this.queue.splice(0)) {
      clearTimeout(q.timer);
      q.reject(e);
    }
  }

  private received(chunk: Uint8Array): void {
    const next = new Uint8Array(this.buf.length + chunk.length);
    next.set(this.buf);
    next.set(chunk, this.buf.length);
    this.buf = next;
    for (;;) {
      let got: ReturnType<typeof parseModbusFrame>;
      try {
        got = parseModbusFrame(this.buf);
      } catch (e) {
        this.sock?.destroy();
        this.fail(e as Error);
        return;
      }
      if (!got) return;
      this.buf = this.buf.slice(got.size);
      const q = this.queue[0];
      if (!q || q.tid !== got.frame.tid) continue;
      this.queue.shift();
      clearTimeout(q.timer);
      q.resolve(got.frame.pdu);
    }
  }

  /**
   * Send one request PDU (function code first) and resolve with the reply
   * PDU as it came, exception replies included (for protocol tests).
   */
  request(pdu: readonly number[] | Uint8Array, unit = this.unit): Promise<Uint8Array> {
    const s = this.sock;
    if (!s || s.destroyed) return Promise.reject(new Error('ModbusClient: not connected (call connect() first)'));
    if (pdu.length < 1 || pdu.length > BRIDGE_LIMITS.frameBytes - 7) return Promise.reject(new Error(`ModbusClient: a PDU is 1 to ${BRIDGE_LIMITS.frameBytes - 7} bytes`));
    const fc = pdu[0]!;
    if (!this.allowWrite && !(fc >= 1 && fc <= 4))
      return Promise.reject(new Error(`ModbusClient: function ${fc} is not a read, and this client is read-only (make it with allowWrite: true, only to drive the plant emulator; nothing was sent)`));
    this.tid = (this.tid + 1) & 0xffff;
    const tid = this.tid;
    const len = pdu.length + 1;
    const frame = new Uint8Array(7 + pdu.length);
    frame.set([tid >> 8, tid & 255, 0, 0, len >> 8, len & 255, unit]);
    frame.set(pdu, 7);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const i = this.queue.findIndex((q) => q.tid === tid);
        if (i >= 0) this.queue.splice(i, 1);
        reject(new Error(`ModbusClient: no reply in ${this.timeout} s`));
      }, this.timeout * 1000);
      this.queue.push({ tid, resolve, reject, timer });
      s.write(frame);
    });
  }

  private async call(pdu: number[]): Promise<Uint8Array> {
    const r = await this.request(pdu);
    if (r[0]! & 0x80) throw new ModbusException(pdu[0]!, r[1] ?? 0);
    return r;
  }

  private async bits(fc: 1 | 2, address: number, quantity: number): Promise<number[]> {
    const r = await this.call([fc, address >> 8, address & 255, quantity >> 8, quantity & 255]);
    return Array.from({ length: quantity }, (_, i) => (r[2 + (i >> 3)]! >> (i & 7)) & 1);
  }

  private async regs(fc: 3 | 4, address: number, quantity: number): Promise<number[]> {
    const r = await this.call([fc, address >> 8, address & 255, quantity >> 8, quantity & 255]);
    return Array.from({ length: quantity }, (_, i) => (r[2 + 2 * i]! << 8) | r[3 + 2 * i]!);
  }

  /** FC1. */
  readCoils(address: number, quantity: number): Promise<number[]> {
    return this.bits(1, address, quantity);
  }
  /** FC2. */
  readDiscreteInputs(address: number, quantity: number): Promise<number[]> {
    return this.bits(2, address, quantity);
  }
  /** FC3. */
  readHoldingRegisters(address: number, quantity: number): Promise<number[]> {
    return this.regs(3, address, quantity);
  }
  /** FC4. */
  readInputRegisters(address: number, quantity: number): Promise<number[]> {
    return this.regs(4, address, quantity);
  }
  /** FC5. */
  async writeCoil(address: number, on: boolean): Promise<void> {
    await this.call([5, address >> 8, address & 255, on ? 0xff : 0, 0]);
  }
  /** FC6. */
  async writeRegister(address: number, value: number): Promise<void> {
    await this.call([6, address >> 8, address & 255, (value >> 8) & 255, value & 255]);
  }
  /** FC15. */
  async writeCoils(address: number, values: readonly (boolean | number)[]): Promise<void> {
    const bytes = new Array<number>(Math.ceil(values.length / 8)).fill(0);
    values.forEach((v, i) => {
      if (v) bytes[i >> 3]! |= 1 << (i & 7);
    });
    await this.call([15, address >> 8, address & 255, values.length >> 8, values.length & 255, bytes.length, ...bytes]);
  }
  /** FC16. */
  async writeRegisters(address: number, values: readonly number[]): Promise<void> {
    await this.call([16, address >> 8, address & 255, values.length >> 8, values.length & 255, 2 * values.length, ...values.flatMap((v) => [(v >> 8) & 255, v & 255])]);
  }
}
