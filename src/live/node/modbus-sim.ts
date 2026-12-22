// A small simulated PLC that answers Modbus TCP reads, for tests and for
// trying a bridge map without a plant (examples/live/sim-plc.mjs). It holds
// coils, discrete inputs, holding and input registers per unit, which the
// caller changes, and it can misbehave on purpose: exception replies, slow
// replies, replies split into pieces, garbage, and a dropped connection. It
// answers only the four read functions; anything else gets exception 1
// (illegal function). Node only. Not a PLC: do not expose it on a network.
import { type ModbusTable, type ModbusType, type WordOrder, encodeRegisters } from './bridge-map.js';
import type { NetServer, NetSocket } from './net.js';
import { nodeNet } from './net.js';

/** How the simulated PLC misbehaves; each applies to every request until changed. */
export interface SimulatedPlcFaults {
  /** Answer reads that touch this table (and address range, if given) with this exception code. */
  exception?: { code: number; table?: ModbusTable; from?: number; to?: number };
  /** Milliseconds to wait before each reply. */
  delay?: number;
  /** Send each reply in pieces of this many bytes, a few milliseconds apart. */
  split?: number;
  /** Close the connection when the next request arrives, without replying (once). */
  drop?: boolean;
  /** Send these bytes instead of the next reply (once). */
  garbage?: number[];
  /** Answer the next request with a transaction id one off (once). */
  wrongTid?: boolean;
  /** Do not answer at all. */
  silent?: boolean;
}

/** One request the simulated PLC received. */
export interface SimulatedPlcRequest {
  unit: number;
  fc: number;
  address: number;
  quantity: number;
}

export interface SimulatedModbusPlcOptions {
  /** Host to listen on. Default 127.0.0.1 (this machine only). */
  host?: string;
  /** Port. Default 0: any free port (read `port` once listening). */
  port?: number;
  /** Units it answers; a request to another gets exception 11 (gateway target failed to respond). Default [1]. */
  units?: number[];
  /** Addresses each table has, from 0; a read past them gets exception 2 (illegal data address). Default 10000. */
  size?: number;
}

const TABLES: readonly ModbusTable[] = ['coil', 'discrete', 'holding', 'input'];
const TABLE_OF_FC: Record<number, ModbusTable> = { 1: 'coil', 2: 'discrete', 3: 'holding', 4: 'input' };

/**
 * A simulated PLC on Modbus TCP, for tests and examples.
 *
 *   const plc = new SimulatedModbusPlc();
 *   await plc.listen();                              // plc.port
 *   plc.set('holding', 4, 3);                        // a conveyor faulted
 *   plc.setValue('holding', 20, 12345, 'uint32');    // a counter over two registers
 *   plc.faults = { delay: 2000 };                    // too slow
 *   await plc.close();
 */
export class SimulatedModbusPlc {
  /** Every request received, oldest first (the newest 10000). */
  readonly received: SimulatedPlcRequest[] = [];
  /** How it misbehaves; change at any time. */
  faults: SimulatedPlcFaults = {};
  private readonly data = new Map<string, number>();
  private server: NetServer | null = null;
  private readonly sockets = new Set<NetSocket>();
  private readonly host: string;
  private wantPort: number;
  private readonly units: Set<number>;
  private readonly size: number;
  private boundPort = 0;

  constructor(opts: SimulatedModbusPlcOptions = {}) {
    if (!opts || typeof opts !== 'object') throw new Error('SimulatedModbusPlc: options must be an object { host, port, units, size }');
    for (const k of Object.keys(opts)) if (!['host', 'port', 'units', 'size'].includes(k)) throw new Error(`SimulatedModbusPlc: unknown option "${k}" (options: host, port, units, size)`);
    if (opts.port !== undefined && !(Number.isInteger(opts.port) && opts.port >= 0 && opts.port <= 65535)) throw new Error(`SimulatedModbusPlc: port must be 0 to 65535, got ${String(opts.port)}`);
    if (opts.units !== undefined && !(Array.isArray(opts.units) && opts.units.length > 0 && opts.units.every((u) => Number.isInteger(u) && u >= 0 && u <= 255))) throw new Error('SimulatedModbusPlc: units must be a list of unit ids from 0 to 255');
    if (opts.size !== undefined && !(Number.isInteger(opts.size) && opts.size >= 1 && opts.size <= 65536)) throw new Error('SimulatedModbusPlc: size must be 1 to 65536 addresses');
    this.host = opts.host ?? '127.0.0.1';
    this.wantPort = opts.port ?? 0;
    this.units = new Set(opts.units ?? [1]);
    this.size = opts.size ?? 10000;
  }

  /** The port it listens on (after `listen`). */
  get port(): number {
    return this.boundPort;
  }

  /** Open connections. */
  get connections(): number {
    return this.sockets.size;
  }

  /** Start listening. Resolves once it is. */
  listen(): Promise<void> {
    const net = nodeNet('SimulatedModbusPlc');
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

  /** Close every open connection now (the server keeps listening). */
  dropConnections(): void {
    for (const s of this.sockets) s.destroy();
    this.sockets.clear();
  }

  /** Set one coil, discrete input (true or false, or 1 or 0) or register (0 to 65535). */
  set(table: ModbusTable, address: number, value: number | boolean, unit = 1): void {
    if (!TABLES.includes(table)) throw new Error(`SimulatedModbusPlc.set: table must be one of ${TABLES.join(', ')}`);
    if (!(Number.isInteger(address) && address >= 0 && address < this.size)) throw new Error(`SimulatedModbusPlc.set: address must be 0 to ${this.size - 1}`);
    const bits = table === 'coil' || table === 'discrete';
    const v = typeof value === 'boolean' ? +value : value;
    if (bits ? v !== 0 && v !== 1 : !(Number.isInteger(v) && v >= 0 && v <= 0xffff)) throw new Error(`SimulatedModbusPlc.set: ${table} ${address}: ${bits ? 'a bit is true or false' : 'a register is a whole number from 0 to 65535'}, got ${String(value)}`);
    this.data.set(`${unit}|${table}|${address}`, v);
  }

  /** Write a typed value into one or two registers, as decodeRegisters reads it. */
  setValue(table: 'holding' | 'input', address: number, value: number, type: Exclude<ModbusType, 'bit'> = 'uint16', order: WordOrder = 'ABCD', unit = 1): void {
    encodeRegisters(value, type, order).forEach((r, i) => this.set(table, address + i, r, unit));
  }

  /** A coil, input or register as it is now (0 if never set). */
  get(table: ModbusTable, address: number, unit = 1): number {
    return this.data.get(`${unit}|${table}|${address}`) ?? 0;
  }

  private serve(s: NetSocket): void {
    this.sockets.add(s);
    let buf = new Uint8Array(0);
    s.on('close', () => this.sockets.delete(s));
    s.on('error', () => this.sockets.delete(s));
    s.on('data', (chunk) => {
      const next = new Uint8Array(buf.length + chunk.length);
      next.set(buf);
      next.set(chunk, buf.length);
      buf = next;
      while (buf.length >= 7) {
        const len = (buf[4]! << 8) | buf[5]!;
        if (len < 2 || len > 254) {
          s.destroy();
          return;
        }
        if (buf.length < 6 + len) return;
        const frame = buf.slice(0, 6 + len);
        buf = buf.slice(6 + len);
        this.answer(s, frame);
      }
    });
  }

  private answer(s: NetSocket, frame: Uint8Array): void {
    const tid = (frame[0]! << 8) | frame[1]!;
    const unit = frame[6]!;
    const fc = frame[7]!;
    const address = frame.length >= 12 ? (frame[8]! << 8) | frame[9]! : 0;
    const quantity = frame.length >= 12 ? (frame[10]! << 8) | frame[11]! : 0;
    this.received.push({ unit, fc, address, quantity });
    if (this.received.length > 10000) this.received.splice(0, this.received.length - 10000);
    const f = this.faults;
    if (f.drop) {
      this.faults = { ...f, drop: false };
      s.destroy();
      return;
    }
    if (f.silent) return;
    const reply = (pdu: number[]) => {
      let out: number[];
      if (f.garbage) {
        out = f.garbage;
        this.faults = { ...this.faults, garbage: undefined };
      } else {
        const id = f.wrongTid ? (tid + 1) & 0xffff : tid;
        if (f.wrongTid) this.faults = { ...this.faults, wrongTid: false };
        out = [id >> 8, id & 255, 0, 0, (pdu.length + 1) >> 8, (pdu.length + 1) & 255, unit, ...pdu];
      }
      const bytes = new Uint8Array(out);
      const write = () => {
        if (s.destroyed) return;
        if (!f.split) {
          s.write(bytes);
          return;
        }
        // In pieces, a few milliseconds apart, as a slow link or a busy gateway delivers them.
        let at = 0;
        const piece = () => {
          if (s.destroyed || at >= bytes.length) return;
          s.write(bytes.slice(at, at + f.split!));
          at += f.split!;
          setTimeout(piece, 3);
        };
        piece();
      };
      if (f.delay) setTimeout(write, f.delay);
      else write();
    };
    const exception = (code: number) => reply([fc | 0x80, code]);
    const table = TABLE_OF_FC[fc];
    if (!table || frame.length !== 12) return exception(1);
    if (!this.units.has(unit)) return exception(11);
    const max = fc <= 2 ? 2000 : 125;
    if (quantity < 1 || quantity > max) return exception(3);
    if (address + quantity > this.size) return exception(2);
    const ex = f.exception;
    if (ex && (ex.table === undefined || ex.table === table) && address + quantity - 1 >= (ex.from ?? 0) && address <= (ex.to ?? 65535)) return exception(ex.code);
    if (fc <= 2) {
      const bytes = new Array<number>(Math.ceil(quantity / 8)).fill(0);
      for (let i = 0; i < quantity; i++) if (this.get(table, address + i, unit)) bytes[i >> 3]! |= 1 << (i & 7);
      return reply([fc, bytes.length, ...bytes]);
    }
    const regs: number[] = [];
    for (let i = 0; i < quantity; i++) {
      const r = this.get(table, address + i, unit);
      regs.push(r >> 8, r & 255);
    }
    return reply([fc, regs.length, ...regs]);
  }
}
