// A read-only Modbus TCP poller with no dependency (node:net): reads coils
// (FC1), discrete inputs (FC2), holding registers (FC3) and input registers
// (FC4) on a timer and turns changes into controller messages for
// LiveConveyor (docs/live-bridges.md). It never writes to the PLC: it can only
// build requests for those four read functions.
import type { ControllerMessage } from '../messages.js';
import { BRIDGE_LIMITS, type BridgeMap, type ModbusAddress, type ModbusTable, type ModbusConnection, type RawValue, assertBridgeMap, decodeRegisters, defaultType, modbusWidth } from './bridge-map.js';
import { BridgeEmitter, type BridgeEmitterStats, type BridgeProblem } from './emitter.js';
import { type NetSocket, nodeNet } from './net.js';

/** The only function codes this bridge sends: read coils, discrete inputs, holding and input registers. */
export const MODBUS_READ_FUNCTIONS: readonly number[] = [1, 2, 3, 4];

const FC_OF_TABLE: Record<ModbusTable, 1 | 2 | 3 | 4> = { coil: 1, discrete: 2, holding: 3, input: 4 };
const TABLE_ORDER: readonly ModbusTable[] = ['coil', 'discrete', 'holding', 'input'];

/** Exception codes a Modbus server answers with, in words. */
export const MODBUS_EXCEPTIONS: Readonly<Record<number, string>> = {
  1: 'illegal function',
  2: 'illegal data address',
  3: 'illegal data value',
  4: 'server device failure',
  5: 'acknowledge',
  6: 'server device busy',
  8: 'memory parity error',
  10: 'gateway path unavailable',
  11: 'gateway target device failed to respond',
};

/** One read the poller makes each poll. */
export interface ModbusRequest {
  unit: number;
  table: ModbusTable;
  fc: 1 | 2 | 3 | 4;
  address: number;
  quantity: number;
}

/** A frame that breaks the protocol: the connection is closed and opened again, since the byte stream cannot be trusted after it. */
export class ModbusFrameError extends Error {}

/**
 * A Modbus TCP read request (MBAP header and PDU). Throws for anything but
 * the four read functions, or a quantity over the protocol's limit: this
 * bridge cannot write to a PLC.
 */
export function modbusReadRequest(tid: number, unit: number, fc: number, address: number, quantity: number): Uint8Array {
  if (!MODBUS_READ_FUNCTIONS.includes(fc)) throw new Error(`modbusReadRequest: function code ${fc} is not a read (only ${MODBUS_READ_FUNCTIONS.join(', ')}); this bridge never writes to a PLC`);
  if (!(Number.isInteger(tid) && tid >= 0 && tid <= 0xffff)) throw new Error(`modbusReadRequest: transaction id must be 0 to 65535, got ${tid}`);
  if (!(Number.isInteger(unit) && unit >= 0 && unit <= 255)) throw new Error(`modbusReadRequest: unit must be 0 to 255, got ${unit}`);
  const max = fc <= 2 ? BRIDGE_LIMITS.bitsPerRequest : BRIDGE_LIMITS.registersPerRequest;
  if (!(Number.isInteger(quantity) && quantity >= 1 && quantity <= max)) throw new Error(`modbusReadRequest: quantity must be 1 to ${max} for function ${fc}, got ${quantity}`);
  if (!(Number.isInteger(address) && address >= 0 && address + quantity - 1 <= 0xffff)) throw new Error(`modbusReadRequest: addresses ${address} to ${address + quantity - 1} are outside 0 to 65535`);
  return new Uint8Array([tid >> 8, tid & 255, 0, 0, 0, 6, unit, fc, address >> 8, address & 255, quantity >> 8, quantity & 255]);
}

/** A frame read from the stream: transaction id, unit and PDU (function code first). */
export interface ModbusFrame {
  tid: number;
  unit: number;
  pdu: Uint8Array;
}

/**
 * Read one frame from the front of `buf`: the frame and its size in bytes,
 * or null if it is not all there yet. Throws ModbusFrameError for a frame
 * that breaks the protocol (protocol id not 0, a length under 2 or over the
 * 260-byte frame).
 */
export function parseModbusFrame(buf: Uint8Array): { frame: ModbusFrame; size: number } | null {
  if (buf.length < 7) return null;
  const protocol = (buf[2]! << 8) | buf[3]!;
  if (protocol !== 0) throw new ModbusFrameError(`a frame with protocol id ${protocol} (Modbus is 0)`);
  const len = (buf[4]! << 8) | buf[5]!;
  if (len < 2 || 6 + len > BRIDGE_LIMITS.frameBytes) throw new ModbusFrameError(`a frame declaring ${len} bytes after its header (a Modbus TCP frame holds 2 to ${BRIDGE_LIMITS.frameBytes - 6})`);
  if (buf.length < 6 + len) return null;
  return { frame: { tid: (buf[0]! << 8) | buf[1]!, unit: buf[6]!, pdu: buf.slice(7, 6 + len) }, size: 6 + len };
}

/**
 * The answer to a read in a frame: its bits or registers, or the server's
 * exception code. Throws ModbusFrameError if the frame does not answer the
 * request (another unit or function, a wrong byte count).
 */
export function readModbusResponse(frame: ModbusFrame, req: ModbusRequest): { bits: boolean[] } | { registers: number[] } | { exception: number } {
  const pdu = frame.pdu;
  if (frame.unit !== req.unit) throw new ModbusFrameError(`a reply from unit ${frame.unit} to a request to unit ${req.unit}`);
  const fc = pdu[0]!;
  if (fc === (req.fc | 0x80)) {
    if (pdu.length !== 2) throw new ModbusFrameError(`an exception reply of ${pdu.length} bytes (it is 2)`);
    return { exception: pdu[1]! };
  }
  if (fc !== req.fc) throw new ModbusFrameError(`a reply with function ${fc} to a request with function ${req.fc}`);
  const want = req.fc <= 2 ? Math.ceil(req.quantity / 8) : 2 * req.quantity;
  const count = pdu[1];
  if (count !== want || pdu.length !== 2 + want) throw new ModbusFrameError(`a reply of ${count ?? 0} data bytes (${Math.max(0, pdu.length - 2)} sent) to a read of ${req.quantity} ${req.fc <= 2 ? 'bits' : 'registers'} (${want} expected)`);
  if (req.fc <= 2) return { bits: Array.from({ length: req.quantity }, (_, i) => ((pdu[2 + (i >> 3)]! >> (i & 7)) & 1) === 1) };
  return { registers: Array.from({ length: req.quantity }, (_, i) => (pdu[2 + 2 * i]! << 8) | pdu[3 + 2 * i]!) };
}

/**
 * The reads that cover the given addresses: one per run of addresses of a
 * unit and table, joined across at most `gap` unused addresses, each at most
 * `maxRegisters` registers or `maxBits` bits.
 */
export function planModbusReads(addresses: readonly ModbusAddress[], limits: { maxRegisters?: number; maxBits?: number; gap?: number } = {}): ModbusRequest[] {
  const maxR = limits.maxRegisters ?? BRIDGE_LIMITS.registersPerRequest;
  const maxB = limits.maxBits ?? BRIDGE_LIMITS.bitsPerRequest;
  const gap = limits.gap ?? 0;
  const groups = new Map<string, { unit: number; table: ModbusTable; spans: [number, number][] }>();
  for (const a of addresses) {
    const unit = a.unit ?? 1;
    const key = `${unit}|${a.table}`;
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { unit, table: a.table, spans: [] }));
    g.spans.push([a.address, a.address + modbusWidth(a)]);
  }
  const out: ModbusRequest[] = [];
  const sorted = [...groups.values()].sort((x, y) => x.unit - y.unit || TABLE_ORDER.indexOf(x.table) - TABLE_ORDER.indexOf(y.table));
  for (const g of sorted) {
    const max = g.table === 'coil' || g.table === 'discrete' ? maxB : maxR;
    g.spans.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
    let cur: [number, number] | null = null;
    const flush = () => {
      if (cur) out.push({ unit: g.unit, table: g.table, fc: FC_OF_TABLE[g.table], address: cur[0], quantity: cur[1] - cur[0] });
    };
    for (const s of g.spans) {
      if (cur && s[0] <= cur[1] + gap && Math.max(cur[1], s[1]) - cur[0] <= max) cur[1] = Math.max(cur[1], s[1]);
      else {
        flush();
        cur = [s[0], s[1]];
      }
    }
    flush();
  }
  return out;
}

export interface ModbusPollerOptions {
  /** Called with each controller message. Give this, `live`, or both. */
  onMessage?: (message: ControllerMessage) => void;
  /** A LiveConveyor (or anything with `feed`) that each message is fed to. */
  live?: { feed(payload: unknown): unknown };
  /** Called on connecting, open, closed and errors, for a status line. */
  onStatus?: (status: 'connecting' | 'open' | 'closed' | 'error', detail?: string) => void;
  /** The clock, Unix seconds. Default the system clock. */
  now?: () => number;
  /** The first sequence number. Default 0. */
  seqStart?: number;
  /** Override the map's host or port (a test server, a tunnel). */
  host?: string;
  port?: number;
}

/** What a poller has done: the emitter's counts and the protocol's. */
export interface ModbusPollerStats extends BridgeEmitterStats {
  /** Polls started. */
  polls: number;
  /** Polls skipped because the one before had not finished (the PLC is slower than `every`). */
  overruns: number;
  /** Requests sent and replies received. */
  requests: number;
  replies: number;
  /** Exception replies (an address the PLC does not have, a busy server). */
  exceptions: number;
  /** Requests with no reply within `timeout`. */
  timeouts: number;
  /** Frames that broke the protocol; each closes the connection. */
  malformed: number;
  /** Replies to a request that had already timed out (dropped). */
  stale: number;
  /** Connections opened, and attempts to connect again after one failed or dropped. */
  connects: number;
  reconnects: number;
}

const POLLER_KEYS = ['onMessage', 'live', 'onStatus', 'now', 'seqStart', 'host', 'port'];

interface Pending {
  tid: number;
  req: ModbusRequest;
  timer: ReturnType<typeof setTimeout>;
  resolve: (r: { bits: boolean[] } | { registers: number[] } | { exception: number }) => void;
  reject: (e: Error) => void;
}

/**
 * Polls a PLC or gateway over Modbus TCP and sends a controller message for
 * each point whose value changed (plus a heartbeat, if the map sets one).
 * Read-only: function codes 1 to 4 only. One request is in flight at a time;
 * a reply is matched to it by transaction id, and a late reply to a request
 * that timed out is dropped. A frame that breaks the protocol closes the
 * connection; a dropped connection is opened again after `retry.min`
 * seconds, doubling to `retry.max` while it keeps failing. Node only.
 *
 *   const poller = new ModbusPoller(map, { live });  // or onMessage
 *   poller.start();
 *   ...
 *   await poller.stop();
 */
export class ModbusPoller {
  readonly map: BridgeMap;
  /** The reads made each poll. */
  readonly requests: readonly ModbusRequest[];
  readonly host: string;
  readonly port: number;
  private readonly conn: Required<Omit<ModbusConnection, 'retry' | 'host' | 'port'>> & { retryMin: number; retryMax: number };
  private readonly emitter: BridgeEmitter;
  private readonly onStatus?: ModbusPollerOptions['onStatus'];
  private readonly now: () => number;
  private readonly modbusPoints: number[];
  private socket: NetSocket | null = null;
  private isOpen = false;
  private running = false;
  private busy = false;
  private tid = 0;
  private pending: Pending | null = null;
  private buf = new Uint8Array(0);
  private attempts = 0;
  private timeoutsInRow = 0;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private waiters: (() => void)[] = [];
  private readonly counts = { polls: 0, overruns: 0, requests: 0, replies: 0, exceptions: 0, timeouts: 0, malformed: 0, stale: 0, connects: 0, reconnects: 0 };
  /** The last raw value read for each point (by index in `map.points`), and its reason. */
  readonly values = new Map<number, { value: RawValue; reason?: RawValue; t: number }>();

  constructor(map: BridgeMap, opts: ModbusPollerOptions) {
    this.map = assertBridgeMap(map, 'ModbusPoller');
    if (!map.modbus) throw new Error('ModbusPoller: the bridge map has no "modbus" section { host, port }');
    if (!opts || typeof opts !== 'object') throw new Error('ModbusPoller: options must be an object { onMessage, live, ... }');
    for (const k of Object.keys(opts)) if (!POLLER_KEYS.includes(k)) throw new Error(`ModbusPoller: unknown option "${k}" (options: ${POLLER_KEYS.join(', ')})`);
    if (opts.onMessage === undefined && opts.live === undefined) throw new Error('ModbusPoller: give onMessage, live (a LiveConveyor), or both');
    if (opts.onMessage !== undefined && typeof opts.onMessage !== 'function') throw new Error('ModbusPoller: onMessage must be a function (message) => void');
    if (opts.live !== undefined && typeof opts.live?.feed !== 'function') throw new Error('ModbusPoller: live must be a LiveConveyor (something with feed)');
    if (opts.onStatus !== undefined && typeof opts.onStatus !== 'function') throw new Error('ModbusPoller: onStatus must be a function (status, detail) => void');
    if (opts.host !== undefined && !(typeof opts.host === 'string' && opts.host.length > 0)) throw new Error('ModbusPoller: host must be a host name or address');
    if (opts.port !== undefined && !(Number.isInteger(opts.port) && opts.port >= 1 && opts.port <= 65535)) throw new Error(`ModbusPoller: port must be 1 to 65535, got ${String(opts.port)}`);
    const m = map.modbus;
    this.host = opts.host ?? m.host;
    this.port = opts.port ?? m.port ?? 502;
    this.conn = {
      every: m.every ?? 1,
      timeout: m.timeout ?? 1,
      timeoutsBeforeReconnect: m.timeoutsBeforeReconnect ?? 3,
      maxRegisters: m.maxRegisters ?? BRIDGE_LIMITS.registersPerRequest,
      maxBits: m.maxBits ?? BRIDGE_LIMITS.bitsPerRequest,
      gap: m.gap ?? 0,
      retryMin: m.retry?.min ?? 0.5,
      retryMax: Math.max(m.retry?.max ?? 30, m.retry?.min ?? 0.5),
    };
    this.onStatus = opts.onStatus;
    this.now = opts.now ?? (() => Date.now() / 1000);
    const live = opts.live;
    const onMessage = opts.onMessage;
    this.emitter = new BridgeEmitter(this.map, {
      now: this.now,
      ...(opts.seqStart !== undefined ? { seqStart: opts.seqStart } : {}),
      onMessage: (msg) => {
        onMessage?.(msg);
        live?.feed(msg);
      },
    });
    this.modbusPoints = map.points.flatMap((p, i) => (p.modbus ? [i] : []));
    const addresses = this.modbusPoints.flatMap((i) => {
      const p = map.points[i]!;
      return p.reason?.modbus ? [p.modbus!, p.reason.modbus] : [p.modbus!];
    });
    this.requests = planModbusReads(addresses, this.conn);
  }

  get stats(): ModbusPollerStats {
    return { ...this.emitter.stats, ...this.counts };
  }

  /** Values that could not be read or turned into messages, and why; the newest 100. */
  get problems(): readonly BridgeProblem[] {
    return this.emitter.problems;
  }

  /** True while connected. */
  get connected(): boolean {
    return this.isOpen;
  }

  /** The next sequence number the bridge will send. */
  get nextSeq(): number {
    return this.emitter.nextSeq;
  }

  /** Connect, and poll every `every` seconds until stopped; reconnects when the connection drops. */
  start(): void {
    if (this.running) return;
    this.running = true;
    this.connect();
    this.pollTimer = setInterval(() => {
      void this.poll();
    }, this.conn.every * 1000);
  }

  /** Stop polling and close the connection. Resolves once closed. */
  stop(): Promise<void> {
    this.running = false;
    if (this.pollTimer) clearInterval(this.pollTimer);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.pollTimer = this.retryTimer = null;
    const s = this.socket;
    if (!s || s.destroyed) return Promise.resolve();
    return new Promise((resolve) => {
      s.on('close', () => resolve());
      s.destroy();
    });
  }

  /** Resolves when the connection is next open (now, if it is). */
  opened(): Promise<void> {
    if (this.isOpen) return Promise.resolve();
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  private status(s: 'connecting' | 'open' | 'closed' | 'error', detail?: string): void {
    try {
      this.onStatus?.(s, detail);
    } catch {
      // A status line must not stop the bridge.
    }
  }

  private connect(): void {
    if (!this.running) return;
    const net = nodeNet('ModbusPoller');
    this.status('connecting', `${this.host}:${this.port}`);
    const s = net.connect({ host: this.host, port: this.port });
    this.socket = s;
    this.buf = new Uint8Array(0);
    s.setNoDelay(true);
    s.on('connect', () => {
      if (this.socket !== s) return;
      this.isOpen = true;
      this.attempts = 0;
      this.timeoutsInRow = 0;
      this.counts.connects++;
      // The receiver may have missed changes while we were away: send every value again.
      this.emitter.forget();
      this.status('open', `${this.host}:${this.port}`);
      for (const w of this.waiters.splice(0)) w();
    });
    s.on('data', (chunk) => {
      if (this.socket === s) this.onData(chunk);
    });
    s.on('error', (e) => {
      if (this.socket === s) this.status('error', `${this.host}:${this.port}: ${e.message}`);
    });
    s.on('close', () => {
      if (this.socket !== s) return;
      this.isOpen = false;
      this.socket = null;
      this.failPending(new Error('the connection closed'));
      this.status('closed', `${this.host}:${this.port}`);
      if (this.running) {
        const wait = Math.min(this.conn.retryMax, this.conn.retryMin * 2 ** this.attempts);
        this.attempts++;
        this.retryTimer = setTimeout(() => {
          this.retryTimer = null;
          this.counts.reconnects++;
          this.connect();
        }, wait * 1000);
      }
    });
  }

  /** Close the connection after a protocol fault; it is opened again if running. */
  private drop(reason: string): void {
    this.emitter.problem(reason);
    this.status('error', reason);
    this.socket?.destroy();
  }

  private failPending(e: Error): void {
    const p = this.pending;
    if (!p) return;
    this.pending = null;
    clearTimeout(p.timer);
    p.reject(e);
  }

  private onData(chunk: Uint8Array): void {
    const next = new Uint8Array(this.buf.length + chunk.length);
    next.set(this.buf);
    next.set(chunk, this.buf.length);
    this.buf = next;
    for (;;) {
      let got: ReturnType<typeof parseModbusFrame>;
      try {
        got = parseModbusFrame(this.buf);
      } catch (e) {
        this.counts.malformed++;
        this.buf = new Uint8Array(0);
        this.drop(`malformed frame from ${this.host}:${this.port}: ${(e as Error).message}; reconnecting`);
        return;
      }
      if (!got) return;
      this.buf = this.buf.slice(got.size);
      const p = this.pending;
      if (!p || got.frame.tid !== p.tid) {
        // A reply to a request that timed out: its answer is no longer wanted.
        this.counts.stale++;
        continue;
      }
      let res: ReturnType<typeof readModbusResponse>;
      try {
        res = readModbusResponse(got.frame, p.req);
      } catch (e) {
        this.counts.malformed++;
        this.failPending(e as Error);
        this.buf = new Uint8Array(0);
        this.drop(`malformed reply from ${this.host}:${this.port}: ${(e as Error).message}; reconnecting`);
        return;
      }
      this.pending = null;
      clearTimeout(p.timer);
      this.counts.replies++;
      this.timeoutsInRow = 0;
      p.resolve(res);
    }
  }

  private send(req: ModbusRequest): Promise<{ bits: boolean[] } | { registers: number[] } | { exception: number }> {
    return new Promise((resolve, reject) => {
      const s = this.socket;
      if (!s || !this.isOpen) {
        reject(new Error('not connected'));
        return;
      }
      this.tid = (this.tid + 1) & 0xffff;
      const tid = this.tid;
      const timer = setTimeout(() => {
        if (this.pending?.tid !== tid) return;
        this.pending = null;
        this.counts.timeouts++;
        this.timeoutsInRow++;
        reject(new Error(`no reply within ${this.conn.timeout} s`));
        if (this.timeoutsInRow >= this.conn.timeoutsBeforeReconnect) {
          this.timeoutsInRow = 0;
          this.drop(`${this.conn.timeoutsBeforeReconnect} requests in a row had no reply from ${this.host}:${this.port}; reconnecting`);
        }
      }, this.conn.timeout * 1000);
      this.pending = { tid, req, timer, resolve, reject };
      this.counts.requests++;
      s.write(modbusReadRequest(tid, req.unit, req.fc, req.address, req.quantity));
    });
  }

  /**
   * Poll once now: every read in turn, then a message for each point whose
   * value changed, and the heartbeat if due. Returns the messages sent. A poll
   * while one is still running is skipped (counted in `overruns`).
   */
  async poll(): Promise<number> {
    if (this.busy) {
      this.counts.overruns++;
      return 0;
    }
    if (!this.isOpen) return 0;
    this.busy = true;
    const before = this.emitter.stats.messages;
    try {
      this.counts.polls++;
      const got = new Map<string, Map<number, number | boolean>>();
      for (const req of this.requests) {
        if (!this.isOpen) break;
        let res: Awaited<ReturnType<ModbusPoller['send']>>;
        try {
          res = await this.send(req);
        } catch (e) {
          this.emitter.problem(`unit ${req.unit} ${req.table} ${req.address}${req.quantity > 1 ? `-${req.address + req.quantity - 1}` : ''}: ${(e as Error).message}`);
          continue;
        }
        if ('exception' in res) {
          this.counts.exceptions++;
          this.emitter.problem(`unit ${req.unit} ${req.table} ${req.address}${req.quantity > 1 ? `-${req.address + req.quantity - 1}` : ''}: exception ${res.exception} (${MODBUS_EXCEPTIONS[res.exception] ?? 'unknown code'})`);
          continue;
        }
        const key = `${req.unit}|${req.table}`;
        let m = got.get(key);
        if (!m) got.set(key, (m = new Map()));
        const vals = 'bits' in res ? res.bits : res.registers;
        vals.forEach((v, i) => m!.set(req.address + i, v));
      }
      const t = this.now();
      const read = (a: ModbusAddress): RawValue | undefined => {
        const m = got.get(`${a.unit ?? 1}|${a.table}`);
        if (!m) return undefined;
        const type = a.type ?? defaultType(a.table);
        if (type === 'bit') return m.get(a.address) as boolean | undefined;
        const regs: number[] = [];
        for (let k = 0; k < modbusWidth(a); k++) {
          const r = m.get(a.address + k);
          if (r === undefined) return undefined;
          regs.push(r as number);
        }
        return decodeRegisters(regs, type, a.order ?? 'ABCD');
      };
      for (const i of this.modbusPoints) {
        const p = this.map.points[i]!;
        const v = read(p.modbus!);
        if (v === undefined) continue;
        const r = p.reason?.modbus ? read(p.reason.modbus) : undefined;
        // The reason's read failed this poll: its state is not sent without it (that would clear the reason for one poll).
        if (p.reason?.modbus && r === undefined) continue;
        this.values.set(i, r === undefined ? { value: v, t } : { value: v, reason: r, t });
        this.emitter.offer(i, v, r, t);
      }
      this.emitter.tick();
    } finally {
      this.busy = false;
    }
    return this.emitter.stats.messages - before;
  }
}
