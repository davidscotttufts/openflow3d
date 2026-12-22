// Line-delimited JSON-RPC 2.0 for co-simulation: one JSON object per line,
// UTF-8. A participant in another process (any language) answers the
// methods below; `serveParticipant` answers them for one of ours, and
// `remoteParticipant` calls them on someone else's. The channel is anything
// that carries lines: in-process (`linePair`), stdio or a local TCP socket
// (openflow3d/cosim/node).
//
// Methods (params → result):
//   describe                {}                                           → model description
//   enterInitializationMode {startTime, stopTime?}                       → null
//   exitInitializationMode  {}                                           → null
//   setValues               {values: {name: value}}                      → null
//   getValues               {names: [name]}                              → {values: {name: value}}
//   doStep                  {currentTime, stepSize, earlyReturnAllowed?} → {earlyReturn, lastSuccessfulTime, eventHandlingNeeded, terminateSimulation}
//   getState                {}                                           → {state: n}
//   setState / freeState    {state: n}                                   → null
//   terminate               {}                                           → null
import { type CosimModel, type CosimValue, assertCosimModel } from './model.js';
import { CosimError, type CosimParticipant, type CosimStepOptions, type CosimStepResult, assertInstanceName } from './participant.js';

/** Limits of the line transport. */
export const COSIM_RPC_LIMITS = {
  /** Longest line (one message), in bytes. A longer one closes the channel. */
  maxLineBytes: 1_048_576,
  /** Most names or values in one getValues or setValues call. */
  maxValues: 10_000,
  /** Seconds to wait for an answer before giving up. */
  timeout: 30,
} as const;

/** The methods a participant answers. */
export const COSIM_METHODS = ['describe', 'enterInitializationMode', 'exitInitializationMode', 'setValues', 'getValues', 'doStep', 'getState', 'setState', 'freeState', 'terminate'] as const;

/** JSON-RPC 2.0 error codes used. */
export const RPC_ERRORS = { parse: -32700, invalidRequest: -32600, methodNotFound: -32601, invalidParams: -32602, participant: -32000 } as const;

/** Something that carries lines both ways. */
export interface LineChannel {
  /** Send one line (without its newline). */
  send(line: string): void;
  /** Called with each line received (without its newline). */
  onLine(fn: (line: string) => void): void;
  /** Called once when the channel closes, with the reason if it failed. */
  onClose(fn: (error?: Error) => void): void;
  close(): void;
}

/**
 * Splits a byte or text stream into lines (LF, with an optional CR before it).
 * A line longer than `maxLineBytes` is an error: `push` throws and the
 * decoder keeps refusing. Invalid UTF-8 is an error too.
 */
export class LineDecoder {
  private parts: Uint8Array[] = [];
  private size = 0;
  private failed: Error | null = null;
  private readonly utf8 = new TextDecoder('utf-8', { fatal: true });
  private static readonly enc = new TextEncoder();

  constructor(readonly maxLineBytes: number = COSIM_RPC_LIMITS.maxLineBytes) {
    if (!(Number.isInteger(maxLineBytes) && maxLineBytes > 0)) throw new RangeError(`LineDecoder: maxLineBytes must be a whole number > 0, got ${maxLineBytes}`);
  }

  /** Feed a chunk; returns the complete lines in it. */
  push(chunk: Uint8Array | string): string[] {
    if (this.failed) throw this.failed;
    const bytes = typeof chunk === 'string' ? LineDecoder.enc.encode(chunk) : chunk;
    const lines: string[] = [];
    let from = 0;
    for (let i = bytes.indexOf(10); i >= 0; i = bytes.indexOf(10, from)) {
      this.add(bytes.subarray(from, i));
      lines.push(this.take());
      from = i + 1;
    }
    this.add(bytes.subarray(from));
    return lines;
  }

  private add(b: Uint8Array): void {
    if (!b.length) return;
    this.size += b.length;
    if (this.size > this.maxLineBytes) {
      this.parts = [];
      this.failed = new CosimError(`a line is longer than ${this.maxLineBytes} bytes`);
      throw this.failed;
    }
    this.parts.push(b.slice());
  }

  private take(): string {
    const all = new Uint8Array(this.size);
    let o = 0;
    for (const p of this.parts) {
      all.set(p, o);
      o += p.length;
    }
    this.parts = [];
    this.size = 0;
    let text: string;
    try {
      text = this.utf8.decode(all);
    } catch {
      this.failed = new CosimError('a line is not valid UTF-8');
      throw this.failed;
    }
    return text.endsWith('\r') ? text.slice(0, -1) : text;
  }

  /** Bytes waiting for their newline. */
  get pending(): number {
    return this.size;
  }
}

/** Two connected in-process channels (a pipe each way); lines arrive asynchronously, as over a socket. */
export function linePair(): [LineChannel, LineChannel] {
  const make = () => ({ lines: [] as ((l: string) => void)[], closes: [] as ((e?: Error) => void)[], closed: false });
  const a = make();
  const b = make();
  const end = (me: typeof a, other: typeof a): LineChannel => ({
    send(line) {
      if (me.closed) throw new CosimError('channel is closed');
      if (line.includes('\n')) throw new CosimError('a line cannot hold a newline');
      queueMicrotask(() => {
        if (!other.closed) for (const fn of other.lines) fn(line);
      });
    },
    onLine(fn) {
      me.lines.push(fn);
    },
    onClose(fn) {
      me.closes.push(fn);
    },
    close() {
      for (const s of [me, other]) {
        if (s.closed) continue;
        s.closed = true;
        queueMicrotask(() => {
          for (const fn of s.closes) fn();
        });
      }
    },
  });
  return [end(a, b), end(b, a)];
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isId = (v: unknown) => typeof v === 'number' || typeof v === 'string';

export interface ServeOptions {
  /** Most values in one call. Default `COSIM_RPC_LIMITS.maxValues`. */
  maxValues?: number;
  /** Called with each error answered (for a log). */
  onError?: (message: string) => void;
}

class ParamError extends Error {}

/**
 * Answer JSON-RPC calls on `channel` for `participant`, one at a time in the
 * order they arrive. A bad line gets an error answer (parse error, invalid
 * request, unknown method, bad params) and the channel stays open. Returns a
 * function that stops serving.
 */
export function serveParticipant(participant: CosimParticipant, channel: LineChannel, opts: ServeOptions = {}): () => void {
  const maxValues = opts.maxValues ?? COSIM_RPC_LIMITS.maxValues;
  let queue: Promise<void> = Promise.resolve();
  let stopped = false;
  const reply = (msg: Record<string, unknown>) => {
    if (stopped) return;
    try {
      channel.send(JSON.stringify({ jsonrpc: '2.0', ...msg }));
    } catch {
      // The other end went away; nothing more to say.
    }
  };
  const fail = (id: unknown, code: number, message: string) => {
    opts.onError?.(message);
    reply({ id: isId(id) ? id : null, error: { code, message } });
  };
  // Errors found before a call is run are answered in turn too, after the calls before them.
  const failInTurn = (id: unknown, code: number, message: string) => {
    queue = queue.then(() => fail(id, code, message));
  };
  const num = (p: Record<string, unknown>, k: string, optional = false): number | undefined => {
    const v = p[k];
    if (v === undefined && optional) return undefined;
    if (typeof v !== 'number' || !Number.isFinite(v)) throw new ParamError(`${k} must be a finite number, got ${JSON.stringify(v)}`);
    return v;
  };
  const handle = async (method: string, p: Record<string, unknown>): Promise<unknown> => {
    switch (method) {
      case 'describe':
        return participant.model;
      case 'enterInitializationMode':
        await participant.enterInitializationMode(num(p, 'startTime') as number, num(p, 'stopTime', true));
        return null;
      case 'exitInitializationMode':
        await participant.exitInitializationMode();
        return null;
      case 'setValues': {
        if (!isObj(p.values)) throw new ParamError('values must be an object of name → value');
        if (Object.keys(p.values).length > maxValues) throw new ParamError(`more than ${maxValues} values in one call`);
        await participant.setValues(p.values as Record<string, CosimValue>);
        return null;
      }
      case 'getValues': {
        if (!Array.isArray(p.names) || !p.names.every((n) => typeof n === 'string')) throw new ParamError('names must be a list of strings');
        if (p.names.length > maxValues) throw new ParamError(`more than ${maxValues} names in one call`);
        return { values: await participant.getValues(p.names as string[]) };
      }
      case 'doStep': {
        if (p.earlyReturnAllowed !== undefined && typeof p.earlyReturnAllowed !== 'boolean') throw new ParamError('earlyReturnAllowed must be true or false');
        return await participant.doStep(num(p, 'currentTime') as number, num(p, 'stepSize') as number, { earlyReturnAllowed: p.earlyReturnAllowed === true });
      }
      case 'getState':
        if (!participant.getState) throw new CosimError(`${participant.name} cannot save its state`);
        return { state: await participant.getState() };
      case 'setState':
      case 'freeState': {
        if (!Number.isSafeInteger(p.state)) throw new ParamError('state must be a whole number (from getState)');
        const fn = method === 'setState' ? participant.setState : participant.freeState;
        if (!fn) throw new CosimError(`${participant.name} cannot ${method === 'setState' ? 'restore' : 'free'} a state`);
        await fn.call(participant, p.state as number);
        return null;
      }
      case 'terminate':
        await participant.terminate();
        return null;
    }
    return undefined;
  };
  const onLine = (line: string) => {
    if (stopped) return;
    if (!line.trim()) return;
    let msg: unknown;
    try {
      msg = JSON.parse(line);
    } catch {
      failInTurn(null, RPC_ERRORS.parse, 'parse error: the line is not JSON');
      return;
    }
    if (!isObj(msg) || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string' || (msg.id !== undefined && !isId(msg.id)) || (msg.params !== undefined && !isObj(msg.params))) {
      failInTurn(isObj(msg) ? msg.id : null, RPC_ERRORS.invalidRequest, 'invalid request: needs jsonrpc "2.0", a method name, an id (number or string) and params as an object');
      return;
    }
    const { id, method } = msg;
    const params = (msg.params ?? {}) as Record<string, unknown>;
    if (!(COSIM_METHODS as readonly string[]).includes(method)) {
      if (id !== undefined) failInTurn(id, RPC_ERRORS.methodNotFound, `unknown method "${method.slice(0, 60)}"; methods: ${COSIM_METHODS.join(', ')}`);
      return;
    }
    queue = queue.then(async () => {
      try {
        const result = await handle(method, params);
        if (id !== undefined) reply({ id, result: result ?? null });
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        if (id !== undefined) fail(id, e instanceof ParamError ? RPC_ERRORS.invalidParams : RPC_ERRORS.participant, e instanceof ParamError ? `invalid params: ${message}` : message);
      }
    });
  };
  channel.onLine(onLine);
  channel.onClose(() => {
    stopped = true;
  });
  return () => {
    stopped = true;
  };
}

export interface RemoteOptions {
  /** Instance name in the master. Default the model's name, made a valid name. */
  name?: string;
  /** Seconds to wait for each answer. Default 30. */
  timeout?: number;
  /** Most values in one call, checked before sending. Default `COSIM_RPC_LIMITS.maxValues`. */
  maxValues?: number;
}

/** A participant in another process or place, called over a line channel. Make one with `remoteParticipant`. */
export class RemoteParticipant implements CosimParticipant {
  readonly name: string;
  private nextId = 1;
  private readonly waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout>; method: string }>();
  private closed: Error | null = null;
  private readonly timeoutMs: number;
  private readonly maxValues: number;
  readonly model: CosimModel;

  /** Use `remoteParticipant(channel)`, which asks for the model description first. */
  constructor(
    private readonly channel: LineChannel,
    model: CosimModel,
    opts: RemoteOptions = {},
  ) {
    this.model = assertCosimModel(model);
    this.name = assertInstanceName(opts.name ?? model.name.replace(/[^A-Za-z0-9_-]/g, '_').replace(/^[^A-Za-z_]/, '_').slice(0, 64), 'remote participant');
    const timeout = opts.timeout ?? COSIM_RPC_LIMITS.timeout;
    if (!(typeof timeout === 'number' && timeout > 0 && timeout <= 86_400)) throw new RangeError(`remote participant: timeout must be seconds, more than 0 and at most 86400, got ${timeout}`);
    this.timeoutMs = timeout * 1000;
    this.maxValues = opts.maxValues ?? COSIM_RPC_LIMITS.maxValues;
    RemoteParticipant.listen(channel, this);
  }

  private static listen(channel: LineChannel, r: RemoteParticipant): void {
    channel.onLine((line) => r.answer(line));
    channel.onClose((e) => r.shut(e ?? new CosimError(`${r.name}: the connection closed`)));
  }

  /** @internal */
  answer(line: string): void {
    if (!line.trim()) return;
    let msg: unknown;
    try {
      msg = JSON.parse(line);
    } catch {
      this.shut(new CosimError(`${this.name}: answered with a line that is not JSON: ${line.slice(0, 80)}`));
      return;
    }
    if (!isObj(msg) || typeof msg.id !== 'number') return;
    const w = this.waiting.get(msg.id);
    if (!w) return;
    this.waiting.delete(msg.id);
    clearTimeout(w.timer);
    if (isObj(msg.error)) w.reject(new CosimError(`${this.name}: ${w.method}: ${String(msg.error.message ?? 'error')} (code ${String(msg.error.code)})`));
    else w.resolve(msg.result);
  }

  /** @internal */
  shut(e: Error): void {
    if (this.closed) return;
    this.closed = e;
    for (const w of this.waiting.values()) {
      clearTimeout(w.timer);
      w.reject(e);
    }
    this.waiting.clear();
  }

  /** Call a method and wait for its answer. */
  call(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    if (this.closed) return Promise.reject(this.closed);
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        reject(new CosimError(`${this.name}: no answer to ${method} within ${this.timeoutMs / 1000} s`));
      }, this.timeoutMs);
      this.waiting.set(id, { resolve, reject, timer, method });
      try {
        this.channel.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
      } catch (e) {
        this.waiting.delete(id);
        clearTimeout(timer);
        reject(e instanceof Error ? e : new CosimError(String(e)));
      }
    });
  }

  async enterInitializationMode(startTime: number, stopTime?: number): Promise<void> {
    await this.call('enterInitializationMode', stopTime === undefined ? { startTime } : { startTime, stopTime });
  }
  async exitInitializationMode(): Promise<void> {
    await this.call('exitInitializationMode');
  }
  async setValues(values: Readonly<Record<string, CosimValue>>): Promise<void> {
    if (Object.keys(values).length > this.maxValues) throw new CosimError(`${this.name}: more than ${this.maxValues} values in one call`);
    await this.call('setValues', { values });
  }
  async getValues(names: readonly string[]): Promise<Record<string, CosimValue>> {
    if (names.length > this.maxValues) throw new CosimError(`${this.name}: more than ${this.maxValues} names in one call`);
    const r = await this.call('getValues', { names });
    if (!isObj(r) || !isObj(r.values)) throw new CosimError(`${this.name}: getValues answered ${JSON.stringify(r)?.slice(0, 80)}, not { values }`);
    for (const n of names) if (!(n in r.values)) throw new CosimError(`${this.name}: getValues left out "${n}"`);
    return r.values as Record<string, CosimValue>;
  }
  async doStep(currentTime: number, stepSize: number, options: CosimStepOptions = {}): Promise<CosimStepResult> {
    const r = await this.call('doStep', { currentTime, stepSize, earlyReturnAllowed: options.earlyReturnAllowed === true });
    if (!isObj(r) || typeof r.lastSuccessfulTime !== 'number' || !Number.isFinite(r.lastSuccessfulTime))
      throw new CosimError(`${this.name}: doStep answered ${JSON.stringify(r)?.slice(0, 120)}, not a step result with lastSuccessfulTime`);
    return { earlyReturn: r.earlyReturn === true, lastSuccessfulTime: r.lastSuccessfulTime, eventHandlingNeeded: r.eventHandlingNeeded === true, terminateSimulation: r.terminateSimulation === true };
  }
  async getState(): Promise<number> {
    const r = await this.call('getState');
    if (!isObj(r) || !Number.isSafeInteger(r.state)) throw new CosimError(`${this.name}: getState answered ${JSON.stringify(r)?.slice(0, 80)}, not { state }`);
    return r.state as number;
  }
  async setState(state: number): Promise<void> {
    await this.call('setState', { state });
  }
  async freeState(state: number): Promise<void> {
    await this.call('freeState', { state });
  }
  async terminate(): Promise<void> {
    try {
      await this.call('terminate');
    } finally {
      this.channel.close();
    }
  }
}

/** Connect to a participant on `channel`: asks for its model description, then works like any participant. */
export async function remoteParticipant(channel: LineChannel, opts: RemoteOptions = {}): Promise<RemoteParticipant> {
  // A first participant object only to ask; the real one listens from here on.
  let model: unknown;
  {
    const probe = new Probe(channel, opts.timeout ?? COSIM_RPC_LIMITS.timeout);
    model = await probe.describe();
  }
  return new RemoteParticipant(channel, assertCosimModel(model), opts);
}

/** Asks for the model description before the participant exists. */
class Probe {
  private done = false;
  constructor(
    private readonly channel: LineChannel,
    private readonly timeout: number,
  ) {}
  describe(): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.done = true;
        reject(new CosimError(`no answer to describe within ${this.timeout} s`));
      }, this.timeout * 1000);
      this.channel.onLine((line) => {
        if (this.done) return;
        let msg: unknown;
        try {
          msg = JSON.parse(line);
        } catch {
          return;
        }
        if (!isObj(msg) || msg.id !== 0) return;
        this.done = true;
        clearTimeout(timer);
        if (isObj(msg.error)) reject(new CosimError(`describe: ${String(msg.error.message)}`));
        else resolve(msg.result);
      });
      this.channel.onClose((e) => {
        if (this.done) return;
        this.done = true;
        clearTimeout(timer);
        reject(e ?? new CosimError('the connection closed before the participant described itself'));
      });
      this.channel.send(JSON.stringify({ jsonrpc: '2.0', id: 0, method: 'describe', params: {} }));
    });
  }
}
